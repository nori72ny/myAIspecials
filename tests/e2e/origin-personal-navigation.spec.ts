import { expect, test } from '@playwright/test';

test.describe('ORIGIN Personal 2.0 production surface', () => {
  for (const width of [390, 834, 1440]) {
    test(`refines the latest answer with conversation context at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const requests: { messages: { role: string; content: string }[] }[] = [];
      await page.route('**/api/chat', async route => {
        requests.push(route.request().postDataJSON());
        await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8',
          body: requests.length === 1 ? '## 進め方\n\n要件を確認してから実装し、動作を確認します。' : '具体的な手順を補足しました。' });
      });
      await page.goto('/');
      await expect(page.getByTestId('origin-home-request')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-origin-storage-state', 'ready');
      await page.getByTestId('origin-home-request').fill('開発の進め方を説明してください');
      await page.getByTestId('start-request-button').click();
      const detail = page.getByRole('button', { name: '実務向けに詳しく', exact: true });
      await expect(detail).toBeVisible();
      await page.getByTestId('origin-chat-request').fill('まだ送信しないメモ');
      await expect(detail).toHaveCount(0);
      expect(requests).toHaveLength(1);
      await page.getByTestId('origin-chat-request').fill('');
      await detail.click();
      await expect(page.getByText('具体的な手順を補足しました。')).toBeVisible();
      expect(requests).toHaveLength(2);
      expect(requests[1].messages.some(message => message.role === 'assistant' && message.content.includes('要件を確認'))).toBe(true);
      expect(requests[1].messages.at(-1)?.content).toContain('判断基準');
      expect(requests[1].messages.at(-1)?.content).toContain('開発なら使える変更内容・組込み方・テスト・制約');
      // 吹き出しにはピルのラベルだけが出て、モデルへ送った内部指示文は
      // 画面のどこにも表示されない（内部指示文の断片で全文検索して確認）。
      await expect(page.locator('.origin-chat-user', { hasText: '実務向けに詳しく' })).toBeVisible();
      await expect(page.getByText('文字数を増やすための一般論や')).toHaveCount(0);
      await expect(page.getByRole('group', { name: '回答を調整', exact: true })).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }

  test('opens Code by touch and direct URL on a narrow screen without losing the chat draft', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/coding/v1.4/status', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({
        ok: true, ready: false, controlPlaneReady: false,
        authorizationMode: 'unconfigured', freeOnly: true, paidFallbackEnabled: false,
      }),
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('保存前の相談メモ');
    await page.getByTestId('origin-add-menu-toggle').click();
    await page.getByRole('menuitem', { name: 'コード', exact: true }).click();
    // P1-7第2段：メニュー選択はモードチップ付与のみ。送信で遷移する。
    await expect(page.getByTestId('composer-mode-chip')).toBeVisible();
    await expect(page.getByTestId('composer-mode-chip')).toContainText('コード');
    await expect(page).not.toHaveURL(/workspace=/);
    await expect(page.getByTestId('origin-home-request')).toHaveValue('保存前の相談メモ');
    await page.getByTestId('start-request-button').click();
    await expect(page).toHaveURL(/workspace=coding/);
    // キー入力は設定の「コード実行」へ移ったため、この画面には無い（PR-D）。
    // 状態表示は1文に統合され、未準備では「今は利用できません」だけが出る。
    await expect(page.getByText('実行に使うキー', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('実行キーを入力')).toHaveCount(0);
    await expect(page.getByText('今は利用できません', { exact: true })).toBeVisible();
    await expect(page.getByLabel('作りたいもの・直したいこと', { exact: true })).toBeEditable();
    await expect(page.getByText('Grounded execution evidence', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: 'Coding workspace views' })).toHaveCount(0);
    await expect(page.getByText('Plan', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByTestId('origin-shell-header').getByTestId('sidebar-toggle').click();
    await page.getByTestId('sidebar-nav-chat').click();
    await expect(page.getByTestId('origin-home-request')).toHaveValue('保存前の相談メモ');
    await page.goBack();
    // キー入力は設定の「コード実行」へ移ったため、この画面には無い（PR-D）。
    // 状態表示は1文に統合され、未準備では「今は利用できません」だけが出る。
    await expect(page.getByText('実行に使うキー', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('実行キーを入力')).toHaveCount(0);
    await expect(page.getByText('今は利用できません', { exact: true })).toBeVisible();
    await page.reload();
    // リロード（新規ロード）では必ずトップ画面から始まる（オーナー指示
    // 2026-11-09）ため、Codeへはアプリ内メニューから入り直して確認する。
    await expect(page.getByTestId('origin-home-request')).toBeVisible();
    await page.getByTestId('origin-add-menu-toggle').click();
    await page.getByRole('menuitem', { name: 'コード', exact: true }).click();
    await expect(page.getByTestId('composer-mode-chip')).toBeVisible();
    // リロード直後はURLにworkspace=codingが残っていてもトップ表示が
    // 正本のため、ここではURL不変を主張せず、送信でコード画面の
    // 内容（下の状態表示）へ入ることを検証する。
    await page.getByTestId('origin-home-request').fill('保存前の相談メモ');
    await page.getByTestId('start-request-button').click();
    await expect(page).toHaveURL(/workspace=coding/);
    // キー入力は設定の「コード実行」へ移ったため、この画面には無い（PR-D）。
    // 状態表示は1文に統合され、未準備では「今は利用できません」だけが出る。
    await expect(page.getByText('実行に使うキー', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('実行キーを入力')).toHaveCount(0);
    await expect(page.getByText('今は利用できません', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '作成・修正を始める', exact: true })).toBeDisabled();
  });

  test('shows the truthful first-release workspace without legacy navigation or sample data', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle('ORIGIN Personal');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(page.getByTestId('origin-core-logo')).toHaveCount(0);
    await expect(page.getByText('Personal 2.0', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('origin-home-request')).toBeEditable();
    await expect(page.getByRole('navigation', { name: 'Mode' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'ORIGIN workspace shell' })).toHaveCount(0);
    await expect(page.getByTestId('origin-add-menu-toggle')).toBeVisible();
    await expect(page.getByRole('menu', { name: '追加機能' })).toBeHidden();
    await page.getByTestId('origin-add-menu-toggle').click();
    for (const label of ['ファイルを添付', '詳しく調べる', 'まろすけにおまかせ', 'コード']) {
      await expect(page.getByRole('menuitem', { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('menuitem', { name: '詳細', exact: true })).toHaveCount(0);
    // 「詳細・作業状況」パネルは 2026-11-09 の画面構成再編で廃止したため、
    // メニュー項目自体が存在しない（SCREEN_NECESSITY_REVIEW_2026-11-09.md）。
    await expect(page.getByRole('menuitem', { name: '詳細・作業状況', exact: true })).toHaveCount(0);
    // 「作る」はオーナー決定（2026-11-12）で「+」メニューから隠したため、
    // メニュー項目自体が存在しない（機能と会話経由の経路は残る）。
    await expect(page.getByRole('menuitem', { name: '作る', exact: true })).toHaveCount(0);
    await page.getByTestId('origin-add-menu-toggle').click();
    await expect(page.getByRole('region', { name: 'Project Workspace' })).toHaveCount(0);
    await expect(page.getByLabel('Model ORIGIN Auto')).toHaveCount(0);
    await expect(page.getByLabel('Tools 自動管理')).toHaveCount(0);
    await expect(page.getByTestId(/^starter-/)).toHaveCount(0);
    await expect(page.getByText(/最近のプロジェクト|Recent projects|ACOS Development|Sales Deck|Marketing|Memory Fragments/)).toHaveCount(0);
    await expect(page.getByTestId('nav-dashboard')).toHaveCount(0);
    await expect(page.getByTestId('nav-chat')).toHaveCount(0);
    await expect(page.getByTestId('nav-workspace')).toHaveCount(0);
    await expect(page.getByText(/追加料金が発生するAIへ自動で切り替わりません|No automatic switch to paid AI|パスワードやAPIキー/i)).toHaveCount(0);
  });

  for (const width of [320, 390, 1440]) {
    test(`audits every progressive workspace link and maximizes composer space at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width <= 390 ? (width === 320 ? 568 : 844) : 900 });
      await page.route('**/api/agent/v3/status', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          protocolVersion: 3,
          ready: true,
          approvalSigningConfigured: true,
          replayProtectionConfigured: true,
          replayProtection: 'shared-atomic',
          freeOnly: true,
          costUsd: 0,
          paidFallbackEnabled: false,
          secretDelivery: 'server-only',
        }),
      }));
      await page.route('**/api/coding/v1.4/status', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          ready: false,
          controlPlaneReady: false,
          authorizationMode: 'unconfigured',
          freeOnly: true,
          paidFallbackEnabled: false,
        }),
      }));
      await page.route('**/api/creative/v1.5/status', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: true,
          releaseStage: 'verified-vector-foundation',
          externalNetworkRequests: 0,
          providerExecutions: 0,
          costUsd: 0,
          freeOnly: true,
        }),
      }));

      await page.goto('/');
      const composer = page.locator('.origin-composer');
      const input = page.getByTestId('origin-home-request');
      const add = page.getByTestId('origin-add-menu-toggle');
      const send = page.getByTestId('start-request-button');

      await expect(input).toHaveAttribute('placeholder', 'やりたいことを、そのまま入力してください');
      await expect(add).toHaveText('＋');
      await expect(send).toHaveText('');
      await expect(send.locator('svg')).toHaveCount(1);
      const composerBox = await composer.boundingBox();
      const addBox = await add.boundingBox();
      const sendBox = await send.boundingBox();
      expect(addBox?.width).toBeGreaterThanOrEqual(44);
      expect(sendBox?.width).toBeGreaterThanOrEqual(44);
      if (width === 320) expect(composerBox?.width).toBeGreaterThanOrEqual(290);
      if (width === 390) expect(composerBox?.width).toBeGreaterThanOrEqual(360);
      if (width === 1440) expect(composerBox?.width).toBeGreaterThanOrEqual(850);

      const noOverflow = async () => expect(await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      )).toBe(true);

      await add.click();
      const addMenu = page.getByRole('menu', { name: '追加機能' });
      await expect(addMenu).toBeVisible();
      const addMenuBox = await addMenu.boundingBox();
      expect(addMenuBox).not.toBeNull();
      expect(addMenuBox!.x).toBeGreaterThanOrEqual(0);
      expect(addMenuBox!.x + addMenuBox!.width).toBeLessThanOrEqual(width);
      expect(addMenuBox!.y).toBeGreaterThanOrEqual(0);
      expect(addMenuBox!.y + addMenuBox!.height).toBeLessThanOrEqual(width <= 390 ? (width === 320 ? 568 : 844) : 900);
      await page.getByRole('menuitem', { name: '詳しく調べる', exact: true }).click();
      // リサーチは専用画面へ遷移せず、単一入力欄のモードチップになる
      // （P1-7第2段）。モードチップ表示とチャット入力欄の継続利用、
      // 「モードを外す」での復帰を検証する。
      await expect(page).not.toHaveURL(/workspace=/);
      await expect(page.getByTestId('composer-mode-chip')).toBeVisible();
      await expect(page.getByTestId('composer-mode-chip')).toContainText('詳しく調べる');
      await expect(page.getByRole('heading', { name: '今日は何をしますか？' })).toBeVisible();
      await expect(input).toBeEditable();
      await noOverflow();
      await page.getByRole('button', { name: 'モードを外す', exact: true }).click();
      await expect(page.getByTestId('composer-mode-chip')).toHaveCount(0);

      await page.getByTestId('origin-add-menu-toggle').click();
      await page.getByRole('menuitem', { name: 'まろすけにおまかせ', exact: true }).click();
      // メニュー選択はモードチップ付与のみ。依頼文を書いて送信で遷移する。
      await expect(page.getByTestId('composer-mode-chip')).toBeVisible();
      await expect(page.getByTestId('composer-mode-chip')).toContainText('まろすけにおまかせ');
      await expect(page).not.toHaveURL(/workspace=/);
      await input.fill('競合を調べてまとめてください');
      await send.click();
      await expect(page).toHaveURL(/workspace=agent/);
      await expect(page.getByRole('heading', { name: 'まろすけにおまかせ' })).toBeVisible();
      await expect(page.getByLabel('任せたいこと', { exact: true })).toBeEditable();
      await noOverflow();
      if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
        await page.getByTestId('origin-shell-header').getByTestId('sidebar-toggle').click();
      }
      await page.getByTestId('sidebar-nav-chat').click();

      await page.getByTestId('origin-add-menu-toggle').click();
      await page.getByRole('menuitem', { name: 'コード', exact: true }).click();
      await expect(page.getByTestId('composer-mode-chip')).toBeVisible();
      await expect(page.getByTestId('composer-mode-chip')).toContainText('コード');
      await expect(page).not.toHaveURL(/workspace=/);
      await input.fill('集計スクリプトを作ってください');
      await send.click();
      await expect(page).toHaveURL(/workspace=coding/);
      await expect(page.getByRole('heading', { name: 'コードを作る・直す' })).toBeVisible();
      await expect(page.getByLabel('作りたいもの・直したいこと', { exact: true })).toBeEditable();
      await noOverflow();
      if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
        await page.getByTestId('origin-shell-header').getByTestId('sidebar-toggle').click();
      }
      await page.getByTestId('sidebar-nav-chat').click();

      // 「作る」は画面構成の移行（第3段）で専用画面からパネルに統合され、
      // オーナー決定（2026-11-12）で「+」メニューからは隠した。そのため
      // ここでは会話で明示した依頼（Creativeワークスペース指定）から開く。
      // URLは変えず、会話のそばにパネルが開く点は従来どおり。
      await input.fill('Creativeワークスペースで新商品のSNSカードを作って');
      await send.click();
      await expect(page).not.toHaveURL(/workspace=/);
      await expect(page.getByTestId('creative-panel')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'カード・ポスターを作る' })).toBeVisible();
      await expect(page.getByLabel('タイトル', { exact: true })).toBeEditable();
      await noOverflow();
      await page.getByRole('button', { name: '会話に戻る', exact: true }).click();
      await expect(page.getByTestId('creative-panel')).toHaveCount(0);

      await expect(page).toHaveURL(/\/$/);
      // 依頼を送信したため会話には依頼文が残り、入力欄は会話用になる。
      await expect(page.getByTestId('origin-chat-request')).toBeVisible();
      await noOverflow();
    });
  }

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 360, height: 640 },
    { width: 390, height: 844 },
    { width: 412, height: 915 },
  ]) {
    test(`keeps the mobile shell and composer inside the visible viewport at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      await expect(page.getByTestId('origin-home-request')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.origin-personal-shell')).toBeVisible();
      await expect(page.locator('.origin-app main')).toBeVisible();

      const metrics = await page.evaluate(() => {
        const rect = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) return null;
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            top: Math.round(box.top * 100) / 100,
            bottom: Math.round(box.bottom * 100) / 100,
            height: Math.round(box.height * 100) / 100,
            minHeight: style.minHeight,
            heightStyle: style.height,
            overflowY: style.overflowY,
            position: style.position,
            bottomStyle: style.bottom,
            paddingBottom: style.paddingBottom,
            marginBottom: style.marginBottom,
            display: style.display,
            flex: style.flex,
          };
        };
        return {
          innerHeight: window.innerHeight,
          visualViewportHeight: window.visualViewport?.height ?? null,
          documentClientHeight: document.documentElement.clientHeight,
          documentScrollHeight: document.documentElement.scrollHeight,
          documentScrollWidth: document.documentElement.scrollWidth,
          shell: rect('.origin-personal-shell'),
          app: rect('.origin-app'),
          main: rect('.origin-app main'),
          scrollViewport: rect('.origin-app main > div.min-h-0.flex-1.overflow-y-auto'),
          homeLayout: rect('.origin-app .origin-home-layout'),
          homeComposer: rect('.origin-app .origin-home-composer'),
          composer: rect('.origin-app .origin-composer'),
          input: rect('[data-testid="origin-home-request"]'),
          heading: rect('.origin-app main .origin-home-intro > h1'),
          description: rect('.origin-app main .origin-home-intro > h1 + p'),
        };
      });

      expect(metrics.shell, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.app, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.main, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.scrollViewport, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.composer, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.heading, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.description, JSON.stringify(metrics)).not.toBeNull();
      expect(metrics.documentScrollWidth, JSON.stringify(metrics)).toBeLessThanOrEqual(viewport.width);
      expect(metrics.documentClientHeight, JSON.stringify(metrics)).toBeLessThanOrEqual(viewport.height + 1);
      expect(metrics.shell!.top, JSON.stringify(metrics)).toBeGreaterThanOrEqual(-1);
      expect(metrics.shell!.bottom, JSON.stringify(metrics)).toBeLessThanOrEqual(viewport.height + 1);
      expect(metrics.app!.top, JSON.stringify(metrics)).toBeGreaterThanOrEqual(metrics.shell!.top - 1);
      expect(metrics.app!.bottom, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.shell!.bottom + 1);
      expect(metrics.main!.bottom, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.app!.bottom + 1);
      expect(metrics.composer!.bottom, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.main!.bottom + 1);
      expect(metrics.composer!.top, JSON.stringify(metrics)).toBeGreaterThanOrEqual(metrics.main!.top - 1);
      console.log('MOBILE_HOME_LAYOUT_METRICS', JSON.stringify(metrics));
      // 見出しの縦位置は、ヘッダー＋オリンの行の下にあるスクロール
      // 領域を基準に測る。P4（2026-11-24）でプレゼンスは通常
      // フロー内の専用行になり、スクローラは行の直下（上端142px）
      // から始まる。浮遊方式にあった 88px の余白が無くなった
      // ため、見出しの相対位置は小さな画面ほど領域の上端へ
      // 寄る。実測（2026-11-24）：320x568 で 44.2px／領域 426px
      // ＝0.104、360x640 で 80.2px／498px＝0.161、390x844 で
      // 0.226、412x915 で 0.251。下限は最小の実測（0.104）に
      // 約25%の余裕を見て 0.08 とし、上限 0.40 は「見出しが
      // 領域の上部に収まる」という検証の意図どおり維持する。
      const headingTopInScrollViewport = metrics.heading!.top - metrics.scrollViewport!.top;
      expect(headingTopInScrollViewport, JSON.stringify(metrics)).toBeGreaterThanOrEqual(metrics.scrollViewport!.height * 0.08);
      expect(headingTopInScrollViewport, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.scrollViewport!.height * 0.40);
      expect(metrics.description!.bottom, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.composer!.top);
      expect(metrics.composer!.top, JSON.stringify(metrics)).toBeGreaterThanOrEqual(viewport.height * 0.55);
    });
  }

  // オーナー決定（2026-11-26「全体を中央に寄せる（Muse風）」）: 幅640px以上の
  // ホーム初期画面では、オリン・見出し・本文・チップ・入力欄を1つのまとまり
  // として中央に寄せる。2026-11-12 の「デスクトップでも入力欄を一番下に」は
  // 本決定で置き換える（後継の再評価で指摘された大きな空白への対策）。
  // モバイル（639px以下）は入力欄を一番下に置く従来どおりで、別のテストが固定する。
  test('centers the desktop home group in the scroll viewport', async ({ page }) => {
    const viewport = { width: 1440, height: 900 };
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByTestId('origin-home-request')).toBeVisible({ timeout: 15_000 });

    const scrollViewport = page.locator('.origin-app main > div.min-h-0.flex-1.overflow-y-auto').first();
    const scrollBox = await scrollViewport.boundingBox();
    const scrollPaddingBottom = await scrollViewport.evaluate((element) => {
      const value = Number.parseFloat(getComputedStyle(element).paddingBottom);
      return Number.isFinite(value) ? value : 0;
    });
    const composerBox = await page.locator('.origin-app .origin-composer').boundingBox();
    const headingBox = await page.locator('.origin-app main .origin-home-intro > h1').boundingBox();
    const descriptionBox = await page.locator('.origin-app main .origin-home-intro > h1 + p').boundingBox();

    expect(scrollBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(headingBox).not.toBeNull();
    expect(descriptionBox).not.toBeNull();

    const scrollBottom = scrollBox!.y + scrollBox!.height;
    const composerBottom = composerBox!.y + composerBox!.height;
    // 入力欄は下端に付かず、下にまとまった余白が残る（中央寄せ）。
    expect(scrollBottom - scrollPaddingBottom - composerBottom).toBeGreaterThanOrEqual(60);
    // 見出しも上端に付かず、まとまり全体が中央に寄っている。
    expect(headingBox!.y - scrollBox!.y).toBeGreaterThanOrEqual(60);
    expect(headingBox!.y).toBeLessThan(viewport.height * 0.5);
    expect(composerBox!.y).toBeGreaterThanOrEqual(viewport.height * 0.45);
    expect(descriptionBox!.y + descriptionBox!.height).toBeLessThanOrEqual(composerBox!.y);
    // まとまりの中の間隔は詰まっている（本文→入力欄はチップ込みでも 180px 以内）。
    expect(composerBox!.y - (descriptionBox!.y + descriptionBox!.height)).toBeLessThanOrEqual(180);
  });

  test('opens HTML artifacts as finished previews instead of source code', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/chat', route => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '完成しました。\n\n```html:完成プレビュー\n<main><h1>完成画面</h1><input aria-label="成果物入力" placeholder="入力してください"><button>実行</button></main>\n```',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('HTML成果物を作成');
    await page.getByTestId('start-request-button').click();

    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible();
    const preview = workspace.getByTitle('プレビュー');
    await expect(preview).toBeVisible();
    const sandbox = preview.contentFrame();
    const artifactInput = sandbox.getByLabel('成果物入力');
    await expect(artifactInput).toBeVisible();
    const artifactInputMetrics = await artifactInput.evaluate((element) => {
      const style = getComputedStyle(element);
      return { height: element.getBoundingClientRect().height, fontSize: Number.parseFloat(style.fontSize) };
    });
    expect(artifactInputMetrics.height).toBeGreaterThanOrEqual(44);
    expect(artifactInputMetrics.fontSize).toBeGreaterThanOrEqual(16);
    const workspaceBox = await workspace.boundingBox();
    expect(workspaceBox?.width).toBeLessThanOrEqual(390);
    await expect(workspace.getByText('<main><h1>完成画面</h1><input aria-label="成果物入力" placeholder="入力してください"><button>実行</button></main>', { exact: true })).toHaveCount(0);

    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('artifact-show-code').click();
    await expect(workspace.getByText('<main><h1>完成画面</h1><input aria-label="成果物入力" placeholder="入力してください"><button>実行</button></main>', { exact: true })).toBeVisible();

    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('artifact-show-preview').click();
    await expect(workspace.getByTitle('プレビュー')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('submits a command-bar request within a compact viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/chat', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: '最初の計画を整理しました。' });
    });
    await page.goto('/');

    await page.getByTestId('origin-home-request').fill('最初の計画を整理してください');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByText('最初の計画を整理しました。')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('origin-chat-request')).toBeVisible();
    expect(await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    )).toBe(true);
  });

  test('renders structured answers safely and readably on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/chat', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: '## 結論\n\n優先順位を決めて進めます。\n\n- 根拠A\n- 根拠B\n\n| 項目 | 判断 |\n| --- | --- |\n| 費用 | 0円 |\n\n![外部図](https://example.invalid/image.png)',
      });
    });
    await page.goto('/');

    await page.getByTestId('origin-home-request').fill('構造化した回答を表示してください');
    await page.getByTestId('start-request-button').click();

    const answer = page.getByRole('article', { name: 'ORIGINの回答' });
    await expect(answer.getByRole('heading', { name: '結論', level: 2 })).toBeVisible();
    await expect(answer.getByRole('list')).toContainText('根拠A');
    await expect(answer.getByRole('table')).toBeVisible();
    await expect(answer.getByRole('img')).toHaveCount(0);
    await expect(answer.getByRole('note')).toContainText('外部画像は自動では表示しません');
    // UI監査 #1：回答ごとの検証バッジ（「詳細」）は削除済み。
    await expect(page.getByTestId('response-verification-details')).toHaveCount(0);
    const typography = await answer.evaluate((element) => {
      const heading = element.querySelector('h2');
      const paragraph = element.querySelector('p');
      if (!heading || !paragraph) return null;
      const headingStyle = getComputedStyle(heading);
      const paragraphStyle = getComputedStyle(paragraph);
      return {
        headingPx: Number.parseFloat(headingStyle.fontSize),
        paragraphPx: Number.parseFloat(paragraphStyle.fontSize),
        paragraphLineHeightPx: Number.parseFloat(paragraphStyle.lineHeight),
      };
    });
    expect(typography).not.toBeNull();
    expect(typography!.headingPx).toBeGreaterThan(typography!.paragraphPx * 1.2);
    expect(typography!.paragraphLineHeightPx).toBeGreaterThan(typography!.paragraphPx * 1.7);
    const answerSurface = page.locator('.origin-chat-assistant');
    const answerBox = await answerSurface.boundingBox();
    expect(answerBox?.width).toBeLessThanOrEqual(832);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('does not automatically retry a transient transport failure', async ({ page }) => {
    let attempts = 0;
    await page.route('**/api/chat', async (route) => {
      attempts += 1;
      await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Temporary upstream failure' });
    });
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('一時的な通信障害では自動再試行しない');
    await page.getByTestId('start-request-button').click();

    // A raw edge-level 503 has no trusted provider failure code. It must use
    // the generic localized error, not claim that a provider retry budget was exhausted.
    // （待ち表示の仕様修正 2026-11-13 以降、同じ失敗文は常駐オリンの
    // 吹き出しにも失敗キューの間だけ出る。恒常表示側のアラートに
    // 絞って検証する。）
    await expect(page.getByTestId('origin-safe-waiting-state')).toBeVisible();
    await expect(page.getByTestId('origin-safe-waiting-state')).toContainText('エラーが発生しました。再度お試しください。');
    await expect(page.getByTestId('response-verification-details')).toHaveCount(0);
    expect(attempts).toBe(1);
  });

  test('batches fragmented streamed output without losing Japanese characters', async ({ page }) => {
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!url.endsWith('/api/chat')) return originalFetch(input, init);

        const bytes = new TextEncoder().encode('結論：描画バッチで滑らかに表示します。');
        return new Response(new ReadableStream({
          start(controller) {
            for (let index = 0; index < bytes.length; index += 1) {
              controller.enqueue(bytes.slice(index, index + 1));
            }
            controller.close();
          },
        }), { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      };
    });
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('日本語の分割ストリームを検証');
    await page.getByTestId('start-request-button').click();

    await expect(page.getByText('結論：描画バッチで滑らかに表示します。')).toBeVisible();
    // UI監査 #1：検証バッジは削除済み（表示の有無ではなく文字の欠落が対象）。
    await expect(page.getByTestId('response-verification-details')).toHaveCount(0);
  });

  test('shows the zero-cost congestion notice without a verified trace or client retry', async ({ page }) => {
    let attempts = 0;
    await page.route('**/api/chat', async (route) => {
      attempts += 1;
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'PROVIDER_RATE_LIMITED', retryable: true, retryAttempted: true }),
      });
    });
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('混雑時の安全案内を確認');
    await page.getByTestId('start-request-button').click();

    await expect(page.getByText('今、無料AIが混み合っています。入力した内容は残っています。少し待ってから、もう一度お試しください。')).toBeVisible();
    await expect(page.getByTestId('response-verification-details')).toHaveCount(0);
    expect(attempts).toBe(1);
  });

  test('opening settings never clears or reloads an active conversation', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/chat', route => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '設定を開いても残る回答です。',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('設定操作の回帰テスト');
    await page.getByTestId('start-request-button').click();
    const answer = page.getByText('設定を開いても残る回答です。', { exact: true });
    await expect(answer).toBeVisible();

    const beforeUrl = page.url();
    // 設定入口は PR-D でサイドバーへ集約された。モバイル幅では
    // ドロワーが閉じているため、開いてから設定ボタンを押す。
    if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
      await page.getByTestId('sidebar-toggle').click();
    }
    await page.getByTestId('sidebar-settings').click();
    await expect(page.getByRole('dialog', { name: /設定|Settings/i })).toBeVisible();
    await expect(answer).toBeVisible();
    expect(page.url()).toBe(beforeUrl);

    // Two close affordances share the name 設定を閉じる (header × and
    // the bottom exit row, Q19-02); address the header one by testid.
    await page.getByTestId('close-settings-button').click();
    await expect(answer).toBeVisible();
    // 新しい会話もサイドバー側にあるため、ドロワーを開いて確認する。
    if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
      await page.getByTestId('sidebar-toggle').click();
    }
    await expect(page.getByTestId('sidebar-new-conversation')).toBeVisible();
  });

  test('keeps the pristine mobile header minimal and never adds a New conversation button', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.route('**/api/chat', route => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '確認しました。' }));
    await page.goto('/');

    const header = page.locator('header.origin-header');
    const sidebarToggle = page.getByTestId('sidebar-toggle');
    const history = page.getByTestId('history-drawer-toggle');

    await expect(header).toContainText('ORIGIN');
    // 浮遊化（オーナー指示 2026-11-14）でオリンはヘッダー外の固定プレゼンスへ移った。
    // サイドバー導入（レイアウト段階1）で開閉ボタンが加わり、PR-D で
    // 設定ボタンがサイドバーへ集約された。ロゴのトップ遷移ボタン
    // （2026-12-16 オーナー指示）が加わり、ヘッダーのボタンは
    // サイドバーを開く／ロゴ／履歴の3つ。
    await expect(header.getByRole('button')).toHaveCount(3);
    await expect(header.getByRole('button', { name: 'ORIGIN トップ画面へ戻る' })).toBeVisible();
    // オリンはヘッダーの外（画面上部中央の浮遊プレゼンス）に1つだけ存在する。
    await expect(header.getByRole('button', { name: 'いまの作業を表示' })).toHaveCount(0);
    await expect(page.getByTestId('origin-orin-presence')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'いまの作業を表示' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '新しい会話を始める' })).toHaveCount(0);
    await expect(page.getByTestId('knowledge-map-toggle')).toHaveCount(0);
    for (const button of [sidebarToggle, history]) {
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(await button.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('nowrap');
      expect(await button.evaluate((element) => getComputedStyle(element).flexShrink)).toBe('0');
    }

    await page.getByTestId('origin-home-request').fill('会話を開始');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByRole('article', { name: 'ORIGINの回答' }).getByText('確認しました。', { exact: true })).toBeVisible();
    // 新しい会話はサイドバー側に集約されたため、使用後もヘッダーには
    // 現れない（PR-D）。ヘッダーのボタンは3つのまま（オリンはヘッダー
    // 外の浮遊プレゼンスのまま）。
    await expect(page.getByRole('button', { name: '新しい会話を始める' })).toHaveCount(0);
    await expect(header.getByRole('button')).toHaveCount(3);

    const headerWidth = await header.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(headerWidth.scroll).toBeLessThanOrEqual(headerWidth.client);

    await history.click();
    await expect(page.getByTestId('history-search-input')).toBeVisible();
    // UI監査 #6：ドロワー内のナレッジマップと「その他の表示」は削除され、
    // セッション一覧がそのまま表示される。
    await expect(page.getByTestId('history-session-list')).toBeVisible();
    await expect(page.getByText('その他の表示')).toHaveCount(0);
    await expect(page.getByTestId('knowledge-map-toggle')).toHaveCount(0);
  });

  test('restores a past conversation from a workspace through the unified shell header history', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route('**/api/chat', route => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '過去の会話への回答です。',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('過去の相談');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByText('過去の会話への回答です。', { exact: true })).toBeVisible();

    // 新しい会話を始めると、前の会話は履歴から復元できる過去の
    // セッションになる。
    if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
      await page.getByTestId('sidebar-toggle').click();
    }
    await page.getByTestId('sidebar-new-conversation').click();
    await expect(page.getByTestId('origin-home-request')).toBeVisible();

    // コード画面へ移動し、統一ヘッダー（バッチ6、仕様A）の履歴から
    // 復元すると、チャット画面へ戻ってその会話が開く。
    // P1-7第2段：メニュー選択はモードチップ付与のみ、送信で遷移する。
    await page.getByTestId('origin-add-menu-toggle').click();
    await page.getByRole('menuitem', { name: 'コード', exact: true }).click();
    await expect(page.getByTestId('composer-mode-chip')).toBeVisible();
    await expect(page).not.toHaveURL(/workspace=/);
    // 新しい会話の直後はホーム入力欄（origin-home-request）が正本。
    await page.getByTestId('origin-home-request').fill('集計スクリプトを作ってください');
    await page.getByTestId('start-request-button').click();
    await expect(page).toHaveURL(/workspace=coding/);
    await expect(page.getByTestId('origin-shell-header')).toBeVisible();
    await page.getByTestId('history-drawer-toggle').click();
    await page.getByTestId('history-session-item-0').click();
    await expect(page).not.toHaveURL(/workspace=/);
    await expect(page.getByText('過去の会話への回答です。', { exact: true })).toBeVisible();
  });

  test('opens the image generation panel from the sidebar image entry on any screen', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');

    // AIニュース画面からでも、画像項目を押すとチャットへ戻って
    // 画像生成パネルが開く（バッチ6、仕様B）。
    await page.getByTestId('sidebar-nav-ai-news').click();
    await expect(page).toHaveURL(/workspace=ai-news/);
    const imageEntry = page.getByTestId('sidebar-image');
    await expect(imageEntry).toBeVisible();
    expect(await imageEntry.getAttribute('aria-current')).toBeNull();
    await imageEntry.click();

    await expect(page).not.toHaveURL(/workspace=/);
    const panel = page.getByTestId('origin-image-generation-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: '画像を生成' })).toBeVisible();
  });
});

for (const width of [390, 834, 1440]) {
  test(`code answer controls stay usable at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const code = 'const message = "' + 'long-code-value-'.repeat(35) + '";';
    const content = '## 実装\n\n以下を利用できます。\n\n```ts\n' + code + '\n```';
    await page.route('**/api/chat', route => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: content }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('コードを表示してください');
    await page.getByTestId('start-request-button').click();
    await page.getByRole('button', { name: 'コードをコピー', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code + '\n');
    const wrap = page.getByRole('button', { name: '折り返し', exact: true });
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole('button', { name: '回答をコピー', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(content);
  });
}

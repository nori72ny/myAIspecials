import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// S3（会話履歴の端末内暗号化）以降、保存レコードは暗号化エンベロープ
// { version, iv, ciphertext } で IndexedDB に入る。検証は端末内キー
// （同じ DB の 'aes-gcm-256' レコード）で復号してから行い、検証の強度は
// 平文時代と変えない。平文の旧レコードはそのまま返す。
async function readDecryptedPrimarySnapshot(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('origin-personal-local', 1);
      request.onerror = () => reject(new Error('open failed'));
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const get = (key: string) => new Promise<unknown>((resolve, reject) => {
        const read = db.transaction('snapshots', 'readonly').objectStore('snapshots').get(key);
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(new Error('read failed'));
      });
      const raw = await get('primary');
      if (!raw || typeof raw !== 'object') return raw;
      const payload = raw as { iv?: unknown; ciphertext?: unknown };
      if (typeof payload.iv !== 'string' || typeof payload.ciphertext !== 'string') return raw;
      const key = await get('aes-gcm-256');
      if (!key) return raw;
      const decode = (value: string) => Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(payload.iv) }, key as CryptoKey, decode(payload.ciphertext));
      return JSON.parse(new TextDecoder().decode(plain)) as unknown;
    } finally {
      db.close();
    }
  });
}

test.describe('ORIGIN Personal 2.0 critical journey', () => {
  test('renders a focused core identity and a compact two-row command bar without starter-card noise', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('origin-core-logo')).toHaveCount(0);
    await expect(page.getByTestId('origin-orin-presence')).toBeVisible({ timeout: 15_000 });
    // サイドバー導入（レイアウト段階1）で、PC 幅ではブランド表示は
    // サイドバー最上部が担い、ヘッダー側のロックアップは隠れる
    // （設計メモ SIDEBAR_LAYOUT_DESIGN_2026-11-16 §5 判断点5）。
    await expect(page.getByTestId('origin-sidebar').getByRole('img', { name: 'ORIGIN' })).toBeVisible();
    await expect(page.locator('header').getByRole('img', { name: 'ORIGIN' })).toHaveCount(0);
    await expect(page.getByText('Personal 2.0', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '今日は何をしますか？' })).toBeVisible();
    const commandBar = page.getByTestId('origin-home-request');
    await expect(commandBar).toBeVisible();
    expect(Number.parseFloat(await commandBar.evaluate((element) => getComputedStyle(element).minHeight))).toBeGreaterThanOrEqual(44);
    const initialComposerHeight = await commandBar.evaluate((element) => element.closest('.origin-composer')!.getBoundingClientRect().height);
    // Two-row command bar (top-screen simplification spec §1,
    // 2026-11-29): the bar stacks the input row over a 44px action
    // rail. Nominal height = input 48 + gap 4 + rail 44 + padding
    // 16 + border 2 = 114px. The floor catches a lost rail (a
    // single-row bar measures ~66px); the cap catches a re-added
    // band or runaway growth (the retired single-row cap of 80px
    // cannot hold two rows by construction).
    expect(initialComposerHeight).toBeGreaterThanOrEqual(104);
    expect(initialComposerHeight).toBeLessThanOrEqual(128);
    // Two-row proof: the send action sits on the rail below the
    // input row, not beside the input.
    const inputBox = await commandBar.boundingBox();
    const sendBox = await page.getByTestId('start-request-button').boundingBox();
    expect(inputBox).not.toBeNull();
    expect(sendBox).not.toBeNull();
    expect(sendBox!.y).toBeGreaterThanOrEqual(inputBox!.y + inputBox!.height - 1);
    await expect(page.locator('[data-testid^="starter-"]')).toHaveCount(0);
    const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(accessibility.violations.filter((violation) => ['critical', 'serious'].includes(violation.impact ?? ''))).toEqual([]);
  });

  test('keeps interactive targets at least 44px square and grants previews only script execution', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '```html:touch-targets.html\n<main>Accessible isolated preview</main>\n```',
    }));
    await page.goto('/');

    const primaryControls = [
      page.getByTestId('history-drawer-toggle'),
      page.getByTestId('origin-add-menu-toggle'),
      page.getByTestId('start-request-button'),
    ];

    for (const control of primaryControls) {
      await expect(control).toBeVisible();
      const bounds = await control.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      await expect(control).toHaveCSS('min-width', '44px');
    }

    await page.getByTestId('origin-home-request').fill('44px の操作領域を検証');
    await page.getByTestId('start-request-button').click();
    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible({ timeout: 15_000 });

    for (const id of ['artifact-action-save', 'artifact-action-edit', 'artifact-action-details']) {
      const control = page.getByTestId(id);
      const bounds = await control.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      await expect(control).toHaveCSS('min-width', '44px');
    }
    await expect(page.getByTestId('artifact-action-share')).toHaveCount(0);
    await page.getByTestId('artifact-action-details').click();
    for (const id of ['artifact-action-share', 'artifact-action-bundle', 'preview-viewport-375']) {
      const control = page.getByTestId(id);
      await expect(control).toBeVisible();
      const bounds = await control.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
    }
    await page.getByTestId('artifact-action-details').click();
    const preview = workspace.getByTitle('プレビュー');
    await expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
    expect((await preview.getAttribute('sandbox'))?.split(/\s+/)).toEqual(['allow-scripts']);
    expect(await page.locator('script[src]').evaluateAll((scripts) => scripts.every((script) => new URL((script as HTMLScriptElement).src).origin === window.location.origin))).toBe(true);
  });

  test('shows the Orin presence as the first row of the conversation scroller while waiting for an answer (K-01 revision 2026-11-24)', async ({ page }) => {
    await page.route('**/api/chat', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '完了しました。' });
    });
    await page.goto('/');
    // プレゼンスの配置契約は K-01（2026-11-24、是正リスト
    // K-01 の選択肢 C）で確定した：オリンは会話スクローラの
    // 最初の通常フローの行として出る（姿＋名前タグのみ、状態
    // ピルは作業中だけ）。浮遊配置（メイン列内 absolute）は
    // 2026-11-20 10:10 の refine で採用されたが、スクロール
    // した本文が円盤の下を通り、止まると文字が隠れる問題が
    // 本番で再確認されたため廃止した。行としてスクローラの
    // 中にいる限り、オリンは本文と一緒に流れ、どのスクロール
    // 位置でも本文に重ならない。円盤の全体がヘッダー下端より
    // 下に見える形（2026-11-20 15:36 実機判定）も、行が
    // ヘッダーの下のスクローラ内にあるためそのまま保たれる。
    // ヘッダーにオリンは置かない。
    // 名前は 2026-11-24 のオーナー指示で、円盤の横の吹き出し
    // 型タグ「Orin」として常時出す（2026-11-15 の「名前
    // テキストは出さない」は撤回された。カード内表示も残る）。
    const presence = page.getByTestId('origin-orin-presence');
    await expect(presence).toBeVisible();
    await expect(page.getByTestId('origin-orin-presence-name')).toBeVisible();
    await expect(page.getByTestId('origin-orin-presence-name')).toHaveText('Orin');
    await expect(page.getByTestId('origin-orin-presence-status')).toHaveCount(0);
    await expect(presence).toHaveCSS('position', 'static');
    // スクローラの最初の要素子であること（行の位置の固定）。
    const presenceIsFirstRow = await presence.evaluate((element) => {
      const scroller = element.closest('.origin-chat-scroll');
      return Boolean(scroller && scroller.firstElementChild === element);
    });
    expect(presenceIsFirstRow).toBe(true);
    await expect(page.locator('.origin-header [data-testid="origin-cat-state"]')).toHaveCount(0);
    await page.getByTestId('origin-home-request').fill('考えてください');
    await page.getByTestId('start-request-button').click();
    // 作業中表示（2026-11-14、枠なし方式 2026-11-20 12:06）：
    // 全体画面ステージは使わず、上部中央のオリンが段階を
    // 一文で出す。会話内の1行表示も出ない。
    await expect(presence).toContainText('回答を準備しています');
    await expect(page.getByTestId('origin-orin-presence-status')).toBeVisible();
    await expect(page.getByTestId('origin-orin-bubble')).toHaveCount(0);
    await expect(page.getByTestId('origin-stage')).toHaveCount(0);
    await expect(page.getByTestId('origin-thinking')).toHaveCount(0);
    // 回答が終わるとピルだけが消え、姿は通常の大きさに戻って
    // 残る。作業中は自動縮小で小さくなる（2026-11-20 10:10）。
    await expect(page.getByTestId('origin-orin-presence-status')).toHaveCount(0, { timeout: 15_000 });
    await expect(presence).toBeVisible();
    // 行は会話ログより前に積まれ、メッセージと重ならない
    // （重なりゼロの構造確認：プレゼンスの下端は最初の
    // ユーザーメッセージの上端以下）。
    const presenceBox = await presence.boundingBox();
    const firstMessageBox = await page.locator('.origin-chat-user').first().boundingBox();
    expect(presenceBox).not.toBeNull();
    expect(firstMessageBox).not.toBeNull();
    expect(presenceBox!.y + presenceBox!.height).toBeLessThanOrEqual(firstMessageBox!.y + 1);
  });

  test('protects Japanese IME composition and keeps the composer available after answering', async ({ page }) => {
    let requests = 0;
    await page.route('**/api/chat', async (route) => {
      requests += 1;
      await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '変換確定後に回答しました。' });
    });
    await page.goto('/');
    const composer = page.getByTestId('origin-home-request');
    await composer.fill('日本語を変換中です');
    await composer.evaluate((element) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })));
    await composer.evaluate((element) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true });
      Object.defineProperty(event, 'keyCode', { value: 229 });
      element.dispatchEvent(event);
    });
    expect(requests).toBe(0);
    await composer.press('Control+Enter');
    await expect(page.getByText('変換確定後に回答しました。')).toBeVisible();
    expect(requests).toBe(1);
    // UI監査 #1：回答ごとの検証バッジ（「詳細」）は削除されたため、証拠
    // 範囲の開示アサーションは落とした。IME変換の保護と、回答後も
    // コンポーザーが使えることがこのテストの残りの意図。
    await expect(page.getByTestId('response-verification-details')).toHaveCount(0);
    await expect(page.locator('.safe-area-bottom .origin-composer')).toBeVisible();
  });

  test('interrupts an unfinished artifact and steers its continuation through the same free model', async ({ page }) => {
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      const state = window as Window & { originSteeringRequests?: Array<{ model: string; messages: Array<{ content: string }> }>; originSteeringAborted?: boolean };
      state.originSteeringRequests = [];
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.endsWith('/api/chat')) return originalFetch(input, init);
        state.originSteeringRequests?.push(JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: string }> });
        if (state.originSteeringRequests?.length === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('成果物を生成しています。\n```html:steered.html\n<main id="partial">Original draft</main>'));
              init?.signal?.addEventListener('abort', () => { state.originSteeringAborted = true; controller.error(new DOMException('Interrupted', 'AbortError')); }, { once: true });
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return new Response('方向修正を反映しました。\n```html:steered.html\n<main id="steered">Navy final</main>\n```', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }) as typeof fetch;
    });
    await page.goto('/');
    await expect(page.getByTestId('origin-home-request')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-origin-storage-state', 'ready');
    await page.getByTestId('origin-home-request').fill('成果物を作成してください');
    await page.getByTestId('start-request-button').click();
    const steering = page.getByTestId('artifact-live-steering');
    await expect(steering).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('artifact-live-steering-input').fill('落ち着いたネイビーに変更');
    await page.getByTestId('artifact-live-steering-submit').click();
    await expect(steering).toBeHidden();
    const workspace = page.getByTestId('artifact-workspace');
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('artifact-show-code').click();
    await expect(workspace).toContainText('Navy final');
    const state = await page.evaluate(() => {
      const current = window as Window & { originSteeringRequests?: Array<{ model: string; messages: Array<{ content: string }> }>; originSteeringAborted?: boolean };
      return { requests: current.originSteeringRequests, aborted: current.originSteeringAborted };
    });
    expect(state.aborted).toBe(true);
    expect(state.requests).toHaveLength(2);
    expect(state.requests?.map((request) => request.model)).toEqual(['google/gemma-4-31b-it:free', 'google/gemma-4-31b-it:free']);
    expect(state.requests?.[1]?.messages.at(-1)?.content).toContain('落ち着いたネイビーに変更');
    expect(state.requests?.[1]?.messages.at(-1)?.content).toContain('Original draft');
  });

  test('synchronizes semantic OKLCH design themes into an existing opaque-origin preview', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '```html:semantic-theme.html\n<main id="theme-target" style="color:var(--accent-primary)">Semantic preview</main>\n```' }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('テーマ同期を確認');
    await page.getByTestId('start-request-button').click();
    const preview = page.getByTestId('artifact-workspace').getByTitle('プレビュー');
    const sandbox = preview.contentFrame();
    await expect(sandbox.locator('html')).toHaveAttribute('data-origin-design-theme', 'minimal');
    await preview.evaluate((element) => { (window as Window & { originThemeFrame?: Window | null }).originThemeFrame = (element as HTMLIFrameElement).contentWindow; });
    const originalAccent = await sandbox.locator('html').evaluate((element) => getComputedStyle(element).getPropertyValue('--accent-primary').trim());
    // UI監査：成果物メニュー内の「デザインテーマ」入口
    // （artifact-open-design-settings）は削除され、テーマ変更は設定
    // ダイアログに一本化された。設定の入口は PR-D でサイドバーへ
    // 集約されたため、そこから開く。
    await page.getByTestId('sidebar-settings').click();
    await page.getByTestId('design-theme-luxury').click();
    await expect(page.locator('html')).toHaveAttribute('data-design-theme', 'luxury');
    await expect(sandbox.locator('html')).toHaveAttribute('data-origin-design-theme', 'luxury');
    const luxuryAccent = await sandbox.locator('html').evaluate((element) => getComputedStyle(element).getPropertyValue('--accent-primary').trim());
    expect(luxuryAccent).not.toBe(originalAccent);
    expect(await preview.evaluate((element) => (window as Window & { originThemeFrame?: Window | null }).originThemeFrame === (element as HTMLIFrameElement).contentWindow)).toBe(true);
    await page.getByTestId('design-theme-glass').click();
    await expect(sandbox.locator('html')).toHaveAttribute('data-origin-design-theme', 'glass');
    expect(await preview.evaluate((element) => (window as Window & { originThemeFrame?: Window | null }).originThemeFrame === (element as HTMLIFrameElement).contentWindow)).toBe(true);
    await expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /connect-src 'none'/);
  });

  test('auto-corrects low contrast and unnamed buttons inside the isolated artifact sandbox', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '```html:a11y-auto-lint.html\n<main style="background:#777"><p id="low-contrast" style="color:#777">Important result</p><button id="unnamed-button"><svg aria-hidden="true" viewBox="0 0 10 10"><path d="M1 5h8"/></svg></button></main>\n```',
    }));
    await page.goto('/');
    await expect(page.getByTestId('origin-home-request')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-origin-storage-state', 'ready');
    await page.getByTestId('origin-home-request').fill('アクセシビリティ補正を確認');
    await page.getByTestId('start-request-button').click();
    const preview = page.getByTestId('artifact-workspace').getByTitle('プレビュー');
    const sandbox = preview.contentFrame();
    await expect(sandbox.locator('html')).toHaveAttribute('data-origin-a11y-checked', 'true');
    await expect(sandbox.locator('html')).toHaveAttribute('data-origin-a11y-contrast-fixes', '1');
    await expect(sandbox.locator('html')).toHaveAttribute('data-origin-a11y-name-fixes', '1');
    await expect(sandbox.locator('#low-contrast')).toHaveAttribute('data-origin-contrast-fixed', 'true');
    await expect(sandbox.locator('#unnamed-button')).toHaveAttribute('aria-label', '操作ボタン 1');
    expect(await sandbox.locator('#low-contrast').evaluate((element) => getComputedStyle(element).color)).not.toBe('rgb(119, 119, 119)');
    await expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /connect-src 'none'/);
  });

  test('uses translated artifact controls, HTML MIME download, and a locked-down preview sandbox', async ({ page }) => {
    await page.addInitScript(() => {
      const originalCreateObjectURL = URL.createObjectURL.bind(URL);
      (window as Window & { originBlobTypes?: string[] }).originBlobTypes = [];
      URL.createObjectURL = ((blob: Blob) => {
        (window as Window & { originBlobTypes?: string[] }).originBlobTypes?.push(blob.type);
        return originalCreateObjectURL(blob);
      }) as typeof URL.createObjectURL;
    });
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '成果物を作成しました。\n```html:preview.html\n<a href="https://example.invalid">ORIGIN Personal 2.0 preview</a>\n```' }));
    await page.goto('/');
    const workspace = page.getByTestId('artifact-workspace');
    const requestInput = page.getByTestId('origin-home-request');
    const startButton = page.getByTestId('start-request-button');
    for (let attempt = 0; attempt < 5 && !(await workspace.isVisible().catch(() => false)); attempt += 1) {
      await requestInput.fill('成果物を作成したい');
      await page.waitForTimeout(150);
      await startButton.evaluate((button) => {
        if (!(button instanceof HTMLButtonElement) || button.disabled) throw new Error('request button is not ready');
        button.click();
      }).catch(() => undefined);
      await workspace.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => undefined);
    }
    await expect(workspace).toBeVisible({ timeout: 15_000 });
    const preview = workspace.getByTitle('プレビュー');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(preview).toHaveAttribute('src', '/origin-artifact-sandbox.html');
    await expect(preview).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /default-src 'none';/);
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /window\.open=function/);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '成果物を保存' }).click();
    await expect((await download).suggestedFilename()).toBe('preview.html');
    await expect.poll(() => page.evaluate(() => (window as Window & { originBlobTypes?: string[] }).originBlobTypes ?? [])).toContain('text/html;charset=utf-8');
    await page.getByRole('button', { name: '成果物を閉じる' }).click();
    await expect(workspace).toBeHidden();
  });

  test('runs authored scripts against isolated Storage while keeping opaque-origin Storage isolated and network silent', async ({ page }) => {
    const outbound: string[] = [];
    page.on('request', (request) => { if (request.url().includes('origin-egress.invalid')) outbound.push(request.url()); });
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '```html:isolated-storage.html\n<main id="storage-result">Waiting</main><script>localStorage.setItem("habit","done");sessionStorage.setItem("session","isolated");document.getElementById("storage-result").textContent=localStorage.getItem("habit");fetch("https://origin-egress.invalid/blocked").catch(function(){});</script>\n```',
    }));
    await page.goto('/');
    await expect(page.getByTestId('origin-home-request')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-origin-storage-state', 'ready');
    await page.evaluate(() => localStorage.setItem('origin-parent-secret', 'parent-only'));
    await page.getByTestId('origin-home-request').fill('保存できる習慣トラッカーを作成');
    await page.getByTestId('start-request-button').click();
    const preview = page.getByTestId('artifact-workspace').getByTitle('プレビュー');
    await expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
    const sandbox = preview.contentFrame();
    // DR-I02 (§92 follow-up): the authored script RUNS now —
    // the preview executes the artifact inside the sandbox — so
    // #storage-result reads back what the script stored. What
    // must still hold is the isolation: the script's storage
    // lands on the polyfill (never the parent's), the parent
    // secret is invisible, and nothing leaves the frame.
    await expect(sandbox.locator('#storage-result')).toHaveText('done');
    expect(await sandbox.locator('body').evaluate(() => ({
      habit: (localStorage.setItem('habit', 'test-only'), localStorage.getItem('habit')),
      session: (sessionStorage.setItem('session', 'test-isolated'), sessionStorage.getItem('session')),
      parentSecret: localStorage.getItem('origin-parent-secret'),
      key: localStorage.key(0),
      length: localStorage.length,
      authoredScriptRan: document.getElementById('storage-result')?.textContent !== 'Waiting',
    }))).toEqual({ habit: 'test-only', session: 'test-isolated', parentSecret: null, key: 'habit', length: 1, authoredScriptRan: true });
    expect(await page.evaluate(() => localStorage.getItem('origin-parent-secret'))).toBe('parent-only');
    expect(outbound).toEqual([]);
  });

  test('packages all generated artifacts into one offline ZIP download', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '成果物を作成しました。\n```html:bundle.html\n<main>Bundle preview</main>\n```\n```css:bundle.css\nmain { color: cyan; }\n```' }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('複数成果物を作成');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByTestId('artifact-workspace')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('artifact-action-details').click();
    const download = page.waitForEvent('download');
    await page.getByTestId('artifact-action-bundle').click();
    const downloaded = await download;
    await expect(downloaded.suggestedFilename()).toMatch(/^origin-artifact-package-\d{4}-\d{2}-\d{2}\.zip$/);
    const archive = await downloaded.createReadStream();
    let bytes = Buffer.alloc(0);
    for await (const chunk of archive) bytes = Buffer.concat([bytes, Buffer.from(chunk)]);
    const archiveText = bytes.toString('utf8');
    expect(archiveText).toContain('manifest.json');
    expect(archiveText).toContain('"algorithm": "SHA-256"');
    expect(archiveText).toMatch(/"sha256": "[a-f0-9]{64}"/);
    expect(archiveText).toContain('"exportedAt":');
  });

  test('embeds an offline SHA-256 integrity manifest in standalone HTML downloads', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '```html:integrity.html\n<!doctype html><html><body><main>Integrity export</main></body></html>\n```' }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('整合性付きHTMLを作成');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByTestId('artifact-workspace')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('artifact-action-export-menu').click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('artifact-export-html').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.html$/);
    const stream = await download.createReadStream();
    let bytes = Buffer.alloc(0);
    for await (const chunk of stream) bytes = Buffer.concat([bytes, Buffer.from(chunk)]);
    const html = bytes.toString('utf8');
    expect(html).toContain('id="origin-export-manifest"');
    expect(html).toContain('data-filename="manifest.json"');
    expect(html).toContain('"algorithm": "SHA-256"');
    expect(html).toMatch(/"sha256": "[a-f0-9]{64}"/);
    expect(html).not.toContain('<script src=');
  });

  test('exports an artifact locally as HTML, SVG, PNG, Markdown, and JSON', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '```html:multi-format.html\n<main><h1>Multi format export</h1></main>\n```' }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('多形式エクスポートを作成');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByTestId('artifact-workspace')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('artifact-action-details').click();
    for (const [format, extension] of [['html', 'html'], ['svg', 'svg'], ['png', 'png'], ['markdown', 'md'], ['json', 'json']] as const) {
      await page.getByTestId('artifact-action-export-menu').click();
      await expect(page.getByTestId('artifact-export-menu')).toBeVisible();
      const downloadPromise = page.waitForEvent('download');
      await page.getByTestId(`artifact-export-${format}`).click();
      await expect((await downloadPromise).suggestedFilename()).toMatch(new RegExp(`\\.${extension}$`));
    }
  });

  test('restores a local archived conversation from the history drawer session list', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'セッションを整理しました。' }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('復元対象のローカルセッション');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByText('セッションを整理しました。')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('sidebar-new-conversation').click();
    await page.getByTestId('history-drawer-toggle').click();
    // UI監査 #6：ドロワー内のナレッジマップと「その他の表示」は削除された。
    // 復元は履歴一覧のセッション項目から直接行う（復元処理自体は従来どおり
    // requestAnimationFrame 経由でスケジュールされる）。
    await expect(page.getByTestId('history-session-item-0')).toContainText('復元対象のローカルセッション');
    await page.getByTestId('history-session-item-0').click();
    await expect(page.getByRole('article', { name: 'あなたの依頼' }).filter({ hasText: '復元対象のローカルセッション' })).toBeVisible();
  });

  test('migrates legacy localStorage to IndexedDB and persists generated artifact revisions locally', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('origin_personal_history', JSON.stringify({ version: 1, messages: [{ id: 'legacy-1', role: 'user', content: 'IndexedDBへ移行する履歴' }] }));
      localStorage.setItem('origin_personal_sessions', JSON.stringify([{ id: 'legacy-session', title: '旧セッション', createdAt: 1, messages: [{ id: 'legacy-1', role: 'user', content: 'IndexedDBへ移行する履歴' }] }]));
    });
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '成果物を保存します。\n```html:persisted.html\n<main>Persisted artifact</main>\n```' }));
    await page.goto('/');
    // 起動時は必ずトップ画面から始める（オーナー指示 2026-11-09）。移行した
    // 前回の会話は自動では開かず、履歴セッションとして退避される。
    await expect(page.getByTestId('origin-home-request')).toBeVisible();
    // Opening version 1 before the app's idle migration creates a schema-less
    // database. Wait for successful storage initialization before inspecting it.
    await expect(page.locator('html')).toHaveAttribute('data-origin-storage-state', 'ready');
    await expect.poll(async () => {
      const snapshot = await readDecryptedPrimarySnapshot(page);
      const legacy = await page.evaluate(() => localStorage.getItem('origin_personal_history'));
      return { legacy, snapshot };
    }).toMatchObject({ legacy: null, snapshot: { messages: [], sessions: [{ id: 'legacy-session', messages: [{ content: 'IndexedDBへ移行する履歴' }] }] } });
    // 退避された会話は履歴ドロワーから明示的に選んで復元する。
    await page.getByTestId('history-drawer-toggle').click();
    await page.getByTestId('history-search-input').fill('IndexedDB');
    await expect(page.getByTestId('history-search-results')).toContainText('旧セッション');
    await page.getByTestId('history-search-result-0').click();
    await expect(page.getByText('IndexedDBへ移行する履歴')).toBeVisible();
    await page.getByTestId('origin-chat-request').fill('成果物を生成');
    await page.getByTestId('origin-chat-request').press('Control+Enter');
    await expect(page.getByTestId('artifact-workspace')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => readDecryptedPrimarySnapshot(page)).toMatchObject({ artifacts: [expect.objectContaining({ title: 'persisted.html', content: expect.stringContaining('<main>Persisted artifact</main>') })] });
  });

  test('searches IndexedDB-backed sessions and artifact code locally from the history drawer', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('origin_personal_history', JSON.stringify({ version: 1, messages: [{ id: 'legacy-search', role: 'user', content: '検索可能なIndexedDB会話' }] }));
      localStorage.setItem('origin_personal_sessions', JSON.stringify([{ id: 'search-session', title: '検索用セッション', createdAt: 1, messages: [{ id: 'legacy-search', role: 'user', content: '検索可能なIndexedDB会話' }] }]));
    });
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '```html:searchable.html\n<main>Artifact Search Needle</main>\n```' }));
    await page.goto('/');
    // 起動時は必ずトップ画面から始めるため、新規の依頼はホームの入力欄から送る。
    await page.getByTestId('origin-home-request').fill('成果物を追加');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByTestId('artifact-workspace')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: '成果物を閉じる' }).click();
    await page.waitForTimeout(250);
    await page.getByTestId('history-drawer-toggle').click();
    const search = page.getByTestId('history-search-input');
    await search.fill('IndexedDB');
    await expect(page.getByTestId('history-search-results')).toContainText('検索用セッション');
    await search.fill('Artifact Search Needle');
    await expect(page.getByTestId('history-search-results')).toContainText('searchable.html');
  });

  test('prioritizes three artifact actions, reveals details on demand, and recovers a sandbox runtime error', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '成果物を作成しました。\n```html:unstable.html\n<main>Last known good UI</main>\n```',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('不安定な成果物を作成');
    await page.getByTestId('start-request-button').click();
    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('artifact-action-save')).toBeVisible();
    await expect(page.getByTestId('artifact-action-edit')).toBeVisible();
    await expect(page.getByTestId('artifact-action-details')).toBeVisible();
    await expect(page.getByTestId('artifact-action-edit')).toHaveText('✏️ 編集');
    await expect(page.getByTestId('artifact-action-save')).toHaveText('📥 保存');
    await expect(page.getByTestId('artifact-action-share')).toHaveCount(0);
    for (const control of ['artifact-action-save', 'artifact-action-edit', 'artifact-action-details']) {
      await expect(page.getByTestId(control)).toHaveClass(/min-h-11/);
      await expect(page.getByTestId(control)).toHaveClass(/min-w-11/);
    }
    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('artifact-action-copy')).toBeVisible();
    await expect(page.getByTestId('artifact-action-share')).toBeVisible();
    await expect(page.getByTestId('artifact-action-share')).toContainText('共有');
    await page.getByTestId('artifact-action-details').click();
    const preview = workspace.getByTitle('プレビュー');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('data-origin-loaded', 'true');
    const sandbox = preview.contentFrame();
    await expect(sandbox.locator('body')).toBeVisible();
    // DR-I02 (§92 follow-up): the error must be a GENUINE runtime
    // error, not a forged boundary message. The old version of
    // this test posted ORIGIN_SANDBOX_BOUNDARY ready/runtime-error
    // straight from the frame — exactly the forgery the channel
    // token now rejects — so the boundary never appeared. Here
    // the artifact itself throws, the bridge reports it with
    // its registered token, and the boundary must show.
    // The code editor only exists in direct-editing mode, so
    // enter it first (the same entry as the direct-editing
    // tests), then open the code view and replace the artifact
    // with a throwing script.
    await page.getByTestId('artifact-action-edit').click();
    await expect(page.getByTestId('artifact-action-edit')).toHaveAttribute('aria-pressed', 'true');
    // Entering edit mode remounts the preview (the srcDoc gains
    // the direct-touch markup), so wait for THAT document's
    // clean-load confirmation — the bridge reports ready 120ms
    // after the frame's load event — before replacing the
    // content: otherwise the remount that carries the throwing
    // script replaces the frame before any ready arrives, no
    // last-known-good revision exists, and the restore control
    // stays disabled.
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'コードを表示' }).click();
    const editor = page.getByTestId('artifact-code-editor');
    await editor.fill('<main>Last known good UI</main><script>throw new Error("unstable preview")</script>');
    await page.getByTestId('artifact-code-apply').click();
    const boundary = page.getByTestId('sandbox-runtime-boundary');
    await expect(boundary).toBeVisible({ timeout: 15_000 });
    await expect(boundary).toContainText('プレビューでエラーが起きました。');
    const restore = page.getByTestId('restore-last-known-good');
    await expect(restore).toBeEnabled();
    await restore.click();
    await expect(boundary).toBeHidden();
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /Last known good UI/);
    await expect(preview).not.toHaveAttribute('data-origin-srcdoc', /unstable preview/);
  });

  test('switches preview viewports and presents multi-slide artifacts with keyboard navigation', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '成果物を作成しました。\n```html:deck.html\n<section class="slide">Slide one</section><section class="slide">Slide two</section>\n```',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('プレゼン資料を作成');
    await page.getByTestId('start-request-button').click();
    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible({ timeout: 15_000 });
    const preview = workspace.getByTitle('プレビュー');
    const sandbox = preview.contentFrame();
    await expect(sandbox.locator('body')).toBeVisible();
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('preview-viewport-375').click();
    await expect(preview).toHaveAttribute('style', /width: 375px/);
    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('preview-viewport-375')).toContainText('375px');
    await page.getByTestId('preview-viewport-768').click();
    await expect(preview).toHaveAttribute('style', /width: 768px/);
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('preview-viewport-fluid').click();
    await expect(preview).toHaveAttribute('style', /width: 100%/);
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('presentation-mode-toggle').click();
    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('presentation-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(sandbox.getByText('Slide one')).toBeVisible();
    await expect(sandbox.getByText('Slide two')).toBeHidden();
    await page.keyboard.press('ArrowRight');
    await expect(sandbox.getByText('Slide one')).toBeHidden();
    await expect(sandbox.getByText('Slide two')).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(sandbox.getByText('Slide one')).toBeVisible();
    await expect(sandbox.getByText('Slide two')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('presentation-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
  });

  test('edits preview text through Direct Touch and records an immutable new revision', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '成果物を作成しました。\n```html:direct-touch.html\n<main><p>Original editable text</p></main>\n```',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('直接編集できる成果物を作成');
    await page.getByTestId('start-request-button').click();
    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('artifact-action-edit').click();
    await expect(page.getByTestId('artifact-action-edit')).toHaveAttribute('aria-pressed', 'true');
    const preview = workspace.getByTitle('プレビュー');
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /data-origin-direct-touch-root/);
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /ORIGIN_DIRECT_TOUCH/);
    const sandbox = preview.contentFrame();
    await expect(sandbox.locator('[data-origin-direct-touch-root]')).toBeVisible();
    const target = sandbox.getByText('Original editable text');
    await target.click();
    await expect(target).toHaveAttribute('contenteditable', 'plaintext-only');
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /oninput=/);
    await sandbox.locator('body').evaluate(() => parent.postMessage({ source: 'ORIGIN_DIRECT_TOUCH', type: 'commit', edits: [{ index: 0, text: 'Edited locally' }], timestamp: Date.now() }, '*'));
    await expect(page.getByText('更新あり', { exact: true })).toBeVisible();
    await expect(page.getByText('更新あり', { exact: true })).toBeVisible();
    await expect(workspace.getByTitle('プレビュー')).toHaveAttribute('data-origin-srcdoc', /Edited locally/);
    await expect(workspace.getByTitle('プレビュー')).toHaveAttribute('sandbox', 'allow-scripts');
  });

  test('assists direct source editing and prevents malformed HTML revisions', async ({ page }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '成果物を作成しました。\n```html:smart-assist.html\n<main><p>Original source</p></main>\n```',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('構文アシスト付き成果物を作成');
    await page.getByTestId('start-request-button').click();
    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('artifact-action-edit').click();
    await page.getByRole('button', { name: 'コードを表示' }).click();
    const editor = page.getByTestId('artifact-code-editor');
    await editor.fill('<main><section>Broken</main>');
    await expect(page.getByTestId('artifact-code-syntax-status')).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId('artifact-code-apply')).toBeDisabled();
    await page.getByTestId('artifact-action-edit').click();
    await expect(page.getByTestId('artifact-action-edit')).toHaveAttribute('aria-pressed', 'true');
    await editor.fill('<main></main>');
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await editor.pressSequentially('<section>');
    await expect(editor).toHaveValue('<main><section></section></main>');
    await expect(page.getByTestId('artifact-code-apply')).toBeEnabled();
    await page.getByTestId('artifact-code-apply').click();
    await expect(page.getByText('更新あり', { exact: true })).toBeVisible();
    await expect(workspace.getByTitle('プレビュー')).toHaveAttribute('data-origin-srcdoc', /<section><\/section>/);
    await expect(workspace.getByTitle('プレビュー')).toHaveAttribute('sandbox', 'allow-scripts');
  });

  test('discards paid successful responses and shows an unverified-cost safe-waiting state', async ({ page }) => {
    const model = 'google/gemma-4-31b-it:free';
    await page.route('**/api/chat', async (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: 'NEVER DISPLAY THIS PAID RESPONSE',
        routing: {
          modelId: model,
          freeOnly: true,
          cost: 0.01,
          actualCostUsd: 0.01,
          estimatedCostUsd: 0,
          usage: { costUsd: 0.01 },
          providerRouting: { requestedModel: model, servedModel: model, fallbackUsed: false },
        },
      }),
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('無料条件の安全網を確認');
    await page.getByTestId('start-request-button').click();
    const safeWaiting = page.getByTestId('origin-safe-waiting-state');
    await expect(safeWaiting).toContainText('無料で使えることを確認できなかったため、回答を表示できませんでした');
    await expect(safeWaiting).not.toContainText('$0.00');
    await expect(page.getByText('NEVER DISPLAY THIS PAID RESPONSE')).toHaveCount(0);
    await expect(page.getByTestId('origin-thinking')).toHaveCount(0);
  });

  test('visualizes changes using natural-language controls and keeps local artifact export available offline', async ({ page, context }) => {
    await page.route('**/api/chat', async (route) => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: '```html:visual-diff.html\n<main><p>Original visual text</p></main>\n```' }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('差分対象を作成');
    await page.getByTestId('start-request-button').click();
    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible({ timeout: 15_000 });
    const preview = workspace.getByTitle('プレビュー');
    const sandbox = preview.contentFrame();
    // DR-I02 (§92 follow-up): a Direct Touch commit is only
    // legitimate while direct-editing mode is active — the old
    // version of this test posted the commit straight from the
    // frame without entering edit mode, which is exactly the
    // forgery the mode gate now rejects. Enter edit mode first.
    await page.getByTestId('artifact-action-edit').click();
    await expect(page.getByTestId('artifact-action-edit')).toHaveAttribute('aria-pressed', 'true');
    await sandbox.locator('body').evaluate(() => parent.postMessage({ source: 'ORIGIN_DIRECT_TOUCH', type: 'commit', edits: [{ index: 0, text: 'Updated visual text' }], timestamp: Date.now() }, '*'));
    await expect(page.getByText('更新あり', { exact: true })).toBeVisible();
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('artifact-visual-diff-toggle').click();
    await expect(page.getByTestId('artifact-visual-diff')).toContainText('Updated visual text');
    await context.setOffline(true);
    await expect(page.getByTestId('artifact-offline-status')).toBeVisible();
    await page.getByTestId('artifact-action-details').click();
    const download = page.waitForEvent('download');
    await page.getByTestId('artifact-action-bundle').click();
    await expect((await download).suggestedFilename()).toMatch(/\.zip$/);
    await context.setOffline(false);
  });

  test('accepts multiple text drag-and-drop attachments and rejects files over 5MB or totals over 10MB', async ({ page }) => {
    await page.goto('/');
    const homeRequest = page.getByTestId('origin-home-request');
    await homeRequest.evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['hello origin'], 'note.txt', { type: 'text/plain' }));
      transfer.items.add(new File(['more context'], 'context.md', { type: 'text/markdown' }));
      element.parentElement?.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
    });
    await expect(page.getByText(/添付: note.txt/)).toBeVisible();
    await expect(page.getByText(/添付: context.md/)).toBeVisible();
    await homeRequest.evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.txt', { type: 'text/plain' }));
      element.parentElement?.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
    });
    await expect(page.getByRole('alert')).toContainText('5MB以下');
    await homeRequest.evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(5 * 1024 * 1024)], 'first.txt', { type: 'text/plain' }));
      transfer.items.add(new File([new Uint8Array(5 * 1024 * 1024)], 'second.txt', { type: 'text/plain' }));
      element.parentElement?.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
    });
    await expect(page.getByRole('alert')).toContainText('合計は10MB以下');
  });

  test('keeps settings, language, system theme, and history controls available', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('sidebar-settings').click();
    const settingsDialog = page.getByRole('dialog', { name: /設定|Settings/i });
    await expect(settingsDialog).toBeVisible();
    await page.getByRole('button', { name: 'システム設定' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', /light|dark/);
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: 'What are we working on today?' })).toBeVisible();
    await expect(settingsDialog.getByRole('button', { name: 'Export' })).toBeVisible();
    await expect(settingsDialog.getByRole('button', { name: 'Import' })).toBeVisible();
    await expect(settingsDialog.getByRole('button', { name: 'Start new' })).toBeVisible();
    await page.getByTestId('close-settings-button').click();
    await expect(settingsDialog).toBeHidden();
  });

  test('reflows the Personal 2.0 workspace at mobile width without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByTestId('origin-core-logo')).toHaveCount(0);
    await expect(page.getByTestId('origin-home-request')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});

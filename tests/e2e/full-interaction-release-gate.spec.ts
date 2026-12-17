import { expect, test } from '@playwright/test';

const widths = [
  { name: 'mobile-320', width: 320, height: 568 },
  { name: 'mobile-375', width: 375, height: 812 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'desktop-1440', width: 1440, height: 900 },
] as const;

async function installStableWorkspaceRoutes(page: import('@playwright/test').Page) {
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
}

async function assertSurfaceContract(page: import('@playwright/test').Page, viewportWidth: number, diagnosticLabel?: string) {
  try {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  } catch (error) {
    console.log(`::notice title=scroll-diagnostic-${viewportWidth}::${JSON.stringify(await page.evaluate(() => [window.innerWidth, document.documentElement.clientWidth, document.documentElement.scrollWidth, document.body.scrollWidth]))}`);
    throw error;
  }
  // Geometry must be measured on the settled layout, not mid
  // font-swap: the brand webfont arriving after first paint reflows
  // chip/button widths, and a single-shot audit in that window
  // misreports transient geometry as a contract defect (CI-only
  // mobile-375 failure on PR #1827, where the font arrives later
  // than on a warm local cache). Wait for fonts, then poll the
  // audit until the contract holds; the contract itself is
  // unchanged and a settled violation still fails with its detail.
  if (diagnosticLabel) console.log(`::notice title=audit-step-${diagnosticLabel}::scroll ok, awaiting fonts`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  if (diagnosticLabel) console.log(`::notice title=audit-step-${diagnosticLabel}::fonts ready`);

  const collectAudit = () => page.locator('button, a[href]').evaluateAll((elements) => elements
    .filter((element) => {
      const node = element as HTMLElement;
      // Controls inside a closed drawer/sheet are not auditable: the
      // container is inert and aria-hidden, so users can neither
      // operate nor perceive them. The drawer's close transition
      // flips visibility 300ms after the slide-out starts, so during
      // that window geometry alone would misreport the drawer's own
      // controls as off-screen defects (surfaced by PR #1407, whose
      // flows close the drawer right before several audits).
      if (node.closest('[inert], [aria-hidden="true"]')) return false;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
    })
    .map((element) => {
      const node = element as HTMLElement;
      const rect = node.getBoundingClientRect();
      const name = (node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || '').replace(/\s+/g, ' ').trim();
      const href = element instanceof HTMLAnchorElement ? element.getAttribute('href') || '' : '';
      // Horizontal bounds for this control. The default is the
      // viewport: no control may escape the page layout (page-level
      // overflow itself is asserted separately above). One designed
      // exception (top-screen simplification spec §3, 2026-11-29):
      // a control inside a horizontally scrollable rail — the
      // starter-chip row — is reachable by scrolling the rail, so
      // its bounds are the rail's own content extent, provided the
      // rail itself lies inside the viewport. A control outside
      // both the viewport and any such rail still fails.
      let boundsLeft = -1;
      let boundsRight = window.innerWidth + 1;
      let ancestor = node.parentElement;
      while (ancestor && ancestor !== document.body) {
        const ancestorStyle = getComputedStyle(ancestor);
        if ((ancestorStyle.overflowX === 'auto' || ancestorStyle.overflowX === 'scroll')
          && ancestor.scrollWidth > ancestor.clientWidth + 1) {
          const ancestorRect = ancestor.getBoundingClientRect();
          if (ancestorRect.left >= -1 && ancestorRect.right <= window.innerWidth + 1) {
            const contentLeft = ancestorRect.left - ancestor.scrollLeft;
            boundsLeft = contentLeft - 1;
            boundsRight = contentLeft + ancestor.scrollWidth + 1;
          }
          break;
        }
        ancestor = ancestor.parentElement;
      }
      return {
        tag: element.tagName,
        name,
        href,
        disabled: element instanceof HTMLButtonElement ? element.disabled : false,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        boundsLeft,
        boundsRight,
      };
    }));

  const violationsOf = (audit: Awaited<ReturnType<typeof collectAudit>>) => {
    const violations: string[] = [];
    if (audit.length === 0) violations.push('audit found no interactive controls');
    for (const item of audit) {
      if (item.name === '') violations.push(`interactive control must have an accessible name: ${JSON.stringify(item)}`);
      if (item.left < item.boundsLeft) violations.push(`${item.name} left edge ${item.left} < ${item.boundsLeft}: ${JSON.stringify(item)}`);
      if (item.right > item.boundsRight) violations.push(`${item.name} right edge ${item.right} > ${item.boundsRight}: ${JSON.stringify(item)}`);
      if (viewportWidth <= 768 && item.tag === 'BUTTON') {
        // A control that is exactly 44px by design can measure 43.999996px
        // under a transformed ancestor (float32 ULP dust in
        // getBoundingClientRect). The 0.01px tolerance absorbs only that
        // measurement dust and does not change the 44px design contract
        // itself (same treatment as the #1405 close-button audit).
        if (item.height < 44 - 0.01) violations.push(`${item.name} mobile tap height ${item.height} < 44: ${JSON.stringify(item)}`);
      }
      if (item.tag === 'A') {
        if (item.href === '') violations.push(`${item.name} link destination is empty: ${JSON.stringify(item)}`);
        if (/^https?:/i.test(item.href) && !item.href.startsWith('https://')) violations.push(`${item.name} external link must be HTTPS: ${JSON.stringify(item)}`);
      }
    }
    return violations;
  };

  let lastViolations: string[] = [];
  try {
    await expect.poll(async () => {
      lastViolations = violationsOf(await collectAudit());
      return lastViolations;
    }, { timeout: 10_000 }).toEqual([]);
  } catch (error) {
    // Temporary CI diagnostic (PR #1827): surface the settled
    // violations as a check annotation, since the github reporter
    // summary does not carry the assertion detail.
    console.log(`::notice title=audit-diagnostic-${viewportWidth}::${JSON.stringify(lastViolations).slice(0, 3000)}`);
    throw error;
  }
  expect(lastViolations).toEqual([]);
}

test.describe('ORIGIN full interaction and visual-consistency release gate', () => {
  for (const viewport of widths) {
    test(`top-level surfaces keep navigation and controls production-grade on ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await installStableWorkspaceRoutes(page);

      // 起動時は必ずトップ画面から始める（オーナー指示 2026-11-09）ため、
      // 各ワークスペースへはURL直指定ではなくアプリ内メニューから入る。
      const surfaces = [
        { menuLabel: null, heading: '今日は何をしますか？' },
        { menuLabel: 'オリンにおまかせ', heading: 'オリンにおまかせ' },
        { menuLabel: 'コード', heading: 'コードを作る・直す' },
        // 「作る」はオーナー決定（2026-11-12）で「+」メニューから隠したため、
        // メニュー経由の対象面には含めない（パネル自体の検証は
        // creative-panel-v15.spec.ts が会話経由の経路で担う）。
      ];

      await page.goto('/');
      for (const surface of surfaces) {
        if (surface.menuLabel) {
          await page.getByTestId('origin-add-menu-toggle').click();
          await page.getByRole('menuitem', { name: surface.menuLabel, exact: true }).click();
        }
        await expect(page.getByRole('heading', { name: surface.heading })).toBeVisible({ timeout: 15_000 });
        await assertSurfaceContract(page, viewport.width);

        if (viewport.width <= 390) {
          const visibleFormControl = page.locator('textarea:visible, input:visible, select:visible').first();
          if (await visibleFormControl.count()) {
            const fontSize = await visibleFormControl.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
            expect(fontSize).toBeGreaterThanOrEqual(16);
          }
        }

        const main = page.locator('main').first();
        if (await main.count()) {
          const typography = await main.evaluate((element) => {
            const style = getComputedStyle(element);
            return { fontFamily: style.fontFamily, color: style.color };
          });
          expect(typography.fontFamily).not.toBe('');
          expect(typography.color).not.toBe('');
        }

        if (surface.menuLabel) {
          // 「← 会話」は PR-D で廃止。サイドバーから会話へ戻る。
          if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
            await page.getByTestId('origin-shell-header').getByTestId('sidebar-toggle').click();
          }
          await page.getByTestId('sidebar-nav-chat').click();
          await expect(page).not.toHaveURL(/workspace=/);
          await expect(page.getByTestId('origin-home-request')).toBeVisible();
        }
      }
      if (viewport.name === 'mobile-375') console.log(`::notice title=step-${viewport.name}::research mode start`);

      // 詳しく調べるは専用画面ではなくチャット内モード（2026-11-09）。
      // 旧検証（見出し「詳しく調べる」の画面と「会話に戻る」）は、モード
      // バナーの出現・画面不変・「モードをやめる」による消去の検証に置き換える。
      await page.getByTestId('origin-add-menu-toggle').click();
      await page.getByRole('menuitem', { name: '詳しく調べる', exact: true }).click();
      await expect(page.getByTestId('research-mode')).toBeVisible();
      if (viewport.name === 'mobile-375') console.log(`::notice title=step-${viewport.name}::research banner visible widths=${JSON.stringify(await page.evaluate(() => [window.innerWidth, document.documentElement.clientWidth, document.documentElement.scrollWidth]))}`);
      await expect(page.getByRole('heading', { name: '今日は何をしますか？' })).toBeVisible();
      if (viewport.name === 'mobile-375') console.log(`::notice title=step-${viewport.name}::research heading visible`);
      await expect(page).not.toHaveURL(/workspace=/);
      await assertSurfaceContract(page, viewport.width, viewport.name === 'mobile-375' ? 'research375' : undefined);
      if (viewport.name === 'mobile-375') console.log(`::notice title=step-${viewport.name}::research audit ok`);
      await page.getByRole('button', { name: 'モードをやめる', exact: true }).click();
      if (viewport.name === 'mobile-375') console.log(`::notice title=step-${viewport.name}::research exit clicked`);
      await expect(page.getByTestId('research-mode')).toBeHidden();
    });
  }

  for (const viewport of [
    { name: '320', width: 320, height: 568 },
    { name: '375', width: 375, height: 812 },
    { name: '390', width: 390, height: 844 },
    { name: '768', width: 768, height: 1024 },
  ] as const) {
    test(`home sheets, settings, and history remain fully usable at ${viewport.name}px`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await installStableWorkspaceRoutes(page);
      await page.goto('/');

      const add = page.getByTestId('origin-add-menu-toggle');
      await add.click();
      const menu = page.getByRole('menu', { name: '追加機能' });
      await expect(menu).toBeVisible();
      const menuBox = await menu.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox!.x).toBeGreaterThanOrEqual(-1);
      expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      // Add-menu panel height follows the approved design cap for two-line
      // items: max-height min(46dvh, 400px), plus border tolerance.
      if (viewport.width <= 390) expect(menuBox!.height).toBeLessThanOrEqual(Math.min(viewport.height * 0.46, 400) + 2);
      for (const label of ['ファイルを添付', '詳しく調べる', 'コード']) {
        const item = page.getByRole('menuitem', { name: label, exact: true });
        await expect(item).toBeVisible();
        expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await add.click();
      await expect(menu).toBeHidden();

      await add.click();
      await expect(menu).toBeVisible();
      // Outside tap closes the menu. While the menu is open the
      // app-root scrim (.origin-app::before, z-index 15) covers the
      // whole screen — including the header band, which drops below
      // the scrim while the menu is open (fix batch 2, item 7) — so
      // a locator click on main can never pass the hit-target check
      // there: the scrim belongs to main's ancestor, not to main.
      // A real user's tap at this same point lands on the scrim and
      // closes the menu through the App-level outside-pointer
      // handler, so click the point by viewport coordinates to
      // exercise exactly that path (measured with elementFromPoint:
      // the topmost element at main's (4,4) with the menu open is
      // the .origin-app scrim host at both 390px and 768px).
      const mainBox = await page.locator('main').boundingBox();
      expect(mainBox).not.toBeNull();
      await page.mouse.click(mainBox!.x + 4, mainBox!.y + 4);
      await expect(menu).toBeHidden();

      await add.click();
      await expect(menu).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(add).toBeFocused();

      if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
        await page.getByTestId('sidebar-toggle').click();
      }
      await page.getByTestId('sidebar-settings').click();
      const settings = page.getByRole('dialog', { name: /設定|Settings/i });
      await expect(settings).toBeVisible();
      const settingsBox = await settings.boundingBox();
      expect(settingsBox).not.toBeNull();
      expect(settingsBox!.x).toBeGreaterThanOrEqual(-1);
      expect(settingsBox!.x + settingsBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      await assertSurfaceContract(page, viewport.width);
      // Two close affordances share the name 設定を閉じる (header × and
      // the bottom exit row, Q19-02); address the header one by testid.
      await page.getByTestId('close-settings-button').click();

      await page.getByTestId('history-drawer-toggle').click();
      const history = page.getByTestId('history-drawer');
      await expect(history).toBeVisible();
      const historyBox = await history.boundingBox();
      expect(historyBox).not.toBeNull();
      expect(historyBox!.x).toBeGreaterThanOrEqual(-1);
      expect(historyBox!.x + historyBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      await assertSurfaceContract(page, viewport.width);
    });
  }

  test('research result links are safe, named, touchable, and point to the returned evidence', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/research/v1.1/query', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        version: '1.1',
        status: 'grounded',
        // 本番で実際に返る検索グラウンディング側の provider 名で固定する
        // （旧 'Wikipedia' のみだと画面側の受入語彙ドリフトを検出できない）。
        provider: 'JMA',
        freeOnly: true,
        costUsd: 0,
        paidFallbackUsed: false,
        sourceCount: 1,
        distinctDomainCount: 1,
        confidence: 'moderate',
        confidenceScope: 'retrieval-evidence-only',
        semanticConflictDetection: 'conservative-structured-only',
        conflicts: [],
        report: 'Verified test evidence.',
        sources: [{
          id: 'S1',
          title: 'Example evidence',
          url: 'https://example.com/evidence',
          domain: 'example.com',
          evidenceLevel: 'page-verified',
          freshness: 'recent',
          score: 80,
          scoreScope: 'retrieval-evidence-only',
          citation: '[S1]',
        }],
      }),
    }));
    // 詳しく調べるはチャット内モード（2026-11-09）。レポートと出典は
    // 会話の中に表示される。旧検証（専用画面の見出し・開閉式の出典）は
    // 会話内の表示に置き換え、リンクの安全性の強度は維持する。
    await page.goto('/');
    await page.getByTestId('origin-add-menu-toggle').click();
    await page.getByRole('menuitem', { name: '詳しく調べる', exact: true }).click();
    await expect(page.getByTestId('research-mode')).toBeVisible();
    await page.getByTestId('origin-home-request').fill('検証用クエリ');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByText('Verified test evidence.')).toBeVisible({ timeout: 15_000 });
    await expect(page).not.toHaveURL(/workspace=/);
    const link = page.getByRole('link', { name: '原文を開く' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', 'https://example.com/evidence');
    await expect(link).toHaveAttribute('target', '_blank');
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await assertSurfaceContract(page, 390);
  });

  test('primary buttons produce observable effects instead of silent no-ops', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installStableWorkspaceRoutes(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async () => {
          (window as unknown as { __originShareInvoked?: boolean }).__originShareInvoked = true;
        },
      });
    });
    await page.goto('/');

    // Attachment action must actually invoke the native file chooser.
    await page.getByTestId('origin-add-menu-toggle').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'ファイルを添付', exact: true }).click();
    await chooser;

    // 詳しく調べるは画面遷移ではなくチャット内モードのオン/オフに
    // なった（2026-11-09）。無反応でないことはバナーの出現/消去で検証する。
    await page.getByTestId('origin-add-menu-toggle').click();
    await page.getByRole('menuitem', { name: '詳しく調べる', exact: true }).click();
    await expect(page.getByTestId('research-mode')).toBeVisible();
    await expect(page).not.toHaveURL(/workspace=/);
    await page.getByRole('button', { name: 'モードをやめる', exact: true }).click();
    await expect(page.getByTestId('research-mode')).toBeHidden();

    // Each workspace action must result in navigation, not a silent click.
    for (const [label, workspace] of [['コード', 'coding']] as const) {
      await page.getByTestId('origin-add-menu-toggle').click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`workspace=${workspace}`));
      if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
        await page.getByTestId('origin-shell-header').getByTestId('sidebar-toggle').click();
      }
      await page.getByTestId('sidebar-nav-chat').click();
      await expect(page).not.toHaveURL(/workspace=/);
    }

    // 「作る」は画面構成の移行（第3段）で画面遷移ではなく会話のそばの
    // パネルになった。オーナー決定（2026-11-12）で「+」メニューからは
    // 隠したため、会話で明示した依頼（Creativeワークスペース指定）から
    // 開く。URLは変えずにパネルが開閉することは従来どおり。
    await page.getByTestId('origin-home-request').fill('Creativeワークスペースで新商品のSNSカードを作って');
    await page.getByTestId('start-request-button').click();
    await expect(page.getByTestId('creative-panel')).toBeVisible();
    await expect(page).not.toHaveURL(/workspace=/);
    await page.getByRole('button', { name: '会話に戻る', exact: true }).click();
    await expect(page.getByTestId('creative-panel')).toHaveCount(0);
    await expect(page).not.toHaveURL(/workspace=/);

    // Settings controls must change state and close visibly.
    if ((await page.getByTestId('origin-sidebar').getAttribute('data-open')) !== 'true') {
      await page.getByTestId('sidebar-toggle').click();
    }
    await page.getByTestId('sidebar-settings').click();
    const luxury = page.getByTestId('design-theme-luxury');
    await luxury.click();
    await expect(luxury).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('close-settings-button').click();
    await expect(page.getByRole('dialog', { name: /設定|Settings/i })).toBeHidden();

    // History control must open and close, with aria state matching the UI.
    const historyToggle = page.getByTestId('history-drawer-toggle');
    await historyToggle.click();
    await expect(historyToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('history-drawer')).toBeVisible();
    await historyToggle.click();
    await expect(historyToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('history-drawer')).toBeHidden();

    // Create a deterministic artifact and exercise actions that must have an observable result.
    await page.route('**/api/chat', route => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '完成しました。\n\n\`\`\`html:button-audit\n<main><h1>Button audit</h1><input aria-label="監査入力"><button type="button">追加</button></main>\n\`\`\`',
    }));
    // 「作る」を会話経由で開いたため会話は開始済みで、入力欄は会話用になる。
    await page.getByTestId('origin-chat-request').fill('成果物ボタン監査');
    await page.getByTestId('send-request-button').click();
    await expect(page.getByTestId('artifact-workspace')).toBeVisible();

    const edit = page.getByTestId('artifact-action-edit');
    await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('artifact-direct-touch-status')).toBeVisible();
    const preview = page.getByTitle('プレビュー');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /data-origin-direct-touch-root/);
    await expect(preview).toHaveAttribute('data-origin-srcdoc', /ORIGIN_DIRECT_TOUCH/);
    const directTouchFrame = preview.contentFrame();
    await expect(directTouchFrame.locator('[contenteditable]').first()).toBeVisible();

    // The same Edit mode must expose source editing when the user explicitly opens Code.
    await page.getByRole('button', { name: 'コードを表示', exact: true }).click();
    await expect(page.getByTestId('artifact-code-editor')).toBeVisible();
    await page.getByRole('button', { name: 'プレビューを表示', exact: true }).click();
    await expect(page.getByTestId('artifact-direct-touch-status')).toBeVisible();

    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('artifact-details-menu')).toBeVisible();
    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('artifact-details-menu')).toBeHidden();

    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('artifact-action-save').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('button-audit');

    const closeWorkspace = page.getByTestId('artifact-close-workspace');
    await expect(closeWorkspace).toBeVisible();
    await closeWorkspace.click();
    await expect(page.getByTestId('artifact-workspace')).toBeHidden();
  });

  test('artifact workspace exposes every primary action without clipping and keeps generated form controls touch-sized', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/chat', route => route.fulfill({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '完成しました。\n\n\`\`\`html:操作監査\n<main><h1>簡単 ToDo</h1><input aria-label="タスクを入力" placeholder="タスクを入力"><button type="button">追加</button></main>\n\`\`\`',
    }));
    await page.goto('/');
    await page.getByTestId('origin-home-request').fill('操作監査用の成果物を作成');
    await page.getByTestId('start-request-button').click();

    const workspace = page.getByTestId('artifact-workspace');
    await expect(workspace).toBeVisible();
    for (const testId of [
      'artifact-action-edit',
      'artifact-action-save',
      'artifact-action-details',
    ]) {
      const control = page.getByTestId(testId);
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(391);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('artifact-details-menu')).toBeVisible();
    await expect(page.getByTestId('artifact-action-copy')).toBeVisible();
    await expect(page.getByTestId('artifact-action-export-menu')).toBeVisible();
    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('artifact-details-menu')).toBeHidden();
    await page.getByTestId('artifact-action-details').click();
    await page.getByTestId('artifact-show-code').click();
    await expect(page.getByText('<main><h1>簡単 ToDo</h1><input aria-label="タスクを入力" placeholder="タスクを入力"><button type="button">追加</button></main>')).toBeVisible();
    await page.getByTestId('artifact-action-edit').click();
    await page.getByRole('button', { name: 'プレビューを表示' }).click();
    await page.getByTestId('artifact-action-edit').click();
    await page.getByTestId('artifact-action-details').click();
    await expect(page.getByTestId('artifact-details-menu')).toBeVisible();

    const preview = workspace.getByTitle('プレビュー');
    const frame = preview.contentFrame();
    await expect(frame.getByLabel('タスクを入力')).toBeVisible();
    const inputMetrics = await frame.getByLabel('タスクを入力').evaluate((element) => {
      const style = getComputedStyle(element as HTMLElement);
      const rect = (element as HTMLElement).getBoundingClientRect();
      return { height: rect.height, fontSize: Number.parseFloat(style.fontSize), width: rect.width };
    });
    expect(inputMetrics.height).toBeGreaterThanOrEqual(44);
    expect(inputMetrics.fontSize).toBeGreaterThanOrEqual(16);
    expect(inputMetrics.width).toBeGreaterThan(180);
    expect((await frame.getByRole('button', { name: '追加' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await assertSurfaceContract(page, 390);
  });
});

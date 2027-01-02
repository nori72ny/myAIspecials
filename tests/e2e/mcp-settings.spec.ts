import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

test('MCP settings hides the integration entry while the backend is unconfigured and keeps the mobile dialog intact', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  // バックエンド未構成の実状態を明示して固定する。
  await page.route('**/api/mcp/status', route => route.fulfill({ json: { configured: false, authenticated: false } }));
  await page.goto('/');
  await page.getByTestId('sidebar-toggle').click();
  await page.getByTestId('sidebar-settings').click();
  // UI/UX P1-3: 外部サービス連携は「連携・安全」タブにある。
  await page.getByTestId('settings-tab-connection').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  // UI監査 #26：MCP項目は未設定時は表示されない（「準備中」への行き止まり
  // を出さない）。構成済みの場合に項目が現れることは後続テストが固定する。
  await expect(page.getByText('外部サービス連携（設定・状態確認）', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '外部サービス連携', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '登録', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  // ダイアログは × ボタンで正常に閉じられる。
  await page.getByTestId('close-settings-button').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(errors).toEqual([]);
});

test('MCP settings performs owner login and logout without retaining the password in the DOM', async ({ page }) => {
  let authenticated = false;
  const writes: Array<{ path: string; body: unknown }> = [];
  await page.route('**/api/mcp/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET' && path === '/api/mcp/status') {
      return route.fulfill({ json: authenticated
        ? { configured: true, authenticated: true, servers: [{ id: 'docs', label: 'Documents', authMode: 'oauth' }], connections: [] }
        : { configured: true, authenticated: false } });
    }
    expect(req.headers()['x-origin-mcp-intent']).toBe('manage');
    writes.push({ path, body: req.postDataJSON() });
    if (path === '/api/mcp/session/login') {
      expect(req.postDataJSON()).toEqual({ email: 'owner@example.com', password: 'fixture-password' });
      authenticated = true;
      return route.fulfill({ json: { ok: true, authenticated: true } });
    }
    if (path === '/api/mcp/session/logout') {
      expect(req.postDataJSON()).toEqual({});
      authenticated = false;
      return route.fulfill({ json: { ok: true, authenticated: false } });
    }
    return route.abort();
  });
  await page.goto('/');
  await page.getByTestId('sidebar-toggle').click();
  await page.getByTestId('sidebar-settings').click();
  // UI/UX P1-3: 外部サービス連携は「連携・安全」タブにある。
  await page.getByTestId('settings-tab-connection').click();
  await page.getByText('外部サービス連携（設定・状態確認）', { exact: true }).click();
  await page.getByRole('button', { name: '外部サービス連携', exact: true }).click();
  await expect(page.getByText(/オーナー認証が必要/)).toBeVisible();
  await page.getByLabel('メールアドレス').fill('owner@example.com');
  await page.getByLabel('パスワード').fill('fixture-password');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByText('ログインしました。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ログアウト', exact: true })).toBeVisible();
  // ログイン用のパスワード欄が DOM に残っていないこと（このテストの
  // 狙い）。設定には PR-D で移設されたセッションキー欄（実行キー／
  // 管理者キー）が常設され、どちらも type="password" のため、画面に
  // 残るパスワード欄はその2つだけであることもあわせて固定する。
  await expect(page.getByLabel('パスワード')).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(2);
  await expect(page.getByLabel('実行キー', { exact: true })).toHaveCount(1);
  await expect(page.getByLabel('管理者キー', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page.getByText('ログアウトしました。', { exact: true })).toBeVisible();
  await expect(page.getByText(/オーナー認証が必要/)).toBeVisible();
  await expect(page.getByLabel('パスワード')).toHaveValue('');
  expect(writes.map(write => write.path)).toEqual(['/api/mcp/session/login', '/api/mcp/session/logout']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('MCP settings handles register, check and disconnect with a simulated authenticated API', async ({ page }) => {
  const id = '11111111-1111-1111-1111-111111111111';
  let connections: Array<{ id: string; serverId: string; version: number; status: string; checkedAt: string | null }> = [];
  const writes: string[] = [];
  await page.route('**/api/mcp/**', async route => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    if (req.method() === 'GET') return route.fulfill({ json: { configured: true, authenticated: true, servers: [{ id: 'docs', label: 'Documents', authMode: 'broker' }], connections } });
    expect(req.headers()['x-origin-mcp-intent']).toBe('manage'); writes.push(req.method());
    if (path.endsWith('/check')) {
      expect(req.postDataJSON()).toEqual({ version: 1 });
      connections = [{ ...connections[0], version: 2, status: 'verified' }];
      return route.fulfill({ json: { ok: true, verified: true, connection: connections[0], toolCount: 2 } });
    }
    if (req.method() === 'DELETE') {
      expect(req.postDataJSON()).toEqual({ version: 2 }); connections = [];
      return route.fulfill({ json: { ok: true, removed: true } });
    }
    expect(req.postDataJSON()).toEqual({ serverId: 'docs' });
    connections = [{ id, serverId: 'docs', version: 1, status: 'registered', checkedAt: null }];
    return route.fulfill({ status: 201, json: { ok: true, connection: connections[0] } });
  });
  await page.goto('/');
  await page.getByTestId('sidebar-toggle').click();
  await page.getByTestId('sidebar-settings').click();
  // UI/UX P1-3: 外部サービス連携は「連携・安全」タブにある。
  await page.getByTestId('settings-tab-connection').click();
  await page.getByText('外部サービス連携（設定・状態確認）', { exact: true }).click();
  await page.getByRole('button', { name: '外部サービス連携', exact: true }).click();
  await page.getByLabel('接続するサービス').selectOption('docs');
  await page.getByRole('button', { name: '登録', exact: true }).click();
  await expect(page.getByText('接続を登録しました。')).toBeVisible();
  await page.getByRole('button', { name: '接続を確認', exact: true }).click();
  await expect(page.getByText('接続確認済み', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '解除', exact: true }).click();
  await expect(page.getByText('接続を解除しました。')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(writes).toEqual(['POST', 'POST', 'DELETE']);
});

test('MCP settings starts reviewed OAuth without rendering service credentials', async ({ page }) => {
  const authorizationUrl = 'https://auth.example.com/authorize?state=public-state&code_challenge=challenge';
  await page.route('**/api/mcp/**', async route => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    if (req.method() === 'GET') return route.fulfill({ json: { configured: true, authenticated: true, servers: [{ id: 'docs', label: 'Documents', authMode: 'oauth' }], connections: [] } });
    expect(path).toBe('/api/mcp/oauth/docs/start'); expect(req.headers()['x-origin-mcp-intent']).toBe('manage'); expect(req.postDataJSON()).toEqual({});
    return route.fulfill({ json: { ok: true, authorizationUrl } });
  });
  await page.goto('/');
  await page.getByTestId('sidebar-toggle').click();
  await page.getByTestId('sidebar-settings').click();
  // UI/UX P1-3: 外部サービス連携は「連携・安全」タブにある。
  await page.getByTestId('settings-tab-connection').click();
  await page.getByText('外部サービス連携（設定・状態確認）', { exact: true }).click();
  await page.getByRole('button', { name: '外部サービス連携', exact: true }).click();
  await page.getByLabel('接続するサービス').selectOption('docs');
  await page.getByRole('button', { name: '認証を開始', exact: true }).click();
  const link = page.getByRole('link', { name: '公式の認証画面へ進む', exact: true });
  await expect(link).toHaveAttribute('href', authorizationUrl);
  // サービス側の資格情報を入力・表示する欄が無いこと（このテストの
  // 狙い）。設定には PR-D で移設されたオーナー自身のセッションキー欄
  // （実行キー／管理者キー）が常設されるため、パスワード欄はその
  // 2つだけに限られることを固定する。
  await expect(page.locator('input[type="password"]')).toHaveCount(2);
  await expect(page.getByLabel('実行キー', { exact: true })).toHaveCount(1);
  await expect(page.getByLabel('管理者キー', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('dialog')).not.toContainText('refresh_token');
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

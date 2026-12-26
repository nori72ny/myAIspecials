/**
 * 所有者セッションのCSRFトークン取得（クライアント側）。
 *
 * S3/S4必須化ON時、browser-approval等の発行口はsid束縛CSRF
 * （x-origin-csrfヘッダ）を要求する。トークンは
 * GET /api/owner/session/status の応答でのみ配布され、保存しない。
 * 認証無効（503）・未認証・取得失敗時はundefinedを返し、呼び出し側は
 * ヘッダなしで送る（既定OFFでは従来どおり、ON時はサーバーが401/403で
 * fail-closedに拒否する）。無言で握り潰さず、失敗は呼び出し側の
 * 承認失敗表示に委ねる。
 */
export async function fetchOwnerCsrfToken(
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const response = await fetchImpl('/api/owner/session/status', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) return undefined;
    const payload = await response.json() as { authenticated?: unknown; csrfToken?: unknown };
    if (payload.authenticated !== true) return undefined;
    return typeof payload.csrfToken === 'string' && payload.csrfToken.length > 0
      ? payload.csrfToken
      : undefined;
  } catch {
    return undefined;
  }
}

export function ownerCsrfHeaders(token: string | undefined): Record<string, string> {
  return token ? { 'x-origin-csrf': token } : {};
}

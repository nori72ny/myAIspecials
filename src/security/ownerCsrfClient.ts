/**
 * 所有者セッションのCSRFトークン取得（クライアント側）。
 *
 * S3/S4必須化ON時、browser-approval／interop session等の発行口はsid束縛CSRF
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

/**
 * SOLA連携トークンの発行要求（ORIGIN origin上のページからのみ）。
 * 必須化ON時はsid束縛CSRFが必須のため、status応答のcsrfTokenを
 * x-origin-csrfで送る。認証無効・未認証時はヘッダなしで送り、
 * サーバー側の既存503／401・403 fail-closedに委ねる（無言成功にしない）。
 * トークンは保存せず、応答をそのまま呼び出し側へ返す。
 */
export async function requestInteropSession(
  scopes?: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  return fetchImpl('/api/interop/v1/session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...ownerCsrfHeaders(await fetchOwnerCsrfToken(fetchImpl)),
    },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(scopes && scopes.length > 0 ? { scopes: [...scopes] } : {}),
  });
}

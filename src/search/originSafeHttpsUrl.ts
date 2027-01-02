/**
 * SSRF URL判定の1本化（2026-12-24、SSRFコーパス143件stub実行の是正）。
 *
 * 模範は MCP fetch（src/mcp/mcpNodeFetch.ts の endpointUrl）:
 * https のみ・資格情報なし・ポートなし・IPリテラル不可。
 * MCP は取得先が固定のため許可 origin 完全一致まで要求できるが、
 * ai-news 記事・検索結果のような第三者 URL は取得先が事前に
 * 列挙できない。そこで「公開 https URL として安全な形」までを
 * 共通判定とし、許可リストが要る経路は従来どおり呼び出し側で
 * 完全一致を重ねる。
 *
 * 旧実装は3つに割れていた（検索extract用の強い版／ai-news版は
 * https 判定のみで29/29素通り／legacy Bing・DDG版は中間）。
 * 以後 URL の安全判定はこのファイルだけに置く。
 *
 * DNS 解決結果の公開判定＋ピン留め（MCP方式）はここには無い。
 * 取得先ホスト名が公開名でも解決先が private になる rebinding は
 * 残るため、共通fetchへの DNS ピン留めは Preview 実測を伴う
 * 別レーンで扱う（未実施であることを隠さない）。
 */

/** 末尾がこれらのホスト名は公開インターネットの名前ではない。 */
const NON_PUBLIC_NAME_SUFFIXES: readonly string[] = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".home",
  ".corp",
  ".lan",
];

/**
 * 第三者 URL をサーバーが取得してよい形かどうか。
 *
 * - https のみ（http/gopher/file 等は遮断）
 * - 資格情報（userinfo）なし: `https://example.com@127.0.0.1/` 型の
 *   混同を遮断する
 * - 明示ポートなし（:443 は URL パーサが正規化して消えるため通る。
 *   :8443 / :22 等は MCP 基準どおり遮断する）
 * - IP リテラル全遮断。整数・16進・8進・%エンコード・全角ドット等の
 *   表記ゆれは URL パーサが dotted-quad / IPv6 形へ正規化するため、
 *   数字とドットだけのホスト名と `:` を含むホスト名で拾える
 * - localhost とそのサブドメイン、末尾ドット付き（`localhost.` /
 *   `sub.localhost.`）を遮断する。末尾ドット自体も fail-closed で
 *   遮断する（公式ドメイン照合の既存方針と同じ。MCP の origin
 *   完全一致でも末尾ドットは不一致になる）
 * - 単一ラベル（`https://intranet/`）・空ラベル・`_` 等の
 *   DNS ホスト名として不正な文字を含む名前を遮断する
 *   （IDNA 正規化後の punycode は英数字とハイフンのみで通る）
 */
export function isSafeHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const hostname = url.hostname.toLowerCase();
  if (!hostname || hostname.endsWith(".")) return false;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(hostname)) return false;
  if (hostname === "localhost") return false;
  if (NON_PUBLIC_NAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return false;
  // IP リテラル: IPv4 は上の正規表現を「数字ラベルの並び」として
  // 通ってしまうため明示的に落とす。IPv6 は `:` を含み正規表現で
  // 既に落ちるが、意図を残すためここでも判定する。
  if (/^[0-9.]+$/.test(hostname) || hostname.includes(":")) return false;
  return true;
}

/** 安全判定で遮断した取得（初期 URL・redirect 先のどちらでも使う）。 */
export class OriginUnsafeUrlError extends Error {
  readonly code = "unsafe-url" as const;

  constructor() {
    super("unsafe URL blocked by SSRF guard");
    this.name = "OriginUnsafeUrlError";
  }
}

export interface OriginGuardedFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  redirect?: "error" | "follow" | "manual";
}

export interface OriginGuardedFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  url?: string;
  arrayBuffer?(): Promise<ArrayBuffer>;
  headers?: { get(name: string): string | null };
}

export type OriginGuardedFetch<R extends OriginGuardedFetchResponse = OriginGuardedFetchResponse> = (
  url: string,
  init?: OriginGuardedFetchInit,
) => Promise<R>;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * 最終 URL を付けた応答。実 fetch の Response はメソッドが
 * プロトタイプ側にあるため spread では text() 等が消える。
 * 委譲する形で包む。
 */
function withFinalUrl<R extends OriginGuardedFetchResponse>(response: R, finalUrl: string): R {
  return {
    ok: response.ok,
    status: response.status,
    url: finalUrl,
    text: () => response.text(),
    ...(response.arrayBuffer ? { arrayBuffer: () => response.arrayBuffer!() } : {}),
    ...(response.headers ? { headers: response.headers } : {}),
  } as R;
}

/** redirect を辿る上限（fetch 既定の20回より絞る。記事・RSS の正規遷移は数回で足りる）。 */
export const ORIGIN_SAFE_REDIRECT_MAX_HOPS = 5;

/**
 * redirect を手動で辿り、各 hop の遷移先を isSafeHttpsUrl で
 * 再検査してから取得する共通fetchラッパー。
 *
 * 旧経路は redirect 指定なし（undici 既定の follow・最大20hop）で、
 * 許可 URL が 302 で private IP / localhost / http へ飛ぶ形が
 * そのまま追随されていた（コーパス SSRF-123〜128）。
 *
 * - 初期 URL も取得前に検査する（呼び出し側の検査漏れへの多重防御）
 * - 遷移先が安全でなければ OriginUnsafeUrlError で遮断し、
 *   その URL への取得は行わない
 * - 相対 Location は現在の URL 基準で解決してから検査する
 * - 301/302/303 の POST は fetch 仕様どおり GET へ落とし本文を捨てる。
 *   307/308 は method と本文を保つ
 * - hop 上限と循環（同一 URL への再訪）で打ち切る
 * - 戻り値の url は最終到達 URL（注入 fetch が内部で辿って
 *   response.url を返した場合はそれを優先するが、呼び出し側でも
 *   安全判定すること）
 */
export async function fetchWithSafeHttpsRedirects<R extends OriginGuardedFetchResponse>(
  fetchImpl: OriginGuardedFetch<R>,
  url: string,
  init: OriginGuardedFetchInit = {},
  maxHops: number = ORIGIN_SAFE_REDIRECT_MAX_HOPS,
): Promise<R> {
  if (!isSafeHttpsUrl(url)) throw new OriginUnsafeUrlError();
  let currentUrl = url;
  let method = init.method ?? "GET";
  let body = init.body;
  const visited = new Set<string>([currentUrl]);
  for (let hop = 0; ; hop += 1) {
    const response = await fetchImpl(currentUrl, {
      method,
      ...(init.headers ? { headers: init.headers } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
      redirect: "manual",
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      if (typeof response.url === "string" && response.url) return response;
      return withFinalUrl(response, currentUrl);
    }
    const location = response.headers?.get("location");
    if (!location) return withFinalUrl(response, currentUrl);
    if (hop >= maxHops) throw new OriginUnsafeUrlError();
    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      throw new OriginUnsafeUrlError();
    }
    if (!isSafeHttpsUrl(nextUrl) || visited.has(nextUrl)) throw new OriginUnsafeUrlError();
    visited.add(nextUrl);
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
    }
    currentUrl = nextUrl;
  }
}

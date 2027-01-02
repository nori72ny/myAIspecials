/**
 * 「AIの最新情報」見出し層のサーバー側取得係（拡張設計
 * ORIN_PANEL_EXPANSION_DESIGN_2026-11-25 §8.4 の是正、2026-11-25）。
 *
 * 本番で見出しが常に取得できなかった原因は、3つ重なっていた：
 * 1. タイムアウトが検索基盤の既定（5秒）のままだった。GDELT の
 *    DOC API は共有出口 IP からだと応答まで10秒以上かかるのが
 *    常で（2026-11-25 に統括環境から実測：成功時12秒、429 の
 *    応答自体も10〜18秒）、5秒ではほぼ必ず時間切れになる。
 * 2. GDELT は IP あたり5秒に1回の制限があり、共有出口では
 *    429 が頻発する。キャッシュも再試行も無く、ページを開く
 *    たびの要求がそのまま衝突していた。
 * 3. エンドポイントが失敗を握りつぶし、理由が記録に残らなかった。
 *
 * 対策（原則は従来どおり：サーバー側の固定クエリのみ・保存
 * なし・費用 $0）：
 * - 取得口専用のタイムアウト（20秒）を使う。
 * - 429 の時だけ、GDELT の公表ルール（5秒に1回）に沿って
 *   少し待って1回だけ引き直す。それ以外の失敗は引き直さない
 *   （時間切れや到達不能は数秒では回復しないため）。
 * - 成功した見出しはメモリ内だけに10分持ち、同時に来た要求は
 *   1回の取得に束ねる。プロセスが落ちれば消える（保存ではない）。
 * - 取得に失敗しても前回分（24時間以内）が残っていれば、取得
 *   時刻つきでそれを返す。画面は fetchedAt を「時点」として
 *   出すため、古い見出しを新しいものと偽ることにはならない。
 * - 失敗は理由（種別と上流の状態コード）を呼び出し側へ渡し、
 *   エンドポイントが記録と応答に残せるようにする。
 *
 * 2026-11-25 夜の本番再発と、その対策（代替ソース）：
 * 上記の対策を入れても本番ではなお全滅した（統括の実測：2回とも
 * 502、理由は network と invalid-response で揺れた）。統括環境
 * から GDELT を直接引いた実測では、5秒以上空けた3回すべてが
 * 約12秒をかけて 429（本文はテキストの制限告知）。つまり GDELT
 * の IP あたり制限は、共有出口 IP の他利用者の通信だけで常時
 * 埋まっており、自前の間隔調整や1回の再試行では届かない。
 * 200 でテキスト本文を返すこともあり、その場合は理由が
 * invalid-response になる。そこで、GDELT が失敗した時だけ、
 * 鍵不要・固定クエリの公開 RSS（Google ニュース検索 RSS）を
 * 代替ソースとして引く。実測では同じ共有出口から 200・約1.5秒
 * で取れた。原則は同じ（サーバー側の固定クエリのみ・保存なし・
 * 費用 $0・メモリ内キャッシュのみ）。GDELT が復調すれば従来
 * どおり GDELT が主系に戻る（代替は失敗時にだけ使う）。
 *
 * 2026-11-27 の順序逆転（診断 AI_NEWS_HEADLINES_DIAGNOSIS_2026-11-27）：
 * 「GDELT の復調」は起きず、本番の成功応答は現状でも全件 RSS
 * 由来だった。新規取得は「GDELT の失敗を待ってから RSS を引く」
 * 直列経路のため、速くても約11秒（本番実測）、経路の組み合わせ
 * 次第で最大約55秒かかっていた。そこで取得順序を実態に合わせて
 * 逆転し、RSS を主系・GDELT を代替にした。GDELT 側の取得
 * （429 の引き直しを含む）はそのまま残し、RSS が失敗した時
 * だけ通る。タイムアウト・キャッシュ（10分）・stale（24時間）
 * ・失敗理由の記録は従来どおり。
 *
 * 2026-11-28 のリンク是正（Q7-03）：RSS の <link> は
 * news.google.com の中継 URL で、辿っても言語パラメータ付きの
 * 同じ中継に 302 され、最後はスクリプトで飛ばす中間ページ
 * （200）に着くため、記事そのものへは届かない（実測で確認）。
 * 「出典元でそのまま読めます」という画面の説明と一致させるため、
 * 中継 URL はサーバー側で記事 URL へ解決を試み、解決できた
 * 見出しだけをリンクにする。解決できない見出しは url を null
 * にして出し、画面はリンクにせず出典名だけを表示する（中継を
 * 記事リンクと偽らない）。GDELT 由来の URL は記事そのもの
 * なので対象外。
 *
 * 2026-12-12 の解決方式の置き換え（統括裁定・案A）：
 * Q7-03 の解決方式（リダイレクトを辿って最終 URL を見る）は、
 * 中間ページの遷移がブラウザのスクリプト実行前提のため
 * サーバー側では決して記事へ届かず、本番では全件 url: null
 * が常態化していた（2026-12-12 実測：見出し7件すべて null）。
 * そこで解決方式を、中継ページが持つ署名情報（data-n-a-sg／
 * data-n-a-ts）を使って実記事 URL を引く復号方式へ置き換えた
 * （同日実測：本番表示中の7件すべてで復号成功、出典と一致、
 * 1件1.5〜2.4秒、費用 $0）。Q7-03 の原則は不変：実記事 URL
 * が取れた見出しだけをリンクにし、失敗は url: null のまま。
 * 復号先は Google の非公開経路のため、仕様変更で壊れる
 * 可能性があるが、その場合の劣化先は現状（null）で後退は
 * ない。送るのは固定クエリ由来の記事IDと署名のみで、
 * 利用者の情報は含まない。
 *
 * 2026-12-12 再監査（平均8.76・不合格）への是正：
 * 指摘は (1) 日時不一致（J-Net21：API の日時は 12/11、記事は
 * 12/10。RSS の pubDate は Google の索引時刻で、記事の公開
 * 日時とずれる）、(2) URL 到達検証の不足、(3) 出典名の
 * ばらつき（「J-Net21[中小企業ビジネス支援サイト]」等）、
 * (4) 失敗系の証拠不足。対策として、解決できた記事 URL は
 * 実際に取得して到達を確認し（404／410 はリンクにしない。
 * 403 等の遮断は利用者が到達できる可能性があるためリンクを
 * 保つ）、表示する日時は記事ページ自身の公開日時
 * （JSON-LD datePublished／article:published_time）だけを
 * 使う。記事から日時が取れない見出しは日時を出さない
 * （取得元を記事に統一し、未検証の日時を混ぜない）。出典名は
 * 正規化して出す。RSS の pubDate と GDELT の seendate は
 * 表示には使わない。
 *
 * 2026-12-12 再々監査（平均8.28・不合格）への構造是正：
 * 指摘は P0 (1) 重複排除（同一記事が出典違いで2件並んだ）、
 * (2) 日時抽出精度（J-Net21 のように明示メタデータを持たず
 * 本文脇に日付だけを出す記事を取りこぼした）、(3) URL
 * 取得率（表示7件中2件が url: null）、P1 (4) 欠落理由の
 * 透明化。対策は取得の形そのものを変える：候補を多めに
 * （14件）取り、解決・確認を済ませてから、重複（正規化
 * タイトルの一致・前方一致）を最も完全な1件に寄せ、
 * 完全さ（リンク＋日時＞リンクのみ＞なし）の順に並べて
 * 7件を出す。日時は明示メタデータに加え、ラベル付き
 * 日付・<time>・本文脇の日付表示まで、鮮度の窓を絞って
 * 拾う。復号は失敗時に1回だけ引き直し、同時実行数を
 * 絞って上流の制限との衝突を減らす。リンク・日時が欠けた
 * 理由は項目ごとに理由コードで応答に残し、画面にも出す。
 */
import {
  defaultOriginSearchFetch,
  OriginSearchProviderError,
  searchGdeltHeadlines,
  type OriginSearchFetch,
} from "../search/originSearchProviders.js";
import {
  fetchWithSafeHttpsRedirects,
  isSafeHttpsUrl,
  OriginUnsafeUrlError,
} from "../search/originSafeHttpsUrl.js";

/** 固定クエリ（利用者の情報は一切含まない。従来のエンドポイントから移設）。 */
export const ORIN_AI_NEWS_QUERY = "(Gemini OR ChatGPT OR Claude OR Llama OR OpenAI OR Anthropic OR \"Meta AI\") (\"new model\" OR \"new version\" OR \"new feature\" OR release OR launch OR introduces)";
/** 主系ソース（公開 RSS、鍵不要・固定クエリのみ）。 */
export const ORIN_AI_NEWS_RSS_URL = "https://news.google.com/rss/search"
  + `?q=${encodeURIComponent("(Gemini OR ChatGPT OR Claude OR Llama OR OpenAI OR Anthropic OR Meta AI) (新バージョン OR 新モデル OR 新機能 OR 発表 OR 公開 OR リリース OR アップデート)")}&hl=ja&gl=JP&ceid=JP:ja`;
export const ORIN_AI_NEWS_RSS_TIMEOUT_MS = 10_000;
/** 表示する見出し数。 */
export const ORIN_AI_NEWS_DISPLAY_COUNT = 7;
/**
 * 候補として解決・確認まで進める見出し数（再々監査
 * 2026-12-12）。表示数より多めに取り、重複を寄せて完全な
 * ものから7件出すことで、リンク・日時の欠けた見出しが
 * 表示に残る割合を下げる。
 */
export const ORIN_AI_NEWS_CANDIDATE_COUNT = 14;
/**
 * 中継 URL の解決（中継ページ＋復号）の1件あたりの上限。
 * 失敗時の1回の引き直しまで含む。
 */
export const ORIN_AI_NEWS_RESOLVE_TIMEOUT_MS = 7_000;
/** 解決・確認の同時実行数（上流の制限との衝突を減らす）。 */
export const ORIN_AI_NEWS_ENRICH_CONCURRENCY = 4;
/**
 * 記事ページの到達確認＋日時取得の1件あたりの上限。記事
 * サイトが応答しない場合でも、見出し全体の待ちをここで
 * 打ち切る（リンクは保ち、日時だけ出さない）。
 */
export const ORIN_AI_NEWS_VERIFY_TIMEOUT_MS = 3_000;
/**
 * 遮断（blocked）時の代替取得1回分の上限（2027-01-02）。
 * 本取得が遮断応答を返した場合だけ、同じ記事 URL を
 * モバイル UA＋Accept 系ヘッダで1回だけ引き直す。全体の
 * 追加待ちはこの上限まで（遮断された見出しだけ、並行数4の
 * 枠組みは不変）で、本取得の期限（3秒）は削らない。
 */
export const ORIN_AI_NEWS_VERIFY_FALLBACK_TIMEOUT_MS = 2_000;
export const ORIN_AI_NEWS_TIMEOUT_MS = 20_000;
export const ORIN_AI_NEWS_CACHE_TTL_MS = 10 * 60 * 1000;
export const ORIN_AI_NEWS_STALE_LIMIT_MS = 24 * 60 * 60 * 1000;
export const ORIN_AI_NEWS_RATE_LIMIT_WAIT_MS = 5_500;

/** リンクの状態（欠落理由の透明化、再々監査 2026-12-12）。 */
export type OrinAiNewsUrlReason = "resolved" | "unresolved" | "gone";
/** 日時の状態（欠落理由の透明化、再々監査 2026-12-12）。 */
export type OrinAiNewsDateReason =
  | "article-metadata"
  | "article-visible"
  | "blocked"
  | "unreachable"
  | "no-metadata"
  | "no-url";

/** 選定区分（2026-12-23方針：新バージョン・新機能をメイン表示）。 */
export type OrinAiNewsCategory = "new-version" | "new-feature" | "spec-change" | "other";

export interface OrinAiNewsHeadlineItem {
  /** 選定区分。画面は新バージョン／新機能の別を表示する。 */
  category: OrinAiNewsCategory;
  /** 対象企業・モデル系統（見出しから判定できた場合のみ）。 */
  vendor?: string;
  title: string;
  /** 記事そのものの URL。解決できなかった中継 URL の見出しは null（画面はリンクにしない）。 */
  url: string | null;
  /** 正規化済みの出典名。 */
  source: string;
  /** 記事ページ自身の公開日時。記事から取れない場合は持たない。 */
  publishedAt?: string;
  /** リンクが付いた／付かなかった理由。 */
  urlReason: OrinAiNewsUrlReason;
  /** 日時が付いた／付かなかった理由。 */
  dateReason: OrinAiNewsDateReason;
}

export interface OrinAiNewsResult {
  fetchedAt: string;
  items: OrinAiNewsHeadlineItem[];
  /** 前回分の使い回し（取得に失敗したため）かどうか。 */
  stale: boolean;
}

/** 失敗の理由（記録と応答に残すための、範囲を絞った診断情報）。 */
export interface OrinAiNewsFailure {
  code: string;
  status?: number;
}

export class OrinAiNewsUnavailableError extends Error {
  readonly failure: OrinAiNewsFailure;

  constructor(failure: OrinAiNewsFailure) {
    super(`ai news headlines unavailable: ${failure.code}${failure.status ? ` (HTTP ${failure.status})` : ""}`);
    this.name = "OrinAiNewsUnavailableError";
    this.failure = failure;
  }
}

export interface OrinAiNewsServiceDeps {
  fetchImpl?: OriginSearchFetch;
  timeoutMs?: number;
  rssTimeoutMs?: number;
  resolveTimeoutMs?: number;
  cacheTtlMs?: number;
  staleLimitMs?: number;
  rateLimitWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 失敗のたびに理由を受け取る（エンドポイントが記録に残す）。 */
  onFailure?: (failure: OrinAiNewsFailure) => void;
}

export interface OrinAiNewsService {
  getHeadlines(): Promise<OrinAiNewsResult>;
}

function toFailure(error: unknown): OrinAiNewsFailure {
  if (error instanceof OriginSearchProviderError) {
    return { code: error.code, ...(error.status ? { status: error.status } : {}) };
  }
  return { code: "unknown" };
}

/* ------------------------------------------------------------------ */
/* 主系ソース：Google ニュース検索 RSS（公開・鍵不要・固定クエリ）     */
/* ------------------------------------------------------------------ */

const XML_ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": "\"",
  "&apos;": "'",
};

function unescapeXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITY_MAP[entity] ?? entity)
    .trim();
}

// URL安全判定は originSafeHttpsUrl へ1本化した（2026-12-24 SSRF是正）。
// 旧実装は https 判定のみで、IPリテラル・localhost・資格情報付きURLが
// 記事URLとして素通りし、verifyArticleUrl が直接取得していた。

/**
 * 出典名の正規化（再監査 2026-12-12）。NFKC で全角・半角を
 * 揃え、末尾の括弧書きの説明（例：
 * 「J-Net21[中小企業ビジネス支援サイト]」→「J-Net21」）を
 * 落とす。媒体名そのもの（「ITmedia ビジネスオンライン」等、
 * 空白区切りの続き）は落とさない。空になる場合は元の形を保つ。
 */
export function normalizeOrinAiNewsSource(raw: string): string {
  let normalized = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  for (;;) {
    const stripped = normalized.replace(/\s*[\[【(][^\]】)]*[\]】)]\s*$/, "").trim();
    if (stripped === normalized || !stripped) break;
    normalized = stripped;
  }
  return normalized;
}

/**
 * Google ニュース検索 RSS の item を見出しに写す。タイトルは
 * 「見出し - 出典名」の形で届くため、出典（source 要素）が
 * 取れた時は末尾の出典名を取り除き、出典は source として別に
 * 持つ。リンク・タイトルの重複は GDELT 側と同じ基準で落とす。
 * 日時はここでは持たない：RSS の pubDate は Google の索引
 * 時刻で記事の公開日時とずれるため、表示する日時は記事
 * ページから取る（enrichHeadlineItem）。
 */
/** 解決・確認前の候補見出し（理由コードは enrichHeadlineItem が付ける）。 */
export interface OrinAiNewsCandidateItem {
  title: string;
  url: string | null;
  source: string;
}

export function parseOrinAiNewsRss(xml: string, limit: number = ORIN_AI_NEWS_CANDIDATE_COUNT): OrinAiNewsCandidateItem[] {
  const items: OrinAiNewsCandidateItem[] = [];
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = match[1];
    const pick = (tag: string): string => {
      const found = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(block);
      return found ? unescapeXmlText(found[1]) : "";
    };
    const url = pick("link");
    let title = pick("title");
    const sourceName = pick("source");
    if (!url || !title || !isSafeHttpsUrl(url)) continue;
    if (sourceName && title.endsWith(` - ${sourceName}`)) {
      title = title.slice(0, title.length - sourceName.length - 3).trim();
    }
    if (!title) continue;
    const titleKey = title.toLowerCase().replace(/[\s\p{P}]+/gu, "");
    if (seenUrls.has(url) || seenTitles.has(titleKey)) continue;
    seenUrls.add(url);
    seenTitles.add(titleKey);
    let source = sourceName ? normalizeOrinAiNewsSource(sourceName) : "";
    if (!source) {
      try {
        source = new URL(url).hostname;
      } catch {
        source = "";
      }
    }
    if (!source) continue;
    items.push({ title, url, source });
    if (items.length >= limit) break;
  }
  return items;
}

/** Google ニュースの中継 URL かどうか（解決の対象はこれだけ）。 */
export function isOrinAiNewsRedirectorUrl(url: string): boolean {
  try {
    return new URL(url).hostname === "news.google.com";
  } catch {
    return false;
  }
}

/** 中継 URL の解決に使う UA（中間ページが署名情報を返す形に合わせる）。 */
const ORIN_AI_NEWS_RESOLVE_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
/** 復号の問い合わせ先（Google ニュースの非公開経路。壊れたら null へ劣化する）。 */
const ORIN_AI_NEWS_DECODE_ENDPOINT = "https://news.google.com/_/DotsSplashUi/data/batchexecute";

/**
 * 中継 URL から記事IDを取り出す（`/rss/articles/<id>` 形）。
 * ID は base64url 形のみ受け付け、それ以外は解決対象にしない。
 */
function extractRedirectorArticleId(url: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  const articlesIndex = segments.indexOf("articles");
  const articleId = articlesIndex >= 0 ? segments[articlesIndex + 1] : undefined;
  if (!articleId || !/^[A-Za-z0-9_-]+$/.test(articleId)) return null;
  return articleId;
}

/**
 * 復号応答から実記事 URL を取り出す。応答は `)]}'` 前置きの
 * JSON で、`["wrb.fr","Fbv4je","[\"garturlres\",\"<URL>\",1]",...]`
 * の形を持つ。構造で読めない場合は https URL の走査へ倒す。
 * どちらでも、呼び出し側が https かつ中継以外であることを
 * 確認してから採用する。
 */
function extractDecodedArticleUrl(responseText: string): string | null {
  const jsonText = responseText.replace(/^\)\]\}'\s*/, "");
  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (!Array.isArray(entry) || entry[0] !== "wrb.fr" || entry[1] !== "Fbv4je") continue;
        if (typeof entry[2] !== "string") continue;
        const inner: unknown = JSON.parse(entry[2]);
        if (Array.isArray(inner) && inner[0] === "garturlres" && typeof inner[1] === "string") {
          return inner[1];
        }
      }
    }
  } catch {
    // 構造で読めなければ下の走査へ倒す。
  }
  for (const match of responseText.matchAll(/https:\/\/[^\s"\\]+/g)) {
    const candidate = match[0];
    if (isSafeHttpsUrl(candidate) && !isOrinAiNewsRedirectorUrl(candidate)) return candidate;
  }
  return null;
}

/**
 * 中継 URL を記事 URL へ解決する（Q7-03、方式は 2026-12-12 に
 * 復号方式へ置き換え）。中継ページを取得し、署名情報
 * （data-n-a-sg／data-n-a-ts）を使って実記事 URL を引く。
 * 取得の時点で最終 URL が中継以外の https ならそれをそのまま
 * 記事 URL とする（将来 Google 側が直接遷移へ変えた場合の
 * 受け皿）。署名が取れない・復号できない・失敗した場合は
 * null（＝リンクにしない）。期限は呼び出し側
 * （enrichHeadlineItem）の signal で管理する。
 */
export async function resolveOrinAiNewsArticleUrl(
  fetchImpl: OriginSearchFetch,
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  const articleId = extractRedirectorArticleId(url);
  if (!articleId || !isSafeHttpsUrl(url)) return null;
  try {
    const page = await fetchWithSafeHttpsRedirects(fetchImpl, url, {
      headers: { "User-Agent": ORIN_AI_NEWS_RESOLVE_USER_AGENT },
      signal,
    });
    const finalUrl = typeof page.url === "string" ? page.url : "";
    // 注入fetchが内部で辿った場合の多重防御: 最終URLが安全でなければ
    // そのページの署名情報も使わない。
    if (finalUrl && !isSafeHttpsUrl(finalUrl)) return null;
    if (finalUrl && !isOrinAiNewsRedirectorUrl(finalUrl)) {
      return finalUrl;
    }
    if (!page.ok) return null;
    const html = await page.text();
    const signature = /data-n-a-sg="([^"]+)"/.exec(html)?.[1];
    const timestampRaw = /data-n-a-ts="([^"]+)"/.exec(html)?.[1];
    const timestamp = timestampRaw ? Number(timestampRaw) : Number.NaN;
    if (!signature || !Number.isFinite(timestamp)) return null;
    const payload = [
      "garturlreq",
      [
        ["X", "X", ["X", "X"], null, null, 1, 1, "US:en", null, 1, null, null, null, null, null, 0, 1],
        "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0,
      ],
      articleId,
      timestamp,
      signature,
    ];
    const body = new URLSearchParams({
      "f.req": JSON.stringify([[["Fbv4je", JSON.stringify(payload), null, "generic"]]]),
    }).toString();
    const response = await fetchWithSafeHttpsRedirects(fetchImpl, ORIN_AI_NEWS_DECODE_ENDPOINT, {
      method: "POST",
      headers: {
        "User-Agent": ORIN_AI_NEWS_RESOLVE_USER_AGENT,
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body,
      signal,
    });
    if (!response.ok) return null;
    const decoded = extractDecodedArticleUrl(await response.text());
    if (decoded && isSafeHttpsUrl(decoded) && !isOrinAiNewsRedirectorUrl(decoded)) {
      return decoded;
    }
    return null;
  } catch {
    return null;
  }
}

export interface OrinAiNewsExtractedDate {
  publishedAt: string;
  /** 明示メタデータ由来か、本文脇の日付表示由来か。 */
  kind: "metadata" | "visible";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 日付のみの表示は日本時間の正午として扱う（日付境界の誤差を避ける）。 */
function dateOnlyToIso(year: number, month: number, day: number): string | null {
  const ms = Date.UTC(year, month - 1, day, 3, 0, 0);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return check.toISOString();
}

function saneTimestamp(raw: string, nowMs: number, maxAgeMs: number): string | null {
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  if (ms > nowMs + DAY_MS) return null;
  if (ms < nowMs - maxAgeMs) return null;
  return new Date(ms).toISOString();
}

function saneDateOnly(year: number, month: number, day: number, nowMs: number, maxAgeMs: number): string | null {
  const iso = dateOnlyToIso(year, month, day);
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (ms > nowMs + DAY_MS) return null;
  if (ms < nowMs - maxAgeMs) return null;
  return iso;
}

/**
 * 記事ページ自身の公開日時を取り出す（再監査 2026-12-12：
 * 日時の取得元を記事に統一する。再々監査で抽出精度が指摘
 * され、対象を広げた）。優先順位は、明示メタデータ
 * （JSON-LD datePublished／dateCreated、article:published_time
 * 等の meta）→ ラベル付き日付表示（掲載日・公開日等）→
 * <time datetime> → 本文脇の日付表示（YYYY年M月D日）。
 * 後ろの2つは曖昧さが残るため、鮮度の窓（過去30日以内・
 * 未来でない）を満たすものだけを使う。開催日などの未来の
 * 日付や、古い参照日付は窓で弾かれる。
 */
export function extractArticlePublishedAt(html: string, nowMs: number): OrinAiNewsExtractedDate | null {
  const head = html.slice(0, 512_000);
  // 1. 明示メタデータ（JSON-LD）。
  for (const key of ["datePublished", "dateCreated"]) {
    const found = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`).exec(head);
    if (!found) continue;
    const iso = saneTimestamp(found[1], nowMs, 365 * DAY_MS);
    if (iso) return { publishedAt: iso, kind: "metadata" };
  }
  // 2. 明示メタデータ（meta 要素。属性順・引用符の形に依らない）。
  const metaKeys = [
    'property="article:published_time"',
    "property='article:published_time'",
    'property="og:published_time"',
    'itemprop="datePublished"',
    'name="date"',
    'name="pubdate"',
    'name="DC.date.issued"',
    'name="dcterms.date"',
  ];
  for (const tagMatch of head.matchAll(/<meta[^>]*>/g)) {
    const tag = tagMatch[0];
    if (!metaKeys.some((key) => tag.includes(key))) continue;
    const content = /content="([^"]+)"/.exec(tag) ?? /content='([^']+)'/.exec(tag);
    if (!content) continue;
    const iso = saneTimestamp(content[1], nowMs, 365 * DAY_MS);
    if (iso) return { publishedAt: iso, kind: "metadata" };
  }
  // 3. ラベル付き日付表示（掲載日・公開日・発表日・配信日・投稿日）。
  const labeled = /(?:掲載日|公開日|発表日|配信日|投稿日)\s*[:：]?\s*(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?/.exec(head);
  if (labeled) {
    const iso = saneDateOnly(Number(labeled[1]), Number(labeled[2]), Number(labeled[3]), nowMs, 365 * DAY_MS);
    if (iso) return { publishedAt: iso, kind: "visible" };
  }
  // 4. <time datetime>（鮮度の窓を絞る）。
  for (const timeMatch of head.matchAll(/<time[^>]*datetime="([^"]+)"/g)) {
    const iso = saneTimestamp(timeMatch[1], nowMs, 30 * DAY_MS);
    if (iso) return { publishedAt: iso, kind: "visible" };
  }
  // 5. 本文脇の日付表示（YYYY年M月D日）。先頭付近で最初に
  // 現れる、鮮度の窓を満たす日付だけを使う。
  const bodyHead = html.slice(0, 200_000);
  for (const dateMatch of bodyHead.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) {
    const iso = saneDateOnly(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]), nowMs, 30 * DAY_MS);
    if (iso) return { publishedAt: iso, kind: "visible" };
  }
  return null;
}

/**
 * 記事 URL の到達確認と日時取得（再監査 2026-12-12）。
 * 404／410 は記事が無いことが確定するためリンクにしない。
 * 403・429・5xx・通信失敗・期限切れは、サーバー側が遮断
 * されているだけで利用者は到達できる可能性があるため、
 * リンクは保ち、日時だけ出さない（未検証の日時を混ぜない）。
 *
 * 遮断時の代替経路（2027-01-02、本番実測で日時欠落2件が
 * 両方 blocked だったことへの対策）：遮断応答が返った場合
 * だけ、同じ記事 URL をモバイル UA＋Accept／Accept-Language
 * 付きで1回だけ引き直す。根拠は同日の実測で、BigGo
 * ファイナンスの記事はデスクトップ UA では bot 確認ページ
 * へ 302 されたが、モバイル UA では 200 で記事ページが
 * 取れ datePublished も読めた（2/2）。AMP 変形
 * （?output=1・/amp・?amp=1）は同媒体でもビジネス+IT
 * でも効かず、URL を変えると別記事の日時を拾う危険も
 * あるため採用しない。ビジネス+IT は全変形が 403
 * （IP 側の遮断とみられる）で、この代替でも届かない
 * 場合は従来どおり日時なし＋blocked を維持する。
 * 日時の取得元は代替でも記事ページ自身のみで、抽出・
 * 鮮度・妥当性の検査は本取得と同一の経路を通す。
 * 代替が失敗・別ホストへ遷移・404 等でも、本取得の
 * 結果（リンク保持＋blocked）を悪化させない。
 */
interface OrinAiNewsVerification {
  url: string | null;
  publishedAt?: string;
  urlReason: OrinAiNewsUrlReason;
  dateReason: OrinAiNewsDateReason;
}

/** 代替取得の UA（モバイル表示の記事ページを引くための汎用 UA）。 */
const ORIN_AI_NEWS_FALLBACK_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";

async function attemptVerifyArticleUrl(
  fetchImpl: OriginSearchFetch,
  url: string,
  signal: AbortSignal,
  nowMs: number,
  headers: Record<string, string>,
): Promise<OrinAiNewsVerification> {
  try {
    const response = await fetchWithSafeHttpsRedirects(fetchImpl, url, {
      headers,
      signal,
    });
    // redirect 先は hop ごとに検査済み。注入fetchが内部で辿った
    // 場合に備え、最終URLも検査し、安全なら正規URLとして使う。
    const finalUrl = typeof response.url === "string" && response.url ? response.url : url;
    if (!isSafeHttpsUrl(finalUrl)) {
      return { url: null, urlReason: "unresolved", dateReason: "no-url" };
    }
    if (response.status === 404 || response.status === 410) {
      return { url: null, urlReason: "gone", dateReason: "no-url" };
    }
    if (!response.ok) return { url: finalUrl, urlReason: "resolved", dateReason: "blocked" };
    const extracted = extractArticlePublishedAt(await response.text(), nowMs);
    if (!extracted) return { url: finalUrl, urlReason: "resolved", dateReason: "no-metadata" };
    return {
      url: finalUrl,
      publishedAt: extracted.publishedAt,
      urlReason: "resolved",
      dateReason: extracted.kind === "metadata" ? "article-metadata" : "article-visible",
    };
  } catch (error) {
    if (error instanceof OriginUnsafeUrlError) {
      return { url: null, urlReason: "unresolved", dateReason: "no-url" };
    }
    return { url, urlReason: "resolved", dateReason: "unreachable" };
  }
}

async function verifyArticleUrl(
  fetchImpl: OriginSearchFetch,
  url: string,
  verifyTimeoutMs: number,
  nowMs: number,
): Promise<OrinAiNewsVerification> {
  // 安全でない記事URLは取得もリンク表示もしない（SSRF遮断。
  // 通信失敗時の「リンクは保つ」扱いとは分ける）。
  if (!isSafeHttpsUrl(url)) {
    return { url: null, urlReason: "unresolved", dateReason: "no-url" };
  }
  const primaryController = new AbortController();
  const primaryTimer = setTimeout(() => primaryController.abort(), verifyTimeoutMs);
  let primary: OrinAiNewsVerification;
  try {
    primary = await attemptVerifyArticleUrl(
      fetchImpl,
      url,
      primaryController.signal,
      nowMs,
      { "User-Agent": ORIN_AI_NEWS_RESOLVE_USER_AGENT },
    );
  } finally {
    clearTimeout(primaryTimer);
  }
  // 代替は遮断応答が返った場合だけ1回。期限切れ・通信失敗
  // （unreachable）は予算を使い切っているか再取得でも回復
  // しにくいため引き直さない。404／410 確定・日時取得済み・
  // メタデータなしも引き直さない。
  if (primary.dateReason !== "blocked" || !primary.url) return primary;
  if (!isSafeHttpsUrl(primary.url) || isOrinAiNewsRedirectorUrl(primary.url)) return primary;
  const primaryHostname = new URL(primary.url).hostname;
  const fallbackController = new AbortController();
  const fallbackTimer = setTimeout(
    () => fallbackController.abort(),
    ORIN_AI_NEWS_VERIFY_FALLBACK_TIMEOUT_MS,
  );
  let fallback: OrinAiNewsVerification;
  try {
    fallback = await attemptVerifyArticleUrl(
      fetchImpl,
      primary.url,
      fallbackController.signal,
      nowMs,
      {
        "User-Agent": ORIN_AI_NEWS_FALLBACK_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ja,en;q=0.8",
      },
    );
  } finally {
    clearTimeout(fallbackTimer);
  }
  // 代替で記事ページが読めた場合だけ採用する。遷移先が別
  // ホスト（hostname 完全一致でない）なら別記事・ログイン
  // ページ等の可能性があるため日時を採用しない。代替の
  // 404・遮断・通信失敗でも本取得の結果を維持する。
  if (!fallback.url || !isSafeHttpsUrl(fallback.url)) return primary;
  if (new URL(fallback.url).hostname !== primaryHostname) return primary;
  if (fallback.dateReason === "article-metadata" || fallback.dateReason === "article-visible") {
    return fallback;
  }
  if (fallback.dateReason === "no-metadata") return fallback;
  return primary;
}


/**
 * 見出しの選定区分と対象系統（2026-12-23、ノリさん方針）。
 * ベンチマーク対象（Google/Gemini、OpenAI/ChatGPT、
 * Anthropic/Claude、Meta/Llama）の新バージョン・新モデル・
 * 新機能をメインにし、提携・導入事例・市況・解説は後順位に
 * する。判定は見出しと出典名の文字列だけによる決定的な
 * 分類で、本文を読んでいない以上、区分は「見出し上の別」
 * として表示する（捏造しない）。
 */
const ORIN_AI_NEWS_VENDORS: readonly { vendor: string; pattern: RegExp; benchmark: boolean }[] = [
  { vendor: "Google / Gemini", pattern: /gemini|google|グーグル/i, benchmark: true },
  { vendor: "OpenAI / ChatGPT", pattern: /chatgpt|openai|gpt[- ]?\d/i, benchmark: true },
  { vendor: "Anthropic / Claude", pattern: /claude|anthropic|アンソロピック/i, benchmark: true },
  { vendor: "Meta / Llama", pattern: /llama|meta ai|\bmeta\b|メタ/i, benchmark: true },
  { vendor: "Microsoft / Copilot", pattern: /copilot|microsoft|マイクロソフト/i, benchmark: false },
  { vendor: "xAI / Grok", pattern: /grok|xai/i, benchmark: false },
  { vendor: "Apple", pattern: /apple intelligence|アップル/i, benchmark: false },
];

const NEW_VERSION_PATTERN =
  /新バージョン|新モデル|未公開モデル|次世代|最新モデル|正式版|メジャーアップデート|前世代の(?:\d+倍|倍)|性能が(?:\d+倍|倍)|new (?:model|version)|next[- ]generation|(?:gpt|gemini|claude|llama)[- ]?\d+(?:\.\d+)?/i;
const RELEASE_PATTERN =
  /発表|公開|リリース|登場|ローンチ|提供開始|配信開始|一部(?:企業|ユーザー|顧客)に提供|提供を(?:開始|拡大)|launch(?:es|ed)?|releas(?:e|es|ed)|introduc(?:e|es|ed)|unveil(?:s|ed)?|announc(?:e|es|ed)/i;
const NEW_FEATURE_PATTERN =
  /新機能|新プログラム|新サービス|機能追加|機能を(?:追加|搭載)|対応開始|利用可能に|使えるように|アップデート|new feature|adds? (?:a |the )?(?:new )?feature|now available|rolling out/i;
const SPEC_CHANGE_PATTERN =
  /憲法を?改訂|憲法改訂|協働ルール|基盤ルール|行動原則|安全基準を?改訂|利用規約を?改訂|ポリシー(?:を)?(?:改訂|変更|新設)|ルールを新設|constitution|collaboration rules/i;
const DEMOTE_PATTERN =
  /提携|導入事例|導入を決定|株価|決算|投資|買収|資金調達|解説|とは[？?]|使い方|比較|ランキング|調査|アンケート|セミナー|株価|時価総額|訴訟|規制|ガイドライン/i;

export interface OrinAiNewsClassification {
  category: OrinAiNewsCategory;
  vendor?: string;
  /** 選定順位の基礎点（区分×ベンチマーク対象）。 */
  priority: number;
}

export function classifyOrinAiNewsHeadline(title: string, source: string): OrinAiNewsClassification {
  // vendor は見出し中で最初に現れた系統を主対象とする
  // （2027-01-02 本番実測：「「Grok 5」のベータ版がリリース
  // される、Claude Opus 5.6やGPT-6.3 Astraと競る…」が、比較
  // 対象の GPT 言及により OpenAI / ChatGPT と誤判定された。
  // リスト順の先勝ちでは主対象でない比較言及が勝つため、
  // 見出し内の出現位置が最も早い系統を選ぶ。見出しに系統が
  // 無い場合のみ出典名で判定する）。
  let found: (typeof ORIN_AI_NEWS_VENDORS)[number] | undefined;
  let earliest = Number.POSITIVE_INFINITY;
  for (const entry of ORIN_AI_NEWS_VENDORS) {
    const match = entry.pattern.exec(title);
    if (match && match.index < earliest) {
      earliest = match.index;
      found = entry;
    }
  }
  if (!found) found = ORIN_AI_NEWS_VENDORS.find((entry) => entry.pattern.test(source));
  const demoted = DEMOTE_PATTERN.test(title);
  let category: OrinAiNewsCategory = "other";
  if (!demoted && (NEW_VERSION_PATTERN.test(title) || (RELEASE_PATTERN.test(title) && found))) {
    category = "new-version";
  } else if (!demoted && SPEC_CHANGE_PATTERN.test(title) && found?.benchmark) {
    // ベンチマーク先の憲法・協働ルール等の基盤仕様変更もメイン対象。
    category = "spec-change";
  } else if (!demoted && NEW_FEATURE_PATTERN.test(title)) {
    category = "new-feature";
  }
  const base = category === "new-version" ? 200 : category === "new-feature" || category === "spec-change" ? 100 : 0;
  const priority = base + (found?.benchmark ? 20 : found ? 5 : 0) - (demoted ? 50 : 0);
  return { category, ...(found ? { vendor: found.vendor } : {}), priority };
}

/**
 * 見出し1件の解決＋到達確認＋日時取得。解決（中継ページ・
 * 復号）と到達確認（記事ページ）はそれぞれ独立した期限を
 * 持つ。失敗しても見出し自体は落とさない：解決できなければ
 * url: null、日時が記事から取れなければ日時なしで出す。
 */
async function enrichHeadlineItem(
  fetchImpl: OriginSearchFetch,
  item: OrinAiNewsCandidateItem,
  resolveTimeoutMs: number,
  verifyTimeoutMs: number,
  nowMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<OrinAiNewsHeadlineItem> {
  try {
    let url = item.url;
    if (url && isOrinAiNewsRedirectorUrl(url)) {
      // 復号は上流の一時的な制限で落ちることがあるため、
      // 期限内に収まる場合は1回だけ引き直す（URL取得率、
      // 再々監査 2026-12-12）。
      const deadlineMs = Date.now() + resolveTimeoutMs;
      url = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const remainingMs = deadlineMs - Date.now();
        if (attempt > 0 && remainingMs < 1_500) break;
        if (attempt > 0) await sleep(400);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(1, deadlineMs - Date.now()));
        try {
          url = await resolveOrinAiNewsArticleUrl(fetchImpl, item.url, controller.signal);
        } finally {
          clearTimeout(timer);
        }
        if (url) break;
      }
    }
    if (!url) {
      const cls = classifyOrinAiNewsHeadline(item.title, item.source);
      return { title: item.title, url: null, source: item.source, category: cls.category, ...(cls.vendor ? { vendor: cls.vendor } : {}), urlReason: "unresolved", dateReason: "no-url" };
    }
    // 到達確認の期限管理は verifyArticleUrl 側（本取得
    // verifyTimeoutMs＋遮断時の代替1回分まで）。
    const verified = await verifyArticleUrl(fetchImpl, url, verifyTimeoutMs, nowMs);
    const cls = classifyOrinAiNewsHeadline(item.title, item.source);
    return {
      title: item.title,
      url: verified.url,
      source: item.source,
      category: cls.category,
      ...(cls.vendor ? { vendor: cls.vendor } : {}),
      ...(verified.publishedAt ? { publishedAt: verified.publishedAt } : {}),
      urlReason: verified.urlReason,
      dateReason: verified.dateReason,
    };
  } catch {
    const fallbackUrl = item.url && isSafeHttpsUrl(item.url) && !isOrinAiNewsRedirectorUrl(item.url) ? item.url : null;
    const cls = classifyOrinAiNewsHeadline(item.title, item.source);
    return {
      title: item.title,
      url: fallbackUrl,
      source: item.source,
      category: cls.category,
      ...(cls.vendor ? { vendor: cls.vendor } : {}),
      urlReason: fallbackUrl ? "resolved" : "unresolved",
      dateReason: fallbackUrl ? "unreachable" : "no-url",
    };
  }
}

/** 重複判定用のタイトル正規化（空白・句読点・括弧を落とす）。 */
function normalizeTitleForDedup(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}

/** 正規化タイトルの文字バイグラム集合（同一記事判定用）。 */
function titleBigrams(normalized: string): Set<string> {
  const grams = new Set<string>();
  for (let i = 0; i + 1 < normalized.length; i += 1) grams.add(normalized.slice(i, i + 2));
  return grams;
}

/**
 * 同一記事の重複かどうか（再々監査 2026-12-12、同一記事の
 * 寄せは 2026-12-30 本番実測で追加）。正規化タイトルが
 * 一致するか、短い方（15文字以上）が長い方の前方に一致
 * する場合に加え、文字バイグラムの Jaccard 類似度が 0.2
 * 以上の場合も同一記事として寄せる（出典ごとに見出しの
 * 言い回しが違う同一ニュースが表示7件中4件を占めた実測
 * への対策。実測の同一記事ペアは 0.21〜0.49、別記事
 * ペアは最大 0.04 で、閾値 0.2 はその中間に置く）。
 */
function isDuplicateTitle(a: string, b: string): boolean {
  const left = normalizeTitleForDedup(a);
  const right = normalizeTitleForDedup(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  if (shorter.length >= 15 && longer.startsWith(shorter)) return true;
  const leftGrams = titleBigrams(left);
  const rightGrams = titleBigrams(right);
  if (leftGrams.size === 0 || rightGrams.size === 0) return false;
  let intersection = 0;
  for (const gram of leftGrams) if (rightGrams.has(gram)) intersection += 1;
  return intersection / (leftGrams.size + rightGrams.size - intersection) >= 0.2;
}

/**
 * 短い見出しと長い見出しの同一事象判定（2027-01-02 本番
 * 実測・外部再監査7.5/10重大1件への対策）。本番で
 * 「グーグル、クリスマスのハッキングで2つのAIモデルの
 * コードが盗まれたと発表」と「「Gemini」2モデルのコード
 * 流出」が同一事象の疑いのまま並んだ。文字バイグラムの
 * Jaccard は 0.136 で閾値0.2に届かないが、短い方の
 * バイグラムが長い方に含まれる割合（包含率）は 0.40
 * あった。包含率だけでは別事象の誤統合が起きうるため、
 * 同一 vendor かつ公開日時が72時間以内という条件を
 * 重ねた場合に限り同一事象として寄せる。日時が取れて
 * いない・vendor が判定できない場合は寄せない（保守側）。
 * 極端に短い見出しの偶然の一致を避けるため、短い方の
 * バイグラム8件以上・共通4件以上も条件にする。
 *
 * 閾値は 2027-01-02 本番再測定で 0.35→0.25 へ下げた。
 * 同一事象ペア「OpenAI、大晦日にAI研究手稿55本を公開
 * ペンローズの宇宙検閲仮説に直接挑戦」と「OpenAIのAI、
 * 「宇宙検閲官仮説」に反例を提示 ブラックホールに隠れ
 * ない特異点」は Jaccard 0.161・包含率 0.286・同一
 * vendor・日時差約19分で、0.35 ではすり抜けた。一方、
 * 別事象ペア（Grok 5 ベータ版／Claude Opus 5.6 発表）は
 * 包含率 0.255 だが vendor が異なる（xAI / Grok と
 * Anthropic / Claude）ため寄せない。同 vendor の別事象
 * （Claude 3D Builds／Claude Opus 5.6 発表）は包含率
 * 0.20 で閾値未満。vendor 判定は見出し内最先出に直し、
 * 比較言及による誤判定で別事象を寄せる経路を塞いだ。
 */
export const ORIN_AI_NEWS_CONTAINMENT_THRESHOLD = 0.25;
export const ORIN_AI_NEWS_SAME_STORY_WINDOW_MS = 72 * 60 * 60 * 1000;

function isDuplicateHeadline(
  a: OrinAiNewsHeadlineItem,
  b: OrinAiNewsHeadlineItem,
): boolean {
  if (isDuplicateTitle(a.title, b.title)) return true;
  const vendorA = a.vendor ?? classifyOrinAiNewsHeadline(a.title, a.source).vendor;
  const vendorB = b.vendor ?? classifyOrinAiNewsHeadline(b.title, b.source).vendor;
  if (!vendorA || vendorA !== vendorB) return false;
  const dateA = Date.parse(a.publishedAt ?? "");
  const dateB = Date.parse(b.publishedAt ?? "");
  if (!Number.isFinite(dateA) || !Number.isFinite(dateB)) return false;
  if (Math.abs(dateA - dateB) > ORIN_AI_NEWS_SAME_STORY_WINDOW_MS) return false;
  const leftGrams = titleBigrams(normalizeTitleForDedup(a.title));
  const rightGrams = titleBigrams(normalizeTitleForDedup(b.title));
  const smaller = Math.min(leftGrams.size, rightGrams.size);
  if (smaller < 8) return false;
  let intersection = 0;
  for (const gram of leftGrams) if (rightGrams.has(gram)) intersection += 1;
  if (intersection < 4) return false;
  return intersection / smaller >= ORIN_AI_NEWS_CONTAINMENT_THRESHOLD;
}

/** 「最新」として表示する記事の鮮度上限（これより古い日付の記事は後回し）。 */
export const ORIN_AI_NEWS_FRESH_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;

/** 鮮度の最低枠：この時間以内の記事を表示に最低何件入れるか。 */
export const ORIN_AI_NEWS_RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;
export const ORIN_AI_NEWS_RECENT_MIN_COUNT = 4;

/** 多様性の上限：同一 vendor は表示に最大何件まで入れるか。 */
export const ORIN_AI_NEWS_VENDOR_MAX_COUNT = 2;

/** 見出しの完全さ（リンク＋日時＞リンクのみ＞日時のみ＞なし）。 */
function completenessScore(item: OrinAiNewsHeadlineItem): number {
  return (item.url ? 2 : 0) + (item.publishedAt ? 1 : 0);
}

/**
 * 候補から表示分を選ぶ（再々監査 2026-12-12）。重複は最も
 * 完全な1件に寄せ、カテゴリ優先→完全さ→日時降順（同点は
 * 元の順序を保つ）に並べる。表示枠の埋め方は日時取得済み
 * 優先（2027-01-02、下記）の3層で、表示数まで出す。
 */
export function selectOrinAiNewsHeadlines(
  candidates: OrinAiNewsHeadlineItem[],
  displayCount: number = ORIN_AI_NEWS_DISPLAY_COUNT,
  nowMs: number = Date.now(),
): OrinAiNewsHeadlineItem[] {
  const kept: { item: OrinAiNewsHeadlineItem; index: number }[] = [];
  candidates.forEach((item, index) => {
    const dupIndex = kept.findIndex((entry) => isDuplicateHeadline(entry.item, item));
    if (dupIndex < 0) {
      kept.push({ item, index });
      return;
    }
    if (completenessScore(item) > completenessScore(kept[dupIndex].item)) {
      kept[dupIndex] = { item, index: kept[dupIndex].index };
    }
  });
  const ranked = kept.sort((a, b) =>
    classifyOrinAiNewsHeadline(b.item.title, b.item.source).priority
      - classifyOrinAiNewsHeadline(a.item.title, a.item.source).priority
      || completenessScore(b.item) - completenessScore(a.item)
      || (Date.parse(b.item.publishedAt ?? "") || 0) - (Date.parse(a.item.publishedAt ?? "") || 0)
      || a.index - b.index);
  // 日時取得済み優先（2027-01-02 本番実測：表示7件中、日時
  // 5/7。欠落2件は blocked で、取得側の代替経路は本番出口
  // IP では遮断され効かなかったため、選別側で対処する）。
  // 診断：従来の並びはカテゴリ優先度が完全性より上にあり、
  // 完全性（日時 +1）は同優先度内の tie-break に過ぎない。
  // そのため優先度の高い日時なし記事（新バージョン 200＋
  // ベンチマーク 20 等）は、日時取得済みの低優先度候補が
  // 残っていてもそれを押しのけて表示に入っていた。鮮度判定
  // でも日時なしは「古くない」側に置かれ、鮮度切れの日時
  // 取得済みより前に来ていた。
  // 対策：表示枠は「鮮度内の日時取得済み」→「日時なし」→
  // 「鮮度切れの日時取得済み」の順に埋め、各層内では従来の
  // 並び（カテゴリ優先→完全性→日時降順→安定順）を保つ。
  // 日時なしは、鮮度内の日時取得済み候補が表示数に満たない
  // 場合の補充に回る。重要カテゴリ（新バージョン・仕様変更
  // 等）の日時なしにも例外は設けない：例外を設けると、遮断
  // 媒体の日時なし記事が再び日時取得済み候補を押しのけ、
  // 対策の目的を果たさないため。重要度は日時取得済み層内の
  // 順序と、補充に回った日時なし層内の順序に反映される。
  // 日時なしを鮮度切れより前に置くのは従来どおり（日時なし
  // は古いとは限らず、鮮度切れは古いことが確定している
  // ため。2026-12-30 本番実測で86日前の記事が「最新」に
  // 混入したことへの鮮度上限もこの層分けで維持する）。
  // publishedAt が解釈できない値の場合も日時なしとして扱う。
  // 候補数（14件）は拡大しない：候補を増やすと解決・到達
  // 確認の上流取得と待ち時間が比例して増える一方、本番で
  // 鮮度内の日時取得済み候補が表示数に満たなかった証拠は
  // まだ無い（分かっているのは表示が 5/7 だったことだけ）。
  // 本番再測定で候補内の日時取得済み件数が表示数未満だと
  // 分かれば、その時点で候補拡大を別途判断する。
  const dateMs = (item: OrinAiNewsHeadlineItem): number => Date.parse(item.publishedAt ?? "");
  const isDatedFresh = (item: OrinAiNewsHeadlineItem): boolean => {
    const ms = dateMs(item);
    return Number.isFinite(ms) && nowMs - ms <= ORIN_AI_NEWS_FRESH_LIMIT_MS;
  };
  const isDatedStale = (item: OrinAiNewsHeadlineItem): boolean => {
    const ms = dateMs(item);
    return Number.isFinite(ms) && nowMs - ms > ORIN_AI_NEWS_FRESH_LIMIT_MS;
  };
  const datedFresh = ranked.filter((entry) => isDatedFresh(entry.item));
  const undated = ranked.filter((entry) => !Number.isFinite(dateMs(entry.item)));
  const datedStale = ranked.filter((entry) => isDatedStale(entry.item));
  const tiered = [...datedFresh, ...undated, ...datedStale];

  // 鮮度・多様性・並び（2027-01-02 本番実測：表示7件の並びが
  // カテゴリ優先のままで日時順になっておらず、Anthropic が
  // 3件（うち2件は4〜6日前）占め、48時間以内は4件ちょうど
  // だった）。選別は次の順で枠を埋める：
  // 1. 48時間以内の日時取得済みを最低4件（表示数が4未満なら
  //    表示数まで）先に確保する。候補に48時間以内が4件未満
  //    しか無い回はあるだけ入れる（無いものは作れない）。
  // 2. 残り枠は従来の層順（鮮度内日時取得済み→日時なし→
  //    鮮度切れ）・カテゴリ優先で埋める。
  // どちらでも同一 vendor は最大2件までとし、3件目以降は
  // 別 vendor の候補に枠を譲る。vendor が判定できない記事は
  // 同一 vendor とは数えない（不明同士を同一と決めつけない）。
  // 48時間枠と vendor 上限が両立しない候補構成（48時間以内が
  // 同一 vendor に偏る等）では vendor 上限を優先する：鮮度枠は
  // 「上限の中で確保できる最大件数」までになる。ただし上限を
  // 守ると表示数自体が埋まらない候補構成では、最後に上限を
  // 緩めて層順で補充する（表示件数を落とすより多様性の例外を
  // 明示して出す方が、欠落理由の透明性と両立するため）。
  const limit = Math.max(0, displayCount);
  const vendorOf = (item: OrinAiNewsHeadlineItem): string | undefined =>
    item.vendor ?? classifyOrinAiNewsHeadline(item.title, item.source).vendor;
  const isRecent = (item: OrinAiNewsHeadlineItem): boolean => {
    const ms = dateMs(item);
    return Number.isFinite(ms) && nowMs - ms <= ORIN_AI_NEWS_RECENT_WINDOW_MS;
  };
  const selected: typeof tiered = [];
  const selectedSet = new Set<(typeof tiered)[number]>();
  const vendorCounts = new Map<string, number>();
  const tryAdd = (entry: (typeof tiered)[number], respectVendorCap: boolean): boolean => {
    if (selected.length >= limit || selectedSet.has(entry)) return false;
    const vendor = vendorOf(entry.item);
    if (respectVendorCap && vendor
      && (vendorCounts.get(vendor) ?? 0) >= ORIN_AI_NEWS_VENDOR_MAX_COUNT) return false;
    selected.push(entry);
    selectedSet.add(entry);
    if (vendor) vendorCounts.set(vendor, (vendorCounts.get(vendor) ?? 0) + 1);
    return true;
  };
  const recentQuota = Math.min(ORIN_AI_NEWS_RECENT_MIN_COUNT, limit);
  let recentCount = 0;
  for (const entry of tiered) {
    if (recentCount >= recentQuota) break;
    if (isRecent(entry.item) && tryAdd(entry, true)) recentCount += 1;
  }
  for (const entry of tiered) tryAdd(entry, true);
  if (selected.length < limit) {
    for (const entry of tiered) tryAdd(entry, false);
  }

  // 表示順は日時降順（新しい順）。カテゴリ優先は「どれを選ぶ
  // か」にだけ使い、「どの順で見せるか」は時系列に統一する。
  // 日時なしは日時では並べられないため、鮮度内の日時取得済み
  // の後・鮮度切れ（古いことが確定）の前に置く従来の層分けを
  // 保ち、層内はカテゴリ優先の順を保つ。同日時の日時取得済み
  // 同士もカテゴリ優先の順を保つ。
  const rankPosition = new Map(ranked.map((entry, position) => [entry, position]));
  const tierOf = (entry: (typeof tiered)[number]): number =>
    isDatedFresh(entry.item) ? 0 : isDatedStale(entry.item) ? 2 : 1;
  return [...selected]
    .sort((a, b) =>
      tierOf(a) - tierOf(b)
      || (tierOf(a) === 1
        ? (rankPosition.get(a) ?? 0) - (rankPosition.get(b) ?? 0)
        : dateMs(b.item) - dateMs(a.item)
          || (rankPosition.get(a) ?? 0) - (rankPosition.get(b) ?? 0)))
    .map((entry) => entry.item);
}

/** 同時実行数を絞って候補を処理する（上流の制限との衝突を減らす）。 */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export function createOrinAiNewsService(deps: OrinAiNewsServiceDeps = {}): OrinAiNewsService {
  const timeoutMs = deps.timeoutMs ?? ORIN_AI_NEWS_TIMEOUT_MS;
  const rssTimeoutMs = deps.rssTimeoutMs ?? ORIN_AI_NEWS_RSS_TIMEOUT_MS;
  const resolveTimeoutMs = deps.resolveTimeoutMs ?? ORIN_AI_NEWS_RESOLVE_TIMEOUT_MS;
  const cacheTtlMs = deps.cacheTtlMs ?? ORIN_AI_NEWS_CACHE_TTL_MS;
  const staleLimitMs = deps.staleLimitMs ?? ORIN_AI_NEWS_STALE_LIMIT_MS;
  const rateLimitWaitMs = deps.rateLimitWaitMs ?? ORIN_AI_NEWS_RATE_LIMIT_WAIT_MS;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));

  let cache: { fetchedAtMs: number; result: OrinAiNewsResult } | null = null;
  let inflight: Promise<OrinAiNewsResult> | null = null;

  const fetchOnce = async (): Promise<OrinAiNewsResult> => {
    const rawFetchImpl = deps.fetchImpl ?? defaultOriginSearchFetch;
    const sources = await searchGdeltHeadlines(ORIN_AI_NEWS_QUERY, {
      // 固定endpointでも redirect 先は hop ごとに再検査する。
      fetchImpl: (url, init) => fetchWithSafeHttpsRedirects(rawFetchImpl, url, init),
      timeoutMs,
    });
    // 代替ソースでも到達確認と日時の取得元は主系と同じにする
    // （GDELT の seendate は表示に使わない）。候補・重複・
    // 選別の形も主系と揃える。
    const fetchImpl = deps.fetchImpl ?? defaultOriginSearchFetch;
    const enriched = await mapWithConcurrency(
      sources.slice(0, ORIN_AI_NEWS_CANDIDATE_COUNT),
      ORIN_AI_NEWS_ENRICH_CONCURRENCY,
      (source) => enrichHeadlineItem(
        fetchImpl,
        { title: source.title, url: source.url, source: normalizeOrinAiNewsSource(source.domain) },
        resolveTimeoutMs,
        ORIN_AI_NEWS_VERIFY_TIMEOUT_MS,
        now(),
        sleep,
      ),
    );
    return { fetchedAt: new Date(now()).toISOString(), stale: false, items: selectOrinAiNewsHeadlines(enriched, ORIN_AI_NEWS_DISPLAY_COUNT, now()) };
  };

  const fetchWithRateLimitRetry = async (): Promise<OrinAiNewsResult> => {
    try {
      return await fetchOnce();
    } catch (error) {
      const failure = toFailure(error);
      if (failure.code === "http" && failure.status === 429) {
        await sleep(rateLimitWaitMs);
        return fetchOnce();
      }
      throw error;
    }
  };

  /** 主系ソース（公開 RSS）の取得。失敗は rss- 接頭辞の理由で分ける。 */
  const fetchRssHeadlines = async (): Promise<OrinAiNewsResult> => {
    const fetchImpl = deps.fetchImpl ?? defaultOriginSearchFetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), rssTimeoutMs);
    let text: string;
    try {
      const response = await fetchWithSafeHttpsRedirects(fetchImpl, ORIN_AI_NEWS_RSS_URL, {
        headers: { "User-Agent": "ORIGIN-Personal/1.0 (https://origin-personal.vercel.app; ai-news)" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new OrinAiNewsUnavailableError({ code: "rss-http", status: response.status });
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof OrinAiNewsUnavailableError) throw error;
      if (error instanceof OriginUnsafeUrlError) {
        throw new OrinAiNewsUnavailableError({ code: "rss-unsafe-redirect" });
      }
      if (controller.signal.aborted) throw new OrinAiNewsUnavailableError({ code: "rss-timeout" });
      throw new OrinAiNewsUnavailableError({ code: "rss-network" });
    } finally {
      clearTimeout(timer);
    }
    const parsed = parseOrinAiNewsRss(text);
    if (parsed.length === 0) {
      throw new OrinAiNewsUnavailableError({ code: "rss-invalid" });
    }
    // Q7-03: 中継 URL は記事 URL へ解決できた見出しだけリンクに
    // する。候補（表示数より多め）の解決・到達確認・日時取得を
    // 同時実行数を絞って試み、重複を寄せて完全なものから
    // 表示数まで出す（再々監査 2026-12-12）。
    const enriched = await mapWithConcurrency(
      parsed,
      ORIN_AI_NEWS_ENRICH_CONCURRENCY,
      (item) => enrichHeadlineItem(fetchImpl, item, resolveTimeoutMs, ORIN_AI_NEWS_VERIFY_TIMEOUT_MS, now(), sleep),
    );
    return { fetchedAt: new Date(now()).toISOString(), stale: false, items: selectOrinAiNewsHeadlines(enriched, ORIN_AI_NEWS_DISPLAY_COUNT, now()) };
  };

  return {
    getHeadlines(): Promise<OrinAiNewsResult> {
      if (cache && now() - cache.fetchedAtMs <= cacheTtlMs) {
        return Promise.resolve(cache.result);
      }
      if (inflight) return inflight;
      inflight = (async () => {
        try {
          const result = await fetchRssHeadlines();
          cache = { fetchedAtMs: now(), result };
          return result;
        } catch (error) {
          const failure: OrinAiNewsFailure = error instanceof OrinAiNewsUnavailableError
            ? error.failure
            : { code: "rss-unknown" };
          deps.onFailure?.(failure);
          // 代替ソース（GDELT）の受け皿。主系の RSS が引けない
          // 時だけ通る。ここも失敗したら、その理由も記録に残し
          // てから、前回分（stale）→ 主系の理由での失敗、の順に
          // 倒す。
          try {
            const fallback = await fetchWithRateLimitRetry();
            cache = { fetchedAtMs: now(), result: fallback };
            return fallback;
          } catch (fallbackError) {
            deps.onFailure?.(toFailure(fallbackError));
          }
          if (cache && now() - cache.fetchedAtMs <= staleLimitMs) {
            return { ...cache.result, stale: true };
          }
          throw new OrinAiNewsUnavailableError(failure);
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    },
  };
}

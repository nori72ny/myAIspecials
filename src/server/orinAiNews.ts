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

/** 固定クエリ（利用者の情報は一切含まない。従来のエンドポイントから移設）。 */
export const ORIN_AI_NEWS_QUERY = "人工知能 OR 生成AI OR 大規模言語モデル OR \"artificial intelligence\" OR \"large language model\"";
/** 主系ソース（公開 RSS、鍵不要・固定クエリのみ）。 */
export const ORIN_AI_NEWS_RSS_URL = "https://news.google.com/rss/search"
  + `?q=${encodeURIComponent("人工知能 OR 生成AI OR 大規模言語モデル")}&hl=ja&gl=JP&ceid=JP:ja`;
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
export const ORIN_AI_NEWS_TIMEOUT_MS = 20_000;
export const ORIN_AI_NEWS_CACHE_TTL_MS = 10 * 60 * 1000;
export const ORIN_AI_NEWS_STALE_LIMIT_MS = 24 * 60 * 60 * 1000;
export const ORIN_AI_NEWS_RATE_LIMIT_WAIT_MS = 5_500;

/** リンクの状態（欠落理由の透明化、再々監査 2026-12-12）。 */
export type OrinAiNewsUrlReason = "resolved" | "unresolved" | "gone" | "redirected";
/** 日時の状態（欠落理由の透明化、再々監査 2026-12-12）。 */
export type OrinAiNewsDateReason =
  | "article-metadata"
  | "article-visible"
  | "blocked"
  | "unreachable"
  | "no-metadata"
  | "unverified-page"
  | "no-url";
/**
 * 日時の精度区分（合格助言 2026-12-12）。日付のみの記事に
 * 時刻を補完して表示しない：date-only は publishedAt が
 * "YYYY-MM-DD" で、画面は「時刻記載なし」と区別して出す。
 */
export type OrinAiNewsDatePrecision = "datetime" | "date-only";
/**
 * 到達検証の結果（合格助言 2026-12-12 の4段階：200・
 * リダイレクト先・タイトル一致・本文400字以上）。全段階を
 * 通ったものだけ verified。未確認は画面にも明示する。
 */
export type OrinAiNewsVerification = "verified" | "unverified";
/** 選定のカテゴリ枠（合格助言 2026-12-12：モデル2・企業導入2・法規制2・インフラ1）。 */
export type OrinAiNewsCategory = "model" | "enterprise" | "regulation" | "infrastructure" | "other";

export interface OrinAiNewsHeadlineItem {
  title: string;
  /** 記事そのものの URL。解決できなかった中継 URL の見出しは null（画面はリンクにしない）。 */
  url: string | null;
  /** 正規化済みの出典名。 */
  source: string;
  /**
   * 記事ページ自身の公開日時。精度が date-only の場合は
   * "YYYY-MM-DD"（時刻を補完しない）。記事から取れない
   * 場合は持たない。
   */
  publishedAt?: string;
  /** publishedAt の精度区分。publishedAt がある場合のみ持つ。 */
  publishedAtPrecision?: OrinAiNewsDatePrecision;
  /** リンクが付いた／付かなかった理由。 */
  urlReason: OrinAiNewsUrlReason;
  /** 日時が付いた／付かなかった理由。 */
  dateReason: OrinAiNewsDateReason;
  /** 到達検証4段階の結果。 */
  verification: OrinAiNewsVerification;
  /** 選定カテゴリ。 */
  category: OrinAiNewsCategory;
  /** 選定スコア（0-100。80以上が合格助言の選定基準）。 */
  score: number;
}

/** 選定で除外した候補と理由（除外履歴の証拠、合格助言 2026-12-12）。 */
export interface OrinAiNewsExcludedItem {
  title: string;
  reason: "lecture" | "book" | "event" | "duplicate" | "not-selected";
}

export interface OrinAiNewsResult {
  fetchedAt: string;
  items: OrinAiNewsHeadlineItem[];
  /** 選定で除外した候補（全件の証拠として応答に残す）。 */
  excluded: OrinAiNewsExcludedItem[];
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

function isSafeHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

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
  if (!articleId) return null;
  try {
    const page = await fetchImpl(url, {
      headers: { "User-Agent": ORIN_AI_NEWS_RESOLVE_USER_AGENT },
      signal,
    });
    const finalUrl = typeof page.url === "string" ? page.url : "";
    if (finalUrl && isSafeHttpsUrl(finalUrl) && !isOrinAiNewsRedirectorUrl(finalUrl)) {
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
    const response = await fetchImpl(ORIN_AI_NEWS_DECODE_ENDPOINT, {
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
  /** datetime 精度は ISO 8601、date-only 精度は "YYYY-MM-DD"。 */
  publishedAt: string;
  /** 明示メタデータ由来か、本文脇の日付表示由来か。 */
  kind: "metadata" | "visible";
  /** 時刻まで分かるか、日付のみか（時刻を補完しない）。 */
  precision: OrinAiNewsDatePrecision;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 日付のみの値を "YYYY-MM-DD" のまま検証する（合格助言
 * 2026-12-12：00:00 や正午で時刻を補完しない）。鮮度の窓は
 * 日付の終わり（その日の23:59 UTC）で測る。
 */
function saneDateOnly(year: number, month: number, day: number, nowMs: number, maxAgeMs: number): string | null {
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  if (ms > nowMs + DAY_MS) return null;
  if (ms + DAY_MS < nowMs - maxAgeMs) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * メタデータの日付文字列を精度つきで検証する。時刻成分の
 * ない値（"2026-12-10" 等）は date-only として扱い、
 * Date.parse の UTC 深夜解釈で時刻を捏造しない。
 */
function saneTimestamp(
  raw: string,
  nowMs: number,
  maxAgeMs: number,
): { publishedAt: string; precision: OrinAiNewsDatePrecision } | null {
  const trimmed = raw.trim();
  const dateOnly = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(trimmed);
  if (dateOnly) {
    const value = saneDateOnly(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), nowMs, maxAgeMs);
    return value ? { publishedAt: value, precision: "date-only" } : null;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  if (ms > nowMs + DAY_MS) return null;
  if (ms < nowMs - maxAgeMs) return null;
  return { publishedAt: new Date(ms).toISOString(), precision: "datetime" };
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
    const found1 = saneTimestamp(found[1], nowMs, 365 * DAY_MS);
    if (found1) return { ...found1, kind: "metadata" };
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
    const found2 = saneTimestamp(content[1], nowMs, 365 * DAY_MS);
    if (found2) return { ...found2, kind: "metadata" };
  }
  // 3. ラベル付き日付表示（掲載日・公開日・発表日・配信日・投稿日）。
  const labeled = /(?:掲載日|公開日|発表日|配信日|投稿日)\s*[:：]?\s*(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?/.exec(head);
  if (labeled) {
    const value = saneDateOnly(Number(labeled[1]), Number(labeled[2]), Number(labeled[3]), nowMs, 365 * DAY_MS);
    if (value) return { publishedAt: value, kind: "visible", precision: "date-only" };
  }
  // 4. <time datetime>（鮮度の窓を絞る）。
  for (const timeMatch of head.matchAll(/<time[^>]*datetime="([^"]+)"/g)) {
    const found3 = saneTimestamp(timeMatch[1], nowMs, 30 * DAY_MS);
    if (found3) return { ...found3, kind: "visible" };
  }
  // 5. 本文脇の日付表示（YYYY年M月D日）。先頭付近で最初に
  // 現れる、鮮度の窓を満たす日付だけを使う。
  const bodyHead = html.slice(0, 200_000);
  for (const dateMatch of bodyHead.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) {
    const value = saneDateOnly(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]), nowMs, 30 * DAY_MS);
    if (value) return { publishedAt: value, kind: "visible", precision: "date-only" };
  }
  return null;
}

/**
 * 記事 URL の到達検証と日時取得（再監査 2026-12-12、合格
 * 助言 2026-12-12 で4段階に強化）。
 * 段階1：最終ステータスが 200 のみを検証済みとする。
 * 404／410 は記事が無いことが確定するためリンクにしない。
 * 403・429・5xx・通信失敗は、サーバー側が遮断されている
 * だけで利用者は到達できる可能性があるため、リンクは保ち
 * 未確認と明示する（日時も出さない）。
 * 段階2：リダイレクト先がトップページ／ログイン等に落ちて
 * いる場合は記事に到達していないためリンクにしない。
 * 段階3：ページのタイトル（og:title／<title>）が見出しと
 * 一致するか。段階4：本文テキストが400字以上あるか。
 * 段階3・4を通らないページは別記事・ソフト404の可能性が
 * あるため、日時を出さず未確認と明示する（リンクは保つ）。
 */
interface OrinAiNewsVerifyOutcome {
  url: string | null;
  publishedAt?: string;
  publishedAtPrecision?: OrinAiNewsDatePrecision;
  urlReason: OrinAiNewsUrlReason;
  dateReason: OrinAiNewsDateReason;
  verification: OrinAiNewsVerification;
}

/** リダイレクト先が記事でない場所（トップ／ログイン等）かどうか。 */
function isNonArticleLanding(requestedUrl: string, finalUrl: string | undefined): boolean {
  if (!finalUrl || finalUrl === requestedUrl) return false;
  try {
    const requested = new URL(requestedUrl);
    const landed = new URL(finalUrl);
    if (requested.pathname.length <= 1) return false;
    if (landed.pathname === "/" || landed.pathname === "") return true;
    return /\/(login|signin|sign-in|auth|account|subscribe|paywall)(\/|$)/i.test(landed.pathname);
  } catch {
    return false;
  }
}

/** ページのタイトル（og:title 優先、次に <title>）。 */
function extractPageTitle(html: string): string | null {
  const head = html.slice(0, 256_000);
  for (const tagMatch of head.matchAll(/<meta[^>]*>/g)) {
    const tag = tagMatch[0];
    if (!tag.includes('property="og:title"') && !tag.includes("property='og:title'")) continue;
    const content = /content="([^"]+)"/.exec(tag) ?? /content='([^']+)'/.exec(tag);
    if (content) return unescapeXmlText(content[1]);
  }
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  return title ? unescapeXmlText(title[1]) : null;
}

/**
 * 見出しとページタイトルの一致。媒体名の付加や切り詰めを
 * 許すため、正規化後の包含か、短い側の前方一致（15字以上）
 * で判定する。どちらか取れない場合は一致とみなさない。
 */
function pageTitleMatchesHeadline(headline: string, pageTitle: string | null): boolean {
  if (!pageTitle) return false;
  const left = normalizeTitleForDedup(headline);
  const right = normalizeTitleForDedup(pageTitle);
  if (!left || !right) return false;
  if (left === right || right.includes(left) || left.includes(right)) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.length >= 15 && longer.startsWith(shorter.slice(0, 15));
}

/**
 * 本文テキストの概算文字数（スクリプト・スタイル・タグを
 * 除く）。正規表現による除去は不完全なサニタイズとして
 * CodeQL に指摘されるため、状態機械で走査する。ここでは
 * 文字数を数えるだけで、除去結果を表示や実行には使わない。
 */
function visibleTextLength(html: string): number {
  const lower = html.toLowerCase();
  let length = 0;
  let index = 0;
  let lastWasSpace = true;
  while (index < html.length) {
    if (html[index] === "<") {
      const scriptOpen = lower.startsWith("<script", index);
      const styleOpen = lower.startsWith("<style", index);
      if (scriptOpen || styleOpen) {
        const closeTag = scriptOpen ? "</script>" : "</style>";
        const closeIndex = lower.indexOf(closeTag, index);
        index = closeIndex < 0 ? html.length : closeIndex + closeTag.length;
      } else {
        const tagEnd = html.indexOf(">", index);
        index = tagEnd < 0 ? html.length : tagEnd + 1;
      }
      if (!lastWasSpace) {
        length += 1;
        lastWasSpace = true;
      }
      continue;
    }
    const char = html[index];
    if (/\s/.test(char)) {
      if (!lastWasSpace) {
        length += 1;
        lastWasSpace = true;
      }
    } else {
      length += 1;
      lastWasSpace = false;
    }
    index += 1;
  }
  return lastWasSpace && length > 0 ? length - 1 : length;
}

async function verifyArticleUrl(
  fetchImpl: OriginSearchFetch,
  url: string,
  headlineTitle: string,
  signal: AbortSignal,
  nowMs: number,
): Promise<OrinAiNewsVerifyOutcome> {
  try {
    const response = await fetchImpl(url, {
      headers: { "User-Agent": ORIN_AI_NEWS_RESOLVE_USER_AGENT },
      signal,
    });
    if (response.status === 404 || response.status === 410) {
      return { url: null, urlReason: "gone", dateReason: "no-url", verification: "unverified" };
    }
    if (response.status !== 200) {
      return { url, urlReason: "resolved", dateReason: "blocked", verification: "unverified" };
    }
    if (isNonArticleLanding(url, response.url)) {
      return { url: null, urlReason: "redirected", dateReason: "no-url", verification: "unverified" };
    }
    const html = await response.text();
    const titleOk = pageTitleMatchesHeadline(headlineTitle, extractPageTitle(html));
    const bodyOk = visibleTextLength(html) >= 400;
    if (!titleOk || !bodyOk) {
      return { url, urlReason: "resolved", dateReason: "unverified-page", verification: "unverified" };
    }
    const extracted = extractArticlePublishedAt(html, nowMs);
    if (!extracted) {
      return { url, urlReason: "resolved", dateReason: "no-metadata", verification: "verified" };
    }
    return {
      url,
      publishedAt: extracted.publishedAt,
      publishedAtPrecision: extracted.precision,
      urlReason: "resolved",
      dateReason: extracted.kind === "metadata" ? "article-metadata" : "article-visible",
      verification: "verified",
    };
  } catch {
    return { url, urlReason: "resolved", dateReason: "unreachable", verification: "unverified" };
  }
}

/**
 * 見出し1件の解決＋到達確認＋日時取得。解決（中継ページ・
 * 復号）と到達確認（記事ページ）はそれぞれ独立した期限を
 * 持つ。失敗しても見出し自体は落とさない：解決できなければ
 * url: null、日時が記事から取れなければ日時なしで出す。
 */
/** 解決・到達検証済みの候補（カテゴリ・スコアは選定で付ける）。 */
export type OrinAiNewsEnrichedItem = Omit<OrinAiNewsHeadlineItem, "category" | "score">;

async function enrichHeadlineItem(
  fetchImpl: OriginSearchFetch,
  item: OrinAiNewsCandidateItem,
  resolveTimeoutMs: number,
  verifyTimeoutMs: number,
  nowMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<OrinAiNewsEnrichedItem> {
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
      return { title: item.title, url: null, source: item.source, urlReason: "unresolved", dateReason: "no-url", verification: "unverified" };
    }
    const verifyController = new AbortController();
    const verifyTimer = setTimeout(() => verifyController.abort(), verifyTimeoutMs);
    let verified: OrinAiNewsVerifyOutcome;
    try {
      verified = await verifyArticleUrl(fetchImpl, url, item.title, verifyController.signal, nowMs);
    } finally {
      clearTimeout(verifyTimer);
    }
    return {
      title: item.title,
      url: verified.url,
      source: item.source,
      ...(verified.publishedAt ? { publishedAt: verified.publishedAt, publishedAtPrecision: verified.publishedAtPrecision } : {}),
      urlReason: verified.urlReason,
      dateReason: verified.dateReason,
      verification: verified.verification,
    };
  } catch {
    const fallbackUrl = item.url && !isOrinAiNewsRedirectorUrl(item.url) ? item.url : null;
    return {
      title: item.title,
      url: fallbackUrl,
      source: item.source,
      urlReason: fallbackUrl ? "resolved" : "unresolved",
      dateReason: fallbackUrl ? "unreachable" : "no-url",
      verification: "unverified",
    };
  }
}

/** 重複判定用のタイトル正規化（空白・句読点・括弧を落とす）。 */
function normalizeTitleForDedup(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}

/**
 * 同一記事の重複かどうか（再々監査 2026-12-12）。正規化
 * タイトルが一致するか、短い方（15文字以上）が長い方の
 * 前方に一致する場合を重複とする（出典違いの配信で末尾に
 * 媒体名等が付く形を拾う）。
 */
function isDuplicateTitle(a: string, b: string): boolean {
  const left = normalizeTitleForDedup(a);
  const right = normalizeTitleForDedup(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.length >= 15 && longer.startsWith(shorter);
}

/**
 * 選定フィルタ（合格助言 2026-12-12）。大学講演・書籍紹介・
 * イベント告知の形をした見出しは、実務直結の動きではない
 * ため表示から外し、除外履歴に理由を残す。告知の形に絞り、
 * 「会議を開催した」のような報道の形は外さない。
 */
const EXCLUSION_PATTERNS: ReadonlyArray<{ reason: "lecture" | "book" | "event"; pattern: RegExp }> = [
  { reason: "lecture", pattern: /(講演会|特別講演|基調講演|講演します|講演予定|セミナー開催|シンポジウム|フォーラム開催|登壇します|登壇予定)/ },
  { reason: "book", pattern: /(書籍|新刊|著書|出版記念|電子書籍|書店で発売|書籍紹介)/ },
  { reason: "event", pattern: /(イベント開催|開催します|開催決定|開催予定|参加者募集|参加申込|申込受付|事前登録|ウェビナー|展示会に出展|出展します|来場登録)/ },
];

function exclusionReason(title: string): "lecture" | "book" | "event" | null {
  for (const entry of EXCLUSION_PATTERNS) {
    if (entry.pattern.test(title)) return entry.reason;
  }
  return null;
}

/** カテゴリ判定（枠：モデル2・企業導入2・法規制2・インフラ1）。 */
const CATEGORY_PATTERNS: ReadonlyArray<{ category: OrinAiNewsCategory; pattern: RegExp }> = [
  { category: "regulation", pattern: /(規制|法案|法律|ガイドライン|著作権|個人情報保護|当局|政府|省庁|委員会|罰則|義務化|禁止)/ },
  { category: "enterprise", pattern: /(導入|採用|提携|連携|業務提携|共同開発|実証実験|活用開始|提供開始|サービス開始|企業向け|法人向け)/ },
  { category: "model", pattern: /(モデル|LLM|GPT|Gemini|Claude|推論|マルチモーダル|ベンチマーク|エージェント|生成AI|大規模言語)/i },
  { category: "infrastructure", pattern: /(GPU|データセンター|半導体|チップ|電力|クラウド基盤|サーバー|インフラ|計算資源)/i },
];

export function classifyOrinAiNewsCategory(title: string): OrinAiNewsCategory {
  for (const entry of CATEGORY_PATTERNS) {
    if (entry.pattern.test(title)) return entry.category;
  }
  return "other";
}

const CATEGORY_SLOTS: Readonly<Record<OrinAiNewsCategory, number>> = {
  model: 2,
  enterprise: 2,
  regulation: 2,
  infrastructure: 1,
  other: Number.POSITIVE_INFINITY,
};

/** 実務直結の信号（選定スコアの実務分）。 */
const PRACTICAL_PATTERN = /(導入|提供開始|発表|公開|リリース|アップデート|料金|値下げ|無料化|API|提携|買収|投資|売上|決算|規制|ガイドライン|義務化|対応開始|利用可能|正式版)/g;

/** 公開時刻の推定ミリ秒（date-only はその日の終わり）。取れなければ null。 */
function publishedMs(item: OrinAiNewsEnrichedItem): number | null {
  if (!item.publishedAt) return null;
  if (item.publishedAtPrecision === "date-only") {
    const ms = Date.parse(`${item.publishedAt}T23:59:59Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(item.publishedAt);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 選定スコア（0-100、合格助言 2026-12-12：80以上が基準）。
 * 到達検証30＋日時15＋鮮度25＋実務直結30。鮮度は72時間
 * 以内を満点圏とし、それより古いものは段階的に下げる。
 */
export function scoreOrinAiNewsHeadline(item: OrinAiNewsEnrichedItem, nowMs: number): number {
  let score = 0;
  score += item.verification === "verified" ? 30 : item.url ? 15 : 0;
  score += item.publishedAt ? (item.publishedAtPrecision === "date-only" ? 10 : 15) : 0;
  const ms = publishedMs(item);
  if (ms !== null) {
    const ageMs = nowMs - ms;
    if (ageMs <= DAY_MS) score += 25;
    else if (ageMs <= 3 * DAY_MS) score += 18;
    else if (ageMs <= 7 * DAY_MS) score += 8;
  }
  const practicalHits = item.title.match(PRACTICAL_PATTERN)?.length ?? 0;
  score += Math.min(30, practicalHits * 10);
  return score;
}

/** 鮮度の段（72時間以内＞日時不明＞72時間超）。 */
function freshnessTier(item: OrinAiNewsEnrichedItem, nowMs: number): number {
  const ms = publishedMs(item);
  if (ms === null) return 1;
  return nowMs - ms <= 3 * DAY_MS ? 0 : 2;
}

export interface OrinAiNewsSelection {
  items: OrinAiNewsHeadlineItem[];
  excluded: OrinAiNewsExcludedItem[];
}

/**
 * 候補から表示分を選ぶ（再々監査 2026-12-12 の重複・完全さ
 * に、合格助言 2026-12-12 の選定フィルタを重ねる）。
 * 講演・書籍・イベント告知は除外し、重複はスコアの高い
 * 1件に寄せる。鮮度の段（72時間以内優先）とスコア80以上を
 * 先に、カテゴリ枠（モデル2・企業導入2・法規制2・
 * インフラ1）を守って選び、枠が余れば次点で埋める。
 * 除外した全件は理由つきで返す（除外履歴の証拠）。
 */
export function selectOrinAiNewsHeadlines(
  candidates: OrinAiNewsEnrichedItem[],
  nowMs: number,
  displayCount: number = ORIN_AI_NEWS_DISPLAY_COUNT,
): OrinAiNewsSelection {
  const excluded: OrinAiNewsExcludedItem[] = [];
  const scored: { item: OrinAiNewsHeadlineItem; index: number; tier: number }[] = [];
  candidates.forEach((candidate, index) => {
    const reason = exclusionReason(candidate.title);
    if (reason) {
      excluded.push({ title: candidate.title, reason });
      return;
    }
    const item: OrinAiNewsHeadlineItem = {
      ...candidate,
      category: classifyOrinAiNewsCategory(candidate.title),
      score: scoreOrinAiNewsHeadline(candidate, nowMs),
    };
    const dupIndex = scored.findIndex((entry) => isDuplicateTitle(entry.item.title, item.title));
    if (dupIndex < 0) {
      scored.push({ item, index, tier: freshnessTier(candidate, nowMs) });
      return;
    }
    if (item.score > scored[dupIndex].item.score) {
      excluded.push({ title: scored[dupIndex].item.title, reason: "duplicate" });
      scored[dupIndex] = { item, index: scored[dupIndex].index, tier: freshnessTier(candidate, nowMs) };
    } else {
      excluded.push({ title: item.title, reason: "duplicate" });
    }
  });
  const ranked = [...scored].sort(
    (a, b) => a.tier - b.tier || b.item.score - a.item.score || a.index - b.index,
  );
  const picked: typeof ranked = [];
  const pickedIndexes = new Set<number>();
  const categoryCounts = new Map<OrinAiNewsCategory, number>();
  const tryPick = (entry: (typeof ranked)[number], respectSlots: boolean): boolean => {
    if (picked.length >= displayCount || pickedIndexes.has(entry.index)) return false;
    if (respectSlots && (categoryCounts.get(entry.item.category) ?? 0) >= CATEGORY_SLOTS[entry.item.category]) {
      return false;
    }
    picked.push(entry);
    pickedIndexes.add(entry.index);
    categoryCounts.set(entry.item.category, (categoryCounts.get(entry.item.category) ?? 0) + 1);
    return true;
  };
  // 第1巡：鮮度72時間以内・スコア80以上・カテゴリ枠内。
  for (const entry of ranked) {
    if (entry.tier === 0 && entry.item.score >= 80) tryPick(entry, true);
  }
  // 第2巡：カテゴリ枠内で残りを埋める。
  for (const entry of ranked) tryPick(entry, true);
  // 第3巡：枠を超えても表示数を埋める（空き枠より次点）。
  for (const entry of ranked) tryPick(entry, false);
  for (const entry of ranked) {
    if (!pickedIndexes.has(entry.index)) {
      excluded.push({ title: entry.item.title, reason: "not-selected" });
    }
  }
  return { items: picked.map((entry) => entry.item), excluded };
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
    const sources = await searchGdeltHeadlines(ORIN_AI_NEWS_QUERY, {
      fetchImpl: deps.fetchImpl,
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
    const selection = selectOrinAiNewsHeadlines(enriched, now());
    return { fetchedAt: new Date(now()).toISOString(), stale: false, items: selection.items, excluded: selection.excluded };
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
      const response = await fetchImpl(ORIN_AI_NEWS_RSS_URL, {
        headers: { "User-Agent": "ORIGIN-Personal/1.0 (https://origin-personal.vercel.app; ai-news)" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new OrinAiNewsUnavailableError({ code: "rss-http", status: response.status });
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof OrinAiNewsUnavailableError) throw error;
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
    const selection = selectOrinAiNewsHeadlines(enriched, now());
    return { fetchedAt: new Date(now()).toISOString(), stale: false, items: selection.items, excluded: selection.excluded };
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

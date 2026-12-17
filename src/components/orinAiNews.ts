/**
 * オリンパネル「AIの最新情報」の見出し層のロジック（拡張設計
 * ORIN_PANEL_EXPANSION_DESIGN_2026-11-25 §8.3・§8.4）。
 *
 * 見出しはタブを開くたびに、パネル専用の取得口
 * （GET /api/orin/ai-news）から取る。サーバー側は固定クエリだけで
 * GDELT を引くため、利用者の会話・依頼・個人情報は一切送られない。
 * 結果はメモリ内だけに持ち（端末にもサーバーにも保存しない）、
 * 同一セッションで30分以内の再表示は前回分を使う。
 * 要約文はここでは作らない（見出しは見出しとして正直に出す、§8.5）。
 */

export interface OrinAiNewsHeadline {
  title: string;
  /**
   * 記事そのものの URL。サーバー側で中継 URL から解決できな
   * かった見出しは null で届き、画面はリンクにせず出典名だけ
   * を表示する（Q7-03：中継を記事リンクと偽らない）。
   */
  url: string | null;
  /** 出典ドメインの表示名（例：blog.google）。 */
  source: string;
  /** ISO 8601。取れない場合は undefined。 */
  publishedAt?: string;
  /** リンクが付いた／付かなかった理由（サーバーの理由コード）。 */
  urlReason?: string;
  /** 日時が付いた／付かなかった理由（サーバーの理由コード）。 */
  dateReason?: string;
}

const URL_REASONS = new Set(['resolved', 'unresolved', 'gone']);
const DATE_REASONS = new Set([
  'article-metadata', 'article-visible', 'blocked', 'unreachable', 'no-metadata', 'no-url',
]);

export interface OrinAiNewsPayload {
  fetchedAt: string;
  items: OrinAiNewsHeadline[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafeHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** 取得口の応答を検証して取り込む。形が合わないものは落とす／全体が合わなければ null。 */
export function parseOrinAiNewsPayload(raw: unknown): OrinAiNewsPayload | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  if (typeof raw.fetchedAt !== 'string' || Number.isNaN(new Date(raw.fetchedAt).getTime())) return null;
  if (!Array.isArray(raw.items)) return null;
  const items: OrinAiNewsHeadline[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) continue;
    if (typeof entry.title !== 'string' || !entry.title.trim()) continue;
    // url は「記事 URL の文字列」か「解決できなかったことを示す
    // null」のどちらか。それ以外の形は壊れた項目として落とす。
    let url: string | null = null;
    if (typeof entry.url === 'string') {
      if (!isSafeHttpsUrl(entry.url)) continue;
      url = entry.url;
    } else if (entry.url !== null && entry.url !== undefined) {
      continue;
    }
    if (typeof entry.source !== 'string' || !entry.source.trim()) continue;
    const publishedAt = typeof entry.publishedAt === 'string' && !Number.isNaN(new Date(entry.publishedAt).getTime())
      ? entry.publishedAt
      : undefined;
    const urlReason = typeof entry.urlReason === 'string' && URL_REASONS.has(entry.urlReason)
      ? entry.urlReason
      : undefined;
    const dateReason = typeof entry.dateReason === 'string' && DATE_REASONS.has(entry.dateReason)
      ? entry.dateReason
      : undefined;
    items.push({ title: entry.title.trim(), url, source: entry.source.trim(), publishedAt, urlReason, dateReason });
  }
  // 表示は公開日時の新しい順（本番欠陥 2026-12-17：「28分前」が
  // 「4時間前」の後ろに来た）。サーバー側でも並べるが、古い応答や
  // キャッシュでも逆転しないよう取込側でも保証する。日時不明は
  // 日時ありの後ろに置き、同点は元の順序を保つ（安定ソート）。
  // 上限7件は並べ替えた後に切る（新しい7件を残す）。
  const publishedMs = (item: OrinAiNewsHeadline): number => {
    const ms = item.publishedAt ? new Date(item.publishedAt).getTime() : Number.NaN;
    return Number.isFinite(ms) ? ms : -1;
  };
  items.sort((a, b) => publishedMs(b) - publishedMs(a));
  return { fetchedAt: raw.fetchedAt, items: items.slice(0, 7) };
}

/* ------------------------------------------------------------------ */
/* セッション内キャッシュ（メモリのみ、30分）                          */
/* ------------------------------------------------------------------ */

export const ORIN_AI_NEWS_CACHE_MS = 30 * 60 * 1000;

let headlineCache: OrinAiNewsPayload | null = null;

export function getOrinAiNewsCache(now: number): OrinAiNewsPayload | null {
  if (!headlineCache) return null;
  const fetched = new Date(headlineCache.fetchedAt).getTime();
  if (!Number.isFinite(fetched) || now - fetched > ORIN_AI_NEWS_CACHE_MS) return null;
  return headlineCache;
}

export function storeOrinAiNewsCache(payload: OrinAiNewsPayload): void {
  headlineCache = payload;
}

export function clearOrinAiNewsCache(): void {
  headlineCache = null;
}

/* ------------------------------------------------------------------ */
/* 表示用の時刻テキスト                                                */
/* ------------------------------------------------------------------ */

/** 見出しの相対時刻（「3時間前」形式）。日付が読めない場合は null。 */
export function orinAiNewsRelativeTime(iso: string | undefined, now: number, ja: boolean): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return null;
  const diffMs = Math.max(0, now - then);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 5) return ja ? 'たった今' : 'just now';
  if (minutes < 60) return ja ? `${minutes}分前` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return ja ? `${hours}時間前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return ja ? `${days}日前` : `${days}d ago`;
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * ダイジェストが「今週のまとめ」と言える鮮度か（外部監査
 * 2026-12-11 第2弾）。同梱データはデプロイで差し替える静的
 * データのため、差し替えが滞ると古いまとめが「今週」として
 * 出続ける。更新日から7日を超えたら鮮度切れとして、画面は
 * 「固定の解説」のラベルに切り替える。日付が読めない場合も
 * 鮮度切れ側に倒す（新しいと偽らない）。
 */
export function orinAiNewsDigestIsFresh(updatedAt: string, now: number): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(updatedAt);
  if (!match) return false;
  const updatedMs = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  if (!Number.isFinite(updatedMs)) return false;
  return now - updatedMs <= 7 * 24 * 60 * 60 * 1000;
}

/**
 * ダイジェストの更新日表示（「2026年11月25日更新」）。年を省くと
 * 更新停止が長引いた時にいつの11月25日か読めないため、常に出す
 * （本番欠陥 2026-12-17）。
 */
export function orinAiNewsDigestUpdatedText(updatedAt: string, ja: boolean): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(updatedAt);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return ja ? `${year}年${month}月${day}日更新` : `Updated ${EN_MONTHS[month - 1]} ${day}, ${year}`;
}

/**
 * 更新停止中のダイジェストの明示文。古いまとめを最新扱いせず、
 * いつ更新が止まって何日経ったかをそのまま出す（新規取得や
 * 日付の書き換えはしない）。日付が読めない場合は経過日数を
 * 作らず、停止の事実だけを言う。
 */
export function orinAiNewsDigestStaleText(updatedAt: string, now: number, ja: boolean): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(updatedAt);
  const updatedMs = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
    : Number.NaN;
  const days = Number.isFinite(updatedMs)
    ? Math.max(0, Math.floor((now - updatedMs) / (24 * 60 * 60 * 1000)))
    : null;
  const updatedText = orinAiNewsDigestUpdatedText(updatedAt, ja);
  if (ja) {
    const head = updatedText
      ? `このまとめは${updatedText}で、更新が止まっています${days !== null ? `（${days}日前）` : ''}。`
      : 'このまとめは更新が止まっています。';
    return `${head}最新情報としては扱いません。新しい情報は上の「最新の見出し」をご覧ください。`;
  }
  const head = updatedText
    ? `This digest was ${updatedText.charAt(0).toLowerCase()}${updatedText.slice(1)} and has not been updated since${days !== null ? ` (${days} days ago)` : ''}.`
    : 'This digest has not been updated recently.';
  return `${head} It is not treated as the latest information. See the latest headlines above for newer information.`;
}

/** 見出し層の取得時刻表示（「15:04 時点」）。 */
export function orinAiNewsFetchedAtText(fetchedAt: string, ja: boolean): string | null {
  const date = new Date(fetchedAt);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return ja ? `${hh}:${mm} 時点` : `as of ${hh}:${mm}`;
}

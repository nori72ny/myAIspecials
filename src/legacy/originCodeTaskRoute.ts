/**
 * Lightweight code-task route decision (2026-12-28, code-fail8 wiring).
 *
 * Production 47-case run (main 05ee56f1): bug-fix requests without
 * レビュー landed on "implementation" and code explanations likewise,
 * carrying the ~9,000-token compact instruction with thinking
 * unsuppressed and 4,096/6,144 completion caps — 100s timeouts (504)
 * and length-empty bodies (502), 8 failures. The review route
 * (~700 prompt tokens, thinking off, 2,048 cap) succeeded at ~13s
 * median. Self-contained bugfix / code-only / explain requests get
 * the same lightweight shape here, without the findings-JSON
 * contract (genuine reviews only; forcing it on a code-only request
 * was case N-30's not-json rejection).
 *
 * Pure and deterministic; no model call. Consumed by the Cloudflare
 * provider client, which is the single execution path both routers
 * share, so no router change is needed.
 */

export type OriginCodeTaskKind = "review" | "bugfix" | "code-only" | "explain" | "none";

export interface OriginCodeTaskRouteDecision {
  kind: OriginCodeTaskKind;
  /** Replace the heavy compact instruction with the lightweight one. */
  lightweight: boolean;
  suppressThinking: boolean;
  /** Completion cap for the lightweight route; null keeps the plan budget. */
  completionBudgetTokens: number | null;
}

interface ScannedFence {
  lang: string;
  body: string;
}

/**
 * Single-pass fence scanner (2026-12-31, PR #1995 external
 * reinspection 8.77/10 P0). The previous fence regex was flagged by
 * CodeQL as polynomial, and the indexOf retry loop that replaced it
 * could rescan the same newline for every malformed header
 * ("```".repeat(n) + "x\n"), which is quadratic. This state machine
 * examines each character a bounded number of times: prose is
 * scanned once for an opening fence, fence content once for its
 * closing fence, and scanning resumes after the close. An unclosed
 * fence ends the scan (the remainder stays prose), so no position
 * is ever rescanned. Total work is O(message length).
 */
function scanFences(message: string): {
  prose: string;
  fences: ScannedFence[];
  hasUnclosedFence: boolean;
} {
  const proseParts: string[] = [];
  const fences: ScannedFence[] = [];
  const n = message.length;
  let proseStart = 0;
  let i = 0;
  let hasUnclosedFence = false;
  while (i + 2 < n) {
    if (message[i] !== "`" || message[i + 1] !== "`" || message[i + 2] !== "`") {
      i += 1;
      continue;
    }
    // Opening fence at i: scan once for the closing fence.
    let close = -1;
    for (let j = i + 3; j + 2 < n; j += 1) {
      if (message[j] === "`" && message[j + 1] === "`" && message[j + 2] === "`") {
        close = j;
        break;
      }
    }
    if (close < 0) {
      hasUnclosedFence = true;
      break;
    }
    proseParts.push(message.slice(proseStart, i), " ");
    const inner = message.slice(i + 3, close);
    const newline = inner.indexOf("\n");
    fences.push(
      newline < 0
        ? { lang: inner, body: "" }
        : { lang: inner.slice(0, newline), body: inner.slice(newline + 1) },
    );
    i = close + 3;
    proseStart = i;
  }
  proseParts.push(message.slice(proseStart));
  return { prose: proseParts.join(""), fences, hasUnclosedFence };
}

function splitFences(message: string): { prose: string; fenceCount: number } {
  const { prose, fences } = scanFences(message);
  return { prose, fenceCount: fences.length };
}

export function classifyOriginCodeTaskKind(message: string): OriginCodeTaskKind {
  const { prose, fenceCount } = splitFences(message);
  const codeOnly =
    /コードのみ|コードブロックで(?:コード)?のみ|code only/i.test(prose) ||
    /(?:関数|コード)を書いて/.test(prose);
  if (codeOnly) return "code-only";
  if (fenceCount === 0) {
    return /(?:説明して|explain)/i.test(prose) &&
      /(?:python|javascript|sql|コード|関数|リスト|クロージャ|join)/i.test(prose)
      ? "explain"
      : "none";
  }
  if (/レビュー|review/i.test(prose)) return "review";
  if (/バグ|修正|直し|fix|bug/i.test(prose)) return "bugfix";
  if (/説明|explain/i.test(prose)) return "explain";
  return "none";
}

/**
 * Genuine review/security findings request (2026-12-31 short-answer
 * 502 fix): supplied material in a code fence plus a review/audit
 * ask in the prose around it. classifyTask defaults every
 * keyword-less ordinary question to "review", so taskType alone
 * must never select the findings-JSON contract — production
 * 2026-12-30/31 measured 5/5 short questions answered in 3-10
 * chars of plain prose and rejected as not-json (HTTP 502). A
 * missed genuine review (unfenced material) degrades to an
 * ordinary prose answer, never to a rejection.
 */
const TECHNICAL_FENCE_LANG = /^(?:python|py|javascript|js|typescript|ts|tsx|jsx|sql|java|c|cpp|c\+\+|csharp|cs|go|rust|rs|ruby|rb|php|swift|kotlin|scala|sh|bash|shell|zsh|powershell|ps1|html|css|scss|json|jsonc|yaml|yml|toml|ini|env|dockerfile|xml|graphql|prisma)$/i;
// A bare security/vulnerability word is not a review ask: it may be
// an identifier or a definitional question ("security変数の意味は？"
// with fenced code still took the findings route and 502'd on the
// short plain answer, Claude reinspection 2027-01-01). Only an
// audit/check/presence phrasing counts as a technical review ask.
const TECHNICAL_REVIEW_ASK = /監査(?:して|ください|をお願い|お願い)|脆弱性(?:は|が|を)?(?:ありますか|あるか|ないか|診断|チェック|監査|見て|確認|指摘)|セキュリティ(?:監査|診断|チェック|レビュー|上の(?:問題|リスク|脆弱)|を(?:見て|確認|チェック))|security\s+(?:audit|review|check)|vulnerabilit(?:y|ies)\s+(?:audit|check|scan|review)/i;
// The technical material must be the review target, not merely
// mentioned: "映画のレビューを書いて。コードは関係ありません" plus a
// fence took the findings route on the bare コード mention and a
// short prose answer would 502 (isolated audit 2027-01-01).
const TECHNICAL_TARGET = /(?:コード|プログラム|スクリプト|関数|実装|クエリ|設定ファイル|構成ファイル|認証処理|認可処理|code|sql)(?:を|の|について|は)?(?:レビュー|監査|チェック|診断|指摘|問題点)|(?:コード|プログラム|スクリプト|関数|実装)(?:レビュー|監査|チェック|診断)|\breview\s+(?:this|the following|the|it)\b|\bcode\s+review\b/i;
// "本" must not substring-match 本番/本日/本人 (「本番の脆弱性を監査」
// was excluded as a book review); only a book as the review object
// counts. English objects are word-bounded for the same reason
// (notebook, gameplay).
const GENERAL_REVIEW_OBJECT = /映画|ドラマ|アニメ|漫画|マンガ|小説|書籍|絵本|文庫本|単行本|(?:^|[、。\sはがをの])本(?:の|を|は|が|について|レビュー)|商品|製品|作品|音楽|楽曲|ゲーム|レストラン|飲食店|ホテル|旅行|\b(?:movie|film|book|novel|product|restaurant|hotel|game|song|music)s?\b/i;

function hasTechnicalMaterial(fences: readonly ScannedFence[]): boolean {
  return fences.some(({ lang, body }) => {
    // An empty labelled fence (or inline ```python```) carries no
    // material to review; forcing findings-JSON on it rejects the
    // ordinary prose answer (isolated audit 2027-01-01).
    if (body.trim().length === 0) return false;
    // Language label: case/space tolerant, first token wins
    // (" Python ", "python title=x").
    const langToken = lang.trim().split(/\s+/, 1)[0] ?? "";
    if (TECHNICAL_FENCE_LANG.test(langToken)) return true;
    // Unlabelled fence: require code/config shape, not plain prose.
    // Inspect only a bounded prefix so a huge body cannot make the
    // shape regexes the bottleneck; material shape shows up early.
    const head = body.length > 8192 ? body.slice(0, 8192) : body;
    return /(?:^|\n)[ \t]*(?:def |function |class |const |let |var |import |from \S+ import|SELECT\b|INSERT\b|UPDATE\b|DELETE\b|CREATE\b|#include|public |private |return\b|if\s*\(|for\s*\(|while\s*\()/i.test(head)
      || /[{};][ \t]*$|=>|:=|==|!=|&&|\|\|/m.test(head);
  });
}

// Only ignoring the supplied code itself counts. Ignoring part of
// it ("コードのコメントを無視してレビュー", "ignore the code
// comments and review this code") is still a genuine review of the
// material; the previous proximity pattern excluded those too.
const IGNORE_MATERIAL = /(?:コード(?:部分|全体|ブロック|そのもの)?|code\s*block)(?:は|を|も|については|のことは)?(?:無視|ignore|見ないで|見ずに|触れないで)|\b(?:ignore|disregard)\s+(?:(?:the|this|that|supplied|following)\s+)*(?:code|snippet)(?:\s+block)?(?!\s+(?:comments?|commentary|formatting|style|whitespace))\b/i;
// A negated ask is not an ask ("レビューしてくださいとは言っていません").
// Safe-side only: a missed genuine review degrades to prose.
const NEGATED_ASK = /(?:レビュー|監査|指摘|チェック|診断)(?:してほしい|して欲しい|してください|して)?とは言って(?:いません|いない|ません|ない)|(?:レビュー|監査|チェック|診断)(?:は)?(?:しないで|しなくて|不要です|不要|いりません|要りません|いらない|結構です)|(?:レビュー|監査|指摘|チェック|診断)(?:する)?わけでは(?:ありません|ない)|(?:レビュー|監査|チェック|診断)(?:する)?必要(?:は)?(?:ありません|ないです|ない|なし)|必要(?:は)?(?:ありません|ない)(?:ので|ため)?[^。\n]{0,20}(?:レビュー|監査|チェック|診断)|\b(?:do not|don't|dont|never)\s+(?:please\s+)?(?:review|audit|check)\b|\bno\s+(?:review|audit|check)\s+(?:needed|necessary|required)\b|\bno\s+need\s+(?:for\s+(?:you|us|me|anyone)\s+)?to\s+(?:review|audit|check)\b|\bno\s+need\s+for\s+(?:a\s+|the\s+)?(?:review|audit|check)\b|\b(?:do not|don't|doesn't|does not|didn't|did not)\s+need\s+to\s+(?:review|audit|check)\b|\bneedn't\s+(?:review|audit|check)\b|\bnot\s+(?:necessary|needed|required)\s+to\s+(?:review|audit|check)\b|\b(?:isn't|is not|wasn't|was not)\s+(?:necessary|needed|required)\s+to\s+(?:review|audit|check)\b|\b(?:reviewing|auditing|checking)\b[^.\n]{0,40}\bnot\s+(?:necessary|needed|required)\b|\bnot\s+asking\s+(?:you\s+)?to\s+(?:review|audit|check)\b/i;
// Past-tense report is not a present ask (Claude reinspection
// 2027-01-01, major): "昨日レビューしてもらいました" /
// "I asked you to review this code yesterday" plus a fence took
// the findings route on the embedded request form, so a short
// summary answer could be rejected as not-json (502). Past
// phrases are removed before detection, so a separate present
// ask in the same message still counts.
const PAST_ASK_PHRASE = /(?:レビュー|監査|チェック|診断|確認)(?:を)?(?:して)?(?:くださいました|もらいました|もらった|いただきました|いただいた|くれました|しました|した|済みです|済み|完了しました|完了した|終わりました|終わった)|(?:レビュー|監査|チェック|診断)(?:を)?依頼(?:しました|した)|\basked\s+(?:you\s+)?to\s+(?:review|audit|check)\b[^.\n]*|\b(?:was|were|been|being)\s+(?:reviewed|audited|checked)\b|\b(?:review|audit|check)\s+(?:was\s+)?(?:completed|done|finished)\b/gi;
// A request phrase mentioned as a phrase ("レビューしてくださいという文を
// 英訳して") is a translation/explanation task, not a request.
const MENTIONED_ASK = /(?:レビュー|監査|指摘|チェック|診断)(?:してください|してほしい|して欲しい|して)という(?:文|依頼文|表現|言葉|言い方)/;
// Request form only (Claude reinspection 2027-01-01, major finding):
// a review/audit word used as a noun or identifier is not an ask.
// "review関数は何をしますか", "audit関数は何をしますか",
// "監査関数は何をしますか", "コードレビューのやり方を教えて" and
// "What does the review function do?" plus a technical fence took
// the findings route on the bare word, so a short prose explanation
// could be rejected as not-json (502). Only an explicit request
// form counts: 〜して/してください/お願い/してほしい, a presence
// question (脆弱性はありますか), or an English imperative
// (review/audit/check this..., please review, security audit
// please). A missed noun-only ask degrades to prose, never 502.
const REVIEW_REQUEST_FORM = /(?:レビュー|監査|指摘|チェック|診断|確認)(?:を)?(?:してほしい|して欲しい|してください|して|お願い(?:します|です)?|頼みます|頼む)|(?:レビュー|監査|指摘)のお願い|問題点(?:を|が|は)?(?:指摘|教えて|洗い出|あれば|ありますか|あるか|ないか)|脆弱性(?:は|が)?(?:ありますか|あるか|ないか)|脆弱性を(?:見て|確認して|チェックして|診断して|指摘して)|セキュリティを(?:見て|確認して|チェックして)|\bplease\s+(?:review|audit|check)\b|\bplease\s+(?:do|perform|run)\s+(?:a\s+)?(?:security\s+)?(?:audit|review|check)\b|\b(?:do|perform|run)\s+a\s+security\s+(?:audit|review|check)\b|\b(?:review|audit)\s+(?:this|the following|the|it)\b|\bcheck\s+(?:this|the following|the|it|for)\b|\b(?:security|vulnerability)\s+(?:audit|review|check|scan)\s+please\b|\bwould\s+you\s+mind\s+(?:reviewing|auditing|checking)\b|\b(?:do|perform|conduct|run)\s+(?:a\s+)?(?:code\s+|security\s+)?(?:review|audit|check)\b|(?:問題|不具合|脆弱性)(?:が|は)?(?:ないか|あるか|ありますか)(?:を)?(?:確認|見て|チェック|診断)/i;

/**
 * Remove quoted spans (「…」『…』 "…" “…” '…' and inline `…`
 * code spans) in one linear pass: mentioned text is not a
 * request, in English either ("Review this code" — translate
 * this). The regex
 * form (/「[^」]*」|『[^』]*』/g) was flagged by CodeQL as
 * polynomial on many repeated opening brackets (2027-01-01).
 * An unclosed quote keeps the remainder verbatim, matching the
 * previous regex behavior; scanning resumes after each close, so
 * no position is examined more than a bounded number of times.
 */
function stripQuotedSpans(prose: string): string {
  const CLOSE: Record<string, string> = {
    "「": "」",
    "『": "』",
    '"': '"',
    "\u201c": "\u201d",
    "\u2018": "\u2019",
    "\u00ab": "\u00bb",
    "\u201e": "\u201c",
    "\u2039": "\u203a",
    "\u300a": "\u300b",
    "\u3008": "\u3009",
    "'": "'",
    "`": "`",
  };
  const parts: string[] = [];
  const n = prose.length;
  let start = 0;
  let i = 0;
  while (i < n) {
    const ch = prose[i];
    const closeCh = CLOSE[ch];
    if (closeCh === undefined) {
      i += 1;
      continue;
    }
    // An apostrophe inside a word ("don't") is not a quote opener.
    if (ch === "'" && i > 0 && /[A-Za-z]/.test(prose[i - 1])) {
      i += 1;
      continue;
    }
    let close = prose.indexOf(closeCh, i + 1);
    // A curly apostrophe inside a word ("‘don’t review…’") is not
    // the closing quote; keep searching past word-internal ones.
    // Each skipped candidate is passed once, so this stays linear.
    while (
      close >= 0 &&
      (closeCh === "\u2019" || closeCh === "'") &&
      close > 0 &&
      close + 1 < n &&
      /[A-Za-z]/.test(prose[close - 1]) &&
      /[A-Za-z]/.test(prose[close + 1])
    ) {
      close = prose.indexOf(closeCh, close + 1);
    }
    if (close < 0) break;
    // A single-quote span must end at a word boundary, otherwise
    // the closing candidate is an apostrophe, not a quote end.
    if (ch === "'" && close + 1 < n && /[A-Za-z]/.test(prose[close + 1])) {
      i += 1;
      continue;
    }
    parts.push(prose.slice(start, i), " ");
    i = close + 1;
    start = i;
  }
  parts.push(prose.slice(start));
  return parts.join("");
}
export function isOriginGenuineReviewFindingsRequest(message: string | undefined): boolean {
  if (!message) return false;
  const { prose, fences, hasUnclosedFence } = scanFences(message);
  // No fenced material (incl. unclosed fence / past-turn-only code):
  // safe ordinary prose review, never findings-JSON rejection. A
  // trailing unclosed fence also stays safe-side: the material
  // boundary is ambiguous, so do not force the findings contract.
  if (fences.length === 0 || hasUnclosedFence || !hasTechnicalMaterial(fences)) return false;
  // Quoted text is mentioned, not requested: "「レビューしてください」
  // という文を英訳して" plus a fence is a translation task, and the
  // short translated answer must not be JSON-rejected. Ask/target
  // detection runs on prose with quoted spans removed (safe-side).
  // Curly apostrophe in a contraction ("don’t review") must reach
  // the negation patterns in straight form; a curly opening
  // apostrophe used the same way ("don‘t") likewise.
  const normalizedProse = prose.replace(/([A-Za-z])[\u2018\u2019]([A-Za-z])/g, "$1'$2");
  let ask = stripQuotedSpans(normalizedProse);
  // A single quoted request that is the whole prose ("“Review
  // this code.”" / "「このコードをレビューしてください」" plus a
  // fence) is the request itself, not a mention of one; quoted
  // mentions carry outside text (translate/explain/said) and stay
  // stripped. Repeated quoted spans are not a single request.
  const trimmedProse = normalizedProse.trim();
  const QUOTE_PAIRS: Record<string, string> = {
    "「": "」", "『": "』", '"': '"', "\u201c": "\u201d",
    "\u2018": "\u2019", "\u00ab": "\u00bb", "'": "'",
  };
  const opener = trimmedProse[0];
  const closer = opener !== undefined ? QUOTE_PAIRS[opener] : undefined;
  if (closer !== undefined) {
    const rest = trimmedProse.slice(1).replace(/[。.!！?？\s]+$/u, "");
    if (
      rest.endsWith(closer) &&
      trimmedProse.split(opener).length === 2 &&
      ask.trim().length === 0
    ) {
      ask = rest.slice(0, -closer.length);
    }
  }
  ask = ask.replace(PAST_ASK_PHRASE, " ");
  // Explicitly ignoring the supplied code ("コード部分は無視して")
  // means the review target is something else (external B03).
  if (IGNORE_MATERIAL.test(ask)) return false;
  if (NEGATED_ASK.test(ask)) return false;
  if (MENTIONED_ASK.test(ask)) return false;
  const reviewAsk = /レビュー|review|監査|指摘|問題点|audit|脆弱性(?:は|が|を)?(?:ありますか|あるか|ないか|診断|チェック|監査|見て|確認|指摘)|セキュリティ(?:監査|診断|チェック|レビュー|を(?:見て|確認|チェック))|security\s+(?:audit|review|check)|vulnerabilit(?:y|ies)|(?:問題|不具合)(?:が|は)?(?:ないか|あるか|ありますか)|\bcheck\s+(?:this|the\s+following|the\s+(?:code|snippet|program|script|implementation)|it)\b/i.test(ask);
  if (!reviewAsk) return false;
  // Request-form gate: noun/identifier mentions and explanation
  // questions ("review関数は何をしますか", "コードレビューの
  // やり方") are ordinary prose, never findings-JSON.
  if (!REVIEW_REQUEST_FORM.test(ask)) return false;
  // Definitional question about a word ("security変数の意味は？",
  // "レビューとは何ですか？") with fenced code is an ordinary short
  // question, not a findings request, unless an explicit review /
  // audit / findings ask is also present.
  const explicitAsk = /レビュー(?:して|ください|お願い)|監査(?:して|ください|お願い)|指摘(?:して|ください|お願い)|\bplease\s+(?:review|audit|check)\b/i.test(ask);
  if (!explicitAsk && /(?:意味|とは何|どういう意味|やり方|使い方|手順を|手順の|方法を教えて|方法の説明)/.test(ask)) return false;
  // English how-to / meaning questions are explanations, not asks
  // ("How do I review this code?", "Explain how to do a security
  // audit"), unless a separate please-review ask is also present.
  if (!explicitAsk && /\b(?:how\s+(?:do|can|should)\s+(?:i|we|you)\b[^.\n]{0,60}\b(?:review|audit|check)\b|how\s+to\s+(?:do\s+|perform\s+|run\s+|conduct\s+)?(?:a\s+)?(?:security\s+|code\s+)?(?:review|audit|check)\b|how\s+to\s+(?:review|audit|check)\b|what\s+does\b[^.\n]{0,80}\bmean\b|explain\s+how\s+to\b)/i.test(ask)) return false;
  const technicalTarget = TECHNICAL_TARGET.test(ask);
  // General-content review (movie/product/book...) with an unrelated
  // fence is not a technical review, unless the technical material
  // is explicitly the review target (mere mention is not enough).
  if (GENERAL_REVIEW_OBJECT.test(ask) && !technicalTarget) return false;
  // Writing a review is authorship, not inspecting supplied material,
  // unless the technical target is explicit.
  if ((/レビューを(?:書いて|作成|作って)/.test(ask) || /\bwrite (?:a |the )?review\b/i.test(ask)) && !technicalTarget) return false;
  if (technicalTarget || TECHNICAL_REVIEW_ASK.test(ask)) return true;
  // Bare ask over the supplied fence ("詳しくレビューしてください" +
  // technical fence) still targets that material.
  return /レビュー(?:を)?(?:して|ください|お願い|してほしい|して欲しい)|監査(?:を)?(?:して|ください|お願い)|監査のお願い|問題点(?:を|が|は|の)?(?:指摘|教えて|あれば|洗い出|チェック|確認)|指摘(?:して|ください|お願い)|指摘をお願い|\b(?:review|audit) (?:this|the following|the|it)\b|\bcheck (?:this|the following|it|for)\b|\bcheck\b[^.\n]{0,40}\bvulnerabilit(?:y|ies)\b|\baudit please\b|\bplease (?:review|audit|check)\b|\bcheck\s+(?:the\s+(?:code|snippet|program|script|implementation)\b|the\s+following\b)|\bwould\s+you\s+mind\s+(?:reviewing|auditing|checking)\b|\b(?:do|perform|conduct|run)\s+(?:a\s+)?(?:code\s+|security\s+)?(?:review|audit|check)\b|(?:問題|不具合|脆弱性)(?:が|は)?(?:ないか|あるか|ありますか)(?:を)?(?:確認|見て|チェック|診断)/i.test(ask);
}

export function decideOriginCodeTaskRoute(message: string): OriginCodeTaskRouteDecision {
  const kind = classifyOriginCodeTaskKind(message);
  switch (kind) {
    case "bugfix":
    case "code-only":
      return { kind, lightweight: true, suppressThinking: true, completionBudgetTokens: 1024 };
    case "explain":
      return { kind, lightweight: true, suppressThinking: true, completionBudgetTokens: 2048 };
    default:
      // review keeps the findings-JSON route; none keeps the plan route.
      return { kind, lightweight: false, suppressThinking: false, completionBudgetTokens: null };
  }
}

/**
 * Lightweight instruction for bugfix / code-only / explain. Carries
 * the load-bearing rules the heavy compact base carried for these
 * shapes (equivalence, unexecuted disclosure, premise marking) in
 * short form. It replaces the assembled instruction on this route,
 * so premise/voice/detail suffixes do not ride along; the premise
 * rule below covers premise marking for these self-contained tasks.
 */
export function originLightweightCodeTaskInstruction(kind: OriginCodeTaskKind): string {
  const shape =
    kind === "code-only"
      ? "Return only the requested code in one code block, with no explanation, unless the request asks otherwise."
      : kind === "explain"
        ? "Explain the asked concept directly, with a short code example when it helps. State each concept's defining behavior explicitly."
        : "Return the complete corrected code in one code block. Before it, state in one or two sentences what the bug was and what you changed. Do not change behavior the request did not ask to change: keep the original return shape, cardinality, and side effects unless the bug itself is that shape.";
  return [
    "You are ORIGIN, answering a self-contained code task in the user's language (Japanese unless the user wrote otherwise).",
    shape,
    "Trace the supplied code before describing it; never attribute behavior it does not have. When the replacement must produce the same result, check boundary cases (empty input, missing rows, zero values, duplicates) and say so only for cases you actually traced; name any premise the sameness rests on.",
    "Use every name exactly as defined; define every name you use. Leave nothing unused.",
    "Never claim code was executed or verified. Unless the user asked for code with no explanation at all, state after the code block, in Japanese: 「このコードは実行して確認していません。」",
    "Never present dangerous code as a fix: parameterize SQL with the parameter token the given code's API uses, never concatenate; no eval/exec on untrusted input; password storage uses a dedicated password hash, never MD5/SHA1.",
    "Do not invent facts, sources, or execution results. If a premise is uncertain, state it as a premise instead of asserting it.",
  ].join("\n");
}

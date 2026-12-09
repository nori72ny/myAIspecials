/**
 * Deterministic comparison table (register §100 follow-up,
 * external design adopted 2026-12-07, §4): for a comparison,
 * the table is built FIRST, from the adopted evidence alone,
 * with no model in the loop. Every cell is a verbatim substring
 * of a cited source sentence, so the citation gate passes by
 * construction. Since the production re-measurement (2026-12-07,
 * 1/5 passed) the table is also the FINAL answer for this shape:
 * the synthesis stage does not run for a comparison, so it can
 * no longer rewrite cells or drop the source list (ChatGPT
 * diagnosis P3/P4); the source list is generated programmatically
 * from the cited cells below.
 *
 * Fee facts are restricted to the adopted shapes — an amount
 * with a unit, a digit-less range statement ("月額数百円から",
 * fourth design 2026-12-08), a free/0円 statement, or a
 * 要見積／非公開 statement from the company's own (dedicated)
 * source. A roundup's claim of non-disclosure is not an
 * official confirmation. Unit-less numbers (the "39" / "6"
 * fragments the old structured extraction harvested from roundup
 * prose) are never fee facts.
 *
 * Second design (Claude, adopted 2026-12-07 after the second
 * production re-measurement): companies are fixed by a registry
 * with alias integration before collecting; binding and the
 * delivery checks resolve every name form; and a row is shown
 * only when complete — a fee fact (amount / free / confirmed
 * quote-or-undisclosed, the latter two counting as valid fee
 * states with their source) plus a grounded feature. A company
 * whose row cannot be completed is excluded and named with its
 * reason; the earlier "no statement" placeholder cell is no
 * longer a valid row state.
 */
import { splitGroundedResearchSentences } from "./groundedResearchSynthesisV12.js";
import { comparisonEntityKey } from "../search/originComparisonDiscovery.js";
import {
  comparisonClassificationOrigin,
  type OriginComparisonClassificationOrigin,
} from "../search/originComparisonRegistry.js";

export interface ComparisonTableSource {
/** Citation id in pool order: "S1", "S2", … */
  id: string;
  title: string;
  url: string;
  excerpt: string;
}

export interface ComparisonTableEntityInput {
  name: string;
/** Identity key (・・whitespace/legal forms removed). */
  key: string;
/** Citation ids of this entity's dedicated per-company sources. */
  dedicatedSourceIds: readonly string[];
/**
 * Service / brand name aliases of the same company, when a
 * company registry entry fixed this entity (register §100,
 * second design 2026-12-07). Binding and the delivery checks
 * resolve a sentence's company through every form — the corpus
 * speaks in service names, and a formal-name-only binding both
 * emptied rows (the company's own service-named evidence bound
 * to nobody) and contaminated them (a service-named sentence
 * counted as nameless and blanket-bound to another company).
 */
  aliases?: readonly string[];
/**
 * Aliases another real company also uses for its own service
 * (register §100, third design 2026-12-07). A contested alias
 * alone never attributes a sentence to this company.
 */
  contestedAliases?: readonly string[];
/** Official domains of the company, when registry-fixed. */
  officialDomains?: readonly string[];
/**
 * Classification provenance per dedicated source (register §100,
 * fourth design 2026-12-08): source id → why the source was
 * attributed to this entity, as recorded by
 * classifyComparisonResults. A source whose dedication came only
 * through a contested alias ("contested_only") is never this
 * entity's own voice. Absent entries are derived from the
 * source's own title + excerpt by the same rule.
 */
  dedicatedSourceOrigins?: Readonly<Record<string, OriginComparisonClassificationOrigin>>;
}

/** A company known to the genre but outside the comparison set
 * (register §100, fourth design 2026-12-08): its name forms mark
 * another company's territory in headers and provider phrases,
 * never this row's. Carried as a build option, not per entity. */
export interface ComparisonKnownOtherCompany {
  name: string;
  aliases?: readonly string[];
}

export type ComparisonPriceKind = "amount" | "range" | "free" | "quote" | "none";

export interface ComparisonTableCell {
  text: string;
  sourceId: string;
}

export interface ComparisonTableRow {
  name: string;
  priceKind: ComparisonPriceKind;
  price: ComparisonTableCell | null;
  feature: ComparisonTableCell | null;
}

const PRICE_AMOUNT_PATTERNS: readonly RegExp[] = [
  /(?:月額|年額|月々|初期費用|導入費用|入会金|年会費|基本料金|利用料|会費|料金)[^。\n]{0,24}?\d[\d,.]*\s*(?:万?円)(?:\s*[／/]\s*(?:月|年|人|名|会員))?/u,
  /\d[\d,.]*\s*万?円\s*(?:[／/]\s*(?:月|年|人|名|会員)|から|〜|~|以上)/u,
];
/**
 * Digit-less range price (register §100, fourth design
 * 2026-12-08, Claude Q4): an official "月額数百円から" states a
 * real fee range without digits, and the amount tier's digit
 * requirement dropped it (production re-measurement round 4:
 * Relo Club's official row states "1名あたり月額「数百円〜」"
 * and nothing else). The frame (月額／年額／1人あたり…) plus a
 * 数百円-class range is required, so a bare "数百円" in prose
 * never qualifies.
 */
const PRICE_RANGE_PATTERN = /(?:月額|年額|月々|1人あたり|一人あたり|1名あたり)(?:[^。\n]{0,24}?)(?:数百円|数千円|数万円)(?:\s*(?:から|〜|~|以上))?/u;
// The 0円 token needs a left boundary: inside "1,250円" the
// substring "0円" is the tail of an amount, not a free
// statement (latent until the sixth design, when a rejected
// amount first fell through to this tier).
const PRICE_FREE_PATTERN = /(?:初期費用|入会金|年会費|導入費用)?\s*(?:無料|(?<![\d,])0円|ゼロ円)/u;
// 見積書 (an estimate DOCUMENT) is not a by-estimate fee
// statement: the negative lookahead keeps document names out
// of the quote tier (round-5 diagnosis: the production fee
// cell's fragment began with 「見積書・請求書の名義…」).
const PRICE_QUOTE_PATTERN = /(?:要|ご)?(?:お?問い合わせ|見積(?:もり|り)?(?!書)|個別見積(?!書)|非公開)/u;

/**
 * Free-statement qualification (register §100, third design
 * 2026-12-07, defect A): the bare free pattern matches ANY
 * occurrence of 無料／0円, so a feature sentence about a free
 * add-on for a specific audience ("内定者向けの「WELBOX for
 * Freshers」も無料で利用でき…") filled the fee cell whenever
 * no amount sentence was available (production re-measurement
 * round 3, 4 of 10 answers). A sentence counts as a FREE FEE
 * STATEMENT only when all of these hold:
 *
 * - it explicitly says 無料／0円／ゼロ円;
 * - a fee noun （初期費用・月額・会費・利用料・料金…) and the
 *   free token meet in one clause — the sentence has a main
 *   clause that states a fee (a feature sentence that merely
 *   contains a fee noun elsewhere, or a free token with no fee
 *   noun at all, is not a fee statement);
 * - the free scope is not limited to a specific audience
 *   （内定者向け・新卒向け・学生向け): a free offer for new
 *   hires is not the company's fee. (Plan- or campaign-scoped
 *   free statements WITH a fee main clause still qualify —
 *   the verbatim cell carries the limitation in its text.)
 */
const FREE_FEE_NOUN_PATTERN = /(初期費用|入会金|年会費|導入費用|月額料金|月会費|月額|月々|年額|会費|利用料|料金|基本料金)/;
const FREE_TOKEN_PATTERN = /(無料|(?<![\d,])0円|ゼロ円)/;
const FREE_AUDIENCE_SCOPE_PATTERN = /(内定者向け|内定者|新卒者向け|新卒向け|学生向け|学生限定|内定者限定)/;

export function freeStatementOk(sentence: string): boolean {
  if (!FREE_TOKEN_PATTERN.test(sentence)) return false;
  if (FREE_AUDIENCE_SCOPE_PATTERN.test(sentence)) return false;
  const clauses = sentence.split(/、/);
  if (clauses.some((clause) => FREE_FEE_NOUN_PATTERN.test(clause) && FREE_TOKEN_PATTERN.test(clause))) return true;
  // Fee noun and free token in one breath across a 、 boundary
  // ("月額料金は、無料です") — allow a short window.
  return /(?:初期費用|入会金|年会費|導入費用|月額料金|月会費|月額|月々|年額|会費|利用料|料金|基本料金)[^。]{0,10}?(?:無料|(?<![\d,])0円|ゼロ円)/.test(sentence);
}

/**
 * Quote-statement qualification (register §100, sixth design
 * 2026-12-09, defect 2): the bare quote pattern matches ANY
 * occurrence of 問い合わせ／見積／非公開, so a support-desk
 * sentence ("各サービスに関する問い合わせは、420席体制の専用
 * コールセンターが受け付けています。") filled the fee cell of
 * a company whose sources stated no fee at all (production
 * re-measurement round 6: イーウェル, in every answer). The
 * free tier has guarded against this shape since round 3 with
 * freeStatementOk; the quote tier had no equivalent, and the
 * B1 re-verification tested the same bare pattern that had
 * selected the cell, so it could never catch the shape. A
 * sentence counts as a QUOTE FEE STATEMENT only when the FEE
 * is the topic and the by-inquiry / non-disclosure token is
 * its predicate:
 *
 * - a fee noun （料金・費用・価格・月額・会費…) is followed,
 *   within a few characters, by a topic marker （は／が／：）;
 * - the quote token follows within a short window holding no
 *   second topic marker — a second は／が makes the token
 *   predicate something else ("料金が記載された資料は非公開
 *   です" states the DOCUMENT is undisclosed, not the fee);
 * - the token is not the object of a reception verb
 *   （受け付け): "料金に関するお問い合わせは専用窓口で受け
 *   付けています" is a statement about a help desk — it
 *   already fails the topic rule (the inquiry, not the fee,
 *   is the topic), and the guard also covers its は-governed
 *   variant.
 *
 * The same strict definition backs priceCellMatchesKind, so
 * the pick-time re-verification and the delivery gate judge
 * by it too — the selection pattern alone no longer verifies
 * itself.
 */
const QUOTE_FEE_NOUN_PATTERN = /(初期費用|入会金|年会費|導入費用|月額料金|月会費|月額|月々|年額|会費|利用料|料金|基本料金|価格|費用)/;
const QUOTE_TOKEN_PATTERN = /((?:要|お)?問い?合わせ|お?見積(?:もり|り)?(?!書)|個別見積(?:もり|り)?|非公開)/;
const QUOTE_DESK_PATTERN = /(?:お?問い合わせ)(?:を|は|も|が)?[^。\n]{0,16}?受け付け/;

export function quoteStatementOk(sentence: string): boolean {
  if (!QUOTE_TOKEN_PATTERN.test(sentence)) return false;
  if (QUOTE_DESK_PATTERN.test(sentence)) return false;
  // The marker must be the FIRST topic marker after the fee
  // noun (neither window may cross another は／が): with a
  // second marker available, "料金が記載された資料は非公開
  // です" would otherwise match through the 資料's は.
  return new RegExp(
    `${QUOTE_FEE_NOUN_PATTERN.source}[^。\\nはが]{0,10}?(?:は|が|：|:)[^。\\nはが]{0,24}?${QUOTE_TOKEN_PATTERN.source}`,
  ).test(sentence);
}

/**
 * Flattened pricing-table runs (register §100, sixth design
 * 2026-12-09, defect 1): provider pages flatten the pricing
 * table into running text — "…の料金/プラン 1,250円/ユーザー
 * 月額/ユーザー ー 初期費用 ー 利用人数 1 人〜 最低利用期間
 * 1 年…" — a run of label+value pairs with no statement in
 * it. B2 segments the company-OVERVIEW table shape; the
 * pricing table has its own label set, and no stage asked
 * whether a unit was a statement or a table run, so the run
 * filled the fee cell verbatim (production round 6). A unit
 * or cell carrying two or more distinct pricing-table labels
 * is a table run, not a statement: it fills no cell (the
 * pick falls to the next candidate, or to the honest
 * no-statement), and a delivered cell carrying two or more
 * fails the gate with cell-shape-failed.
 */
const PRICING_TABLE_LABELS = [
  "料金/プラン", "初期費用", "導入費用", "利用人数", "最低利用期間",
  "無料プラン", "無料トライアル", "月額/ユーザー", "年額/ユーザー",
] as const;

export function pricingTableLabelCount(text: string): number {
  let count = 0;
  for (const label of PRICING_TABLE_LABELS) {
    if (text.includes(label)) count += 1;
  }
  return count;
}

export function isPricingTableDebris(text: string): boolean {
  return pricingTableLabelCount(text) >= 2;
}

/** The 、／。-bounded span holding [start, end) — the span a
 * reader attaches the matched figure to. */
function clauseSpan(text: string, start: number, end: number): { start: number; end: number } {
  const before = text.slice(0, start);
  const clauseStart = Math.max(
    before.lastIndexOf("、"), before.lastIndexOf("。"),
    before.lastIndexOf("！"), before.lastIndexOf("？"),
    before.lastIndexOf("!"), before.lastIndexOf("?"),
  ) + 1;
  const tail = /[、。！？!?]/.exec(text.slice(end));
  return { start: clauseStart, end: tail ? end + tail.index : text.length };
}

/**
 * Amounts that are not the fee (sixth design, defect 1;
 * Claude's exclusion rule plus the round-6 X5 observation):
 * a figure its clause ties to a price CHANGE （値上げ／
 * 値下げ）, a discount or cashback （割引／還元）, or ANOTHER
 * company's charge （他社…) states something other than
 * this company's fee — ahamo's "値上げも月額165円" headlined
 * its fee cell in production, and a Rakuten cell carried a
 * rival's MNP handling fee. A figure directly followed by
 * 相当 is the VALUE of something (points, goods), not a
 * charge.
 */
const AMOUNT_EXCLUSION_MARKERS = /(値上げ|値下げ|値引|割引|還元|キャッシュバック|他社|他キャリア)/;

function amountMatchExcluded(flat: string, match: RegExpMatchArray): boolean {
  const start = match.index ?? 0;
  const span = clauseSpan(flat, start, start + match[0].length);
  if (AMOUNT_EXCLUSION_MARKERS.test(flat.slice(span.start, span.end))) return true;
  return /^\s*相当/.test(flat.slice(start + match[0].length, start + match[0].length + 4));
}

/**
 * Plan-named amounts (sixth design, defect 1; Claude's
 * caution): an amount its clause ties to a NAMED plan
 * ("Netflixプラン…1,250円") is that plan's price, not the
 * company's base fee, and presenting it bare would misstate
 * it. The verbatim cell may carry it only WITH the plan
 * name in view: a match whose clause names a plan outside
 * the window the centred clip will show is skipped, so the
 * pick falls to an unattached statement or to no statement.
 */
// A plan NAME is one compound token ("Netflixプラン",
// "基本プラン"); a の-joined phrase ("人気のプラン") is a
// description, not a name, and does not attach an amount.
const PLAN_NAME_PATTERN = /[^\s、。！？!?｜|／/・の]{1,24}プラン/gu;

function amountMatchPlanDetached(flat: string, match: RegExpMatchArray): boolean {
  // A unit no longer than the cell shows whole: nothing is
  // detached.
  if (flat.length <= CELL_MAX_CHARS) return false;
  const start = match.index ?? 0;
  const end = start + match[0].length;
  const span = clauseSpan(flat, start, end);
  const clause = flat.slice(span.start, span.end);
  // The window clipCellAroundMatch will centre on the match
  // (before its edge snapping, which only trims short
  // fragments).
  const winStart = Math.max(0, Math.min(start - Math.floor((CELL_MAX_CHARS - match[0].length) / 2), flat.length - CELL_MAX_CHARS));
  const winEnd = winStart + CELL_MAX_CHARS;
  for (const plan of clause.matchAll(PLAN_NAME_PATTERN)) {
    const planStart = span.start + (plan.index ?? 0);
    const planEnd = planStart + plan[0].length;
    if (planStart < winStart || planEnd > winEnd) return true;
  }
  return false;
}

/**
 * The first amount match that may state the fee: patterns in
 * their established precedence, matches in text order,
 * skipping figures excluded by their clause (a price change,
 * a discount, another company's charge) and figures tied to
 * a plan name the cell would not show.
 */
function findAmountMatch(flat: string): RegExpMatchArray | null {
  for (const pattern of PRICE_AMOUNT_PATTERNS) {
    const global = new RegExp(pattern.source, "gu");
    let match: RegExpExecArray | null;
    while ((match = global.exec(flat)) !== null) {
      if (amountMatchExcluded(flat, match)) continue;
      if (amountMatchPlanDetached(flat, match)) continue;
      return match;
    }
  }
  return null;
}

/**
 * Within-tier candidate order (sixth design, defect 1 (c)):
 * an official source's statement outranks a third party's,
 * and a prose statement (a unit carrying a sentence end)
 * outranks a fragmentary run — production round 6 let a
 * third-party pricing-table run beat the company's own
 * "月額数百円から" on pool order alone. The sort is stable:
 * within a rank the pool order stands.
 */
function orderPriceCandidates(bound: readonly BoundSentence[]): BoundSentence[] {
  const rank = (sentence: BoundSentence): number =>
    (sentence.official ? 0 : 2) + (sentence.text.includes("。") ? 0 : 1);
  return [...bound].sort((a, b) => rank(a) - rank(b));
}
const FEATURE_CUE_PATTERN = /(特徴|強み|メリット|優待|割引|特典|メニュー|カフェテリア|ポイント|会員数|導入実績|実績|サポート|提携)/u;

const CELL_MAX_CHARS = 140;

function flattenCellText(sentence: string): string {
  return sentence.replace(/\s+/g, " ").replace(/\|/g, "｜").trim();
}

function clipCellText(sentence: string, maxChars = CELL_MAX_CHARS): string {
  const flat = flattenCellText(sentence);
  if (flat.length <= maxChars) return flat;
  const window = flat.slice(0, maxChars);
  const boundary = Math.max(window.lastIndexOf("、"), window.lastIndexOf("。"), window.lastIndexOf(" "));
  const cut = boundary >= 40 ? window.slice(0, boundary) : window;
  return `${cut}…`;
}

/**
 * Match-centred clipping (register §100, fifth design
 * 2026-12-08, Claude: "the judged range and the displayed
 * range must be the same"). The old head-clip judged a whole
 * unit against a pattern and then displayed its first 140
 * chars — when a flattened company-overview block shared one
 * unit with a fee statement further along, the cell showed the
 * overview and none of the fee (production re-measurement
 * round 5, defect B). The window is now centred on the match
 * that qualified the unit, snapped to clause boundaries where
 * that does not cut the match itself, so the displayed cell
 * still contains the statement that was judged.
 */
function clipCellAroundMatch(
  sentence: string,
  matchStart: number,
  matchLength: number,
  maxChars = CELL_MAX_CHARS,
): string {
  const flat = flattenCellText(sentence);
  if (flat.length <= maxChars) return flat;
  const matchEnd = matchStart + matchLength;
  let start = Math.max(0, Math.min(matchStart - Math.floor((maxChars - matchLength) / 2), flat.length - maxChars));
  let end = start + maxChars;
  if (matchLength < maxChars) {
    // Snap to a clause boundary ONLY when the boundary is
    // close to the window's edge (a short dangling fragment is
    // trimmed). Snapping further would drop whole clauses —
    // above all a condition clause directly before the match
    // ("従業員数が100名未満の場合、月額料金は…"), whose loss
    // would change the statement's meaning (fifth design,
    // poison-input list: negation / condition cut-off). A
    // longer preceding clause is kept, with the "…" marker
    // signalling the cut.
    const headWindow = flat.slice(start, matchStart);
    const headBoundary = Math.max(headWindow.lastIndexOf("、"), headWindow.lastIndexOf("。"), headWindow.lastIndexOf(" "));
    if (headBoundary >= 0 && headBoundary < 16) start += headBoundary + 1;
    const tailWindow = flat.slice(matchEnd, end);
    const tailBoundary = Math.max(tailWindow.indexOf("、"), tailWindow.indexOf("。"), tailWindow.indexOf(" "));
    if (tailBoundary >= 0 && tailBoundary < 16) end = matchEnd + tailBoundary;
    if (end - start < Math.min(maxChars, matchLength + 8)) {
      // Snapping squeezed the window too far; fall back to the
      // unsnapped centred window.
      start = Math.max(0, Math.min(matchStart - Math.floor((maxChars - matchLength) / 2), flat.length - maxChars));
      end = start + maxChars;
    }
  }
  const body = flat.slice(start, end);
  return `${start > 0 ? "…" : ""}${body}${end < flat.length ? "…" : ""}`;
}

function numericTokens(text: string): string[] {
  return [...text.matchAll(/\d[\d,.]*\s*(?:万?円|円|%|％)?/g)].map((match) => match[0].replace(/\s+/g, ""));
}

/**
 * Per-cell verbatim validation: every numeric token in a cell must
 * appear in the cited sentence. Cells are substrings of their
 * sentences by construction, so this holds unless clipping cut a
 * token — in which case the cell is dropped rather than repaired
 * with invented text.
 */
export function validateComparisonCell(cell: ComparisonTableCell, sentence: string): boolean {
  // NFKC first (fifth design processing order: normalize →
  // split → clip → re-verify): the builder works on
  // NFKC-normalized text, so the verbatim haystack is folded
  // the same way — full-width digits in a raw excerpt still
  // verify against the cell's folded tokens.
  const haystack = sentence.normalize("NFKC").replace(/\s+/g, "");
  return numericTokens(cell.text).every((token) => haystack.includes(token));
}

interface BoundSentence {
  text: string;
  sourceId: string;
  dedicated: boolean;
  order: number;
  /** The sentence names this company (formal name or alias). */
  namesSelf: boolean;
  /** The source sits on one of the company's official domains. */
  official: boolean;
  /** The unit came from a markdown heading (never a feature cell). */
  fromHeading: boolean;
  /** The unit is a company-overview fragment (never a cell). */
  fromOverview?: boolean;
}

/**
 * Cell-acquisition diagnostics (register §100, fifth design
 * 2026-12-08, Claude: "count the rejection reasons before
 * prescribing"). When the caller passes a diagnostics object to
 * buildComparisonRows, every candidate unit that fails to reach
 * a cell is tallied by the stage and rule that rejected it, per
 * entity — binding-stage rejections separately from the price /
 * feature pick-stage rejections among the bound units. Purely
 * observational: no tally changes any decision.
 */
export type ComparisonRejectionReason =
  | "names-other-company"
  | "other-company-header"
  | "unknown-header"
  | "inline-unknown-header"
  | "contested-held"
  | "unbound-source"
  | "heading-unit"
  | "overview-block"
  | "no-feature-cue"
  | "no-price-pattern"
  | "attribution"
  | "genre-fit"
  | "price-context"
  | "quote-not-dedicated"
  | "quote-not-statement"
  | "price-table-debris"
  | "amount-excluded-context"
  | "already-used"
  | "verbatim-failed";

export interface ComparisonBuildDiagnostics {
  bindingRejections: Record<string, Partial<Record<ComparisonRejectionReason, number>>>;
  featureRejections: Record<string, Partial<Record<ComparisonRejectionReason, number>>>;
  priceRejections: Record<string, Partial<Record<ComparisonRejectionReason, number>>>;
  boundCounts: Record<string, number>;
}

export function createComparisonBuildDiagnostics(): ComparisonBuildDiagnostics {
  return { bindingRejections: {}, featureRejections: {}, priceRejections: {}, boundCounts: {} };
}

type RejectionRecorder = (reason: ComparisonRejectionReason) => void;

function tallyInto(
  store: Record<string, Partial<Record<ComparisonRejectionReason, number>>>,
  entityName: string,
): RejectionRecorder {
  return (reason) => {
    const per = (store[entityName] ??= {});
    per[reason] = (per[reason] ?? 0) + 1;
  };
}

/** A title that marks a comparison / roundup article: its body
 * describes several companies, so a sentence that names nobody
 * cannot be attributed to the page's owner by the dedicated
 * blanket alone (production re-measurement 2026-12-07, Q3: a
 * 「10名以下は定額」 note from one company's comparison guide
 * landed in another company's row). The marker set matches the
 * collector's list-title definition （まとめ／一覧 included):
 * the two modules disagreeing about what a list article is let
 * "まとめ"-titled pages take the dedicated blanket in binding
 * while the collector treated them as lists (second
 * re-measurement, 2026-12-07). */
const COMPARISON_ARTICLE_TITLE_PATTERN = /(比較|おすすめ|選|ランキング|徹底|まとめ|一覧)/;

/** Every surface form of a company: formal name plus aliases. */
function entityNameForms(entity: ComparisonTableEntityInput): string[] {
  return [entity.name, ...(entity.aliases ?? [])];
}

function sentenceNamesCompany(
  sentence: string,
  compact: string,
  forms: readonly string[],
): boolean {
  return forms.some(
    (form) => sentence.includes(form) || (form.length > 0 && compact.includes(comparisonEntityKey(form))),
  );
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Evidence units (register §100, third design 2026-12-07,
 * defect B): extraction used to split source text into
 * sentences only, so a flattened HTML table (cells joined by
 * ｜ with no 。) stayed ONE "sentence" spanning several
 * companies' rows — the tail of one company's row plus the
 * next company's whole row, fees included (production
 * re-measurement round 3, Q2). Extraction now walks table
 * structure first: lines, then ｜・|・tab segments, tracking
 * the company HEADER that governs each segment (a segment
 * "X：" or "X：…" where X is a company form or a company-like
 * name). A unit never crosses a header boundary, and the
 * header association is kept on the unit for binding.
 */
interface EvidenceUnit {
  text: string;
  /** Key of the company whose header governs this unit. */
  headerKey: string | null;
  /** Governed by a company-like header outside the registry. */
  headerUnknown: boolean;
  /** The unit came from a markdown heading line (a price in it
   * may still be adopted — D3 — but it is never a feature cell). */
  fromHeading: boolean;
  /** The unit is a company-overview fragment (fifth design B2):
   * split out of an overview block and excluded from candidacy. */
  fromOverview?: boolean;
  /**
   * The full text of the unit this piece was split from (B2):
   * company naming is judged on the whole original unit — the
   * flattened overview block is one statement context, and
   * severing the company name from a fee statement glued to
   * its tail would lose the fee (measured in the round-5
   * acceptance tests). Cell text still comes from the piece.
   */
  unitContext?: string;
}

/** Field labels that look like "X：" but are not companies. */
const HEADER_STOPWORDS: ReadonlySet<string> = new Set([
  "料金", "価格", "特徴", "概要", "プラン", "内容", "対象", "期間", "費用", "月額", "年額",
  "初期費用", "導入費用", "利用料", "会費", "人数", "規模", "備考", "詳細", "条件", "申込",
  "問い合わせ", "お問い合わせ", "サポート", "実績", "事例", "結果", "理由", "注意", "ポイント",
]);

type HeaderClass =
  | { kind: "company"; key: string }
  | { kind: "unknown" }
  | { kind: "none" };

function classifyHeader(
  head: string,
  allEntities: readonly ComparisonTableEntityInput[],
  knownOtherForms: readonly string[] = [],
): HeaderClass {
  const trimmed = head.trim();
  if (trimmed.length < 2 || HEADER_STOPWORDS.has(trimmed)) return { kind: "none" };
  // A header is a company name: it never carries a clause
  // break, a sentence break, or a digit (a fee value in the
  // "head" means the colon sits inside prose, not a table).
  if (/[、。\d]/.test(trimmed)) return { kind: "none" };
  for (const entity of allEntities) {
    for (const form of entityNameForms(entity)) {
      if (trimmed === form || comparisonEntityKey(trimmed) === comparisonEntityKey(form) || trimmed.includes(form)) {
        return { kind: "company", key: entity.key };
      }
    }
  }
  // A known-but-out-of-scope company's name marks another
  // company's territory, never a compared row's.
  for (const form of knownOtherForms) {
    if (trimmed === form || comparisonEntityKey(trimmed) === comparisonEntityKey(form) || trimmed.includes(form)) {
      return { kind: "unknown" };
    }
  }
  if (
    /(株式会社|有限会社|合同会社|（株）|\(株\))/.test(trimmed)
    || /(?:ライフサポート|クラブ|倶楽部|ステーション|ベネフィット)$/.test(trimmed)
    || /^.{2,16}社$/.test(trimmed)
  ) {
    return { kind: "unknown" };
  }
  return { kind: "none" };
}

/**
 * Markdown debris (register §100, fourth design 2026-12-08,
 * Claude Q3): flattened article text carries heading marks and
 * link remnants at unit edges ("…] ## 月額1,000円…" put "] ## "
 * at the head of a production fee cell). Only the EDGES are
 * trimmed — the middle of a unit is never rewritten, so the
 * verbatim check stays exact. A trailing "]" is trimmed only
 * when the unit holds no "[" at all: a trailing "、[S4]"
 * (a citation marker) is kept (D4).
 */
function trimDebris(text: string): string {
  let out = text.replace(/^[\s#\]]+/, "").replace(/[\s#]+$/, "");
  if (!out.includes("[")) out = out.replace(/\]+$/, "");
  return out;
}

function extractEvidenceUnits(
  text: string,
  allEntities: readonly ComparisonTableEntityInput[],
  knownOtherForms: readonly string[] = [],
): EvidenceUnit[] {
  const units: EvidenceUnit[] = [];
  let headerKey: string | null = null;
  let headerUnknown = false;
  const applyHeader = (head: string): boolean => {
    const cls = classifyHeader(head, allEntities, knownOtherForms);
    if (cls.kind === "none") return false;
    headerKey = cls.kind === "company" ? cls.key : null;
    headerUnknown = cls.kind === "unknown";
    return true;
  };
  const pushContent = (segment: string, fromHeading = false) => {
    for (const sentence of splitGroundedResearchSentences(segment)) {
      if (sentence.trim().length > 0) units.push({ text: sentence, headerKey, headerUnknown, fromHeading });
    }
  };
  // A heading line is a unit boundary, not cell text: the
  // heading feeds the header context (company judgment) and is
  // kept as a unit only so a price stated in the heading alone
  // (D3) can still be adopted; the feature picker skips heading
  // units. A heading marker collapsed into one line ("## 見出し
  // 本文") splits the same way — the text after the marker is
  // the unit.
  const pushSegment = (rawSegment: string) => {
    const parts = rawSegment.split(/\s*#{1,6}\s+/);
    for (let index = 0; index < parts.length; index += 1) {
      const segment = trimDebris(parts[index] ?? "");
      if (!segment) continue;
      if (index > 0) {
        applyHeader(segment);
        pushContent(segment, true);
        continue;
      }
      const wholeHead = /^(.{2,26})[:：]$/.exec(segment)?.[1];
      if (wholeHead && applyHeader(wholeHead)) continue;
      const headerCls = classifyHeader(segment, allEntities, knownOtherForms);
      // A bare segment that is a known other company's name (or
      // carries a legal-entity marker) is that company's header:
      // the cells after it are its territory, never a compared
      // row's. The looser unknown heuristics (a bare "当社", a
      // service-name suffix) stay content, as before — treating
      // every such fragment as a header would hold genuine rows.
      if (headerCls.kind === "unknown"
        && (knownOtherForms.some((form) => segment === form || comparisonEntityKey(segment) === comparisonEntityKey(form) || segment.includes(form))
          || /(株式会社|有限会社|合同会社|（株）|\(株\))/.test(segment))) {
        applyHeader(segment);
        continue;
      }
      if (headerCls.kind !== "none"
        && allEntities.some((entity) => entityNameForms(entity).some((form) => segment === form || comparisonEntityKey(segment) === comparisonEntityKey(form)))) {
        applyHeader(segment);
        continue;
      }
      const inline = /^(.{2,26})[:：](.+)$/.exec(segment);
      if (inline && applyHeader(inline[1])) {
        pushContent(inline[2]);
        continue;
      }
      pushContent(segment);
    }
  };
  for (const line of text.split(/\n/)) {
    for (const rawSegment of line.split(/[｜|\t]/)) {
      pushSegment(rawSegment);
    }
  }
  return units.flatMap(splitOverviewUnit);
}

const OVERVIEW_LABELS = [
  "設立年月日", "従業員数", "代表取締役", "事業内容", "電話番号",
  "設立", "創業", "資本金", "所在地", "本社", "代表者", "会社名", "商号",
] as const;

/**
 * Company-overview segmentation (register §100, fifth design
 * B2, 2026-12-08). Provider pages flatten the 会社概要 table
 * into running text — "設立，2000年10月2日 資本金，499,992,500円
 * 従業員数，1,096名…" — with no sentence or heading boundary,
 * so the whole block becomes ONE unit and any fee statement
 * glued to its tail qualifies the overview as a price cell
 * (production round 5, defect B). A unit carrying two or more
 * distinct overview labels is an overview block: it is split
 * at the label boundaries, and each label-led piece is
 * excluded from candidacy — UNLESS the piece itself states a
 * price or a feature, in which case it stays a candidate and
 * the match-centred clipping shows only that statement. The
 * text before the first label (an FAQ fragment, say) keeps
 * ordinary candidacy.
 */
function splitOverviewUnit(unit: EvidenceUnit): EvidenceUnit[] {
  const starts: { index: number; label: string }[] = [];
  const distinct = new Set<string>();
  for (const label of OVERVIEW_LABELS) {
    let from = 0;
    for (;;) {
      const index = unit.text.indexOf(label, from);
      if (index < 0) break;
      const next = unit.text.charAt(index + label.length);
      if (next === ":" || next === "：" || next === "," || next === "、" || next === " " || next === "　") {
        starts.push({ index, label });
        distinct.add(label);
      }
      from = index + label.length;
    }
  }
  if (distinct.size < 2 || starts.length === 0) return [unit];
  starts.sort((a, b) => a.index - b.index);
  const boundaries = starts.filter((start, i) => i === 0 || start.index > starts[i - 1]!.index);
  const pieces: EvidenceUnit[] = [];
  const head = unit.text.slice(0, boundaries[0]!.index).trim();
  if (head.length > 0) pieces.push({ ...unit, text: head, unitContext: unit.text });
  boundaries.forEach((start, i) => {
    const end = i + 1 < boundaries.length ? boundaries[i + 1]!.index : unit.text.length;
    const text = unit.text.slice(start.index, end).trim();
    if (text.length === 0) return;
    const carriesStatement = PRICE_AMOUNT_PATTERNS.some((pattern) => pattern.test(text))
      || PRICE_RANGE_PATTERN.test(text)
      || PRICE_FREE_PATTERN.test(text)
      || PRICE_QUOTE_PATTERN.test(text)
      || FEATURE_CUE_PATTERN.test(text);
    pieces.push({ ...unit, text, unitContext: unit.text, ...(carriesStatement ? {} : { fromOverview: true }) });
  });
  return pieces.length > 0 ? pieces : [unit];
}

/**
 * Binding (register §100, second design §2 + third design
 * 2026-12-07 — extraction is per (company, document), and a
 * sentence is adopted for a row only under these rules):
 *
 * - a sentence naming ANOTHER company (any of its forms) never
 *   binds here;
 * - a unit governed by another company's header — registered
 *   or not (an unknown company-like header marks another
 *   company's row territory) — never binds here; a unit under
 *   THIS company's header binds by the header association;
 * - a sentence naming THIS company by its formal name or an
 *   uncontested alias binds;
 * - a sentence whose only self-signal is a CONTESTED alias
 *   (a service name another real company also uses) binds only
 *   on the company's own voice: an official or dedicated source
 *   that is not a comparison article AND whose dedication did
 *   not itself come only through the contested alias (fourth
 *   design 2026-12-08: a "contested_only" source is never the
 *   entity's own voice — the BIZee article titled
 *   ライフサポート倶楽部 became Relo Club's dedicated source
 *   through the contested name alone, and its sentences then
 *   bound through the very blanket the contested name had
 *   earned). Otherwise attribution is HELD — the text is not
 *   used for any row (third design decision table: same-name
 *   service alone → hold; other-company header + same-name
 *   service → the other company);
 * - a sentence naming nobody binds only from the company's own
 *   dedicated, non-article source (its own page speaks about
 *   itself) — and never from a contested_only dedicated source,
 *   whose dedication is not the company's own voice either.
 * - a provider phrase ("X株式会社が提供する", "提供会社：X")
 *   naming another company as the provider of this row's
 *   product, a contested name, or the article's subject voids
 *   the document's contested-name binding for this entity, for
 *   feature and price cells alike (fourth design Q2). A
 *   partnership mention ("当社はY株式会社が提供する健診サー
 *   ビスと連携") is not voided: the provided thing is not the
 *   row's product.
 */
function boundSentences(
  entity: ComparisonTableEntityInput,
  allEntities: readonly ComparisonTableEntityInput[],
  sources: readonly ComparisonTableSource[],
  knownOtherCompanies: readonly ComparisonKnownOtherCompany[] = [],
  recordRejection?: RejectionRecorder,
): BoundSentence[] {
  const dedicatedIds = new Set(entity.dedicatedSourceIds);
  const contested = new Set((entity.contestedAliases ?? []).map((form) => comparisonEntityKey(form)));
  const formalForms = entityNameForms(entity).filter((form) => !contested.has(comparisonEntityKey(form)));
  const contestedForms = (entity.contestedAliases ?? []).filter((form) => form.length > 0);
  const otherForms = allEntities
    .filter((other) => other.key !== entity.key)
    .map((other) => entityNameForms(other));
  const knownOtherForms = knownOtherCompanies.flatMap((company) => [company.name, ...(company.aliases ?? [])]);
  const otherCompanyForms = [
    ...otherForms.flat(),
    ...knownOtherForms,
  ];
  const officialDomains = (entity.officialDomains ?? []).map((domain) => domain.replace(/^www\./, ""));
  const bound: BoundSentence[] = [];
  let order = 0;
  for (const source of sources) {
    const isDedicated = dedicatedIds.has(source.id);
    // NFKC normalization (fifth design processing order):
    // provider excerpts freely mix full-width and half-width
    // forms (ＷＥＬＢＯＸ, １，０００円); matching, unit
    // extraction and cell building all work on the folded text,
    // and validateComparisonCell folds its haystack the same
    // way, so the verbatim chain stays consistent.
    const sourceTitle = (source.title ?? "").normalize("NFKC");
    const sourceExcerpt = (source.excerpt ?? "").normalize("NFKC");
    const isComparisonArticle = COMPARISON_ARTICLE_TITLE_PATTERN.test(sourceTitle);
    const host = sourceHost(source.url);
    const isOfficial = officialDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
    const units: EvidenceUnit[] = [];
    for (const segmentText of [sourceTitle, sourceExcerpt]) {
      units.push(...extractEvidenceUnits(segmentText, allEntities, knownOtherForms));
    }
    // Classification provenance for this source: the recorded
    // origin wins; otherwise the same rule is derived from the
    // source's own title + excerpt (a source that names the
    // entity only through a contested alias is contested_only
    // wherever the judgment is made).
    const origin = isDedicated
      ? (entity.dedicatedSourceOrigins?.[source.id] ?? comparisonClassificationOrigin(entity, source))
      : comparisonClassificationOrigin(entity, source);
    const ownVoice = origin !== "contested_only" && (isOfficial || isDedicated) && !isComparisonArticle;
    // Provider-phrase void for this document (fourth design Q2).
    const titleCompact = sourceTitle.replace(/[・\s　]/g, "");
    const titleNamesContested = contestedForms.some((form) =>
      sourceTitle.includes(form) || (form.length > 0 && titleCompact.includes(comparisonEntityKey(form))));
    const providerIsOther = (provider: string): boolean => {
      const name = provider.trim();
      if (!name || /^(?:当社|自社|弊社|当グループ|当社グループ)$/.test(name)) return false;
      const nameCompact = name.replace(/[・\s　]/g, "");
      if (sentenceNamesCompany(name, nameCompact, formalForms)) return false;
      if (/(?:株式会社|有限会社|合同会社|合名会社|合資会社|（株）|\(株\))$/.test(name)) return true;
      return otherCompanyForms.some((form) => name === form || comparisonEntityKey(name) === comparisonEntityKey(form) || name.includes(form));
    };
    let providerVoidsContested = false;
    for (const unit of units) {
      const sentence = unit.text;
      const compact = sentence.replace(/[・\s　]/g, "");
      const providers: string[] = [];
      for (const match of sentence.matchAll(/(?:提供会社|運営会社)[:：]\s*([^\s、。｜|:：]{2,30})/g)) providers.push(match[1] ?? "");
      for (const match of sentence.matchAll(/([^\s、。｜|:：]{2,30})が(?:提供|運営)する/g)) providers.push(match[1] ?? "");
      if (providers.length === 0) continue;
      const namesProduct = sentenceNamesCompany(sentence, compact, formalForms)
        || sentenceNamesCompany(sentence, compact, contestedForms);
      if (!namesProduct && !titleNamesContested) continue;
      if (providers.some((provider) => providerIsOther(provider))) {
        providerVoidsContested = true;
        break;
      }
    }
    for (const unit of units) {
      {
        order += 1;
        const sentence = unit.text;
        const compact = sentence.replace(/[・\s　]/g, "");
        // Company naming is judged on the unit's whole
        // statement context when B2 split it (see unitContext).
        const namingText = unit.unitContext ?? sentence;
        const namingCompact = unit.unitContext ? namingText.replace(/[・\s　]/g, "") : compact;
        const namesOther = otherForms.some((forms) => sentenceNamesCompany(namingText, namingCompact, forms));
        if (namesOther) { recordRejection?.("names-other-company"); continue; }
        if (unit.headerKey !== null && unit.headerKey !== entity.key) { recordRejection?.("other-company-header"); continue; }
        if (unit.headerUnknown) { recordRejection?.("unknown-header"); continue; }
        // A unit that itself carries another company's header
        // inline ("…、リソルライフサポート：月額500円…") mixes
        // two companies' rows in one breath: attribution is
        // held for every row (third design decision table —
        // both headers in one unit → hold).
        let inlineUnknownHeader = false;
        for (const match of sentence.matchAll(/([^\s、。｜|：:]{2,26})[:：]/g)) {
          if (classifyHeader(match[1], allEntities, knownOtherForms).kind === "unknown") { inlineUnknownHeader = true; break; }
        }
        if (inlineUnknownHeader) { recordRejection?.("inline-unknown-header"); continue; }
        const namesFormal = sentenceNamesCompany(namingText, namingCompact, formalForms);
        const namesContestedOnly = !namesFormal && contestedForms.length > 0
          && sentenceNamesCompany(namingText, namingCompact, contestedForms);
        if (unit.headerKey === entity.key || namesFormal) {
          bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order, namesSelf: true, official: isOfficial, fromHeading: unit.fromHeading, ...(unit.fromOverview ? { fromOverview: true } : {}) });
        } else if (namesContestedOnly) {
          if (ownVoice && !providerVoidsContested) {
            bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order, namesSelf: true, official: isOfficial, fromHeading: unit.fromHeading, ...(unit.fromOverview ? { fromOverview: true } : {}) });
          } else {
            recordRejection?.("contested-held");
          }
          // Otherwise held: a contested alias alone attributes
          // the sentence to nobody.
        } else if (isDedicated && origin !== "contested_only" && !isComparisonArticle) {
          bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order, namesSelf: false, official: isOfficial, fromHeading: unit.fromHeading, ...(unit.fromOverview ? { fromOverview: true } : {}) });
        } else {
          recordRejection?.("unbound-source");
        }
      }
    }
  }
  // Dedicated sources first (a company's own page speaks about
  // itself even when a sentence does not repeat its name), then
  // document order.
  return bound.sort((a, b) => Number(b.dedicated) - Number(a.dedicated) || a.order - b.order);
}

const TAX_MARKER_PATTERN = /税込|税別|税抜/u;

/**
 * Tax-basis annotation (ChatGPT functional audit 2026-12-07,
 * production ce3a395b: one company's fee was 税込 and another's
 * 税別， so the raw excerpts did not compare on equal terms).
 * The marker is taken from the fee sentence itself first, then
 * from the other sentences of the SAME source bound to this
 * company; it is annotated only when that source speaks with
 * one voice (a source stating both 税込 and 税別 is ambiguous
 * and gets no annotation). The annotation is appended outside
 * the verbatim excerpt and carries no numeric token, so the
 * per-cell verbatim validation is unaffected.
 */
function taxMarkerFor(cellSentence: BoundSentence, bound: readonly BoundSentence[]): string | null {
  const own = new Set([...cellSentence.text.matchAll(new RegExp(TAX_MARKER_PATTERN.source, "g"))].map((match) => match[0]));
  if (own.size === 1) return [...own][0];
  if (own.size > 1) return null;
  const markers = new Set<string>();
  for (const sentence of bound) {
    if (sentence.sourceId !== cellSentence.sourceId) continue;
    for (const match of sentence.text.matchAll(new RegExp(TAX_MARKER_PATTERN.source, "g"))) markers.add(match[0]);
  }
  return markers.size === 1 ? [...markers][0] : null;
}

/**
 * The deterministic delivery checks of the second design §2,
 * applied at pick time (a failing sentence is excluded, never
 * repaired):
 *
 * - ② attribution: the sentence's source is on the company's
 *   official domain, or the sentence names the company, or —
 *   for companies without registered domains, where the domain
 *   cannot be verified — the source is the company's dedicated
 *   one.
 * - ④ genre fit: the sentence stays inside the compared
 *   service's scope. For a fee: a genre term, the company's own
 *   name, an official source, or member-scoped fee wording
 *   （会員／従業員／1人あたり） — a group company's OTHER service
 *   (the welfare group's monitoring app, production
 *   re-measurement 2026-12-07) has none of these and is dropped.
 *   For a feature: an official or dedicated source also counts
 *   as in-scope (the company's own page describes its service).
 * - ⑤ fee context: an amount must sit in fee context (a monthly
 *   / yearly / per-member frame), not be a bare number.
 * - ⑥ cross-row duplication: a sentence already used in an
 *   earlier row's cell is ineligible for later rows (tracked in
 *   the shared used-text set).
 * Check ① (provenance — the cell is a verbatim substring of its
 * cited source, under the row company's company_id) holds by
 * construction and is re-verified by the delivery gate; check
 * ③ (another company's name in a cell) is excluded by binding.
 */
interface CellCheckContext {
  genreTerms: readonly string[];
  usedTexts: Set<string>;
  hasOfficialDomains: boolean;
}

function attributionOk(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official || sentence.namesSelf || (!ctx.hasOfficialDomains && sentence.dedicated);
}

function genreFitPrice(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official
    || sentence.namesSelf
    || ctx.genreTerms.some((term) => term.length > 0 && sentence.text.includes(term))
    || /(会員|従業員|1人あたり|一人あたり)/.test(sentence.text);
}

function genreFitFeature(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official
    || sentence.namesSelf
    || sentence.dedicated
    || ctx.genreTerms.some((term) => term.length > 0 && sentence.text.includes(term));
}

const PRICE_CONTEXT_PATTERN = /(月額|年額|月々|初期費用|導入費用|入会金|年会費|基本料金|利用料|会費|1人あたり|一人あたり|／\s*(?:月|年|人|名|会員))/;

/**
 * Whether a price CELL's own text still states a price of the
 * given kind (register §100, fifth design B1). Used at pick
 * time (on the clipped cell) and again at the delivery gate:
 * a cell that no longer matches its kind's pattern is not a
 * price statement, whatever its source sentence contained.
 */
export function priceCellMatchesKind(kind: ComparisonPriceKind, cellText: string): boolean {
  switch (kind) {
    case "amount": return PRICE_AMOUNT_PATTERNS.some((pattern) => pattern.test(cellText));
    case "range": return PRICE_RANGE_PATTERN.test(cellText);
    case "free": return PRICE_FREE_PATTERN.test(cellText);
    // The quote kind is verified by the STRICT definition
    // (sixth design, defect 2): the bare pattern that selects
    // the cell no longer verifies it — the cell itself must
    // be a quote fee statement (fee as topic, token as
    // predicate). This backs both the pick-time B1 re-check
    // and the delivery gate.
    case "quote": return PRICE_QUOTE_PATTERN.test(cellText) && quoteStatementOk(cellText);
    default: return false;
  }
}

/**
 * Why a bound sentence filled no price tier (diagnostics only;
 * evaluated once per sentence when the pick found no cell, in
 * the pick loop's own precedence: the first tier whose pattern
 * matches decides which gate gets reported).
 */
function priceRejectionReason(sentence: BoundSentence, ctx: CellCheckContext): ComparisonRejectionReason {
  if (sentence.fromOverview) return "overview-block";
  if (isPricingTableDebris(sentence.text)) return "price-table-debris";
  const tiers: { kind: ComparisonPriceKind; test: (sentence: string) => boolean; dedicatedOnly?: boolean }[] = [
    { kind: "amount", test: (s) => PRICE_AMOUNT_PATTERNS.some((pattern) => pattern.test(s)) },
    { kind: "range", test: (s) => PRICE_RANGE_PATTERN.test(s) },
    { kind: "free", test: (s) => PRICE_FREE_PATTERN.test(s) && freeStatementOk(s) },
    { kind: "quote", test: (s) => PRICE_QUOTE_PATTERN.test(s), dedicatedOnly: true },
  ];
  for (const tier of tiers) {
    if (!tier.test(sentence.text)) continue;
    if (tier.dedicatedOnly && !sentence.dedicated) return "quote-not-dedicated";
    if (tier.kind === "quote" && !quoteStatementOk(sentence.text)) return "quote-not-statement";
    if (tier.kind === "amount" && !findAmountMatch(flattenCellText(sentence.text))) return "amount-excluded-context";
    if (!attributionOk(sentence, ctx)) return "attribution";
    if (!genreFitPrice(sentence, ctx)) return "genre-fit";
    if (tier.kind === "amount" && !PRICE_CONTEXT_PATTERN.test(sentence.text)) return "price-context";
    const cell = { text: clipCellText(sentence.text), sourceId: sentence.sourceId };
    if (ctx.usedTexts.has(cell.text)) return "already-used";
    if (!validateComparisonCell(cell, sentence.text)) return "verbatim-failed";
    // Every gate passed for this tier — the pick loop would
    // have taken it, so this sentence is not a rejection.
    return "no-price-pattern";
  }
  return "no-price-pattern";
}

function pickPriceCell(
  bound: readonly BoundSentence[],
  ctx: CellCheckContext,
  recordRejection?: RejectionRecorder,
): { kind: ComparisonPriceKind; cell: ComparisonTableCell | null } {
  // The quote tier （要見積／非公開) is an official-confirmation
  // claim (ChatGPT diagnosis P2, production re-measurement
  // 2026-12-07): a roundup merely asserting non-disclosure is not
  // confirmation, so only a sentence from the company's own
  // (dedicated) source may fill it. Without one, the cell falls
  // through to "no statement in the retrieved sources" — the
  // honest "could not be confirmed", never an asserted 非公開.
  // Each tier finds its qualifying MATCH on the flattened text:
  // the cell is clipped around that match and re-tested against
  // the tier's pattern (fifth design B1 — the displayed range
  // must itself satisfy the judgment that selected it).
  const tiers: {
    kind: ComparisonPriceKind;
    findMatch: (flat: string) => RegExpMatchArray | null;
    dedicatedOnly?: boolean;
    statementOk?: (sentence: string) => boolean;
  }[] = [
    {
      kind: "amount",
      findMatch: (flat) => findAmountMatch(flat),
    },
    // A monthly fee stated as a digit-less range is the fee (it
    // sits above the free tier: a "数百円から" monthly fee plus
    // a free initial fee is still a 数百円から monthly fee).
    { kind: "range", findMatch: (flat) => PRICE_RANGE_PATTERN.exec(flat) },
    {
      kind: "free",
      findMatch: (flat) => PRICE_FREE_PATTERN.exec(flat),
      statementOk: (s) => freeStatementOk(s),
    },
    {
      kind: "quote",
      findMatch: (flat) => PRICE_QUOTE_PATTERN.exec(flat),
      dedicatedOnly: true,
      statementOk: (s) => quoteStatementOk(s),
    },
  ];
  const tierPatternTest = priceCellMatchesKind;
  const ordered = orderPriceCandidates(bound);
  for (const tier of tiers) {
    for (const sentence of ordered) {
      if (sentence.fromOverview) continue;
      if (tier.dedicatedOnly && !sentence.dedicated) continue;
      const flat = flattenCellText(sentence.text);
      // A flattened pricing-table run is not a statement
      // (sixth design, defect 1 (b)): it fills no tier.
      if (isPricingTableDebris(flat)) continue;
      const match = tier.findMatch(flat);
      if (!match) continue;
      if (tier.statementOk && !tier.statementOk(sentence.text)) continue;
      if (!attributionOk(sentence, ctx) || !genreFitPrice(sentence, ctx)) continue;
      if (tier.kind === "amount" && !PRICE_CONTEXT_PATTERN.test(sentence.text)) continue;
      const cell = { text: clipCellAroundMatch(flat, match.index ?? 0, match[0].length), sourceId: sentence.sourceId };
      // B1: the clipped cell itself must still state the price.
      if (!tierPatternTest(tier.kind, cell.text)) continue;
      if (ctx.usedTexts.has(cell.text)) continue;
      if (validateComparisonCell(cell, sentence.text)) {
        if (tier.kind === "amount") {
          const marker = taxMarkerFor(sentence, bound);
          if (marker && !cell.text.includes(marker)) cell.text = `${cell.text}（${marker}）`;
        }
        ctx.usedTexts.add(cell.text.replace(/（(?:税込|税別|税抜)）$/, ""));
        return { kind: tier.kind, cell };
      }
    }
  }
  if (recordRejection) {
    for (const sentence of bound) recordRejection(priceRejectionReason(sentence, ctx));
  }
  return { kind: "none", cell: null };
}

function pickFeatureCell(
  bound: readonly BoundSentence[],
  ctx: CellCheckContext,
  recordRejection?: RejectionRecorder,
): ComparisonTableCell | null {
  const candidates: { sentence: BoundSentence; score: number }[] = [];
  for (const sentence of bound) {
    if (sentence.fromOverview) { recordRejection?.("overview-block"); continue; }
    // A heading is a unit boundary, not cell text (fourth design
    // Q3): a price stated in a heading alone may still be
    // adopted, but a heading never becomes a feature cell.
    if (sentence.fromHeading) { recordRejection?.("heading-unit"); continue; }
    // A flattened pricing-table run is not a feature
    // statement either (sixth design, defect 1 (b) — the
    // production X2 feature cell was the same debris).
    if (isPricingTableDebris(sentence.text)) { recordRejection?.("price-table-debris"); continue; }
    if (!FEATURE_CUE_PATTERN.test(sentence.text)) { recordRejection?.("no-feature-cue"); continue; }
    if (!attributionOk(sentence, ctx)) { recordRejection?.("attribution"); continue; }
    if (!genreFitFeature(sentence, ctx)) { recordRejection?.("genre-fit"); continue; }
    const cues = (sentence.text.match(new RegExp(FEATURE_CUE_PATTERN.source, "g")) ?? []).length;
    const lengthScore = sentence.text.length >= 20 && sentence.text.length <= 120 ? 1 : 0;
    const score = cues * 2 + lengthScore + (sentence.dedicated ? 1 : 0);
    candidates.push({ sentence, score });
  }
  // Best first; the cell is clipped around the first feature
  // cue (fifth design: judged range = displayed range) and
  // must still carry a cue and pass the verbatim check,
  // otherwise the next candidate is tried.
  candidates.sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    const flat = flattenCellText(candidate.sentence.text);
    const cue = FEATURE_CUE_PATTERN.exec(flat);
    if (!cue) { recordRejection?.("no-feature-cue"); continue; }
    const cell = { text: clipCellAroundMatch(flat, cue.index ?? 0, cue[0].length), sourceId: candidate.sentence.sourceId };
    if (!FEATURE_CUE_PATTERN.test(cell.text)) { recordRejection?.("no-feature-cue"); continue; }
    if (ctx.usedTexts.has(cell.text)) { recordRejection?.("already-used"); continue; }
    if (!validateComparisonCell(cell, candidate.sentence.text)) { recordRejection?.("verbatim-failed"); continue; }
    ctx.usedTexts.add(cell.text);
    return cell;
  }
  return null;
}

/**
 * Build the deterministic rows for the discovered entities from
 * the adopted sources. Pure and synchronous — it runs BEFORE the
 * synthesis attempt in the chat path.
 */
export function buildComparisonRows(
  entities: readonly ComparisonTableEntityInput[],
  sources: readonly ComparisonTableSource[],
  options?: {
    genreTerms?: readonly string[];
    knownOtherCompanies?: readonly ComparisonKnownOtherCompany[];
    /** Opt-in cell-acquisition diagnostics (fifth design). */
    diagnostics?: ComparisonBuildDiagnostics;
  },
): ComparisonTableRow[] {
  // Row de-duplication (ChatGPT functional audit 2026-12-07,
  // production ce3a395b: the same two companies were rendered
  // twice). A repeated identity key — or a repeated display
  // name — keeps the first occurrence, whose dedicated sources
  // were adopted first.
  const seenKeys = new Set<string>();
  const seenNames = new Set<string>();
  const uniqueEntities = entities.filter((entity) => {
    if (seenKeys.has(entity.key) || seenNames.has(entity.name)) return false;
    seenKeys.add(entity.key);
    seenNames.add(entity.name);
    return true;
  });
  // One used-text set across all rows: check ⑥ (the same
  // evidence sentence may not fill two rows).
  const usedTexts = new Set<string>();
  return uniqueEntities.map((entity) => {
    const diagnostics = options?.diagnostics;
    const bound = boundSentences(
      entity,
      uniqueEntities,
      sources,
      options?.knownOtherCompanies ?? [],
      diagnostics ? tallyInto(diagnostics.bindingRejections, entity.name) : undefined,
    );
    if (diagnostics) diagnostics.boundCounts[entity.name] = bound.length;
    const ctx: CellCheckContext = {
      genreTerms: options?.genreTerms ?? [],
      usedTexts,
      hasOfficialDomains: (entity.officialDomains?.length ?? 0) > 0,
    };
    const price = pickPriceCell(bound, ctx, diagnostics ? tallyInto(diagnostics.priceRejections, entity.name) : undefined);
    const feature = pickFeatureCell(bound, ctx, diagnostics ? tallyInto(diagnostics.featureRejections, entity.name) : undefined);
    return { name: entity.name, priceKind: price.kind, price: price.cell, feature };
  });
}

/**
 * Row completeness (second design §3): a row is complete only
 * with a fee state that is a fact — an amount, a free statement,
 * or a confirmed 要見積／非公開 (a "no statement" cell is NOT a
 * valid state any more) — plus a grounded feature and, by
 * construction, its cited sources. Incomplete rows are excluded
 * from the table and reported with the reason, never rendered
 * with a placeholder.
 */
export interface ComparisonRowExclusion {
  name: string;
  reason: "fee" | "feature";
}

export function partitionComparisonRows(
  rows: readonly ComparisonTableRow[],
): { complete: ComparisonTableRow[]; exclusions: ComparisonRowExclusion[] } {
  const complete: ComparisonTableRow[] = [];
  const exclusions: ComparisonRowExclusion[] = [];
  for (const row of rows) {
    if (row.priceKind === "none" || !row.price) {
      exclusions.push({ name: row.name, reason: "fee" });
    } else if (!row.feature) {
      exclusions.push({ name: row.name, reason: "feature" });
    } else {
      complete.push(row);
    }
  }
  return { complete, exclusions };
}

export type ComparisonTableGateReason =
  | "ok"
  | "too-few-rows"
  | "no-cited-sources"
  | "unknown-cited-source"
  | "duplicate-row"
  | "verbatim-failed"
  | "cell-shape-failed"
  | "no-confirmed-fact";

export interface ComparisonTableGateResult {
  ok: boolean;
  reason: ComparisonTableGateReason;
}

/**
 * Final display gate (ChatGPT diagnosis P3/P4, production
 * re-measurement 2026-12-07 — the most important item): the
 * deterministic table is delivered as the final answer only
 * when it is structurally sound. A table that fails any check
 * is not shown as a completed comparison — the chat layer falls
 * back to the partial answer instead. The caller passes only
 * COMPLETE rows (partitionComparisonRows): since the second
 * design (2026-12-07), a "no statement" price cell is not a
 * valid row state — incomplete companies are excluded with
 * their reason stated, and the table stands on the complete
 * rows alone, even a single one when collection is exhausted.
 * The gate fails when no complete row remains, the table cites
 * no source or an unknown source, repeats a company, or a
 * cell's numbers no longer appear verbatim in its cited source.
 */
export function validateComparisonTableDelivery(
  rows: readonly ComparisonTableRow[],
  sources: readonly ComparisonTableSource[],
): ComparisonTableGateResult {
  if (rows.length < 1) return { ok: false, reason: "too-few-rows" };
  const byId = new Map(sources.map((source) => [source.id, source]));
  // The same URL canonicalisation as the renderer (a trailing
  // slash or a # fragment does not make a second source).
  const canonical = new Map<string, string>();
  const byUrl = new Map<string, string>();
  for (const source of sources) {
    const urlKey = source.url.split("#")[0].replace(/\/$/, "");
    const first = byUrl.get(urlKey);
    if (first) canonical.set(source.id, first);
    else {
      byUrl.set(urlKey, source.id);
      canonical.set(source.id, source.id);
    }
  }
  const canonicalId = (id: string): string => canonical.get(id) ?? id;
  const seenNames = new Set<string>();
  const citedIds = new Set<string>();
  let confirmedFact = false;
  for (const row of rows) {
    if (seenNames.has(row.name)) return { ok: false, reason: "duplicate-row" };
    seenNames.add(row.name);
    if (row.priceKind !== "none" || row.feature) confirmedFact = true;
    // Cell-shape revalidation (fifth design B1): the delivered
    // price cell must itself state a price of its kind, and the
    // feature cell must itself carry a feature cue — a cell
    // whose qualifying statement was clipped away (production
    // round 5: a company-overview fragment in the fee cell)
    // fails the gate even though its numbers appear verbatim
    // in the source. The tax annotation sits outside the
    // verbatim excerpt and is stripped before the test.
    if (row.price && row.priceKind !== "none") {
      const shapeText = row.price.text.replace(/（(?:税込|税別|税抜)）$/, "");
      if (!priceCellMatchesKind(row.priceKind, shapeText)) {
        return { ok: false, reason: "cell-shape-failed" };
      }
      // A delivered cell that is itself a flattened
      // pricing-table run states no fee (sixth design,
      // defect 1 (b)).
      if (isPricingTableDebris(shapeText)) {
        return { ok: false, reason: "cell-shape-failed" };
      }
    }
    if (row.feature && (!FEATURE_CUE_PATTERN.test(row.feature.text) || isPricingTableDebris(row.feature.text))) {
      return { ok: false, reason: "cell-shape-failed" };
    }
    for (const cell of [row.price, row.feature]) {
      if (!cell) continue;
      const cited = canonicalId(cell.sourceId);
      citedIds.add(cited);
      const source = byId.get(cited);
      if (!source) return { ok: false, reason: "unknown-cited-source" };
      if (!validateComparisonCell(cell, `${source.title} ${source.excerpt}`)) {
        return { ok: false, reason: "verbatim-failed" };
      }
    }
  }
  if (citedIds.size === 0) return { ok: false, reason: "no-cited-sources" };
  if (!confirmedFact) return { ok: false, reason: "no-confirmed-fact" };
  return { ok: true, reason: "ok" };
}

const NO_PRICE_STATEMENT = "取得した出典に料金の記載なし";
const NO_FEATURE_STATEMENT = "取得した出典に特徴の記載なし";

/**
 * The named-companies shortfall answer (register §100, fifth
 * design 2026-12-08, Claude): when the user NAMED two or more
 * companies and only one row survived, a one-row "comparison
 * table" misleads — it reads as if the others were compared
 * and found empty. The answer instead says plainly that a
 * comparison could not be built, names each missing company
 * with its reason, and gives the one confirmed company's
 * grounded fee / feature as cited prose.
 */
export function renderComparisonShortfallAnswer(
  rows: readonly ComparisonTableRow[],
  exclusions: readonly ComparisonRowExclusion[],
  sources: readonly ComparisonTableSource[],
  language: "ja" | "en",
): string {
  const row = rows[0];
  if (!row) return "";
  const canonical = new Map<string, string>();
  const byUrl = new Map<string, string>();
  for (const source of sources) {
    const urlKey = source.url.split("#")[0].replace(/\/$/, "");
    const first = byUrl.get(urlKey);
    if (first) canonical.set(source.id, first);
    else {
      byUrl.set(urlKey, source.id);
      canonical.set(source.id, source.id);
    }
  }
  const canonicalId = (id: string): string => canonical.get(id) ?? id;
  const citedIds = new Set<string>();
  if (row.price) citedIds.add(canonicalId(row.price.sourceId));
  if (row.feature) citedIds.add(canonicalId(row.feature.sourceId));
  const sourceList = sources
    .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
    .map((source) => language === "en"
      ? `### ${source.id}\n[${source.title}](${source.url})`
      : `### ${source.id}\n[${source.title}](${source.url})`)
    .join("\n\n");
  const exclusionNotes = exclusions.map((exclusion) =>
    language === "en"
      ? `${exclusion.name} could not be compared: no source statement grounding its ${exclusion.reason === "fee" ? "fee" : "features"} could be retrieved.`
      : `なお、${exclusion.name}については、${exclusion.reason === "fee" ? "料金" : "特徴"}の根拠となる出典の記述が取得できなかったため、比較できませんでした。`);
  if (language === "en") {
    return `A comparison table could not be built from the retrieved sources: only one of the named companies could be confirmed.\n\nConfirmed for ${row.name}:\n- Fee: ${row.price ? `${row.price.text} [${canonicalId(row.price.sourceId)}]` : "No fee statement in the retrieved sources"}\n- Features: ${row.feature ? `${row.feature.text} [${canonicalId(row.feature.sourceId)}]` : "No feature statement in the retrieved sources"}${exclusionNotes.length > 0 ? `\n\n${exclusionNotes.join("\n")}` : ""}\n\nFees and features are mechanically excerpted from the sources; please check each company's official information for the latest terms.\n\n## Sources\n\n${sourceList}`;
  }
  return `ご指定の会社について、取得した出典の記述だけでは比較表を作成できませんでした。確認できたのは1社のみのため、表としては提示しません。\n\n確認できた内容（${row.name}）：\n- 料金：${row.price ? `${row.price.text} [${canonicalId(row.price.sourceId)}]` : NO_PRICE_STATEMENT}\n- 特徴：${row.feature ? `${row.feature.text} [${canonicalId(row.feature.sourceId)}]` : NO_FEATURE_STATEMENT}${exclusionNotes.length > 0 ? `\n\n${exclusionNotes.join("\n")}` : ""}\n\n料金・特徴は出典の記述を機械的に抜き出したものです。金額は出典の記載時点のもので、最新の条件は各社の公式情報をご確認ください。\n\n## 出典\n\n${sourceList}`;
}

/**
 * Render the rows as the answer body: a markdown comparison table
 * with per-cell citations, the mechanical-extraction note, and
 * the source list in the grounded answers' card idiom.
 */
export function renderComparisonTableAnswer(
  rows: readonly ComparisonTableRow[],
  sources: readonly ComparisonTableSource[],
  language: "ja" | "en",
  exclusions?: readonly ComparisonRowExclusion[],
): string {
  if (rows.length === 0) return "";
  // Source de-duplication (ChatGPT functional audit 2026-12-07,
  // production ce3a395b: the same roundup article appeared
  // twice in the source list). Two pool entries with the same
  // URL are one source: cell citations remap to the first
  // entry's id and the list shows the URL once.
  const canonical = new Map<string, string>();
  const byUrl = new Map<string, string>();
  for (const source of sources) {
    const urlKey = source.url.split("#")[0].replace(/\/$/, "");
    const first = byUrl.get(urlKey);
    if (first) canonical.set(source.id, first);
    else {
      byUrl.set(urlKey, source.id);
      canonical.set(source.id, source.id);
    }
  }
  const canonicalId = (id: string): string => canonical.get(id) ?? id;
  const citedIds = new Set<string>();
  for (const row of rows) {
    if (row.price) citedIds.add(canonicalId(row.price.sourceId));
    if (row.feature) citedIds.add(canonicalId(row.feature.sourceId));
  }
  const cellText = (cell: ComparisonTableCell | null, noneText: string): string =>
  cell ? `${cell.text} [${canonicalId(cell.sourceId)}]` : noneText;
  // Excluded companies are named with their reason (second
  // design §3): the reader learns who is missing and why,
  // instead of meeting a placeholder cell.
  const exclusionNotes = (exclusions ?? []).map((exclusion) =>
    language === "en"
      ? `${exclusion.name} is not included: no source statement grounding its ${exclusion.reason === "fee" ? "fee" : "features"} could be retrieved.`
      : `なお、${exclusion.name}については、${exclusion.reason === "fee" ? "料金" : "特徴"}の根拠となる出典の記述が取得できなかったため、この比較には含めていません。`);
  const exclusionBlock = exclusionNotes.length > 0 ? `\n\n${exclusionNotes.join("\n")}` : "";
  if (language === "en") {
    const lines = rows.map((row) =>
      `| ${row.name} | ${cellText(row.price, "No fee statement in the retrieved sources")} | ${cellText(row.feature, "No feature statement in the retrieved sources")} |`);
    const sourceList = sources
    .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
    .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
    .join("\n\n");
    return `Here is the comparison built from the retrieved sources.\n\n| Company | Fee | Features |\n| --- | --- | --- |\n${lines.join("\n")}${exclusionBlock}\n\nFees and features are mechanically excerpted from the sources; please check each company's official information for the latest terms.\n\n## Sources\n\n${sourceList}`;
  }
  const lines = rows.map((row) =>
    `| ${row.name} | ${cellText(row.price, NO_PRICE_STATEMENT)} | ${cellText(row.feature, NO_FEATURE_STATEMENT)} |`);
  const sourceList = sources
  .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
  .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
  .join("\n\n");
  return `取得した出典の記述から、料金と特徴を比較します。\n\n| 会社 | 料金 | 特徴 |\n| --- | --- | --- |\n${lines.join("\n")}${exclusionBlock}\n\n料金・特徴は出典の記述を機械的に抜き出したものです。金額は出典の記載時点のもので、最新の条件は各社の公式情報をご確認ください。\n\n## 出典\n\n${sourceList}`;
}

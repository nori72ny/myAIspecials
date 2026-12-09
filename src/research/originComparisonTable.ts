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
import {
  catalogEntryForCompany,
  type ComparisonServiceCatalogEntry,
} from "./originComparisonCatalog.js";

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

export type ComparisonPriceKind = "amount" | "range" | "free" | "quote" | "statement" | "none";

/**
 * Why a cell could not be filled (eighth design 2026-12-09,
 * Claude advice: partial success with reason codes). A missing
 * cell is a stated outcome, never a silent blank: the answer
 * names the company, the item, and the reason.
 */
export type ComparisonCellMissingReason =
  | "NO_PRICE_PUBLIC"
  | "PRICE_REJECTED_OTHER_PRODUCT"
  | "FRAGMENT_ONLY"
  | "SOURCE_MISSING"
  | "NO_FEATURE_PUBLIC";

export interface ComparisonTableCell {
  text: string;
  sourceId: string;
  /**
   * Seventh design (PriceFact): the verbatim source substring
   * the cell was generated from. Price cells are TEMPLATE
   * renderings of a parsed fact, not source prose; the verbatim
   * chain is kept at this evidence level (validated against the
   * source exactly like a verbatim cell was).
   */
  evidence?: string;
  /** The parsed fact a generated price cell was built from. */
  fact?: PriceFact;
}

export type PriceFactProvenance = "official" | "third_party_stated" | "third_party_estimate";
export type PriceFactBindingRule = "sentence" | "structural" | "flattened";

/**
 * A fee as typed components (register §100, seventh design
 * 2026-12-09, Claude advice: componentize the price cell). A
 * price cell is generated from a fact by template; source prose
 * never enters the cell, so an unknown debris shape has no way
 * through — only a mention that parses COMPLETELY into the
 * closed grammar becomes a fact at all.
 */
export type PriceFactBindingStrength = "verified" | "confirmed" | "page_subject" | "weak";

export interface PriceFact {
  kind: "amount" | "free" | "quote" | "statement";
  /** For kind "statement": the digit-less official phrase
   * ("数百円から") rendered after the period word. Only a
   * verified catalog record produces this kind. */
  statementText?: string;
  /**
   * Eighth design: how strongly the fact is bound to the
   * SERVICE (not just the company) — verified (catalog record)
   * > confirmed (service named near the price) > page_subject
   * (the page is about the service) > weak (fallback, rendered
   * with a 参考値 label). Absent on pre-eighth-design facts,
   * which behave as confirmed.
   */
  bindingStrength?: PriceFactBindingStrength;
  /** Canonical period word （月額/年額/初期費用…), "" when none. */
  period: string;
  amountMin: number | null;
  amountMax: number | null;
  /** Canonical basis: "1人" / "1名" / "1会員" / "1人あたり"… */
  basis: string | null;
  tax: "税込" | "税別" | "税抜" | null;
  /** An open range ("300円〜"): amountMax stays null. */
  openRange?: boolean;
  qualifierLabel: string | null;
  qualifierAmount: number | null;
  /** Plan-tiered amounts (SIM shape): (label, yen) pairs, ≤3. */
  tiers: { label: string; amount: number }[] | null;
  provenance: PriceFactProvenance;
  bindingRule: PriceFactBindingRule;
  sourceId: string;
  /** The verbatim mention substring the fact was parsed from. */
  evidence: string;
}

export interface ComparisonTableRow {
  name: string;
  priceKind: ComparisonPriceKind;
  price: ComparisonTableCell | null;
  feature: ComparisonTableCell | null;
  /** Eighth design: why an unfilled cell is unfilled. */
  priceMissing?: ComparisonCellMissingReason;
  featureMissing?: ComparisonCellMissingReason;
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
const FEATURE_CUE_PATTERN = /(特徴|強み|(?<!デ)メリット|優待|割引|特典|メニュー|カフェテリア|ポイント|会員数|導入実績|実績|サポート|提携)/u;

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
  /** The source is a comparison article (title-marked). */
  comparisonArticle?: boolean;
  /**
   * Partner-offer scope for this entity (seventh design): the
   * source is a third party's page that offers the entity's
   * service as a partnership benefit （提携 + 優待価格／会員価格
   * ／カード会員 markers, not the entity's official domain).
   * Its prices are conditional member prices, not the general
   * fee — they fill no price cell.
   */
  partnerScope?: boolean;
  /** The source's title names this entity (and no other). */
  titleNamesSelfOnly?: boolean;
  /** The unit is a company-overview fragment (never a cell). */
  fromOverview?: boolean;
  /** The source's full title (eighth design: page-subject
   * binding and the fragment score judge the page, too). */
  sourceTitle?: string;
  /** The site name from the title's trailing segment
   * ("… | ハッピーワークいわき"): the page OWNER's name. A fee
   * sentence that names the owner states the owner's fee. */
  siteName?: string;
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
  | "other-product"
  | "range-out-of-band"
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
  | "partner-scope"
  | "vague-no-digit"
  | "fact-no-parse"
  | "fact-ambiguous-amounts"
  | "collision"
  | "negative-polarity"
  | "feature-fragment"
  | "price-table-debris"
  | "amount-excluded-context"
  | "already-used"
  | "verbatim-failed";

export interface ComparisonBuildDiagnostics {
  bindingRejections: Record<string, Partial<Record<ComparisonRejectionReason, number>>>;
  featureRejections: Record<string, Partial<Record<ComparisonRejectionReason, number>>>;
  priceRejections: Record<string, Partial<Record<ComparisonRejectionReason, number>>>;
  boundCounts: Record<string, number>;
  /**
   * Eighth design (Claude advice: stage-by-stage pass counts
   * before prescribing): the per-company cell outcome — the
   * price/feature kind that filled the cell, or the missing
   * reason — plus the pipeline stage counts. This is what
   * tells "parts never formed" apart from "the table stage
   * dropped them" in production logs.
   */
  cellOutcomes: Record<string, { price: string; feature: string }>;
  stageCounts: { sources: number; entities: number; boundTotal: number; valuedCells: number };
}

export function createComparisonBuildDiagnostics(): ComparisonBuildDiagnostics {
  return {
    bindingRejections: {},
    featureRejections: {},
    priceRejections: {},
    boundCounts: {},
    cellOutcomes: {},
    stageCounts: { sources: 0, entities: 0, boundTotal: 0, valuedCells: 0 },
  };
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
      if (sentence.trim().length === 0) continue;
      // Block separation (eighth design): when a provider's
      // flattening strips the heading markers, a heading stack
      // and the lead sentence arrive as ONE space-joined unit
      // (the round-8 S5 fragment). When a unit is mostly
      // caption / heading chunks, peel the leading chunks off
      // as heading units so they can never glue themselves to
      // the following sentence; the remainder is judged on its
      // own (and the fragment score judges it again at pick).
      if (!fromHeading) {
        const chunks = sentence.split(/[\s　]+/).filter((chunk) => chunk.length > 0);
        const isCaptionChunk = (chunk: string) => /(のイメージ画像|イメージ画像|の画像|ロゴ)$/.test(chunk);
        const isHeadingChunk = (chunk: string) => chunk.length <= 40
          && /(とは|の特徴・メリット|の特徴|のメリット|の料金|の概要|について)$/.test(chunk);
        const headingish = chunks.filter((chunk) => isCaptionChunk(chunk) || isHeadingChunk(chunk)).length;
        // A leading caption chunk peels on its own: an image
        // caption is never sentence content, and the round-8
        // S5 shape ("<product>のイメージ画像 <real sentence>")
        // has only one heading-ish chunk — the two-chunk rule
        // alone left the caption glued to the real sentence,
        // and the pair then had to be judged as one unit.
        const firstIsCaption = chunks.length >= 2 && isCaptionChunk(chunks[0]!);
        if ((chunks.length >= 3 && headingish >= 2) || firstIsCaption) {
          let index = 0;
          while (index < chunks.length - 1 && (isCaptionChunk(chunks[index]!) || isHeadingChunk(chunks[index]!))) {
            units.push({ text: chunks[index]!, headerKey, headerUnknown, fromHeading: true });
            index += 1;
          }
          const rest = chunks.slice(index).join(" ");
          if (rest.trim().length > 0) units.push({ text: rest, headerKey, headerUnknown, fromHeading });
          continue;
        }
      }
      units.push({ text: sentence, headerKey, headerUnknown, fromHeading });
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
  const sourceMeta = new Map<string, { partnerScope?: boolean; comparisonArticle?: boolean; titleNamesSelfOnly?: boolean; sourceTitle?: string; siteName?: string }>();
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
    // Partner-offer scope (seventh design): a non-official page
    // that names the entity and frames its service as a
    // partnership benefit at a preferential / member price
    // (the Orico card page: 「ベネフィット・ワンとの提携により
    // …オリコ優待価格にてご提供」) states a conditional member
    // price, not the company's general fee.
    const sourceAllText = `${sourceTitle} ${sourceExcerpt}`;
    const sourceAllCompact = sourceAllText.replace(/[・\s　]/g, "");
    {
      const meta = sourceMeta.get(source.id) ?? {};
      meta.comparisonArticle = isComparisonArticle;
      meta.sourceTitle = sourceTitle;
      const titleParts = sourceTitle.split(/[|｜]/).map((part) => part.trim()).filter((part) => part.length > 0);
      if (titleParts.length >= 2) {
        const last = titleParts[titleParts.length - 1]!;
        if (last.length >= 2 && last.length <= 30) meta.siteName = last;
      }
      const titleCompactForMeta = sourceTitle.replace(/[・\s　]/g, "");
      const titleSelf = sentenceNamesCompany(sourceTitle, titleCompactForMeta, formalForms);
      const titleOther = otherForms.some((forms) => sentenceNamesCompany(sourceTitle, titleCompactForMeta, forms));
      meta.titleNamesSelfOnly = titleSelf && !titleOther;
      sourceMeta.set(source.id, meta);
    }
    const host = sourceHost(source.url);
    const isOfficial = officialDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
    // (Partner-scope / title metadata computed above uses
    // isOfficial — recompute now that it is known.)
    {
      const meta = sourceMeta.get(source.id) ?? {};
      meta.partnerScope = !isOfficial
        && sentenceNamesCompany(sourceAllText, sourceAllCompact, formalForms)
        && /提携/.test(sourceAllText)
        && /(優待価格|会員価格|カード会員)/.test(sourceAllText);
      sourceMeta.set(source.id, meta);
    }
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
  for (const sentence of bound) {
    const meta = sourceMeta.get(sentence.sourceId);
    if (meta) Object.assign(sentence, meta);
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
  /** Eighth design: the entity's service-catalog entry and
   * name forms, for service-level price binding and the
   * fragment score. Absent for non-catalog companies, which
   * keep the seventh-design binding. */
  catalogEntry?: ComparisonServiceCatalogEntry;
  entityForms?: readonly string[];
}

function attributionOk(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official
    || sentence.namesSelf
    // Structural attribution (fifth design's binding rule,
    // enforced here since the ninth design): a DEDICATED
    // source whose title names this company and no other is
    // a document about this company — its statements bind
    // even when a single unit does not repeat the name. The
    // production miss behind this: an article title split
    // into units separates the name chunk from the fee chunk
    // ("WELBOX（ウェルボックス）の料金と契約条件｜月額300〜600円…"),
    // and the fee unit alone names nobody, so a fee stated
    // in the title / lead of the company's own dedicated
    // article never became a cell (remeasurement 9, Q1/Q3/
    // Q4/Q5-cont/X3 — the same fee bound fine wherever a
    // body sentence repeated the name).
    || (sentence.dedicated && sentence.titleNamesSelfOnly === true)
    || (!ctx.hasOfficialDomains && sentence.dedicated);
}

function genreFitPrice(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official
    || sentence.namesSelf
    // Structural scope (ninth design, the same rule as
    // attribution): a dedicated document whose title names
    // only this company is about this company's service, so
    // its fee statements are in scope even when the single
    // unit carries no genre term or member wording — the
    // title-fee unit "月額300〜600円・25名分の最低費用…" has
    // neither, and the genre check was the second gate the
    // BIZee title fee died at (remeasurement 9).
    || (sentence.dedicated && sentence.titleNamesSelfOnly === true)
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
    case "amount": return PRICE_AMOUNT_PATTERNS.some((pattern) => pattern.test(cellText)) || TIERED_PRICE_CELL_PATTERN.test(cellText);
    case "range": return PRICE_RANGE_PATTERN.test(cellText);
    case "free": return PRICE_FREE_PATTERN.test(cellText);
    // The quote kind is verified by the STRICT definition
    // (sixth design, defect 2): the bare pattern that selects
    // the cell no longer verifies it — the cell itself must
    // be a quote fee statement (fee as topic, token as
    // predicate). This backs both the pick-time B1 re-check
    // and the delivery gate.
    case "quote": return cellText === "要問合せ" || (PRICE_QUOTE_PATTERN.test(cellText) && quoteStatementOk(cellText));
    case "statement": return /(数百円|数千円|数万円)/.test(cellText);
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
  if (sentence.partnerScope) return "partner-scope";
  if (isPricingTableDebris(sentence.text)) return "price-table-debris";
  const facts = extractPriceFacts(sentence);
  if (facts.amount || facts.free || facts.quote) {
    if (facts.quote && !facts.amount && !facts.free && !sentence.dedicated) return "quote-not-dedicated";
    if (!attributionOk(sentence, ctx)) return "attribution";
    if (!genreFitPrice(sentence, ctx)) return "genre-fit";
    if (facts.amount && !facts.amount.tiers && !facts.amount.period && !facts.amount.basis && !PRICE_CONTEXT_PATTERN.test(sentence.text)) return "price-context";
    const text = facts.amount ? renderPriceFact(facts.amount) : facts.free ? renderPriceFact(facts.free) : "要問合せ";
    if (ctx.usedTexts.has(text)) return "already-used";
    return "verbatim-failed";
  }
  if (PRICE_QUOTE_PATTERN.test(sentence.text) && !quoteStatementOk(sentence.text)) return "quote-not-statement";
  if (facts.amountReason) return facts.amountReason;
  return "fact-no-parse";
}

// ===== Seventh design (2026-12-09, Claude advice): PriceFact =====
//
// The sixth design's failure mode, diagnosed in round 7: cells
// were source units clipped around a pattern match, with bad
// shapes excluded after the fact. The set of bad shapes is
// unbounded (round 7's debris was a partner page's flattened
// plan list, sharing no vocabulary with round 6's pricing
// table), so exclusion can never converge. The price cell is
// therefore GENERATED from a parsed fact: a fee mention becomes
// a fact only when it parses completely into the closed
// grammar below, and the cell text is the template rendering
// of the components. Source prose never enters the cell; the
// verbatim chain is kept on the fact's evidence substring.

interface FeeMention {
index: number;
text: string;
period: string;
amountMin: number;
amountMax: number | null;
openRange: boolean;
basis: string | null;
tax: "税込" | "税別" | "税抜" | null;
qualifierLabel: string | null;
qualifierAmount: number | null;
labelBefore: string | null;
/** A scope condition heading the mention's clause
 *  （従業員数が100名未満の場合）: part of the fee's meaning,
 *  rendered as the cell's qualifier so a conditional price
 *  is never shown as unconditional. */
conditionLabel: string | null;
}

const FEE_MENTION_PATTERN = /(月額料金|月会費|月額|月々|年額料金|年会費|年額|初期費用|導入費用|導入費|入会金|利用料|基本料金|料金|会費|価格)?\s*(?:は|が|：|:)?\s*(\d[\d,]*\.?\d*)\s*(万円|円)?(?:\s*([〜~～])\s*(?:(\d[\d,]*\.?\d*)\s*(万円|円))?|\s*(から))?\s*(?:[/／]\s*(?:1\s*)?(人|名|会員|ユーザー|契約|ID))?\s*(?:[（(]\s*(定価|通常価格|通常|希望小売価格)\s*(\d[\d,]*)\s*円\s*[）)])?\s*(?:[（(]\s*(税込|税別|税抜)\s*[）)])?/g;

function yenValue(raw: string, unit: string): number {
const value = Number(raw.replace(/,/g, ""));
if (!Number.isFinite(value)) return NaN;
return unit === "万円"? Math.round(value * 10000): Math.round(value);
}

const MENTION_BASIS_BEFORE_PATTERN = /(1人あたり|一人あたり|1名あたり|1会員あたり|1ユーザーあたり|1契約あたり)\s*$/;
const MENTION_LABEL_BEFORE_PATTERN = /(\d+(?:\.\d+)?\s*(?:GB|MB|TB)|[ァ-ヶーA-Za-z0-9]{1,16}プラン|(?:\d{1,3}(?:,\d{3})*|\d+)名(?:未満|以上)(?:〜(?:\d{1,3}(?:,\d{3})*|\d+)名(?:未満|以上))?)\s*(?:で|は|が|の)?\s*$/;
const NAMED_PLAN_IN_CLAUSE_PATTERN = /([ァ-ヶーA-Za-z0-9]{2,24}プラン)/;

function parseFeeMentions(flat: string): FeeMention[] {
const mentions: FeeMention[] = [];
for (const match of flat.matchAll(FEE_MENTION_PATTERN)) {
const index = match.index?? 0;
const text = match[0];
// 円相当 is a value equivalent, not a fee.
if (flat.startsWith("相当", index + text.length)) continue;
const unit1 = match[3]?? match[6]?? "円";
if (match[3] === undefined && !(match[4] !== undefined && match[5] !== undefined)) continue;
const amountMin = yenValue(match[2]?? "", unit1);
if (!Number.isFinite(amountMin)) continue;
const prefix = flat.slice(Math.max(0, index - 18), index);
const basisBefore = MENTION_BASIS_BEFORE_PATTERN.exec(prefix)?.[1]?? null;
const labelPrefix = flat.slice(Math.max(0, index - 20), index).replace(/(月額料金|月会費|月額|月々|年額料金|年会費|年額)\s*(?:は|が)?\s*$/, "");
const labelBefore = MENTION_LABEL_BEFORE_PATTERN.exec(labelPrefix)?.[1]?.replace(/\s+/g, "")?? null;
const hasRangeTail = match[4]!== undefined;
const amountMax = match[5]!== undefined? yenValue(match[5], match[6]?? "円"): null;
const openRange = hasRangeTail || match[7]!== undefined;
// The period word may sit before a basis phrase
// （月会費1人あたり300円）: recover it from the prefix.
// The search scope is the SENTENCE (after the last 。), not
// the 、-clause: an inserted adverbial ("月額料金は、目安と
// して300円から600円") separates the frame from the amount
// with a 、, and the clause-limited search lost the frame —
// the から-open mention was then discarded as bare prose
// and only the range's tail amount survived (round-8 corpus).
// The LAST period word in the sentence prefix is the nearest
// frame, which is the one the amount belongs to.
const prefixClause = prefix.slice(prefix.lastIndexOf("。") + 1);
const period = match[1] ?? [...prefixClause.matchAll(/(月額料金|月会費|月額|月々|年額料金|年会費|年額|初期費用|導入費用|導入費|入会金|利用料|基本料金)/g)].pop()?.[1] ?? "";
const basis = basisBefore
? basisBefore.replace("一人あたり", "1人あたり")
: match[8]!== undefined? `1${match[8]}`: null;
// A bare "N円から" with no period and no basis is prose
// ("500円から使える"), not a fee statement.
if (match[7]!== undefined &&!period &&!basis) continue;
// Excluded contexts (sixth design): a price change, a
// discount, a cashback or another company's charge in the
// same clause voids the mention.
const clauseStart = Math.max(flat.lastIndexOf("、", index), flat.lastIndexOf("。", index)) + 1;
const clauseEndRaw = flat.indexOf("。", index + text.length);
const clause = flat.slice(clauseStart, clauseEndRaw < 0? flat.length: clauseEndRaw);
if (AMOUNT_EXCLUSION_MARKERS.test(clause)) continue;
const sentenceStart = flat.lastIndexOf("。", index) + 1;
const headSegment = flat.slice(sentenceStart, index).split("、")[0]?? "";
const conditionLabel = /の場合$/.test(headSegment.trim()) && headSegment.length <= 24 ? headSegment.trim() : null;
mentions.push({
index,
text,
period,
amountMin,
amountMax,
openRange,
basis,
tax: (match[11] as "税込" | "税別" | "税抜" | undefined)?? null,
qualifierLabel: match[9]?? null,
qualifierAmount: match[10]!== undefined? yenValue(match[10], "円"): null,
labelBefore,
conditionLabel,
});
}
// The "N円からM円" range notation: a から-open mention
// directly followed by a bare amount is one range.
const merged: FeeMention[] = [];
for (const mention of mentions) {
  const previous = merged[merged.length - 1];
  if (
    previous && previous.openRange && previous.amountMax === null
    && !mention.basis && mention.amountMax === null && !mention.openRange
    && flat.slice(previous.index + previous.text.length, mention.index).trim() === ""
  ) {
    previous.amountMax = mention.amountMin;
    previous.openRange = false;
    previous.text = flat.slice(previous.index, mention.index + mention.text.length);
    continue;
  }
  merged.push(mention);
}
return merged;
}

const PRICE_FACT_PERIOD_PRIORITY: readonly string[] = [
"月額料金", "月会費", "月額", "月々", "年額料金", "年会費", "年額",
"利用料", "基本料金", "会費", "料金", "価格", "初期費用", "導入費用", "導入費", "入会金",
];

function priceFactBindingRule(sentence: BoundSentence): PriceFactBindingRule {
if (sentence.namesSelf) return "sentence";
if (sentence.dedicated && sentence.titleNamesSelfOnly) return "structural";
return "flattened";
}

function priceFactProvenance(sentence: BoundSentence): PriceFactProvenance {
if (sentence.official) return "official";
if (sentence.comparisonArticle || /目安/.test(sentence.text)) return "third_party_estimate";
return "third_party_stated";
}

export interface ExtractedPriceFacts {
amount: PriceFact | null;
free: PriceFact | null;
quote: PriceFact | null;
/** Why no amount fact could be built (diagnostics). */
amountReason: ComparisonRejectionReason | null;
}

function extractPriceFacts(sentence: BoundSentence): ExtractedPriceFacts {
const flat = flattenCellText(sentence.text);
const provenance = priceFactProvenance(sentence);
const bindingRule = priceFactBindingRule(sentence);
const base = { provenance, bindingRule, sourceId: sentence.sourceId};
const mentions = parseFeeMentions(flat);
let amount: PriceFact | null = null;
let amountReason: ComparisonRejectionReason | null = null;
if (mentions.length === 1) {
const mention = mentions[0]!;
const planInSentence = NAMED_PLAN_IN_CLAUSE_PATTERN.exec(
flat.slice(0, mention.index + mention.text.length),
)?.[1]?? null;
amount = {
...base,
kind: "amount",
period: mention.period,
amountMin: mention.amountMin,
amountMax: mention.amountMax,
...(mention.openRange && mention.amountMax === null? { openRange: true}: {}),
basis: mention.basis,
tax: mention.tax,
qualifierLabel: mention.qualifierLabel?? mention.conditionLabel?? (planInSentence && planInSentence!== mention.labelBefore? planInSentence: null),
qualifierAmount: mention.qualifierAmount,
tiers: null,
evidence: mention.text,
};
} else if (mentions.length >= 2) {
const labeled = mentions.every((mention) => mention.labelBefore)
&& new Set(mentions.map((mention) => mention.labelBefore)).size === mentions.length;
if (labeled) {
// Labeled mentions sharing one period form the tier
// list; a second period in the same unit (an initial fee
// next to monthly bands) is a separate fee, and the
// largest same-period group is the headline structure.
const byPeriod = new Map<string, FeeMention[]>();
for (const mention of mentions) {
const group = byPeriod.get(mention.period)?? [];
group.push(mention);
byPeriod.set(mention.period, group);
}
const chosen = [...byPeriod.values()].sort((a, b) => b.length - a.length)[0]!.slice(0, 6);
amount = {
...base,
kind: "amount",
period: chosen[0]!.period,
amountMin: chosen[0]!.amountMin,
amountMax: null,
basis: null,
tax: chosen[0]!.tax,
qualifierLabel: null,
qualifierAmount: null,
tiers: chosen.map((mention) => ({ label: mention.labelBefore!, amount: mention.amountMin})),
evidence: flat.slice(chosen[0]!.index, chosen[chosen.length - 1]!.index + chosen[chosen.length - 1]!.text.length),
};
} else {
const periods = [...new Set(mentions.map((mention) => mention.period).filter((period) => period!== ""))];
const preferred = PRICE_FACT_PERIOD_PRIORITY.find((period) => periods.includes(period));
const chosenMention = preferred? mentions.find((mention) => mention.period === preferred): undefined;
if (chosenMention && periods.length >= 2) {
amount = {
...base,
kind: "amount",
period: chosenMention.period,
amountMin: chosenMention.amountMin,
amountMax: chosenMention.amountMax,
...(chosenMention.openRange && chosenMention.amountMax === null? { openRange: true}: {}),
basis: chosenMention.basis,
tax: chosenMention.tax,
qualifierLabel: chosenMention.qualifierLabel,
qualifierAmount: chosenMention.qualifierAmount,
tiers: null,
evidence: chosenMention.text,
};
} else {
amountReason = "fact-ambiguous-amounts";
}
}
} else if (PRICE_RANGE_PATTERN.test(flat)) {
// A digit-less range （数百円から） is not a component
// (seventh design): it cannot be verified, so it never
// becomes a fact — not even from the company's own page.
amountReason = "vague-no-digit";
} else {
amountReason = "fact-no-parse";
}
let free: PriceFact | null = null;
if (freeStatementOk(sentence.text)) {
const clause = sentence.text.split(/、/).find((part) => FREE_FEE_NOUN_PATTERN.test(part) && FREE_TOKEN_PATTERN.test(part));
const period = clause?.match(FREE_FEE_NOUN_PATTERN)?.[1]
?? sentence.text.match(FREE_FEE_NOUN_PATTERN)?.[1]
?? "月額";
free = {
...base, kind: "free", period, amountMin: null, amountMax: null,
basis: null, tax: null, qualifierLabel: null, qualifierAmount: null, tiers: null,
evidence: clause?? sentence.text,
};
}
let quote: PriceFact | null = null;
if (quoteStatementOk(sentence.text)) {
quote = {
...base, kind: "quote", period: "", amountMin: null, amountMax: null,
basis: null, tax: null, qualifierLabel: null, qualifierAmount: null, tiers: null,
evidence: sentence.text,
};
}
return { amount, free, quote, amountReason};
}

const yenFormat = (value: number): string => value.toLocaleString("en-US");

/** Template rendering of a fact — the ONLY way a price cell
* text is produced (seventh design). */
export function renderPriceFact(fact: PriceFact): string {
if (fact.kind === "free") return `${fact.period}無料`;
if (fact.kind === "quote") return "要問合せ";
if (fact.kind === "statement") {
let text = `${fact.period}${fact.statementText ?? ""}`;
if (fact.basis) text += fact.basis.endsWith("あたり") ? `（${fact.basis}）` : `/${fact.basis}`;
return text;
}
let body: string;
if (fact.tiers) {
body = fact.tiers.map((tier) => `${yenFormat(tier.amount)}円（${tier.label}）`).join("／");
} else if (fact.amountMax!== null && fact.amountMin!== null) {
body = `${yenFormat(fact.amountMin)}〜${yenFormat(fact.amountMax)}円`;
} else if (fact.openRange && fact.amountMin!== null) {
body = `${yenFormat(fact.amountMin)}円〜`;
} else {
body = `${yenFormat(fact.amountMin?? 0)}円`;
}
let text = `${fact.period}${body}`;
if (fact.basis) text += fact.basis.endsWith("あたり")? `（${fact.basis}）`: `/${fact.basis}`;
if (fact.qualifierAmount!== null) text += `（${fact.qualifierLabel?? "定価"}${yenFormat(fact.qualifierAmount)}円）`;
else if (fact.qualifierLabel) text += `（${fact.qualifierLabel}）`;
if (fact.tax) text += `（${fact.tax}）`;
if (fact.provenance === "third_party_estimate") text += "（第三者記事の目安）";
if (fact.bindingStrength === "weak") text += "（参考値）";
return text;
}

const TIERED_PRICE_CELL_PATTERN = /^\d[\d,]*円（[^）]+）(?:／\d[\d,]*円（[^）]+）)+$/;

/** Feature-cell shape (seventh design): a delivered feature
* cell must be a complete statement fragment — balanced
* brackets, no trailing fragment token, not a page title, not
* navigation text. */
export function featureCellShapeOk(text: string): boolean {
const value = text.trim();
if (!value) return false;
if (/^(HOME|ホーム|検索|ログイン|資料請求|サービス情報|メニュー|トップ)/.test(value)) return false;
if (/\[S\d*\]?$/.test(value) || /[…・]$/.test(value) || /、$/.test(value) || /[-|｜]$/.test(value) || /[:：]$/.test(value)) return false;
const pairs: [string, string][] = [["「", "」"], ["『", "』"], ["（", "）"], ["(", ")"], ["【", "】"], ["[", "]"]];
for (const [open, close] of pairs) {
if (value.split(open).length!== value.split(close).length) return false;
}
if (!/[。！？]/.test(value) && (/｜/.test(value) || / - /.test(value))) return false;
return true;
}

const FEATURE_NEGATIVE_PATTERN = /(デメリット|短所|欠点|注意点)/;

/**
 * A flattened list run (seventh design): a unit made of
 * space-separated noun chunks with almost no sentence
 * structure — a plan / service list flattened into one line
 * (the Orico debris). It is not a statement about anything, so
 * it fills neither a price cell (under the flattened binding
 * rule) nor a feature cell.
 */
export function isFlattenedListRun(text: string): boolean {
  const segments = text.split(/\s+/).filter((segment) => segment.length > 0);
  if (segments.length < 4) return false;
  const structured = segments.filter((segment) =>
    /(は|が|を|に|へ|です|ます|する|した|できる|ある|いる|なる|ため|により|として|から|まで)/.test(segment),
  ).length;
  return structured / segments.length < 0.34;
}

/**
 * Navigation-fragment score (eighth design 2026-12-09, Claude
 * advice R1–R5): the round-8 production feature cell
 * ("WELBOXのイメージ画像 WELBOXとは WELBOXの特徴・メリット
 * WELBOXの特徴やメリットをご紹介します。") is grammatically
 * complete but carries no fact — it is a page's heading stack
 * and lead-in flattened into one unit. Shape checks cannot
 * see it (headings contain particles, so the list-run ratio
 * passes; the unit ends with 。). The score judges CONTENT:
 * image captions, concatenated headings, self-referential
 * repetition, preview-verb endings, and concreteness.
 * score = R1*2 + R2*2 + R3*3 + R4*2 + (R5==0)*1; a cell at
 * score >= 2 is a fragment, not a feature statement.
 */
const FEATURE_META_WORDS: readonly string[] = [
  "イメージ画像", "画像", "ロゴ", "とは", "の特徴", "特徴", "メリット", "デメリット",
  "料金", "概要", "比較", "選び方", "について", "一覧", "ご紹介", "紹介", "解説",
  "まとめ", "ご案内", "です", "ます", "します", "ご覧", "ください", "こちら",
  "サービス", "ページ", "サイト", "コンテンツ",
];
const FEATURE_FUNCTION_NOUNS = /(優待|割引|補助|支援|プラン|メニュー|施設|店舗|講座|相談|健診|検診|ポイント|クーポン|ラーニング|育児|介護|健康|宿泊|レジャー|グルメ|ショッピング|フィットネス|研修|制度|特典|会員)/;
const FEATURE_CONTENT_VERBS = /(提供する|提供しています|利用できる|利用できます|受けられる|受けられます|含まれる|含まれます|使える|使えます|対応している|対応しています|サポートする|サポートします|導入できる|加入できる|申し込める|選べる|受け取る|貯まる|使える)/;
const FEATURE_PREVIEW_VERB_PATTERN = /(ご紹介します|解説します|まとめました|見ていきましょう|ご案内します|紹介します)[。！]?$/;

const HEADING_CHUNK_PREDICATE_PATTERN = /(です|ます|した|する|できる|あります|います|なる|れた|られる|ている|たい|ない|なく)[。！？]?$/;

/**
 * Whether one space-separated chunk of flattened text is
 * heading-shaped: a short noun phrase with no sentence
 * punctuation, no digit and no predicate ending — the form
 * a page heading or label takes once the block structure is
 * flattened away ("選択型のベネフィット・ステーション",
 * "カフェテリアプラン"). A chunk ending in a case particle
 * (は・が・を…) is a sentence fragment, not a heading —
 * except the definitional とは, which IS a heading marker.
 */
function isHeadingShapedChunk(chunk: string): boolean {
  if (chunk.length < 2 || chunk.length > 40) return false;
  if (/[。！？、]/.test(chunk)) return false;
  if (/\d/.test(chunk)) return false;
  if (HEADING_CHUNK_PREDICATE_PATTERN.test(chunk)) return false;
  if (/[がをにへとやも]$/.test(chunk)) return false;
  if (/は$/.test(chunk) && !/とは$/.test(chunk)) return false;
  return true;
}

/**
 * Strip a leading run of heading-shaped chunks from a
 * flattened unit, leaving the statement that follows them
 * (ninth design — remeasurement 9, Q2/Q2-cont/X1: the
 * Edenred unit "選択型のベネフィット・ステーション カフェ
 * テリアプラン カフェテリアプランとは、…のことです。" is a
 * section heading and a sub-heading glued to a definition
 * sentence; the headings are not cell text). Returns the
 * text unchanged when there is no heading prefix or when
 * what follows the prefix is not a statement (no sentence
 * punctuation and no predicate ending) — a pure heading
 * stack stays whole and is judged as a fragment instead.
 */
export function stripLeadingHeadingChunks(text: string): string {
  const chunks = text.split(/[\s　]+/).filter((chunk) => chunk.length > 0);
  if (chunks.length < 2) return text;
  let index = 0;
  while (index < chunks.length - 1 && isHeadingShapedChunk(chunks[index]!)) index += 1;
  if (index === 0) return text;
  const rest = chunks.slice(index).join(" ");
  if (!/[。！？]/.test(rest) && !HEADING_CHUNK_PREDICATE_PATTERN.test(rest)) return text;
  return rest;
}

export function featureFragmentScore(
  text: string,
  names: readonly string[],
): { score: number; rules: string[] } {
  const rules: string[] = [];
  let score = 0;
  // R3: an image caption inside a feature cell (weight 3).
  if (/(のイメージ画像|イメージ画像|の画像|ロゴ)/.test(text)) { score += 3; rules.push("R3"); }
  // R6 (ninth design): the cell still carries a heading
  // prefix — heading-shaped chunks glued in front of a
  // statement. The pick strips them before this score runs,
  // so a hit here means a cell reached delivery unstripped.
  if (stripLeadingHeadingChunks(text) !== text) { score += 2; rules.push("R6"); }
  // R7 (ninth design): the whole text is a heading stack —
  // two or more space-separated chunks and EVERY chunk is
  // heading-shaped (the Edenred heading pair with no
  // sentence after it). A service-content enumeration from
  // a table row is a single unspaced chunk and does not
  // fire; a statement keeps a predicate chunk and does not
  // fire either.
  const chunks = text.split(/[\s　]+/).filter((chunk) => chunk.length > 0);
  if (chunks.length >= 2 && chunks.every((chunk) => isHeadingShapedChunk(chunk))) { score += 2; rules.push("R7"); }
  // R2: two or more heading-type chunks with no sentence
  // boundary between them — headings glued together.
  const headingHits = [...text.matchAll(/(とは|の特徴・メリット|の特徴|のメリット|の料金|の概要|について)/g)];
  if (headingHits.length >= 2) {
    const between = text.slice(headingHits[0]!.index ?? 0, headingHits[1]!.index ?? 0);
    if (!between.includes("。")) { score += 2; rules.push("R2"); }
  }
  // R1: the service name repeats and almost nothing remains
  // after removing the names and the meta vocabulary.
  const nameHits = names.reduce((total, name) => total + (name ? text.split(name).length - 1 : 0), 0);
  if (nameHits >= 2) {
    let residue = text;
    for (const name of names) residue = residue.split(name).join("");
    for (const word of FEATURE_META_WORDS) residue = residue.split(word).join("");
    residue = residue.replace(/[\s　、。・／/「」『』（）()【】[\]:：\-—]/g, "");
    if (residue.length < 8) { score += 2; rules.push("R1"); }
  }
  // R5: concreteness — a number with a unit, a function /
  // institution noun, or a content verb.
  const concrete = /\d[\d,]*\s*(?:円|件|店舗|施設|名|人|％|%|万|講座|種類|つ)/.test(text)
    || FEATURE_FUNCTION_NOUNS.test(text)
    || FEATURE_CONTENT_VERBS.test(text);
  // R4: a preview-verb ending with nothing concrete said.
  if (FEATURE_PREVIEW_VERB_PATTERN.test(text.trim()) && !concrete) { score += 2; rules.push("R4"); }
  if (!concrete) { score += 1; rules.push("R5"); }
  return { score, rules };
}

export function isFeatureFragment(text: string, names: readonly string[]): boolean {
  return featureFragmentScore(text, names).score >= 2;
}

/**
 * Service-level price binding (eighth design, Claude advice:
 * the three-stage judgment). For a catalog company, a live
 * price fact is bound to the SERVICE, not the company:
 * a sibling product named near the price (and the service not
 * named) rejects it; the service named near the price
 * confirms it; neither — the page's subject decides
 * (page_subject) or the fact stays weak. A fee sentence that
 * names another party as a co-provider (an enumeration) or
 * the page owner's own name states that party's fee, never
 * the service's (the round-8 750円 case: the adopter
 * association's own membership fee, with the company named as
 * one of three co-providers).
 */
const PROVIDER_ENUMERATION_PATTERN = /(①|②|③|④|⑤|の団体にて|団体にて提供)/;

function priceBindingStrength(
  sentence: BoundSentence,
  fact: PriceFact,
  entry: ComparisonServiceCatalogEntry,
  entityForms: readonly string[],
): { strength: PriceFactBindingStrength } | { reject: true; reason?: ComparisonRejectionReason } {
  const serviceForms = [entry.serviceName, ...entry.serviceAliases];
  const evidenceIndex = sentence.text.indexOf(fact.evidence);
  const windowText = evidenceIndex >= 0
    ? sentence.text.slice(Math.max(0, evidenceIndex - 55), evidenceIndex + fact.evidence.length + 55)
    : sentence.text;
  const siblingHit = entry.siblings.some((sibling) => sibling.length > 0 && windowText.includes(sibling));
  const serviceHit = serviceForms.some((form) => windowText.includes(form));
  if (siblingHit && !serviceHit) return { reject: true };
  if (PROVIDER_ENUMERATION_PATTERN.test(sentence.text)) return { reject: true };
  const siteName = sentence.siteName;
  if (siteName && !serviceHit
    && !entityForms.some((form) => siteName.includes(form) || form.includes(siteName))
    && !serviceForms.some((form) => siteName.includes(form))
    && sentence.text.includes(siteName)) {
    return { reject: true };
  }
  // Final sanity band (Claude's range rule, eighth design):
  // the catalog's priceRange is a loose MONTHLY PER-PERSON
  // band, and it judges every binding strength, not only the
  // weak — the production log (2026-12-09 re-measurement 8)
  // showed a 1,000,000円 "estimate" extracted for a service
  // whose real fee is ~1,000円: the sentence named the service
  // itself, so proximity alone could not catch the digit
  // error. One-time and annual frames are outside the band's
  // scope and are not judged by it.
  if (entry.priceRange && fact.amountMin !== null && !fact.tiers) {
    const monthlyFrame = fact.period === "" || /^(月額|月額料金|月会費|月々)/.test(fact.period);
    const perPersonFrame = fact.basis === null || /(人|名|会員)/.test(fact.basis);
    if (monthlyFrame && perPersonFrame) {
      const high = fact.amountMax ?? fact.amountMin;
      if (fact.amountMin > entry.priceRange[1] || high < entry.priceRange[0]) {
        return { reject: true, reason: "range-out-of-band" };
      }
    }
  }
  if (serviceHit && !siblingHit) return { strength: "confirmed" };
  const title = sentence.sourceTitle ?? "";
  const siblingAnywhere = entry.siblings.some((sibling) => sibling.length > 0 && sentence.text.includes(sibling));
  if (sentence.dedicated && !sentence.comparisonArticle && !siblingAnywhere
    && serviceForms.some((form) => title.includes(form))) {
    return { strength: "page_subject" };
  }
  return { strength: "weak" };
}

function pickPriceCell(
  bound: readonly BoundSentence[],
  ctx: CellCheckContext,
  recordRejection?: RejectionRecorder,
): { kind: ComparisonPriceKind; cell: ComparisonTableCell | null } {
  // Seventh design: the cell is generated from a PriceFact.
  // Passes run in the standing tier order (amount, free,
  // quote); a candidate fills a pass only when its fee mention
  // parses completely into the fact grammar. The quote tier
  // keeps its dedicated-only rule （要見積／非公開 is an
  // official-confirmation claim). Partner-offer sources fill
  // nothing: their prices are conditional member prices.
  const ordered = orderPriceCandidates(bound);
  const factCache = new Map<BoundSentence, ExtractedPriceFacts>();
  const factsOf = (sentence: BoundSentence): ExtractedPriceFacts => {
    const cached = factCache.get(sentence);
    if (cached) return cached;
    const extracted = extractPriceFacts(sentence);
    factCache.set(sentence, extracted);
    return extracted;
  };
  // Eighth design: for a catalog company, amount candidates
  // are strength-ordered (confirmed > page_subject > weak)
  // after the service-level binding judgment; a candidate the
  // binding rejects (a sibling's price, another party's fee)
  // never reaches the cell, and its rejection is recorded.
  const strengthRank: Record<PriceFactBindingStrength, number> = { verified: 4, confirmed: 3, page_subject: 2, weak: 1 };
  const amountOrder: BoundSentence[] = [];
  if (ctx.catalogEntry) {
    const judged: { sentence: BoundSentence; rank: number; index: number }[] = [];
    ordered.forEach((sentence, index) => {
      const fact = factsOf(sentence).amount;
      if (!fact) { amountOrder.push(sentence); return; }
      const verdict = priceBindingStrength(sentence, fact, ctx.catalogEntry!, ctx.entityForms ?? []);
      if ("reject" in verdict) { recordRejection?.(verdict.reason ?? "other-product"); return; }
      fact.bindingStrength = verdict.strength;
      judged.push({ sentence, rank: strengthRank[verdict.strength], index });
    });
    judged.sort((a, b) => b.rank - a.rank || a.index - b.index);
    const judgedSentences = new Set(judged.map((entry) => entry.sentence));
    amountOrder.push(...judged.map((entry) => entry.sentence));
    for (const sentence of ordered) if (!judgedSentences.has(sentence) && !amountOrder.includes(sentence)) amountOrder.push(sentence);
  }
  const passes: ("amount" | "free" | "quote")[] = ["amount", "free", "quote"];
  for (const kind of passes) {
    for (const sentence of kind === "amount" && ctx.catalogEntry ? amountOrder : ordered) {
      if (sentence.fromOverview) continue;
      if (sentence.partnerScope) continue;
      if (kind === "quote" && !sentence.dedicated) continue;
      if (isPricingTableDebris(flattenCellText(sentence.text))) continue;
      // On a debris-shaped unit the flattened binding rule is
      // void (seventh design (c)): only a sentence that names
      // the company itself can yield a fact there.
      if (!sentence.namesSelf && isFlattenedListRun(sentence.text)) continue;
      if (!attributionOk(sentence, ctx) || !genreFitPrice(sentence, ctx)) continue;
      const fact = factsOf(sentence)[kind];
      if (!fact) continue;
      if (kind === "amount" && ctx.catalogEntry && !fact.bindingStrength) continue;
      if (kind === "amount" && !fact.tiers && !fact.period && !fact.basis && !PRICE_CONTEXT_PATTERN.test(sentence.text)) continue;
      if (kind === "amount" && !fact.tax) {
        const marker = taxMarkerFor(sentence, bound);
        if (marker === "税込" || marker === "税別" || marker === "税抜") fact.tax = marker;
      }
      const text = renderPriceFact(fact);
      if (ctx.usedTexts.has(text)) continue;
      // The verbatim chain is kept on the evidence substring:
      // it, not the generated rendering, must appear in the
      // source statement.
      if (!validateComparisonCell({ text: fact.evidence, sourceId: sentence.sourceId }, sentence.text)) continue;
      ctx.usedTexts.add(text);
      return { kind, cell: { text, sourceId: sentence.sourceId, evidence: fact.evidence, fact } };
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
    // Negative polarity (seventh design): a demerit / caution
    // block is not a feature, however many cue words it holds.
    if (FEATURE_NEGATIVE_PATTERN.test(sentence.text)) { recordRejection?.("negative-polarity"); continue; }
    // A flattened list run is not a feature statement
    // (seventh design — the Orico plan list carries a メニュー
    // cue but states nothing).
    if (isFlattenedListRun(sentence.text)) { recordRejection?.("feature-fragment"); continue; }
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
    // Ninth design: a heading prefix glued to the statement
    // (a section heading + sub-heading flattened into the
    // unit) is not cell text — strip it before the shape,
    // fragment and verbatim checks judge the cell. When the
    // cue lived only in the stripped prefix, the re-test
    // below rejects the candidate: a heading alone states
    // no feature. Partner-offer sources are exempt from the
    // strip: their statements describe the partner's
    // conditional offer, and the seventh design's corpus
    // keeps a partner page's nav-headed statement rejected
    // as it stands — cleaning its debris would promote the
    // partner's own offer text into the service's feature
    // cell (round-7 case A, the Orico page).
    const clipped = clipCellAroundMatch(flat, cue.index ?? 0, cue[0].length);
    const cell = { text: candidate.sentence.partnerScope ? clipped : stripLeadingHeadingChunks(clipped), sourceId: candidate.sentence.sourceId };
    if (!FEATURE_CUE_PATTERN.test(cell.text)) { recordRejection?.("no-feature-cue"); continue; }
    // A truncated fragment (unbalanced brackets, a title
    // shape, navigation text) is not a feature statement
    // (seventh design — the production 「リロクラブ [S4」
    // fragment was a page title cut mid-phrase).
    if (!featureCellShapeOk(cell.text)) { recordRejection?.("feature-fragment"); continue; }
    // A grammatically complete navigation stack (eighth
    // design, R1–R5 score): headings and a preview sentence
    // flattened into one unit pass the shape check but state
    // no fact about the service.
    const fragmentNames = [
      ...(ctx.entityForms ?? []),
      ...(ctx.catalogEntry ? [ctx.catalogEntry.serviceName, ...ctx.catalogEntry.serviceAliases] : []),
    ];
    if (isFeatureFragment(cell.text, fragmentNames)) { recordRejection?.("feature-fragment"); continue; }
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
    /** Eighth design: the service-level catalog (verified
     * records + service binding) for the compared genre. */
    catalog?: readonly ComparisonServiceCatalogEntry[];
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
  // Diagnostics are always tallied internally in the eighth
  // design (the missing-reason computation reads them); the
  // caller's object, when given, is the one filled.
  const diagnostics = options?.diagnostics ?? createComparisonBuildDiagnostics();
  const builtRows: ComparisonTableRow[] = uniqueEntities.map((entity) => {
    const bound = boundSentences(
      entity,
      uniqueEntities,
      sources,
      options?.knownOtherCompanies ?? [],
      tallyInto(diagnostics.bindingRejections, entity.name),
    );
    diagnostics.boundCounts[entity.name] = bound.length;
    const catalogEntry = options?.catalog ? catalogEntryForCompany(options.catalog, entity.name) : undefined;
    const ctx: CellCheckContext = {
      genreTerms: options?.genreTerms ?? [],
      usedTexts,
      hasOfficialDomains: (entity.officialDomains?.length ?? 0) > 0,
      ...(catalogEntry ? { catalogEntry } : {}),
      entityForms: entityNameForms(entity),
    };
    // Verified catalog records are the PRIMARY source
    // (eighth design): when the caller appended the verified
    // source for this entity, its price/feature records fill
    // the cells before any live material is considered.
    const verifiedSourceId = `V-${entity.key}`;
    const hasVerifiedSource = sources.some((source) => source.id === verifiedSourceId);
    let price: { kind: ComparisonPriceKind; cell: ComparisonTableCell | null } | null = null;
    let feature: ComparisonTableCell | null = null;
    if (catalogEntry && hasVerifiedSource) {
      const record = catalogEntry.verifiedPrices[0];
      if (record) {
        const amounts = record.tiers ? record.tiers.map((tier) => tier.amount) : record.amount !== undefined ? [record.amount] : [];
        const fact: PriceFact = {
          kind: record.statement ? "statement" : "amount",
          ...(record.statement ? { statementText: record.statement } : {}),
          period: record.period,
          amountMin: amounts.length > 0 ? Math.min(...amounts) : null,
          amountMax: amounts.length > 0 ? Math.max(...amounts) : null,
          basis: record.basis,
          tax: record.tax,
          qualifierLabel: null,
          qualifierAmount: null,
          tiers: record.tiers ? record.tiers.map((tier) => ({ label: tier.label, amount: tier.amount })) : null,
          provenance: "official",
          bindingRule: "structural",
          bindingStrength: "verified",
          sourceId: verifiedSourceId,
          evidence: record.evidenceText,
        };
        const text = renderPriceFact(fact);
        price = { kind: record.statement ? "statement" : "amount", cell: { text, sourceId: verifiedSourceId, evidence: record.evidenceText, fact } };
        usedTexts.add(text);
      }
      if (catalogEntry.verifiedFeature) {
        feature = {
          text: catalogEntry.verifiedFeature.text,
          sourceId: verifiedSourceId,
          evidence: catalogEntry.verifiedFeature.evidenceText,
        };
        usedTexts.add(feature.text);
      }
    }
    if (!price) price = pickPriceCell(bound, ctx, tallyInto(diagnostics.priceRejections, entity.name));
    if (!feature) feature = pickFeatureCell(bound, ctx, tallyInto(diagnostics.featureRejections, entity.name));
    return { name: entity.name, priceKind: price.kind, price: price.cell, feature };
  });
  // Numeric collision (seventh design (e)): the same amount
  // band from the SAME source filling two companies' cells is
  // a mis-binding suspect — a comparison article that states
  // company B's band in a passage bound to company A by the
  // flattened rule alone. The stronger binding keeps the band
  // (sentence > structural > flattened; official provenance
  // breaks ties); the weaker cell is voided, never both kept.
  const ruleRank: Record<PriceFactBindingRule, number> = { sentence: 3, structural: 2, flattened: 1 };
  const provenanceRank: Record<PriceFactProvenance, number> = { official: 3, third_party_stated: 2, third_party_estimate: 1 };
  const collisionGroups = new Map<string, { row: ComparisonTableRow; fact: PriceFact }[]>();
  for (const row of builtRows) {
    const fact = row.price?.fact;
    if (!fact || fact.amountMin === null || fact.tiers) continue;
    const key = `${fact.sourceId}|${fact.amountMin}|${fact.amountMax ?? ""}`;
    const group = collisionGroups.get(key) ?? [];
    group.push({ row, fact });
    collisionGroups.set(key, group);
  }
  for (const group of collisionGroups.values()) {
    if (group.length < 2) continue;
    const ranked = [...group].sort((a, b) =>
      ruleRank[b.fact.bindingRule] - ruleRank[a.fact.bindingRule]
      || provenanceRank[b.fact.provenance] - provenanceRank[a.fact.provenance]);
    for (const loser of ranked.slice(1)) {
      loser.row.price = null;
      loser.row.priceKind = "none";
      tallyInto(diagnostics.priceRejections, loser.row.name)("collision");
    }
  }
  // Missing reasons + stage outcomes (eighth design): every
  // unfilled cell states why, from the build's own tallies —
  // a price voided as another product's is PRICE_REJECTED_
  // OTHER_PRODUCT, a company no unit bound to is
  // SOURCE_MISSING, a feature lost to fragment-shaped
  // candidates is FRAGMENT_ONLY.
  for (const row of builtRows) {
    const boundCount = diagnostics.boundCounts[row.name] ?? 0;
    if (!row.price) {
      row.priceMissing = (diagnostics.priceRejections[row.name]?.["other-product"] ?? 0) > 0
        ? "PRICE_REJECTED_OTHER_PRODUCT"
        : boundCount === 0
          ? "SOURCE_MISSING"
          : "NO_PRICE_PUBLIC";
    }
    if (!row.feature) {
      const featureRejections = diagnostics.featureRejections[row.name] ?? {};
      const fragmentish = (featureRejections["feature-fragment"] ?? 0)
        + (featureRejections["heading-unit"] ?? 0)
        + (featureRejections["price-table-debris"] ?? 0)
        + (featureRejections["overview-block"] ?? 0);
      row.featureMissing = boundCount === 0
        ? "SOURCE_MISSING"
        : fragmentish > 0
          ? "FRAGMENT_ONLY"
          : "NO_FEATURE_PUBLIC";
    }
    diagnostics.cellOutcomes[row.name] = {
      price: row.price ? row.priceKind : (row.priceMissing ?? "NO_PRICE_PUBLIC"),
      feature: row.feature ? "ok" : (row.featureMissing ?? "NO_FEATURE_PUBLIC"),
    };
  }
  diagnostics.stageCounts = {
    sources: sources.length,
    entities: uniqueEntities.length,
    boundTotal: Object.values(diagnostics.boundCounts).reduce((total, count) => total + count, 0),
    valuedCells: builtRows.reduce((total, row) => total + (row.price ? 1 : 0) + (row.feature ? 1 : 0), 0),
  };
  return builtRows;
}

/**
 * The synthetic sources carrying the catalog's verified
 * records (eighth design). Callers append these to the pool
 * sources before building, with ids `V-<entity key>`; the
 * builder fills cells from them first, and the renderer cites
 * them like any other source. The excerpt is the records'
 * verbatim evidence, so the delivery gate's verbatim chain
 * holds by construction.
 */
export function verifiedComparisonSources(
  entities: readonly { name: string; key: string }[],
  catalog: readonly ComparisonServiceCatalogEntry[] | undefined,
): ComparisonTableSource[] {
  if (!catalog) return [];
  const out: ComparisonTableSource[] = [];
  for (const entity of entities) {
    const entry = catalogEntryForCompany(catalog, entity.name);
    if (!entry) continue;
    const priceRecord = entry.verifiedPrices[0];
    const featureRecord = entry.verifiedFeature;
    if (!priceRecord && !featureRecord) continue;
    const excerptParts: string[] = [];
    if (priceRecord) excerptParts.push(priceRecord.evidenceText);
    if (featureRecord) excerptParts.push(featureRecord.evidenceText);
    out.push({
      id: `V-${entity.key}`,
      title: priceRecord?.sourceTitle ?? featureRecord?.sourceTitle ?? entry.serviceName,
      url: priceRecord?.sourceUrl ?? featureRecord?.sourceUrl ?? "",
      excerpt: excerptParts.join(" "),
    });
  }
  return out;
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
      const shapeText = row.price.text.replace(/(（(?:税込|税別|税抜|第三者記事の目安|参考値)）)+$/, "");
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
    if (row.feature && (!FEATURE_CUE_PATTERN.test(row.feature.text) || isPricingTableDebris(row.feature.text) || !featureCellShapeOk(row.feature.text) || isFeatureFragment(row.feature.text, [row.name]))) {
      return { ok: false, reason: "cell-shape-failed" };
    }
    for (const cell of [row.price, row.feature]) {
      if (!cell) continue;
      const cited = canonicalId(cell.sourceId);
      citedIds.add(cited);
      const source = byId.get(cited);
      if (!source) return { ok: false, reason: "unknown-cited-source" };
      if (!validateComparisonCell(
        cell.evidence ? { text: cell.evidence, sourceId: cell.sourceId } : cell,
        `${source.title} ${source.excerpt}`,
      )) {
        return { ok: false, reason: "verbatim-failed" };
      }
    }
  }
  if (citedIds.size === 0) return { ok: false, reason: "no-cited-sources" };
  if (!confirmedFact) return { ok: false, reason: "no-confirmed-fact" };
  return { ok: true, reason: "ok" };
}

export interface ComparisonVoidedCell {
  name: string;
  cell: "price" | "feature";
  problem: "cell-shape-failed" | "verbatim-failed" | "unknown-cited-source";
}

/**
 * Cell-level delivery sanitation (eighth design, production
 * log confirmation 2026-12-09): the re-measurement-8 log
 * showed five tables dropped WHOLE because ONE cell failed
 * the gate's shape revalidation — the rows had formed. The
 * unit of success is the cell, so a cell that fails the same
 * checks the gate applies is voided in place (its row keeps
 * the honest missing-reason statement) instead of taking the
 * whole table down. The gate then judges what remains: it
 * still fails the delivery when nothing at all is confirmed,
 * a company repeats, or a surviving cell is somehow invalid.
 */
export function sanitizeComparisonRowsForDelivery(
  rows: readonly ComparisonTableRow[],
  sources: readonly ComparisonTableSource[],
): { rows: ComparisonTableRow[]; voided: ComparisonVoidedCell[] } {
  const byId = new Map(sources.map((source) => [source.id, source]));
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
  const voided: ComparisonVoidedCell[] = [];
  const sanitized = rows.map((row) => {
    const next: ComparisonTableRow = { ...row };
    const checkCell = (
      cell: ComparisonTableCell,
      kind: "price" | "feature",
    ): "cell-shape-failed" | "verbatim-failed" | "unknown-cited-source" | null => {
      if (kind === "price") {
        const shapeText = cell.text.replace(/(（(?:税込|税別|税抜|第三者記事の目安|参考値)）)+$/, "");
        if (!priceCellMatchesKind(next.priceKind, shapeText) || isPricingTableDebris(shapeText)) {
          return "cell-shape-failed";
        }
      } else if (
        !FEATURE_CUE_PATTERN.test(cell.text)
        || isPricingTableDebris(cell.text)
        || !featureCellShapeOk(cell.text)
        || isFeatureFragment(cell.text, [row.name])
      ) {
        return "cell-shape-failed";
      }
      const source = byId.get(canonical.get(cell.sourceId) ?? cell.sourceId);
      if (!source) return "unknown-cited-source";
      if (!validateComparisonCell(
        cell.evidence ? { text: cell.evidence, sourceId: cell.sourceId } : cell,
        `${source.title} ${source.excerpt}`,
      )) {
        return "verbatim-failed";
      }
      return null;
    };
    if (next.price && next.priceKind !== "none") {
      const problem = checkCell(next.price, "price");
      if (problem) {
        voided.push({ name: row.name, cell: "price", problem });
        next.price = null;
        next.priceKind = "none";
        next.priceMissing = next.priceMissing ?? "NO_PRICE_PUBLIC";
      }
    }
    if (next.feature) {
      const problem = checkCell(next.feature, "feature");
      if (problem) {
        voided.push({ name: row.name, cell: "feature", problem });
        next.feature = null;
        next.featureMissing = next.featureMissing
          ?? (problem === "cell-shape-failed" ? "FRAGMENT_ONLY" : "NO_FEATURE_PUBLIC");
      }
    }
    return next;
  });
  return { rows: sanitized, voided };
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
  // Eighth design (partial success): a missing cell states
  // its reason in the cell, and the notes below the table say
  // per company what could not be confirmed and why. A row is
  // no longer dropped for one missing cell.
  const priceCellText = (row: ComparisonTableRow): string => {
    if (row.price) return cellText(row.price, NO_PRICE_STATEMENT);
    if (language === "en") return "Not confirmed";
    switch (row.priceMissing) {
      case "PRICE_REJECTED_OTHER_PRODUCT": return "未確認（取得できた価格は別の商品のもの）";
      case "SOURCE_MISSING": return "未確認（出典を取得できず）";
      default: return NO_PRICE_STATEMENT;
    }
  };
  const featureCellText = (row: ComparisonTableRow): string => {
    if (row.feature) return cellText(row.feature, NO_FEATURE_STATEMENT);
    if (language === "en") return "Not confirmed";
    switch (row.featureMissing) {
      case "FRAGMENT_ONLY": return "未確認（見出し等の断片のみ）";
      case "SOURCE_MISSING": return "未確認（出典を取得できず）";
      default: return NO_FEATURE_STATEMENT;
    }
  };
  const missingReasonText = (kind: "price" | "feature", reason: ComparisonCellMissingReason | undefined): string => {
    switch (reason) {
      case "PRICE_REJECTED_OTHER_PRODUCT": return "取得できた価格は別の商品・サービスのものだったため、料金は採用しませんでした";
      case "FRAGMENT_ONLY": return "特徴は見出し等の断片しか取得できませんでした";
      case "SOURCE_MISSING": return "出典を取得できませんでした";
      case "NO_FEATURE_PUBLIC": return "特徴の記載がある出典を取得できませんでした";
      default: return kind === "price" ? "料金の記載がある出典を取得できませんでした" : "特徴の記載がある出典を取得できませんでした";
    }
  };
  const rowNotes: string[] = [];
  for (const row of rows) {
    if (!row.price && !row.feature && row.priceMissing === "SOURCE_MISSING" && row.featureMissing === "SOURCE_MISSING") {
      rowNotes.push(language === "en"
        ? `${row.name}: no source could be retrieved, so neither its fee nor its features could be confirmed.`
        : `なお、${row.name}については、出典を取得できなかったため、料金・特徴のいずれも確認できませんでした。`);
      continue;
    }
    if (!row.price) {
      rowNotes.push(language === "en"
        ? `${row.name}: its fee could not be confirmed — ${row.priceMissing ?? "NO_PRICE_PUBLIC"}.`
        : `なお、${row.name}の料金は確認できませんでした（${missingReasonText("price", row.priceMissing)}）。`);
    }
    if (!row.feature) {
      rowNotes.push(language === "en"
        ? `${row.name}: its features could not be confirmed — ${row.featureMissing ?? "NO_FEATURE_PUBLIC"}.`
        : `なお、${row.name}の特徴は確認できませんでした（${missingReasonText("feature", row.featureMissing)}）。`);
    }
  }
  // Excluded companies are named with their reason (second
  // design §3): the reader learns who is missing and why,
  // instead of meeting a placeholder cell.
  const exclusionNotes = (exclusions ?? []).map((exclusion) =>
    language === "en"
      ? `${exclusion.name} is not included: no source statement grounding its ${exclusion.reason === "fee" ? "fee" : "features"} could be retrieved.`
      : `なお、${exclusion.name}については、${exclusion.reason === "fee" ? "料金" : "特徴"}の根拠となる出典の記述が取得できなかったため、この比較には含めていません。`);
  const allNotes = [...rowNotes, ...exclusionNotes];
  const exclusionBlock = allNotes.length > 0 ? `\n\n${allNotes.join("\n")}` : "";
  if (language === "en") {
    const lines = rows.map((row) =>
      `| ${row.name} | ${priceCellText(row)} | ${featureCellText(row)} |`);
    const sourceList = sources
    .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
    .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
    .join("\n\n");
    return `Here is the comparison built from the retrieved sources.\n\n| Company | Fee | Features |\n| --- | --- | --- |\n${lines.join("\n")}${exclusionBlock}\n\nFees and features are mechanically excerpted from the sources; please check each company's official information for the latest terms.\n\n## Sources\n\n${sourceList}`;
  }
  const lines = rows.map((row) =>
    `| ${row.name} | ${priceCellText(row)} | ${featureCellText(row)} |`);
  const sourceList = sources
  .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
  .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
  .join("\n\n");
  return `取得した出典の記述から、料金と特徴を比較します。\n\n| 会社 | 料金 | 特徴 |\n| --- | --- | --- |\n${lines.join("\n")}${exclusionBlock}\n\n料金・特徴は出典の記述を機械的に抜き出したものです。金額は出典の記載時点のもので、最新の条件は各社の公式情報をご確認ください。\n\n## 出典\n\n${sourceList}`;
}

/**
 * The Level-4 annotation (eighth design): when no cell could
 * be confirmed at all and the answer falls back to the source
 * list, the fallback must still say WHICH stage failed for
 * each company — a bare source list hides whether retrieval,
 * binding, or part formation failed.
 */
export function renderComparisonFailureNote(
  rows: readonly ComparisonTableRow[],
  language: "ja" | "en",
): string {
  if (rows.length === 0) return "";
  const lines = rows.map((row) => {
    if (language === "en") {
      return `- ${row.name}: fee — ${row.priceMissing ?? "NO_PRICE_PUBLIC"}; features — ${row.featureMissing ?? "NO_FEATURE_PUBLIC"}`;
    }
    const priceText = row.priceMissing === "SOURCE_MISSING" ? "出典を取得できず"
      : row.priceMissing === "PRICE_REJECTED_OTHER_PRODUCT" ? "取得できた価格が別の商品のものだったため不採用"
      : "料金の記載を取得できず";
    const featureText = row.featureMissing === "SOURCE_MISSING" ? "出典を取得できず"
      : row.featureMissing === "FRAGMENT_ONLY" ? "見出し等の断片しか取得できず"
      : "特徴の記載を取得できず";
    return `- ${row.name}：料金は${priceText}、特徴は${featureText}ため、確認できませんでした`;
  });
  return language === "en"
    ? `A comparison table could not be built. What failed, per company:\n${lines.join("\n")}`
    : `なお、比較表は作成できませんでした。会社ごとに確認できなかった理由は次のとおりです。\n${lines.join("\n")}`;
}

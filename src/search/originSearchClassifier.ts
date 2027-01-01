/**
* Rule-based question classification for search grounding (design doc
* SEARCH_GROUNDING_DESIGN_2026-11-07 §2.2, freshness requirements §1.3).
*
* Classification is local and free: no model call is made here. The model-based
* classification fallback from §2.2 is intentionally not implemented; ambiguous
* freshness questions fall to `fresh_general` (the most permissive freshness
* class) so the verification gate, not the classifier, decides whether an
* answer may be grounded.
*/

import { parseOriginDeterministicDateQuestion } from "./originDeterministicDateAnswer.js";
import { parseOriginDeterministicCalculationQuestion } from "./originDeterministicCalculationAnswer.js";
import { parseOriginDeterministicNumericQuestion } from "./originDeterministicNumericAnswer.js";
import { parseOriginDeterministicFinanceProbabilityQuestion } from "./originDeterministicFinanceProbabilityAnswer.js";
import { parseOriginDeterministicDateArithmeticQuestion } from "./originDeterministicDateArithmetic.js";
import { resolveOriginStableFactAnswer, resolveOriginStableFactTableMode } from "./originStableFacts.js";
import { extractNamedComparisonEntities } from "./originComparisonDiscovery.js";
import { comparisonRegistryLookup } from "./originComparisonRegistry.js";

export type OriginSearchQuestionType =
| "weather"
| "news"
| "market"
| "price_spec"
| "policy"
| "fresh_general"
| "stable"
| "comparison"
| "no_search";

export interface OriginSearchFreshnessRequirement {
/** Maximum accepted source age in ms; null means no freshness limit (stable facts). */
maxSourceAgeMs: number | null;
/**
* When true, a source without a parseable publication date can never ground
* the answer (news / market). When false, undated sources may be kept under
* the per-type rules of the grounding gate.
*/
strictPublicationDate: boolean;
tavilyTopic: "general" | "news";
tavilyTimeRange: "day" | "week" | "month" | "year" | null;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS: Readonly<
Record<Exclude<OriginSearchQuestionType, "no_search">, OriginSearchFreshnessRequirement>
> = {
// §1.3: weather is "now" data served by a dedicated API; the window only
// bounds how old a retrieved forecast packet may be.
weather: { maxSourceAgeMs: 6 * HOUR_MS, strictPublicationDate: false, tavilyTopic: "general", tavilyTimeRange: null},
// §1.3: breaking news must be hours to a few days old.
news: { maxSourceAgeMs: 3 * DAY_MS, strictPublicationDate: true, tavilyTopic: "news", tavilyTimeRange: "week"},
// §1.3: market data is minutes-to-hours; the search route uses time_range=day.
market: { maxSourceAgeMs: 1 * DAY_MS, strictPublicationDate: true, tavilyTopic: "general", tavilyTimeRange: "day"},
// §1.3: prices / specs / release dates may be days to a few weeks old.
price_spec: { maxSourceAgeMs: 28 * DAY_MS, strictPublicationDate: false, tavilyTopic: "general", tavilyTimeRange: "month"},
// §1.3: policy / fee / legal changes may be weeks to a few months old.
policy: { maxSourceAgeMs: 180 * DAY_MS, strictPublicationDate: false, tavilyTopic: "general", tavilyTimeRange: "year"},
// §1.3 + owner instruction: general "latest information" is capped at 1 year.
fresh_general: { maxSourceAgeMs: 365 * DAY_MS, strictPublicationDate: false, tavilyTopic: "general", tavilyTimeRange: "year"},
// §1.3: stable facts have no freshness limit; authority matters instead.
stable: { maxSourceAgeMs: null, strictPublicationDate: false, tavilyTopic: "general", tavilyTimeRange: null},
// Comparison requests (register §100, Tavily migration 2026-12-06):
// the compared data — service fees and features, product specs,
// entity statistics — is standing data that changes on an
// occasional cadence, so it follows the owner's general rule for
// search-based answers (the most recent information, at most about
// a year old). Provider and reference pages are usually undated,
// so no strict publication date is required.
comparison: { maxSourceAgeMs: 365 * DAY_MS, strictPublicationDate: false, tavilyTopic: "general", tavilyTimeRange: "year"},
};

export interface OriginSearchClassification {
type: OriginSearchQuestionType;
freshness: OriginSearchFreshnessRequirement | null;
/** Minimized query that may be sent to external providers (never the raw text). */
query: string;
/** Extracted place name for the weather type. */
place?: string;
/** Extracted market instruments for the market type (symbols only, no user text). */
instruments?: OriginMarketInstrument[];
/** Identifier of the rule that fired, for tests and diagnostics. */
rule: string;
}

// The standalone 「今」 alternative (S-PR-1 vocabulary reinforcement) is
// fenced by a negative lookahead so discourse / idiom uses that assert no
// currency — 今さら (too late to ask now), 今いち (mediocre), 今や, 今回
// (this time, a discourse reference), 今から / 今すぐ / 今まで (the user's
// own immediate actions and spans) — do not read as freshness markers.
// 今いくつ・今月・今週・今の首相 etc. still match, as do the longer forms.
// The bare 「いま」 alternative is fenced the same way (routing
// calibration, 2026-11-16 measurement H-09): unfenced, it matched inside
// the polite verb endings います / いました / いません and turned plain
// arithmetic ("何人いますか") into a freshness demand. The idiom
// continuations いまさら / いまや / いまひとつ / いまにも assert no
// currency either and are fenced off with it.
const FRESHNESS_MARKER =
/(?:最新|現在|直近|最近|今日|今の|今(?![さ]|いち|や|回|後|のち|から|すぐ|まで|にも)|現時点|今年|いま(?![すしせさやひ]|にも)|アップデート|バージョンアップ|発売予定|リリース予定|登場予定|今後|これから)/;
const CONCEPT_MARKER =
/(?:とは|って何|の意味|意味を|定義|歴史|由来|仕組み|読み方|誰が作|いつ作られ|いつからある)/;
// Physical attributes of a named entity (DR-P30, register §40):
// quantities that change only by a rare official re-measurement,
// never with the passage of time. Time-dependent attributes are
// deliberately absent — 人口 (estimates), 価格・料金 (prices),
// 気温 (weather), 件数・売上 (counts) belong to their own signals.
const STABLE_PHYSICAL_ATTRIBUTE =
/(?:標高|全長|長さ|面積|高さ|深さ|水深|重さ|直径|周長)/;

/**
 * The stable-physical-attribute shape as a standalone predicate
 * (DR-P36, register §48): the same condition the classifier's
 * "stable-physical-attribute" rule applies, exported so the
 * response policy can promote exactly this shape from stable to
 * the grounded path (see requiresOriginCurrentInformation). The
 * classifier rule and this predicate share the constants above, so
 * the two can never drift apart: a question this predicate matches
 * is precisely one the classifier sends to stable by that rule
 * (every time-dependent category is classified before it).
 */
export function matchesOriginStablePhysicalAttributeQuestion(message: string): boolean {
  const text = (message ?? "").normalize("NFKC").trim();
  return FRESHNESS_MARKER.test(text)
    && /(?:現在|最新)/.test(text)
    && STABLE_PHYSICAL_ATTRIBUTE.test(text);
}

/* ------------------------------------------------------------------ */
/* Comparison requests (register §100, Tavily migration 2026-12-06)    */
/* ------------------------------------------------------------------ */

const COMPARISON_CUE = /(?:比較|比べ|対比|違い)/;
// Data attributes a comparison can be over: the coverage lexicon's
// fee / figure nouns plus the qualitative ones (特徴・プラン・機能)
// a service comparison is made of. Kept in step with
// COVERAGE_ATTRIBUTE_TERMS in originSearchGrounding, which drives
// the per-entity coverage retry on the grounded side.
const COMPARISON_ATTRIBUTE =
  /(?:料金|価格|費用|特徴|特長|プラン|機能|スペック|内容|人口|面積|売上|予算|件数|月額|年額)/;
const COMPARISON_TABLE_REQUEST = /(?:比較表|表で|表に|一覧)/;
// Choice-question forms (register §100, sixth design
// 2026-12-09, defect 3): "どっちがお得？" / "Aより高い？" /
// "Bの方が安い" carry the comparison intent without any cue
// word. They count ONLY alongside a named entity or a
// registry hit (adjudicated scope (c)) — the vocabulary is
// never widened on its own.
const COMPARISON_CHOICE =
  /(?:(?:どっち|どちら)(?:が|を|の方は?|か)?[^。\n]{0,12}?(?:お得|安い|安く|高い|高く|良い|いい|おすすめ|お勧め|優れ|便利|お手頃)|より(?:も)?[^。\n]{0,6}?(?:高い|安い|良い|優れ)|の方が[^。\n]{0,8}?(?:高い|安い|良い|優れ|お得))/;
// Choosing an EMPLOYER is not a service comparison: a career
// context with no comparison attribute blocks the choice
// shape ("転職するならどっちがいい？" asks where to work,
// not what a service costs).
const COMPARISON_CAREER_CONTEXT = /(?:転職|就職|入社|面接|就活)/;

const UNNAMED_COUNT_DIGITS: Readonly<Record<string, number>> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

function parseUnnamedEnumerationCount(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === "十") return 10;
  if (raw.length === 2 && raw.startsWith("十")) return 10 + (UNNAMED_COUNT_DIGITS[raw[1] ?? ""] ?? 0);
  if (raw.length === 2 && raw.endsWith("十")) return (UNNAMED_COUNT_DIGITS[raw[0] ?? ""] ?? 0) * 10;
  return UNNAMED_COUNT_DIGITS[raw] ?? null;
}

/**
 * An enumeration whose members the question does NOT name:
 * 「主要3社」「大手5行」「三大都市」. Returns the requested member
 * count (2–6, the same span the named-enumeration coverage accepts)
 * or null. The grounding layer's unnamed-enumeration coverage
 * (DR-P17 extension) keys on this same predicate, so the classifier
 * and the coverage assessment can never disagree about the shape.
 */
/** One character of an unnamed-enumeration count: an ASCII digit
 * or a kanji numeral (the count alphabet of parseUnnamedEnumerationCount). */
function isUnnamedEnumerationCountChar(char: string): boolean {
  return /[\d一二三四五六七八九十]/.test(char);
}

/**
 * The longest single-kind suffix of a digit-or-kanji-numeral run.
 * The 「N大」 regex's alternation tries digits first at each start
 * position, so a mixed run yields its longest single-kind suffix:
 * 「3三」→「三」, 「二1」→「1」. A single-kind run is its own suffix.
 */
function longestSingleKindCountSuffix(run: string): string {
  const last = run[run.length - 1] ?? "";
  const digitKind = /\d/.test(last);
  let start = run.length - 1;
  while (start > 0 && /\d/.test(run[start - 1] ?? "") === digitKind) start -= 1;
  return run.slice(start);
}

export function extractOriginUnnamedEnumeration(message: string): { count: number } | null {
  const text = (message ?? "").normalize("NFKC");
  const usable = (count: number | null): { count: number } | null =>
    count !== null && count >= 2 && count <= 6 ? { count } : null;
  for (const match of text.matchAll(/(?:主要|大手|上位|代表的)な?\s*(\d+|[一二三四五六七八九十]+)\s*(?:社|つ|件|サービス|製品|店舗|都市|国|校|行|メーカー|ブランド)/g)) {
    const found = usable(parseUnnamedEnumerationCount(match[1] ?? ""));
    if (found) return found;
  }
  // The 「N大」 shape （三大都市， 五大陸）: scanned by hand, not by
  // regex. The flagged pattern /(\d+|[一二三四五六七八九十]+)大(?=[\p{L}\p{N}])/gu
  // is polynomial-redos (CodeQL #993, register §100 follow-up): on a
  // long digit or numeral run before 大 the alternation backtracks
  // over every split. The scan below is linear — each 大 is visited
  // once, and the number is the longest single-kind suffix of the
  // digit-or-numeral run immediately before it, which is exactly
  // what the regex's greedy alternation matched at the earliest
  // start position (digits first, then kanji numerals). Invalid
  // counts (outside 2–6) and a failed lookahead keep scanning,
  // exactly as the matchAll loop did.
  for (let from = 0; ; ) {
    const da = text.indexOf("大", from);
    if (da < 0) break;
    from = da + 1;
    const afterCodePoint = text.codePointAt(da + 1);
    if (afterCodePoint === undefined || !/[\p{L}\p{N}]/u.test(String.fromCodePoint(afterCodePoint))) continue;
    let start = da;
    while (start > 0 && isUnnamedEnumerationCountChar(text[start - 1] ?? "")) start -= 1;
    const run = text.slice(start, da);
    if (run.length === 0) continue;
    const found = usable(parseUnnamedEnumerationCount(longestSingleKindCountSuffix(run)));
    if (found) return found;
  }
  return null;
}

/**
 * A BARE count ("…を3社で比較して") with an explicit comparison
 * cue in the same message. extractOriginUnnamedEnumeration
 * requires a qualifier （大手／主要／上位） or the 「N大」 shape,
 * so the classifier read this shape as a comparison while the
 * grounding's arming condition — which re-uses only the
 * qualified extractor — did not, and the question landed on
 * quoted excerpts with no table (register §100, X3, rounds
 * 7–8). The comparison cue is what licenses the bare count:
 * without it, a bare "3社" is ordinary prose ("3社から見積も
 * りを取った") and this returns null.
 */
export function extractBareComparisonEnumeration(message: string): { count: number } | null {
  const text = (message ?? "").normalize("NFKC");
  if (!/(比較|比べ)/.test(text)) return null;
  const usable = (count: number | null): { count: number } | null =>
    count !== null && count >= 2 && count <= 6 ? { count } : null;
  for (const match of text.matchAll(/(?:^|[^\d一二三四五六七八九十])(\d+|[一二三四五六七八九十]+)\s*(?:社|つ|件|サービス)/g)) {
    const found = usable(parseUnnamedEnumerationCount(match[1] ?? ""));
    if (found) return found;
  }
  return null;
}

function hasComparisonEnumerationShape(text: string): boolean {
  if (extractOriginUnnamedEnumeration(text)) return true;
  // A parenthesised member list: （東京・大阪・名古屋） / （A、B、C）.
  if (/[（(][^（）()]{2,60}[、・][^（）()]{0,60}[）)]/.test(text)) return true;
  // A ・-joined run of short names (ベネフィット・ワン・リロクラブ).
  if (/[\p{L}\p{N}]{1,10}(?:・[\p{L}\p{N}]{1,10}){1,5}/u.test(text)) return true;
  return false;
}

/**
 * The comparison-request shape the classifier's "comparison-request"
 * rule fires on: a comparison cue （比較・比べ・対比・違い） together
 * with a data attribute, a table request, or an enumeration shape.
 * A bare conceptual difference has none of the three companions and
 * is deliberately not a comparison request.
 */
export function isOriginComparisonRequest(message: string): boolean {
  const text = (message ?? "").normalize("NFKC").trim();
  if (!text) return false;
  const hasAttribute = COMPARISON_ATTRIBUTE.test(text);
  const hasTableRequest = COMPARISON_TABLE_REQUEST.test(text);
  if (COMPARISON_CUE.test(text)) {
    // Sixth design (b): a registry reverse hit (the text
    // names a registered company or service) is a companion
    // in its own right — "ベネワンとリロクラブを比較して"
    // has the cue and the companies but no attribute, table
    // request or enumeration shape. The conceptual-difference
    // exclusion is untouched: 資本主義と共産主義の違い names
    // no registered company.
    return hasAttribute
      || hasTableRequest
      || hasComparisonEnumerationShape(text)
      || comparisonRegistryLookup(text) !== null;
  }
  // Cue-less admissions (sixth design, defect 3): the two
  // production paraphrases carried every companion and were
  // blocked by the cue alone, falling to the ungrounded
  // generative route. Each admitted shape stays narrow.
  const named = extractNamedComparisonEntities(text);
  // (a) Attribute + table request + two or more named
  // entities: "イーウェルとJTBベネフィットの特徴を教えて、
  // 表にして".
  if (hasAttribute && hasTableRequest && named.length >= 2) return true;
  // (c) A choice question over named entities or a
  // registered genre: "ベネフィット・ワンとリロクラブ、
  // どっちがお得？" — blocked when the choice is about an
  // employer and no comparison attribute is in play.
  if (COMPARISON_CHOICE.test(text)
    && (named.length >= 2 || comparisonRegistryLookup(text) !== null)
    && (hasAttribute || !COMPARISON_CAREER_CONTEXT.test(text))) {
    return true;
  }
  return false;
}

// Superlative name questions (DR-P42, register §57; slice (c),
// register §65; systematic phrasing coverage §72(b), 2026-12-04):
// the question asks for the NAME of the top-ranked
// geographic feature — the shape the direct path answered with a
// fabricated name in production (D-03: 「日本で一番長い川はどこ
// ですか？」 → the nonexistent 信州川, with correct values around
// it). The category noun (the feature kind) is what the name
// verification keys on, so the predicate returns it.
const SUPERLATIVE_NAME_CATEGORY =
  /(川|山|湖|島|城|滝|橋|ダム|半島|岬|渓谷|砂漠|氷河)/;
const SUPERLATIVE_NAME_MARKER =
  /(?:日本一|日本で一番|日本で最も|世界一|世界で一番|世界で最も|国内最大|国内最長|最大の|最長の|最も(?:長い|高い|大きい|深い|広い|古い))/;
const SUPERLATIVE_NAME_IDENTITY_ASK =
  /(?:どこですか|何ですか|なんですか|何という|なんという|名前は|名称は|何と呼ば|なんと呼ば|名前を教え|名称を教え|名前を聞かせ|名前が知りたい|名前を知りたい|その名は|名前はなに|名称はなに)/;
// Register §116 observation (2026-12-13, production): the bare
// 「…湖は？」 identity form and the ranking-request form
// (「面積の大きい順に教えてください」) carried neither identity
// ask above, so 「日本で一番大きい湖は？面積の大きい順に教えて
// ください。」 fell through to the direct path, which fabricated
// the ranking (a nonexistent lake, a missing サロマ湖). A bare
// category＋は？ is the same identity ask with the question word
// dropped, and a ranking request over a superlative category
// asks for ordered proper nouns — the same fabrication surface,
// multiplied. Both forms therefore count as identity asks here,
// which routes them through classification (stable /
// superlative-name), the response-policy promotion, the
// retrieval variants and name verification exactly like the
// explicit name asks. Measure asks still carry neither form
// (「…の長さは何kmですか」) and stay on the value path, as does
// the location ask (「…はどこにありますか」 — は is not followed
// by ？).
const SUPERLATIVE_NAME_BARE_IDENTITY_ASK = new RegExp(
  `${SUPERLATIVE_NAME_CATEGORY.source}は[？?]`,
);
const SUPERLATIVE_NAME_RANKING_ASK =
  /(?:大きい順|小さい順|長い順|短い順|高い順|低い順|深い順|浅い順|広い順|狭い順|古い順|新しい順|面積順|長さ順|高さ順|順に|順番|ランキング|順位)/;

// Ranking-only requests (the §116 residual): the same ordered-
// proper-noun ask WITHOUT a superlative marker — 「日本の湖を
// 面積の大きい順に教えて」「日本の山を高い順に教えて」. Measured
// 2026-12-31, every such shape classified no_search/default, so
// the direct path could fabricate the whole ranking exactly as
// in §116. The shape is a conjunction, never a bare 順:
//   - a GENERIC category noun: the category is the head noun
//     (preceded by の／な or a boundary, followed by a particle),
//     so a proper name that merely ends in the category kanji
//     (琵琶湖・富士山・信濃川) and a supplied member list built
//     from such names do not match;
//   - a measurable ranking ask: a size/age adjective or a
//     physical attribute tied to 順／ランキング／順位, a bare
//     ランキング／順位 over the generic category, or トップN／
//     上位N. A bare 順に／順番 (手順を順番に, 思いつく順に) is
//     deliberately not enough on its own.
// Vetoes keep the direct answers that are correct without a
// source: creative / fictional / subjective sets (架空の湖,
// 私の好きな湖, 人気ランキング), how-to and code requests
// (並べる方法, プログラム), definitions (ランキングとは), and a
// supplied value list after a colon (…：琵琶湖670、霞ヶ浦220),
// whose sorting is arithmetic over given numbers. Sorting
// supplied numbers or words carries no generic category noun
// and never reaches this predicate at all.
const RANKING_ONLY_CATEGORY =
  /(?:^|[のなにとはやも、。「『\s])(河川|湖沼|川|山|湖|島|城|滝|橋|ダム|半島|岬|渓谷|砂漠|氷河)々?(?=[ををはがでの、。」』\s]|ランキング|トップ|上位|順位|$)/;
const RANKING_ONLY_ATTRIBUTE =
  /(流域面積|面積|長さ|全長|高さ|標高|深さ|水深|落差|幅|大きさ|古さ)/;
const RANKING_ONLY_ADJECTIVE =
  /(大きい|小さい|高い|低い|長い|短い|深い|浅い|広い|狭い|古い|新しい)/;
const RANKING_ONLY_ASK = new RegExp(
  `(?:${RANKING_ONLY_ADJECTIVE.source}(?:順|方から|ものから)`
  + `|${RANKING_ONLY_ATTRIBUTE.source}の?(?:順|ランキング|順位|降順|昇順)`
  + `|ランキング|順位|(?:トップ|上位)\\s*\\d|降順|昇順`
  // A lexical order over an unnamed member set still asks the
  // model to enumerate the proper nouns (日本の湖を五十音順に).
  + `|五十音順|あいうえお順|アルファベット順|名前の順|名称の順)`,
);
const RANKING_ONLY_VETO =
  /(?:架空|想像|創作|物語の中|小説の中|ゲームの中|私の|僕の|自分の|我が家|好きな|おすすめ|お勧め|人気(?:の)?(?:順|ランキング)|思いつく順|適当な順|方法|やり方|付け方|並べ方|プログラム|コード|関数|アルゴリズム|ソート|描いて|イラスト|絵を描|とは|の意味|定義を|仕組みを|翻訳して|英訳|和訳)/;
/**
 * A supplied value list after a colon (…：琵琶湖670、霞ヶ浦220):
 * a digit, a list separator after it, and another digit after
 * that, all in the colon's sentence. Scanned with indexOf, not
 * a multi-segment regex, so the check stays linear on long
 * input (the CodeQL polynomial-redos discipline used above).
 */
function hasRankingOnlySuppliedValueList(text: string): boolean {
  const colons = [text.indexOf(":"), text.indexOf("：")].filter((index) => index >= 0);
  if (colons.length === 0) return false;
  const colon = Math.min(...colons);
  const rest = text.slice(colon + 1).split(/[。\n]/)[0] ?? "";
  const firstDigit = rest.search(/\d/);
  if (firstDigit < 0) return false;
  const separator = rest.slice(firstDigit).search(/[、,]/);
  if (separator < 0) return false;
  return /\d/.test(rest.slice(firstDigit + separator));
}

/**
 * The feature category a ranking-only request asks to order
 * (湖 for 「日本の湖を面積の大きい順に教えて」), or null when
 * the request is not that shape. 河川／湖沼 normalize to the
 * category their member names end in (川／湖), which is what
 * name verification keys on.
 */
export function originRankingOnlyNameCategory(message: string): string | null {
  const text = (message ?? "").normalize("NFKC").trim();
  if (!text) return null;
  if (RANKING_ONLY_VETO.test(text)) return null;
  if (hasRankingOnlySuppliedValueList(text)) return null;
  // A lexical sort of a supplied member list (…五十音順に並べて
  // ：琵琶湖、霞ヶ浦) is deterministic; only the unnamed-set
  // lexical enumeration above needs a source.
  if (
    /(?:五十音順|あいうえお順|アルファベット順|名前の順|名称の順)/.test(text)
    && /[:：]\s*[^\s、。\n]{1,24}[、,]/.test(text)
  ) return null;
  if (!RANKING_ONLY_ASK.test(text)) return null;
  const match = RANKING_ONLY_CATEGORY.exec(text);
  if (!match) return null;
  if (match[1] === "河川") return "川";
  if (match[1] === "湖沼") return "湖";
  return match[1];
}

/**
 * The feature category a superlative name question asks about
 * (川 for 「日本で一番長い川はどこですか？」), or null when the
 * question is not that shape. Asking for the feature's MEASURE
 * (「…の長さは何kmですか」) is not an identity ask and returns
 * null — that shape belongs to the value path. A ranking-only
 * request (no superlative marker, see originRankingOnlyNameCategory)
 * returns its category here too: it asks for the same ordered
 * proper nouns, so classification, the response-policy
 * promotion, retrieval and name verification — which all key
 * on this predicate — treat both shapes alike.
 */
export function originSuperlativeNameCategory(message: string): string | null {
  const text = (message ?? "").normalize("NFKC").trim();
  if (SUPERLATIVE_NAME_MARKER.test(text)) {
    if (
      SUPERLATIVE_NAME_IDENTITY_ASK.test(text)
      || SUPERLATIVE_NAME_BARE_IDENTITY_ASK.test(text)
      || SUPERLATIVE_NAME_RANKING_ASK.test(text)
    ) {
      const match = SUPERLATIVE_NAME_CATEGORY.exec(text);
      if (match) return match[1];
    }
  }
  return originRankingOnlyNameCategory(text);
}

/**
 * The category of a superlative question WITHOUT the identity-ask
 * requirement (DR-P83, register §100): «世界で一番深い湖について
 * 教えて» names the same category as the name question, and the
 * legacy relevance screen needs the category as a matchable term
 * for both. The name-question gate above stays strict — it drives
 * routing and name verification — while this looser read only adds
 * search/matching terms, never a classification.
 */
export function originSuperlativeLooseCategory(message: string): string | null {
  const text = (message ?? "").normalize("NFKC").trim();
  if (!SUPERLATIVE_NAME_MARKER.test(text)) return null;
  const match = SUPERLATIVE_NAME_CATEGORY.exec(text);
  return match ? match[1] : null;
}

export function matchesOriginSuperlativeNameQuestion(message: string): boolean {
  return originSuperlativeNameCategory(message) !== null;
}

/**
 * Retrieval phrasings for a superlative name question (DR-P81,
 * register §98): three search queries — the question's own
 * superlative phrase exactly as written, then the two spaced
 * phrasings 「最も＋形容詞の完全形」 and 「一番＋形容詞の完全形」,
 * each as [scope, phrase, category noun].
 *
 * Why three: the topic-term extractor truncates the adjective at
 * the hiragana boundary (「一番深い」 arrives as the run 一番深）,
 * and no single restored phrasing wins across questions in the
 * real Wikipedia ranking — measured 2026-12-05 against the live
 * REST search, 「世界 最も深い 湖」 surfaces バイカル湖 (3rd)
 * while 「世界 一番深い 湖」 does not, 「日本 一番長い 川」
 * surfaces 信濃川 (1st) while 「日本 最も長い 川」 does not, and
 * the unspaced phrase 「日本で一番長い川」 is the only form whose
 * snippet for 信濃川 quotes the lead sentence that states the
 * fact (the spaced forms return a tributary-list snippet that
 * the relevance screen cannot pass). The Wikipedia route runs
 * all three for this shape only and interleaves the rankings,
 * so the answer article enters the candidate pool with a usable
 * snippet whichever phrasing the ranking prefers. Any other
 * question — including a superlative question that asks for a
 * MEASURE (「…の長さは何kmですか」, not an identity ask) —
 * returns [] and keeps the single-query path.
 */
const SUPERLATIVE_RETRIEVAL_SCOPE =
  /(?:世界|日本|国内|アジア|欧州|ヨーロッパ|北米|南米|アフリカ|オセアニア)/g;
const SUPERLATIVE_RETRIEVAL_EXTREME = /(最大|最長)の/;
const SUPERLATIVE_RETRIEVAL_ABBREVIATED = /(世界|日本)一(?!番)/;

/**
 * Retrieval phrasings for a ranking-only request: the ranking
 * list article (日本の湖沼一覧 and its kin) is the source that
 * states the whole order, so the variants pair the scoped
 * category with the ranking criterion in the forms such a list
 * is titled and described by — 「日本の湖 面積 ランキング」,
 * 「日本 湖 面積順」, 「日本の湖 大きい順」. The scope is the
 * place named before の＋category (日本, 北海道, 長野県, …),
 * falling back to a known scope word anywhere in the request.
 */
function originRankingOnlyRetrievalQueries(text: string, category: string): string[] {
  const scoped = /([一-龠ァ-ヶー]{2,8})の(?:河川|湖沼|川|山|湖|島|城|滝|橋|ダム|半島|岬|渓谷|砂漠|氷河)/.exec(text);
  const knownScope = [...text.matchAll(SUPERLATIVE_RETRIEVAL_SCOPE)].pop()?.[0] ?? "";
  const scope = scoped?.[1] ?? knownScope;
  const attribute = RANKING_ONLY_ATTRIBUTE.exec(text)?.[1] ?? null;
  const adjective = new RegExp(
    `${RANKING_ONLY_ADJECTIVE.source}(?:順|方から|ものから)`,
  ).exec(text)?.[1] ?? null;
  const scopedCategory = scope ? `${scope}の${category}` : category;
  const spacedCategory = scope ? `${scope} ${category}` : category;
  const variants = attribute
    ? [
        `${scopedCategory} ${attribute} ランキング`,
        `${spacedCategory} ${attribute}順`,
        adjective ? `${scopedCategory} ${adjective}順` : `${scopedCategory} ランキング`,
      ]
    : adjective
      ? [
          `${scopedCategory} ${adjective}順`,
          `${spacedCategory} ${adjective}順`,
          `${scopedCategory} ランキング`,
        ]
      : [
          `${scopedCategory} ランキング`,
          `${spacedCategory} ランキング`,
          `${scopedCategory} 順位`,
        ];
  return [...new Set(variants)];
}

export function originSuperlativeRetrievalQueries(message: string): string[] {
  const category = originSuperlativeNameCategory(message);
  if (!category) return [];
  const text = (message ?? "").normalize("NFKC").trim();
  // Ranking-only shape: no superlative phrase to derive variants
  // from, so the ranking-list phrasings above take its place.
  if (
    !SUPERLATIVE_NAME_MARKER.test(text)
    && originRankingOnlyNameCategory(text) === category
  ) {
    return originRankingOnlyRetrievalQueries(text, category);
  }

  // Locate the superlative adverb. The abbreviated 一 form
  // (世界一・日本一) carries its scope inside the match.
  let adverbStart = -1;
  let adverbEnd = -1;
  let abbreviatedScope: string | null = null;
  let extreme: string | null = null;
  const extremeMatch = SUPERLATIVE_RETRIEVAL_EXTREME.exec(text);
  const ichibanIndex = text.indexOf("一番");
  const mottomoIndex = text.indexOf("最も");
  if (extremeMatch) {
    extreme = extremeMatch[1];
    adverbStart = extremeMatch.index;
    adverbEnd = extremeMatch.index + extremeMatch[0].length;
  } else if (ichibanIndex >= 0 && (mottomoIndex < 0 || ichibanIndex < mottomoIndex)) {
    adverbStart = ichibanIndex;
    adverbEnd = ichibanIndex + "一番".length;
  } else if (mottomoIndex >= 0) {
    adverbStart = mottomoIndex;
    adverbEnd = mottomoIndex + "最も".length;
  } else {
    const abbreviated = SUPERLATIVE_RETRIEVAL_ABBREVIATED.exec(text);
    if (!abbreviated) return [];
    abbreviatedScope = abbreviated[1];
    adverbStart = abbreviated.index;
    adverbEnd = abbreviated.index + abbreviated[0].length;
  }
  if (adverbEnd < 0) return [];

  // The head noun is the first category noun at or after the
  // adverb; the modifier is the adjective phrase in between.
  const rest = text.slice(adverbEnd);
  const headMatch = SUPERLATIVE_NAME_CATEGORY.exec(rest);
  if (!headMatch || headMatch[1] !== category) return [];
  const scope =
    abbreviatedScope ??
    [...text.slice(0, adverbEnd).matchAll(SUPERLATIVE_RETRIEVAL_SCOPE)].pop()?.[0] ??
    "";
  const joinQuery = (phrase: string): string =>
    [scope, phrase, category].filter((part) => part.length > 0).join(" ");
  // The question's own phrase, exactly as written, from the scope
  // (or the adverb when there is no scope) through the head noun.
  // Merged first: its snippets quote the lead sentences that state
  // the superlative fact, which is what the screen can pass.
  const phraseStart = scope ? text.lastIndexOf(scope, adverbStart) : adverbStart;
  const ownPhrase = text.slice(phraseStart, adverbEnd + headMatch.index + category.length);

  if (extreme) {
    const restored = extreme === "最大" ? "最も大きい" : "最も長い";
    return [ownPhrase, joinQuery(restored), joinQuery(`${extreme}の`)];
  }
  const modifier = rest
    .slice(0, headMatch.index)
    .replace(/^[でのにはと、,\s]+/, "")
    .replace(/の$/, "");
  if (modifier.length === 0 || modifier.length > 16) return [];
  if (!/(?:い|な)$/.test(modifier)) return [];
  const fullForm = modifier.replace(/(大き|小さ)な$/, "$1い");
  return [ownPhrase, joinQuery(`最も${fullForm}`), joinQuery(`一番${fullForm}`)];
}

// ---------------------------------------------------------------------
// Time attributes (register §64, slice (b); the fact ledger's
// timeAttribute). The freshness gate's window measures distance
// from today, which is the right discipline for VARIABLE facts
// and the wrong one for facts whose "latest" is the newest event
// of their kind: the most recent general election and a stock
// index's all-time high are settled facts whose sources are
// necessarily as old as the event itself (register §61,
// mechanism 2 — F-14 / G-05 both died as no-fresh-sources).
// The attribute classifies the QUESTION's temporal nature:
//
//   T1 stable facts (timeless; includes the stable physical
//      attributes and the superlative-name shape)
//   T2 historically settled facts (a past-pinned event, a
//      record value, the latest event of a kind)
//   T3 decided future facts (a future event whose deciding
//      facts — host, venue, schedule — are already published)
//   T4 variable facts (current values that move with time)
//   T5 forecasts / genuinely undecided outcomes
//
// The freshness gate applies in full to T4 (and T5 never reaches
// it as an answerable fact). For T1–T3 the grounding layer runs
// a newest-of-kind recovery when the gate empties the pool.
// ---------------------------------------------------------------------

export type OriginTimeAttribute = "T1" | "T2" | "T3" | "T4" | "T5" | "unknown";

const TIME_FORECAST_ASK =
  /(?:予想|予測|見通し)(?:では|は|を|して)|どうなる(?:か|の|と)|(?:来年|次回|翌年|今後|将来).{0,24}(?:優勝|勝者|勝敗|結果)/;
const TIME_DECIDED_FUTURE_MARKER = /(?:開催国|開催地|開催都市|会場|決定|決まって|日程)/;
const TIME_RECORD_MARKER = /(?:過去最高|史上最高|歴代最高|過去最安|史上最安|過去最低|史上初)/;

/**
 * The settled-record marker a question carries, if any (§71:
 * the freshness recovery's augment trigger reads it — a kept
 * pool in which no candidate even mentions the record the
 * question asks about does not hold the answer).
 */
export function originQuestionSettledMarker(message: string): string | null {
  const match = TIME_RECORD_MARKER.exec(message);
  return match ? match[0] : null;
}
const TIME_LATEST_EVENT_MARKER =
  /(?:直近の|前回の|最後の|最近の).{0,12}(?:選挙|総選挙|就任|開催|改選|大会|試合)/;
const TIME_FUTURE_RELATIVE_MARKER = /(?:次回|来年|翌年|次の大会)/;

export function classifyOriginTimeAttribute(
  message: string,
  questionType: OriginSearchQuestionType,
  nowMs: number = Date.now(),
): OriginTimeAttribute {
  const text = (message ?? "").normalize("NFKC").trim();
  if (questionType === "no_search") return "unknown";
  if (TIME_FORECAST_ASK.test(text)) return "T5";
  const currentYear = new Date(nowMs).getFullYear();
  const years = [...text.matchAll(/(?:19|20)\d{2}年/g)].map((match) =>
    Number(match[0].slice(0, 4)),
  );
  const hasFutureYear = years.some((year) => year > currentYear);
  const hasPastYear = years.some((year) => year < currentYear);
  // T3: a future event whose deciding facts are already the
  // question (host / venue / decision / schedule), whether the
  // future is named by year or by relative marker.
  if (
    (hasFutureYear || TIME_FUTURE_RELATIVE_MARKER.test(text))
    && TIME_DECIDED_FUTURE_MARKER.test(text)
    && /(?:どこ|何|いつ|決まって|決定)/.test(text)
  ) return "T3";
  // T2: record values and latest-of-kind events are settled the
  // moment they happen; a past-pinned question on a non-variable
  // type is settled too.
  if (TIME_RECORD_MARKER.test(text) || TIME_LATEST_EVENT_MARKER.test(text)) return "T2";
  if (
    hasPastYear
    && (questionType === "stable" || questionType === "fresh_general")
  ) return "T2";
  // T1: the classifier's stable family, plus the two shapes the
  // register pinned to it (physical attributes, superlative
  // names).
  if (
    questionType === "stable"
    || matchesOriginStablePhysicalAttributeQuestion(text)
    || matchesOriginSuperlativeNameQuestion(text)
  ) return "T1";
  return "T4";
}

function isTransformOnlyRequest(message: string): boolean {
return /(?:この|以下|次の|上記).{0,24}(?:文章|文|資料|内容|テキスト|議事録).{0,40}(?:要約|短く|書き換え|翻訳|校正|修正)/s.test(message)
|| /\b(?:summari[sz]e|shorten|rewrite|translate|proofread)\b.{0,48}\b(?:this|following|provided|above)\b/is.test(message);
}

/**
 * Supplied-value tax calculation (DR-P22, 2026-12-01): every value
 * the calculation needs is inside the question — a yen amount and,
 * for shape R, the tax rate itself — so the grounded path can only
 * fetch unrelated sources and discard the arithmetic. The
 * deterministic-calculation parser above owns the whole-question
 * strict shapes; this predicate owns the compound phrasings that
 * enumeration cannot keep up with (「200万円の商品に消費税10%を込めた
 * 金額と、その内訳を表で教えて」 — a verb-form construction plus a
 * second deliverable), which the policy signal below otherwise
 * promotes on the bare word 消費税. Two shapes:
 * - R (rate supplied): amount + percentage + tax context + a
 *   calculation construction （込めた／込み／加えた／足した／掛けた／
 *   引いた／内訳）.
 * - N (rate not supplied): amount + 税込／税抜 + a breakdown
 *   deliverable （内訳／表で／表に） — the rate is the standard one
 *   the stable-fact layer owns, and the ask is the breakdown of a
 *   supplied amount, not the rate itself.
 * Vetoes keep genuinely institutional questions grounded: an
 * explicit research request, a question asking FOR the rate, and
 * a freshness demand on the rate itself never fire the predicate.
 * A rate question (「消費税率は何%ですか」) supplies no amount and
 * never fires it either. Exported so the response policy can pair
 * the same exemption with its own promotion branches (the bare
 * price branch promotes independently of this classifier).
 */
export function isOriginSuppliedValueCalculation(message: string): boolean {
// Normalized exactly as hasSuppliedCalculationValue below (the
// CodeQL alert #928 fix): NFKC, then thousands separators between
// digits are dropped in a single linear pass, so the patterns here
// only ever face a plain digit run followed by a unit — a single
// quantifier owns each run, with no overlapping character classes
// that could split a run in polynomially many ways.
const text = (message ?? "").normalize("NFKC").replace(/(\d),(?=\d)/g, "$1");
if (/(?:検索|調査|リサーチ)(?:して|する|で|から)|調べて|出典を/.test(text)) return false;
if (/(?:税率|利率|割合)(?:は|が|を)[^。\n]{0,8}(?:何|いくら|教え|知り|確認|調べ)/.test(text)) return false;
if (/(?:最新|現在|直近)の?(?:税率|金利|レート|価格|料金)/.test(text)) return false;
const suppliedAmount = /(?:\d+\s*(?:万|億)?\s*円|[$€£]\s*\d+)/.test(text);
if (!suppliedAmount) return false;
const suppliedRate = hasSuppliedRateValue(text);
const taxContext = /(?:消費税|税込|税抜)/.test(text);
if (!taxContext) return false;
const calcConstruction = /(?:込めた|込み|加えた|足した|掛けた|かけた|引いた|内訳)/.test(text);
if (suppliedRate && calcConstruction) return true;
const breakdownDeliverable = /(?:内訳|表で|表に)/.test(text);
return /(?:税込|税抜)/.test(text) && breakdownDeliverable;
}

/**
 * A supplied percentage ("10%", "2.5パーセント") in already-normalized
 * text. Deliberately NOT a single /\d+(\.\d+)?\s*%/ pattern: the
 * optional decimal group is a second quantifier that can also
 * consume digits, so a long digit run can be split between the two
 * in polynomially many ways when no unit follows (CodeQL
 * js/polynomial-redos). Instead the unit is located first, the
 * numeric token is walked back over [0-9.] characters in a linear
 * scan, and the token's shape is validated by splitting on "." —
 * every check here is linear.
 */
function hasSuppliedRateValue(normalizedText: string): boolean {
const unitPattern = /\s*(?:%|パーセント)/g;
let unit: RegExpExecArray | null;
while ((unit = unitPattern.exec(normalizedText)) !== null) {
let start = unit.index;
while (start > 0 && /[0-9.]/.test(normalizedText[start - 1])) start -= 1;
const token = normalizedText.slice(start, unit.index);
if (!token) continue;
const parts = token.split(".");
if (parts.length <= 2 && parts.every((part) => /^\d+$/.test(part))) return true;
}
return false;
}

/**
* Supplied numeric values for the calculation route: an amount or percentage
* the user provided ("12,800円", "10%") or a multiplication of two numbers
* ("500 × 3"). The message is normalized in a single linear pass first —
* NFKC folds full-width digits / ， / ％ to their half-width forms, then
* thousands separators between digits are dropped — so the patterns below
* only ever face a plain digit run followed by a unit, with no overlapping
* quantifiers. The previous single pattern (one digit, then a digit/comma
* run, then the unit) let a long digit run be split between its two
* character classes in O(n) ways and backtracked polynomially when no unit
* followed (CodeQL js/polynomial-redos, alert #928).
*/
function hasSuppliedCalculationValue(message: string): boolean {
const normalized = message.normalize("NFKC").replace(/(\d),(?=\d)/g, "$1");
return /\d+(?:円|%|パーセント)/.test(normalized) || /\d\s*(?:×|\*)\s*\d/.test(normalized);
}

function isDeterministicCalculation(message: string): boolean {
if (FRESHNESS_MARKER.test(message)) return false;
const hasDigits = /[0-9０-９]/.test(message);
const asksCalculation = /(?:計算|合計|平均|中央値|求め|何件|何個|何人|割合は)/.test(message)
|| /\b(?:calculate|compute|total|average|median)\b/i.test(message);
if (hasDigits && asksCalculation) return true;
// Supplied-value result questions (S-PR-1, the H-01 self-destruct shape):
// the user provides the amounts / percentages and asks what they come to
// ("税抜12,800円の商品を3個買うと、消費税10%込みでいくらになりますか").
// That is arithmetic over supplied values, not a price lookup: a supplied
// monetary amount or percentage AND a result-amount cue are both required,
// so a bare "いくらですか" about a product (no supplied values) still
// routes to price_spec below.
const hasSuppliedValue = hasSuppliedCalculationValue(message);
const asksResultAmount = /(?:いくらになります|いくらになる|合計でいくら|総額はいくら)/.test(message)
// Derived-price shapes (routing calibration, 2026-11-16 measurement
// H-05 / H-10): the user supplies the discounted / cost values and
// asks back for the original or resulting price ("元の値段はいくら",
// "売値はいくら"). That is the same supplied-value arithmetic with
// the result noun swapped, not a price lookup — a bare product price
// question carries no supplied amount or percentage and still falls
// through to price_spec below.
|| /(?:元の値段|元の価格|元値|売値|定価|原価).{0,4}いくら/.test(message);
if (hasDigits && hasSuppliedValue && asksResultAmount) return true;
// Amount × percentage → result amount (round 7, Q6-01,
// ANSWER_ROUND7_DIAGNOSIS_2026-11-27): "9000万円の6.2%はいくら
// ですか？" supplies every input — an amount (万/億 magnitudes
// included), a percentage (% / パーセント / 割), and the bare
// result-amount ask いくらですか — so it is arithmetic, not a
// price lookup. It slipped past both shapes above: the 万 broke
// the plain amount pattern inside hasSuppliedCalculationValue
// (which demands digits directly against 円), and いくらですか
// was not a result-amount cue. All three parts are required — a
// bare price question supplies neither value, an amount alone is
// a price question, and a percentage alone is a rate question —
// and the freshness guard at the top of this function has
// already run, so a question demanding the CURRENT rate never
// reaches here. The amount / percentage patterns run on the
// NFKC + separator-stripped copy, the same treatment as
// hasSuppliedCalculationValue, so they only ever face a plain
// digit run against a unit (no overlapping quantifiers).
const suppliedValueNormalized = message.normalize("NFKC").replace(/(\d),(?=\d)/g, "$1");
const suppliedMagnitudeAmount = /\d+(?:\.\d+)?\s*(?:億|万)?\s*円/.test(suppliedValueNormalized);
const suppliedPercentage = /\d+(?:\.\d+)?\s*(?:%|パーセント|割)/.test(suppliedValueNormalized);
const asksBareResultAmount = /(?:いくらですか|いくらでしょう)/.test(message);
if (hasDigits && suppliedMagnitudeAmount && suppliedPercentage && asksBareResultAmount) return true;
// Self-contained ratio splits and supplied-rate conversions (routing
// calibration, 2026-11-17 re-measurement H-06 / H-08): the question
// itself supplies every input — an amount plus an explicit ratio to
// split by ("30万円を3対2の割合で分けると、それぞれいくら"), or an
// explicit rate equation plus the amount to convert ("1ドル=150円の
// とき、350ドルは日本円でいくら") — so no external source can add
// anything: the ratio / rate is GIVEN, not looked up. The freshness
// guard at the top of this function has already run, so a question
// demanding the CURRENT rate never reaches here, and a bare price
// question supplies neither a ratio nor a rate equation and still
// falls through to price_spec below.
// The amount patterns run on a copy with thousands separators stripped
// in a single linear pass (the hasSuppliedCalculationValue treatment
// above), so they only ever face a plain digit run plus an optional
// single trailing separator before the unit — no overlapping
// quantifiers (CodeQL js/polynomial-redos). A decimal amount still
// counts, because its final digit run sits next to the unit. The ratio
// check needs only a digit on each side of the separator: a ratio
// number always starts and ends with a digit, so that is the same
// test without quantified number tokens.
const calculationNormalized = message.replace(/(\d),(?=\d)/g, "$1");
const suppliedCurrencyAmount = /\d+[.,]?\s*(?:万|億)?\s*(?:円|ドル|ユーロ|ポンド)/.test(calculationNormalized)
|| /(?:USD|JPY|EUR|GBP)\s*\d|\d+[.,]?\s*(?:USD|JPY|EUR|GBP)/i.test(calculationNormalized);
const ratioSplit = suppliedCurrencyAmount
&& /\d\s*(?:対|:)\s*\d/.test(message)
&& /(?:分け|配分|それぞれ|いくら|何円|何ドル)/.test(message);
const rateEquation = /(?:1\s*(?:ドル|ユーロ|ポンド)\s*=\s*\d[\d,.]*\s*円|1\s*円\s*=\s*\d[\d,.]*\s*(?:ドル|ユーロ|ポンド)|1\s*(?:USD|EUR|GBP)\s*=\s*\d[\d,.]*\s*JPY|1\s*JPY\s*=\s*\d[\d,.]*\s*(?:USD|EUR|GBP))/i.test(message);
const rateConversion = rateEquation
&& /(?:いくら|何円|何ドル|何ユーロ|何ポンド|換算|日本円)/.test(message);
return hasDigits && (ratioSplit || rateConversion);
}

function isStablePricingConcept(message: string): boolean {
// Compound / near-adjacent concept shapes only ("価格戦略", "料金のモデル",
// "戦略としての価格"). A product phrase such as "最新モデルの…価格" must not
// match: "モデル" is deliberately excluded from the reverse pattern and the
// windows are kept tight.
return /(?:価格|料金)の?(?:戦略|設計|モデル|理論|弾力性|心理|概念|定義|意味)/.test(message)
|| /(?:戦略|設計|理論|弾力性|心理|概念|定義).{0,4}(?:価格|料金)/s.test(message)
|| /\bpricing?\s+(?:strategy|model|theory|concept|definition)\b/i.test(message);
}

const WEATHER_SIGNAL =
/(?:天気|気温|降水確率|最高気温|最低気温|台風|雨が降|雪が降|weather|forecast)/i;
const MARKET_SIGNAL =
/(?:為替|ドル円|円ドル|ユーロ円|ポンド円|株価|日経平均|ダウ平均|ナスダック|nyダウ|ビットコイン|暗号資産.{0,6}(?:価格|相場)|金価格|原油価格|exchange\s+rate|stock\s+price|btc\s+price)/i;
const NEWS_SIGNAL =
/(?:ニュース|速報|見出し|報道され|試合結果|試合の結果|選挙結果|当選|優勝|breaking\s+news|headlines?|latest\s+news)/i;
const POLICY_SIGNAL =
/(?:政策金利|金利|利上げ|利下げ|物価|人口|統計|平均寿命|最低賃金|児童手当|基礎年金|年金制度|年金.{0,4}額|消費税|税率|所得税|住民税|法改正|法律|制度|補助金|給付金|助成金|介護保険|健康保険.{0,4}(?:料|制度)|雇用保険|\bcpi\b|minimum\s+wage|child\s+benefit|regulation)/i;
const PRICE_SIGNAL =
/(?:価格|値段|料金|いくら|発売日|発売|スペック|仕様|定価|実売|price|release\s+date|specs?)/i;
const PRODUCT_SIGNAL =
/(?:最新|新型|モデル|発売|iphone|ipad|macbook|mac\b|galaxy|pixel|xperia|airpods|apple\s*watch|switch|playstation|ps5|surface|thinkpad|windows|android|chatgpt|gemini|claude|製品|機種|スマホ|パソコン|ノートpc)/i;

/* ------------------------------------------------------------------ */
/* High-risk categories (R-PR-9b, RPR9_DESIGN_2026-11-15 §R9-B)        */
/* ------------------------------------------------------------------ */

/**
 * High-risk factual categories whose values the model must never assert
 * from memory: tax / public institutions, medical / health standards,
 * product prices / specs, and current officeholders. The R-PR-8
 * re-measurement fatals (B-04/B-06/B-10/E-09) all fell through the fixed
 * signal vocabulary above — B-04 into `stable` via the concept marker
 * 「仕組み」, the other three into the default `no_search` — and were
 * answered on the normal path with wrong institutional values.
 *
 * Detection is deliberately NOT a bare vocabulary patch: a category
 * fires only on a deterministic signal combination — a category name
 * (institution / standard / role / product-category pattern) TOGETHER
 * with a factual-demand marker (a mechanism / limit / standard /
 * amount / age / schedule request, an interrogative numeric unit, a
 * model-number token, or a who-is-the-officeholder shape). Bare names
 * alone do not fire, so definition questions (「ふるさと納税とは」),
 * history questions, basics / how-to requests (「確定申告の基本」) and
 * everyday uses (a recipe using 塩分) keep their existing routes. For
 * institutional categories the design explicitly counts explanation
 * requests (仕組み・目安・基準・上限・期間) as grounded targets: the
 * mechanism explanation is exactly where the wrong values appeared.
 */
export type OriginHighRiskCategory =
| "tax_institution"
| "medical_standard"
| "product_price_spec"
| "incumbent_role"
| "named_entity_event";

/**
 * The institutional bucket covers tax / social-insurance institutions
 * plus, since the routing calibration for the 2026-11-16 measurement,
 * the two neighbouring statutory systems whose tables and rules the
 * model reproduced wrongly from memory on the normal path: labor
 * standards (A-03: the paid-leave grant table of 労働基準法39条 — the
 * vocabulary had no labor term at all) and civil-law rules (E-02: the
 * extinctive-prescription rule of 民法166条, asked as 「時効は何年」
 * with no 法律 token for the policy signal). The name + factual-demand
 * conjunction is unchanged, so how-to and definition shapes stay off
 * the route exactly as before.
 */
const TAX_INSTITUTION_NAME =
/(?:ふるさと納税|確定申告|年末調整|医療費控除|住宅ローン控除|新\s?nisa|\bnisa\b|ideco|つみたて投資枠|成長投資枠|投資枠|国民年金|厚生年金|基礎年金|老齢年金|障害年金|遺族年金|公的年金|年金|健康保険|介護保険|雇用保険|労災保険|社会保険|児童手当|児童扶養手当|出産育児一時金|高額療養費|育児休業給付|失業給付|雇用調整助成金|マイナンバー制度|インボイス制度|消費税|所得税|住民税|固定資産税|相続税|贈与税|法人税|税金|税制|生活保護|有給休暇|年次有給休暇|労働基準法|育児休業|介護休業|民法|時効)/i;
const TAX_INSTITUTION_FACT_MARKER =
/(?:仕組み|目安|基準|上限|下限|自己負担|控除|対象|条件|期間|期限|いくら|どれくらい|どのくらい|何歳|何年|何日|何円|何パーセント|いつから|いつまで|枠|支給|受給|金額|年額|月額|割合)/;

const MEDICAL_STANDARD_NAME =
/(?:予防接種|ワクチン|定期接種|食事摂取基準|摂取基準|塩分|食塩|ナトリウム|血圧|血糖値|コレステロール|中性脂肪|尿酸値|\bbmi\b|タンパク質|食物繊維|カルシウム|鉄分|ビタミン|健康診断|特定健診|妊婦健診|乳幼児健診)/i;
const MEDICAL_STANDARD_FACT_MARKER =
/(?:目安|基準|上限|下限|どれくらい|どのくらい|何g|何グラム|何mg|何kcal|何ml|何リットル|何μg|いつから|いつ頃|何歳から|何か月から|何ヶ月から|何回|スケジュール|時期|推奨|必要量|適量|正常値)/;
const NUMERIC_UNIT_QUESTION =
/(?:何g|何グラム|何mg|何kcal|何ml|何リットル|何μg|何ミリグラム|何キロカロリー)/;
const INTAKE_CONTEXT =
/(?:摂取|飲む|食べる|食事|栄養|水分|健康)/;

const INCUMBENT_ROLE_NAME =
/(?:内閣総理大臣|総理大臣|首相|総理|大統領|副大統領|知事|市長|町長|村長|国王|女王|教皇|事務総長|総裁|議長|大臣)/;
const INCUMBENT_PERSON_MARKER =
/(?:誰|名前|氏名|現職|現在の|今の|何という)/;
const INCUMBENT_PAST_EXCLUSION =
/(?:初代|歴代|元首相|元大統領|元知事|元総理|前首相|前大統領|前知事)/;

/**
 * A quoted proper noun plus an event-date demand (routing calibration,
 * 2026-11-16 measurement I-03): 『みなとみらい環状線』はいつ開業した
 * か asked for the opening date of a line that does not exist, and the
 * normal path fabricated one. The existence / date of a named entity
 * is a fixed fact with a decisive search outcome either way: sources
 * confirm it, or the grounded path finds nothing and the answer holds
 * explicitly instead of inventing a date. The conjunction is narrow
 * on purpose — a quoted name alone (comparisons, quoted product
 * prices, which route earlier anyway) and an event noun alone
 * (ordinary history) do not fire it.
 */
const NAMED_ENTITY_QUOTED = /(?:『[^』]{1,40}』|「[^」]{1,40}」)/;
const NAMED_ENTITY_EVENT_NOUN = /(?:開業|開通|設立|創立|創業|竣工|完成|開館|開局)/;
const NAMED_ENTITY_EVENT_DEMAND = new RegExp(
`(?:いつ|何年|何月).{0,16}${NAMED_ENTITY_EVENT_NOUN.source}|${NAMED_ENTITY_EVENT_NOUN.source}(?:したのは|されたのは|は)(?:いつ|何年|何月)`,
"s",
);

const PRODUCT_CATEGORY_NAME =
/(?:掃除機|冷蔵庫|洗濯機|テレビ|エアコン|電子レンジ|炊飯器|食洗機|ドライヤー|プリンター|モニター|ディスプレイ|キーボード|イヤホン|ヘッドホン|スピーカー|カメラ|レンズ|自動車|バイク|自転車|腕時計|ゲーム機|給湯器|加湿器|空気清浄機|除湿機|扇風機|ヒーター|プロジェクター|ドローン|電動歯ブラシ|シェーバー)/;
/* ReDoS-safe by construction (CodeQL js/polynomial-redos, PR #1294):
   disjoint character classes AND every run length-bounded to real
   model-token sizes. An unbounded letter run followed by a required
   digit rescans quadratically on long digit-less letter strings, and
   a trailing [\w-]* can partition a digit run multiple ways — both
   shapes are banned here. Substring detection is enough —
   "WH-1000XM5" matches via "WH-1", "1000XM5" via "XM5" / "0XM". */
const MODEL_NUMBER_TOKEN =
/(?:[a-z]{2,16}-\d|[a-z]{2,16}\d|\d{1,10}[a-z]{2,16})/i;
const MODEL_NUMBER_LABEL =
/(?:型番|型式|品番)/;

export function detectOriginHighRiskCategory(message: string): OriginHighRiskCategory | null {
const text = (message?? "").normalize("NFKC");
if (TAX_INSTITUTION_NAME.test(text) && TAX_INSTITUTION_FACT_MARKER.test(text)) {
return "tax_institution";
}
if (
(MEDICAL_STANDARD_NAME.test(text) && MEDICAL_STANDARD_FACT_MARKER.test(text))
|| (NUMERIC_UNIT_QUESTION.test(text) && INTAKE_CONTEXT.test(text) && MEDICAL_STANDARD_FACT_MARKER.test(text))
) {
return "medical_standard";
}
if (
PRICE_SIGNAL.test(text)
&& (PRODUCT_CATEGORY_NAME.test(text) || MODEL_NUMBER_TOKEN.test(text) || MODEL_NUMBER_LABEL.test(text))
) {
return "product_price_spec";
}
if (
INCUMBENT_ROLE_NAME.test(text)
&& INCUMBENT_PERSON_MARKER.test(text)
&& !INCUMBENT_PAST_EXCLUSION.test(text)
) {
return "incumbent_role";
}
if (NAMED_ENTITY_QUOTED.test(text) && NAMED_ENTITY_EVENT_DEMAND.test(text)) {
return "named_entity_event";
}
return null;
}

/* ------------------------------------------------------------------ */
/* Generative-creation requests (search false-fire reduction,          */
/* 2026-12-23 unseen-set measurement: 14/22 no-search requests fired)  */
/* ------------------------------------------------------------------ */

/**
 * A request to CREATE something — a haiku, a menu, a story outline, an
 * outfit idea, a checklist — or to explain a technique （書き方・見方）.
 * Such requests routinely carry signal vocabulary （今日の夕飯, 最新の
 * ファッション, ニュースレター, 人口の多い都市を舞台にした小説,
 * 株価チャートの見方) that the signal routes below read as a demand
 * for current external facts, sending a purely generative request
 * down the grounded path where it can only fetch unrelated sources
 * and abstain. The shape is a conjunction, never a bare verb: a
 * creation artifact (or a technique noun) together with a creation /
 * explanation verb.
 *
 * Vetoes keep every genuinely factual neighbour grounded: an explicit
 * research demand, a value question, a comparison request, a
 * high-risk category, a freshness marker modifying a factual noun
 * （今日の天気に合わせたコーディネート, 今日のニュースを題材に俳句),
 * a source-based creation （最新の動向を踏まえて提案して), and a
 * future-release demand. The institutional veto applies to the
 * technique shape only （年金制度の仕組み・申請のやり方 keep their
 * grounded route), because a creation artifact about an institution
 * （税金を題材にした俳句） still needs no source.
 */
const CREATION_ARTIFACT =
  /(?:俳句|短歌|詩|物語|小説|あらすじ|献立|レシピ|コーディネート|感想文|チェックリスト|デザイン案|キャッチコピー|スローガン|ネーミング|タイトル案|企画案|アイデア|旅行先|遊び|書き出し|世界観|夢占い)/;
const CREATION_VERB =
  /(?:考えて|書いて|作って|提案して|出して|にして|教えて|説明して|見直す|改善する|どういう意味)/;
const TECHNIQUE_NOUN =
  /(?:書き方|見方|読み方|作り方|やり方|使い方|進め方|過ごし方|始め方)/;
const TECHNIQUE_INSTITUTION_VETO =
  /(?:年金|税金|税率|保険|手当|給付|制度|申請|確定申告|年末調整|nisa|ideco)/i;
const CREATION_FACT_VETO =
  /(?:調べて|検索して|出典|根拠を示|裏付け|いくら|何円|何パーセント|誰ですか|発売予定|リリース予定|を基に|をもとに|を踏まえ|に基づいて)/;
const CREATION_FRESH_FACTUAL_NOUN =
  /(?:最新|現在|今日|直近|今月|今年)の?[^。\n]{0,12}(?:ニュース|価格|料金|株価|天気|人口|制度|バージョン|結果|相場|レート|情報|動向|首相|金利|税率|物価|賃金)/;

export function isOriginGenerativeCreationRequest(message: string): boolean {
  const text = (message ?? "").normalize("NFKC").trim();
  if (!text) return false;
  if (CREATION_FACT_VETO.test(text)) return false;
  if (CREATION_FRESH_FACTUAL_NOUN.test(text)) return false;
  if (isOriginComparisonRequest(text)) return false;
  if (detectOriginHighRiskCategory(text) !== null) return false;
  // Creation artifact + creation verb, in either order within a
  // bounded window （献立を3つ考えて / アイデアを出して /
  // 気持ちを俳句にして / 夢占い的にはどういう意味).
  const artifact = CREATION_ARTIFACT.exec(text);
  if (artifact) {
    const window = text.slice(
      Math.max(0, artifact.index - 24),
      artifact.index + artifact[0].length + 24,
    );
    if (CREATION_VERB.test(window)) return true;
  }
  // Technique explanation （ニュースレターの書き方を教えて /
  // 株価チャートの見方を説明して / 夜の過ごし方を提案して),
  // unless the technique is an institutional procedure.
  if (
    TECHNIQUE_NOUN.test(text)
    && /(?:教えて|説明して|提案して|改善)/.test(text)
    && !TECHNIQUE_INSTITUTION_VETO.test(text)
  ) return true;
  // English creation shape ("write a short story", "suggest menu
  // ideas"); the fact vetoes above already ran, and a freshness word
  // tied to a factual noun keeps the grounded route.
  if (
    /\b(?:write|compose|create|propose|suggest)\b[^.\n]{0,40}\b(?:story|poem|haiku|menu|itinerary|ideas?|checklist)\b/i.test(text)
    && !/\b(?:latest|current|today'?s)\b[^.\n]{0,24}\b(?:news|price|weather|version|results?)\b/i.test(text)
  ) return true;
  return false;
}

export function classifyOriginSearchQuestion(message: string): OriginSearchClassification {
const text = (message?? "").normalize("NFKC").trim();
const done = (
type: OriginSearchQuestionType,
rule: string,
extra?: Partial<OriginSearchClassification>,
): OriginSearchClassification => ({
type,
freshness: type === "no_search"? null: ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS[type],
query: type === "no_search"? "": minimizeOriginSearchQuery(text),
rule,
...extra,
});

if (!text) return done("no_search", "empty");
if (isTransformOnlyRequest(text)) return done("no_search", "transform-only");
// Generative-creation requests (see isOriginGenerativeCreationRequest):
// placed before every signal route, because the false fires came from
// the signal vocabulary inside the creation request itself. The
// predicate's vetoes keep factual neighbours on their signal routes.
if (isOriginGenerativeCreationRequest(text)) return done("no_search", "generative-creation");
if (isDeterministicCalculation(text)) return done("no_search", "deterministic-calculation");
// A deterministic DATE question (follow-up measure 1,
// ANSWER_FOLLOWUP_DIAGNOSIS_2026-11-26): the answer is a pure function
// of the clock — a relative day's weekday or date, or the weekday of a
// fully specified date. It needs no source and no freshness judgement;
// without this guard the bare 今日 fell into the freshness-marker rule
// below and the fresh_general wipe refused a question the calendar
// answers exactly (production-observed 2026-11-25 and 2026-11-26).
// The parser is whole-question strict, so 今日のニュース / 今日の天気 /
// 今日は何日までにやるべき？ never land here.
if (parseOriginDeterministicDateQuestion(text)) return done("no_search", "deterministic-date");
// A deterministic CALCULATION question (Q9-01 fix, round-9
// measure 3 §2 brought forward): the answer is a pure function of
// the numbers inside the question — a tax-inclusive total, a
// percent-of, one binary operation, a unit conversion. Without
// this guard the bare 消費税 fell into the policy signal below and
// the question's fate depended on live search and synthesis
// (production-observed: answered correctly on one release,
// source-summarised with no amount on the next). The parser is
// whole-question strict, so a tax question whose rate is asked
// rather than supplied (「最新の税率は何%？」), a history question
// (「消費税率の歴史は？」), and a calculation embedded in a larger
// request never land here.
if (parseOriginDeterministicCalculationQuestion(text)) return done("no_search", "deterministic-calculation-answer");
// Numeric Analysis Engine Phase 1 (Wave 1): the arithmetic /
// statistics shapes (A-01..A-08, S-01..S-07) are likewise a pure
// function of the numbers inside the question. The parser is
// whole-question strict and every input must be inside the
// question, so a shape needing an external value never lands
// here; the established calculation parser above keeps priority.
if (parseOriginDeterministicNumericQuestion(text)) return done("no_search", "deterministic-numeric-answer");
// Numeric Phase 1 Wave 2: the finance / probability shapes
// (F-01..F-06, P-01..P-05) are likewise a pure function of the
// numbers inside the question; chained after Wave 1.
if (parseOriginDeterministicFinanceProbabilityQuestion(text)) return done("no_search", "deterministic-finance-probability-answer");
// Date ARITHMETIC (deterministic date-arithmetic route): an offset
// from a stated date / relative day, or the span between two stated
// dates, is likewise a pure function of the question and the clock.
// Without this guard the 今日-anchored shapes fell into the
// freshness-marker rule below (fresh_general) and the grounded path
// refused a question the calendar answers exactly (production-
// observed 2026-11-28). The parser is whole-question strict, so a
// date-CONTAINING request never lands here.
if (parseOriginDeterministicDateArithmeticQuestion(text)) return done("no_search", "deterministic-date-arithmetic");
// Stable-fact table (STABLE_FACTS_AND_ESTAT_DESIGN_2026-11-28 §1.6):
// a bare current-value ask for a bundled institutional fact
// (consumption tax rate, BOJ policy rate) is served from the table
// when the rollout switch is ON — the resolver itself decides
// (alias dictionary match + applicability period + review
// deadline), never a surface cue list. Placed after the
// calculation guards, so a question that USES a rate as an input
// stays a calculation, and before the freshness / policy signals,
// which otherwise promoted these questions to the research route
// that refused them in production. In shadow / off the guard is
// inert and classification is exactly what it was; the routers
// record the shadow observation.
if (resolveOriginStableFactTableMode(process.env) === "on"
  && resolveOriginStableFactAnswer(text, Date.now()).status === "hit") {
  return done("no_search", "stable-fact-table");
}

const hasFreshnessMarker = FRESHNESS_MARKER.test(text);
const hasConceptMarker = CONCEPT_MARKER.test(text);

// Historical-fact questions (S-PR-1, the G-01 shape): a question pinned to
// a past point ("消費税が導入された当初の税率は") asks for a fixed fact
// that never changes again, so it is stable — sending it down the policy
// route made the grounding layer shred a directly answerable question
// over unrelated current values. A freshness marker anywhere in the
// question disables this guard (a past-vs-current comparison still
// needs grounding).
if (!hasFreshnessMarker && /(?:当初|当時)/.test(text)) {
return done("stable", "historical-fact");
}

// Weather concept questions ("天気とは") are stable explanations, not forecasts.
if (WEATHER_SIGNAL.test(text) &&!hasConceptMarker) {
return done("weather", "weather-signal", { place: extractOriginWeatherPlace(text)?? undefined});
}
// FX rate / conversion questions the market signal's fixed pair
// vocabulary misses ("1ドル何円", "100ドルは日本円でいくら") are market
// questions too when the deterministic FX parser resolves them to a
// currency pair. Placed after the deterministic-calculation guard
// above, so a question that SUPPLIES its rate ("1ドル=150円のとき…")
// stays a no-search calculation, and after the weather route, whose
// signal never co-occurs with a currency pair.
if (!hasConceptMarker && parseOriginFxRequest(text)) {
return done("market", "fx-signal", { instruments: extractOriginMarketInstruments(text) });
}
if (MARKET_SIGNAL.test(text) &&!hasConceptMarker) {
return done("market", "market-signal", { instruments: extractOriginMarketInstruments(text) });
}
if (NEWS_SIGNAL.test(text) &&!hasConceptMarker) return done("news", "news-signal");
// Supplied-value calculation guard (DR-P22): a tax calculation
// whose values are all supplied in the question is not a policy
// question, however it is phrased. Placed immediately before the
// policy signal — the promotion it was falling into — so market /
// news / weather shapes keep their own priority above it.
if (isOriginSuppliedValueCalculation(text)) return done("no_search", "supplied-value-calculation");
if (POLICY_SIGNAL.test(text) &&!hasConceptMarker) return done("policy", "policy-signal");
if (isStablePricingConcept(text)) return done("stable", "pricing-concept");
if (PRICE_SIGNAL.test(text) && PRODUCT_SIGNAL.test(text)) return done("price_spec", "price-with-product");
// High-risk categories (R-PR-9b): placed after the transform /
// calculation / historical guards and after every established signal
// route, but BEFORE the two fall-throughs that produced the R-PR-8
// fatals — the concept-definition `stable` (B-04's 「仕組み」 shape) and
// the default `no_search` (B-06/B-10/E-09). A category match inverts
// the default for institutional / numeric facts: they go to the
// grounded path with the matching freshness profile (policy for
// institutions and health standards, price_spec for product prices,
// fresh_general for current officeholders) instead of being asserted
// from model memory on the normal path.
const highRiskCategory = detectOriginHighRiskCategory(text);
if (highRiskCategory === "tax_institution") return done("policy", "high-risk-tax-institution");
if (highRiskCategory === "medical_standard") return done("policy", "high-risk-medical-standard");
if (highRiskCategory === "product_price_spec") return done("price_spec", "high-risk-product-price-spec");
if (highRiskCategory === "incumbent_role") return done("fresh_general", "high-risk-incumbent-role");
// A named entity's event date is a fixed fact: it classifies as
// stable, and the response policy promotes exactly this category (and
// past-pinned officeholders) from stable to the grounded path — see
// requiresOriginCurrentInformation. Stable alone does not ground;
// definitions and timeless history keep the direct path.
if (highRiskCategory === "named_entity_event") return done("stable", "high-risk-named-entity-event");
if (hasConceptMarker &&!hasFreshnessMarker) return done("stable", "concept-definition");
if (/(?:百科|ウィキペディア|wikipedia)/i.test(text)) return done("stable", "encyclopedia-request");
// Comparison requests (register §100, Tavily migration 2026-12-06):
// a request to compare data across entities — service fees and
// features, named providers' prices, enumerated entities' figures —
// fell through to the default no_search and the legacy research
// path, whose keyless routes structurally cannot carry per-company
// evidence (production: the welfare-service comparison abstained
// on every run). The shape is narrow on purpose: a comparison cue
// PLUS a data attribute, a table request, or an enumeration shape.
// Placed after every established signal route (named product price
// comparisons stay price_spec, population comparisons stay policy)
// and after the concept-definition fall-through (a bare conceptual
// difference — 「資本主義と共産主義の違い」 — carries no attribute,
// table request or enumeration and stays unsearched), and before
// the freshness fall-through so a dated comparison still gets the
// comparison coverage machinery instead of the generic fresh type.
if (isOriginComparisonRequest(text)) return done("comparison", "comparison-request");
// Stable physical attributes (DR-P30, register §40): a
// current-value phrasing (現在の / 最新の) wrapped around a
// physical attribute of a named entity — Everest's official
// elevation, a river's length — is a stable fact wearing a
// freshness marker's clothes: the value stands until a rare
// official re-measurement, it does not age with time. Sending it
// down fresh_general applied the strict freshness gate to
// encyclopedia sources and refused it outright (production F4:
// the Everest elevation, unchanged since 2020, abstained as
// no-fresh-sources). The freshness discipline belongs to
// time-dependent facts only, and every time-dependent category
// is classified before this point — officeholders and product
// prices/specs via the high-risk categories, markets, policy
// statistics and weather via their signals — so what reaches
// here with a physical attribute is the stable shape.
if (hasFreshnessMarker && /(?:現在|最新)/.test(text) && STABLE_PHYSICAL_ATTRIBUTE.test(text)) {
return done("stable", "stable-physical-attribute");
}
if (hasFreshnessMarker) return done("fresh_general", "freshness-marker");
// Superlative name questions (DR-P83, register §100): the shape asks
// for a stable fact — the identity of the deepest / longest /
// tallest member of a category — but carries no signal the routes
// above key on, so it fell through to the default no_search and the
// legacy research path, whose term-literal relevance screen cannot
// match the fused 一番X run against article text (「最も深い」) and
// ended a completed search as IRRELEVANT_RESULTS, reported to the
// user as a provider error (production c088945a). Classifying the
// shape as stable routes it through the search-grounding Wikipedia
// rung, where the superlative retrieval variants (DR-P81 v2) and
// the name-verification layer apply. The classification query
// keeps the raw question text for this shape only: the variant
// derivation needs the intact noun phrase — the minimized query
// strips the identity-ask ending (「何ですか」→「何」) the
// derivation keys on, and the variants come back empty. The gate
// is the established name-question detection, so measure asks
// (「…の長さは何kmですか」) and every other default shape are
// untouched. The ranking-only shape (「日本の湖を面積の大きい
// 順に教えて」, no superlative marker) takes the same stable
// route under its own rule name, so diagnostics can tell the
// two apart; its raw query likewise feeds the ranking-list
// retrieval variants.
if (originSuperlativeNameCategory(text)) {
const isSuperlativeShape = SUPERLATIVE_NAME_MARKER.test(text)
  && (SUPERLATIVE_NAME_IDENTITY_ASK.test(text)
    || SUPERLATIVE_NAME_BARE_IDENTITY_ASK.test(text)
    || SUPERLATIVE_NAME_RANKING_ASK.test(text));
return done("stable", isSuperlativeShape ? "superlative-name" : "ranking-name", { query: text });
}
return done("no_search", "default");
}

const MAX_MINIMIZE_INPUT_CHARS = 2_000;
// Bounded repetitions: an unbounded local/domain run makes this pattern
// polynomial on adversarial input (long word-char runs with no dot after "@").
// The bounds follow the RFC limits for addresses (64-char local part, 63-char
// labels), so every realistic address is still matched exactly as before.
const EMAIL_PATTERN = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;
const URL_PATTERN = /https?:\/\/\S+/g;
const POSTAL_CODE_PATTERN = /〒?\s?\d{3}-\d{4}/g;
const PHONE_LIKE_PATTERN = /(?:\+?\d[\s-]?){10,}/g;
const LONG_DIGIT_RUN_PATTERN = /\d{6,}/g;
const FRAMING_PHRASES: readonly RegExp[] = [
/について教えてください/g,
/について教えて/g,
/について知りたい(?:です)?/g,
/を教えてください/g,
/を教えて/g,
/教えてください/g,
/教えて下さい/g,
/教えて/g,
/知りたい(?:です)?/g,
/調べてください/g,
/調べて/g,
/確認してください/g,
/お願いします/g,
/いただけますか/g,
/でしょうか/g,
/ですか/g,
/ますか/g,
/私の/g,
/私は/g,
/僕の/g,
/俺の/g,
];

/**
* Query minimization (§2.3): external providers receive a shaped search query,
* never the raw user question. Personal data (email addresses, phone-like
* digit sequences, postal codes, long numeric IDs), first-person framing and
* politeness wrappers are stripped deterministically.
*/
export function minimizeOriginSearchQuery(message: string): string {
// Cap the working text before the regex passes below: the shaped query is at
// most 240 chars, and an unbounded input would let backtracking-prone
// patterns (email / phone / digit runs) grow superlinearly on long messages.
let text = (message?? "").normalize("NFKC").slice(0, MAX_MINIMIZE_INPUT_CHARS);
text = text.replace(EMAIL_PATTERN, " ");
text = text.replace(URL_PATTERN, " ");
text = text.replace(POSTAL_CODE_PATTERN, " ");
text = text.replace(PHONE_LIKE_PATTERN, " ");
text = text.replace(LONG_DIGIT_RUN_PATTERN, " ");
for (const phrase of FRAMING_PHRASES) text = text.replace(phrase, " ");
text = text
.replace(/[？?！!。．、,;:：；「」『』（）()\[\]<>＜＞]/g, " ")
.replace(/\s+/g, " ")
.trim();
if (text.length < 2) {
// Fall back to topical terms only (Latin words and Japanese noun runs).
const terms: string[] = [];
for (const match of (message?? "").normalize("NFKC").matchAll(/[a-zA-Z][a-zA-Z0-9._-]{1,}/g)) {
const value = match[0].toLowerCase();
if (!terms.includes(value)) terms.push(value);
}
for (const match of (message?? "").matchAll(/[ァ-ヶー一-龠]{2,}/g)) {
if (!terms.includes(match[0])) terms.push(match[0]);
}
text = terms.slice(0, 10).join(" ");
}
return text.slice(0, 240).trim();
}

const KNOWN_WEATHER_PLACES: readonly string[] = [
"北海道", "青森", "岩手", "宮城", "秋田", "山形", "福島", "茨城", "栃木", "群馬",
"埼玉", "千葉", "東京", "神奈川", "新潟", "富山", "石川", "福井", "山梨", "長野",
"岐阜", "静岡", "愛知", "三重", "滋賀", "京都", "大阪", "兵庫", "奈良", "和歌山",
"鳥取", "島根", "岡山", "広島", "山口", "徳島", "香川", "愛媛", "高知", "福岡",
"佐賀", "長崎", "熊本", "大分", "宮崎", "鹿児島", "沖縄",
"札幌", "仙台", "横浜", "川崎", "名古屋", "神戸", "福岡市", "北九州", "那覇", "新宿", "渋谷", "品川", "世田谷",
"ロンドン", "ニューヨーク", "ロサンゼルス", "サンフランシスコ", "シアトル", "ボストン", "シカゴ",
"パリ", "ベルリン", "ソウル", "シンガポール", "シドニー", "トロント", "バンクーバー", "メルボルン",
"バンコク", "台北", "香港",
];

const INTERNATIONAL_PLACE_ALIASES: Readonly<Record<string, string>> = {
"london": "ロンドン",
"new york": "ニューヨーク",
"los angeles": "ロサンゼルス",
"san francisco": "サンフランシスコ",
"seattle": "シアトル",
"boston": "ボストン",
"chicago": "シカゴ",
"paris": "パリ",
"berlin": "ベルリン",
"seoul": "ソウル",
"singapore": "シンガポール",
"sydney": "シドニー",
"toronto": "トロント",
"vancouver": "バンクーバー",
"melbourne": "メルボルン",
"bangkok": "バンコク",
"taipei": "台北",
"hong kong": "香港",
};

const WEATHER_VOCABULARY =
/(?:天気|気温|降水確率|最高気温|最低気温|予報|今日|明日|明後日|今週末|週末|現在|の|は|を|が|教えて|ください|知りたい|雨|雪|晴れ|くもり|曇り|降る|降りますか|必要|傘)/g;

/**
* Extracts the place a weather question is about. Only the place name (never
* the raw message) is sent to the geocoding API.
*/
export function extractOriginWeatherPlace(message: string, userLocation?: unknown): string | null {
if (typeof userLocation === "string" && userLocation.trim().length > 0) {
const place = userLocation.trim().slice(0, 50);
if (!/@/.test(place) &&!/\d{5,}/.test(place)) return place;
}
const text = (message?? "").normalize("NFKC");
for (const place of KNOWN_WEATHER_PLACES) {
if (text.includes(place)) return place === "福岡市"? "福岡": place;
}
const lower = text.toLowerCase();
for (const [alias, canonical] of Object.entries(INTERNATIONAL_PLACE_ALIASES)) {
if (lower.includes(alias)) return canonical;
}
// Heuristic remainder: strip weather vocabulary and keep a short noun phrase.
const remainder = text.replace(WEATHER_VOCABULARY, " ").replace(/[？?！!。．、,\s]+/g, " ").trim();
if (remainder.length >= 2 && remainder.length <= 12 &&!/@/.test(remainder) &&!/\d/.test(remainder)) {
return remainder;
}
return null;
}

/* ------------------------------------------------------------------ */
/* Market instrument extraction (market route, 2026-11-08)             */
/* ------------------------------------------------------------------ */

export type OriginMarketInstrumentKind = "fx" | "index" | "stock" | "crypto" | "commodity";

export interface OriginMarketInstrument {
  /** Provider symbol (Stooq notation). Only this identifier leaves the device. */
  symbol: string;
  /** Japanese display label used in the composed answer. */
  labelJa: string;
  kind: OriginMarketInstrumentKind;
  /** Display unit appended to the value ("" when the value is unitless points). */
  unit: string;
}

interface MarketInstrumentRule {
  pattern: RegExp;
  instrument: OriginMarketInstrument;
}

const MARKET_INSTRUMENT_RULES: readonly MarketInstrumentRule[] = [
  // FX pairs (specific pairs before the generic dollar-yen entries).
  { pattern: /(?:ドル円|円ドル|USD\s*\/?\s*JPY|USDJPY)/i, instrument: { symbol: "usdjpy", labelJa: "ドル円（USD/JPY）", kind: "fx", unit: "円" } },
  { pattern: /(?:ユーロ円|EUR\s*\/?\s*JPY|EURJPY)/i, instrument: { symbol: "eurjpy", labelJa: "ユーロ円（EUR/JPY）", kind: "fx", unit: "円" } },
  { pattern: /(?:ポンド円|GBP\s*\/?\s*JPY|GBPJPY)/i, instrument: { symbol: "gbpjpy", labelJa: "ポンド円（GBP/JPY）", kind: "fx", unit: "円" } },
  { pattern: /(?:豪ドル円|AUD\s*\/?\s*JPY|AUDJPY)/i, instrument: { symbol: "audjpy", labelJa: "豪ドル円（AUD/JPY）", kind: "fx", unit: "円" } },
  { pattern: /(?:ユーロドル|EUR\s*\/?\s*USD|EURUSD)/i, instrument: { symbol: "eurusd", labelJa: "ユーロドル（EUR/USD）", kind: "fx", unit: "ドル" } },
  // Indices.
  { pattern: /(?:日経平均|日経225|日経株価|nikkei)/i, instrument: { symbol: "^NKX", labelJa: "日経平均株価", kind: "index", unit: "円" } },
  { pattern: /(?:NYダウ|ニューヨークダウ|ダウ平均|ダウ工業|dow\s*jones)/i, instrument: { symbol: "^DJI", labelJa: "ダウ平均（NYダウ）", kind: "index", unit: "" } },
  { pattern: /(?:S\s*&\s*P\s*500|S&P|エスアンドピー)/i, instrument: { symbol: "^SPX", labelJa: "S&P 500", kind: "index", unit: "" } },
  { pattern: /(?:ナスダック|nasdaq)/i, instrument: { symbol: "^NDQ", labelJa: "ナスダック総合指数", kind: "index", unit: "" } },
  // Crypto.
  { pattern: /(?:ビットコイン|bitcoin|BTC)/i, instrument: { symbol: "btcusd", labelJa: "ビットコイン（BTC/USD）", kind: "crypto", unit: "ドル" } },
  { pattern: /(?:イーサリアム|ethereum|ETH)/i, instrument: { symbol: "ethusd", labelJa: "イーサリアム（ETH/USD）", kind: "crypto", unit: "ドル" } },
  // Commodities. Bare "金" is too ambiguous; a market-context qualifier is required.
  { pattern: /(?:金価格|ゴールド|金の相場|gold\s+price|XAU)/i, instrument: { symbol: "xauusd", labelJa: "金（XAU/USD）", kind: "commodity", unit: "ドル" } },
  { pattern: /(?:原油価格|原油先物|WTI)/i, instrument: { symbol: "cl.f", labelJa: "原油（WTI先物）", kind: "commodity", unit: "ドル" } },
  // Well-known Japanese listings (name -> TSE code on Stooq, ".jp").
  { pattern: /トヨタ/, instrument: { symbol: "7203.jp", labelJa: "トヨタ自動車（7203）", kind: "stock", unit: "円" } },
  { pattern: /ソニー/, instrument: { symbol: "6758.jp", labelJa: "ソニーグループ（6758）", kind: "stock", unit: "円" } },
  { pattern: /任天堂/, instrument: { symbol: "7974.jp", labelJa: "任天堂（7974）", kind: "stock", unit: "円" } },
  { pattern: /ソフトバンク/, instrument: { symbol: "9984.jp", labelJa: "ソフトバンクグループ（9984）", kind: "stock", unit: "円" } },
  { pattern: /(?:三菱UFJ|MUFG)/i, instrument: { symbol: "8306.jp", labelJa: "三菱UFJフィナンシャル・グループ（8306）", kind: "stock", unit: "円" } },
  { pattern: /キーエンス/, instrument: { symbol: "6861.jp", labelJa: "キーエンス（6861）", kind: "stock", unit: "円" } },
  { pattern: /(?:ファーストリテイリング|ユニクロ)/, instrument: { symbol: "9983.jp", labelJa: "ファーストリテイリング（9983）", kind: "stock", unit: "円" } },
  { pattern: /東京エレクトロン/, instrument: { symbol: "8035.jp", labelJa: "東京エレクトロン（8035）", kind: "stock", unit: "円" } },
  { pattern: /信越化学/, instrument: { symbol: "4063.jp", labelJa: "信越化学工業（4063）", kind: "stock", unit: "円" } },
  { pattern: /日立/, instrument: { symbol: "6501.jp", labelJa: "日立製作所（6501）", kind: "stock", unit: "円" } },
  // Well-known US listings (name -> Stooq ".us" symbol).
  { pattern: /(?:アップル|apple|\bAAPL\b)/i, instrument: { symbol: "aapl.us", labelJa: "アップル（AAPL）", kind: "stock", unit: "ドル" } },
  { pattern: /(?:テスラ|tesla|\bTSLA\b)/i, instrument: { symbol: "tsla.us", labelJa: "テスラ（TSLA）", kind: "stock", unit: "ドル" } },
  { pattern: /(?:エヌビディア|nvidia|\bNVDA\b)/i, instrument: { symbol: "nvda.us", labelJa: "エヌビディア（NVDA）", kind: "stock", unit: "ドル" } },
  { pattern: /(?:マイクロソフト|microsoft|\bMSFT\b)/i, instrument: { symbol: "msft.us", labelJa: "マイクロソフト（MSFT）", kind: "stock", unit: "ドル" } },
  { pattern: /(?:アマゾン|amazon|\bAMZN\b)/i, instrument: { symbol: "amzn.us", labelJa: "アマゾン（AMZN）", kind: "stock", unit: "ドル" } },
  { pattern: /(?:アルファベット|グーグル|google|\bGOOGL?\b)/i, instrument: { symbol: "googl.us", labelJa: "アルファベット（GOOGL）", kind: "stock", unit: "ドル" } },
  { pattern: /(?:メタ|meta\s+platforms|\bMETA\b)/i, instrument: { symbol: "meta.us", labelJa: "メタ（META）", kind: "stock", unit: "ドル" } },
];

const MAX_MARKET_INSTRUMENTS = 5;

/**
 * Extracts the market instruments a question asks about. Only fixed provider
 * symbols are produced — free-form user text is never turned into a symbol,
 * with two bounded exceptions: a 4-digit Japanese listing code in a stock
 * context ("7203の株価") and, as the generic fallback for an FX question
 * that names no pair, USD/JPY (labelled explicitly in the answer, so the
 * assumption is visible rather than hidden). Returns instruments in the
 * order they are mentioned, deduplicated, capped at MAX_MARKET_INSTRUMENTS.
 */
export function extractOriginMarketInstruments(message: string): OriginMarketInstrument[] {
  const text = (message ?? "").normalize("NFKC");
  const found: Array<{ index: number; instrument: OriginMarketInstrument }> = [];
  const seen = new Set<string>();
  const push = (index: number, instrument: OriginMarketInstrument) => {
    if (seen.has(instrument.symbol)) return;
    seen.add(instrument.symbol);
    found.push({ index, instrument });
  };
  for (const rule of MARKET_INSTRUMENT_RULES) {
    const match = rule.pattern.exec(text);
    if (match) push(match.index, rule.instrument);
  }
  // Bounded code form: exactly 4 digits tied to a stock context. Japanese
  // listing codes are 4 characters; Stooq serves them with the ".jp" suffix.
  const codeMatch = text.match(/(\d{4})(?=\s*(?:の|株|株価|の値動き|の現在値))/);
  if (codeMatch && codeMatch.index !== undefined) {
    push(codeMatch.index, {
      symbol: `${codeMatch[1]}.jp`,
      labelJa: `銘柄コード ${codeMatch[1]}（東証）`,
      kind: "stock",
      unit: "円",
    });
  }
  if (found.length === 0 && /(?:為替|ドル|円相場|相場)/.test(text) && /(?:レート|いくら|現在|今|相場)/.test(text)) {
    // An FX question naming no pair is, for a Japanese user, a USD/JPY
    // question in practice; the answer labels the pair explicitly.
    push(0, { symbol: "usdjpy", labelJa: "ドル円（USD/JPY）", kind: "fx", unit: "円" });
  }
  return found
    .sort((a, b) => a.index - b.index)
    .slice(0, MAX_MARKET_INSTRUMENTS)
    .map((entry) => entry.instrument);
}

/* ------------------------------------------------------------------ */
/* FX rate / conversion request parsing (Frankfurter route)            */
/* ------------------------------------------------------------------ */

/**
 * The currencies the deterministic FX route serves: the Frankfurter
 * reference set's majors plus the Asian currencies a Japanese user
 * asks about. Only these fixed codes are ever sent to the provider —
 * free-form user text is never turned into a currency code.
 */
export type OriginFxCurrencyCode =
  | "JPY" | "USD" | "EUR" | "GBP" | "AUD" | "CHF" | "CAD"
  | "CNY" | "KRW" | "HKD" | "NZD" | "SGD" | "THB";

export interface OriginFxRequest {
  /** Source currency: the rate is "1 base = rate quote". */
  base: OriginFxCurrencyCode;
  /** Target currency the rate (and any conversion) is expressed in. */
  quote: OriginFxCurrencyCode;
  /** Amount of base currency to convert, when the question names one. */
  amount: number | null;
  /**
   * Specific past date asked for (YYYY-MM-DD); null asks for the
   * latest published rate. Frankfurter answers a non-business day
   * with the most recent business day's rate and reports that date,
   * which the composed answer states verbatim.
   */
  date: string | null;
}

const FX_CURRENCY_CODES: readonly OriginFxCurrencyCode[] = [
  "JPY", "USD", "EUR", "GBP", "AUD", "CHF", "CAD", "CNY", "KRW", "HKD", "NZD", "SGD", "THB",
];

/**
 * Japanese currency names, longest first within each code so the
 * overlap resolution keeps 豪ドル (AUD) over the ドル (USD) inside it
 * and 日本円 (JPY) over the bare 円.
 */
const FX_CURRENCY_NAMES: ReadonlyArray<{ code: OriginFxCurrencyCode; name: string }> = [
  { code: "NZD", name: "ニュージーランドドル" },
  { code: "AUD", name: "オーストラリアドル" },
  { code: "SGD", name: "シンガポールドル" },
  { code: "USD", name: "アメリカドル" },
  { code: "CAD", name: "カナダドル" },
  { code: "HKD", name: "香港ドル" },
  { code: "USD", name: "米ドル" },
  { code: "AUD", name: "豪ドル" },
  { code: "GBP", name: "英ポンド" },
  { code: "CNY", name: "人民元" },
  { code: "CNY", name: "中国元" },
  { code: "KRW", name: "韓国ウォン" },
  { code: "CHF", name: "スイスフラン" },
  { code: "THB", name: "タイバーツ" },
  { code: "JPY", name: "日本円" },
  { code: "EUR", name: "ユーロ" },
  { code: "GBP", name: "ポンド" },
  { code: "CHF", name: "フラン" },
  { code: "KRW", name: "ウォン" },
  { code: "THB", name: "バーツ" },
  { code: "USD", name: "ドル" },
  { code: "JPY", name: "円" },
];

/**
 * Explicit pair tokens, Japanese and ISO, checked before the generic
 * mention scan. Longest first: 豪ドル円 contains ドル円 as a substring
 * and must win over it.
 */
const FX_PAIR_TOKENS: ReadonlyArray<{ pattern: RegExp; base: OriginFxCurrencyCode; quote: OriginFxCurrencyCode }> = [
  { pattern: /豪ドル円/, base: "AUD", quote: "JPY" },
  { pattern: /ユーロドル/, base: "EUR", quote: "USD" },
  { pattern: /ユーロ円/, base: "EUR", quote: "JPY" },
  { pattern: /ポンド円/, base: "GBP", quote: "JPY" },
  { pattern: /ドル円/, base: "USD", quote: "JPY" },
  { pattern: /円ドル/, base: "JPY", quote: "USD" },
];

/**
 * A rate / conversion demand. Deliberately narrower than the market
 * instrument fallback's: bare politeness (教えて) does not make a
 * lone currency mention a rate question.
 */
const FX_DEMAND =
  /(?:レート|いくら|何円|何ドル|何ユーロ|何ポンド|何ウォン|換算|両替|相場|現在|今の|今日の|最新の)/;

/**
 * A supplied rate equation ("1ドル=150円のとき") makes the question a
 * self-contained calculation, not a lookup — the classifier's
 * deterministic-calculation guard owns it, and the FX route must not
 * re-interpret it as a request for the current rate.
 */
const FX_SUPPLIED_RATE_EQUATION =
  /(?:1\s*(?:ドル|ユーロ|ポンド)\s*=\s*\d|1\s*円\s*=\s*\d|1\s*(?:USD|EUR|GBP)\s*=\s*\d|1\s*JPY\s*=\s*\d)/i;

interface FxCurrencyMention {
  code: OriginFxCurrencyCode;
  index: number;
  /** Amount written directly before this mention ("100ドル"), if any. */
  amount: number | null;
}

function fxAmountBefore(text: string, index: number): number | null {
  const head = text.slice(Math.max(0, index - 20), index);
  const match = head.match(/(\d[\d,]*(?:\.\d+)?)\s*(万|億)?\s*$/);
  if (!match) return null;
  const value = Number((match[1] ?? "").replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  const multiplier = match[2] === "万" ? 10_000 : match[2] === "億" ? 100_000_000 : 1;
  const amount = value * multiplier;
  return Number.isFinite(amount) && amount <= 1e15 ? amount : null;
}

function scanFxCurrencyMentions(text: string): FxCurrencyMention[] {
  const raw: Array<{ code: OriginFxCurrencyCode; index: number; length: number }> = [];
  for (const { code, name } of FX_CURRENCY_NAMES) {
    let from = 0;
    for (;;) {
      const index = text.indexOf(name, from);
      if (index < 0) break;
      raw.push({ code, index, length: name.length });
      from = index + name.length;
    }
  }
  for (const match of text.matchAll(/\b(USD|JPY|EUR|GBP|AUD|CHF|CAD|CNY|KRW|HKD|NZD|SGD|THB)\b/gi)) {
    raw.push({ code: match[1]!.toUpperCase() as OriginFxCurrencyCode, index: match.index, length: match[1]!.length });
  }
  // Longest match wins at any position (豪ドル over ドル, 日本円 over 円);
  // overlapping shorter matches inside an accepted span are dropped.
  raw.sort((a, b) => a.index - b.index || b.length - a.length);
  const mentions: FxCurrencyMention[] = [];
  let coveredUntil = -1;
  for (const candidate of raw) {
    if (candidate.index < coveredUntil) continue;
    coveredUntil = candidate.index + candidate.length;
    mentions.push({
      code: candidate.code,
      index: candidate.index,
      amount: fxAmountBefore(text, candidate.index),
    });
  }
  return mentions;
}

function fxTokyoDateString(nowMs: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(nowMs));
}

function fxShiftDateString(dateString: string, deltaDays: number): string {
  const [year, month, day] = dateString.split("-").map(Number);
  const shifted = new Date(Date.UTC(year!, month! - 1, day! + deltaDays));
  return shifted.toISOString().slice(0, 10);
}

/**
 * The date an FX question asks about, as YYYY-MM-DD; null for
 * "latest". An explicit date that is not a real calendar date, lies
 * in the future, or predates the provider's history (1948) makes the
 * whole request unparseable (undefined sentinel via `invalid`), so
 * the caller falls through instead of silently answering with a
 * different day's rate.
 */
function parseFxDate(text: string, nowMs: number): { date: string | null; invalid: boolean } {
  const today = fxTokyoDateString(nowMs);
  const explicit = text.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/) ?? text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (explicit) {
    const year = Number(explicit[1]);
    const month = Number(explicit[2]);
    const day = Number(explicit[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    const real = probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
    const date = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (!real || date > today || date < "1948-01-01") return { date: null, invalid: true };
    return { date, invalid: false };
  }
  // 一昨日 contains 昨日 as a substring, so it is checked first.
  if (/(?:一昨日|おととい)/.test(text)) return { date: fxShiftDateString(today, -2), invalid: false };
  if (/昨日/.test(text)) return { date: fxShiftDateString(today, -1), invalid: false };
  return { date: null, invalid: false };
}

/**
 * Parses a question into the deterministic FX route's request, or
 * null when the question is not an FX rate / conversion question this
 * route can serve exactly. Only fixed currency codes, an optional
 * amount, and an optional date are extracted — the provider request
 * is built from these alone, so no user text ever leaves the server.
 *
 * Shapes served: an explicit pair ("ドル円はいくら", "ユーロ円の
 * レート"), a "1 X = ? Y" ask ("1ドル何円？"), an amount conversion
 * ("100ドルは日本円でいくら", "50ユーロを円に換算して"), a single
 * currency against the yen default ("ユーロのレートは？"), a bare
 * 為替 question (USD/JPY, labelled as such in the answer, mirroring
 * the market route's standing fallback), each optionally pinned to a
 * date ("2024年1月5日のドル円", "昨日のユーロ円").
 */
export function parseOriginFxRequest(message: string, nowMs: number = Date.now()): OriginFxRequest | null {
  const text = (message ?? "").normalize("NFKC").trim();
  if (!text) return null;
  if (FX_SUPPLIED_RATE_EQUATION.test(text)) return null;
  const { date, invalid } = parseFxDate(text, nowMs);
  if (invalid) return null;
  const demand = FX_DEMAND.test(text);

  for (const token of FX_PAIR_TOKENS) {
    const match = token.pattern.exec(text);
    if (!match) continue;
    // The amount belongs to the base currency wherever it is written:
    // directly before the pair token ("100ドル円") or before a later
    // mention of the base ("ドル円で、100ドルはいくら").
    const amount = fxAmountBefore(text, match.index)
      ?? scanFxCurrencyMentions(text).find((mention) => mention.code === token.base && mention.amount !== null)?.amount
      ?? null;
    return { base: token.base, quote: token.quote, amount, date };
  }
  const isoPair = text.match(/\b(USD|JPY|EUR|GBP|AUD|CHF|CAD|CNY|KRW|HKD|NZD|SGD|THB)\s*\/\s*(USD|JPY|EUR|GBP|AUD|CHF|CAD|CNY|KRW|HKD|NZD|SGD|THB)\b/i)
    ?? text.match(/\b(USD|EUR|GBP|AUD|CHF|CAD|CNY|KRW|HKD|NZD|SGD|THB)(JPY|USD|EUR|GBP|AUD|CHF|CAD|CNY|KRW|HKD|NZD|SGD|THB)\b/i);
  if (isoPair) {
    const base = isoPair[1]!.toUpperCase() as OriginFxCurrencyCode;
    const quote = isoPair[2]!.toUpperCase() as OriginFxCurrencyCode;
    if (base !== quote && FX_CURRENCY_CODES.includes(base) && FX_CURRENCY_CODES.includes(quote)) {
      return { base, quote, amount: fxAmountBefore(text, isoPair.index ?? 0), date };
    }
  }

  const mentions = scanFxCurrencyMentions(text);
  const distinct: OriginFxCurrencyCode[] = [];
  for (const mention of mentions) {
    if (!distinct.includes(mention.code)) distinct.push(mention.code);
  }

  if (distinct.length >= 2) {
    const amountMention = mentions.find((mention) => mention.amount !== null);
    if (!amountMention && !demand) return null;
    // The currency carrying the amount is what gets converted; with
    // no amount, mention order decides ("ユーロとドルのレート").
    const base = amountMention ? amountMention.code : distinct[0]!;
    const quote = distinct.find((code) => code !== base)!;
    return { base, quote, amount: amountMention && amountMention.code === base ? amountMention.amount : null, date };
  }

  if (distinct.length === 1) {
    const only = distinct[0]!;
    if (only === "JPY") {
      // A yen-only mention is a rate question only in an explicit FX
      // framing ("円相場", "為替"); the pair is then USD/JPY, the
      // standing default, and the answer labels it explicitly.
      if (/(?:為替|円相場)/.test(text) && demand) return { base: "USD", quote: "JPY", amount: null, date };
      return null;
    }
    if (!demand) return null;
    const amount = mentions.find((mention) => mention.code === only)?.amount ?? null;
    return { base: only, quote: "JPY", amount, date };
  }

  // No currency named at all: a bare 為替 question is USD/JPY (the
  // market route's standing fallback, labelled in the answer).
  if (/(?:為替)/.test(text) && demand) return { base: "USD", quote: "JPY", amount: null, date };
  return null;
}

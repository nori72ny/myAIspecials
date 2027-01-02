/**
 * Deterministic rank-list answer for rank-order questions
 * (2027-01-01 production remeasurement, lake ranking L1/L2;
 * 2027-01-02 external inspection, lake/mountain ranking Q1-Q3).
 *
 * Production shape of the failure: the synthesis instruction never
 * asked for a rank list, the atomic-claim gate rejects any rank
 * claim the excerpts do not support verbatim, and the fallback
 * reconstruction then dumped verbatim excerpts (PARTIAL) — correct
 * facts were readable in the excerpts (「琵琶湖、霞ヶ浦に次いで
 * 日本で3番目」) but never presented in the requested shape, and
 * out-of-scope excerpts (foreign / subcategory lakes) rode along
 * on question-key relevance alone.
 *
 * The 2027-01-02 external inspection (6.2/10, no major factual
 * defect) showed the remaining structural holes:
 *  - Q3 (mountains by height) fell back to the excerpt dump with
 *    an out-of-scope mountain mixed in: a rank-table page
 *    (日本の山一覧（高さ順）) states ranks as table rows
 *    (「順位 山名 よみ 標高/m 1 富士山 ふじさん 3776.14 …」),
 *    which carry neither the scope word (日本) nor a rank word
 *    (位 / 番目) in the row itself, so every row was discarded;
 *    富士山's own superlative form (日本最高峰) was not read
 *    either, and 「2位は北岳」 list prose was rejected because
 *    the name capture swallowed the particle は.
 *  - Q1/Q2 (lakes) kept unrelated sources in the source list and
 *    stated no area value / no 1st-2nd breakdown: the source list
 *    was every retrieved source, and a value stated in a sibling
 *    sentence of the same source never rode the rank entry.
 *
 * This module closes the deterministic side: for a rank-order
 * question it reads ONLY explicit rank statements out of the
 * retrieved excerpts — prose rank statements AND validated
 * rank-table rows — and renders them as 「N位 名称（値）」.
 * Discipline, by construction:
 *  - a rank is stated only when an excerpt states it (explicit
 *    N番目 / N位, a validated table row under a 順位 header, an
 *    unqualified superlative for rank 1, 「Xに次ぐ」 for the slot
 *    right after the named predecessors, or the sole remaining
 *    slot before an explicit rank — elimination, never list-order
 *    guessing);
 *  - table rows are accepted only as a structurally validated
 *    sequence (competition ranking 1,2,3,3,5… with values
 *    monotone in the asked direction) under a header that names
 *    the rank column and the asked metric, on a page whose title
 *    or excerpt carries the asked scope — a stray number-name
 *    pair in prose is not a table;
 *  - ties are real ranks: two names at one rank stand when the
 *    evidence ties them (equal stated values, or a validated
 *    table sequence), and are dropped as a conflict otherwise;
 *  - names an excerpt places ahead of a ranked subject without
 *    fixing their own ranks are shown as an unresolved upper
 *    group, not assigned invented ranks;
 *  - qualified superlatives (subcategory / region / group scope:
 *    日本最大の汽水湖, 長野県内最大, 五大湖のうち最大 …) never
 *    become rank 1 of the asked scope;
 *  - a value rides only when the same excerpt states it for that
 *    subject (same sentence, sibling sentence of the same source,
 *    or the table row's metric column); a unit or as-of date
 *    rides only when the same excerpt states it explicitly
 *    (table header unit, 「2025年10月1日時点」); nothing is
 *    computed or remembered;
 *  - conflicting rank assignments are dropped, gaps are named,
 *    anything past the confirmed range is said to be unconfirmed
 *    instead of being filled, and the caller is told exactly
 *    which sources contributed so the source list can be limited
 *    to those.
 *
 * The 2027-01-02 re-inspection (7.7/10, one major defect) showed
 * the next structural holes, closed below:
 *  - citation correspondence was assumed, not checked: an
 *    elimination-derived rank (霞ヶ浦 = 2nd) cited only the
 *    サロマ湖 page, which states neither that rank nor the
 *    rank-1 fact the derivation also used. Every rendered entry
 *    now passes a mechanical check — the name, the rank
 *    expression, and the value digits must exist in the cited
 *    source's own text — and an elimination cites ALL sources
 *    its derivation used, says it is a derivation, and falls
 *    back to the unresolved upper group when any leg of the
 *    derivation cannot be verified;
 *  - a definition-different value (富士山's 三角点 elevation
 *    3775.56m) was presented as the plain height. A qualified
 *    value （三角点 / 水準点 / …) now rides only with its
 *    definition note attached, and a 最高地点 value stated in
 *    the same source is preferred over it;
 *  - the rank-table reader was narrow (first 順位 header only,
 *    2-digit ranks, kanji/kana names only, short row window,
 *    few metric columns, no glued rows, no numbered-list or
 *    name-before-rank prose), so confirmed ranges stayed short.
 *    The reader is widened without guessing: every header
 *    candidate is tried, sequences are still structurally
 *    validated, and nothing is filled from list order alone.
 *
 * The next re-inspection (4.8/10, one major defect, regressing
 * from 7.7) showed Q1 landing on the excerpt dump again and
 * Q2/Q3 confirmed ranges staying short. The structural causes
 * closed across this module, the router's final assembly,
 * source selection, and Wikipedia excerpt enrichment:
 *  - the rank landing was conditional (precedence blockers and
 *    a publication-gate hold could each silently return the
 *    partial excerpt list as the final answer), so the router
 *    now guarantees a rank-order question lands in rank form
 *    or rank-form abstention, never the excerpt list;
 *  - the list page that states the whole ranking was dropped
 *    at selection (duplicate-domain / over-limit) behind
 *    out-of-scope articles, and when selected its excerpt was
 *    the article's first 2,000 chars (intro prose), so the
 *    table rows never reached this reader;
 *  - an ahead group whose names exactly fill the open slots
 *    and each carry a stated comparable value now resolves by
 *    value-ordered elimination (citing every leg), instead of
 *    staying an unresolved upper group.
 * No model, no network: pure over the kept sources.
 */
import type { OriginResearchSource } from "../legacy/originResearchSource.js";

const RANK_REQUEST_PATTERN =
  /(大きい順|小さい順|高い順|低い順|多い順|少ない順|重い順|軽い順|順位|ランキング|面積順|人口順|標高順|順に(教えて|並べ|紹介|挙げ|示し)|トップ\s*\d|上位\s*\d|ベスト\s*\d|ranking|largest first|smallest first|in order of)/i;

/** A bare numeric sort (「3、1、2を小さい順に並べて」) is arithmetic, not research. */
const BARE_NUMERIC_SORT_PATTERN =
  /^[\d\s,，、.．]+を?(小さい順|大きい順|昇順|降順)に?(並べて|並べ|して|教えて)?[ください。．\s]*$/;

export function isRankOrderQuestion(question: string): boolean {
  const text = (question ?? "").normalize("NFKC").trim();
  if (!text || BARE_NUMERIC_SORT_PATTERN.test(text)) return false;
  return RANK_REQUEST_PATTERN.test(text);
}

/**
 * Whether a candidate final answer is actually in rank form
 * (2027-01-02 re-inspection, 4.8/10, one major defect): Q1's
 * final answer was a source-excerpt list with out-of-scope
 * lakes mixed in, not a ranking at all. A rank-order question's
 * final answer must state ranks (「1位 …」/「2番目」) or abstain
 * in rank form; anything else — an excerpt dump, a scalar
 * template, a non-rank synthesis draft — must not land.
 */
export function rankAnswerHasRankForm(text: string): boolean {
  const normalized = (text ?? "").normalize("NFKC");
  return /\d{1,3}\s*位/.test(normalized)
    || /\d{1,3}\s*番目/.test(normalized)
    || normalized.includes("順位の形で確認できた項目がありませんでした");
}

/**
 * A page whose title says it IS a ranking/list （日本の湖沼一覧,
 * 日本の山一覧（高さ順）, …): for a rank-order question this is
 * the page that states the whole ranking, so selection and
 * excerpt enrichment treat it as such instead of letting it
 * fall to the duplicate-domain / over-limit drop behind
 * out-of-scope articles (Q1: 日本の湖沼一覧 was in the pool
 * and not selected, while 五大湖・桧原湖・氷底湖 were).
 */
export function isRankListPageTitle(title: string): boolean {
  const normalized = (title ?? "").normalize("NFKC");
  return /(一覧|ランキング|順位)/.test(normalized)
    || /[（(][^）)]*順[）)]/.test(normalized)
    || /(面積順|高さ順|標高順|人口順|長さ順|深さ順|大きい順|高い順)/.test(normalized);
}

/**
 * Compose an excerpt from a list page's full plain-text
 * extract that actually contains the rank table: the lead
 * (scope wording) plus the segment starting at the first
 * 順位/ランキング header, bounded. The standing enrichment
 * takes the extract's first 2,000 chars, which on a list page
 * is intro prose — the table rows the rank reader needs sit
 * past it, so Q2/Q3 confirmed only the ranks prose stated
 * (3位+上位 group / 1位 only) although the list page itself
 * was retrieved. Returns null when the extract carries no
 * rank header at all (the caller keeps its excerpt).
 */
export function composeRankTableExcerpt(extract: string, maxChars = 8000): string | null {
  const text = (extract ?? "").replace(/\r/g, "");
  if (!text) return null;
  const headerAt = text.search(/順位|ランキング/);
  if (headerAt < 0) return null;
  const lead = text.slice(0, 600).replace(/\s+/g, " ").trim();
  const segment = text
    .slice(Math.max(0, headerAt - 200), headerAt + maxChars)
    .replace(/\s+/g, " ")
    .trim();
  if (!segment) return null;
  const composed = lead && !segment.startsWith(lead.slice(0, 60))
    ? `${lead} ${segment}`
    : segment;
  return composed.slice(0, maxChars + 600);
}

/**
 * The synthesis-stage contract line for a rank-order question, so
 * the model draft itself takes the requested shape (and only
 * states ranks the excerpts support, which is what the claim gate
 * judges). Empty string for non-rank questions: byte-identical
 * prompts outside this shape.
 */
export function rankOrderSynthesisContract(question: string, language: "ja" | "en"): string {
  if (!isRankOrderQuestion(question)) return "";
  return language === "en"
    ? "This question asks for a ranking. Present the answer as a rank list (\"1. Name (value)\"), stating only ranks and values the provided sources explicitly support, each with its citation; rows of a ranking table in the sources count as rank evidence. A citation must correspond to its claim: the cited source itself must contain the name, the rank expression, and the value; never attach a source that does not state them. A rank derived by elimination must cite every source the derivation used and say it was derived by elimination; if any leg cannot be verified, leave that rank unconfirmed. A value measured under a different definition (e.g. a triangulation-point elevation instead of the highest point) may be shown only with that definition noted, and a highest-point value from the same source is preferred. Attach a unit or as-of date to a value only when the same source states it. If the sources confirm only part of the ranking, list that part and say the rest could not be confirmed; never fill unconfirmed ranks from memory, do not include entries outside the asked scope (other countries, subcategories, or regions) in the list, and list in the sources section only the sources that actually support the listed ranks."
    : "この質問は順位を尋ねています。結論は「1位 名称（値）」の順位リスト形式で示し、順位と値は出典情報が明示する範囲だけを引用付きで述べてください。出典内の順位表・一覧表の行（順位・名称・値の並び）も順位の根拠として使ってください。引用は主張と対応させてください。引用する出典自体に名称・順位の表現・値が含まれていない出典は付けないでください。消去法で導いた順位は、導出に使った全ての出典を併記し、消去法であることを明示してください。導出の根拠が揃わない順位は未確認としてください。三角点の標高のように定義の異なる値は、その定義を注記できる場合だけ提示し、同じ出典に最高地点の値があればそちらを優先してください。値には、同じ出典が明示する単位・基準日（○年○月○日時点など）だけを付けてください。出典で一部しか確認できない場合は、確認できた範囲だけを列挙し、残りは確認できなかったと明示してください。確認できない順位を記憶で補ったり、質問の範囲外（外国のもの・下位分類・特定地域だけのもの）を順位リストに混ぜたりしないでください。出典一覧には、列挙した順位の根拠になった出典だけを載せてください。";
}

type EvidenceKind = "table" | "list" | "explicit" | "superlative" | "follows" | "elimination";

interface RankEntry {
  rank: number;
  name: string;
  value?: string;
  /** Definition note for a qualified value (「三角点の標高」/「最高地点」). */
  valueNote?: string;
  /** Definition priority of the value: 最高地点 3 > plain 2 > qualified 1. */
  valuePriority?: number;
  /** Source that states the value, when it is not the rank's own. */
  valueSourceIndex?: number;
  /** Explicit as-of wording from the same excerpt (「2025年10月1日時点」). */
  asOf?: string;
  sourceIndex: number;
  /** Every source this claim rests on (elimination cites them all). */
  sourceIndices: number[];
  /** The evidence itself ties this rank (validated table sequence). */
  tieExplicit?: boolean;
  evidence: EvidenceKind;
  /** Normalized evidence text the claim was read from (mechanical check). */
  evidenceText: string;
  /** Rendered derivation note for an elimination-derived rank. */
  derivation?: string;
}

interface AheadGroup {
  names: string[];
  /** The explicit rank these names sit above. */
  aboveRank: number;
  sourceIndex: number;
  /** Normalized sentence that places these names above the rank. */
  evidenceText: string;
}

const METRIC_NOUNS = [
  "流域面積", "面積", "人口密度", "人口", "最高地点", "標高", "海抜", "高度", "高さ",
  "全長", "長さ", "延長", "貯水容量", "貯水量", "規模", "売上高", "売上", "営業利益",
  "従業員数", "乗降客数", "最大水深", "水深", "深さ", "幅", "重さ", "速度", "周囲長", "堤高",
];
const GENERIC_TITLES = /(一覧|リスト|ランキング|とは|について)$/;
const VALUE_UNITS = "平方キロメートル|キロメートル|平方メートル|メートル|ヘクタール|km²|km2|㎢|km|ha|m|人|円|トン|％|%";
/**
 * Definitions that differ from the plain asked metric: a value
 * measured this way （三角点の標高 vs 最高地点） may ride only
 * with the definition noted, never as the plain value.
 */
const DEFINITION_QUALIFIERS = ["三角点", "水準点", "基準点", "観測点", "満水位", "常時満水位", "堤頂"];

function normalizeExcerpt(text: string): string {
  // Wikipedia excerpts arrive with token spacing (「日本 最大の面積」);
  // rank statements are matched on the space-free form. Names and
  // values in this domain carry no meaningful spaces.
  return (text ?? "").normalize("NFKC").replace(/\s+/g, "");
}

function cleanName(raw: string): string | null {
  const name = raw
    .replace(/^[「『（(]+|[」』）)]+$/g, "")
    .replace(/[※＊*]\d*$/g, "")
    .replace(/(です|である|だ)$/g, "")
    .trim();
  if (name.length < 2 || name.length > 24) return null;
  if (/[はがをにのへとでもや、。・：:0-9０-９（()）]/.test(name)) return null;
  return name;
}

function subjectOf(sentence: string, source: OriginResearchSource): string | null {
  const lead = /^([^、。\n（(]{2,24}?)(?:[（(][^）)]*[）)])?は/.exec(sentence);
  if (lead) {
    const name = cleanName(lead[1]);
    // 「面積は約152…」 names the metric, not the subject: the
    // statement is about the source's own topic.
    if (name && !METRIC_NOUNS.includes(name)) return name;
  }
  const title = cleanName((source.title ?? "").replace(/[（(][^）)]*[）)]/g, ""));
  if (title && !GENERIC_TITLES.test(title)) return title;
  return null;
}

/** The metric the question ranks by, when it names one. */
function metricOfQuestion(question: string): string | null {
  for (const metric of ["流域面積", "面積", "標高", "人口", "全長", "長さ", "深さ", "貯水量", "売上高", "売上", "重さ", "速度", "高さ"]) {
    if (question.includes(metric)) return metric;
  }
  if (/(高い順|低い順)/.test(question)) return "標高";
  if (/(多い順|少ない順)/.test(question)) return "人口";
  if (/(長い順|短い順)/.test(question)) return "長さ";
  if (/(深い順|浅い順)/.test(question)) return "深さ";
  if (/(重い順|軽い順)/.test(question)) return "重さ";
  if (/(速い順|遅い順)/.test(question)) return "速度";
  return null;
}

interface ValueInfo {
  value: string;
  note?: string;
  /** 最高地点 3 > plain 2 > definition-qualified （三角点 etc.) 1. */
  priority: number;
}

const VALUE_BODY = `約?[\\d,]+(?:\\.\\d+)?(?:${VALUE_UNITS})`;

/**
 * The value a sentence states for its subject, definition-aware:
 * 「標高3775.56m（三角点）最高地点3776.14m」 yields the
 * 最高地点 value; a lone 三角点 value yields that value WITH
 * its definition note, never as the plain height. The asked
 * metric's candidates win over other metrics'; within one
 * metric the highest definition priority wins.
 */
function extractValue(sentence: string, metric: string | null): ValueInfo | undefined {
  const metrics = metric ? [metric, ...METRIC_NOUNS.filter((m) => m !== metric)] : METRIC_NOUNS;
  for (const noun of metrics) {
    const candidates: ValueInfo[] = [];
    const anchored = new RegExp(`${noun}(?:は|：|:)?(${VALUE_BODY})`, "g");
    for (const match of sentence.matchAll(anchored)) {
      const at = match.index ?? 0;
      const before = sentence.slice(Math.max(0, at - 14), at);
      const after = sentence.slice(at + match[0].length, at + match[0].length + 14);
      const qualifier = DEFINITION_QUALIFIERS.find(
        (word) => before.includes(word) || after.includes(word),
      );
      if (noun === "最高地点" || before.includes("最高地点")) {
        candidates.push({ value: match[1], note: "最高地点", priority: 3 });
      } else if (qualifier) {
        candidates.push({ value: match[1], note: `${qualifier}の${noun}`, priority: 1 });
      } else {
        candidates.push({ value: match[1], priority: 2 });
      }
    }
    // Bare qualified form without the metric noun:
    // 「三角点は3775.56m」「三角点の標高は3775.56m」 (the latter
    // is also caught above; this covers the former).
    if ((noun === "標高" || noun === "高さ") && (!metric || metric === "標高" || metric === "高さ")) {
      for (const word of DEFINITION_QUALIFIERS) {
        const bare = new RegExp(`${word}(?:の標高)?(?:は|：|:)?(${VALUE_BODY})`, "g");
        for (const match of sentence.matchAll(bare)) {
          candidates.push({ value: match[1], note: `${word}の標高`, priority: 1 });
        }
      }
      const highest = new RegExp(`最高地点(?:の標高)?(?:は|：|:)?(${VALUE_BODY})`, "g");
      for (const match of sentence.matchAll(highest)) {
        candidates.push({ value: match[1], note: "最高地点", priority: 3 });
      }
    }
    if (candidates.length > 0) {
      return candidates.sort((a, b) => b.priority - a.priority)[0];
    }
  }
  return undefined;
}

/**
 * A parenthetical after a listed name is a value only when it
 * carries a number with a unit （滋賀県） is not a value);
 * a definition word inside it becomes the value's note.
 */
function parentheticalValue(raw: string | undefined): ValueInfo | undefined {
  if (!raw) return undefined;
  const body = new RegExp(`(${VALUE_BODY})`).exec(raw);
  if (!body) return undefined;
  if (raw.includes("最高地点")) return { value: body[1], note: "最高地点", priority: 3 };
  const qualifier = DEFINITION_QUALIFIERS.find((word) => raw.includes(word));
  if (qualifier) return { value: body[1], note: `${qualifier}の標高`, priority: 1 };
  return { value: body[1], priority: 2 };
}

/**
 * An as-of date the excerpt itself states as the value's basis
 * (「2025年10月1日時点」「2026年3月31日版」「基準日：2025年10月1日」).
 * A bare date (publication day etc.) is not a basis and never rides.
 */
function asOfIn(text: string): string | undefined {
  const normalized = (text ?? "").normalize("NFKC").replace(/\s+/g, "");
  const basis = /(20\d{2}年\d{1,2}月\d{1,2}日(?:時点|版|現在))/.exec(normalized);
  if (basis) return basis[1];
  const labeled = /基準日[：:]?(20\d{2}年\d{1,2}月\d{1,2}日)/.exec(normalized);
  if (labeled) return `${labeled[1]}時点`;
  return undefined;
}

/**
 * Whether a superlative in this sentence is qualified to a
 * narrower scope than the question asks about (subcategory,
 * region, or group), and so must not become rank 1.
 */
function superlativeIsQualified(sentence: string): boolean {
  if (/のうち[^。]{0,16}(最大|最小|最高|最低|最も|一番)/.test(sentence)) return true;
  if (/(県内|市内|道内|府内|町内|村内|区内)(で)?(最大|最小|最高|最低|最も|一番)/.test(sentence)) return true;
  const deha = /([^、。]{1,14})では日本(最大|最小|最高|最低)/.exec(sentence);
  if (deha && deha[1] !== "日本") return true;
  // 「日本最大の汽水湖」 is a subcategory; 「日本最大の湖」 /
  // 「日本最大の面積…」 is the asked scope itself.
  const ofNoun = /(?:日本国内|国内|日本)(?:最大|最小|最高|最低)の([^、。]{1,12})/.exec(sentence);
  if (ofNoun) {
    const noun = ofNoun[1];
    const scopeNoun = [...METRIC_NOUNS, "湖", "山", "峰", "川", "河川", "島", "都市", "湖沼", "山岳"]
      .some((allowed) => noun === allowed || noun.startsWith(`${allowed}で`) || noun.startsWith(`${allowed}と`)
        || noun.startsWith(`${allowed}を`) || noun.startsWith(`${allowed}に`) || noun.startsWith(`${allowed}は`));
    if (!scopeNoun) return true;
  }
  if (/(最大|最小|最高|最低)の(汽水湖|人造湖|火山性|堰止湖|ダム湖|淡水湖|カルデラ湖|独立峰)/.test(sentence)) return true;
  if (/日本で最も(大きい|小さい|高い|低い)[^、。]{0,10}(性の|型の)/.test(sentence)) return true;
  return false;
}

function superlativePattern(scope: string | null, ascending: boolean): RegExp {
  // 国内 / 日本国内 name the same scope as 日本 for a
  // Japan-scoped question （国内最大・国内最高峰）.
  const s = scope === "日本" ? "(?:日本国内|国内|日本)" : (scope ?? "");
  // Direction-aware superlative forms. Mountains say 日本最高峰 /
  // 日本で一番高い, lakes 日本最大 / 日本で最も大きい; reading
  // only 最大 missed the mountain form entirely (Q3).
  return ascending
    ? new RegExp(`${s}(?:最小|最低|最少)|${s}で(?:最も|一番)(?:小さい|低い|少ない)|${s}一(?:小さい|低い)`)
    : new RegExp(`${s}(?:最大|最高峰|最高|最多)|${s}で(?:最も|一番)(?:大きい|高い|多い)|${s}一(?:大きい|高い)`);
}

/**
 * Rank-table rows from one excerpt (日本の山一覧（高さ順） /
 * 日本の湖沼一覧 shape): a header naming 順位 + a name column +
 * the asked metric column, then rows of
 * 「rank name reading … value …」 (pipe- or space-separated, as
 * the excerpt flattens them). Rows carry neither the scope word
 * nor 位, so the header + page scope + sequence structure are
 * the evidence: competition ranking (1,2,3,3,5…) with values
 * monotone in the asked direction. Anything that does not form
 * such a sequence is not read as a table.
 *
 * Reading range (2027-01-02 re-inspection): every 順位 /
 * ランキング header candidate in the excerpt is tried (intro
 * prose may mention 順位 before the real header), ranks may be
 * 3-digit, names may carry hiragana, a row's value may sit up
 * to 24 tokens after its name (wide tables), metric columns
 * cover the common ranking metrics with their aliases
 * （標高/高さ/海抜, 長さ/全長, 深さ/最大水深…), a 最高地点
 * column is preferred over a plain 標高 column and a
 * 三角点 column keeps its definition note, and rows glued
 * together without spaces (「1富士山ふじさん3776.14」) are
 * read by their rank+name+reading+value shape. The sequence
 * validation is unchanged: widening the reader never guesses
 * a rank the structure does not state.
 */
interface TableRow {
  rank: number;
  name: string;
  value?: string;
  valueNote?: string;
  valuePriority?: number;
  numeric?: number;
  evidenceText: string;
}

const METRIC_ALIASES: Record<string, string[]> = {
  "標高": ["最高地点", "標高", "高さ", "海抜", "高度"],
  "高さ": ["最高地点", "高さ", "標高", "海抜", "高度"],
  "長さ": ["長さ", "全長", "延長"],
  "全長": ["全長", "長さ", "延長"],
  "深さ": ["深さ", "最大水深", "水深"],
  "売上": ["売上高", "売上"],
  "売上高": ["売上高", "売上"],
};

/** Longest structurally validated competition-ranking sequence. */
function validateTableRows(rows: TableRow[], ascending: boolean): TableRow[] {
  let best: TableRow[] = [];
  for (let start = 0; start < rows.length; start += 1) {
    const sequence: TableRow[] = [rows[start]];
    for (let i = start + 1; i < rows.length; i += 1) {
      const prev = sequence[sequence.length - 1];
      const row = rows[i];
      if (row.name === prev.name && row.rank === prev.rank) continue;
      const tiedCount = sequence.filter((item) => item.rank === prev.rank).length;
      const rankOk = row.rank === prev.rank || row.rank === prev.rank + tiedCount;
      if (!rankOk) break;
      if (row.rank === prev.rank
        && prev.numeric !== undefined && row.numeric !== undefined
        && prev.numeric !== row.numeric) break;
      if (prev.numeric !== undefined && row.numeric !== undefined) {
        if (ascending ? row.numeric < prev.numeric : row.numeric > prev.numeric) break;
      }
      sequence.push(row);
    }
    if (sequence.length > best.length) best = sequence;
  }
  return best;
}

function extractTableEntries(input: {
  source: OriginResearchSource;
  sourceIndex: number;
  scope: string | null;
  metric: string | null;
  ascending: boolean;
}): RankEntry[] {
  const { source, sourceIndex, scope, metric, ascending } = input;
  const raw = (source.excerpt ?? "").normalize("NFKC");
  const title = source.title ?? "";
  // The page must carry the asked scope (title or excerpt): rows
  // themselves never do, so without this a foreign ranking table
  // could answer a Japan-scoped question.
  if (scope && !title.includes(scope) && !raw.includes(scope)) return [];
  const flat = raw.replace(/\s+/g, "");
  if (!/(順位|ランキング)/.test(flat)) return [];
  const asOf = asOfIn(raw);
  const tokens = raw.split(/[\s|｜]+/).map((token) => token.trim()).filter(Boolean);
  const rankToken = /^(\d{1,3})位?$/;
  const numericToken = /^約?[\d,]+(?:\.\d+)?(?:km²|km2|㎢|平方キロメートル|キロメートル|メートル|km|ha|m|人|円|トン|％|%)?$/;
  const headerWords = new Set([
    "順位", "ランキング", "山名", "湖沼", "湖名", "名称", "名前", "読み方", "よみ", "読み",
    "都道府県", "山系", "地方", "所在地", "備考", "出典", ...METRIC_NOUNS,
  ]);
  const nameToken = (token: string): string | null => {
    const stripped = token
      .replace(/\*\*/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/〈[^〉]*〉/g, "")
      .replace(/[（(][^）)]*[）)]/g, "")
      .replace(/[※＊*]\d*$/g, "");
    if (!/^[一-龥ぁ-んァ-ヶー・]{2,20}$/.test(stripped)) return null;
    if (headerWords.has(stripped)) return null;
    if (/(県|府|都|道)$/.test(stripped) && stripped.length <= 4) return null;
    return cleanName(stripped);
  };

  // Every header candidate: intro prose mentioning 順位 must not
  // shadow the real table header later in the excerpt.
  const headerStarts: number[] = [];
  for (const match of flat.matchAll(/順位|ランキング/g)) {
    headerStarts.push(match.index ?? 0);
  }

  let bestEntries: RankEntry[] = [];
  for (const headerAt of headerStarts) {
    const afterHeader = flat.slice(headerAt);
    // The header ends at the first plausible row (rank + name +
    // reading/value). Requiring the trailing digit keeps a
    // header unit number (「面積（km2）最大の深さ」) from
    // posing as the first row and truncating the header.
    const headerEnd = afterHeader.search(
      /\d{1,3}位?[一-龥ァ-ヶー・]{2,16}(?:[ぁ-んー]{2,16})?\d/,
    );
    const header = headerEnd > 0 ? afterHeader.slice(0, headerEnd) : afterHeader.slice(0, 200);
    // A name column must be named in the header itself
    // （山名 / 湖沼 / 河川名 / 名称 …), not merely somewhere
    // in the excerpt.
    if (!/(?:[一-龥ァ-ヶ]{1,8}名|湖沼|名称|名前|山岳|河川|島嶼)/.test(header)) continue;
    const headerMetrics = METRIC_NOUNS
      .map((name) => ({ name, at: header.indexOf(name) }))
      .filter((item) => item.at >= 0)
      .sort((a, b) => a.at - b.at);
    if (headerMetrics.length === 0) continue;
    // The asked metric must be a column (aliases name one
    // column; 最高地点 is preferred when both it and a plain
    // 標高 column exist).
    const wanted = metric ? (METRIC_ALIASES[metric] ?? [metric]) : null;
    const target = wanted
      ? wanted.map((name) => headerMetrics.find((item) => item.name === name)).find(Boolean)
      : headerMetrics[0];
    if (!target) continue;
    // The value's position among the row's bare numbers counts
    // every numeric column in the header （緯度/経度 included),
    // not only metric columns, or a wide table's latitude
    // would be read as its elevation.
    const numericColumns = [...METRIC_NOUNS, "緯度", "経度"]
      .map((name) => ({ name, at: header.indexOf(name) }))
      .filter((item) => item.at >= 0)
      .sort((a, b) => a.at - b.at || b.name.length - a.name.length)
      .filter((item, index, all) => index === 0
        || item.at >= all[index - 1].at + all[index - 1].name.length);
    const numericOffset = Math.max(0, numericColumns.findIndex(
      (column) => target.at >= column.at && target.at < column.at + column.name.length,
    ));
    // Unit the header itself states for the target column
    // (「標高/m」「面積（km²）」「標高（m）」); none stated, none shown.
    const unitMatch = new RegExp(`${target.name}[（(/]?(${VALUE_UNITS})[）)]?`).exec(header.slice(target.at));
    const unit = unitMatch ? unitMatch[1] : "";
    // Definition of the target column itself: a 三角点標高
    // column keeps its note; a 最高地点 column says so.
    const beforeTarget = header.slice(Math.max(0, target.at - 4), target.at);
    const columnQualifier = DEFINITION_QUALIFIERS.find((word) => beforeTarget.includes(word));
    const valueNote = target.name === "最高地点"
      ? "最高地点"
      : columnQualifier ? `${columnQualifier}の${target.name}` : undefined;
    const valuePriority = target.name === "最高地点" ? 3 : columnQualifier ? 1 : 2;
    const rowValue = (picked: string): Partial<TableRow> => ({
      value: `${valueNote ? "" : target.name}${picked}${new RegExp(`(?:${VALUE_UNITS})$`).test(picked) ? "" : unit}`
        .replace(/km2|㎢/g, "km²"),
      ...(valueNote ? { valueNote } : {}),
      valuePriority,
      numeric: Number(picked.replace(/[^\d.]/g, "")),
    });

    // Token scan: rank token, name token, then the row's
    // remaining tokens up to the next rank+name pair. The
    // target value is the (numericOffset)-th bare number in
    // the row, matching the header's metric-column order.
    const rows: TableRow[] = [];
    for (let i = 0; i + 1 < tokens.length; i += 1) {
      const rankMatch = rankToken.exec(tokens[i]);
      if (!rankMatch) continue;
      const name = nameToken(tokens[i + 1]);
      if (!name) continue;
      const rank = Number(rankMatch[1]);
      if (rank < 1 || rank > 200) continue;
      const numbers: string[] = [];
      const rowTokens = [tokens[i], tokens[i + 1]];
      for (let j = i + 2; j < tokens.length && j <= i + 24; j += 1) {
        if (rankToken.test(tokens[j]) && j + 1 < tokens.length && nameToken(tokens[j + 1])) break;
        rowTokens.push(tokens[j]);
        if (numericToken.test(tokens[j]) && /\d/.test(tokens[j])) numbers.push(tokens[j]);
      }
      const picked = numbers[numericOffset];
      rows.push({
        rank,
        name,
        ...(picked ? rowValue(picked) : {}),
        evidenceText: normalizeExcerpt(rowTokens.join("")),
      });
    }
    let sequence = validateTableRows(rows, ascending);
    // A lone row is table evidence only when it is the sole
    // candidate row and states a value under the full header;
    // several rows that fail to form a sequence are not a table.
    let acceptable = sequence.length >= 2
      || (rows.length === 1 && sequence.length === 1 && sequence[0].value !== undefined);

    if (!acceptable) {
      // Glued rows (no spaces survived flattening):
      // 「1富士山ふじさん3776.14 2北岳きただけ3193.2 …」.
      // The rank+name（漢字/カナ）+reading（ひらがな）+value
      // shape, optionally with a prefecture segment before the
      // value, is the row structure; sequence validation is
      // the same as for spaced rows.
      const glued: TableRow[] = [];
      const gluedPattern = /(\d{1,3})([一-龥ァ-ヶー・]{2,14}?)([ぁ-んー]{2,14})(?:[一-龥]{2,8}(?:県|府|都|道))?(\d[\d,]*(?:\.\d{1,2})?)(?=\d{1,3}[一-龥ァ-ヶー・]{2,14}[ぁ-んー]{2,14}\d|。|$)/g;
      for (const match of afterHeader.matchAll(gluedPattern)) {
        const name = cleanName(match[2]);
        const rank = Number(match[1]);
        if (!name || headerWords.has(name) || rank < 1 || rank > 200) continue;
        glued.push({
          rank,
          name,
          ...rowValue(match[4]),
          evidenceText: normalizeExcerpt(match[0]),
        });
      }
      const gluedSequence = validateTableRows(glued, ascending);
      if (gluedSequence.length >= 2
        || (glued.length === 1 && gluedSequence.length === 1)) {
        sequence = gluedSequence;
        acceptable = true;
      }
    }
    if (!acceptable) continue;

    const tiedRanks = new Set(
      sequence.filter((row, index) => sequence.some((other, otherIndex) => otherIndex !== index && other.rank === row.rank))
        .map((row) => row.rank),
    );
    const entries = sequence.map((row): RankEntry => ({
      rank: row.rank,
      name: row.name,
      ...(row.value ? { value: row.value } : {}),
      ...(row.valueNote ? { valueNote: row.valueNote } : {}),
      ...(row.valuePriority !== undefined ? { valuePriority: row.valuePriority } : {}),
      ...(asOf ? { asOf } : {}),
      sourceIndex,
      sourceIndices: [sourceIndex],
      ...(tiedRanks.has(row.rank) ? { tieExplicit: true } : {}),
      evidence: "table",
      evidenceText: row.evidenceText,
    }));
    // Prefer the header candidate whose validated sequence is
    // longest, then the one stating more values.
    const score = (list: RankEntry[]) => list.length * 10 + list.filter((e) => e.value).length;
    if (score(entries) > score(bestEntries)) bestEntries = entries;
  }
  return bestEntries;
}

export interface RankListAnswer {
  /** Rank-list body, without the source list (the caller appends it). */
  text: string;
  entryCount: number;
  /** Indices of the sources that actually contributed a rank/value. */
  usedSourceIndices: number[];
}

export function tryBuildRankListAnswer(input: {
  question: string;
  sources: readonly OriginResearchSource[];
  language: "ja" | "en";
}): RankListAnswer | null {
  const { question, sources, language } = input;
  if (language !== "ja" || !isRankOrderQuestion(question) || sources.length === 0) return null;

  // Scope the question names （日本 / 世界）: a rank statement must
  // carry that scope word, or sit on a scope-carrying list page,
  // so a foreign or regional ranking in the pool cannot answer a
  // Japan-scoped question.
  const scope = question.includes("日本") ? "日本" : question.includes("世界") ? "世界" : null;
  // 国内 / 日本国内 name the Japan scope in a statement.
  const hasScope = (text: string) => !scope || text.includes(scope)
    || (scope === "日本" && text.includes("国内"));
  const ascending = /(小さい順|低い順|少ない順|軽い順)/.test(question);
  const metric = metricOfQuestion(question);
  const superlative = superlativePattern(scope, ascending);

  const entries: RankEntry[] = [];
  const aheadGroups: AheadGroup[] = [];
  // Best value a source states for a subject (definition
  // priority decides: 最高地点 over plain over 三角点）, for
  // entries whose rank sentence itself carries no value or
  // only a definition-qualified one (Q1: the superlative
  // sentence names 琵琶湖, a sibling sentence states its area;
  // Q3: the 三角点 value must yield to a 最高地点 value).
  const subjectValues = new Map<string, ValueInfo & { asOf?: string; sourceIndex: number }>();
  const rememberValue = (name: string, value: ValueInfo, asOf: string | undefined, sourceIndex: number) => {
    const existing = subjectValues.get(name);
    if (!existing || value.priority > existing.priority) {
      subjectValues.set(name, { ...value, ...(asOf ? { asOf } : {}), sourceIndex });
    }
  };
  const valueFields = (value: ValueInfo | undefined) => (value
    ? {
        value: value.value,
        ...(value.note ? { valueNote: value.note } : {}),
        valuePriority: value.priority,
      }
    : {});

  sources.forEach((source, sourceIndex) => {
    entries.push(...extractTableEntries({ source, sourceIndex, scope, metric, ascending }));
    const title = source.title ?? "";
    const listPage = hasScope(title) || hasScope(source.excerpt ?? "");
    const sentences = normalizeExcerpt(source.excerpt)
      .split(/(?<=。)/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    for (const sentence of sentences) {
      const subject = subjectOf(sentence, source);
      const value = extractValue(sentence, metric);
      const asOf = asOfIn(sentence);
      if (subject && value) rememberValue(subject, value, asOf, sourceIndex);
      // 「琵琶湖の面積は669.26平方キロメートルである」
      const possessive = /^([^、。]{2,16}?)の(?:面積|標高|高さ|人口|長さ|深さ)は/.exec(sentence);
      if (possessive && value) {
        const name = cleanName(possessive[1]);
        if (name) rememberValue(name, value, asOf, sourceIndex);
      }
      if (scope && !hasScope(sentence) && !listPage) continue;
      if (scope && !hasScope(sentence) && !/(一覧|ランキング|順位)/.test(title)) continue;

      // Explicit list form already in the excerpt:
      // 「1位 琵琶湖（670…）」「2位は北岳（3,193m）」「第3位：奥穂高岳」
      for (const match of sentence.matchAll(
        /(?:第)?(\d{1,2})位(?:は|：|:|、)?([一-龥ぁ-んァ-ヶー・]{2,16}?)(?:です|である)?(?:[（(]([^）)]{1,30})[）)]|(\d[\d,]*(?:\.\d+)?(?:km²|km2|㎢|平方キロメートル|メートル|m|人|円)))?(?=、|。|$|です|である|に|は)/g,
      )) {
        const name = cleanName(match[2]);
        if (name && !METRIC_NOUNS.includes(name)) {
          const listed = parentheticalValue(match[3])
            ?? (match[4] ? { value: match[4], priority: 2 } : undefined);
          entries.push({
            rank: Number(match[1]),
            name,
            ...valueFields(listed),
            ...(asOf ? { asOf } : {}),
            sourceIndex,
            sourceIndices: [sourceIndex],
            evidence: "list",
            evidenceText: sentence,
          });
        }
      }

      // Name-before-rank list prose: 「富士山が1位、北岳が2位」
      // 「富士山は1位（3776m）である」.
      for (const match of sentence.matchAll(
        /([一-龥ぁ-んァ-ヶー・]{2,16}?)(?:が|は)(?:第)?(\d{1,2})位(?:[（(]([^）)]{1,30})[）)])?(?=、|。|$|です|である|に)/g,
      )) {
        const name = cleanName(match[1]);
        if (name && !METRIC_NOUNS.includes(name) && name !== scope) {
          entries.push({
            rank: Number(match[2]),
            name,
            ...valueFields(parentheticalValue(match[3])),
            ...(asOf ? { asOf } : {}),
            sourceIndex,
            sourceIndices: [sourceIndex],
            evidence: "list",
            evidenceText: sentence,
          });
        }
      }

      // Numbered list prose: 「1.富士山（3776m）、2.北岳（3193m）」.
      // Accepted only as a consecutive sequence of 2+ (or a lone
      // rank 1 with a value on a list page), so a stray "1." in
      // ordinary prose never becomes a rank.
      const numbered = [...sentence.matchAll(
        /(?:^|、|。)(\d{1,2})[.．]([一-龥ぁ-んァ-ヶー・]{2,16}?)(?:[（(]([^）)]{1,30})[）)])?(?=、|。|$|です|である)/g,
      )].map((match) => ({
        rank: Number(match[1]),
        name: cleanName(match[2]),
        value: parentheticalValue(match[3]),
      })).filter((item) => item.name && !METRIC_NOUNS.includes(item.name));
      const numberedOk = (numbered.length >= 2
        && numbered.every((item, index) => index === 0 || item.rank === numbered[index - 1].rank + 1))
        || (numbered.length === 1 && numbered[0].rank === 1 && numbered[0].value !== undefined
          && /(一覧|ランキング|順位)/.test(`${title}${sentence}`));
      if (numberedOk) {
        for (const item of numbered) {
          entries.push({
            rank: item.rank,
            name: item.name as string,
            ...valueFields(item.value),
            ...(asOf ? { asOf } : {}),
            sourceIndex,
            sourceIndices: [sourceIndex],
            evidence: "list",
            evidenceText: sentence,
          });
        }
      }

      // 「A、Bに次いで日本で3番目に大きく」: subject rank is explicit;
      // A and B are ahead, their own ranks are not stated here.
      const next = /([^。]{2,90}?)に次いで[^。]{0,20}?(\d{1,2})番目/.exec(sentence);
      if (next && subject) {
        const rank = Number(next[2]);
        entries.push({
          rank, name: subject, ...valueFields(value), ...(asOf ? { asOf } : {}),
          sourceIndex, sourceIndices: [sourceIndex], evidence: "explicit", evidenceText: sentence,
        });
        // The clause before に次いで may carry earlier commas
        // (「面積は約152…であり、琵琶湖、霞ヶ浦に次いで」): the
        // ahead names are the trailing comma parts that are clean
        // names, stopping at the first part that is not.
        const aheadNames: string[] = [];
        for (const part of next[1].split("、").reverse()) {
          const name = cleanName(part);
          if (!name) break;
          if (name !== subject) aheadNames.unshift(name);
        }
        if (aheadNames.length > 0) {
          aheadGroups.push({ names: aheadNames, aboveRank: rank, sourceIndex, evidenceText: sentence });
        }
        continue;
      }

      // 「琵琶湖に次ぐ大きさの湖」/「富士山に次いで高い」: the slot
      // right after the named predecessors is stated by the
      // phrasing itself (one predecessor -> rank 2).
      const follows = /([^、。]{2,60}?)に次(?:ぐ|いで)(?!日本で\d|[^。]{0,20}?\d{1,2}番目)/.exec(sentence);
      if (follows && subject && !sentence.includes("番目")) {
        const aheadNames: string[] = [];
        for (const part of follows[1].split("、").reverse()) {
          const cleaned = cleanName(part.replace(/^.*?(?:では|は)/, ""));
          if (!cleaned) break;
          if (cleaned !== subject) aheadNames.unshift(cleaned);
        }
        if (aheadNames.length >= 1 && aheadNames.length <= 3) {
          const rank = aheadNames.length + 1;
          entries.push({
            rank, name: subject, ...valueFields(value), ...(asOf ? { asOf } : {}),
            sourceIndex, sourceIndices: [sourceIndex], evidence: "follows", evidenceText: sentence,
          });
          aheadGroups.push({ names: aheadNames, aboveRank: rank, sourceIndex, evidenceText: sentence });
          continue;
        }
      }

      // 「Xは…日本で2番目に大きい」/「日本で2番目の高さ」 explicit
      // subject rank; also the name-after form
      // 「日本で2番目に大きい湖は霞ヶ浦である」.
      const explicitAfter = /(\d{1,2})番目[^。]{0,20}?(?:は|：|:)([一-龥ぁ-んァ-ヶー・]{2,16}?)(?:です|である|。|、|$)/.exec(sentence);
      const explicit = /(\d{1,2})番目(?:に(?:大きい|小さい|高い|低い|多い|少ない|長い|深い|重い|速い)|の(?:高さ|大きさ|面積|標高|人口|長さ|深さ))/.exec(sentence)
        ?? (scope && hasScope(sentence) ? /(\d{1,2})番目/.exec(sentence) : null);
      const explicitName = explicitAfter ? cleanName(explicitAfter[2]) : null;
      if (explicitAfter && explicitName && !METRIC_NOUNS.includes(explicitName)) {
        entries.push({
          rank: Number(explicitAfter[1]), name: explicitName, ...valueFields(value),
          ...(asOf ? { asOf } : {}), sourceIndex, sourceIndices: [sourceIndex],
          evidence: "explicit", evidenceText: sentence,
        });
        continue;
      }
      if (explicit && subject) {
        entries.push({
          rank: Number(explicit[1]), name: subject, ...valueFields(value),
          ...(asOf ? { asOf } : {}), sourceIndex, sourceIndices: [sourceIndex],
          evidence: "explicit", evidenceText: sentence,
        });
        continue;
      }

      // Unqualified superlative at the asked scope: rank 1.
      // Subject may lead (「琵琶湖は日本最大の湖」) or follow
      // (「日本最大の湖は琵琶湖である」).
      if (superlative.test(sentence) && !superlativeIsQualified(sentence)) {
        const after = /(?:最大|最小|最高峰|最高|最低|最多|最少)の[^、。]{1,12}?(?:は|：|:)([一-龥ぁ-んァ-ヶー・]{2,16}?)(?:です|である|。|、|$)/.exec(sentence);
        const afterName = after ? cleanName(after[1]) : null;
        const name = afterName && !METRIC_NOUNS.includes(afterName) ? afterName : subject;
        if (name) {
          entries.push({
            rank: 1, name, ...valueFields(value), ...(asOf ? { asOf } : {}),
            sourceIndex, sourceIndices: [sourceIndex], evidence: "superlative", evidenceText: sentence,
          });
        }
      }
    }
  });

  // A value stated for the same subject rides an entry whose
  // rank sentence carried none, and a higher-definition value
  // （最高地点） replaces a qualified one （三角点）. A value
  // from another source adds that source to the citation, so
  // the rendered link always corresponds to the value shown.
  for (const entry of entries) {
    const stated = subjectValues.get(entry.name);
    if (!stated) continue;
    const improves = !entry.value || stated.priority > (entry.valuePriority ?? 2);
    if (!improves) continue;
    entry.value = stated.value;
    entry.valueNote = stated.note;
    entry.valuePriority = stated.priority;
    entry.valueSourceIndex = stated.sourceIndex;
    if (!entry.sourceIndices.includes(stated.sourceIndex)) {
      entry.sourceIndices.push(stated.sourceIndex);
    }
    if (!entry.asOf && stated.asOf) entry.asOf = stated.asOf;
  }

  // Citation correspondence, mechanically checked before any
  // entry may render: the cited source's own text (title +
  // excerpt) must contain the name; the evidence text must
  // contain the rank expression for its evidence kind; the
  // value digits (and its definition word) must exist in the
  // value's source. An entry that fails is dropped to
  // unconfirmed rather than rendered with a non-corresponding
  // link; a value that fails is stripped, keeping the rank.
  const sourceText = sources.map((source) => normalizeExcerpt(`${source.title ?? ""}。${source.excerpt ?? ""}`));
  const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const verifyEntry = (entry: RankEntry): boolean => {
    const primary = sourceText[entry.sourceIndex] ?? "";
    if (!primary.includes(entry.name)) return false;
    const evidence = entry.evidenceText;
    const rankOk = entry.evidence === "table"
      ? new RegExp(`${entry.rank}位?[\\*\\[]*${escapeRegExp(entry.name)}`).test(evidence)
        || new RegExp(`${entry.rank}位?[\\*\\[]*${escapeRegExp(entry.name)}`).test(primary)
      : entry.evidence === "list"
        ? evidence.includes(`${entry.rank}位`)
          || new RegExp(`(?:^|、|。)${entry.rank}[.．]`).test(evidence)
        : entry.evidence === "explicit"
          ? evidence.includes(`${entry.rank}番目`)
          : entry.evidence === "superlative"
            ? superlative.test(evidence)
            : entry.evidence === "follows"
              ? /に次(?:ぐ|いで)/.test(evidence)
              : evidence.includes(entry.name); // elimination: checked at derivation
    if (!rankOk) return false;
    if (entry.value) {
      const valueSource = sourceText[entry.valueSourceIndex ?? entry.sourceIndex] ?? "";
      const digits = /[\d,]+(?:\.\d+)?/.exec(entry.value)?.[0].replace(/,/g, "") ?? "";
      const valueOk = digits.length > 0
        && valueSource.replace(/,/g, "").includes(digits)
        && valueSource.includes(entry.name);
      const noteWord = entry.valueNote?.split("の")[0];
      const noteOk = !noteWord || valueSource.includes(noteWord);
      if (!valueOk || !noteOk) {
        // The value (or its definition) is not in the cited
        // source: show the rank without it, never a value
        // whose citation does not contain it.
        entry.value = undefined;
        entry.valueNote = undefined;
        entry.valuePriority = undefined;
        entry.valueSourceIndex = undefined;
      }
    }
    return true;
  };
  const verifiedEntries = entries.filter(verifyEntry);
  // Ahead groups likewise: every name shown must exist in the
  // cited source, in a sentence that places it ahead.
  const verifiedAheadGroups = aheadGroups
    .map((group) => ({
      ...group,
      names: group.names.filter(
        (name) => group.evidenceText.includes(name)
          && (sourceText[group.sourceIndex] ?? "").includes(name),
      ),
    }))
    .filter((group) => group.names.length > 0 && /に次(?:ぐ|いで)/.test(group.evidenceText));

  // Conflict discipline: a name claimed at two ranks is dropped;
  // a rank claimed by several names stands only as a stated tie
  // (equal stated values, or a validated table sequence) and is
  // dropped rather than silently picked otherwise. When the
  // same name+rank is stated by several sources, the entry
  // carrying a value (then the higher-definition value) wins.
  const byName = new Map<string, RankEntry[]>();
  for (const entry of verifiedEntries) {
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }
  const nameConsistent = verifiedEntries.filter(
    (entry) => new Set((byName.get(entry.name) ?? []).map((e) => e.rank)).size === 1,
  );
  const byRank = new Map<number, RankEntry[]>();
  for (const entry of nameConsistent) {
    const group = byRank.get(entry.rank) ?? [];
    const existing = group.find((e) => e.name === entry.name);
    if (!existing) group.push(entry);
    else if ((entry.valuePriority ?? 0) > (existing.valuePriority ?? 0)
      || (!existing.value && entry.value)) {
      group[group.indexOf(existing)] = entry;
    }
    byRank.set(entry.rank, group);
  }
  const confirmed = new Map<number, RankEntry[]>();
  for (const [rank, group] of byRank) {
    if (group.length === 1) {
      confirmed.set(rank, group);
      continue;
    }
    const numericValues = group.map((entry) => {
      const digits = entry.value ? /[\d,]+(?:\.\d+)?/.exec(entry.value)?.[0].replace(/,/g, "") : undefined;
      return digits ? Number(digits) : null;
    });
    const statedTie = group.every((entry) => entry.tieExplicit)
      || (numericValues.every((value) => value !== null)
        && new Set(numericValues).size === 1);
    if (statedTie) confirmed.set(rank, group);
  }

  // Elimination: names placed ahead of an explicit rank fill
  // the slots above it only when exactly one assignment
  // remains (e.g. rank 1 known, one name left for rank 2 above
  // rank 3) AND every leg of the derivation is verified: the
  // ahead sentence names the remaining name above that rank,
  // and each other slot is a verified confirmed entry. The
  // derived rank cites ALL sources the derivation used and
  // says it is a derivation; otherwise the names stay an
  // unresolved upper group (unconfirmed), never a rank with a
  // single non-corresponding link.
  const unresolved: AheadGroup[] = [];
  const confirmedNames = () => new Set([...confirmed.values()].flat().map((entry) => entry.name));
  for (const group of verifiedAheadGroups) {
    const openSlots: number[] = [];
    for (let rank = 1; rank < group.aboveRank; rank += 1) {
      if (!confirmed.has(rank)) openSlots.push(rank);
    }
    const known = confirmedNames();
    const unknownNames = group.names.filter((name) => !known.has(name));
    const knownSlots: RankEntry[] = [];
    for (let rank = 1; rank < group.aboveRank; rank += 1) {
      knownSlots.push(...(confirmed.get(rank) ?? []));
    }
    const aboveEntry = (confirmed.get(group.aboveRank) ?? [])[0];
    const derivationComplete = unknownNames.length === 1 && openSlots.length === 1
      && group.evidenceText.includes(unknownNames[0])
      && new Set(knownSlots.map((entry) => entry.rank)).size === group.aboveRank - 2
      && knownSlots.every((entry) => verifyEntry(entry));
    if (derivationComplete) {
      const rank = openSlots[0];
      const derivationSources = [...new Set([
        group.sourceIndex,
        ...knownSlots.flatMap((entry) => entry.sourceIndices),
      ])].sort((a, b) => a - b);
      const knownPart = knownSlots
        .map((entry) => `${entry.rank}位 ${entry.name}`)
        .join("・");
      const abovePart = aboveEntry
        ? `${group.aboveRank}位 ${aboveEntry.name}の出典が上位に挙げる${group.names.join("・")}のうち`
        : `上位に挙げられた${group.names.join("・")}のうち`;
      confirmed.set(rank, [{
        rank,
        name: unknownNames[0],
        sourceIndex: group.sourceIndex,
        sourceIndices: derivationSources,
        evidence: "elimination",
        evidenceText: group.evidenceText,
        derivation: `消去法で導出：${knownPart ? `${knownPart}は確認済みで、` : ""}${abovePart}残りがこの名称`,
      }]);
    } else if (unknownNames.length > 0 && openSlots.length > 0) {
      // Value-ordered elimination (2027-01-02 re-inspection Q2
      // completeness): the ahead names exactly fill the open
      // slots and every one carries a stated, comparable value
      // for the asked metric, so their order among themselves
      // is forced by those values — e.g. サロマ湖3位の上位
      // 琵琶湖・霞ヶ浦 with both areas stated resolves 1位/2位
      // without a separate rank-1 statement. The derivation
      // cites the ahead sentence AND every value source and
      // says how it was derived; missing/incomparable/tied
      // values keep the group unresolved, never order-guessed.
      const unitFamily = (value: string): string | null => {
        if (/(km²|km2|㎢|平方キロメートル)$/.test(value)) return "km2";
        if (/(平方メートル|m²|㎡)$/.test(value)) return "m2";
        if (/(キロメートル|km)$/.test(value)) return "km";
        if (/(メートル|m)$/.test(value)) return "m";
        const unit = new RegExp(`(${VALUE_UNITS})$`).exec(value)?.[1];
        return unit ?? null;
      };
      const valued = unknownNames.map((name) => {
        const stated = subjectValues.get(name);
        if (!stated) return null;
        const digits = /[\d,]+(?:\.\d+)?/.exec(stated.value)?.[0].replace(/,/g, "");
        const family = unitFamily(stated.value);
        if (!digits || !family) return null;
        // The value's own source must contain the name and the
        // digits (citation correspondence, as for any entry).
        const valueText = sourceText[stated.sourceIndex] ?? "";
        if (!valueText.includes(name) || !valueText.replace(/,/g, "").includes(digits)) return null;
        return { name, stated, numeric: Number(digits), family };
      });
      const valueOrdered = unknownNames.length === openSlots.length
        && openSlots.length >= 2
        && valued.every((item) => item !== null)
        && new Set(valued.map((item) => item!.family)).size === 1
        && new Set(valued.map((item) => item!.numeric)).size === valued.length
        && group.names.every((name) => group.evidenceText.includes(name));
      if (valueOrdered) {
        const orderedValued = [...valued]
          .map((item) => item!)
          .sort((a, b) => (ascending ? a.numeric - b.numeric : b.numeric - a.numeric));
        const derivationSources = [...new Set([
          group.sourceIndex,
          ...knownSlots.flatMap((entry) => entry.sourceIndices),
          ...orderedValued.map((item) => item.stated.sourceIndex),
        ])].sort((a, b) => a - b);
        const abovePart = aboveEntry
          ? `${group.aboveRank}位 ${aboveEntry.name}の出典が上位に挙げる${group.names.join("・")}`
          : `上位に挙げられた${group.names.join("・")}`;
        openSlots.forEach((rank, index) => {
          const item = orderedValued[index];
          confirmed.set(rank, [{
            rank,
            name: item.name,
            value: item.stated.value,
            ...(item.stated.note ? { valueNote: item.stated.note } : {}),
            valuePriority: item.stated.priority,
            valueSourceIndex: item.stated.sourceIndex,
            ...(item.stated.asOf ? { asOf: item.stated.asOf } : {}),
            sourceIndex: group.sourceIndex,
            sourceIndices: derivationSources,
            evidence: "elimination",
            evidenceText: group.evidenceText,
            derivation: `消去法と値の比較で導出：${abovePart}のうち、出典に示された値の${ascending ? "小さい" : "大きい"}順`,
          }]);
        });
      } else {
        unresolved.push({ ...group, names: unknownNames });
      }
    }
  }

  if (confirmed.size === 0) return null;
  const orderedRanks = [...confirmed.keys()].sort((a, b) => a - b);
  // Display cap: the requested count when stated, else top 10 —
  // a 100-row table excerpt is not dumped whole. Ties at the
  // cutoff rank are kept together.
  const requested = /(?:上位|トップ|ベスト)\s*(\d{1,2})|(\d{1,2})(?:つ|件|位まで)/.exec(question);
  const cap = requested ? Number(requested[1] ?? requested[2]) : 10;
  const shownRanks = orderedRanks.filter((rank) => rank <= cap);
  if (shownRanks.length === 0) return null;
  const capped = shownRanks.length < orderedRanks.length;
  const ordered = shownRanks.flatMap((rank) => confirmed.get(rank) ?? []);
  const maxRank = shownRanks[shownRanks.length - 1];

  const usedSourceIndices = [...new Set([
    ...ordered.flatMap((entry) => entry.sourceIndices),
    ...unresolved.map((group) => group.sourceIndex),
  ])].sort((a, b) => a - b);

  const citations = (indices: number[]) => [...new Set(indices)]
    .sort((a, b) => a - b)
    .map((index) => `[S${index + 1}](${sources[index].url})`)
    .join(" ");
  const lines = ordered.map((entry) => {
    const valuePart = entry.value
      ? `（${entry.valueNote ?? ""}${entry.value.replace(/km2|㎢/g, "km²")}${entry.asOf ? `、${entry.asOf}` : ""}）`
      : "";
    const derivationPart = entry.derivation ? `（${entry.derivation}）` : "";
    return `- ${entry.rank}位 ${entry.name}${valuePart} ${citations(entry.sourceIndices)}${derivationPart}`;
  });
  for (const group of unresolved) {
    lines.push(
      `- ${group.aboveRank}位より上位（順位の内訳は出典で確認できず）: ${group.names.join("、")} ${citations([group.sourceIndex])}`,
    );
  }
  const gaps: number[] = [];
  // Ranks skipped by a tie (3,3 -> 5) do not exist; they are
  // not unconfirmed gaps.
  const tieSkipped = new Set<number>();
  for (const [rank, group] of confirmed) {
    for (let skipped = rank + 1; skipped < rank + group.length; skipped += 1) {
      tieSkipped.add(skipped);
    }
  }
  for (let rank = 1; rank <= maxRank; rank += 1) {
    if (!confirmed.has(rank) && !tieSkipped.has(rank) && unresolved.length === 0) gaps.push(rank);
  }
  const notes: string[] = [];
  if (gaps.length > 0) {
    notes.push(`（${gaps.map((rank) => `${rank}位`).join("・")}は、取得した出典では確認できませんでした。）`);
  }
  if (capped) {
    notes.push(`（表示は${cap}位までです。）`);
  } else {
    notes.push(`（確認できたのはここまでです。${maxRank + 1}位以降は、取得した出典では確認できませんでした。）`);
  }

  return {
    text: [
      "取得した出典で確認できた範囲で、順位の形でお伝えします。",
      lines.join("\n"),
      notes.join("\n"),
    ].join("\n\n"),
    entryCount: ordered.length,
    usedSourceIndices,
  };
}

/**
 * Rank-shaped abstention for a rank-order question whose excerpts
 * state no rank at the asked scope: the answer keeps the asked
 * shape and says the ranking could not be confirmed, instead of
 * falling back to a verbatim excerpt dump (Q3 shape, where an
 * out-of-scope excerpt rode along). No source contributed a
 * rank, so no source list rides either.
 */
export function buildRankOrderAbstention(question: string, language: "ja" | "en"): string | null {
  if (language !== "ja" || !isRankOrderQuestion(question)) return null;
  return [
    "取得した出典では、順位の形で確認できた項目がありませんでした。",
    "（1位以降の順位は、取得した出典では確認できませんでした。確認できない順位を推測で補うことはしません。）",
  ].join("\n\n");
}

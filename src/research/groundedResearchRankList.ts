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
 * The synthesis-stage contract line for a rank-order question, so
 * the model draft itself takes the requested shape (and only
 * states ranks the excerpts support, which is what the claim gate
 * judges). Empty string for non-rank questions: byte-identical
 * prompts outside this shape.
 */
export function rankOrderSynthesisContract(question: string, language: "ja" | "en"): string {
  if (!isRankOrderQuestion(question)) return "";
  return language === "en"
    ? "This question asks for a ranking. Present the answer as a rank list (\"1. Name (value)\"), stating only ranks and values the provided sources explicitly support, each with its citation; rows of a ranking table in the sources count as rank evidence. Attach a unit or as-of date to a value only when the same source states it. If the sources confirm only part of the ranking, list that part and say the rest could not be confirmed; never fill unconfirmed ranks from memory, do not include entries outside the asked scope (other countries, subcategories, or regions) in the list, and list in the sources section only the sources that actually support the listed ranks."
    : "この質問は順位を尋ねています。結論は「1位 名称（値）」の順位リスト形式で示し、順位と値は出典情報が明示する範囲だけを引用付きで述べてください。出典内の順位表・一覧表の行（順位・名称・値の並び）も順位の根拠として使ってください。値には、同じ出典が明示する単位・基準日（○年○月○日時点など）だけを付けてください。出典で一部しか確認できない場合は、確認できた範囲だけを列挙し、残りは確認できなかったと明示してください。確認できない順位を記憶で補ったり、質問の範囲外（外国のもの・下位分類・特定地域だけのもの）を順位リストに混ぜたりしないでください。出典一覧には、列挙した順位の根拠になった出典だけを載せてください。";
}

interface RankEntry {
  rank: number;
  name: string;
  value?: string;
  /** Explicit as-of wording from the same excerpt (「2025年10月1日時点」). */
  asOf?: string;
  sourceIndex: number;
  /** The evidence itself ties this rank (validated table sequence). */
  tieExplicit?: boolean;
}

interface AheadGroup {
  names: string[];
  /** The explicit rank these names sit above. */
  aboveRank: number;
  sourceIndex: number;
}

const METRIC_NOUNS = ["面積", "人口", "高さ", "長さ", "標高", "貯水量", "規模", "売上", "深さ", "幅", "重さ", "速度", "周囲長", "最大水深", "水深"];
const GENERIC_TITLES = /(一覧|リスト|ランキング|とは|について)$/;
const VALUE_UNITS = "平方キロメートル|キロメートル|平方メートル|メートル|km²|km2|㎢|km|m|人|円|トン|％|%";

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
  for (const metric of ["面積", "標高", "人口", "長さ", "深さ", "貯水量", "売上", "重さ", "速度", "高さ"]) {
    if (question.includes(metric)) return metric;
  }
  if (/(高い順|低い順)/.test(question)) return "標高";
  if (/(多い順|少ない順)/.test(question)) return "人口";
  return null;
}

function valueIn(sentence: string, metric: string | null): string | undefined {
  const metrics = metric ? [metric, ...METRIC_NOUNS.filter((m) => m !== metric)] : METRIC_NOUNS;
  // 「面積は約152平方キロメートル」 / 「面積：669.26km²」 / infobox-flattened
  // 「面積669.26km²」: the metric noun anchors the value to this subject.
  const anchored = new RegExp(
    `(?:${metrics.join("|")})(?:は|：|:)?(約?[\\d,]+(?:\\.\\d+)?(?:${VALUE_UNITS}))`,
  ).exec(sentence);
  if (anchored) return anchored[1];
  return undefined;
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
  const ofNoun = /日本(?:最大|最小|最高|最低)の([^、。]{1,12})/.exec(sentence);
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
  const s = scope ?? "";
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
 */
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
  if (!flat.includes("順位")) return [];
  if (!/(山名|湖沼|湖名|名称|名前)/.test(flat)) return [];

  // Header segment: from the 順位 column header to the first
  // plausible row after it. (Intro prose before the header also
  // names metrics and dates; reading columns from there picks
  // the wrong numeric column and misses the header unit.)
  const headerAt = flat.indexOf("順位");
  const afterHeader = flat.slice(headerAt);
  const headerEnd = afterHeader.search(/\d{1,2}位?[|｜\s]*[一-龥ァ-ヶー・]{2,16}/);
  const header = headerEnd > 0 ? afterHeader.slice(0, headerEnd) : afterHeader.slice(0, 200);
  const headerMetrics = METRIC_NOUNS
    .map((name) => ({ name, at: header.indexOf(name) }))
    .filter((item) => item.at >= 0)
    .sort((a, b) => a.at - b.at);
  if (headerMetrics.length === 0) return [];
  // The asked metric must be a column; 高さ/標高 name one column.
  const target = metric
    ? headerMetrics.find((item) => item.name === metric)
      ?? (metric === "標高" ? headerMetrics.find((item) => item.name === "高さ") : undefined)
      ?? (metric === "高さ" ? headerMetrics.find((item) => item.name === "標高") : undefined)
    : headerMetrics[0];
  if (!target) return [];
  const numericOffset = headerMetrics.indexOf(target);
  // Unit the header itself states for the target column
  // (「標高/m」「面積（km²）」「標高（m）」); none stated, none shown.
  const unitMatch = new RegExp(`${target.name}[（(/]?(${VALUE_UNITS})[）)]?`).exec(header.slice(target.at));
  const unit = unitMatch ? unitMatch[1] : "";
  const asOf = asOfIn(raw);

  // Token scan: rank token, name token, then the row's remaining
  // tokens up to the next rank+name pair. The target value is the
  // (numericOffset)-th bare number in the row, matching the
  // header's metric-column order (面積 before 深さ, etc.).
  const tokens = raw.split(/[\s|｜]+/).map((token) => token.trim()).filter(Boolean);
  const rankToken = /^(\d{1,2})位?$/;
  const numericToken = /^約?[\d,]+(?:\.\d+)?(?:km²|km2|㎢|平方キロメートル|メートル|m|人|円|トン)?$/;
  const nameToken = (token: string): string | null => {
    const stripped = token
      .replace(/〈[^〉]*〉/g, "")
      .replace(/[（(][^）)]*[）)]/g, "")
      .replace(/[※＊*]\d*$/g, "");
    if (!/^[一-龥ァ-ヶー・]{2,16}$/.test(stripped)) return null;
    if (/^(順位|山名|湖沼|湖名|名称|名前|読み方|よみ|都道府県|山系|地方)$/.test(stripped)) return null;
    if (/(県|府|都|道)$/.test(stripped) && stripped.length <= 4) return null;
    return cleanName(stripped);
  };
  interface Row { rank: number; name: string; value?: string; numeric?: number }
  const rows: Row[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const rankMatch = rankToken.exec(tokens[i]);
    if (!rankMatch) continue;
    const name = nameToken(tokens[i + 1]);
    if (!name) continue;
    const rank = Number(rankMatch[1]);
    if (rank < 1 || rank > 50) continue;
    const numbers: string[] = [];
    for (let j = i + 2; j < tokens.length && j <= i + 10; j += 1) {
      if (rankToken.test(tokens[j]) && j + 1 < tokens.length && nameToken(tokens[j + 1])) break;
      if (numericToken.test(tokens[j]) && /\d/.test(tokens[j])) numbers.push(tokens[j]);
    }
    const picked = numbers[numericOffset];
    rows.push({
      rank,
      name,
      ...(picked
        ? {
            value: `${target.name}${picked}${/(?:km²|km2|㎢|平方キロメートル|メートル|m|人|円|トン)$/.test(picked) ? "" : unit}`.replace(/km2|㎢/g, "km²"),
            numeric: Number(picked.replace(/[^\d.]/g, "")),
          }
        : {}),
    });
  }
  if (rows.length === 0) return [];

  // Validate the longest competition-ranking sequence: each next
  // rank is the same (tie, equal values when both stated) or
  // advances past the tied group (3,3 -> 5), and stated values
  // are monotone in the asked direction.
  let best: Row[] = [];
  for (let start = 0; start < rows.length; start += 1) {
    const sequence: Row[] = [rows[start]];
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
  // A lone row is table evidence only at rank 1 with a stated
  // value under the full header; otherwise a sequence of 2+.
  const acceptable = best.length >= 2
    || (rows.length === 1 && best.length === 1 && best[0].rank === 1 && best[0].value !== undefined);
  if (!acceptable) return [];
  const tiedRanks = new Set(
    best.filter((row, index) => best.some((other, otherIndex) => otherIndex !== index && other.rank === row.rank))
      .map((row) => row.rank),
  );
  return best.map((row) => ({
    rank: row.rank,
    name: row.name,
    ...(row.value ? { value: row.value } : {}),
    ...(asOf ? { asOf } : {}),
    sourceIndex,
    ...(tiedRanks.has(row.rank) ? { tieExplicit: true } : {}),
  }));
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
  const ascending = /(小さい順|低い順|少ない順|軽い順)/.test(question);
  const metric = metricOfQuestion(question);
  const superlative = superlativePattern(scope, ascending);

  const entries: RankEntry[] = [];
  const aheadGroups: AheadGroup[] = [];
  // Values a source states for its own subject, for entries whose
  // rank sentence itself carries no value (Q1: the superlative
  // sentence names 琵琶湖, a sibling sentence states its area).
  const subjectValues = new Map<string, { value: string; asOf?: string; sourceIndex: number }>();

  sources.forEach((source, sourceIndex) => {
    entries.push(...extractTableEntries({ source, sourceIndex, scope, metric, ascending }));
    const title = source.title ?? "";
    const listPage = !scope || title.includes(scope) || (source.excerpt ?? "").includes(scope);
    const sentences = normalizeExcerpt(source.excerpt)
      .split(/(?<=。)/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    for (const sentence of sentences) {
      const subject = subjectOf(sentence, source);
      const value = valueIn(sentence, metric);
      const asOf = asOfIn(sentence);
      if (subject && value && !subjectValues.has(subject)) {
        subjectValues.set(subject, { value, ...(asOf ? { asOf } : {}), sourceIndex });
      }
      // 「琵琶湖の面積は669.26平方キロメートルである」
      const possessive = /^([^、。]{2,16}?)の(?:面積|標高|高さ|人口|長さ|深さ)は/.exec(sentence);
      if (possessive && value) {
        const name = cleanName(possessive[1]);
        if (name && !subjectValues.has(name)) {
          subjectValues.set(name, { value, ...(asOf ? { asOf } : {}), sourceIndex });
        }
      }
      if (scope && !sentence.includes(scope) && !listPage) continue;
      if (scope && !sentence.includes(scope) && !/(一覧|ランキング|順位)/.test(title)) continue;

      // Explicit list form already in the excerpt:
      // 「1位 琵琶湖（670…）」「2位は北岳（3,193m）」「第3位：奥穂高岳」
      for (const match of sentence.matchAll(
        /(?:第)?(\d{1,2})位(?:は|：|:|、)?([一-龥ぁ-んァ-ヶー・]{2,16}?)(?:です|である)?(?:[（(]([^）)]{1,30})[）)]|(\d[\d,]*(?:\.\d+)?(?:km²|km2|㎢|平方キロメートル|メートル|m|人|円)))?(?=、|。|$|です|である|に|は)/g,
      )) {
        const name = cleanName(match[2]);
        if (name) {
          entries.push({
            rank: Number(match[1]),
            name,
            ...(match[3] ?? match[4] ? { value: match[3] ?? match[4] } : {}),
            ...(asOf ? { asOf } : {}),
            sourceIndex,
          });
        }
      }

      // 「A、Bに次いで日本で3番目に大きく」: subject rank is explicit;
      // A and B are ahead, their own ranks are not stated here.
      const next = /([^。]{2,90}?)に次いで[^。]{0,20}?(\d{1,2})番目/.exec(sentence);
      if (next && subject) {
        const rank = Number(next[2]);
        entries.push({ rank, name: subject, ...(value ? { value } : {}), ...(asOf ? { asOf } : {}), sourceIndex });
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
        if (aheadNames.length > 0) aheadGroups.push({ names: aheadNames, aboveRank: rank, sourceIndex });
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
          entries.push({ rank, name: subject, ...(value ? { value } : {}), ...(asOf ? { asOf } : {}), sourceIndex });
          aheadGroups.push({ names: aheadNames, aboveRank: rank, sourceIndex });
          continue;
        }
      }

      // 「Xは…日本で2番目に大きい」 explicit subject rank.
      const explicit = /(\d{1,2})番目に(大きい|小さい|高い|低い|多い|少ない)/.exec(sentence);
      if (explicit && subject) {
        entries.push({ rank: Number(explicit[1]), name: subject, ...(value ? { value } : {}), ...(asOf ? { asOf } : {}), sourceIndex });
        continue;
      }

      // Unqualified superlative at the asked scope: rank 1.
      if (subject && superlative.test(sentence) && !superlativeIsQualified(sentence)) {
        entries.push({ rank: 1, name: subject, ...(value ? { value } : {}), ...(asOf ? { asOf } : {}), sourceIndex });
      }
    }
  });

  // A value stated for the same subject in the same source rides
  // an entry whose rank sentence carried none; the citation stays
  // the entry's own source, so only same-source values attach.
  for (const entry of entries) {
    if (entry.value) continue;
    const stated = subjectValues.get(entry.name);
    if (stated && stated.sourceIndex === entry.sourceIndex) {
      entry.value = stated.value;
      if (!entry.asOf && stated.asOf) entry.asOf = stated.asOf;
    }
  }

  // Conflict discipline: a name claimed at two ranks is dropped;
  // a rank claimed by several names stands only as a stated tie
  // (equal stated values, or a validated table sequence) and is
  // dropped rather than silently picked otherwise.
  const byName = new Map<string, RankEntry[]>();
  for (const entry of entries) {
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }
  const nameConsistent = entries.filter(
    (entry) => new Set((byName.get(entry.name) ?? []).map((e) => e.rank)).size === 1,
  );
  const byRank = new Map<number, RankEntry[]>();
  for (const entry of nameConsistent) {
    const group = byRank.get(entry.rank) ?? [];
    const existing = group.find((e) => e.name === entry.name);
    if (!existing) group.push(entry);
    else if (!existing.value && entry.value) group[group.indexOf(existing)] = entry;
    byRank.set(entry.rank, group);
  }
  const confirmed = new Map<number, RankEntry[]>();
  for (const [rank, group] of byRank) {
    if (group.length === 1) {
      confirmed.set(rank, group);
      continue;
    }
    const numericValues = group.map((entry) => {
      const digits = entry.value?.replace(/[^\d.]/g, "");
      return digits ? Number(digits) : null;
    });
    const statedTie = group.every((entry) => entry.tieExplicit)
      || (numericValues.every((value) => value !== null)
        && new Set(numericValues).size === 1);
    if (statedTie) confirmed.set(rank, group);
  }

  // Elimination: names placed ahead of an explicit rank fill the
  // slots above it only when exactly one assignment remains
  // (e.g. rank 1 known, one name left for rank 2 above rank 3).
  // Otherwise they stay an unresolved upper group.
  const unresolved: AheadGroup[] = [];
  const confirmedNames = () => new Set([...confirmed.values()].flat().map((entry) => entry.name));
  for (const group of aheadGroups) {
    const openSlots: number[] = [];
    for (let rank = 1; rank < group.aboveRank; rank += 1) {
      if (!confirmed.has(rank)) openSlots.push(rank);
    }
    const known = confirmedNames();
    const unknownNames = group.names.filter((name) => !known.has(name));
    if (unknownNames.length === 1 && openSlots.length === 1) {
      confirmed.set(openSlots[0], [{
        rank: openSlots[0],
        name: unknownNames[0],
        sourceIndex: group.sourceIndex,
      }]);
    } else if (unknownNames.length > 0 && openSlots.length > 0) {
      unresolved.push({ ...group, names: unknownNames });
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
  const capped = shownRanks.length < orderedRanks.length;
  const ordered = shownRanks.flatMap((rank) => confirmed.get(rank) ?? []);
  const maxRank = shownRanks[shownRanks.length - 1];

  const usedSourceIndices = [...new Set([
    ...ordered.map((entry) => entry.sourceIndex),
    ...unresolved.map((group) => group.sourceIndex),
  ])].sort((a, b) => a - b);

  const lines = ordered.map((entry) => {
    const source = sources[entry.sourceIndex];
    const valuePart = entry.value
      ? `（${entry.value.replace(/km2|㎢/g, "km²")}${entry.asOf ? `、${entry.asOf}` : ""}）`
      : "";
    return `- ${entry.rank}位 ${entry.name}${valuePart} [S${entry.sourceIndex + 1}](${source.url})`;
  });
  for (const group of unresolved) {
    const source = sources[group.sourceIndex];
    lines.push(
      `- ${group.aboveRank}位より上位（順位の内訳は出典で確認できず）: ${group.names.join("、")} [S${group.sourceIndex + 1}](${source.url})`,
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

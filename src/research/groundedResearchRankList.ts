/**
 * Deterministic rank-list answer for rank-order questions
 * (2027-01-01 production remeasurement, lake ranking L1/L2).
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
 * This module closes the deterministic side: for a rank-order
 * question it reads ONLY explicit rank statements out of the
 * retrieved excerpts and renders them as 「N位 名称（値）」.
 * Discipline, by construction:
 *  - a rank is stated only when an excerpt states it (explicit
 *    N番目 / N位, an unqualified superlative for rank 1, or the
 *    sole remaining slot before an explicit rank — elimination,
 *    never list-order guessing);
 *  - names an excerpt places ahead of a ranked subject without
 *    fixing their own ranks are shown as an unresolved upper
 *    group, not assigned invented ranks;
 *  - qualified superlatives (subcategory / region / group scope:
 *    日本最大の汽水湖, 長野県内最大, 五大湖のうち最大 …) never
 *    become rank 1 of the asked scope;
 *  - a value rides only when the same excerpt sentence states it
 *    for that subject; no value is computed or remembered;
 *  - conflicting rank assignments are dropped, gaps are named,
 *    and anything past the confirmed range is said to be
 *    unconfirmed instead of being filled.
 * No model, no network: pure over the kept sources.
 */
import type { OriginResearchSource } from "../legacy/originResearchSource.js";

const RANK_REQUEST_PATTERN =
  /(大きい順|小さい順|高い順|低い順|多い順|少ない順|重い順|軽い順|順位|ランキング|面積順|人口順|順に(教えて|並べ|紹介|挙げ|示し)|トップ\s*\d|上位\s*\d|ベスト\s*\d|ranking|largest first|smallest first|in order of)/i;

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
    ? "This question asks for a ranking. Present the answer as a rank list (\"1. Name (value)\"), stating only ranks and values the provided sources explicitly support, each with its citation. If the sources confirm only part of the ranking, list that part and say the rest could not be confirmed; never fill unconfirmed ranks from memory, and do not include entries outside the asked scope (other countries, subcategories, or regions) in the list."
    : "この質問は順位を尋ねています。結論は「1位 名称（値）」の順位リスト形式で示し、順位と値は出典情報が明示する範囲だけを引用付きで述べてください。出典で一部しか確認できない場合は、確認できた範囲だけを列挙し、残りは確認できなかったと明示してください。確認できない順位を記憶で補ったり、質問の範囲外（外国のもの・下位分類・特定地域だけのもの）を順位リストに混ぜたりしないでください。";
}

interface RankEntry {
  rank: number;
  name: string;
  value?: string;
  sourceIndex: number;
}

interface AheadGroup {
  names: string[];
  /** The explicit rank these names sit above. */
  aboveRank: number;
  sourceIndex: number;
}

const METRIC_NOUNS = ["面積", "人口", "高さ", "長さ", "標高", "貯水量", "規模", "売上", "深さ", "幅", "重さ", "速度"];
const GENERIC_TITLES = /(一覧|リスト|ランキング|とは|について)$/;

function normalizeExcerpt(text: string): string {
  // Wikipedia excerpts arrive with token spacing (「日本 最大の面積」);
  // rank statements are matched on the space-free form. Names and
  // values in this domain carry no meaningful spaces.
  return (text ?? "").normalize("NFKC").replace(/\s+/g, "");
}

function cleanName(raw: string): string | null {
  const name = raw.replace(/^[「『（(]+|[」』）)]+$/g, "").trim();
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

function valueIn(sentence: string): string | undefined {
  const match = new RegExp(
    `(?:${METRIC_NOUNS.join("|")})は(約?[\\d,]+(?:\\.\\d+)?(?:平方キロメートル|キロメートル|メートル|平方メートル|人|円|トン|km²|km2|km|m))`,
  ).exec(sentence);
  return match ? match[1] : undefined;
}

/**
 * Whether a superlative in this sentence is qualified to a
 * narrower scope than the question asks about (subcategory,
 * region, or group), and so must not become rank 1.
 */
function superlativeIsQualified(sentence: string): boolean {
  if (/のうち[^。]{0,16}(最大|最小|最も)/.test(sentence)) return true;
  if (/(県内|市内|道内|府内|町内|村内|区内)(で)?(最大|最小|最も)/.test(sentence)) return true;
  const deha = /([^、。]{1,14})では日本(最大|最小)/.exec(sentence);
  if (deha && deha[1] !== "日本") return true;
  const ofNoun = /日本(最大|最小)の([^、。]{1,12})/.exec(sentence);
  if (ofNoun && !METRIC_NOUNS.some((metric) => ofNoun[2].startsWith(metric))) return true;
  if (/(最大|最小)の(汽水湖|人造湖|火山性|堰止湖|ダム湖)/.test(sentence)) return true;
  if (/日本で最も(大きい|小さい)[^、。]{0,10}(性の|型の)/.test(sentence)) return true;
  return false;
}

export interface RankListAnswer {
  /** Rank-list body, without the source list (the caller appends it). */
  text: string;
  entryCount: number;
}

export function tryBuildRankListAnswer(input: {
  question: string;
  sources: readonly OriginResearchSource[];
  language: "ja" | "en";
}): RankListAnswer | null {
  const { question, sources, language } = input;
  if (language !== "ja" || !isRankOrderQuestion(question) || sources.length === 0) return null;

  // Scope the question names （日本 / 世界）: a rank statement must
  // carry that scope word, so a foreign or regional ranking in the
  // pool cannot answer a Japan-scoped question.
  const scope = question.includes("日本") ? "日本" : question.includes("世界") ? "世界" : null;
  const ascending = /(小さい順|低い順|少ない順|軽い順)/.test(question);
  const superlativeWord = ascending ? "最小" : "最大";

  const entries: RankEntry[] = [];
  const aheadGroups: AheadGroup[] = [];

  sources.forEach((source, sourceIndex) => {
    const sentences = normalizeExcerpt(source.excerpt)
      .split(/(?<=。)/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    for (const sentence of sentences) {
      if (scope && !sentence.includes(scope)) continue;
      const subject = subjectOf(sentence, source);
      const value = valueIn(sentence);

      // Explicit list form already in the excerpt: 「1位 琵琶湖（670…）」
      for (const match of sentence.matchAll(/(\d{1,2})位[：:]?([^、。\n（(]{2,24})(?:[（(]([^）)]{1,30})[）)])?/g)) {
        const name = cleanName(match[2]);
        if (name) {
          entries.push({
            rank: Number(match[1]),
            name,
            ...(match[3] ? { value: match[3] } : {}),
            sourceIndex,
          });
        }
      }

      // 「A、Bに次いで日本で3番目に大きく」: subject rank is explicit;
      // A and B are ahead, their own ranks are not stated here.
      const next = /([^。]{2,90}?)に次いで[^。]{0,20}?(\d{1,2})番目/.exec(sentence);
      if (next && subject) {
        const rank = Number(next[2]);
        entries.push({ rank, name: subject, ...(value ? { value } : {}), sourceIndex });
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

      // 「Xは…日本で2番目に大きい」 explicit subject rank.
      const explicit = /(\d{1,2})番目に(大きい|小さい|高い|低い|多い|少ない)/.exec(sentence);
      if (explicit && subject) {
        entries.push({ rank: Number(explicit[1]), name: subject, ...(value ? { value } : {}), sourceIndex });
        continue;
      }

      // Unqualified superlative at the asked scope: rank 1.
      const superlative = new RegExp(
        `${scope ?? ""}${superlativeWord}|${scope ?? ""}で最も${ascending ? "小さい" : "大きい"}`,
      );
      if (subject && superlative.test(sentence) && !superlativeIsQualified(sentence)) {
        entries.push({ rank: 1, name: subject, ...(value ? { value } : {}), sourceIndex });
      }
    }
  });

  // Conflict discipline: a rank claimed by two names, or a name
  // claimed at two ranks, is dropped rather than silently picked.
  const byRank = new Map<number, RankEntry[]>();
  const byName = new Map<string, RankEntry[]>();
  for (const entry of entries) {
    byRank.set(entry.rank, [...(byRank.get(entry.rank) ?? []), entry]);
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }
  const confirmed = new Map<number, RankEntry>();
  for (const entry of entries) {
    const rankNames = new Set((byRank.get(entry.rank) ?? []).map((e) => e.name));
    const nameRanks = new Set((byName.get(entry.name) ?? []).map((e) => e.rank));
    if (rankNames.size > 1 || nameRanks.size > 1) continue;
    const existing = confirmed.get(entry.rank);
    if (!existing || (!existing.value && entry.value)) confirmed.set(entry.rank, entry);
  }

  // Elimination: names placed ahead of an explicit rank fill the
  // slots above it only when exactly one assignment remains
  // (e.g. rank 1 known, one name left for rank 2 above rank 3).
  // Otherwise they stay an unresolved upper group.
  const unresolved: AheadGroup[] = [];
  for (const group of aheadGroups) {
    const openSlots: number[] = [];
    for (let rank = 1; rank < group.aboveRank; rank += 1) {
      if (!confirmed.has(rank)) openSlots.push(rank);
    }
    const unknownNames = group.names.filter(
      (name) => ![...confirmed.values()].some((entry) => entry.name === name),
    );
    if (unknownNames.length === 1 && openSlots.length === 1) {
      confirmed.set(openSlots[0], {
        rank: openSlots[0],
        name: unknownNames[0],
        sourceIndex: group.sourceIndex,
      });
    } else if (unknownNames.length > 0) {
      unresolved.push({ ...group, names: unknownNames });
    }
  }

  if (confirmed.size === 0) return null;
  const ordered = [...confirmed.values()].sort((a, b) => a.rank - b.rank);
  const maxRank = ordered[ordered.length - 1].rank;

  const lines = ordered.map((entry) => {
    const source = sources[entry.sourceIndex];
    const valuePart = entry.value ? `（${entry.value}）` : "";
    return `- ${entry.rank}位 ${entry.name}${valuePart} [S${entry.sourceIndex + 1}](${source.url})`;
  });
  for (const group of unresolved) {
    const source = sources[group.sourceIndex];
    lines.push(
      `- ${group.aboveRank}位より上位（順位の内訳は出典で確認できず）: ${group.names.join("、")} [S${group.sourceIndex + 1}](${source.url})`,
    );
  }
  const gaps: number[] = [];
  for (let rank = 1; rank <= maxRank; rank += 1) {
    if (!confirmed.has(rank) && unresolved.length === 0) gaps.push(rank);
  }
  const notes: string[] = [];
  if (gaps.length > 0) {
    notes.push(`（${gaps.map((rank) => `${rank}位`).join("・")}は、取得した出典では確認できませんでした。）`);
  }
  notes.push(`（確認できたのはここまでです。${maxRank + 1}位以降は、取得した出典では確認できませんでした。）`);

  return {
    text: [
      "取得した出典で確認できた範囲で、順位の形でお伝えします。",
      lines.join("\n"),
      notes.join("\n"),
    ].join("\n\n"),
    entryCount: ordered.length,
  };
}

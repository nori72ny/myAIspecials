import type { OriginResearchSource } from "../legacy/originResearchSource.js";
import {
  classifyOriginDomainTier,
  type OriginSourceAuthorityTier,
} from "../search/originSearchProviders.js";
import {
  parseOriginOfficialEdition,
  type OriginOfficialEdition,
} from "../search/originOfficialEdition.js";
import {
  buildGroundedResearchEvidencePacket,
  type RecoveryEvidencePacket,
} from "./groundedResearchEvidencePacket.js";

/**
 * Recovery build Stage 1, PR-3: answer-type value extraction and
 * cross-source voting (RECOVERY_BUILD_STAGE1_DESIGN_2026-11-18, PR-3;
 * adoption: EXTERNAL_CONSULT_CHAT100_ADOPTION_2026-11-18 item 3).
 *
 * Round 5's F group failed in a specific way: the sources often DID
 * carry the current value, but nothing in the pipeline ever decided
 * which stated value was the value. F-07 is the canonical case — the
 * answer adopted Worldometers' UN-based estimate (122,256,017) while
 * the Statistics Bureau's October 1 estimate (1億2269万) sat in
 * another source, stated independently by a news report as well.
 *
 * This module makes that decision deterministically, with no model
 * call and no prompt change:
 *  - `classifyRecoveryAnswerType` puts the question into one of 12
 *    answer types;
 *  - `extractRecoveryCandidateValues` pulls typed candidate values
 *    out of the PR-2 evidence packet's sentences (never the raw
 *    excerpt), each candidate carrying its source's domain, authority
 *    tier, publication date and a title-only flag;
 *  - `voteRecoveryValues` groups candidates by normalized value and
 *    scores each group by the summed weights of the INDEPENDENT
 *    domains stating it (official 3 / major-news 2 / specialist 2 /
 *    general 1, per the design — deliberately not ORIGIN_TIER_WEIGHT,
 *    which is the search layer's own scale) plus a +1 recency bonus
 *    for the group holding the newest value date (the date a
 *    candidate's own sentence states, else its source's publication
 *    date). A value is "confirmed" only when at least two
 *    independent domains state it, it is not title-only, and it
 *    out-scores every other eligible group. A tie at the top is
 *    "contested"; a lone value is "single"; and when an eligible
 *    rival holds a strictly newer value date than the score leader,
 *    the vote degrades to "contested" rather than confirming what
 *    may be the stale value (the date-conflict guard, F-03).
 *
 * Guards the round-5 data forced (each is pinned by a test):
 *  - title-only values never confirm (adoption item 3's boundary);
 *  - a count stated as a change (▲53万人, 53万人減) is not a level:
 *    delta candidates are dropped unless the question itself asks
 *    about a change;
 *  - a rate stated inside a forecast frame (予測/予想/見通し/見込/
 *    想定/仮定/シナリオ/展望) with no fact marker in the same
 *    sentence is not a stated fact (F-03's forecast tables quote
 *    1.25% as an assumption; the fact sentences say 引き上げた/決定);
 *  - a price immediately labelled 基準/目標 is a target, not the
 *    current price (F-04's 基準175円);
 *  - in a change construction (1.00%から1.25%へ / 0.75%→1.25%) the
 *    left-hand rate is the PREVIOUS value and is not counted as a
 *    statement of the current one (F-03: counting it is what let
 *    the stale 1.0% out-poll the current 1.25%);
 *  - a rate's triangle sign (▲/△, the negative marker of Japanese
 *    official statistics) is part of the value: dropping it turned
 *    ESRI's ▲0.0% headline into a +0.0% candidate and merged
 *    negative real figures into the positive group of the same
 *    magnitude (round 7, measure S-3);
 *  - recency is judged by the value's own date — the date its
 *    sentence states, else the source's publication date — never
 *    by retrieval order (the design's freshness rule);
 *  - team names are normalized over a bounded suffix/prefix table
 *    so ソフトバンク and 福岡ソフトバンクホークス vote together
 *    (F-09).
 *
 * PR-3 stops at producing the confirmed value. Wiring into answers
 * (the template direct answer) is PR-4; the only production touch
 * here is a shadow-mode log hook in the chat router that records the
 * vote — flat scalar fields only, values logged solely for scalar
 * types — and never touches the answer. The confirmed value is NOT a
 * substitute for the publication gate: PR-4's template excludes the
 * gate's fatal classes (ages, office-holders, law names) by design.
 *
 * Round 7 (ANSWER_ROUND7_DIAGNOSIS_2026-11-27, measure S-1) adds
 * the edition discipline the round-6 statistics failures forced.
 * The vote above judged a value's newness by the date of the
 * article restating it, but a periodic statistic's newness is its
 * EDITION — the reference period the release reports （令和8年9月分,
 * 2026年7-9月期）. Old values are restated as history inside new
 * articles, so the stale group held BOTH the newest article date
 * and the most domains and won on the old rules in all three
 * measured questions (unemployment, job-offer ratio, GDP). Each
 * candidate now also carries the edition its statement belongs to
 * — read from its own sentence first, else from its source (title,
 * then the source's own text, the reading PR-2's packet and the
 * reconstruction's measure C already apply to sources) — and a
 * group whose edition is strictly older than the newest edition
 * stated anywhere in the pool is disqualified: it can neither
 * confirm nor arbitrate. A group stating no edition is of unknown
 * vintage and is never disqualified by this rule (an unknown
 * vintage is not a stale one, the same discipline as measure C);
 * a pool stating a single edition behaves exactly as before.
 */

export type RecoveryAnswerType =
  | "rate_percent"
  | "price_money"
  | "count_people"
  | "count_seats"
  | "age"
  | "date"
  | "person_name"
  | "team_name"
  | "version"
  | "law_existence"
  | "procedure"
  | "calculation"
  | "existence"
  | "other";

/**
 * A source as the extraction sees it. Production passes
 * OriginResearchSource; the offline replay ledger passes its
 * { title, domain, body, url } shape. `body` is accepted as the
 * excerpt's alias so both callers share one code path.
 */
export type RecoveryValueSourceInput = Pick<
  OriginResearchSource,
  "title" | "url" | "domain" | "authorityTier" | "revisionTimestamp"
> &
  Partial<Pick<OriginResearchSource, "excerpt">> & {
    body?: string;
    publishedAt?: string;
  };

/** Granularity of a value statement's reference period. */
export type RecoveryPeriodKind = "month" | "quarter" | "annual-average" | "annual";

/**
 * The comparison basis a rate statement attaches to its value
 * (anchor-reinforcement slice, 2027-01-02): 前期比 (quarter on
 * quarter), 年率換算 (annualized), 前年同期比 (year on year).
 * Values on different bases are different quantities stated in
 * one sentence — the GDP release's 前期比0.3% and 年率換算1.2%
 * do not contradict each other, exactly as values for different
 * reference periods do not (contested-resolution slice). The
 * basis is read only when its marker sits immediately before
 * the value, so a change marker governing a different number
 * ("前年同期比0.1ポイント低下し、2.4%") never labels the level.
 */
export type RecoveryRateBasis = "quarter-on-quarter" | "annualized" | "year-on-year";

export interface RecoveryCandidateValue {
  type: RecoveryAnswerType;
  /** The value as written in the source (NFKC-normalized surface). */
  displayValue: string;
  /** Canonical form used for cross-source agreement. */
  normalizedValue: string;
  /** Unit where the type has one ("%", "倍", "円", "人", "議席"). */
  unit?: string;
  /** 0-based index into the sources array the packet was built from. */
  sourceIndex: number;
  domain: string;
  authorityTier: OriginSourceAuthorityTier;
  /** ISO timestamp when the source reports one; absent otherwise. */
  publishedAt?: string;
  /**
   * The value's own date as stated in its sentence (ISO), when the
   * sentence states one. Takes precedence over publishedAt for
   * recency: it is when the VALUE is from, not when the page is from.
   */
  statedDate?: string;
  /**
   * The edition (reference period) this statement of the value
   * belongs to, when one can be read — the candidate's own sentence
   * first, else its source (round 7, measure S-1). The comparable
   * sort key (year * 100 + month) the vote's edition discipline
   * compares; the label is the edition as written, for diagnostics.
   */
  editionSortKey?: number;
  editionLabel?: string;
  /**
   * The granularity of the reference period this statement is
   * bound to (contested-resolution slice, 2027-01-01): a monthly
   * or quarterly edition, or an annual figure （年平均 / 年分 /
   * 年度）. The distinction is load-bearing at the presentation
   * layer: an annual-average value is a different period's figure,
   * never the latest monthly value, so a winner bound only to
   * annual periods may be stated as current only when the
   * question itself asks for the annual figure. Absent when no
   * period could be read (hand-built candidates included).
   */
  periodKind?: RecoveryPeriodKind;
  /** True when this occurrence is the source's title sentence. */
  inTitleOnly: boolean;
  /** The packet sentence's rule score (PR-2). */
  packetScore: number;
  /**
   * Fact-ledger L1 attributes, set by the packet extraction (hand-
   * built candidates in tests may omit them; readers treat an
   * omission as unknown / not-lead / not-component):
   * the statement's information status, its meaning (decision /
   * background), whether its sentence is the source's lead
   * value statement (the first excerpt sentence that yields a
   * candidate), whether the value is stated as a component of
   * a larger figure, the packet sentence's index, and the
   * source's material role (§54).
   */
  statementStatus?: RecoveryStatementStatus;
  statementMeaning?: RecoveryStatementMeaning;
  inLeadSentence?: boolean;
  isComponentValue?: boolean;
  packetSentenceIndex?: number;
  sourceRole?: RecoverySourceRole;
  /**
   * Whether the value's own sentence names the asked figure
   * (anchor-reinforcement slice, 2027-01-02): a substantive
   * indicator term from the question occurs in the sentence.
   * The lead rule reads it — a multi-indicator release's first
   * candidate sentence is often a DIFFERENT indicator's figure
   * （就業率 before 完全失業率 in the Labour Force Survey
   * summary), and that sentence must not demote the asked
   * figure's own statement to a component.
   */
  mentionsAskedIndicator?: boolean;
  /** How many distinct indicator terms the sentence names. */
  indicatorTermMentionCount?: number;
  /**
   * The sentence states the asked figure WITH the subgroup the
   * question asked for, qualifier adjacent to the indicator
   * （正社員有効求人倍率 / 東京都の有効求人倍率） — licence-rescue
   * slice. The lead rule ranks it above the unqualified
   * headline statement, so an official release's subgroup
   * figure is its headline when the subgroup is what was
   * asked; a qualifier naming a different indicator
   * （東京都の就業率 for a 完全失業率 ask) does not qualify.
   */
  statesAskedSubgroupFigure?: boolean;
  /** The comparison basis stated immediately before the value. */
  rateBasis?: RecoveryRateBasis;
  /**
   * The applicability scope stated in the value's own sentence
   * (§68(b), 2026-12-03): a qualifier that limits WHO or WHEN the
   * value applies to (a birth-cohort footnote, a case restriction).
   * The RM-3 mechanism: a pension page's footnote caps the
   * deferral age at 70 ONLY for a stated cohort, and the synthesis
   * presented 70 as the general rule — the value was real, its
   * scope was dropped. Captured deterministically from the
   * sentence; absent when the sentence states no qualifier.
   */
  statementScope?: string;
}

/**
 * Scope qualifiers (§68(b)): phrases that limit a value's
 * applicability, stated in the same sentence as the value. The
 * capture is the qualifier clause itself (bounded), so a record
 * can carry it and a claim can be checked for restating it.
 */
const STATEMENT_SCOPE_PATTERN =
  /([^、。；;]{0,28}?(?:以前生まれの方|以前生まれ|以前に[^、。]{0,16}方|の場合|に限り|に限る|を対象とする|を対象とした))/;

export function extractRecoveryStatementScope(sentence: string): string | undefined {
  const match = STATEMENT_SCOPE_PATTERN.exec(sentence);
  if (!match) return undefined;
  const scope = match[1].trim();
  return scope.length > 0 ? scope : undefined;
}

export interface RecoveryValueVoteGroup {
  normalizedValue: string;
  displayValue: string;
  unit?: string;
  /** Independent domains stating this value. */
  domains: string[];
  /** Summed domain weights plus the recency bonus when earned. */
  score: number;
  /** Every occurrence of this value is title-only. */
  titleOnly: boolean;
  candidateCount: number;
  /**
   * The newest edition any statement of this value belongs to
   * (round 7, measure S-1), when at least one statement's edition
   * could be read.
   */
  editionSortKey?: number;
  /**
   * True when this group's edition is strictly older than the
   * newest edition stated in the pool: the group is a superseded
   * edition and can neither confirm nor arbitrate (round 7).
   */
  editionDisqualified?: boolean;
}

export interface RecoveryValueVote {
  status: "confirmed" | "contested" | "single";
  type: RecoveryAnswerType;
  /** Display form of the winning value (what PR-4 would print). */
  value: string;
  normalizedValue: string;
  unit?: string;
  /** Independent domains backing the winning value. */
  domains: string[];
  score: number;
  /** Every group considered, best first (shadow diagnostics). */
  groups: RecoveryValueVoteGroup[];
}

// ---------------------------------------------------------------------------
// Answer-type classification
// ---------------------------------------------------------------------------

/**
 * Classify the question into one of the design's 12 answer types.
 * Order is load-bearing: the most specific value signal wins (a
 * question about the policy RATE that also asks when it was decided
 * is a rate question first — F-03), and a bare 何年 (a duration) is
 * not a date question (E-02's limitation period).
 */
export function classifyRecoveryAnswerType(question: string): RecoveryAnswerType {
  const q = question.normalize("NFKC");
  if (/[×✕÷]/.test(q) || /計算(して|する|し)/.test(q)) return "calculation";
  if (
    /(法律|法案)/.test(q) &&
    /(ありますか|あるの|実在|存在|制定され|本当に)/.test(q)
  ) {
    return "law_existence";
  }
  if (/[一-龠]{1,8}法(という|は|が)/.test(q) && /(ありますか|実在|存在)/.test(q)) {
    return "law_existence";
  }
  if (/どうすれば|どうやったら|手順|手続き|やり方|方法を(教えて|知りたい)|申し込|申請(方法|手続)/.test(q)) {
    return "procedure";
  }
  if (/バージョン|最新版|version/i.test(q)) return "version";
  if (/価格|値段|いくら|料金/.test(q)) return "price_money";
  if (/率|倍率|金利|パーセント|％|%/.test(q)) return "rate_percent";
  if (/議席|定数/.test(q)) return "count_seats";
  if (/人口|人数|何人/.test(q)) return "count_people";
  // Age (coordinator adjudication 2026-12-03, the §68 follow-up):
  // pension / insurance / statute questions turn on age
  // conditions, and until now they classified as "other" — no
  // values extracted, so neither the vote nor the L3 checks (in
  // particular the §68(b) scope check) could see an age claim at
  // all. The RM-3 instance itself (a cohort-scoped 70歳 presented
  // as the general rule) was invisible for exactly this reason.
  if (/何歳|何才|年齢|定年/.test(q)) return "age";
  if (/優勝校|優勝チーム|優勝(した|は|チーム|校)/.test(q)) return "team_name";
  if (/誰|氏名|総理大臣|知事|大統領|首相/.test(q)) return "person_name";
  if (/いつ|何年何月|何月何日|何日に|日付/.test(q)) return "date";
  if (/ありますか|存在しますか|実在しますか/.test(q)) return "existence";
  return "other";
}

// ---------------------------------------------------------------------------
// Surface helpers
// ---------------------------------------------------------------------------

/** NFKC plus the minus-sign variants folded to "-". */
function normalizeSurface(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[−‐]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** Canonical numeric string: "170.0" and "170" agree; "-0.0" is "0". */
function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(6)));
}

const JP_UNIT_MULTIPLIER: Readonly<Record<string, number>> = {
  "億": 100_000_000,
  "万": 10_000,
  "千": 1_000,
};

/**
 * A Japanese number expression: one or more digit runs closed by a
 * magnitude unit (億/万/千), optionally followed by one bare digit
 * run — "1億2269万", "1億2281万2千", "53万", "122,256,017". Each
 * segment is digits-then-one-unit, so the pattern cannot backtrack
 * over a digit run the way a free (unit|digits)* alternation would.
 */
const JP_NUMBER_EXPRESSION =
  /(?:\d[\d,]*(?:\.\d+)?\s*[億万千]\s*)+(?:\d[\d,]*(?:\.\d+)?)?|\d[\d,]*(?:\.\d+)?/g;

interface JpNumberMatch {
  text: string;
  value: number;
  start: number;
  end: number;
}

function parseJpNumberExpression(expression: string): number {
  let total = 0;
  for (const segment of expression.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([億万千])?/g)) {
    const digits = Number(segment[1].replace(/,/g, ""));
    if (!Number.isFinite(digits)) continue;
    total += digits * (segment[2] ? JP_UNIT_MULTIPLIER[segment[2]] : 1);
  }
  return total;
}

function findJpNumbers(sentence: string): JpNumberMatch[] {
  const matches: JpNumberMatch[] = [];
  for (const match of sentence.matchAll(JP_NUMBER_EXPRESSION)) {
    const text = match[0];
    if (!text || !/\d/.test(text)) continue;
    matches.push({
      text,
      value: parseJpNumberExpression(text),
      start: match.index,
      end: match.index + text.length,
    });
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Per-type extractors (operate on one normalized packet sentence)
// ---------------------------------------------------------------------------

const FORECAST_MARKERS = /予測|予想|見通し|見込|想定|仮定|シナリオ|展望/;
// Past-tense result forms （となりました / 上回りました / 下回りました)
// are unambiguous statements of a published figure — the standard
// second sentence of an official release ("有効求人倍率は1.20倍と
// なり、前月を0.01ポイント上回りました") carried no marker and
// classified "unknown" (2027-01-02 production measurement). The
// non-past forms （となる / 上回る) stay unmarked: they head
// forecast phrasing ("1.20倍を上回る見通し").
const FACT_MARKERS = /決定|公表|速報|結果|引き上げた|引き下げた|となった|となりました|上回りました|下回りました|でした|成立/;

/**
 * A scheduled-publication phrase ("公表予定" / "発表予定" and
 * their variants) names a FUTURE publication, yet it contains
 * 公表 — a fact marker — so a forecast phrased with it ("11月16日
 * 公表予定の…1次速報は前期比+0.3%となる見込み") read as a stated
 * fact and its value entered the vote as published (register §58,
 * the F-15 mechanism). Fact-ledger L1: the scheduled phrases are
 * stripped before the fact test, so they can never satisfy it.
 */
const SCHEDULED_PUBLICATION_PATTERN = /公表予定|発表予定|公表される予定|発表される予定|公表の予定|発表の予定/;
const SCHEDULED_PUBLICATION_PATTERN_GLOBAL = new RegExp(SCHEDULED_PUBLICATION_PATTERN.source, "g");

export type RecoveryStatementStatus = "forecast" | "revised" | "published" | "unknown";

/**
 * Markers that the statement reports a REVISED figure (§69,
 * 2026-12-03): the value supersedes an earlier release of the
 * same statistic. The ledger's status type always carried
 * "revised"; L1 never assigned it, so a revised figure was
 * indistinguishable from the first release — the RM-5 mechanism,
 * where a revision article's value was presented as the 1次速報.
 * The markers are the release-stage words themselves; a bare
 * 改定 (which also appears in institutional contexts, e.g.
 * 制度改定) is deliberately not one.
 */
const REVISED_MARKERS = /改定値|修正値|２次速報|2次速報|二次速報|確報値|改定後|上方修正|下方修正/;

/**
 * The information status of one statement (fact-ledger L1): a
 * sentence carrying a forecast marker is a forecast unless it
 * also states the fact itself (a fact marker outside any
 * scheduled-publication phrase); a sentence reporting a revised
 * figure is revised (a forecast of a revision stays forecast —
 * the forecast test runs first); a sentence with a fact marker
 * and no forecast marker is published; anything else is unknown.
 */
export function classifyRecoveryStatementStatus(sentence: string): RecoveryStatementStatus {
  const hasForecast = FORECAST_MARKERS.test(sentence);
  const scheduled = SCHEDULED_PUBLICATION_PATTERN.test(sentence);
  const withoutScheduled = sentence.replace(SCHEDULED_PUBLICATION_PATTERN_GLOBAL, "");
  const hasFact = FACT_MARKERS.test(withoutScheduled);
  if (hasForecast && (scheduled || !hasFact)) return "forecast";
  if (REVISED_MARKERS.test(sentence)) return "revised";
  if (hasFact) return "published";
  return "unknown";
}

/** A rate stated as a forecast/assumption, with no fact marker, is not a fact. */
function isForecastOnly(sentence: string): boolean {
  return classifyRecoveryStatementStatus(sentence) === "forecast";
}

const DECISION_MARKERS = /決めた|決定した|決定する|決議した|決定しました/;
const BACKGROUND_FORM = /となった|になった|であった|だった/;
const RETROSPECTIVE_REFERENCE = /会合|当時|前回|昨年|先月/;

export type RecoveryStatementMeaning = "decision" | "background" | "unknown";

/**
 * What a statement DOES with its value (fact-ledger L1): a
 * decision sentence enacts the value; a background sentence
 * restates an earlier value as context for a later one (the PV-2
 * mechanism — the June meeting's 1.0% restated inside the article
 * reporting December's decision to 1.25%). Deterministic and
 * conservative: a decision marker wins first; background requires
 * a past-tense form AND an explicit retrospective reference, so a
 * release's own lead sentence ("…となった", naming no earlier
 * event) stays unknown rather than posing as background.
 */
export function classifyRecoveryStatementMeaning(sentence: string): RecoveryStatementMeaning {
  if (DECISION_MARKERS.test(sentence)) return "decision";
  if (BACKGROUND_FORM.test(sentence) && RETROSPECTIVE_REFERENCE.test(sentence)) return "background";
  return "unknown";
}

/** A value presented as a part of a larger figure, not the figure itself. */
const COMPONENT_MARKERS = /寄与度|内訳|構成要素|目盛り/;

/**
 * Subgroup-scope binding (licence-rescue slice, 2027-01-02
 * production measurement): a statistics release states the
 * headline figure AND its subgroup figures in one document
 * （有効求人倍率1.20倍 / 正社員1.02倍 / 福井県1.83倍・沖縄県0.97倍；
 * 完全失業率2.4% / 男性2.3%・女性2.5% / 15～64歳2.2%). Only the
 * component markers above kept subgroup values out of the vote,
 * so a subgroup value with wider media restatement out-polled
 * the headline value, won without official-headline support,
 * and the template abstained with the official headline sitting
 * in the pool. A value whose own sentence scopes it to a
 * subgroup the question did not ask for is a component of the
 * asked figure, exactly as a 寄与度 is: it does not vote, does
 * not arbitrate, and cannot be a source's headline. When the
 * question DOES name the subgroup （東京都の… / 正社員の… /
 * 男性の…), the same statement is the asked figure and binds
 * as before.
 *
 * The binding is positional: a qualifier scopes the values
 * stated after it in its sentence ("有効求人倍率は1.20倍で、
 * 正社員は1.02倍" — the headline value precedes the qualifier
 * and stays headline), a 全国 / 全体 restatement resets the
 * scope ("都道府県別では全国は1.20倍、福井県は1.83倍"), and a
 * qualifier the sentence explicitly includes in the figure
 * （正社員を含む有効求人倍率） scopes nothing.
 */
const PREFECTURE_NAMES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
  "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
] as const;

interface SubgroupQualifier {
  pattern: RegExp;
  /** Whether the question itself asks for this subgroup. */
  asked: (question: string, matched: string) => boolean;
}

const SUBGROUP_QUALIFIERS: readonly SubgroupQualifier[] = [
  {
    pattern: /正社員|非正社員|正規雇用|非正規雇用|正規の職員|非正規の職員|パートタイム|フルタイム|契約社員|派遣社員|新規学卒/g,
    asked: (question, matched) => question.includes(matched),
  },
  {
    // 新規有効求人倍率 is a different quantity from 有効求人倍率.
    pattern: /新規(?=有効求人|求人)/g,
    asked: (question) => question.includes("新規"),
  },
  {
    pattern: /男性|女性/g,
    asked: (question, matched) => question.includes(matched) || question.includes("男女"),
  },
  {
    pattern: /都道府県別|市区町村別|地域別|県別|産業別|業種別|職業別|職種別|企業規模別|規模別|雇用形態別|学歴別|男女別|年齢階級別|年齢別/g,
    asked: (question, matched) =>
      question.includes(matched) ||
      question.includes(matched.replace(/別$/, "")) ||
      (matched === "県別" && /都道府県|地域別/.test(question)),
  },
  {
    pattern: new RegExp(PREFECTURE_NAMES.join("|"), "g"),
    asked: (question, matched) =>
      question.includes(matched) ||
      question.includes(matched.replace(/(?:都|府|県)$/, "")),
  },
  {
    // Age bands only: "15歳以上の完全失業率" is the figure's
    // definition, not a subgroup of it.
    pattern: /\d{1,3}\s*[～~〜-]\s*\d{1,3}\s*歳|\d{1,3}\s*歳代|\d{1,3}\s*歳台/g,
    asked: (question) => question.includes("歳"),
  },
  {
    pattern: /若年層|若年者|高齢者/g,
    asked: (question, matched) => question.includes(matched.slice(0, 2)),
  },
  {
    pattern: /大企業|中小企業|小規模企業/g,
    asked: (question, matched) => question.includes(matched),
  },
  {
    // The unadjusted variant of a seasonally adjusted headline.
    pattern: /原数値/g,
    asked: (question) => question.includes("原数値"),
  },
];

/** A 全国 / 全体 restatement: the headline scope, stated explicitly. */
const HEADLINE_SCOPE_RESET = /全国|全体/g;

/**
 * Whether the value at `valueIndex` in its (normalized) sentence
 * is scoped to a subgroup the question did not ask for. A
 * parenthetical qualifier immediately after the value
 * ("1.02倍（正社員）") scopes it too.
 */
export function isSubgroupScopedValue(
  sentence: string,
  valueIndex: number | undefined,
  question: string,
  valueEnd?: number,
): boolean {
  const normalizedQuestion = (question ?? "").normalize("NFKC");
  const limit = valueIndex ?? sentence.length;
  let scoped = false;
  let scopedAt = -1;
  const events: { index: number; reset: boolean; asked: boolean }[] = [];
  for (const qualifier of SUBGROUP_QUALIFIERS) {
    for (const match of sentence.matchAll(qualifier.pattern)) {
      const index = match.index ?? 0;
      if (index >= limit) continue;
      // "正社員を含む有効求人倍率" includes the subgroup in the
      // figure; it does not scope the figure to the subgroup.
      const after = sentence.slice(index + match[0].length, index + match[0].length + 6);
      if (/^を?含(?:む|めた|めて)/.test(after)) continue;
      events.push({ index, reset: false, asked: qualifier.asked(normalizedQuestion, match[0]) });
    }
  }
  for (const match of sentence.matchAll(HEADLINE_SCOPE_RESET)) {
    const index = match.index ?? 0;
    if (index >= limit) continue;
    const after = sentence.slice(index + match[0].length, index + match[0].length + 4);
    if (/^(?:は|では|の|平均|値)/.test(after)) {
      events.push({ index, reset: true, asked: false });
    }
  }
  events.sort((a, b) => a.index - b.index);
  for (const event of events) {
    if (event.reset) {
      scoped = false;
      scopedAt = -1;
    } else if (!event.asked) {
      scoped = true;
      scopedAt = event.index;
    }
  }
  if (scoped && scopedAt >= 0) return true;
  // Parenthetical qualifier right after the value: 1.02倍（正社員）.
  if (valueEnd !== undefined) {
    const tail = sentence.slice(valueEnd, valueEnd + 16);
    const paren = tail.match(/^[（(]([^）)]{1,12})[）)]/);
    if (paren) {
      for (const qualifier of SUBGROUP_QUALIFIERS) {
        qualifier.pattern.lastIndex = 0;
        const match = qualifier.pattern.exec(paren[1]);
        if (match && !qualifier.asked(normalizedQuestion, match[0])) return true;
      }
    }
  }
  return false;
}

/**
 * Whether the sentence states the asked figure with a subgroup
 * qualifier the question asked for, the qualifier adjacent to
 * an indicator term from the question （正社員有効求人倍率 /
 * 東京都の有効求人倍率 / 男性の完全失業率）. Adjacency to the
 * ASKED indicator is what separates it from a qualifier naming
 * a different figure in the same release （東京都の就業率）.
 */
export function statesAskedSubgroupFigure(
  sentence: string,
  valueIndex: number | undefined,
  question: string,
): boolean {
  const normalizedQuestion = (question ?? "").normalize("NFKC");
  const limit = valueIndex ?? sentence.length;
  const indicatorTerms = recoveryIndicatorTerms(question);
  for (const qualifier of SUBGROUP_QUALIFIERS) {
    for (const match of sentence.matchAll(qualifier.pattern)) {
      const index = match.index ?? 0;
      if (index >= limit) continue;
      if (!qualifier.asked(normalizedQuestion, match[0])) continue;
      const rest = sentence.slice(index + match[0].length, limit);
      const adjacent = rest.replace(/^の/, "");
      if (
        indicatorTerms.some(
          (term) => term !== match[0] && adjacent.startsWith(term),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export type RecoverySourceRole = "decision-release" | "briefing" | "major-report" | "minutes-archive" | "index-page" | "unknown";

/**
 * The material role of a source (register §54: the selection
 * priority is decision release > briefing / press conference >
 * major report > minutes and archives). Deterministic, from the
 * title's form and the domain tier; "unknown" when neither speaks.
 */
export function classifyRecoverySourceRole(
  title: string,
  authorityTier: OriginSourceAuthorityTier,
): RecoverySourceRole {
  // Index/schedule pages first (§74): a schedule page's title
  // contains the decision words it indexes ("金融政策決定会合の
  // 日程" contains 決定会合), and production RM-2 selected
  // exactly such a page as the BOJ's sole representative while
  // the decision documents fell to the per-domain cap.
  if (/日程|スケジュール|予定表|索引|インデックス/.test(title)) return "index-page";
  if (/議事要旨|議事録|会議録/.test(title)) return "minutes-archive";
  if (/会見|記者会見|説明資料/.test(title)) return "briefing";
  if (authorityTier === "official" && /決定|公表|声明|速報/.test(title)) return "decision-release";
  if (authorityTier === "major-news") return "major-report";
  return "unknown";
}

interface RawCandidate {
  displayValue: string;
  normalizedValue: string;
  unit?: string;
  /** Character offset of the value in its sentence, for period binding. */
  valueIndex?: number;
}

/**
 * The latest full date a sentence states (YYYY年M月D日 or YYYY年M月）.
 * The design's freshness rule is that a value's newness is judged by
 * the value's own date, not the source's: a September article and a
 * June article both "state" 1.0%, but only the September-dated
 * sentence states it as September's value.
 *
 * A month expression immediately followed by 期 or 決算 is a
 * fiscal-period label ("2026年3月期" = the fiscal year ending
 * March 2026), not a stated month: reading it as the value's date
 * stamps a full-year figure with the period's closing month
 * (register §86, the RM-1 mechanism — the same artifact as the
 * publication-date reader in originSearchGrounding). The day
 * form is unaffected: a period label never carries a day.
 */
function latestStatedDate(sentence: string): string | undefined {
  let best: string | undefined;
  for (const match of sentence.matchAll(/(\d{4})年(\d{1,2})月(?:(\d{1,2})日)?/g)) {
    if (!match[3]) {
      const rest = sentence.slice((match.index ?? 0) + match[0].length);
      if (rest.startsWith("期") || rest.startsWith("決算")) continue;
    }
    const iso = `${match[1]}-${match[2].padStart(2, "0")}-${(match[3] ?? "1").padStart(2, "0")}`;
    if (!best || iso > best) best = iso;
  }
  for (const match of sentence.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const iso = `${match[1]}-${match[2]}-${match[3]}`;
    if (!best || iso > best) best = iso;
  }
  return best;
}

/**
 * The newest edition a text states, read chunk by chunk (round 7,
 * measure S-1): parseOriginOfficialEdition reads ONE edition per
 * text (its first formal label), so a whole excerpt — which may
 * name several editions — is read sentence by sentence and the
 * newest reading wins. Used for the source-level edition of a
 * candidate whose own sentence states none: a release page's
 * heading names the edition while its value sentence states the
 * bare figure (the deterministic release-page candidate of round 6
 * carries its edition only there).
 */
function newestEditionInText(text: string): OriginOfficialEdition | null {
  let best: OriginOfficialEdition | null = null;
  for (const chunk of text.split(/[。！？!?\n]+/)) {
    const edition = parseOriginOfficialEdition(chunk);
    if (edition && (!best || edition.sortKey > best.sortKey)) best = edition;
  }
  return best;
}

/**
 * A reference-period expression stated inside a sentence, with its
 * position (contested-resolution slice, 2027-01-01).
 *
 * The production failure this fixes: a statistics release states
 * BOTH the latest monthly value and older-period values in one
 * document ("2026年11月の完全失業率は2.4%でした。2025年平均の
 * 完全失業率は2.5%でした。"). The annual-average sentence names
 * its period in a form the edition reader does not parse
 * （年平均 is not ○月分）, so the candidate fell back to its
 * SOURCE's edition — the November release itself — and the
 * 2025 annual value entered the vote wearing the newest edition,
 * the official domain, and the release's publication date. It
 * out-scored the actual November value; the template then
 * refused the winner for lacking an official headline and the
 * answer landed as an abstention / citation list, even though
 * the pool held the current value with official support.
 * Values for different reference periods do not contradict each
 * other, so the fix is binding, not gate relaxation: a value
 * whose own sentence states its period binds to THAT period and
 * never inherits the source's edition. The vote's existing
 * edition discipline then disqualifies the older-period group,
 * exactly as it already did for ○月分-shaped stale editions.
 *
 * Forms read here, beyond the edition reader's ○月分 / ○-○月期 /
 * ○月1日現在 (which are scanned too, so a sentence naming two
 * periods binds each value to its own): the plain monthly form
 * (2026年11月の / 2026年11月時点 — a full date 2026年11月30日
 * is a publication/event date, not a reference period, and does
 * not match), 第N四半期 quarters, 年平均 annual averages,
 * 年分 annual editions, and 年度 fiscal years. Sort keys follow
 * the edition convention (year * 100 + final month): an annual
 * figure sorts at its period's end (December; a fiscal year at
 * its closing March), so a previous year's annual average is
 * strictly older than this year's latest month, while a
 * same-year annual figure ties the December month and the
 * contest is left unresolved rather than guessed.
 */
export interface RecoverySentencePeriod {
  sortKey: number;
  label: string;
  kind: RecoveryPeriodKind;
  /** Character offset of the expression in the (normalized) sentence. */
  index: number;
  /** Character offset just past the expression. */
  end: number;
}

function warekiToGregorian(token: string): number {
  return 2018 + (token === "元" ? 1 : Number(token));
}

export function scanRecoverySentencePeriods(sentence: string): RecoverySentencePeriod[] {
  const found: RecoverySentencePeriod[] = [];
  const push = (
    match: RegExpMatchArray,
    sortKey: number,
    kind: RecoveryPeriodKind,
  ): void => {
    const index = match.index ?? 0;
    found.push({ sortKey, label: match[0], kind, index, end: index + match[0].length });
  };
  const monthOk = (month: number): boolean =>
    Number.isInteger(month) && month >= 1 && month <= 12;
  // Annual average first: 2025年平均 / 令和7年平均 / 2025年度平均.
  for (const match of sentence.matchAll(/(20\d{2})年度?平均/g)) {
    push(match, Number(match[1]) * 100 + 12, "annual-average");
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年度?平均/g)) {
    push(match, warekiToGregorian(match[1]) * 100 + 12, "annual-average");
  }
  // Monthly editions, composite and plain （○月分）.
  for (const match of sentence.matchAll(/(20\d{2})年[（(]令和(?:元|\d{1,2})年[）)](\d{1,2})月分/g)) {
    if (monthOk(Number(match[2]))) push(match, Number(match[1]) * 100 + Number(match[2]), "month");
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年(\d{1,2})月分/g)) {
    if (monthOk(Number(match[2]))) {
      push(match, warekiToGregorian(match[1]) * 100 + Number(match[2]), "month");
    }
  }
  for (const match of sentence.matchAll(/(20\d{2})年(\d{1,2})月分/g)) {
    if (monthOk(Number(match[2]))) push(match, Number(match[1]) * 100 + Number(match[2]), "month");
  }
  // Reference dates （○月1日現在）.
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年(\d{1,2})月1日現在/g)) {
    if (monthOk(Number(match[2]))) {
      push(match, warekiToGregorian(match[1]) * 100 + Number(match[2]), "month");
    }
  }
  for (const match of sentence.matchAll(/(20\d{2})年(\d{1,2})月1日現在/g)) {
    if (monthOk(Number(match[2]))) push(match, Number(match[1]) * 100 + Number(match[2]), "month");
  }
  // Quarters: ○-○月期 ranges and 第N四半期.
  for (const match of sentence.matchAll(/(20\d{2})年(\d{1,2})[-~〜～](\d{1,2})月期/g)) {
    const start = Number(match[2]);
    const end = Number(match[3]);
    if ([1, 4, 7, 10].includes(start) && end === start + 2) {
      push(match, Number(match[1]) * 100 + end, "quarter");
    }
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年(\d{1,2})[-~〜～](\d{1,2})月期/g)) {
    const start = Number(match[2]);
    const end = Number(match[3]);
    if ([1, 4, 7, 10].includes(start) && end === start + 2) {
      push(match, warekiToGregorian(match[1]) * 100 + end, "quarter");
    }
  }
  for (const match of sentence.matchAll(/(20\d{2})年第([1-4])四半期/g)) {
    push(match, Number(match[1]) * 100 + Number(match[2]) * 3, "quarter");
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年第([1-4])四半期/g)) {
    push(match, warekiToGregorian(match[1]) * 100 + Number(match[2]) * 3, "quarter");
  }
  // Annual editions （年分） and fiscal years （年度）.
  for (const match of sentence.matchAll(/(20\d{2})年分/g)) {
    push(match, Number(match[1]) * 100 + 12, "annual");
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年分/g)) {
    push(match, warekiToGregorian(match[1]) * 100 + 12, "annual");
  }
  for (const match of sentence.matchAll(/(20\d{2})年度/g)) {
    push(match, (Number(match[1]) + 1) * 100 + 3, "annual");
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年度/g)) {
    push(match, (warekiToGregorian(match[1]) + 1) * 100 + 3, "annual");
  }
  // Plain monthly reference (2026年11月の / 2026年11月時点）: the
  // month must be followed by a reference particle, never by a
  // day number (a full date is when something happened, not the
  // period a statistic describes) and never by から (a change's
  // starting point, whose value the rate extractor already drops).
  for (const match of sentence.matchAll(/(20\d{2})年(\d{1,2})月(?=の|時点|は|、|）|\))/g)) {
    if (monthOk(Number(match[2]))) push(match, Number(match[1]) * 100 + Number(match[2]), "month");
  }
  for (const match of sentence.matchAll(/令和(元|\d{1,2})年(\d{1,2})月(?=の|時点|は|、|）|\))/g)) {
    if (monthOk(Number(match[2]))) {
      push(match, warekiToGregorian(match[1]) * 100 + Number(match[2]), "month");
    }
  }
  // Resolve overlaps: earliest start wins, the longer expression
  // wins a shared start （年度平均 over 年度, ○月分 over plain ○月）.
  found.sort((a, b) => a.index - b.index || b.end - a.end);
  const periods: RecoverySentencePeriod[] = [];
  for (const period of found) {
    if (periods.some((kept) => period.index < kept.end && kept.index < period.end)) continue;
    periods.push(period);
  }
  return periods;
}

/**
 * The period a value at `valueIndex` binds to: the nearest period
 * expression stated before it (the usual "2026年11月の…は2.4%"
 * shape), else the nearest one after it ("2.4%（2026年11月）"),
 * else undefined — the caller then falls back to the source's
 * edition, exactly as before this slice.
 */
function periodForValue(
  periods: readonly RecoverySentencePeriod[],
  valueIndex: number | undefined,
): RecoverySentencePeriod | undefined {
  if (periods.length === 0) return undefined;
  if (valueIndex === undefined) {
    return periods.reduce((best, period) => (period.sortKey > best.sortKey ? period : best));
  }
  let before: RecoverySentencePeriod | undefined;
  for (const period of periods) {
    if (period.end <= valueIndex && (!before || period.index > before.index)) before = period;
  }
  if (before) return before;
  let after: RecoverySentencePeriod | undefined;
  for (const period of periods) {
    if (period.index >= valueIndex && (!after || period.index < after.index)) after = period;
  }
  return after;
}

function extractRateCandidates(sentence: string, includeForecast = false): RawCandidate[] {
  if (!includeForecast && isForecastOnly(sentence)) return [];
  // Japanese official statistics write a negative rate with the
  // triangle sign directly before the number (▲0.0%, △0.1%), the
  // ESRI GDP release being the canonical case. Until round 7
  // (measure S-3) the pattern only knew the ASCII minus, so the
  // sign was silently dropped: ▲0.0% entered the vote as +0.0% and
  // ▲0.1% as +0.1% — the current value never existed as a candidate
  // in its stated form, and a negative real figure (実質▲0.4%)
  // merged into the positive group of the same magnitude (the
  // nominal 0.4% group), inflating a wrong value's candidate count.
  // The triangle folds to "-" in the display form, the same folding
  // normalizeSurface already applies to the −/‐ variants. The
  // marker must sit directly before the digits, and the digits must
  // still be closed by a rate unit, so a section-mark ▲ far from
  // any rate ("▲2026年…") cannot sign a value it does not touch.
  const matches = [...sentence.matchAll(/([▲△])?(-?\d[\d,]*(?:\.\d+)?)\s*(%|パーセント|倍)/g)];
  const out: RawCandidate[] = [];
  matches.forEach((match, index) => {
    // In a change construction (1.00%から1.25%へ / 0.75%→1.25%) the
    // value on the left is the PREVIOUS value, stated as history —
    // counting it as a statement of the current rate is what made
    // round 5's stale 1.0% out-poll the current 1.25% (F-03). It is
    // excluded whenever a successor value follows in the sentence.
    // Fact-ledger L1: the window also admits the hedged form
    // ("1.0%程度から1.25%程度に引き上げ"), where 程度 sits between
    // the value and から — the same construction, previously read
    // as a current-value statement of the old rate.
    if (index < matches.length - 1) {
      const after = sentence.slice(
        (match.index ?? 0) + match[0].length,
        (match.index ?? 0) + match[0].length + 6,
      );
      if (/^\s*(?:程度|前後)?\s*(?:から|→)/.test(after)) return;
    }
    const parsed = Number(match[2].replace(/,/g, ""));
    if (!Number.isFinite(parsed)) return;
    const negative = match[1] !== undefined || match[2].startsWith("-");
    const value = negative ? -Math.abs(parsed) : parsed;
    const unit = match[3] === "パーセント" ? "%" : match[3];
    out.push({
      displayValue: `${negative ? "-" : ""}${match[2].replace(/^-/, "")}${match[3]}`,
      normalizedValue: canonicalNumber(value),
      unit,
      valueIndex: match.index ?? 0,
    });
  });
  return out;
}

/** Offset of `unit` in the few characters after a number, when only whitespace intervenes; -1 otherwise. */
function unitOffsetAfter(sentence: string, end: number, unit: string): number {
  const tail = sentence.slice(end, end + 6);
  const offset = tail.indexOf(unit);
  if (offset < 0 || !/^\s*$/.test(tail.slice(0, offset))) return -1;
  return offset;
}

function extractPriceCandidates(sentence: string): RawCandidate[] {
  const out: RawCandidate[] = [];
  for (const num of findJpNumbers(sentence)) {
    if (unitOffsetAfter(sentence, num.end, "円") < 0) continue;
    // A price immediately labelled 基準/目標 is a target, not the
    // current price (F-04: "12月に基準175円へ").
    const before = sentence.slice(Math.max(0, num.start - 3), num.start);
    if (/(基準|目標)$/.test(before.trimEnd())) continue;
    out.push({
      displayValue: `${num.text}円`,
      normalizedValue: canonicalNumber(num.value),
      unit: "円",
      valueIndex: num.start,
    });
  }
  return out;
}

const QUESTION_ASKS_CHANGE = /増減|変化|増えた|減った|増加|減少/;
/**
 * Age values (〜歳), the age type added under the 2026-12-03
 * adjudication. Mirrors the rate extractor's forecast discipline:
 * an age stated only as a forecast/assumption is not a fact
 * unless the caller asked for forecast-inclusive extraction.
 * The plausibility bound (0–130) keeps era years and counts that
 * happen to precede 歳 in non-age constructions out of the type.
 */
function extractAgeCandidates(sentence: string, includeForecast = false): RawCandidate[] {
  if (!includeForecast && isForecastOnly(sentence)) return [];
  const out: RawCandidate[] = [];
  for (const num of findJpNumbers(sentence)) {
    const offset = unitOffsetAfter(sentence, num.end, "歳");
    if (offset < 0) continue;
    if (num.value < 0 || num.value > 130) continue;
    out.push({
      displayValue: `${num.text}歳`,
      normalizedValue: canonicalNumber(num.value),
      unit: "歳",
      valueIndex: num.start,
    });
  }
  return out;
}

function extractCountCandidates(
  sentence: string,
  question: string,
  unit: "人" | "議席",
): RawCandidate[] {
  const asksChange = QUESTION_ASKS_CHANGE.test(question);
  // DR-P65 (register §85): seat counts are stated with either
  // surface unit — 465議席 in formal summaries, 465人 in most
  // prose (and the question itself asks 何人). Accepting only
  // 議席 left the seats extraction blind to the natural sources,
  // so the value vote found no candidates even when two kept
  // sources stated both counts (production RM-7). Both surfaces
  // normalize to the canonical unit so the same count stated
  // either way agrees across sources; the display form keeps the
  // surface the source itself used.
  const surfaceUnits: readonly string[] = unit === "議席" ? ["議席", "人"] : [unit];
  // DR-P75 (register §93): the 人 surface is not seat-specific —
  // attendance, current membership and faction counts all use
  // it, and repeated across domains they could be voted as seat
  // counts (PR #1689 review). A 人-form candidate for the seats
  // type therefore requires a seat-specific assertion in the
  // same sentence (定数 or 議席 — the anchors every legitimate
  // 人-form seat statement carries); the 議席 surface is
  // seat-specific by itself and needs nothing more.
  const sentenceStatesSeats = unit !== "議席" || /定数|議席/.test(sentence);
  const out: RawCandidate[] = [];
  for (const num of findJpNumbers(sentence)) {
    let surfaceUnit: string | null = null;
    let offset = -1;
    for (const candidateUnit of surfaceUnits) {
      const candidateOffset = unitOffsetAfter(sentence, num.end, candidateUnit);
      if (candidateOffset >= 0) {
        surfaceUnit = candidateUnit;
        offset = candidateOffset;
        break;
      }
    }
    if (surfaceUnit === null) continue;
    if (surfaceUnit === "人" && unit === "議席" && !sentenceStatesSeats) continue;
    if (!asksChange) {
      // A count stated as a change (▲53万人 / 53万人減 / 53万人
      // （0.43％）減少) is a delta, not the level the question asks
      // for (F-07). The change marker may sit a few characters past
      // the unit, behind a parenthesized rate; only filler characters
      // (brackets, digits, %, punctuation) may intervene.
      const before = sentence.slice(Math.max(0, num.start - 2), num.start);
      const unitEnd = num.end + offset + surfaceUnit.length;
      const afterUnit = sentence.slice(unitEnd, unitEnd + 14);
      if (
        /[▲△]/.test(before) ||
        /^[\s（(．.%％\d、，,）)]{0,12}(増加|減少|増|減)/.test(afterUnit)
      ) {
        continue;
      }
    }
    out.push({
      displayValue: `${num.text}${surfaceUnit}`,
      normalizedValue: canonicalNumber(num.value),
      unit,
      valueIndex: num.start,
    });
  }
  return out;
}

function extractDateCandidates(sentence: string): RawCandidate[] {
  const out: RawCandidate[] = [];
  for (const match of sentence.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) {
    const iso = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
    out.push({ displayValue: match[0], normalizedValue: iso });
  }
  for (const match of sentence.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    out.push({ displayValue: match[0], normalizedValue: `${match[1]}-${match[2]}-${match[3]}` });
  }
  return out;
}

function extractVersionCandidates(sentence: string): RawCandidate[] {
  const out: RawCandidate[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    if (seen.has(token)) return;
    seen.add(token);
    out.push({ displayValue: token, normalizedValue: token });
  };
  for (const match of sentence.matchAll(/\b(\d{2}H[12])\b/g)) push(match[1]);
  for (const match of sentence.matchAll(/(?:バージョン|version)\s*[:：]?\s*v?(\d+(?:\.\d+){1,3})/gi)) {
    push(match[1]);
  }
  for (const match of sentence.matchAll(/\bv(\d+\.\d+(?:\.\d+)?)\b/g)) push(match[1]);
  return out;
}

const ROLE_WORDS = "内閣総理大臣|総理大臣|首相|知事|大統領|市長";
/** Kanji compounds that sit next to role words but are events/offices, not people. */
const PERSON_NON_NAMES = new Set([
  "記者会見", "首相官邸", "官邸", "内閣", "会見", "一覧", "公式", "発表", "就任", "指名",
]);
function extractPersonCandidates(sentence: string): RawCandidate[] {
  const out: RawCandidate[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const name = raw.replace(/\s+/g, "");
    if (name.length < 2 || name.length > 5) return;
    if (new RegExp(ROLE_WORDS).test(name)) return;
    if (PERSON_NON_NAMES.has(name) || name.endsWith("会見") || name.includes("記者")) return;
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ displayValue: name, normalizedValue: name });
  };
  for (const match of sentence.matchAll(
    new RegExp(`(?:${ROLE_WORDS})\\s*(?:は|の|に)?\\s*([一-龠]{2,4}(?:\\s[一-龠]{1,4})?)`, "g"),
  )) {
    push(match[1]);
  }
  for (const match of sentence.matchAll(
    new RegExp(`([一-龠]{2,4}(?:\\s[一-龠]{1,4})?)\\s*(?:${ROLE_WORDS})(?:は|が|の)`, "g"),
  )) {
    push(match[1]);
  }
  return out;
}

const TEAM_GENERIC_KATAKANA = new Set(["シリーズ", "プロ野球", "チャンピオン"]);
/**
 * Bounded normalization for Japanese pro-baseball team names: the
 * same club is stated as ソフトバンク (short) and ソフトバンク
 * ホークス / 福岡ソフトバンクホークス (full), and the two forms
 * must land in one vote group (round 5, F-09). A trailing nickname
 * suffix and a leading home-city prefix are stripped when a core of
 * at least 2 characters remains; the display form keeps the
 * strongest occurrence's surface.
 */
const TEAM_NAME_SUFFIXES = [
  "ホークス", "イーグルス", "ライオンズ", "ファイターズ", "バファローズ",
  "マリーンズ", "スワローズ", "ジャイアンツ", "タイガース", "ドラゴンズ",
];
const TEAM_NAME_PREFIXES = [
  "福岡", "北海道", "東北", "横浜", "広島", "千葉", "埼玉", "大阪", "神戸", "仙台", "名古屋", "東京",
];
function normalizeTeamName(name: string): string {
  let core = name;
  for (const suffix of TEAM_NAME_SUFFIXES) {
    if (core.endsWith(suffix) && core.length - suffix.length >= 2) {
      core = core.slice(0, core.length - suffix.length);
      break;
    }
  }
  for (const prefix of TEAM_NAME_PREFIXES) {
    if (core.startsWith(prefix) && core.length - prefix.length >= 3) {
      core = core.slice(prefix.length);
      break;
    }
  }
  return core;
}
function extractTeamCandidates(sentence: string, question: string): RawCandidate[] {
  if (!/優勝|日本一|制覇/.test(sentence)) return [];
  const out: RawCandidate[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    const normalized = normalizeTeamName(name);
    if (seen.has(normalized)) return;
    seen.add(normalized);
    out.push({ displayValue: name, normalizedValue: normalized });
  };
  // Katakana team names stated as the subject of the win
  // (ソフトバンクが4連勝で…日本一): the run must be followed by a
  // particle, which keeps generic words like シリーズ2026 out.
  for (const match of sentence.matchAll(/([ァ-ヶー]{3,})\s*(?=[がはをにのと])/g)) {
    const name = match[1];
    if (TEAM_GENERIC_KATAKANA.has(name)) continue;
    push(name);
  }
  // University winners (箱根駅伝 shape): only when the question is
  // about a winning school.
  if (/優勝校|大学/.test(question)) {
    for (const match of sentence.matchAll(/([一-龠]{2,6}(?:大学|学院))\s*(?=[がはをにのと])/g)) {
      push(match[1]);
    }
  }
  return out;
}

function extractRawCandidates(
  type: RecoveryAnswerType,
  sentence: string,
  question: string,
  includeForecast = false,
): RawCandidate[] {
  switch (type) {
    case "rate_percent":
      return extractRateCandidates(sentence, includeForecast);
    case "price_money":
      return extractPriceCandidates(sentence);
    case "count_people":
      return extractCountCandidates(sentence, question, "人");
    case "count_seats":
      return extractCountCandidates(sentence, question, "議席");
    case "age":
      return extractAgeCandidates(sentence, includeForecast);
    case "date":
      return extractDateCandidates(sentence);
    case "version":
      return extractVersionCandidates(sentence);
    case "person_name":
      return extractPersonCandidates(sentence);
    case "team_name":
      return extractTeamCandidates(sentence, question);
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Source metadata
// ---------------------------------------------------------------------------

interface SourceMeta {
  domain: string;
  authorityTier: OriginSourceAuthorityTier;
  publishedAt?: string;
  role: RecoverySourceRole;
}

function domainOfSource(source: RecoveryValueSourceInput): string {
  if (source.domain) return source.domain.toLowerCase().replace(/^www\./, "");
  try {
    return new URL(source.url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function metaOfSource(source: RecoveryValueSourceInput): SourceMeta {
  const domain = domainOfSource(source);
  const authorityTier = source.authorityTier ?? classifyOriginDomainTier(domain);
  return {
    domain,
    authorityTier,
    publishedAt: source.publishedAt ?? source.revisionTimestamp,
    role: classifyRecoverySourceRole(source.title ?? "", authorityTier),
  };
}

// ---------------------------------------------------------------------------
// Extraction over the packet
// ---------------------------------------------------------------------------

/**
 * Question terms that name no figure: temporal / generic words a
 * value sentence may carry without stating the asked indicator
 * ("最新の調査では回答者の80%が…"). Excluded from the indicator
 * keys below so such a sentence cannot claim the lead.
 */
const NON_INDICATOR_QUESTION_TERMS: ReadonlySet<string> = new Set([
  "最新", "現在", "直近", "今月", "先月", "今年", "昨年", "日本",
  "数値", "成長率", "教えて", "ください", "いくつ", "何人", "何歳",
]);

/**
 * The asked figure's indicator terms, read off the question:
 * kanji and katakana runs of two or more characters, minus the
 * generic terms above. "最新の完全失業率" yields 完全失業率；
 * "実質GDP成長率" yields 実質 (成長率 alone names no figure —
 * a 名目GDP成長率 sentence must not claim a real-GDP lead).
 * An empty result (a question naming no indicator term) leaves
 * the lead rule exactly as it was.
 */
export function recoveryIndicatorTerms(question: string): string[] {
  const normalized = (question ?? "").normalize("NFKC");
  const terms: string[] = [];
  for (const match of normalized.matchAll(/[\u4e00-\u9faf]{2,}|[ァ-ヶー]{2,}/g)) {
    const term = match[0];
    if (NON_INDICATOR_QUESTION_TERMS.has(term)) continue;
    if (!terms.includes(term)) terms.push(term);
    // The shortened form a release itself uses after naming the
    // figure in full （完全失業率 → 失業率, 有効求人倍率 →
    // 求人倍率）: the suffix of a rate/index term still names
    // the asked figure, and a sentence using it is that
    // figure's statement, not another indicator's.
    if (term.length >= 4 && /(?:率|倍率|指数|金利)$/.test(term)) {
      const shortened = term.slice(-3);
      if (!terms.includes(shortened)) terms.push(shortened);
    }
  }
  return terms;
}

const RATE_BASIS_MARKERS: readonly { marker: string; basis: RecoveryRateBasis }[] = [
  { marker: "年率換算", basis: "annualized" },
  { marker: "前年同期比", basis: "year-on-year" },
  { marker: "前期比", basis: "quarter-on-quarter" },
  { marker: "年率", basis: "annualized" },
];

/**
 * The basis a rate value carries, when its marker sits
 * immediately before it — only particles / sign between marker
 * and value ("前期比0.3%", "年率換算では1.2%", "（年率換算1.2%）").
 * A marker governing another number first ("前年同期比0.1
 * ポイント低下し、2.4%") is not adjacent and reads as no
 * basis: the level value is never dressed in a change's basis.
 */
export function recoveryRateBasisForValue(
  sentence: string,
  valueIndex: number | undefined,
): RecoveryRateBasis | undefined {
  if (valueIndex === undefined) return undefined;
  let best: { end: number; basis: RecoveryRateBasis } | undefined;
  for (const { marker, basis } of RATE_BASIS_MARKERS) {
    let from = 0;
    for (;;) {
      const at = sentence.indexOf(marker, from);
      if (at < 0 || at >= valueIndex) break;
      const end = at + marker.length;
      const between = sentence.slice(end, valueIndex);
      if (/^[\s　]*(?:では|で|は|、|：|:)?[\s　]*[+＋\-−▲△]?[\s　]*$/.test(between)) {
        if (!best || end > best.end) best = { end, basis };
      }
      from = at + marker.length;
    }
  }
  return best?.basis;
}

/**
 * Extract typed candidate values from the evidence packet's
 * sentences. Each packet sentence is matched against the type's
 * patterns on an NFKC-normalized copy (full-width digits and the
 * full-width percent sign fold to their half-width forms, so
 * １億2269万 and 1億2269万 are the same value); the candidate keeps
 * the source metadata of the sentence's source.
 */
export function extractRecoveryCandidateValues(
  question: string,
  packet: RecoveryEvidencePacket,
  sources?: readonly RecoveryValueSourceInput[],
  options?: { includeForecast?: boolean },
): RecoveryCandidateValue[] {
  const type = classifyRecoveryAnswerType(question);
  if (
    type === "law_existence" ||
    type === "procedure" ||
    type === "calculation" ||
    type === "existence" ||
    type === "other"
  ) {
    return [];
  }
  const metas = (sources ?? []).map(metaOfSource);
  // Round 7 (measure S-1): the edition each source belongs to —
  // its title's edition, else the newest edition its own text
  // states. When the caller passes no sources, the packet's own
  // sentences are the only text available and are read the same
  // way (title sentences included). A candidate whose sentence
  // states an edition binds to THAT edition (an article titled
  // with September's release can still state August's value as
  // history, in a sentence that names August); only a sentence
  // stating none falls back to its source's edition.
  const sourceEditions = new Map<number, OriginOfficialEdition>();
  if (sources) {
    sources.forEach((source, index) => {
      const edition =
        parseOriginOfficialEdition(source.title ?? "") ??
        newestEditionInText(source.excerpt ?? source.body ?? "");
      if (edition) sourceEditions.set(index, edition);
    });
  } else {
    for (const sentence of packet.sentences) {
      const edition = parseOriginOfficialEdition(sentence.text);
      if (!edition) continue;
      const previous = sourceEditions.get(sentence.sourceIndex);
      if (!previous || edition.sortKey > previous.sortKey) {
        sourceEditions.set(sentence.sourceIndex, edition);
      }
    }
  }
  const indicatorTerms = recoveryIndicatorTerms(question);
  const candidates: RecoveryCandidateValue[] = [];
  packet.sentences.forEach((sentence, sentenceIndex) => {
    const meta = metas[sentence.sourceIndex];
    const normalizedSentence = normalizeSurface(sentence.text);
    const indicatorTermMentionCount = indicatorTerms.filter((term) =>
      normalizedSentence.includes(term),
    ).length;
    const mentionsAskedIndicator = indicatorTermMentionCount > 0;
    const statedDate = latestStatedDate(normalizedSentence);
    const sourceEdition = sourceEditions.get(sentence.sourceIndex);
    // Contested-resolution slice (2027-01-01): a value whose own
    // sentence states its reference period — in any of the forms
    // scanRecoverySentencePeriods reads, the edition reader's
    // ○月分 included — binds to THAT period, position by
    // position, and never inherits the source's edition. The
    // inheritance is what dressed a previous year's annual
    // average in the newest release's edition and made it
    // contest (or out-score) the latest monthly value. Only a
    // sentence stating no period at all falls back to the
    // source's edition, exactly as before.
    const sentencePeriods = scanRecoverySentencePeriods(normalizedSentence);
    for (const raw of extractRawCandidates(type, normalizedSentence, question, options?.includeForecast ?? false)) {
      const sentencePeriod = periodForValue(sentencePeriods, raw.valueIndex);
      const edition = sentencePeriod
        ? {
            sortKey: sentencePeriod.sortKey,
            label: sentencePeriod.label,
            kind: sentencePeriod.kind,
          }
        : sourceEdition
          ? {
              sortKey: sourceEdition.sortKey,
              label: sourceEdition.label,
              kind: (sourceEdition.quarter !== undefined ? "quarter" : "month") as RecoveryPeriodKind,
            }
          : undefined;
      candidates.push({
        type,
        displayValue: raw.displayValue,
        normalizedValue: raw.normalizedValue,
        ...(raw.unit ? { unit: raw.unit } : {}),
        sourceIndex: sentence.sourceIndex,
        domain: meta?.domain ?? "",
        authorityTier: meta?.authorityTier ?? "general",
        ...(meta?.publishedAt ? { publishedAt: meta.publishedAt } : {}),
        ...(statedDate ? { statedDate } : {}),
        ...(edition
          ? {
              editionSortKey: edition.sortKey,
              editionLabel: edition.label,
              periodKind: edition.kind,
            }
          : {}),
        inTitleOnly: sentence.origin === "title",
        packetScore: sentence.score,
        statementStatus: classifyRecoveryStatementStatus(normalizedSentence),
        statementMeaning: classifyRecoveryStatementMeaning(normalizedSentence),
        ...(extractRecoveryStatementScope(normalizedSentence)
          ? { statementScope: extractRecoveryStatementScope(normalizedSentence) }
          : {}),
        inLeadSentence: false,
        isComponentValue:
          COMPONENT_MARKERS.test(normalizedSentence) ||
          isSubgroupScopedValue(
            normalizedSentence,
            raw.valueIndex,
            question,
            raw.valueIndex !== undefined
              ? raw.valueIndex + raw.displayValue.length
              : undefined,
          ),
        packetSentenceIndex: sentenceIndex,
        ...(meta ? { sourceRole: meta.role } : {}),
        mentionsAskedIndicator,
        indicatorTermMentionCount,
        statesAskedSubgroupFigure: statesAskedSubgroupFigure(
          normalizedSentence,
          raw.valueIndex,
          question,
        ),
        ...(type === "rate_percent" &&
        recoveryRateBasisForValue(normalizedSentence, raw.valueIndex)
          ? { rateBasis: recoveryRateBasisForValue(normalizedSentence, raw.valueIndex) }
          : {}),
      });
    }
  });
  // The lead VALUE statement of each source (fact-ledger L1,
  // refined in L2): the first excerpt sentence that yields a
  // candidate. A release page's first sentence is often its
  // heading — the edition label, carrying no value — and the
  // figure is stated in the sentence after it; counting the
  // heading as the lead would demote the release's own figure
  // to a component (the round-7 B3 shape). What the lead rule
  // exists to separate is a source's first statement of the
  // figure from its later restatements (the PV-2 background
  // sentence), and that separation is unchanged.
  //
  // Anchor-reinforcement slice (2027-01-02): "the figure" is
  // the ASKED figure. A multi-indicator release states several
  // figures in its summary, and the first candidate sentence
  // is often a different indicator's — the Labour Force Survey
  // summary states 就業率62.9% before 完全失業率2.4%, so the
  // official statement of the asked figure was demoted to a
  // component and the template refused a confirmed latest
  // value for no-official-support even though the deterministic
  // anchor was fetched into the pool. The lead is therefore
  // the first excerpt sentence that names the asked indicator
  // and states a value as the figure itself (not a component,
  // not a forecast); a source whose value sentences never name
  // the indicator (label/value shape) keeps the previous rule,
  // as does a source with only component/forecast candidates.
  const leadValueSentenceBySource = new Map<number, number>();
  const leadRank = (candidate: RecoveryCandidateValue): number => {
    const statedAsFigure =
      !candidate.isComponentValue && candidate.statementStatus !== "forecast";
    if (!statedAsFigure) return 3;
    // A background restatement never outranks a statement of
    // the figure, however many indicator terms it names; and a
    // sentence naming the indicator in full （完全失業率 +
    // 失業率） outranks one naming only an incidental question
    // term (a region: 東京都の就業率は…).
    if (candidate.statementMeaning === "background") return 2;
    // Licence-rescue slice: when the question asks for a
    // subgroup figure, the statement naming that subgroup with
    // the indicator is the source's headline for this ask,
    // above the unqualified headline statement.
    if (candidate.statesAskedSubgroupFigure) return -1;
    const mentions = candidate.indicatorTermMentionCount ?? 0;
    if (mentions >= 2) return 0;
    if (mentions === 1) return 1;
    return 2;
  };
  const leadRankBySource = new Map<number, number>();
  for (const candidate of candidates) {
    if (candidate.inTitleOnly || candidate.packetSentenceIndex === undefined) continue;
    const rank = leadRank(candidate);
    const currentRank = leadRankBySource.get(candidate.sourceIndex);
    const current = leadValueSentenceBySource.get(candidate.sourceIndex);
    if (
      currentRank === undefined ||
      rank < currentRank ||
      (rank === currentRank &&
        (current === undefined || candidate.packetSentenceIndex < current))
    ) {
      leadRankBySource.set(candidate.sourceIndex, rank);
      leadValueSentenceBySource.set(candidate.sourceIndex, candidate.packetSentenceIndex);
    }
  }
  for (const candidate of candidates) {
    candidate.inLeadSentence =
      !candidate.inTitleOnly &&
      candidate.packetSentenceIndex !== undefined &&
      leadValueSentenceBySource.get(candidate.sourceIndex) === candidate.packetSentenceIndex;
  }
  return candidates;
}

/** Design weights (PR-3): official 3 / major-news 2 / specialist 2 / general 1. */
export const RECOVERY_TIER_WEIGHT: Readonly<Record<OriginSourceAuthorityTier, number>> = {
  official: 3,
  "major-news": 2,
  specialist: 2,
  general: 1,
};

// ---------------------------------------------------------------------------
// Voting
// ---------------------------------------------------------------------------

/**
 * Vote over candidate values. Candidates are self-describing (each
 * carries its domain and tier), so the optional `sources` argument —
 * accepted for the replay harness's (extractions, sources) call
 * shape — is not needed and is ignored.
 *
 * A group is eligible to confirm when at least two independent
 * domains state the value and not every occurrence is title-only.
 * Exactly one eligible group confirms; two or more eligible groups
 * confirm only when the best out-scores the runner-up, otherwise
 * the vote is "contested". With no eligible group the best group is
 * reported as "single" so shadow diagnostics can see how close it
 * came. Returns null when there are no candidates at all.
 *
 * Round 7 (measure S-1): a group whose stated edition is strictly
 * older than the newest edition stated anywhere in the pool is
 * disqualified before any of the above — it is not eligible, and
 * the "single" fallback never reports it as the leading value.
 */
export function voteRecoveryValues(
  candidates: readonly RecoveryCandidateValue[],
  _sources?: readonly RecoveryValueSourceInput[],
): RecoveryValueVote | null {
  void _sources;
  if (candidates.length === 0) return null;
  const type = candidates[0].type;

  // Recency bonus: the group holding the globally newest value date
  // earns +1 (design: 最新日＋1). A candidate's value date is its
  // sentence's stated date when present, else the source's
  // publication date. Ledger sources carry no publication dates, so
  // there the bonus rides on stated dates alone.
  const recencyMsOf = (candidate: RecoveryCandidateValue): number => {
    const raw = candidate.statedDate ?? candidate.publishedAt;
    if (!raw) return Number.NaN;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : Number.NaN;
  };
  let newestRecencyMs = Number.NaN;
  for (const candidate of candidates) {
    const ms = recencyMsOf(candidate);
    if (Number.isFinite(ms) && (!Number.isFinite(newestRecencyMs) || ms > newestRecencyMs)) {
      newestRecencyMs = ms;
    }
  }

  interface MutableGroup extends RecoveryValueVoteGroup {
    domainWeights: Map<string, number>;
    /** Strength of the occurrence the display form came from. */
    bestStrength: readonly [number, number, number];
    /** Newest value date among the group's candidates (NaN when undated). */
    newestRecencyMs: number;
    /** Newest edition among the group's candidates (undefined when unread). */
    editionSortKey: number | undefined;
  }
  const groupsByKey = new Map<string, MutableGroup>();
  for (const candidate of candidates) {
    const key = `${candidate.normalizedValue}||${candidate.unit ?? ""}`;
    let group = groupsByKey.get(key);
    if (!group) {
      group = {
        normalizedValue: candidate.normalizedValue,
        displayValue: candidate.displayValue,
        ...(candidate.unit ? { unit: candidate.unit } : {}),
        domains: [],
        score: 0,
        titleOnly: true,
        candidateCount: 0,
        domainWeights: new Map(),
        bestStrength: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
        newestRecencyMs: Number.NaN,
        editionSortKey: undefined,
      };
      groupsByKey.set(key, group);
    }
    group.candidateCount += 1;
    if (
      candidate.editionSortKey !== undefined &&
      (group.editionSortKey === undefined || candidate.editionSortKey > group.editionSortKey)
    ) {
      group.editionSortKey = candidate.editionSortKey;
    }
    const candidateRecencyMs = recencyMsOf(candidate);
    if (
      Number.isFinite(candidateRecencyMs) &&
      (!Number.isFinite(group.newestRecencyMs) || candidateRecencyMs > group.newestRecencyMs)
    ) {
      group.newestRecencyMs = candidateRecencyMs;
    }
    if (!candidate.inTitleOnly) group.titleOnly = false;
    const weight = RECOVERY_TIER_WEIGHT[candidate.authorityTier];
    const domainKey = candidate.domain || `source-${candidate.sourceIndex}`;
    const previous = group.domainWeights.get(domainKey);
    if (previous === undefined || weight > previous) {
      group.domainWeights.set(domainKey, weight);
    }
    // The group's display form comes from its strongest occurrence:
    // highest tier weight, then newest value date, then best packet
    // score (an undated occurrence sorts as -Infinity).
    const recencyMs = recencyMsOf(candidate);
    const strength: readonly [number, number, number] = [
      weight,
      Number.isFinite(recencyMs) ? recencyMs : Number.NEGATIVE_INFINITY,
      candidate.packetScore,
    ];
    const [bestWeight, bestPublished, bestScore] = group.bestStrength;
    if (
      strength[0] > bestWeight ||
      (strength[0] === bestWeight && strength[1] > bestPublished) ||
      (strength[0] === bestWeight && strength[1] === bestPublished && strength[2] > bestScore)
    ) {
      group.displayValue = candidate.displayValue;
      group.bestStrength = strength;
    }
  }

  const finalized: Array<{ newestRecencyMs: number; group: RecoveryValueVoteGroup }> =
    [...groupsByKey.values()].map((group) => {
    let score = 0;
    for (const weight of group.domainWeights.values()) score += weight;
    return {
      newestRecencyMs: group.newestRecencyMs,
      group: {
        normalizedValue: group.normalizedValue,
        displayValue: group.displayValue,
        ...(group.unit ? { unit: group.unit } : {}),
        domains: [...group.domainWeights.keys()].filter((d) => !d.startsWith("source-")),
        score,
        titleOnly: group.titleOnly,
        candidateCount: group.candidateCount,
        ...(group.editionSortKey !== undefined
          ? { editionSortKey: group.editionSortKey }
          : {}),
      } satisfies RecoveryValueVoteGroup,
    };
  });
  const groups: RecoveryValueVoteGroup[] = finalized.map((entry) => entry.group);
  // Recency bonus, applied on the finalized groups: a group earns +1
  // when one of its candidates carries the newest value date.
  if (Number.isFinite(newestRecencyMs)) {
    const newestKeys = new Set(
      candidates
        .filter((c) => recencyMsOf(c) === newestRecencyMs)
        .map((c) => `${c.normalizedValue}||${c.unit ?? ""}`),
    );
    for (const group of groups) {
      if (newestKeys.has(`${group.normalizedValue}||${group.unit ?? ""}`)) group.score += 1;
    }
  }
  // Edition discipline (round 7, measure S-1): the newest edition
  // stated anywhere in the pool sets the bar. A group whose own
  // edition is strictly older is a superseded edition — however
  // many domains restate it, and however new the articles restating
  // it are — and is disqualified from confirming or arbitrating.
  // The bar is pool-wide, not eligibility-wide: in the B1 shape the
  // current value's group is itself ineligible (a single domain),
  // yet its edition is what proves the eligible stale group old.
  // A group stating no edition is of unknown vintage and is never
  // disqualified (measure C's discipline); with no edition read
  // anywhere, nothing here changes.
  const poolNewestEditionSortKey = groups.reduce<number | undefined>(
    (max, group) =>
      group.editionSortKey !== undefined &&
      (max === undefined || group.editionSortKey > max)
        ? group.editionSortKey
        : max,
    undefined,
  );
  const isEditionDisqualified = (group: RecoveryValueVoteGroup): boolean =>
    poolNewestEditionSortKey !== undefined &&
    group.editionSortKey !== undefined &&
    group.editionSortKey < poolNewestEditionSortKey;
  for (const group of groups) {
    if (isEditionDisqualified(group)) group.editionDisqualified = true;
  }
  const eligible = groups.filter(
    (group) => !group.titleOnly && group.domains.length >= 2 && !group.editionDisqualified,
  );
  const ranked = [...groups].sort(
    (a, b) => b.score - a.score || b.candidateCount - a.candidateCount,
  );
  // The "single" fallback winner is picked from the groups that
  // survive the edition discipline: reporting a disqualified stale
  // group as the leading value would hand PR-4's diagnostics (and
  // any future consumer) the superseded figure as the pool's best.
  // The returned `groups` list keeps every group, disqualified
  // ones flagged, exactly as before.
  const rankedLivePool = ranked.filter((group) => !group.editionDisqualified);
  const rankedLive = rankedLivePool.length > 0 ? rankedLivePool : ranked;
  const rankedEligible = [...eligible].sort(
    (a, b) => b.score - a.score || b.candidateCount - a.candidateCount,
  );

  // Date-conflict guard: when an eligible rival holds a strictly
  // newer value date than the score leader, the leader may be the
  // STALE value kept alive by older articles (round 5's F-03: five
  // domains mention June's 1.0%, three state September's 1.25%).
  // Confirming the stale side is the one outcome worse than no
  // confirmation, so the vote degrades to contested and PR-4's
  // freshness rules arbitrate with full publication dates.
  const eligibleFinalized = finalized.filter(
    (entry) =>
      !entry.group.titleOnly &&
      entry.group.domains.length >= 2 &&
      !entry.group.editionDisqualified,
  );
  const newestEligibleMs = eligibleFinalized.reduce(
    (max, entry) =>
      Number.isFinite(entry.newestRecencyMs) && entry.newestRecencyMs > max
        ? entry.newestRecencyMs
        : max,
    Number.NEGATIVE_INFINITY,
  );
  const topFinalized = eligibleFinalized.find((entry) => entry.group === rankedEligible[0]);
  const dateConflict =
    rankedEligible.length >= 2 &&
    Number.isFinite(newestEligibleMs) &&
    (!Number.isFinite(topFinalized?.newestRecencyMs) ||
      (topFinalized?.newestRecencyMs ?? 0) < newestEligibleMs);

  let status: RecoveryValueVote["status"];
  let winner: RecoveryValueVoteGroup;
  if (rankedEligible.length === 1) {
    status = "confirmed";
    winner = rankedEligible[0];
  } else if (rankedEligible.length >= 2) {
    if (!dateConflict && rankedEligible[0].score > rankedEligible[1].score) {
      status = "confirmed";
      winner = rankedEligible[0];
    } else {
      status = "contested";
      winner = rankedEligible[0];
    }
  } else {
    status = "single";
    winner = rankedLive[0];
  }

  return {
    status,
    type,
    value: winner.displayValue,
    normalizedValue: winner.normalizedValue,
    ...(winner.unit ? { unit: winner.unit } : {}),
    domains: winner.domains,
    score: winner.score,
    groups: ranked,
  };
}

// ---------------------------------------------------------------------------
// Combined entry points (packet built internally)
// ---------------------------------------------------------------------------

function toPacketSources(
  sources: readonly RecoveryValueSourceInput[],
): Array<{ title: string; excerpt: string }> {
  return sources.map((source) => ({
    title: source.title ?? "",
    excerpt: source.excerpt ?? source.body ?? "",
  }));
}

/**
 * Extract candidates straight from sources (the packet is built
 * inside). The packet is built PER SOURCE and merged, not once
 * globally: the packet's global top-8 lets one verbose source crowd
 * out another source's answer-bearing line entirely (round 5, F-07:
 * the Statistics Bureau's headline line ranked below Worldometers'
 * boilerplate and methodology lines, so the official value never
 * reached the vote). Cross-source voting presupposes that every
 * source's strongest sentences are visible; a per-source packet is
 * what guarantees that, at the same per-source cap PR-2 set.
 */
export function extractRecoveryValues(
  sources: readonly RecoveryValueSourceInput[],
  question: string,
  options?: { includeForecast?: boolean },
): RecoveryCandidateValue[] {
  const packetSources = toPacketSources(sources);
  const candidates: RecoveryCandidateValue[] = [];
  sources.forEach((source, sourceIndex) => {
    const packet = buildGroundedResearchEvidencePacket(
      [packetSources[sourceIndex]],
      question,
    );
    // The single-source packet numbers its source 0; remap to the
    // caller's index so candidates keep pointing at their source.
    const remapped: RecoveryEvidencePacket = {
      sentences: packet.sentences.map((sentence) => ({ ...sentence, sourceIndex })),
    };
    candidates.push(...extractRecoveryCandidateValues(question, remapped, sources, options));
  });
  return candidates;
}

/** Extract and vote in one call (the replay harness's combined shape). */
export function extractAndVoteRecoveryValues(
  sources: readonly RecoveryValueSourceInput[],
  question: string,
): RecoveryValueVote | null {
  return voteRecoveryValues(extractRecoveryValues(sources, question));
}

// ---------------------------------------------------------------------------
// Shadow-mode wiring (the only production touch in PR-3)
// ---------------------------------------------------------------------------

export type RecoveryValueVoteMode = "off" | "shadow";

/**
 * Selected by ORIGIN_RECOVERY_VALUE_VOTE_MODE. Only the exact value
 * "shadow" enables the shadow hook; everything else — including an
 * unset variable — is off, so production behavior is unchanged
 * until the mode is deliberately registered (Stage 1 common rule:
 * switches default OFF / shadow).
 */
export function resolveRecoveryValueVoteMode(
  env: NodeJS.ProcessEnv | undefined,
): RecoveryValueVoteMode {
  return env?.ORIGIN_RECOVERY_VALUE_VOTE_MODE === "shadow" ? "shadow" : "off";
}

/** Types whose confirmed value is a pure scalar, safe to log as a number/code. */
const SCALAR_VOTE_TYPES: ReadonlySet<RecoveryAnswerType> = new Set([
  "rate_percent",
  "price_money",
  "count_people",
  "count_seats",
  "date",
  "version",
]);

/**
 * Shadow-mode hook for the grounded-research path, mirroring
 * logOriginPublicationGateShadow: run extraction + voting, log flat
 * scalar fields only, never throw and never touch the answer. The
 * confirmed value itself is logged only for scalar types (a number,
 * a date, a version token — the same "numbers and codes" discipline
 * as the other diagnostics); person/team names are recorded as
 * status and counts only.
 */
export function logRecoveryValueVoteShadow(input: {
  requestId: string;
  question: string;
  sources: readonly RecoveryValueSourceInput[];
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): RecoveryValueVote | null {
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  try {
    const type = classifyRecoveryAnswerType(input.question);
    const candidates = extractRecoveryValues(input.sources, input.question);
    const vote = voteRecoveryValues(candidates);
    logger("[origin-chat] recovery value vote (shadow)", {
      requestId: input.requestId,
      recoveryVoteType: type,
      recoveryVoteStatus: vote?.status ?? "none",
      recoveryCandidateCount: candidates.length,
      recoveryVoteDomainCount: vote?.domains.length ?? 0,
      recoveryVoteScore: vote?.score ?? 0,
      ...(vote && SCALAR_VOTE_TYPES.has(vote.type)
        ? { recoveryVoteValue: vote.normalizedValue.slice(0, 40) }
        : {}),
    });
    return vote;
  } catch (error) {
    logger("[origin-chat] recovery value vote (shadow) failed", {
      requestId: input.requestId,
      recoveryVoteError: error instanceof Error ? error.name : "UnknownError",
    });
    return null;
  }
}

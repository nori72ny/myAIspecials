import {
  classifyRecoveryAnswerType,
  extractRecoveryValues,
  RECOVERY_TIER_WEIGHT,
  voteRecoveryValues,
  type RecoveryAnswerType,
  type RecoveryCandidateValue,
  type RecoveryRateBasis,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import {
  buildOriginFactRecords,
  summarizeOriginFactRecords,
  type OriginFactLedgerObservation,
  type OriginFactRecord,
} from "./originFactLedger.js";
import { ORIGIN_OFFICIAL_SOURCE_TOPICS } from "../search/originOfficialSourceRouting.js";
import {
  classifyOriginSearchQuestion,
  classifyOriginTimeAttribute,
} from "../search/originSearchClassifier.js";
import {
  originSourcePeriodAnnotation,
  parseOriginOfficialEdition,
  type OriginOfficialEdition,
} from "../search/originOfficialEdition.js";

/**
 * Recovery build Stage 1, PR-4: the template direct-answer fallback
 * (RECOVERY_BUILD_STAGE1_DESIGN_2026-11-18, PR-4; adoption:
 * EXTERNAL_CONSULT_CHAT100_ADOPTION_2026-11-18 item 3).
 *
 * Round 5's freshness refusals (F-04/05/06/09/15) shared one shape:
 * the search layer DID retrieve sources stating the current value,
 * but the freshness gate dropped every candidate — periodic official
 * values (the weekly gasoline price, the monthly job-offer ratio,
 * the unemployment rate, quarterly GDP) are published on a cycle, so
 * "the page is not brand new" discarded values that are in fact the
 * latest published ones. The design's answer is that a value's
 * newness is judged by the VALUE's publication point, not the page's
 * retrieval freshness — and that when PR-3's cross-source vote has
 * confirmed a value, a deterministic template may state it directly,
 * with its as-of date and its sources, instead of refusing.
 *
 * This module is that template. It is pure and deterministic — no
 * model call, no prompt change — and it fires only on a CONFIRMED
 * scalar value:
 *
 *  - the answer type must be one of the templated scalar types
 *    (price_money / rate_percent / count_people / count_seats /
 *    date / team_name / version). Person names, law existence,
 *    procedures, calculations and everything else are excluded by
 *    design: the publication gate's fatal classes (ages, current
 *    office-holders, law names, statutory capacity) must not be
 *    weakened by a template that asserts them (F-01 stays with
 *    PR-2's evidence packet);
 *  - the value must be confirmed by PR-3's vote — at least two
 *    independent domains stating it, never title-only — or, when
 *    the vote is contested, resolved by the freshness arbitration
 *    below. A single-source value never fires;
 *  - the winning value's newest publication date (a candidate's
 *    source publication date, else the date its own sentence
 *    states) must lie within 365 days before `nowMs` — the
 *    fresh_general ceiling — and must exist at all: an undated
 *    value's currency cannot be verified, so it never fires.
 *
 * Freshness arbitration (the F-03 case): PR-3's date-conflict guard
 * degrades a vote to "contested" when an eligible rival holds a
 * strictly newer value date than the score leader (round 5: five
 * domains still mention June's 1.0%, three state September's
 * 1.25%). PR-4 arbitrates deterministically between the TWO
 * STRONGEST eligible groups by domain support (the summed tier
 * weights of the independent domains stating the value, before
 * PR-3's recency bonus): the stale-but-popular leader and its
 * strongest challenger — the one with the strictly newest
 * publication point wins. The pool is capped at two on purpose:
 * F-03's sources also state "2%" (the inflation target, carried
 * by two general blogs in October), and a date-only pick among
 * ALL eligible groups would state that instead of the policy
 * rate; a weakly supported group has neither the strongest
 * support nor the claim to be the contested value. A
 * tie, or no dated group in the pool, leaves the question
 * unanswered — the arbitration never guesses. This cannot
 * contradict PR-3's guard: the guard exists precisely to hand this
 * case to a date rule, and a vote PR-3 already confirmed is always
 * its own freshest eligible group (the guard degrades any vote
 * whose leader is not).
 *
 * Event-shaped answers (F-14, the most recent national election)
 * are NOT templated here: the answer is an event name plus a date,
 * PR-3 extracts no scalar candidate for it, and a date alone run
 * through this template would produce a sentence that does not
 * answer the question. F-14 is deferred to PR-5's nonexistence /
 * conditional-answer work and recorded as such in the design.
 *
 * The switch is ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE
 * ("off" default / "shadow" / "enforce"). This function computes
 * the same result in shadow and enforce; the CALLER decides what
 * shadow means (the chat router logs the attempt and delivers the
 * original answer byte-identically; enforce delivers the template
 * after the publication gate has also passed it). Mode "off"
 * short-circuits before any extraction.
 *
 * Official-support guard (F_GROUP_SOURCE_FIX_DESIGN_2026-11-19 §4,
 * the re-activation safety condition): round 6 measured this
 * template firing on pools that held NO official source at all —
 * the stale policy rate "0.25%" (F-03) and a forecast presented as
 * the GDP actual "1.0%" (F-15) both won their votes on unofficial
 * sources alone, while the offline ledger recovered the correct
 * values from official ones. The defect was the pool, not the vote,
 * so the vote itself is unchanged; what changes is whether the
 * template may state the confirmed value directly. For the
 * statistical scalar types (price_money / rate_percent /
 * count_people / count_seats), the winning value must be backed by
 * at least one official-domain source — a non-title-only candidate
 * in the winning group that either carries the "official"
 * authority tier or sits on a domain from the official-source
 * routing map. Neither existing judgment suffices alone, and no
 * third definition is introduced: the tier (classifyOriginDomainTier,
 * the judgment PR-3 weighs at 3) covers go.jp / lg.jp government
 * surfaces and vendor-official domains, but the Bank of Japan —
 * F-03's publisher — is not a go.jp host (boj.or.jp tiers
 * "general"); the routing map (ORIGIN_OFFICIAL_SOURCE_TOPICS,
 * #1380) is the curated statistical-publisher list that names it,
 * but covers only its eight topics. Their union is the codebase's
 * official-domain judgment for this guard. The other templated
 * types (date / team_name / version) are outside the guard's scope
 * and behave exactly as before. A winner without official support
 * does not fire: the question falls back to the ordinary answer
 * path, and the block is reported with reason
 * "no-official-support" so the router's structured recovery log
 * can tell it apart.
 *
 * Round 7 (ANSWER_ROUND7_DIAGNOSIS_2026-11-27, measure S-1): the
 * vote and this arbitration now read the EDITION. PR-3 disqualifies
 * a group whose stated edition is strictly older than the pool's
 * newest stated edition, and this module mirrors that
 * disqualification in its own eligibility, arbitrates contested
 * votes by edition before publication date, and — when a winning
 * group is entirely undated but carries a readable edition — lets
 * the edition serve as the value's date of last resort for the
 * freshness window (the deterministic release-page candidate's
 * shape: no provider date, no date in its value sentence, its
 * currency provable only by its edition).
 */

/**
 * DR-P24 binding discipline (2026-12-01, production f13acc6c):
 * the audit battery's statistics question ("今月の有効求人倍率と
 * 完全失業率を教えて") landed on this template after the synthesis
 * timed out, and the landing stated ONE value (2.4%, the
 * unemployment rate) bound to a source page's date (2026-12-01),
 * with neither the indicator it belonged to nor the reference
 * period it described (令和8年10月分) — while the pool DID hold
 * the current official releases. The value was right; its binding
 * was absent. Four rules now govern firing and stating:
 *
 *  1. A question asking for two or more indicators never fires
 *     the single-value template (reason
 *     "multi-indicator-question"): the template has one slot and
 *     no way to name which indicator it filled, so a partial
 *     value presented as the whole answer is worse than the
 *     ordinary fallback. Detection is deterministic: the
 *     question's conjunction segments are counted when they carry
 *     an indicator term.
 *  2. When a confirming source states an edition, the opening
 *     sentence binds the value to that reference period
 *     （令和8年10月分の公表値では…), not to a page date.
 *  3. (Reconstruction side) quoted excerpts are limited to the
 *     target period — see groundedResearchReconstruction.ts.
 *  4. For the statistical scalar types, a winner whose period
 *     cannot be identified at all — no edition on any of its
 *     candidates, no date stated in a value's own sentence, only
 *     a page's publication/revision date — is not stated
 *     (reason "value-period-unidentified"). A page date is a
 *     property of the page, not of the statistic.
 */
export type RecoveryTemplateFallbackMode = "off" | "shadow" | "enforce";

/**
 * Selected by ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE. Only the exact
 * values "shadow" and "enforce" enable the fallback; everything
 * else — including an unset variable — is off, so production
 * behavior is unchanged until the mode is deliberately registered
 * (Stage 1 common rule: switches default OFF / shadow).
 */
export function resolveRecoveryTemplateFallbackMode(
  env: NodeJS.ProcessEnv | undefined,
): RecoveryTemplateFallbackMode {
  if (env?.ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE === "shadow") return "shadow";
  if (env?.ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE === "enforce") return "enforce";
  return "off";
}

/** Answer types the template may state. Everything else never fires. */
export const RECOVERY_TEMPLATE_TYPES: ReadonlySet<RecoveryAnswerType> = new Set([
  "price_money",
  "rate_percent",
  "count_people",
  "count_seats",
  "date",
  "team_name",
  "version",
]);

/**
 * The statistical scalar types (§4 guard scope): values published
 * as official statistics, where a stale figure confirmed by
 * unofficial sources alone is the measured round-6 failure. Only
 * these types require official-domain support to fire; the other
 * templated types are unchanged.
 */
export const RECOVERY_TEMPLATE_OFFICIAL_SUPPORT_TYPES: ReadonlySet<RecoveryAnswerType> = new Set([
  "price_money",
  "rate_percent",
  "count_people",
  "count_seats",
]);

/**
 * Every domain the official-source routing map (#1380) names, across
 * all topics — reused verbatim, not re-listed. A candidate domain
 * matches on the exact host or a dot-boundary suffix, the same
 * matching classifyOriginDomainTier applies to its own sets.
 */
const OFFICIAL_ROUTING_DOMAINS: ReadonlySet<string> = new Set(
  ORIGIN_OFFICIAL_SOURCE_TOPICS.flatMap((topic) => topic.domains),
);

function isOfficialRoutingDomain(domain: string): boolean {
  if (!domain) return false;
  for (const known of OFFICIAL_ROUTING_DOMAINS) {
    if (domain === known || domain.endsWith(`.${known}`)) return true;
  }
  return false;
}

/** §4's "official domain": the official tier, or a routing-map domain. */
function hasOfficialTierOrDomain(candidate: RecoveryCandidateValue): boolean {
  return candidate.authorityTier === "official" || isOfficialRoutingDomain(candidate.domain);
}

/** The domain a fact record's sourceId ("src-<index>:<domain>") names. */
function domainOfFactRecord(record: OriginFactRecord): string {
  return record.sourceId.slice(record.sourceId.indexOf(":") + 1);
}

/** §4's official-domain judgment, read off a fact record (L2). */
function recordHasOfficialDomain(record: OriginFactRecord): boolean {
  return record.authorityTier === "official" || isOfficialRoutingDomain(domainOfFactRecord(record));
}

/**
 * Fact-ledger L2: does the group carry an official source's
 * HEADLINE fact? This replaces the §4 guard's looser backing
 * test (any non-title candidate on an official domain), under
 * which a value that merely OCCURRED in an official document —
 * a component, a scale mark — backed its group (§58: the GDP
 * release's inventory contribution "backed" the forecast's
 * +0.3%). A headline record is the official source stating the
 * value as its figure.
 */
function groupHasOfficialHeadlineRecord(
  records: readonly OriginFactRecord[],
  key: string,
): boolean {
  return records.some(
    (record) =>
      groupKey(record.value, record.unit) === key &&
      record.role === "headline" &&
      recordHasOfficialDomain(record),
  );
}

/**
 * Fact-ledger L2, the official-headline licence: when the vote
 * settles nothing, a pool holding an official headline
 * statement of a published value still has a primary source
 * for the figure — agreement across outlets is not the only
 * form of support, and an official release stating its figure
 * in its lead is one (§63's principle). The licence settles
 * that statement's group; when the statement carries several
 * values (a release's lead states the quarterly and the
 * annualized rate together), the first stated value's group
 * wins. The statement must not belong to a superseded edition.
 *
 * Anchor-reinforcement slice (2027-01-02): several official
 * headline statements licence the same group when every
 * statement's first stated value is that group. The previous
 * exactly-one-statement form made MORE official support defeat
 * the licence — ESRI and the Cabinet Office both leading with
 * 前期比0.3% settled nothing, where either alone would have.
 * Statements leading with different values still licence
 * nothing here (basis arbitration below may still settle a
 * basis-distinguished contest).
 */
/**
 * The licence's state, for the rescue path and the alignment
 * observation: the licensed group when one settles, else why
 * not — no official headline at all, official headlines split
 * across groups, or the agreed official headline belongs to a
 * superseded edition. Codes only; no value leaves this module
 * through the state.
 */
interface OfficialHeadlineLicenceState {
  key?: string;
  failure?: "no-official-headline" | "official-headline-split" | "official-headline-superseded";
}

function officialHeadlineLicenceState(
  records: readonly OriginFactRecord[],
  ledgerCandidates: readonly RecoveryCandidateValue[],
): OfficialHeadlineLicenceState {
  // Headline-licence slice (2027-01-02 production measurement,
  // build 27122b1e): qualifying used to require informationStatus
  // exactly "published", but official lead phrasing rarely carries
  // a fact marker — MHLW's lead ("令和8年11月の有効求人倍率は1.20倍
  // で、前月と比べて0.01ポイント上昇。") and a bare unemployment
  // lead classify "unknown", and a GDP 2次速報 lead classifies
  // "revised" — so the qualifying set was empty in production
  // (no-official-headline 6/6) with the official release selected
  // into the pool and quoted in the answer. The §4 guard this
  // licence rescues (groupHasOfficialHeadlineRecord) never
  // required "published"; the licence was stricter than the guard.
  // Qualifying is now headline + official domain, excluding the
  // two statement kinds that must never licence a figure: a
  // forecast statement and a background restatement of an earlier
  // value. Split, superseded-edition, period and freshness guards
  // below and downstream are unchanged.
  const qualifying = records.filter(
    (record) =>
      record.role === "headline" &&
      record.informationStatus !== "forecast" &&
      record.meaning !== "background" &&
      recordHasOfficialDomain(record),
  );
  if (qualifying.length === 0) return { failure: "no-official-headline" };
  const firstByStatement = new Map<string, OriginFactRecord>();
  for (const record of qualifying) {
    if (!firstByStatement.has(record.statementId)) {
      firstByStatement.set(record.statementId, record);
    }
  }
  const firsts = [...firstByStatement.values()];
  const first = firsts[0];
  if (!first) return { failure: "no-official-headline" };
  const key = groupKey(first.value, first.unit);
  if (!firsts.every((record) => groupKey(record.value, record.unit) === key)) {
    return { failure: "official-headline-split" };
  }
  const poolNewestEditionSortKey = ledgerCandidates.reduce<number | undefined>(
    (max, candidate) =>
      candidate.editionSortKey !== undefined &&
      (max === undefined || candidate.editionSortKey > max)
        ? candidate.editionSortKey
        : max,
    undefined,
  );
  const editionOk = ledgerCandidates.some(
    (candidate) =>
      groupKey(candidate.normalizedValue, candidate.unit) === key &&
      candidate.inLeadSentence &&
      (candidate.editionSortKey === undefined ||
        poolNewestEditionSortKey === undefined ||
        candidate.editionSortKey >= poolNewestEditionSortKey),
  );
  return editionOk ? { key } : { failure: "official-headline-superseded" };
}

function officialHeadlineLicenceKey(
  records: readonly OriginFactRecord[],
  ledgerCandidates: readonly RecoveryCandidateValue[],
): string | undefined {
  return officialHeadlineLicenceState(records, ledgerCandidates).key;
}

/**
 * Winner-vs-official-headline alignment (licence-rescue slice,
 * 2027-01-02): how the vote / arbitration winner stands to the
 * pool's official headline group, as a code for routing's
 * triage shadow — the 2027-01-02 production abstentions
 * (miss=no-official-support, 0/6) could not be split without
 * guessing because routing recorded no such observation. The
 * code describes the winner BEFORE any licence rescue, so a
 * rescued firing reads "licence-differs-from-winner" alongside
 * resolution "official-headline" instead of hiding the split.
 * Never carries a value.
 */
export type WinnerOfficialAlignment =
  | "aligned"
  | "licence-differs-from-winner"
  | "official-headline-split"
  | "official-headline-superseded"
  | "no-official-headline"
  | "licence-settled"
  | "no-winner";

function winnerOfficialAlignment(input: {
  records: readonly OriginFactRecord[];
  ledgerCandidates: readonly RecoveryCandidateValue[];
  winnerKey: string | undefined;
  settledByLicence: boolean;
}): WinnerOfficialAlignment {
  if (input.settledByLicence) return "licence-settled";
  if (!input.winnerKey) {
    const state = officialHeadlineLicenceState(input.records, input.ledgerCandidates);
    return state.failure ?? "no-winner";
  }
  if (groupHasOfficialHeadlineRecord(input.records, input.winnerKey)) return "aligned";
  const state = officialHeadlineLicenceState(input.records, input.ledgerCandidates);
  if (state.key) {
    return state.key === input.winnerKey ? "aligned" : "licence-differs-from-winner";
  }
  return state.failure ?? "no-official-headline";
}

/**
 * The consistent comparison basis of one value group, when its
 * basis-tagged candidates all carry the same basis. Mixed or
 * untagged groups have no readable basis and cannot take part
 * in basis arbitration.
 */
function groupRateBasis(
  candidates: readonly RecoveryCandidateValue[],
  key: string,
): RecoveryRateBasis | undefined {
  const bases = new Set<RecoveryRateBasis>();
  for (const candidate of candidates) {
    if (groupKey(candidate.normalizedValue, candidate.unit) !== key) continue;
    if (candidate.rateBasis) bases.add(candidate.rateBasis);
  }
  return bases.size === 1 ? [...bases][0] : undefined;
}

/** The basis the question itself specifies, when it names one. */
function questionRateBasis(question: string): RecoveryRateBasis | undefined {
  const normalized = (question ?? "").normalize("NFKC");
  if (/年率/.test(normalized)) return "annualized";
  if (/前年同期比/.test(normalized)) return "year-on-year";
  if (/前期比/.test(normalized)) return "quarter-on-quarter";
  return undefined;
}

/**
 * Basis arbitration (anchor-reinforcement slice, 2027-01-02):
 * the basis analogue of the period binding. 前期比0.3% and
 * 年率換算1.2% for the same quarter are different quantities,
 * not rival claims — counting them as a contest left GDP
 * contested-unresolved whenever both bases held multi-domain
 * support at the same edition and publication point. When
 * every eligible group carries a distinct readable basis, the
 * contest is between quantities, and the settled quantity is
 * the one the question specifies — or, unspecified, the
 * quarter-on-quarter figure the release itself leads with —
 * provided an official headline states it (the §4 guard still
 * runs afterwards, unchanged). A same-basis contest, an
 * unreadable basis, or no official headline leaves the
 * question unanswered, exactly as before.
 */
function basisArbitrationKey(input: {
  question: string;
  candidates: readonly RecoveryCandidateValue[];
  eligibleKeys: ReadonlySet<string>;
  records: readonly OriginFactRecord[];
}): string | undefined {
  const eligible = [...input.eligibleKeys];
  if (eligible.length < 2) return undefined;
  const basisByKey = new Map<string, RecoveryRateBasis>();
  for (const key of eligible) {
    const basis = groupRateBasis(input.candidates, key);
    if (!basis) return undefined;
    basisByKey.set(key, basis);
  }
  if (new Set(basisByKey.values()).size !== eligible.length) return undefined;
  const targetBasis = questionRateBasis(input.question) ?? "quarter-on-quarter";
  const target = eligible.find((key) => basisByKey.get(key) === targetBasis);
  if (!target) return undefined;
  if (!groupHasOfficialHeadlineRecord(input.records, target)) return undefined;
  return target;
}

/** How a basis is named in the presented sentence (ja). */
const RATE_BASIS_LABEL_JA: Readonly<Record<RecoveryRateBasis, string>> = {
  "quarter-on-quarter": "前期比",
  annualized: "年率換算で",
  "year-on-year": "前年同期比",
};

/** The fresh_general ceiling: a confirmed value older than this is not stated as current. */
export const RECOVERY_TEMPLATE_MAX_VALUE_AGE_MS = 365 * 24 * 60 * 60 * 1000;
/** Small tolerance for publication timestamps marginally ahead of the clock. */
const RECOVERY_TEMPLATE_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

export interface RecoveryTemplateConfirmingSource {
  title: string;
  url: string;
  domain: string;
  /**
   * The source's period annotation (follow-up measure 3): its
   * stated edition （対象：令和○年○月分） or, failing that, its
   * stated date — the same rule the reconstruction landing
   * applies, so a template landing names the vintage of the
   * sources confirming its value instead of leaving the as-of
   * date in the opening sentence as the only vintage signal.
   * Absent when the source states neither.
   */
  annotation?: string;
}

export interface RecoveryTemplateFallbackResult {
  fired: boolean;
  mode: RecoveryTemplateFallbackMode;
  type: RecoveryAnswerType;
  /** Why the template did not fire (code vocabulary; never user-facing). */
  reason?:
    | "mode-off"
    | "type-not-templated"
    | "multi-indicator-question"
    | "no-candidates"
    | "not-confirmed"
    | "contested-without-freshness-winner"
    | "no-official-support"
    | "value-period-unidentified"
    | "value-undated"
    | "value-future-dated"
    | "value-stale";
  voteStatus?: "confirmed" | "contested" | "single" | "none";
  /** How the winning value was settled when the template fired. */
  resolution?: "vote" | "freshness-arbitration" | "official-headline" | "basis-arbitration";
  /**
   * How the vote / arbitration winner stood to the pool's
   * official headline group before any licence rescue (code
   * only, never a value). Present whenever the vote ran.
   */
  winnerOfficialAlignment?: WinnerOfficialAlignment;
  /**
   * Fact-ledger L2: the display values the ledger marks
   * contested (stated, but not the settled value), carried for
   * the answer side. The presented text does not use them yet —
   * surfacing the disagreement in the answer is L4's staged
   * fallback.
   */
  contestedValues?: readonly string[];
  /** The templated answer body (present only when fired). */
  text?: string;
  /** Display form of the stated value, unit included where the type has one. */
  value?: string;
  normalizedValue?: string;
  unit?: string;
  /** Independent domains backing the stated value. */
  domains: string[];
  /** ISO date (YYYY-MM-DD) of the value's newest publication point. */
  asOf?: string;
  /**
   * The reference period the stated value is bound to in the
   * opening sentence (DR-P24 measure 2), when a confirming source
   * states an edition — e.g. 令和8年10月分. The as-of date above
   * remains the freshness record; it no longer poses as the
   * statistic's point in time when the period itself is known.
   */
  periodLabel?: string;
  /** The sources that state the winning value (the only ones listed). */
  confirmingSources: RecoveryTemplateConfirmingSource[];
  /**
   * Fact-ledger L0 observation (shadow): the counts and breakdown
   * of the fact records built from this attempt's candidates and
   * vote. Present whenever the vote ran; the records themselves
   * are not carried here. Nothing in the answer path reads it.
   */
  factLedger?: OriginFactLedgerObservation;
}

export interface RecoveryTemplateFallbackInput {
  question: string;
  /** Production shape: the sources to extract from (kept or dropped). */
  sources?: readonly RecoveryValueSourceInput[];
  /**
   * Replay-harness alias for `sources` (the ledger passes its source
   * objects under this name). `sources` wins when both are present.
   */
  candidates?: readonly RecoveryValueSourceInput[];
  /** Accepted for harness compatibility; the type is classified from the question. */
  answerType?: string;
  env?: NodeJS.ProcessEnv;
  mode?: RecoveryTemplateFallbackMode;
  nowMs?: number;
  language?: "ja" | "en";
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function groupKey(normalizedValue: string, unit: string | undefined): string {
  return `${normalizedValue}||${unit ?? ""}`;
}

/** A candidate's publication point: its source's publication date, else the date its sentence states. */
function publicationMsOf(candidate: RecoveryCandidateValue): number {
  const raw = candidate.publishedAt ?? candidate.statedDate;
  if (!raw) return Number.NaN;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function publicationTextOf(candidate: RecoveryCandidateValue): string | undefined {
  return candidate.publishedAt ?? candidate.statedDate;
}

interface GroupStats {
  newestMs: number;
  newestText?: string;
  domains: Set<string>;
  titleOnly: boolean;
  /**
   * §4 guard input: a body (non-title-only) candidate in this
   * group is official-domain support (official tier or a
   * routing-map domain) — the same never-title-only discipline
   * PR-3's confirmation applies.
   */
  officialSupport: boolean;
  sourceIndexes: Set<number>;
  candidateCount: number;
  /** Summed per-domain tier weights (PR-3's base score, before its recency bonus). */
  baseScore: number;
  domainWeights: Map<string, number>;
  /**
   * The newest edition any statement of this value belongs to
   * (round 7, measure S-1), when at least one statement's edition
   * could be read.
   */
  editionSortKey?: number;
}

function groupStatsOf(
  candidates: readonly RecoveryCandidateValue[],
): Map<string, GroupStats> {
  const stats = new Map<string, GroupStats>();
  for (const candidate of candidates) {
    const key = groupKey(candidate.normalizedValue, candidate.unit);
    let entry = stats.get(key);
    if (!entry) {
      entry = {
        newestMs: Number.NaN,
        domains: new Set(),
        titleOnly: true,
        officialSupport: false,
        sourceIndexes: new Set(),
        candidateCount: 0,
        baseScore: 0,
        domainWeights: new Map(),
      };
      stats.set(key, entry);
    }
    if (candidate.domain) entry.domains.add(candidate.domain);
    if (!candidate.inTitleOnly) entry.titleOnly = false;
    if (
      candidate.editionSortKey !== undefined &&
      (entry.editionSortKey === undefined || candidate.editionSortKey > entry.editionSortKey)
    ) {
      entry.editionSortKey = candidate.editionSortKey;
    }
    if (!candidate.inTitleOnly && hasOfficialTierOrDomain(candidate)) {
      entry.officialSupport = true;
    }
    entry.sourceIndexes.add(candidate.sourceIndex);
    entry.candidateCount += 1;
    const domainKey = candidate.domain || `source-${candidate.sourceIndex}`;
    const weight = RECOVERY_TIER_WEIGHT[candidate.authorityTier];
    const previous = entry.domainWeights.get(domainKey);
    if (previous === undefined || weight > previous) {
      entry.domainWeights.set(domainKey, weight);
    }
    const ms = publicationMsOf(candidate);
    if (Number.isFinite(ms) && (!Number.isFinite(entry.newestMs) || ms > entry.newestMs)) {
      entry.newestMs = ms;
      entry.newestText = publicationTextOf(candidate);
    }
  }
  for (const entry of stats.values()) {
    let score = 0;
    for (const weight of entry.domainWeights.values()) score += weight;
    entry.baseScore = score;
  }
  return stats;
}

/** "2026-09-15" out of an ISO date or timestamp, as written (no timezone shift). */
function isoDatePart(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

function japaneseDateLabel(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${year}年${Number(month)}月${Number(day)}日`;
}

/** Question as it may be echoed in the template: collapsed, bounded, quote-safe. */
function templateTopic(question: string, language: "ja" | "en"): string {
  const topic = question
    .normalize("NFKC")
    .replace(/[\s「」『』"“”]+/g, " ")
    .trim()
    .slice(0, 120)
    .replace(/[？?。\s]+$/u, "");
  return topic || (language === "en" ? "your question" : "ご質問の件");
}

function domainOfSource(source: RecoveryValueSourceInput): string {
  if (source.domain) return source.domain.toLowerCase().replace(/^www\./, "");
  try {
    return new URL(source.url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

const EN_MONTH_NAMES_SHORT = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The edition's label in the answer's language, for the opening sentence. */
function periodLabelOf(edition: OriginOfficialEdition, language: "ja" | "en"): string {
  if (language === "en") {
    return edition.quarter !== undefined
      ? `Q${edition.quarter} ${edition.year}`
      : `${EN_MONTH_NAMES_SHORT[edition.month - 1]} ${edition.year}`;
  }
  return edition.label;
}

const RECOVERY_INDICATOR_TERM =
  /(?:率|倍率|指数|金利|価格|値段|料金|人口|人数|世帯数|件数|割合|総額|賃金|物価)/;

/**
 * How many distinct indicators the question asks for (DR-P24
 * measure 1): the conjunction segments of the question (split on
 * と／、／・／および／並びに／それに) that carry an indicator term.
 * A segment without a term (a region, a time word, a second
 * deliverable like 発売日) is not an indicator slot, so
 * 「東京都と大阪府の失業率」 and 「価格と発売日」 count one each,
 * while 「有効求人倍率と完全失業率」 counts two. Japanese only —
 * the measured defect class is Japanese statistics questions.
 */
export function countRequestedIndicatorSlots(question: string): number {
  const normalized = (question ?? "").normalize("NFKC");
  // DR-P74 (register §93): a both-houses seat-count question
  // asks for TWO values, but its indicator word （定数） appears
  // once, after the conjunction — the segment count below sees
  // a single slot, so the single-value vote fired for whichever
  // house happened to have two-domain backing, the pair slot
  // never ran, and the other house went unanswered (PR #1689
  // review). The pair shape counts as two slots.
  if (/衆議院/.test(normalized) && /参議院/.test(normalized) && /定数|議席/.test(normalized)) return 2;
  const segments = normalized.split(/(?:と|、|・|および|並びに|それに)/);
  return segments.filter((segment) => RECOVERY_INDICATOR_TERM.test(segment)).length;
}

function buildTemplateText(input: {
  language: "ja" | "en";
  topic: string;
  asOfIso: string;
  /** The reference period label (DR-P24 measure 2), when known. */
  periodLabel?: string;
  /**
   * The winner's comparison-basis label （前期比 / 年率換算で /
   * 前年同期比）, when its statements carry a consistent basis:
   * a basis-bound value presented without its basis is
   * ambiguous between quantities (anchor-reinforcement slice).
   */
  basisLabel?: string;
  value: string;
  domains: readonly string[];
  confirmingSources: readonly RecoveryTemplateConfirmingSource[];
}): string {
  const lines = input.confirmingSources.map((source, index) => {
    const id = `S${index + 1}`;
    const head = input.language === "en"
      ? (source.domain ? `- ${id}: ${source.title} (${source.domain})` : `- ${id}: ${source.title}`)
      : (source.domain ? `- ${id}: ${source.title}（${source.domain}）` : `- ${id}: ${source.title}`);
    const headed = source.annotation ? `${head} ${source.annotation}` : head;
    return source.url ? `${headed}\n  ${source.url}` : headed;
  });
  if (input.language === "en") {
    if (input.periodLabel) {
      return `For ${input.topic}, the published value for ${input.periodLabel} is ${input.value} (sources: ${input.domains.join(", ")}). Please check the official announcement for the definitive information.\n\n## Sources\n${lines.join("\n")}`;
    }
    return `For ${input.topic}, the information published as of ${input.asOfIso} gives ${input.value} (sources: ${input.domains.join(", ")}). Please check the official announcement for the definitive information.\n\n## Sources\n${lines.join("\n")}`;
  }
  const statedValue = input.basisLabel ? `${input.basisLabel}${input.value}` : input.value;
  if (input.periodLabel) {
    return `${input.topic}について、${input.periodLabel}の公表値では${statedValue}です（出典：${input.domains.join("、")}）。確定の情報は公式の発表でご確認ください。\n\n## 出典\n${lines.join("\n")}`;
  }
  return `${input.topic}について、${japaneseDateLabel(input.asOfIso)}の公表情報では${statedValue}です（出典：${input.domains.join("、")}）。確定の情報は公式の発表でご確認ください。\n\n## 出典\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------
// The fallback
// ---------------------------------------------------------------------------

/**
 * Try the template direct answer over the given sources (the kept
 * grounded sources at the router's T3 site, the freshness-dropped
 * candidates at its T4 site, or a ledger source set in replay).
 * Returns a result object in every case — never throws on malformed
 * input — with `fired: false` and a reason code whenever any
 * condition is unmet.
 */
export function tryRecoveryTemplateFallback(
  input: RecoveryTemplateFallbackInput,
): RecoveryTemplateFallbackResult {
  const mode = input.mode ?? resolveRecoveryTemplateFallbackMode(input.env);
  const type = classifyRecoveryAnswerType(input.question);
  const base: RecoveryTemplateFallbackResult = {
    fired: false,
    mode,
    type,
    domains: [],
    confirmingSources: [],
  };
  if (mode === "off") return { ...base, reason: "mode-off" };
  if (!RECOVERY_TEMPLATE_TYPES.has(type)) {
    return { ...base, reason: "type-not-templated" };
  }
  // DR-P24 measure 1: a multi-indicator question never fires the
  // single-value template — the stated value would silently stand
  // for every indicator asked, unnamed. The question falls back
  // to the ordinary path (synthesis, or the reconstruction's
  // verbatim sentences, which carry their own bindings).
  if (countRequestedIndicatorSlots(input.question) >= 2) {
    return { ...base, reason: "multi-indicator-question" };
  }
  const sources = input.sources ?? input.candidates ?? [];
  const nowMs = input.nowMs ?? Date.now();
  const language = input.language ?? "ja";

  // Fact-ledger L2: the arbitration reads the ledger. The
  // ledger's extraction is forecast-inclusive (a forecast
  // statement is recorded as a forecast record instead of
  // vanishing), and the vote is taken over the ledger's
  // statements of the figure itself: a forecast statement and a
  // component value (a part of a larger figure) do not vote —
  // their agreement manufactured round 9's F-15 confirmation
  // (an inventory contribution plus a forecast, out-polling the
  // release's headline). The records are built from the same
  // extraction and the vote, and the observation rides on the
  // base so every return below carries it.
  const ledgerCandidates = extractRecoveryValues(sources, input.question, { includeForecast: true });
  const candidates = ledgerCandidates.filter(
    (candidate) => candidate.statementStatus !== "forecast" && !candidate.isComponentValue,
  );
  const vote = voteRecoveryValues(candidates);
  const records = buildOriginFactRecords(ledgerCandidates, vote, {
    timeAttribute: classifyOriginTimeAttribute(
      input.question,
      classifyOriginSearchQuestion(input.question).type,
      nowMs,
    ),
  });
  base.factLedger = summarizeOriginFactRecords(records);
  if (!vote) {
    return { ...base, reason: "no-candidates", voteStatus: "none", winnerOfficialAlignment: "no-winner" };
  }

  const stats = groupStatsOf(candidates);
  // Edition discipline (round 7, measure S-1), mirroring PR-3's:
  // the newest edition stated anywhere in the pool sets the bar,
  // and a group stating a strictly older edition is a superseded
  // edition — it is not eligible here either, so it can neither be
  // confirmed through the vote's winner nor win the arbitration.
  // A group stating no edition is of unknown vintage, never
  // disqualified; with no edition read anywhere, nothing changes.
  const poolNewestEditionSortKey = candidates.reduce<number | undefined>(
    (max, candidate) =>
      candidate.editionSortKey !== undefined &&
      (max === undefined || candidate.editionSortKey > max)
        ? candidate.editionSortKey
        : max,
    undefined,
  );
  const isEditionDisqualified = (entry: GroupStats): boolean =>
    poolNewestEditionSortKey !== undefined &&
    entry.editionSortKey !== undefined &&
    entry.editionSortKey < poolNewestEditionSortKey;
  const eligibleKeys = new Set(
    [...stats.entries()]
      .filter(
        ([, entry]) =>
          !entry.titleOnly && entry.domains.size >= 2 && !isEditionDisqualified(entry),
      )
      .map(([key]) => key),
  );

  let winnerKey: string | undefined;
  let resolution: RecoveryTemplateFallbackResult["resolution"];
  if (vote.status === "confirmed") {
    winnerKey = groupKey(vote.normalizedValue, vote.unit);
    resolution = "vote";
  } else if (vote.status === "contested") {
    // Freshness arbitration over the two strongest eligible groups
    // by domain support (base score, then candidate count, then
    // value for determinism): the strictly newest publication point
    // wins; a tie or a dateless pool does not fire (see the module
    // header for the pool cap and why this cannot contradict PR-3's
    // date-conflict guard).
    const rankedEligible = [...eligibleKeys]
      .map((key) => ({ key, entry: stats.get(key) }))
      .filter((item): item is { key: string; entry: GroupStats } => Boolean(item.entry))
      .sort(
        (a, b) =>
          b.entry.baseScore - a.entry.baseScore ||
          b.entry.candidateCount - a.entry.candidateCount ||
          (a.key < b.key ? -1 : 1),
      );
    const pool = rankedEligible.slice(0, 2);
    // Contested-resolution slice (2027-01-01; design §7.3 type B):
    // the two-strongest cap exists to keep a weakly supported
    // fringe value from winning on date alone, but it also
    // excluded the one group that is not a fringe claim at all —
    // the newest edition's value carrying an official source's
    // headline statement — whenever two period-less values
    // happened to hold wider domain support. That group is
    // always admitted to the arbitration (the strongest such
    // group, when support ranks it below the cap). Nothing else
    // about the arbitration changes: it still wins only on a
    // strictly newest edition / publication point, and a tie
    // still leaves the question unanswered.
    if (poolNewestEditionSortKey !== undefined) {
      const officialNewest = rankedEligible.find(
        (item) =>
          !pool.some((pooled) => pooled.key === item.key) &&
          item.entry.editionSortKey === poolNewestEditionSortKey &&
          groupHasOfficialHeadlineRecord(records, item.key),
      );
      if (officialNewest) pool.push(officialNewest);
    }
    // Round 7 (measure S-1): the arbitration compares EDITIONS
    // before publication points — a stale value restated in a
    // newer article must not win on its article's date (defect B
    // of the round-7 diagnosis). A group stating no edition sorts
    // below every editioned group here; between groups whose
    // editions tie (or state none), the strictly newest
    // publication point still decides, exactly as before. A pool
    // member with neither an edition nor a date cannot win.
    let bestEdition = -1;
    let bestMs = Number.NaN;
    let bestKey: string | undefined;
    let tied = false;
    for (const { key, entry } of pool) {
      const edition = entry.editionSortKey ?? -1;
      const ms = entry.newestMs;
      if (edition < 0 && !Number.isFinite(ms)) continue;
      const msKey = Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
      const bestMsKey = Number.isFinite(bestMs) ? bestMs : Number.NEGATIVE_INFINITY;
      if (
        bestKey === undefined ||
        edition > bestEdition ||
        (edition === bestEdition && msKey > bestMsKey)
      ) {
        bestEdition = edition;
        bestMs = ms;
        bestKey = key;
        tied = false;
      } else if (edition === bestEdition && msKey === bestMsKey) {
        tied = true;
      }
    }
    if (bestKey && !tied) {
      winnerKey = bestKey;
      resolution = "freshness-arbitration";
    }
  } else {
    // No winner from the vote: the official-headline licence
    // (L2) may still settle the pool before declining.
    const licensedKey = officialHeadlineLicenceKey(records, ledgerCandidates);
    if (licensedKey) {
      winnerKey = licensedKey;
      resolution = "official-headline";
    } else {
      base.winnerOfficialAlignment = winnerOfficialAlignment({
        records,
        ledgerCandidates,
        winnerKey: undefined,
        settledByLicence: false,
      });
      return { ...base, reason: "not-confirmed", voteStatus: vote.status };
    }
  }
  if (!winnerKey || !resolution) {
    const licensedKey = officialHeadlineLicenceKey(records, ledgerCandidates);
    if (licensedKey) {
      winnerKey = licensedKey;
      resolution = "official-headline";
    } else {
      // Basis arbitration: eligible groups distinguished only
      // by comparison basis （前期比 vs 年率換算） are different
      // quantities, not a contest (see basisArbitrationKey).
      const basisKey = basisArbitrationKey({
        question: input.question,
        candidates,
        eligibleKeys,
        records,
      });
      if (basisKey) {
        winnerKey = basisKey;
        resolution = "basis-arbitration";
      } else {
        base.winnerOfficialAlignment = winnerOfficialAlignment({
          records,
          ledgerCandidates,
          winnerKey: undefined,
          settledByLicence: false,
        });
        return { ...base, reason: "contested-without-freshness-winner", voteStatus: vote.status };
      }
    }
  }

  // Alignment observation, read off the settled winner before
  // any rescue below replaces it.
  base.winnerOfficialAlignment = winnerOfficialAlignment({
    records,
    ledgerCandidates,
    winnerKey,
    settledByLicence: resolution === "official-headline",
  });

  let winnerStats = stats.get(winnerKey);
  let winnerGroup = vote.groups.find(
    (group) => groupKey(group.normalizedValue, group.unit) === winnerKey,
  );
  if (!winnerStats || !winnerGroup) {
    return { ...base, reason: "not-confirmed", voteStatus: vote.status };
  }

  // §4 official-support guard, in its fact-ledger L2 form: for
  // the statistical scalar types, a confirmed (or arbitrated, or
  // licensed) winner must be backed by an official source's
  // HEADLINE fact — the official source stating the value as its
  // figure. The earlier form (any non-title candidate on an
  // official domain) let a value that merely occurred in an
  // official document — a component, a scale mark — back its
  // group (§58). Round 6's F-03/F-15 fatals were winners backed
  // only by unofficial sources; this form is stricter in kind,
  // not just in degree. The vote's outcome is untouched; only
  // the template's licence to state it is.
  if (
    RECOVERY_TEMPLATE_OFFICIAL_SUPPORT_TYPES.has(type) &&
    !groupHasOfficialHeadlineRecord(records, winnerKey)
  ) {
    // Licence rescue (licence-rescue slice, 2027-01-02): the
    // licence was previously consulted only when NO winner had
    // settled, so a confirmed / freshness-arbitration winner
    // without official support abstained even when the pool
    // held the official headline statement of the figure —
    // production's statistics questions abstained 0/6 with
    // miss=no-official-support while the official release sat
    // in the pool. Before abstaining, consult the licence
    // (then basis arbitration, for a split licence whose
    // groups differ only by comparison basis): a rescued group
    // replaces the winner and must still pass every guard
    // below — official support by construction, then period
    // identification and the freshness window unchanged. A
    // rescued group bound to a strictly older edition than
    // the refused winner never replaces it: the official
    // headline of a superseded edition is not the latest
    // value, however official. No licence, a split licence
    // with no basis reading, or a superseded licence keeps
    // the abstention exactly as before.
    const rescueKey =
      officialHeadlineLicenceKey(records, ledgerCandidates) ??
      basisArbitrationKey({ question: input.question, candidates, eligibleKeys, records });
    const rescueStats = rescueKey ? stats.get(rescueKey) : undefined;
    const rescueGroup = rescueKey
      ? vote.groups.find((group) => groupKey(group.normalizedValue, group.unit) === rescueKey)
      : undefined;
    const rescueSuperseded =
      rescueStats?.editionSortKey !== undefined &&
      winnerStats.editionSortKey !== undefined &&
      rescueStats.editionSortKey < winnerStats.editionSortKey;
    // A winner stated as a REVISED figure （改定値） may be the
    // official value after revision, with the pool's official
    // headline still the pre-revision release of the same
    // edition: rescuing would present the superseded figure.
    // Abstain instead, exactly as before.
    const winnerIsRevised = candidates.some(
      (candidate) =>
        groupKey(candidate.normalizedValue, candidate.unit) === winnerKey &&
        candidate.statementStatus === "revised",
    );
    if (
      !rescueKey ||
      rescueKey === winnerKey ||
      !rescueStats ||
      !rescueGroup ||
      rescueSuperseded ||
      winnerIsRevised ||
      !groupHasOfficialHeadlineRecord(records, rescueKey)
    ) {
      return { ...base, reason: "no-official-support", voteStatus: vote.status };
    }
    winnerKey = rescueKey;
    resolution =
      rescueKey === officialHeadlineLicenceKey(records, ledgerCandidates)
        ? "official-headline"
        : "basis-arbitration";
    winnerStats = rescueStats;
    winnerGroup = rescueGroup;
  }

  // DR-P24 measure 4: for the statistical scalar types, a winner
  // whose period cannot be identified is not stated. Identified
  // means the value carries its own temporal anchor — an edition
  // read from its statements, or a date stated in a value's own
  // sentence. A source page's publication / revision date alone
  // (the production shape: an index page dated the day of the
  // ask) is a property of the page, not of the statistic, and
  // does not identify the period the value describes.
  if (RECOVERY_TEMPLATE_OFFICIAL_SUPPORT_TYPES.has(type)) {
    const winnerCandidates = candidates.filter(
      (candidate) => groupKey(candidate.normalizedValue, candidate.unit) === winnerKey,
    );
    const periodIdentified = winnerCandidates.some(
      (candidate) => candidate.editionSortKey !== undefined || candidate.statedDate !== undefined,
    );
    if (!periodIdentified) {
      return { ...base, reason: "value-period-unidentified", voteStatus: vote.status };
    }
    // Contested-resolution slice (2027-01-01): a winner bound
    // ONLY to annual periods （年平均 / 年分 / 年度） is an annual
    // figure, not the latest periodic value. The extraction now
    // reads those periods (so they no longer contest the latest
    // month), which also means an annual-only pool's winner is
    // period-identified where it previously was not — stating it
    // as the current value would present last year's average as
    // the latest figure. It fires only when the question itself
    // asks for the annual figure; otherwise the question falls
    // back to the ordinary path (abstention over a misbound
    // value, as everywhere in this module).
    const questionAsksAnnual = /年平均|年分|年間|年度平均|年度の|年度は/.test(
      input.question.normalize("NFKC"),
    );
    const winnerPeriodKinds = winnerCandidates
      .map((candidate) => candidate.periodKind)
      .filter((kind) => kind !== undefined);
    if (
      !questionAsksAnnual &&
      winnerPeriodKinds.length > 0 &&
      winnerPeriodKinds.every((kind) => kind === "annual-average" || kind === "annual")
    ) {
      return { ...base, reason: "value-period-unidentified", voteStatus: vote.status };
    }
  }

  // Freshness window (design): the value's newest publication point
  // must exist and lie within 365 days before now — the template
  // states the value as the latest published one, which an undated
  // or year-old value cannot claim.
  //
  // Round 7 (diagnosis Q3): a winning group can be entirely undated
  // — the deterministic release-page candidate's extract carries no
  // provider date and its value sentence states none — yet still
  // carry a readable edition, which IS the value's vintage. The
  // edition then serves as the date of last resort, at its
  // reference month's start: the same convention the search layer's
  // edition-date fallback already applies to undated official
  // sources (originSearchGrounding). The window checks below run
  // on that effective date unchanged, so an old edition is still
  // refused as stale; only a current edition rescues an undated
  // winner, and the as-of it prints is the edition's month start.
  let winnerMs = winnerStats.newestMs;
  let winnerText = winnerStats.newestText;
  if (!Number.isFinite(winnerMs) && winnerStats.editionSortKey !== undefined) {
    const editionYear = Math.floor(winnerStats.editionSortKey / 100);
    const editionMonth = winnerStats.editionSortKey % 100;
    winnerMs = Date.UTC(editionYear, editionMonth - 1, 1);
    winnerText = `${editionYear}-${String(editionMonth).padStart(2, "0")}-01`;
  }
  if (!Number.isFinite(winnerMs)) {
    return { ...base, reason: "value-undated", voteStatus: vote.status };
  }
  if (winnerMs > nowMs + RECOVERY_TEMPLATE_FUTURE_TOLERANCE_MS) {
    return { ...base, reason: "value-future-dated", voteStatus: vote.status };
  }
  if (nowMs - winnerMs > RECOVERY_TEMPLATE_MAX_VALUE_AGE_MS) {
    return { ...base, reason: "value-stale", voteStatus: vote.status };
  }
  const asOf = isoDatePart(winnerText);
  if (!asOf) return { ...base, reason: "value-undated", voteStatus: vote.status };

  const confirmingSources: RecoveryTemplateConfirmingSource[] = [...winnerStats.sourceIndexes]
    .sort((a, b) => a - b)
    .map((sourceIndex) => sources[sourceIndex])
    .filter((source): source is RecoveryValueSourceInput => Boolean(source))
    .map((source) => {
      const annotation = originSourcePeriodAnnotation(
        {
          title: source.title ?? "",
          revisionTimestamp: source.publishedAt ?? source.revisionTimestamp,
        },
        language,
      );
      return {
        title: source.title ?? "",
        url: source.url ?? "",
        domain: domainOfSource(source),
        ...(annotation ? { annotation } : {}),
      };
    });

  // DR-P24 measure 2: when a confirming source states an edition,
  // the opening sentence binds the value to that reference period.
  // The newest edition among the confirming sources is the
  // value's period (the winner's group already excludes strictly
  // older editions from eligibility).
  const periodEdition = confirmingSources
    .map((source) => parseOriginOfficialEdition(source.title))
    .filter((edition): edition is OriginOfficialEdition => edition !== null)
    .sort((a, b) => b.sortKey - a.sortKey)[0];
  // Contested-resolution slice (2027-01-01): when no confirming
  // title states an edition, bind the opening sentence to the
  // period the winning statements themselves state (the newest
  // bound period among the winner's candidates — a plain monthly
  // form, an annual average the question asked for) instead of
  // leaving a page's publication date posing as the statistic's
  // point in time.
  const winnerBoundPeriodLabel = candidates
    .filter(
      (candidate) =>
        groupKey(candidate.normalizedValue, candidate.unit) === winnerKey &&
        candidate.editionSortKey !== undefined &&
        candidate.editionLabel !== undefined,
    )
    .sort((a, b) => (b.editionSortKey ?? 0) - (a.editionSortKey ?? 0))[0]?.editionLabel;
  const periodLabel = periodEdition
    ? periodLabelOf(periodEdition, language)
    : language === "ja"
      ? winnerBoundPeriodLabel
      : undefined;

  const winnerBasis = groupRateBasis(candidates, winnerKey);
  const text = buildTemplateText({
    language,
    topic: templateTopic(input.question, language),
    asOfIso: asOf,
    ...(periodLabel ? { periodLabel } : {}),
    ...(winnerBasis && language === "ja"
      ? { basisLabel: RATE_BASIS_LABEL_JA[winnerBasis] }
      : {}),
    value: winnerGroup.displayValue,
    domains: winnerGroup.domains,
    confirmingSources,
  });

  const contestedValues = [
    ...new Set(
      records
        .filter(
          (record) =>
            record.verification === "contested" &&
            groupKey(record.value, record.unit) !== winnerKey,
        )
        .map((record) => record.displayValue),
    ),
  ];
  return {
    fired: true,
    mode,
    type,
    voteStatus: vote.status,
    resolution,
    ...(base.winnerOfficialAlignment
      ? { winnerOfficialAlignment: base.winnerOfficialAlignment }
      : {}),
    ...(base.factLedger ? { factLedger: base.factLedger } : {}),
    ...(contestedValues.length > 0 ? { contestedValues } : {}),
    text,
    value: winnerGroup.displayValue,
    normalizedValue: winnerGroup.normalizedValue,
    ...(winnerGroup.unit ? { unit: winnerGroup.unit } : {}),
    domains: winnerGroup.domains,
    asOf,
    ...(periodLabel ? { periodLabel } : {}),
    confirmingSources,
  };
}

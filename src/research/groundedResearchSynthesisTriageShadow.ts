import {
  classifyRecoveryAnswerType,
  extractRecoveryValues,
  type RecoveryAnswerType,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import {
  countRequestedIndicatorSlots,
  RECOVERY_TEMPLATE_OFFICIAL_SUPPORT_TYPES,
  RECOVERY_TEMPLATE_TYPES,
  tryRecoveryTemplateFallback,
  type WinnerOfficialAlignment,
} from "./groundedResearchTemplateFallback.js";
import { planOriginOfficialSourceQueries } from "../search/originOfficialSourceRouting.js";
import {
  classifyOriginSearchQuestion,
  classifyOriginTimeAttribute,
  type OriginTimeAttribute,
} from "../search/originSearchClassifier.js";

/**
 * Synthesis triage, stage 1 (shadow only) —
 * SYNTHESIS_RELIABILITY_DESIGN_2026-11-27 §8 / §9 PR-B, shadow half.
 *
 * §8.2's deterministic route can deliver a latest-value scalar
 * answer with zero model calls when ALL of these hold:
 *
 *  1. the question is a templated scalar type asking for the
 *     latest value (single indicator — the template has one slot);
 *  2. a value-sentence anchor exists: a deterministic candidate
 *     (releasePageUrls / link-follow index page) is configured for
 *     the topic and was fetched into the pool, or the pool holds a
 *     source carrying a value sentence;
 *  3. the cross-source vote confirms a value, or freshness
 *     arbitration / the official-headline licence settles it, and
 *     statistical scalar types carry official support;
 *  4. the winning value is dated (edition or stated date) inside
 *     the 365-day freshness ceiling.
 *
 * This module evaluates those conditions BEFORE a synthesis
 * dispatch and returns a records-only verdict: would the
 * deterministic route have been able to deliver this answer
 * (`wouldTriage`), each condition's outcome, and a miss-reason
 * code per failed condition. It never delivers anything, never
 * calls a model, and its result must not alter routing, ordering,
 * or validation — enforce (template-as-answer, §8.4 step 2) is a
 * separate coordinator ruling and is NOT implemented here.
 *
 * No judgment is re-implemented: conditions 3–4 and the scalar /
 * single-indicator gates are read off
 * `tryRecoveryTemplateFallback` (mode "shadow", text discarded),
 * whose firing conditions are §8.2's vote / arbitration /
 * official-support / dated-fresh rules already. `wouldTriage` is
 * therefore exactly `template.fired && latestValueRequest &&
 * anchor` — the two conditions the template itself does not
 * judge. The anchor's configured/fetched halves reuse
 * `planOriginOfficialSourceQueries` (the topic table's own
 * matching); the value-sentence half reuses
 * `extractRecoveryValues` (a non-title candidate is a value
 * stated in a body sentence). "Latest value" reuses the search
 * classifier's time attribute: T4 (variable current values) is
 * the latest-value ask; T1 stable, T2 past-pinned/record, T3
 * decided-future, T5 forecast and unknown are not.
 *
 * Cost discipline: the cheap classifiers run for every dispatch
 * (the denominator), but extraction + template evaluation run
 * only for templated scalar types — the population §8 can ever
 * triage. For scalar questions the extraction runs twice (once
 * here for the anchor count, once inside the template); that is
 * the price of not duplicating the template's judgment, and it
 * is bounded by the synthesis pool (≤8 sources).
 *
 * Records discipline: counts and codes only. No question text,
 * no value, no domain, no URL, no excerpt ever leaves this
 * module in the record.
 */

export type SynthesisTriageMissReason =
  | "type-not-scalar"
  | "multi-indicator-question"
  | "not-latest-value-request"
  | "no-value-sentence-anchor"
  | "no-value-candidates"
  | "vote-not-confirmed"
  | "contested-unresolved"
  | "no-official-support"
  | "value-period-unidentified"
  | "value-undated"
  | "value-future-dated"
  | "value-stale"
  | "evaluation-error";

export interface SynthesisTriageShadowRecord {
  mode: "shadow";
  /** §8.2 all conditions met: the deterministic route could have delivered. */
  wouldTriage: boolean;
  answerType: RecoveryAnswerType;
  /** The classifier's time attribute behind the latest-value judgment. */
  timeAttribute: OriginTimeAttribute;
  conditions: {
    scalarType: boolean;
    latestValueRequest: boolean;
    singleIndicator: boolean;
    anchor: boolean;
    voteSettled: boolean;
    officialSupport: boolean;
    datedFresh: boolean;
  };
  anchor: {
    /** A release page / index page is configured for the matched topic. */
    configured: boolean;
    /** A configured release page URL is present in the pool. */
    fetched: boolean;
    /**
     * Distinct pool sources carrying a non-title value sentence.
     * Null when not evaluated (non-scalar type).
     */
    valueSentenceSourceCount: number | null;
  };
  /** Present when the vote ran (scalar, single-indicator). */
  voteStatus?: "confirmed" | "contested" | "single" | "none";
  /** How the value settled, when the template fired. */
  resolution?: "vote" | "freshness-arbitration" | "official-headline" | "basis-arbitration";
  /**
   * Winner-vs-official-headline alignment code (licence-rescue
   * slice): whether the vote / arbitration winner was the
   * official headline group, differed from it, or no official
   * headline settled — read off the template, code only, never
   * a value. Present when the vote ran.
   */
  winnerOfficialAlignment?: WinnerOfficialAlignment;
  /** One code per failed evaluated condition; empty iff wouldTriage. */
  missReasons: SynthesisTriageMissReason[];
  sourceCount: number;
}

/**
 * Switch: ORIGIN_SYNTHESIS_TRIAGE_MODE. Shadow recording is ON by
 * default (unset) and with the exact value "shadow"; "off" — and
 * any other value, including "enforce", which this stage does
 * not implement — disables recording. Fail-closed: an
 * unrecognized value never silently becomes a delivery change.
 */
export function resolveSynthesisTriageShadowEnabled(
  env: NodeJS.ProcessEnv | undefined,
): boolean {
  const value = env?.ORIGIN_SYNTHESIS_TRIAGE_MODE;
  return value === undefined || value === "shadow";
}

export interface SynthesisTriageShadowInput {
  question: string;
  /** The pool the synthesis dispatch is about to read. */
  sources: readonly RecoveryValueSourceInput[];
  nowMs?: number;
  language?: "ja" | "en";
}

/** Template reasons that mean a winner was settled before a later guard refused it. */
const SETTLED_TEMPLATE_REASONS: ReadonlySet<string> = new Set([
  "no-official-support",
  "value-period-unidentified",
  "value-undated",
  "value-future-dated",
  "value-stale",
]);

/**
 * Evaluate §8.2 against the synthesis pool. Pure and total: it
 * never throws (an internal failure records "evaluation-error"
 * and wouldTriage=false) and never mutates its input, so a
 * caller can record the result without any behavior change.
 */
export function evaluateSynthesisTriageShadow(
  input: SynthesisTriageShadowInput,
): SynthesisTriageShadowRecord {
  const question = input.question ?? "";
  const sources = input.sources ?? [];
  const nowMs = input.nowMs ?? Date.now();
  const answerType = classifyRecoveryAnswerType(question);
  const timeAttribute = classifyOriginTimeAttribute(
    question,
    classifyOriginSearchQuestion(question).type,
    nowMs,
  );
  const scalarType = RECOVERY_TEMPLATE_TYPES.has(answerType);
  const latestValueRequest = timeAttribute === "T4";
  const singleIndicator = countRequestedIndicatorSlots(question) < 2;

  const record: SynthesisTriageShadowRecord = {
    mode: "shadow",
    wouldTriage: false,
    answerType,
    timeAttribute,
    conditions: {
      scalarType,
      latestValueRequest,
      singleIndicator,
      anchor: false,
      voteSettled: false,
      officialSupport: false,
      datedFresh: false,
    },
    anchor: { configured: false, fetched: false, valueSentenceSourceCount: null },
    missReasons: [],
    sourceCount: sources.length,
  };

  try {
    // Anchor, configured/fetched halves (§8.2-2, first disjunct):
    // the official-source plan names the topic's deterministic
    // candidates; fetched means a configured release page URL is
    // actually in the pool (fragment-insensitive, the grounding
    // layer's own comparison). A link-follow candidate's target
    // URL is edition-named and cannot be recognized by URL here;
    // its presence in the pool is visible through the
    // value-sentence half below instead.
    const plan = planOriginOfficialSourceQueries(question, nowMs);
    const releasePageUrls = new Set<string>();
    for (const query of plan?.queries ?? []) {
      if (query.releasePageUrls?.length || query.releaseIndexPage) {
        record.anchor.configured = true;
      }
      for (const url of query.releasePageUrls ?? []) releasePageUrls.add(url);
    }
    record.anchor.fetched = sources.some((source) =>
      releasePageUrls.has((source.url ?? "").split("#")[0] ?? ""),
    );

    if (!scalarType) {
      record.conditions.anchor = record.anchor.configured && record.anchor.fetched;
      record.missReasons.push("type-not-scalar");
      if (!latestValueRequest) record.missReasons.push("not-latest-value-request");
      return record;
    }

    // Anchor, value-sentence half (§8.2-2, second disjunct): a
    // non-title extracted candidate is a value stated in a body
    // sentence of that source — the Pool B shape. Title-only
    // occurrences never anchor (the vote's own discipline).
    const candidates = extractRecoveryValues(sources, question);
    record.anchor.valueSentenceSourceCount = new Set(
      candidates.filter((candidate) => !candidate.inTitleOnly).map((c) => c.sourceIndex),
    ).size;
    record.conditions.anchor =
      (record.anchor.configured && record.anchor.fetched) ||
      record.anchor.valueSentenceSourceCount > 0;

    if (!latestValueRequest) record.missReasons.push("not-latest-value-request");
    if (!record.conditions.anchor) record.missReasons.push("no-value-sentence-anchor");

    if (!singleIndicator) {
      record.missReasons.push("multi-indicator-question");
      return record;
    }

    // Conditions 3–4 are the template's judgment, read off its
    // shadow result; the text it computes is discarded here and
    // must never be delivered from this stage.
    const template = tryRecoveryTemplateFallback({
      question,
      sources,
      mode: "shadow",
      nowMs,
      language: input.language ?? "ja",
    });
    if (template.voteStatus) record.voteStatus = template.voteStatus;
    if (template.resolution) record.resolution = template.resolution;
    if (template.winnerOfficialAlignment) {
      record.winnerOfficialAlignment = template.winnerOfficialAlignment;
    }

    const settled = template.fired || SETTLED_TEMPLATE_REASONS.has(template.reason ?? "");
    record.conditions.voteSettled = settled;
    const officialRequired = RECOVERY_TEMPLATE_OFFICIAL_SUPPORT_TYPES.has(answerType);
    record.conditions.officialSupport =
      settled && (!officialRequired || template.reason !== "no-official-support");
    // The template's guard order (settled → official → period →
    // dated/fresh) makes firing exactly "dated inside the
    // ceiling" once settled; every dated-stage refusal is a
    // distinct miss code below.
    record.conditions.datedFresh = template.fired;

    switch (template.reason) {
      case undefined:
        break;
      case "no-candidates":
        record.missReasons.push("no-value-candidates");
        break;
      case "not-confirmed":
        record.missReasons.push("vote-not-confirmed");
        break;
      case "contested-without-freshness-winner":
        record.missReasons.push("contested-unresolved");
        break;
      case "no-official-support":
      case "value-period-unidentified":
      case "value-undated":
      case "value-future-dated":
      case "value-stale":
        record.missReasons.push(template.reason);
        break;
      default:
        // type-not-templated / multi-indicator-question / mode-off
        // are unreachable here (gated above, mode forced shadow);
        // record defensively rather than silently passing.
        record.missReasons.push("evaluation-error");
        break;
    }

    record.wouldTriage =
      record.conditions.scalarType &&
      record.conditions.latestValueRequest &&
      record.conditions.singleIndicator &&
      record.conditions.anchor &&
      record.conditions.voteSettled &&
      record.conditions.officialSupport &&
      record.conditions.datedFresh;
    return record;
  } catch {
    record.wouldTriage = false;
    record.missReasons = ["evaluation-error"];
    return record;
  }
}

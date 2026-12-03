/**
 * Fact-ledger arbitration on the normal synthesis path (T0) —
 * additional measure A (register §75, ChatGPT reinspection
 * 2026-12-04).
 *
 * Until now the ledger's arbitration (L2) only ran inside the
 * value-vote template fallback. When the normal synthesis was
 * adopted, conflicting values across the sources (production
 * RM-2: news reports at 0.75% and 1.0% presented side by side)
 * were never adjudicated — the ledger existed but the main path
 * never consulted it. This module performs that consultation at
 * the T0 adoption point, in shadow: it records whether the
 * ledger was applicable, whether it was actually referenced,
 * whether a conflict existed, what the ledger's own rules would
 * have preferred, and whether the delivered answer agrees. It
 * never changes the delivered text and never adds a source
 * requirement — ledger application and source requirements are
 * separate concerns (adjudication, §75).
 *
 * The arbitration rules are L2's, unchanged: a decided
 * (published / revised) headline value outranks forecasts; an
 * official source's decided headline decides on its own; a
 * same-status disagreement is NOT settled by majority — it
 * stays contested.
 */

import type { OriginSearchQuestionType } from "../search/originSearchClassifier.js";
import {
  buildOriginFactRecords,
  type OriginFactRecord,
} from "./originFactLedger.js";
import {
  classifyRecoveryAnswerType,
  extractRecoveryValues,
  type RecoveryAnswerType,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";

export type OriginLedgerArbitrationOutcome =
  | "not-applicable"
  | "no-values"
  | "unanimous"
  | "arbitrated"
  | "contested";

export type OriginLedgerArbitrationBasis =
  | "official-headline"
  | "published-headline"
  | "published-over-forecast"
  | "published"
  | "none";

export interface OriginLedgerArbitrationReport {
  /** The question type makes the ledger's arbitration mandatory. */
  applicable: boolean;
  /** Why (the application matrix, §75). */
  applicationReason: string;
  /** The ledger was actually consulted (records existed). */
  referenced: boolean;
  recordCount: number;
  conflictDetected: boolean;
  outcome: OriginLedgerArbitrationOutcome;
  basis: OriginLedgerArbitrationBasis;
  /** The value the ledger's rules prefer, when they decide one. */
  preferredValue: string | null;
  preferredUnit: string | null;
  /** Distinct values the delivered answer presents for the type. */
  answerValues: readonly string[];
  /** True when every presented value is the preferred one. */
  answerAgreesWithPreferred: boolean | null;
}

const SCALAR_ARBITRATION_TYPES: ReadonlySet<RecoveryAnswerType> = new Set([
  "rate_percent",
  "price_money",
  "count_people",
  "count_seats",
  "age",
  "date",
]);

/**
 * The application matrix (§75): which questions MUST consult the
 * ledger's arbitration. Latest-value questions (rates, earnings,
 * prices, counts) are mandatory; weather values are forecasts by
 * nature and decided by the dedicated route; settled-fact
 * questions are the freshness recovery's domain (§71); name and
 * other non-scalar types belong to L5 / other verifiers.
 */
export function originLedgerArbitrationApplicability(
  questionType: OriginSearchQuestionType,
  answerType: RecoveryAnswerType,
): { applicable: boolean; reason: string } {
  if (questionType === "no_search") {
    return { applicable: false, reason: "no-research-route" };
  }
  if (questionType === "weather") {
    return { applicable: false, reason: "weather-values-are-forecasts" };
  }
  if (questionType === "stable") {
    return { applicable: false, reason: "settled-fact-question" };
  }
  if (!SCALAR_ARBITRATION_TYPES.has(answerType)) {
    return { applicable: false, reason: "non-scalar-answer-type" };
  }
  return { applicable: true, reason: "latest-value-question" };
}

function groupKeyOf(record: OriginFactRecord): string {
  return `${record.value}\u0000${record.unit ?? ""}`;
}

function isDecided(record: OriginFactRecord): boolean {
  return record.informationStatus === "published" || record.informationStatus === "revised";
}

interface ValueGroup {
  key: string;
  value: string;
  unit: string | null;
  records: OriginFactRecord[];
}

export function arbitrateOriginLedgerForAnswer(input: {
  answerText: string;
  sources: readonly RecoveryValueSourceInput[];
  question: string;
  questionType: OriginSearchQuestionType;
}): OriginLedgerArbitrationReport {
  const answerType = classifyRecoveryAnswerType(input.question);
  const applicability = originLedgerArbitrationApplicability(input.questionType, answerType);
  if (!applicability.applicable) {
    return {
      applicable: false,
      applicationReason: applicability.reason,
      referenced: false,
      recordCount: 0,
      conflictDetected: false,
      outcome: "not-applicable",
      basis: "none",
      preferredValue: null,
      preferredUnit: null,
      answerValues: [],
      answerAgreesWithPreferred: null,
    };
  }

  const records = buildOriginFactRecords(
    extractRecoveryValues(input.sources, input.question, { includeForecast: true }),
    null,
  ).filter((record) => record.kind === "scalar" || record.kind === "date");

  const answerCandidates = extractRecoveryValues(
    [
      {
        title: "",
        url: "https://claim.invalid/",
        domain: "claim.invalid",
        excerpt: input.answerText.replace(/\[\d+\]/g, ""),
      },
    ],
    input.question,
    { includeForecast: true },
  );
  const answerValues = [...new Set(answerCandidates.map((candidate) => candidate.normalizedValue))];

  if (records.length === 0) {
    return {
      applicable: true,
      applicationReason: applicability.reason,
      referenced: false,
      recordCount: 0,
      conflictDetected: false,
      outcome: "no-values",
      basis: "none",
      preferredValue: null,
      preferredUnit: null,
      answerValues,
      answerAgreesWithPreferred: null,
    };
  }

  const groups = new Map<string, ValueGroup>();
  for (const record of records) {
    const key = groupKeyOf(record);
    const group = groups.get(key) ?? {
      key,
      value: record.value,
      unit: record.unit ?? null,
      records: [],
    };
    group.records.push(record);
    groups.set(key, group);
  }
  // A source's headline figure for the question is its FIRST
  // decided headline record: a release sentence announces one
  // figure and may add siblings parenthetically (前期比 0.0% /
  // 年率 -0.1%), which are different measures, not a conflict.
  // Arbitration therefore groups the per-source representatives;
  // treating every headline record as a rival value would make
  // every multi-figure release "contested" by construction.
  const headlineRepresentativeKeys = new Set<string>();
  {
    const seenSources = new Set<string>();
    for (const record of records) {
      if (!isDecided(record) || record.role !== "headline") continue;
      if (seenSources.has(record.sourceId)) continue;
      seenSources.add(record.sourceId);
      headlineRepresentativeKeys.add(groupKeyOf(record));
    }
  }
  const decidedHeadlineGroups = [...groups.values()].filter((group) =>
    headlineRepresentativeKeys.has(group.key),
  );
  const decidedGroups = [...groups.values()].filter((group) =>
    group.records.some((record) => isDecided(record)),
  );
  const forecastPresent = [...groups.values()].some((group) =>
    group.records.every((record) => record.informationStatus === "forecast"),
  );

  let preferred: ValueGroup | null = null;
  let basis: OriginLedgerArbitrationBasis = "none";
  let conflict = false;

  if (decidedHeadlineGroups.length === 1) {
    preferred = decidedHeadlineGroups[0] ?? null;
    basis = preferred?.records.some(
      (record) => isDecided(record) && record.role === "headline" && record.authorityTier === "official",
    )
      ? "official-headline"
      : "published-headline";
  } else if (decidedHeadlineGroups.length > 1) {
    conflict = true;
    const officialBacked = decidedHeadlineGroups.filter((group) =>
      group.records.some(
        (record) => isDecided(record) && record.role === "headline" && record.authorityTier === "official",
      ),
    );
    if (officialBacked.length === 1) {
      preferred = officialBacked[0] ?? null;
      basis = "official-headline";
    }
  } else if (decidedGroups.length === 1) {
    preferred = decidedGroups[0] ?? null;
    basis = forecastPresent ? "published-over-forecast" : "published";
  } else if (decidedGroups.length > 1) {
    conflict = true;
  }

  // An answer presenting a value other than the ledger's decided
  // preference is itself a conflict the arbitration surfaces,
  // even when the sources agree among themselves.
  const answerKeys = new Set(
    answerCandidates.map((candidate) => `${candidate.normalizedValue}\u0000${candidate.unit ?? ""}`),
  );
  if (preferred && answerKeys.size > 0 && ![...answerKeys].every((key) => key === preferred.key)) {
    conflict = true;
  }

  const outcome: OriginLedgerArbitrationOutcome = !preferred && decidedGroups.length === 0
    ? "no-values"
    : conflict
      ? preferred
        ? "arbitrated"
        : "contested"
      : "unanimous";

  return {
    applicable: true,
    applicationReason: applicability.reason,
    referenced: true,
    recordCount: records.length,
    conflictDetected: conflict,
    outcome,
    basis: preferred ? basis : "none",
    preferredValue: preferred?.value ?? null,
    preferredUnit: preferred?.unit ?? null,
    answerValues,
    answerAgreesWithPreferred: preferred
      ? answerKeys.size > 0 && [...answerKeys].every((key) => key === preferred.key)
      : null,
  };
}

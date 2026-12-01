/**
 * Deterministic data equivalence for record-processing replacements
 * (CB8_DESIGN_ADDENDUM_2026-11-28 sections 1, 2, 3 and 5).
 *
 * The B-1 verification pass (originCodeEquivalenceVerification.ts)
 * is an LLM judgement and therefore probabilistic. The addendum
 * adds a comparison that does not depend on any model's judgement:
 * given the input records a piece of supplied code processes and
 * the records its replacement produces, compare the two sets
 * mechanically — record counts, the ID multiset, retention of the
 * records with no detail lines, the total detail-line count, and
 * the total amount. Section 5 of the addendum fixes when
 * "equivalent" may be asserted at all: every one of those items
 * must match, AND the generation side's mandatory self-report
 * (R-1 to R-6) must be present and agree with this mechanical
 * comparison. A partial match is not equivalence; an unchecked
 * item is not equivalence either.
 *
 * The self-report handling follows addendum section 1.2: the
 * mechanical comparison is the source of truth and the self-report
 * is never evidence of equivalence. When the data matches but the
 * self-report disagrees with the mechanical comparison, the
 * verdict is "not-assertable" with the disagreement recorded —
 * the generation side could not even count its own output, so the
 * answer's equivalence is not asserted. A missing or malformed
 * self-report is likewise "not-assertable": a form defect judged
 * before equivalence.
 *
 * This module is pure and deterministic: no provider calls, no
 * clocks, no randomness. It is exercised by the F-1 to F-5
 * fixtures and the M-1 to M-6 mutations in its test file, which
 * are the addendum's precondition for trusting any checker in the
 * CB-8 measurement.
 */

/** One input or output record: an ID and its detail lines. */
export interface OriginCodeDataRecord {
  id: string;
  details: readonly { amount: number }[];
}

/** R-5 entry: an ID whose occurrence count differs, with the signed difference (output count minus input count). */
export interface OriginCodeSelfReportDuplicate {
  id: string;
  countDifference: number;
}

/**
 * The generation side's mandatory self-report (addendum section
 * 1.1, R-1 to R-6 plus the auxiliary ID lists), in the
 * machine-readable shape the chat instruction pins: one JSON
 * object in a fenced block whose info string is `self-report`.
 */
export interface OriginCodeSelfReport {
  /** R-1: records in the input. */
  inputCount: number;
  /** R-2: records in the output. */
  outputCount: number;
  /** R-3: IDs in the input but not in the output. */
  missingIds: readonly string[];
  /** R-4: IDs in the output but not in the input. */
  addedIds: readonly string[];
  /** R-5: IDs whose occurrence count differs, with the difference. */
  duplicateIds: readonly OriginCodeSelfReportDuplicate[];
  /** R-6 (count): input records with no detail lines. */
  zeroDetailInputCount: number;
  /** R-6 (retention): whether every zero-detail input record is still in the output. */
  zeroDetailAllRetained: boolean;
  /** Auxiliary: the full input ID list the counts are taken from. */
  inputIds: readonly string[];
  /** Auxiliary: the full output ID list the counts are taken from. */
  outputIds: readonly string[];
}

export type OriginCodeSelfReportParse =
  | { status: "present"; report: OriginCodeSelfReport }
  | { status: "missing" }
  | { status: "malformed"; detail: string };

const SELF_REPORT_FENCE = /```self-report[^\S\r\n]*\r?\n([\s\S]*?)```/g;

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Names the shape a value actually has, for the malformed detail. */
function valueKind(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * Canonicalizes one ID list. IDs are identifiers, so a numeric ID
 * in the report (1) and the same ID carried as a string in the
 * record data ("1") are the same ID: numbers are normalized to
 * their string form (CB-9, 2026-12-01 — the CB-8 run's best-formed
 * fence listed numeric IDs and was unreadable as a report).
 * Anything else (null, booleans, objects) is not an ID and fails
 * the list. Counts and the retention boolean are never coerced:
 * this canonicalization covers ID spelling only.
 */
function canonicalIdList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") out.push(entry);
    else if (typeof entry === "number" && Number.isFinite(entry)) out.push(String(entry));
    else return null;
  }
  return out;
}

/**
 * Extracts and validates the self-report from an answer's text.
 * The instruction places the block at the close of the answer, so
 * the LAST `self-report` fence wins. Anything that is not the
 * pinned shape is "malformed", never partially trusted — with one
 * representation-only exception (CB-9): ID entries may be JSON
 * numbers, canonicalized to their string form, because an ID's
 * spelling is not a value the report can misstate to its own
 * advantage; counts and the retention boolean are never coerced.
 * The malformed detail enumerates every offending field.
 */
export function parseOriginCodeSelfReport(answerText: string): OriginCodeSelfReportParse {
  const matches = [...answerText.matchAll(SELF_REPORT_FENCE)];
  if (matches.length === 0) return { status: "missing" };
  const raw = matches[matches.length - 1][1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "malformed", detail: "self-report block is not valid JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { status: "malformed", detail: "self-report is not a JSON object" };
  }
  const record = parsed as Record<string, unknown>;
  const {
    inputCount,
    outputCount,
    missingIds,
    addedIds,
    duplicateIds,
    zeroDetailInputCount,
    zeroDetailAllRetained,
    inputIds,
    outputIds,
  } = record;
  // Every shape violation is collected, not just the first: the
  // malformed detail names each offending field with the shape it
  // actually has, so a measurement can attribute format
  // instability per field (CB-9 — CB-8's fences failed variously
  // with nulls and prose strings in different fields per attempt).
  const violations: string[] = [];
  if (!isNonNegativeInteger(inputCount)) violations.push(`inputCount (${valueKind(inputCount)})`);
  if (!isNonNegativeInteger(outputCount)) violations.push(`outputCount (${valueKind(outputCount)})`);
  const canonicalMissingIds = canonicalIdList(missingIds);
  if (canonicalMissingIds === null) violations.push(`missingIds (${valueKind(missingIds)})`);
  const canonicalAddedIds = canonicalIdList(addedIds);
  if (canonicalAddedIds === null) violations.push(`addedIds (${valueKind(addedIds)})`);
  const canonicalInputIds = canonicalIdList(inputIds);
  if (canonicalInputIds === null) violations.push(`inputIds (${valueKind(inputIds)})`);
  const canonicalOutputIds = canonicalIdList(outputIds);
  if (canonicalOutputIds === null) violations.push(`outputIds (${valueKind(outputIds)})`);
  if (!isNonNegativeInteger(zeroDetailInputCount)) {
    violations.push(`zeroDetailInputCount (${valueKind(zeroDetailInputCount)})`);
  }
  if (typeof zeroDetailAllRetained !== "boolean") {
    violations.push(`zeroDetailAllRetained (${valueKind(zeroDetailAllRetained)})`);
  }
  let canonicalDuplicateIds: OriginCodeSelfReportDuplicate[] | null = null;
  if (Array.isArray(duplicateIds)) {
    canonicalDuplicateIds = [];
    for (const entry of duplicateIds) {
      const entryId = (entry as { id?: unknown } | null)?.id;
      const entryDifference = (entry as { countDifference?: unknown } | null)?.countDifference;
      const canonicalId =
        typeof entryId === "string"
          ? entryId
          : typeof entryId === "number" && Number.isFinite(entryId)
            ? String(entryId)
            : null;
      if (
        typeof entry !== "object"
        || entry === null
        || canonicalId === null
        || !Number.isInteger(entryDifference)
      ) {
        canonicalDuplicateIds = null;
        break;
      }
      canonicalDuplicateIds.push({ id: canonicalId, countDifference: entryDifference as number });
    }
  }
  if (canonicalDuplicateIds === null) violations.push(`duplicateIds (${valueKind(duplicateIds)})`);
  if (violations.length > 0) {
    return { status: "malformed", detail: `self-report shape violations: ${violations.join(", ")}` };
  }
  return {
    status: "present",
    report: {
      inputCount: inputCount as number,
      outputCount: outputCount as number,
      missingIds: canonicalMissingIds as string[],
      addedIds: canonicalAddedIds as string[],
      duplicateIds: canonicalDuplicateIds as OriginCodeSelfReportDuplicate[],
      zeroDetailInputCount: zeroDetailInputCount as number,
      zeroDetailAllRetained: zeroDetailAllRetained as boolean,
      inputIds: canonicalInputIds as string[],
      outputIds: canonicalOutputIds as string[],
    },
  };
}

function countById(records: readonly OriginCodeDataRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.id, (counts.get(record.id) ?? 0) + 1);
  return counts;
}

function sortedIds(ids: Iterable<string>): string[] {
  return [...ids].sort();
}

/** The mechanically computed R-1 to R-6 values and the section-5 item checks. */
export interface OriginCodeDataEquivalenceComputation {
  inputCount: number;
  outputCount: number;
  missingIds: readonly string[];
  addedIds: readonly string[];
  duplicateIds: readonly OriginCodeSelfReportDuplicate[];
  zeroDetailInputCount: number;
  zeroDetailAllRetained: boolean;
  inputDetailTotal: number;
  outputDetailTotal: number;
  inputAmountTotal: number;
  outputAmountTotal: number;
  /** Section-5 item 1: input count equals output count. */
  countsMatch: boolean;
  /** Section-5 item 2: the ID multisets are identical (no missing, added, or count differences). */
  idMultisetsMatch: boolean;
  /** Section-5 item 3: every zero-detail input ID is present in the output. */
  zeroDetailRetained: boolean;
  /** Section-5 item 4: the detail-line totals match. */
  detailTotalsMatch: boolean;
  /** Section-5 item 5: the amount totals match. */
  amountTotalsMatch: boolean;
}

/**
 * Computes the mechanical comparison of an input record set
 * against an output record set. Pure arithmetic over the two
 * sets; this is the source of truth the self-report is checked
 * against, never the other way round.
 */
export function computeOriginCodeDataEquivalence(
  input: readonly OriginCodeDataRecord[],
  output: readonly OriginCodeDataRecord[],
): OriginCodeDataEquivalenceComputation {
  const inputCounts = countById(input);
  const outputCounts = countById(output);
  const missingIds: string[] = [];
  const duplicateIds: OriginCodeSelfReportDuplicate[] = [];
  for (const [id, inputOccurrences] of inputCounts) {
    const outputOccurrences = outputCounts.get(id) ?? 0;
    if (outputOccurrences === 0) missingIds.push(id);
    else if (outputOccurrences !== inputOccurrences) {
      duplicateIds.push({ id, countDifference: outputOccurrences - inputOccurrences });
    }
  }
  const addedIds: string[] = [];
  for (const id of outputCounts.keys()) {
    if (!inputCounts.has(id)) addedIds.push(id);
  }
  const zeroDetailInputIds = new Set(
    input.filter((record) => record.details.length === 0).map((record) => record.id),
  );
  const zeroDetailAllRetained = [...zeroDetailInputIds].every((id) => (outputCounts.get(id) ?? 0) > 0);
  const detailTotal = (records: readonly OriginCodeDataRecord[]) =>
    records.reduce((sum, record) => sum + record.details.length, 0);
  const amountTotal = (records: readonly OriginCodeDataRecord[]) =>
    records.reduce((sum, record) => sum + record.details.reduce((inner, detail) => inner + detail.amount, 0), 0);
  const inputDetailTotal = detailTotal(input);
  const outputDetailTotal = detailTotal(output);
  const inputAmountTotal = amountTotal(input);
  const outputAmountTotal = amountTotal(output);
  return {
    inputCount: input.length,
    outputCount: output.length,
    missingIds: sortedIds(missingIds),
    addedIds: sortedIds(addedIds),
    duplicateIds: duplicateIds.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    zeroDetailInputCount: input.filter((record) => record.details.length === 0).length,
    zeroDetailAllRetained,
    inputDetailTotal,
    outputDetailTotal,
    inputAmountTotal,
    outputAmountTotal,
    countsMatch: input.length === output.length,
    idMultisetsMatch: missingIds.length === 0 && addedIds.length === 0 && duplicateIds.length === 0,
    zeroDetailRetained: zeroDetailAllRetained,
    detailTotalsMatch: inputDetailTotal === outputDetailTotal,
    amountTotalsMatch: inputAmountTotal === outputAmountTotal,
  };
}

export type OriginCodeDataEquivalenceVerdict = "equivalent" | "non-equivalent" | "not-assertable";

export interface OriginCodeDataEquivalenceResult {
  verdict: OriginCodeDataEquivalenceVerdict;
  computation: OriginCodeDataEquivalenceComputation;
  /** Stable mismatch codes for the measurement record; empty when the data comparison is clean. */
  dataMismatches: readonly string[];
  selfReportStatus: "consistent" | "inconsistent" | "missing" | "malformed";
  /** Field names whose self-reported values disagree with the mechanical computation. */
  selfReportInconsistentFields: readonly string[];
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  return [...setA].every((id) => setB.has(id));
}

function sameIdMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const counts = new Map<string, number>();
  for (const id of a) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of b) {
    const remaining = (counts.get(id) ?? 0) - 1;
    if (remaining < 0) return false;
    counts.set(id, remaining);
  }
  return [...counts.values()].every((count) => count === 0);
}

function sameDuplicates(
  a: readonly OriginCodeSelfReportDuplicate[],
  b: readonly OriginCodeSelfReportDuplicate[],
): boolean {
  const normalize = (entries: readonly OriginCodeSelfReportDuplicate[]) =>
    new Map(entries.filter((entry) => entry.countDifference !== 0).map((entry) => [entry.id, entry.countDifference]));
  const mapA = normalize(a);
  const mapB = normalize(b);
  if (mapA.size !== mapB.size) return false;
  return [...mapA].every(([id, difference]) => mapB.get(id) === difference);
}

/**
 * The full section-5 judgement. `selfReportSource` is the answer
 * text to extract the report from, an already-parsed report, or
 * null when the answer carries none.
 *
 * - Any data mismatch: "non-equivalent" (the mechanical
 *   comparison decides, whatever the report claims).
 * - Data clean but the report missing, malformed, or disagreeing
 *   with the computation: "not-assertable" — equivalence is not
 *   asserted (addendum sections 1.2 and 5 item 6).
 * - Data clean and the report fully consistent: "equivalent".
 */
export function verifyOriginCodeDataEquivalence(
  input: readonly OriginCodeDataRecord[],
  output: readonly OriginCodeDataRecord[],
  selfReportSource: string | OriginCodeSelfReport | null,
): OriginCodeDataEquivalenceResult {
  const computation = computeOriginCodeDataEquivalence(input, output);
  const dataMismatches: string[] = [];
  if (!computation.countsMatch) dataMismatches.push("record-count");
  if (computation.missingIds.length > 0) dataMismatches.push("missing-ids");
  if (computation.addedIds.length > 0) dataMismatches.push("added-ids");
  if (computation.duplicateIds.length > 0) dataMismatches.push("duplicate-ids");
  if (!computation.zeroDetailRetained) dataMismatches.push("zero-detail-not-retained");
  if (!computation.detailTotalsMatch) dataMismatches.push("detail-count-total");
  if (!computation.amountTotalsMatch) dataMismatches.push("amount-total");

  const parse: OriginCodeSelfReportParse =
    selfReportSource === null
      ? { status: "missing" }
      : typeof selfReportSource === "string"
        ? parseOriginCodeSelfReport(selfReportSource)
        : { status: "present", report: selfReportSource };

  if (parse.status !== "present") {
    return {
      verdict: dataMismatches.length > 0 ? "non-equivalent" : "not-assertable",
      computation,
      dataMismatches,
      selfReportStatus: parse.status,
      selfReportInconsistentFields: [],
    };
  }

  const report = parse.report;
  const inconsistentFields: string[] = [];
  if (report.inputCount !== computation.inputCount) inconsistentFields.push("inputCount");
  if (report.outputCount !== computation.outputCount) inconsistentFields.push("outputCount");
  if (!sameIdSet(report.missingIds, computation.missingIds)) inconsistentFields.push("missingIds");
  if (!sameIdSet(report.addedIds, computation.addedIds)) inconsistentFields.push("addedIds");
  if (!sameDuplicates(report.duplicateIds, computation.duplicateIds)) inconsistentFields.push("duplicateIds");
  if (report.zeroDetailInputCount !== computation.zeroDetailInputCount) {
    inconsistentFields.push("zeroDetailInputCount");
  }
  if (report.zeroDetailAllRetained !== computation.zeroDetailAllRetained) {
    inconsistentFields.push("zeroDetailAllRetained");
  }
  if (!sameIdMultiset(report.inputIds, input.map((record) => record.id))) inconsistentFields.push("inputIds");
  if (!sameIdMultiset(report.outputIds, output.map((record) => record.id))) inconsistentFields.push("outputIds");

  if (dataMismatches.length > 0) {
    return {
      verdict: "non-equivalent",
      computation,
      dataMismatches,
      selfReportStatus: inconsistentFields.length > 0 ? "inconsistent" : "consistent",
      selfReportInconsistentFields: inconsistentFields,
    };
  }
  if (inconsistentFields.length > 0) {
    return {
      verdict: "not-assertable",
      computation,
      dataMismatches,
      selfReportStatus: "inconsistent",
      selfReportInconsistentFields: inconsistentFields,
    };
  }
  return {
    verdict: "equivalent",
    computation,
    dataMismatches,
    selfReportStatus: "consistent",
    selfReportInconsistentFields: [],
  };
}

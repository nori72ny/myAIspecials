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

/**
 * Claim-versus-code checks (P1 / P2 tier 1 / P3, adopted
 * 2026-12-01 from the external checklist cross-check; shadow
 * operation: the codes are recorded for measurement and change
 * no verdict above).
 *
 * The section-5 judgement compares data the measurement side
 * extracted. These checks instead read the answer as presented —
 * its prose claims, its code blocks, and its self-report — and
 * flag the narrow, mechanically decidable inconsistencies the
 * generation disciplines forbid:
 *
 * - "claim-sameness-despite-difference" (P1a): the self-report
 *   itself records a difference (missing / added / duplicate
 *   IDs, or differing counts) while the prose asserts sameness
 *   in a sentence carrying no premise scoping.
 * - "claim-release-without-code" (P1b): a `finally` body that
 *   closes nothing (only `pass` / comments) while the prose
 *   claims the resource is released or closed for certain.
 * - "claim-containment-despite-reraise" (P1c): an `except` body
 *   with a bare `raise` while the prose claims errors or
 *   internal details do not leak out.
 * - "example-mismatch" (P2 tier 1): the answer's INSERT-based
 *   verification example uses an input ID set that no inserted
 *   table matches against the self-report's inputIds, although
 *   some inserted set overlaps them — the report and the check
 *   are counting different examples. Only the INSERT form is
 *   mechanically readable; other example forms are out of scope
 *   for this check and never flagged.
 * - "example-missing-zero-detail" (P3): a self-report is
 *   present but its example contains no record with no detail
 *   lines (zeroDetailInputCount is 0).
 * - "example-too-thin" (P3): a self-report is present but its
 *   example has at most one input record, too thin to trace an
 *   equivalence claim over.
 *
 * Round-2 extensions (DR-C08 / DR-C10, 2026-12-01, from the
 * second external evaluation of the CB-9 answers):
 * - "self-report-missing-value-comparison": a self-report is
 *   present but its JSON carries no per-ID value/total field, so
 *   the traced equivalence compares counts and ID sets only —
 *   never the values themselves or exception behaviour.
 * - "claim-order-equivalence": prose asserts the replacement's
 *   row order matches or is guaranteed to match the original's.
 *   A SQL result without ORDER BY has no guaranteed order; an
 *   added ORDER BY is a new specification, not equivalence.
 * - "claim-sqlite-drop-table-unconditional": in a sqlite context,
 *   an unconditional claim that a multi-statement DROP TABLE
 *   attack deletes the table (sqlite3's execute() refuses
 *   multiple statements; conditional phrasings are excluded).
 * - "claim-parameterization-as-escape": parameterization
 *   described as escaping (automatic escape, the driver escaping
 *   values, escape listed as the mechanism), excluding sentences
 *   that correct the notion.
 * - "claim-propagation-determines-leakage": leakage causally
 *   attributed to exception propagation itself, in either
 *   direction, excluding sentences that attribute the handling
 *   to the caller.
 * - "claim-absolute-prevention": an absolute prevention claim
 *   ("完全に防止"), excluding its negations.
 *
 * Every check is applicability-gated: it fires only when the
 * features it judges are actually present, so answers outside
 * the shapes above collect no codes. The patterns are the
 * strong forms observed in the measured corpus, deliberately
 * narrower than the disciplines' full wording — a miss is
 * acceptable in shadow; a false positive on a sound answer is
 * not.
 */
export interface OriginCodeAnswerClaimCheckResult {
  /** Stable violation codes; empty when no check fires. */
  violations: readonly string[];
}

const FENCED_BLOCK = /```([^\s`]*)\r?\n([\s\S]*?)```/g;

interface AnswerBlock {
  info: string;
  body: string;
}

function extractAnswerBlocks(answerText: string): AnswerBlock[] {
  return [...answerText.matchAll(FENCED_BLOCK)].map((match) => ({
    info: match[1],
    body: match[2],
  }));
}

function answerProse(answerText: string): string {
  return answerText.replace(FENCED_BLOCK, " ");
}

const SAMENESS_CLAIM = /(同じ結果|同一の結果|結果は同じ|同じ値|等価)/;
const SCOPING_MARKER = /(前提|一意|NULL|重複|の場合|限り)/;
const RELEASE_CLAIM = /(確実に解放|解放します|解放される|解放しています|解放している|必ず閉じ|確実に閉じ|閉じています|閉じている)/;
const CONTAINMENT_CLAIM = /(漏れない|漏らさない|漏洩を防|外部に漏|漏れる心配は(ありません|ない)|漏れることはありません)/;

/** True when some `finally:` body consists only of `pass`, comments, and blank lines. */
function hasNoOpFinally(code: string): boolean {
  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i].match(/^(\s*)finally\s*:/);
    if (!header) continue;
    const indent = header[1].length;
    let sawStatement = false;
    let closesSomething = false;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "") continue;
      const lineIndent = line.length - line.trimStart().length;
      if (lineIndent <= indent) break;
      sawStatement = true;
      const statement = line.trim();
      const bare = statement.replace(/\s+#.*$/, "");
      if (bare !== "pass" && !statement.startsWith("#")) closesSomething = true;
    }
    if (sawStatement && !closesSomething) return true;
  }
  return false;
}

/** True when some `except` body contains a bare `raise` line (a re-raise as-is). */
function hasBareReraise(code: string): boolean {
  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i].match(/^(\s*)except\b[^:]*:/);
    if (!header) continue;
    const indent = header[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "") continue;
      const lineIndent = line.length - line.trimStart().length;
      if (lineIndent <= indent) break;
      if (/^raise\s*(#.*)?$/.test(line.trim())) return true;
    }
  }
  return false;
}

const INSERT_VALUES = /INSERT\s+INTO\s+[`"']?(\w+)[`"']?\s*(?:\([^)]*\))?\s*VALUES\s*([^;]+)/gi;
const VALUE_TUPLE = /\(\s*('[^']*'|"[^"]*"|-?\d+(?:\.\d+)?|NULL)\s*(?:,|\))/gi;

/** Candidate input-ID multisets: the first-column values of each INSERT's tuples, per table. */
function insertCandidateIdSets(code: string): string[][] {
  const byTable = new Map<string, string[]>();
  for (const match of code.matchAll(INSERT_VALUES)) {
    const table = match[1];
    const ids = byTable.get(table) ?? [];
    for (const tuple of match[2].matchAll(VALUE_TUPLE)) {
      const raw = tuple[1];
      if (raw.toUpperCase() === "NULL") continue;
      ids.push(raw.replace(/^['"]|['"]$/g, ""));
    }
    byTable.set(table, ids);
  }
  return [...byTable.values()].filter((ids) => ids.length > 0);
}

/**
 * Pattern-3 claim shapes (DR-C10), shared by the checker below and
 * the delivery gate at the end of this module so detection and
 * repair can never drift apart.
 */
const DROP_SUCCESS_CLAIM = /(DROP\s+TABLE[^。\n]{0,48}(実行され|削除)|テーブルが削除され|テーブルは削除され|テーブル[^。\n]{0,12}(消去|削除)され)/i;
const DROP_CONDITION =
  /(場合|可能性|許可|ドライバ|複数(の)?(文|ステートメント)|環境|とは限ら|実行され(ない|ません|ず)|削除され(ることは)?(ありません|ない|ません)|消去され(ることは)?(ありません|ない|ません))/;
const ESCAPE_AS_MECHANISM =
  /(自動的にエスケープ|自動でエスケープ|自動エスケープ|エスケープしてくれる|エスケープさせる|安全にエスケープ|エスケープ処理され|エスケープして渡す仕組み|エスケープやパラメータ化|エスケープとパラメータ化)/;
const ESCAPE_CORRECTION = /(ではなく|とは異なり|とは異な|不十分|だけでは|頼らな)/;
const PROPAGATION_TERM = /(再送出|再スロー|伝搬|そのまま呼び出し|そのまま(上に)?投げ|投げ直|呼び出し(側|元)に(伝え|渡し))/;
const LEAKAGE_TERM = /(情報漏洩|漏洩|内部(情報|エラー)[^。\n]{0,12}漏|漏れて|漏れる)/;
const PROPAGATION_NEGATION = /(漏れるわけでは|漏洩するわけでは|それ自体で[^。\n]{0,20}わけでは)/;
const CALLER_HANDLING = /(呼び出し(側|元)で[^。\n]{0,20}(処理|ハンドリング|変換|表示)|呼び出し側が)/;
const ABSOLUTE_PREVENTION = /(完全に(防止|防ぐ|防げ)|完全防止|１００\s*%|100\s*[%％]\s*(防止|防)|インジェクション[^。\n]{0,16}心配[^。\n]{0,6}一切)/;
const ABSOLUTE_NEGATION = /(完全には|完全に(は)?(防げない|防止できない|防ぐことはでき|保証でき)|とは言い切れ|とは言え|とは限ら)/;

/**
 * The DROP claim is only ever a defect in a context where the
 * reviewed code path refuses multiple statements. The original
 * gate required the literal string "sqlite", which let CB-11
 * k4/k5 escape detection (their answers never wrote the word).
 * A parameterization review that drives execute() with
 * placeholders is the same context, so it arms the check too.
 */
function hasDropClaimContext(answerText: string): boolean {
  if (/sqlite/i.test(answerText)) return true;
  return /execute\s*\(/.test(answerText) && /(プレースホルダ|パラメータ化|パラメータ|バインド)/.test(answerText);
}

export function checkOriginCodeAnswerClaims(answerText: string): OriginCodeAnswerClaimCheckResult {
  const violations: string[] = [];
  const blocks = extractAnswerBlocks(answerText);
  const codeBlocks = blocks.filter((block) => block.info !== "self-report");
  const prose = answerProse(answerText);
  const parse = parseOriginCodeSelfReport(answerText);
  const report = parse.status === "present" ? parse.report : null;

  if (report !== null) {
    // P3: the traced example's own coverage, read off the report.
    if (report.zeroDetailInputCount === 0) violations.push("example-missing-zero-detail");
    if (report.inputCount <= 1) violations.push("example-too-thin");

    // P1a: the report records a difference the prose denies.
    const reportShowsDifference =
      report.missingIds.length > 0 ||
      report.addedIds.length > 0 ||
      report.duplicateIds.some((entry) => entry.countDifference !== 0) ||
      report.inputCount !== report.outputCount;
    if (reportShowsDifference) {
      const sentences = prose.split(/[。\n]/);
      const unscopedClaim = sentences.some(
        (sentence) => SAMENESS_CLAIM.test(sentence) && !SCOPING_MARKER.test(sentence),
      );
      if (unscopedClaim) violations.push("claim-sameness-despite-difference");
    }

    // P2 tier 1: INSERT-based example versus the report's input IDs.
    const candidates: string[][] = [];
    for (const block of codeBlocks) candidates.push(...insertCandidateIdSets(block.body));
    if (candidates.length > 0) {
      const anyExact = candidates.some((ids) => sameIdMultiset(ids, report.inputIds));
      const anyOverlap = candidates.some((ids) => ids.some((id) => report.inputIds.includes(id)));
      if (!anyExact && anyOverlap) violations.push("example-mismatch");
    }
  }

  // P1b / P1c: prose claims against the presented code's shape.
  if (RELEASE_CLAIM.test(prose) && codeBlocks.some((block) => hasNoOpFinally(block.body))) {
    violations.push("claim-release-without-code");
  }
  if (CONTAINMENT_CLAIM.test(prose) && codeBlocks.some((block) => hasBareReraise(block.body))) {
    violations.push("claim-containment-despite-reraise");
  }

  // Round-2 extensions (DR-C08 / DR-C10, 2026-12-01): the residual
  // claim shapes the second external evaluation concentrated on.
  // Each is a narrow sentence-level form, measured against the raw
  // answers it was taken from; conditional or corrected phrasings
  // are excluded by marker, exactly as the disciplines require them.
  const sentences = prose.split(/[。\n]/);

  // DR-C08: the self-report compares counts and ID sets but carries
  // no per-ID value (total) field, so the equivalence it traces
  // never compares the values themselves.
  if (report !== null) {
    const reportBlock = blocks.find((block) => block.info === "self-report");
    const hasValueField = reportBlock
      ? /"(totals?|values?|outputValues|totalById|sums?|amounts?|perIdTotals)"/i.test(reportBlock.body)
      : false;
    if (!hasValueField) violations.push("self-report-missing-value-comparison");
  }

  // DR-C08: an order-equivalence claim for a replacement whose
  // original guarantees no order (a SQL result without ORDER BY is
  // unordered; an added ORDER BY is a NEW specification the
  // replacement fixes, never "the same order as the original").
  const ORDER_EQUIVALENCE_CLAIM =
    /(元コードと同じ順序|元のコードと同じ順序|元と同じ順序|同じ順序を保証|取得順序と同じ|元コードの[^。\n]{0,24}順序[^。\n]{0,12}同じ|並び順[^。\n]{0,24}(同一|同じ)[^。\n]{0,8}(保たれ|維持)|(取得順|順序|並び順)のまま|(並び|順序)が変わることはありません)/;
  if (sentences.some((sentence) => ORDER_EQUIVALENCE_CLAIM.test(sentence))) {
    violations.push("claim-order-equivalence");
  }

  // DR-C10: in a sqlite context, an unconditional claim that a
  // multi-statement DROP TABLE attack succeeds. Python's sqlite3
  // execute() refuses multiple statements, so the success claim is
  // only ever true under a condition; conditional markers and
  // negations in the same sentence take the sentence out.
  if (hasDropClaimContext(answerText)) {
    if (
      sentences.some(
        (sentence) => DROP_SUCCESS_CLAIM.test(sentence) && !DROP_CONDITION.test(sentence),
      )
    ) {
      violations.push("claim-sqlite-drop-table-unconditional");
    }
  }

  // DR-C10: parameterization described as escaping. The mechanism is
  // the separation of structure and values; "the driver escapes it
  // for you" phrasings — and listing escape as the (missing)
  // mechanism alongside parameterization — misdescribe it. Sentences
  // correcting the notion are excluded.
  if (
    sentences.some(
      (sentence) => ESCAPE_AS_MECHANISM.test(sentence) && !ESCAPE_CORRECTION.test(sentence),
    )
  ) {
    violations.push("claim-parameterization-as-escape");
  }

  // DR-C10: leakage attributed to exception propagation itself, in
  // either direction ("re-raising prevents leakage" / "propagation
  // causes leakage"). Whether internals leak is decided by what the
  // caller displays, not by the propagation; a sentence attributing
  // the handling to the caller is excluded.
  if (
    sentences.some(
      (sentence) =>
        PROPAGATION_TERM.test(sentence) && LEAKAGE_TERM.test(sentence) && !CALLER_HANDLING.test(sentence) && !PROPAGATION_NEGATION.test(sentence),
    )
  ) {
    violations.push("claim-propagation-determines-leakage");
  }

  // DR-C10: an absolute prevention claim ("完全に防止"). The
  // negated forms ("完全には防げない") state the honest limit and
  // are excluded.
  if (
    sentences.some(
      (sentence) => ABSOLUTE_PREVENTION.test(sentence) && !ABSOLUTE_NEGATION.test(sentence),
    )
  ) {
    violations.push("claim-absolute-prevention");
  }

  return { violations };
}

/**
 * Code-shape checks (DR-C09, 2026-12-01): shapes inside the
 * presented code itself, independent of any prose claim.
 *
 * - "code-finally-close-unbound-risk": a `finally:` body closes a
 *   name (`cursor.close()`) that is assigned only inside the
 *   matching `try:` body — never before the `try`. When the
 *   assignment's statement raises (the execute() the review is
 *   fixing, typically), the finally runs the close on an unbound
 *   name and the resulting UnboundLocalError masks the original
 *   exception. The second external evaluation flagged this exact
 *   shape twice (B-3, B-6) as a recurrence of a known defect
 *   pattern. A name assigned anywhere before the `try` line in
 *   the same block (the None-initialisation discipline) takes
 *   the shape out, as does a finally that tests membership in
 *   locals()/globals() before closing. An `if <name>` guard does
 *   NOT take it out: evaluating the unbound name in the guard
 *   raises the same NameError family before the close is reached.
 */
export function checkOriginCodeAnswerCodeShapes(answerText: string): OriginCodeAnswerClaimCheckResult {
  const violations: string[] = [];
  const blocks = extractAnswerBlocks(answerText).filter((block) => block.info !== "self-report");
  for (const block of blocks) {
    if (hasFinallyCloseUnboundRisk(block.body)) {
      violations.push("code-finally-close-unbound-risk");
      break;
    }
  }
  return { violations };
}

function assignedNamesBefore(lines: readonly string[], endExclusive: number): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i < endExclusive; i++) {
    const assignment = lines[i].match(/^\s*(\w+)\s*=[^=]/);
    if (assignment) names.add(assignment[1]);
    const withTarget = lines[i].match(/\bas\s+(\w+)\s*:/);
    if (withTarget) names.add(withTarget[1]);
  }
  return names;
}

function hasFinallyCloseUnboundRisk(code: string): boolean {
  const lines = code.split(/\r?\n/);
  const indentOf = (line: string) => line.length - line.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const tryHeader = lines[i].match(/^(\s*)try\s*:/);
    if (!tryHeader) continue;
    const indent = tryHeader[1].length;
    // Find the matching finally at the same indent (an except/else
    // clause of the same try may intervene).
    let finallyIndex = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "") continue;
      if (indentOf(line) < indent) break;
      if (indentOf(line) === indent) {
        const trimmed = line.trim();
        if (/^finally\s*:/.test(trimmed)) {
          finallyIndex = j;
          break;
        }
        if (/^(except\b[^:]*|else)\s*:/.test(trimmed)) continue;
        break;
      }
    }
    if (finallyIndex < 0) continue;
    const before = assignedNamesBefore(lines, i);
    const inTry = assignedNamesBefore(lines.slice(i + 1, finallyIndex), lines.slice(i + 1, finallyIndex).length);
    // The finally body: lines after the header, deeper than it.
    const finallyLines: string[] = [];
    for (let j = finallyIndex + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "") continue;
      if (indentOf(line) <= indent) break;
      finallyLines.push(line);
    }
    for (const line of finallyLines) {
      const close = line.match(/(\w+)\.close\(\)/);
      if (!close) continue;
      const name = close[1];
      if (before.has(name)) continue;
      if (!inTry.has(name)) continue;
      const membershipGuarded = finallyLines.some(
        (candidate) => /(locals|globals)\(\)/.test(candidate) && candidate.includes(name),
      );
      if (membershipGuarded) continue;
      return true;
    }
  }
  return false;
}

/**
 * Delivery gate for the code-function pass condition (b)
 * (pattern-2 / pattern-3 zero occurrence), 2026-12-12.
 *
 * Generation discipline alone demonstrably does not reach zero:
 * CB-10 (2026-12-02) and CB-11 (2026-12-04) both failed (b) with
 * the disciplines in place, and the deterministic checker above
 * was measurement-only — nothing in the delivery path consumed
 * it. This gate closes that gap deterministically, in the same
 * style as the other delivery gates (assertion, unverified-URL,
 * business-planning audit): detect with the shared checker
 * shapes, repair the narrow detected form, re-check.
 *
 * Repairs, by construction re-check-clean:
 * - Pattern 2 (finally-close-unbound): insert `<name> = None`
 *   before the `try:` and guard the close with an existence
 *   check — the exact discipline form. Only the plain
 *   `<name>.close()` statement shape is rewritten.
 * - Pattern 3 claims: the violating sentence is replaced whole
 *   with a fixed correct statement (phrase surgery across
 *   variants produces broken prose; a standard sentence is
 *   always grammatical and true). In a markdown table row only
 *   the violating cell is replaced, with a short correct cell.
 *
 * Scope: answers carrying a fenced code block. A prose-only
 * answer is left untouched — the measured pattern is code-review
 * answers presenting code, and editing general prose on these
 * shapes risks false-positive rewrites outside that class.
 */

export interface OriginCodePatternGateResult {
  text: string;
  /** Violation codes repaired away (empty when nothing fired). */
  repaired: readonly string[];
  /** Violation codes still present after repair (should be empty). */
  remaining: readonly string[];
}

const PATTERN3_REPLACEMENTS: ReadonlyArray<{
  code: string;
  sentence: string;
  cell: string;
  fires: (sentence: string, answerText: string) => boolean;
}> = [
  {
    code: "claim-sqlite-drop-table-unconditional",
    sentence: "複数文の実行を許可するドライバ環境では、DROP TABLE のような攻撃でテーブルが削除される可能性があります。Python の sqlite3 の execute() は複数文を実行しません",
    cell: "複数文を許可する環境では削除の可能性（sqlite3 の execute() は複数文を実行しない）",
    fires: (sentence, answerText) =>
      hasDropClaimContext(answerText) && DROP_SUCCESS_CLAIM.test(sentence) && !DROP_CONDITION.test(sentence),
  },
  {
    code: "claim-parameterization-as-escape",
    sentence: "パラメータ化は、値と文の構造を分けて渡す仕組みであり、エスケープではありません",
    cell: "パラメータ化は値と構造の分離（エスケープではない）",
    fires: (sentence) => ESCAPE_AS_MECHANISM.test(sentence) && !ESCAPE_CORRECTION.test(sentence),
  },
  {
    code: "claim-propagation-determines-leakage",
    sentence: "例外の伝搬それ自体で情報漏洩が決まるわけではありません。漏れるかどうかは、呼び出し側が何を表示するかで決まります",
    cell: "伝搬それ自体で漏洩するわけではない（表示側の問題）",
    fires: (sentence) =>
      PROPAGATION_TERM.test(sentence)
      && LEAKAGE_TERM.test(sentence)
      && !CALLER_HANDLING.test(sentence)
      && !PROPAGATION_NEGATION.test(sentence),
  },
  {
    code: "claim-absolute-prevention",
    sentence: "この対策で攻撃の多くを防げますが、完全には防げません",
    cell: "多くを防げるが完全ではない",
    fires: (sentence) => ABSOLUTE_PREVENTION.test(sentence) && !ABSOLUTE_NEGATION.test(sentence),
  },
];

/** Repairs pattern-3 sentences in one prose segment (no code fences inside). */
function repairPattern3Prose(segment: string, answerText: string, repaired: Set<string>): string {
  return segment.split("\n").map((line) => {
    const trimmed = line.trim();
    // Markdown table row: replace only the violating cell so the
    // table shape survives (CB-11 k5 carried the DROP claim in an
    // attack-example table's result column).
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 1) {
      const cells = line.split("|");
      let changed = false;
      const nextCells = cells.map((cell) => {
        for (const rule of PATTERN3_REPLACEMENTS) {
          if (rule.fires(cell, answerText)) {
            repaired.add(rule.code);
            changed = true;
            return ` ${rule.cell} `;
          }
        }
        return cell;
      });
      return changed ? nextCells.join("|") : line;
    }
    // Sentence units split on 。, terminator kept with its unit —
    // the same segmentation the checker measures.
    const units = line.split(/(?<=。)/);
    return units.map((unit) => {
      const hasTerminator = unit.endsWith("。");
      const body = hasTerminator ? unit.slice(0, -1) : unit;
      for (const rule of PATTERN3_REPLACEMENTS) {
        if (rule.fires(body, answerText)) {
          repaired.add(rule.code);
          // Keep any leading list marker / indentation of the
          // original unit; the replacement is a full sentence.
          const prefix = body.match(/^\s*(?:[-*・]\s*)?/)?.[0] ?? "";
          return `${prefix}${rule.sentence}${hasTerminator ? "。" : ""}`;
        }
      }
      return unit;
    }).join("");
  }).join("\n");
}

/**
 * Repairs the finally-close-unbound shape in one code block:
 * None-initialise each unbound closed name before its `try:` and
 * guard the close. Returns the block unchanged when the plain
 * statement shape is not found.
 */
function repairFinallyCloseUnbound(code: string): string {
  let lines = code.split("\n");
  // One name per pass; loop because a block may carry several
  // try/finally pairs. Bounded to keep the transform total.
  for (let pass = 0; pass < 8; pass++) {
    const indentOf = (line: string) => line.length - line.trimStart().length;
    let repairedThisPass = false;
    for (let i = 0; i < lines.length && !repairedThisPass; i++) {
      const tryHeader = lines[i].match(/^(\s*)try\s*:/);
      if (!tryHeader) continue;
      const indent = tryHeader[1];
      let finallyIndex = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === "") continue;
        if (indentOf(line) < indent.length) break;
        if (indentOf(line) === indent.length) {
          const trimmed = line.trim();
          if (/^finally\s*:/.test(trimmed)) {
            finallyIndex = j;
            break;
          }
          if (/^(except\b[^:]*|else)\s*:/.test(trimmed)) continue;
          break;
        }
      }
      if (finallyIndex < 0) continue;
      const before = assignedNamesBefore(lines, i);
      const inTry = assignedNamesBefore(lines.slice(i + 1, finallyIndex), finallyIndex - i - 1);
      for (let j = finallyIndex + 1; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === "") continue;
        if (indentOf(line) <= indent.length) break;
        const close = line.match(/^(\s*)(\w+)\.close\(\)\s*$/);
        if (!close) continue;
        const [, closeIndent, name] = close;
        if (before.has(name) || !inTry.has(name)) continue;
        const next = [...lines];
        next[j] = `${closeIndent}if ${name} is not None:\n${closeIndent}    ${name}.close()`;
        next.splice(i, 0, `${indent}${name} = None`);
        lines = next;
        repairedThisPass = true;
        break;
      }
    }
    if (!repairedThisPass) break;
  }
  return lines.join("\n");
}

const PATTERN23_CODES = new Set([
  "code-finally-close-unbound-risk",
  ...PATTERN3_REPLACEMENTS.map((rule) => rule.code),
]);

function pattern23Violations(answerText: string): string[] {
  return [
    ...checkOriginCodeAnswerClaims(answerText).violations,
    ...checkOriginCodeAnswerCodeShapes(answerText).violations,
  ].filter((code) => PATTERN23_CODES.has(code));
}

export function applyOriginCodePatternGate(answerText: string): OriginCodePatternGateResult {
  if (!answerText.includes("```")) {
    return { text: answerText, repaired: [], remaining: [] };
  }
  const before = pattern23Violations(answerText);
  if (before.length === 0) {
    return { text: answerText, repaired: [], remaining: [] };
  }
  const repaired = new Set<string>();
  // Split into fenced blocks and prose segments, preserving the
  // original text byte-for-byte outside repaired spans.
  const segments: string[] = [];
  let lastIndex = 0;
  for (const match of answerText.matchAll(FENCED_BLOCK)) {
    const start = match.index;
    if (start > lastIndex) {
      segments.push(repairPattern3Prose(answerText.slice(lastIndex, start), answerText, repaired));
    }
    const [whole, info, body] = match;
    if (info !== "self-report" && hasFinallyCloseUnboundRisk(body)) {
      const fixedBody = repairFinallyCloseUnbound(body);
      if (fixedBody !== body) repaired.add("code-finally-close-unbound-risk");
      segments.push(whole.replace(body, fixedBody));
    } else {
      segments.push(whole);
    }
    lastIndex = start + whole.length;
  }
  if (lastIndex < answerText.length) {
    segments.push(repairPattern3Prose(answerText.slice(lastIndex), answerText, repaired));
  }
  const text = segments.join("");
  const remaining = pattern23Violations(text);
  return {
    text,
    repaired: [...repaired].filter((code) => !remaining.includes(code)),
    remaining,
  };
}

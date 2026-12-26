/**
 * Review stage trace + outcome classification (2026-12-27, external
 * advice adoption, isolated/unwired).
 *
 * Purpose: locate where a review body becomes empty along
 * intake -> split -> unit -> aggregate -> respond -> display, under
 * one execution id, recording ONLY stage success, counts, body
 * length and finish reason. Code bodies and prompts are never
 * recorded: the sanitizer drops every other field, so a caller
 * cannot smuggle body text into the trace.
 *
 * Outcome is exactly one of findings / no-findings /
 * partially-unverified / failed. A whitespace-only body is a
 * failure, never a success; zero findings with any unverified
 * range is partially-unverified, never no-findings.
 */

export type OriginReviewStage =
  | "intake"
  | "split"
  | "unit"
  | "aggregate"
  | "respond"
  | "display";

export interface OriginReviewStageRecord {
  executionId: string;
  stage: OriginReviewStage;
  ok: boolean;
  /** Unit/chunk/finding count relevant to the stage. */
  count: number;
  /** Body length in characters; the body itself is never stored. */
  bodyLength: number;
  finishReason?: string;
  errorCode?: string;
}

const STAGES: ReadonlySet<string> = new Set([
  "intake",
  "split",
  "unit",
  "aggregate",
  "respond",
  "display",
]);

function safeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function safeCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, 64);
  return /^[A-Za-z0-9_.:-]+$/.test(trimmed) ? trimmed : undefined;
}

/** Whitelist-copy a stage record; any body/prompt field is dropped. */
export function sanitizeOriginReviewStageRecord(
  input: Record<string, unknown>,
): OriginReviewStageRecord | null {
  const executionId = safeCode(input.executionId);
  const stage = typeof input.stage === "string" ? input.stage : "";
  if (!executionId || !STAGES.has(stage)) return null;
  const record: OriginReviewStageRecord = {
    executionId,
    stage: stage as OriginReviewStage,
    ok: input.ok === true,
    count: safeCount(input.count),
    bodyLength: safeCount(input.bodyLength),
  };
  const finishReason = safeCode(input.finishReason);
  if (finishReason) record.finishReason = finishReason;
  const errorCode = safeCode(input.errorCode);
  if (errorCode) record.errorCode = errorCode;
  return record;
}

/**
 * First stage (in pipeline order) whose body became empty while a
 * previous stage still had one, or null when no such transition is
 * observed. This pinpoints the empty-body origin without bodies.
 */
export function findOriginReviewEmptyBodyStage(
  records: readonly OriginReviewStageRecord[],
): OriginReviewStage | null {
  const order: OriginReviewStage[] = [
    "intake",
    "split",
    "unit",
    "aggregate",
    "respond",
    "display",
  ];
  let sawBody = false;
  for (const stage of order) {
    const stageRecords = records.filter((r) => r.stage === stage);
    if (stageRecords.length === 0) continue;
    const maxBody = Math.max(...stageRecords.map((r) => r.bodyLength));
    if (maxBody > 0) sawBody = true;
    else if (sawBody) return stage;
  }
  return null;
}

export type OriginReviewOutcome =
  | "findings"
  | "no-findings"
  | "partially-unverified"
  | "failed";

export function classifyOriginReviewOutcome(input: {
  /** Final rendered body; whitespace-only counts as empty. */
  body: string;
  findingsCount: number;
  unverifiedRangeCount: number;
  /** True when no range could be reviewed at all. */
  nothingReviewed: boolean;
}): OriginReviewOutcome {
  if (input.nothingReviewed || input.body.trim().length === 0) {
    return "failed";
  }
  if (input.unverifiedRangeCount > 0) return "partially-unverified";
  return input.findingsCount > 0 ? "findings" : "no-findings";
}

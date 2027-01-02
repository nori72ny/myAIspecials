/**
 * Split-review executor + deterministic rendering (2026-12-26, external
 * advice adoption: code split + aggregation, complete/partial/failed
 * contract, no concealed empty body or unreviewed range, per-unit retry).
 *
 * Scope of this slice: pure orchestration over originSplitReviewPlanner
 * with an injected unit runner. No network, no production wiring, no
 * switch flipped; the caller that eventually supplies the runner must
 * route through the existing pre-egress sanitizer and the free,
 * no-retention route only (design §6). The single-batch findings-JSON
 * contract and its partial adoption (originReviewFindingsJson.ts) are
 * deliberately untouched: a one-function request such as E-05 splits
 * into one batch, gains nothing here, and stays on that path (gate
 * below refuses single-small-batch plans).
 *
 * Contract fixed here, by type and test:
 * - status is exactly complete / partial / failed, decided by the
 *   planner's aggregation; "complete" requires every planned chunk
 *   reviewed (see planner header).
 * - An empty unit body is a unit failure (EMPTY_BODY), never a silent
 *   zero-findings success. A non-JSON or contract-violating body fails
 *   that unit only; its whole range is disclosed as unreviewed.
 *   Unlike single-batch partial adoption, a violating split unit is
 *   discarded whole: the unit is small, its findings lack trustworthy
 *   locations, and disclosure + the remaining units carry the answer.
 * - Retry is per unit, at most once, and never for 429 / pool
 *   exhaustion / contract violation (design §4: do not burn the free
 *   pool twice). A 429 or pool-exhausted signal stops all not-yet-
 *   started units, which are disclosed as unreviewed, not sent.
 * - Batch-count and time budgets disclose the excess as unreviewed
 *   instead of silently truncating the review.
 * - Rendering (form A) is deterministic, never empty, states the
 *   status first, and lists every unreviewed range in plain language
 *   (internal reason codes never reach the screen).
 */

import {
  aggregateReviewResults,
  buildSplitReviewPlan,
  defaultEstimateTokens,
  validateBatchOutput,
} from "./originSplitReviewPlanner.js";
import type {
  AggregatedReviewResult,
  BatchExecutionOutcome,
  ReviewBatch,
  SplitReviewPlan,
} from "./originSplitReviewPlanner.js";

/** Budget constants fixed by E05_SPLIT_WIRING_DESIGN_2026-12-26.md §4. */
export const ORIGIN_SPLIT_REVIEW_BUDGET = {
  maxInputTokensPerBatch: 2_000,
  instructionTokenBudget: 450,
  framingTokensPerChunk: 60,
  maxOutputTokensPerBatch: 1_024,
  maxFindingsPerBatch: 5,
  maxBatchesPerRequest: 6,
  maxConcurrency: 2,
  /** Stop starting units this long after start; reserve the rest. */
  generationDeadlineMs: 105_000,
  minBatchTimeoutMs: 12_000,
  maxBatchTimeoutMs: 35_000,
  /** Estimator safety factor applied when planning. */
  tokenSafetyFactor: 1.25,
  /** Gate: split only above this estimated code size (or 2+ batches). */
  gateCodeTokens: 1_400,
  /** Free-pool stop line for the pre-flight estimate (Neurons/day). */
  neuronStopLinePerDay: 8_000,
} as const;

/**
 * Minimal per-unit instruction. Kept inside the 450-token budget by
 * test; the dense single-batch rulebook is not reused per batch.
 */
export const ORIGIN_SPLIT_REVIEW_INSTRUCTION = [
  "You review ONLY the code range below. Reply with ONE JSON object only, first character {. No prose, no code fence.",
  'Schema: {"findings":[{"location":{"startLine":number,"endLine":number,"symbol":string},"kind":string,"severity":"critical|high|medium|low","evidence":string,"message":string}]}',
  "- At most 5 findings, most consequential first. Line numbers are the original L-numbers shown; never cite lines outside this range.",
  "- Report only problems this code actually has, each traceable to a line; evidence quotes or paraphrases that line. No generic checklist padding.",
  "- If this range has no problem, return {\"findings\":[]}. Never invent behavior, execution results, or facts. Never expose credentials.",
].join("\n");

export function estimateOriginSplitReviewTokens(text: string): number {
  return Math.ceil(
    defaultEstimateTokens(text) * ORIGIN_SPLIT_REVIEW_BUDGET.tokenSafetyFactor,
  );
}

/** Plan with the §4 budgets; instruction size is measured, not assumed. */
export function buildOriginSplitReviewPlan(code: string): SplitReviewPlan {
  return buildSplitReviewPlan(code, {
    maxInputTokens: ORIGIN_SPLIT_REVIEW_BUDGET.maxInputTokensPerBatch,
    instructionTokens: estimateOriginSplitReviewTokens(
      ORIGIN_SPLIT_REVIEW_INSTRUCTION,
    ),
    framingTokensPerChunk: ORIGIN_SPLIT_REVIEW_BUDGET.framingTokensPerChunk,
    maxFindingsPerBatch: ORIGIN_SPLIT_REVIEW_BUDGET.maxFindingsPerBatch,
    tokenEstimator: estimateOriginSplitReviewTokens,
  });
}

/**
 * Worst-case free-pool estimate for a plan (design §4 rates: input
 * 9,091 / output 27,273 Neurons per 1M tokens). Planning aid only;
 * the caller compares it with the day ledger before starting.
 */
export function estimateOriginSplitReviewWorstCaseNeurons(
  plan: SplitReviewPlan,
): number {
  const batches = Math.min(
    plan.batches.length,
    ORIGIN_SPLIT_REVIEW_BUDGET.maxBatchesPerRequest,
  );
  const perBatch =
    (ORIGIN_SPLIT_REVIEW_BUDGET.maxInputTokensPerBatch * 9_091) / 1_000_000 +
    (ORIGIN_SPLIT_REVIEW_BUDGET.maxOutputTokensPerBatch * 27_273) / 1_000_000;
  return Math.ceil(batches * perBatch);
}

export type OriginSplitReviewGateReason =
  | "split"
  | "disabled"
  | "not-review-classification"
  | "no-code"
  | "single-small-batch"
  | "plan-not-viable";

export interface OriginSplitReviewGateDecision {
  useSplit: boolean;
  reason: OriginSplitReviewGateReason;
}

/**
 * Gate (design §3): split only when explicitly enabled, the request is
 * review/security with extractable code, and the plan actually splits
 * (2+ batches) or the code is large. Everything else stays on the
 * existing single-shot path unchanged.
 */
export function decideOriginSplitReview(input: {
  enabled: boolean;
  classification: string;
  code: string;
  plan: SplitReviewPlan;
}): OriginSplitReviewGateDecision {
  if (!input.enabled) return { useSplit: false, reason: "disabled" };
  if (input.classification !== "review" && input.classification !== "security") {
    return { useSplit: false, reason: "not-review-classification" };
  }
  if (!input.code.trim()) return { useSplit: false, reason: "no-code" };
  if (input.plan.batches.length === 0 || input.plan.errors.length > 0) {
    return { useSplit: false, reason: "plan-not-viable" };
  }
  const codeTokens = estimateOriginSplitReviewTokens(input.code);
  if (
    input.plan.batches.length < 2 &&
    codeTokens <= ORIGIN_SPLIT_REVIEW_BUDGET.gateCodeTokens
  ) {
    return { useSplit: false, reason: "single-small-batch" };
  }
  return { useSplit: true, reason: "split" };
}

/** Prompt for one unit: instruction + its chunks with original L-numbers. */
export function buildOriginSplitReviewBatchPrompt(batch: ReviewBatch): string {
  const sections = batch.chunks.map((chunk) => {
    const numbered = chunk.code
      .split("\n")
      .map((line, index) => `L${chunk.startLine + index}: ${line}`)
      .join("\n");
    return [
      `Range: ${chunk.name} (L${chunk.startLine}-L${chunk.endLine}). Review only this range.`,
      numbered,
    ].join("\n");
  });
  return [ORIGIN_SPLIT_REVIEW_INSTRUCTION, "", ...sections].join("\n");
}

/**
 * One unit attempt as reported by the injected runner. The runner owns
 * transport and must enforce timeoutMs; this module owns the contract
 * over whatever comes back. Bodies are never logged or retained here
 * beyond parsing.
 */
export type OriginSplitReviewUnitResult =
  | { kind: "body"; body: string }
  | { kind: "error"; errorCode: string; retryable?: boolean };

export type OriginSplitReviewUnitRunner = (
  batch: ReviewBatch,
  attempt: number,
  timeoutMs: number,
) => Promise<OriginSplitReviewUnitResult>;

export interface OriginSplitReviewUnitRecord {
  batchId: string;
  attempts: number;
  /** Final failure code, absent when the unit succeeded. */
  finalErrorCode?: string;
}

export interface OriginSplitReviewRunResult {
  aggregate: AggregatedReviewResult;
  units: OriginSplitReviewUnitRecord[];
}

const NO_RETRY_ERROR_CODES = new Set([
  "RATE_LIMITED",
  "POOL_EXHAUSTED",
  "CONTRACT_VIOLATION",
]);
const STOP_ALL_ERROR_CODES = new Set(["RATE_LIMITED", "POOL_EXHAUSTED"]);

function isRateLimitSignal(errorCode: string): boolean {
  return (
    STOP_ALL_ERROR_CODES.has(errorCode) ||
    errorCode === "429" ||
    errorCode.includes("3036") ||
    errorCode.includes("4006")
  );
}

type ParsedUnit =
  | { ok: true; output: unknown }
  | { ok: false; errorCode: string; retryable: boolean };

function parseUnitBody(batchId: string, body: string, maxFindings: number): ParsedUnit {
  let text = body.trim();
  if (!text) return { ok: false, errorCode: "EMPTY_BODY", retryable: true };
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    if (!text) return { ok: false, errorCode: "EMPTY_BODY", retryable: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, errorCode: "CONTRACT_VIOLATION", retryable: false };
  }
  const validation = validateBatchOutput(batchId, parsed, maxFindings);
  if (!validation.valid) {
    return { ok: false, errorCode: "CONTRACT_VIOLATION", retryable: false };
  }
  return { ok: true, output: parsed };
}

/**
 * Runs a plan unit by unit (concurrency 2, plan order preserved in
 * the aggregation) and aggregates. Every planned batch yields exactly
 * one outcome — sent, budget-refused, or stop-refused — so no range
 * can vanish between planning and aggregation.
 */
export async function runOriginSplitReview(
  plan: SplitReviewPlan,
  runner: OriginSplitReviewUnitRunner,
  options: { now?: () => number; startedAtMs?: number } = {},
): Promise<OriginSplitReviewRunResult> {
  const now = options.now ?? Date.now;
  const startedAtMs = options.startedAtMs ?? now();
  const deadlineMs = startedAtMs + ORIGIN_SPLIT_REVIEW_BUDGET.generationDeadlineMs;
  const outcomes: (BatchExecutionOutcome | undefined)[] = plan.batches.map(
    () => undefined,
  );
  const units: OriginSplitReviewUnitRecord[] = plan.batches.map((batch) => ({
    batchId: batch.id,
    attempts: 0,
  }));
  let stopped = false;
  let nextIndex = 0;

  const refuse = (index: number, errorCode: string, message: string): void => {
    const batch = plan.batches[index]!;
    outcomes[index] = {
      batchId: batch.id,
      status: "failed",
      errorCode,
      errorMessage: message,
    };
    units[index]!.finalErrorCode = errorCode;
  };

  const runUnit = async (index: number): Promise<void> => {
    const batch = plan.batches[index]!;
    if (index >= ORIGIN_SPLIT_REVIEW_BUDGET.maxBatchesPerRequest) {
      refuse(index, "BATCH_LIMIT_EXCEEDED", "batch limit exceeded; not sent");
      return;
    }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (stopped) {
        refuse(index, "RATE_LIMITED", "stopped after rate-limit signal; not sent");
        return;
      }
      const remainingMs = deadlineMs - now();
      const remainingUnits = plan.batches.length - index;
      const timeoutMs = Math.min(
        ORIGIN_SPLIT_REVIEW_BUDGET.maxBatchTimeoutMs,
        Math.floor(remainingMs / Math.max(1, remainingUnits)),
      );
      if (timeoutMs < ORIGIN_SPLIT_REVIEW_BUDGET.minBatchTimeoutMs) {
        refuse(index, "TIME_BUDGET_EXHAUSTED", "time budget exhausted; not sent");
        return;
      }
      units[index]!.attempts = attempt;
      let result: OriginSplitReviewUnitResult;
      try {
        result = await runner(batch, attempt, timeoutMs);
      } catch {
        result = { kind: "error", errorCode: "RUNNER_EXCEPTION", retryable: true };
      }
      if (result.kind === "body") {
        const parsed = parseUnitBody(
          batch.id,
          result.body,
          plan.config.maxFindingsPerBatch,
        );
        if (parsed.ok === false) {
          if (parsed.retryable && attempt === 1) continue;
          refuse(index, parsed.errorCode, `unit failed: ${parsed.errorCode}`);
          return;
        }
        outcomes[index] = { batchId: batch.id, status: "ok", output: parsed.output };
        return;
      }
      const errorCode = isRateLimitSignal(result.errorCode)
        ? result.errorCode === "POOL_EXHAUSTED" || result.errorCode.includes("3036") || result.errorCode.includes("4006")
          ? "POOL_EXHAUSTED"
          : "RATE_LIMITED"
        : result.errorCode;
      if (STOP_ALL_ERROR_CODES.has(errorCode)) stopped = true;
      const retryable =
        result.retryable !== false && !NO_RETRY_ERROR_CODES.has(errorCode);
      if (retryable && attempt === 1 && !stopped) continue;
      refuse(index, errorCode, `unit failed: ${errorCode}`);
      return;
    }
  };

  const workers = Array.from(
    {
      length: Math.min(
        ORIGIN_SPLIT_REVIEW_BUDGET.maxConcurrency,
        plan.batches.length,
      ),
    },
    async () => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= plan.batches.length) return;
        await runUnit(index);
      }
    },
  );
  await Promise.all(workers);

  const finalOutcomes = outcomes.map((outcome, index) =>
    outcome ??
    ({
      batchId: plan.batches[index]!.id,
      status: "failed",
      errorCode: "MISSING_BATCH_RESULT",
      errorMessage: "unit produced no outcome",
    } as BatchExecutionOutcome),
  );
  return { aggregate: aggregateReviewResults(plan, finalOutcomes), units };
}

const PLAIN_REASON: Record<string, string> = {
  BATCH_LIMIT_EXCEEDED:
    "一度に確認できる範囲を超えたため、まだ確認できていません。コードを分けて送ると確認できます。",
  TIME_BUDGET_EXHAUSTED: "時間の上限に達したため、まだ確認できていません。",
  RATE_LIMITED: "利用枠の制限にかかったため、まだ確認できていません。",
  POOL_EXHAUSTED: "本日の無料枠を使い切ったため、まだ確認できていません。",
  EMPTY_BODY: "回答が空だったため、確認できていません。",
  CONTRACT_VIOLATION: "回答の形式が合わなかったため、確認できていません。",
  CHUNK_EXCEEDS_BUDGET:
    "この範囲が大きすぎて一度に確認できないため、まだ確認できていません。分けて送ると確認できます。",
  INSTRUCTION_EXCEEDS_BUDGET: "確認の準備が整わなかったため、確認できていません。",
  MISSING_BATCH_RESULT: "結果が得られなかったため、確認できていません。",
};

/**
 * Deterministic form-A rendering. Status first; complete is claimed
 * only for a complete aggregation; every unreviewed range is listed;
 * zero findings under partial/failed never reads as "no problems".
 */
export function renderOriginSplitReview(
  aggregate: AggregatedReviewResult,
): string {
  const lines: string[] = [];
  if (aggregate.status === "complete") {
    lines.push(
      `レビュー完了：全範囲（${aggregate.totalChunkCount}断片）を確認しました。`,
    );
  } else if (aggregate.status === "partial") {
    lines.push(
      `部分レビュー：${aggregate.reviewedChunkCount}/${aggregate.totalChunkCount}断片を確認しました。未確認の範囲があります（下記）。`,
    );
  } else {
    lines.push("レビュー失敗：確認できた範囲はありません。");
  }
  lines.push("");
  if (aggregate.findings.length === 0) {
    lines.push(
      aggregate.status === "complete"
        ? "対象範囲に指摘はありません。"
        : "確認できた範囲では指摘は見つかりませんでしたが、未確認範囲があるため「問題なし」とは言えません。",
    );
  } else {
    for (const finding of aggregate.findings) {
      const symbol = finding.location.symbol
        ? `（${finding.location.symbol}）`
        : "";
      lines.push(
        `- [${finding.severity}] L${finding.location.startLine}-L${finding.location.endLine}${symbol} ${finding.kind}: ${finding.evidence}`,
      );
      if (finding.message) lines.push(`  - ${finding.message}`);
    }
  }
  if (aggregate.unreviewedRanges.length > 0) {
    lines.push("", "未確認の範囲:");
    for (const range of aggregate.unreviewedRanges) {
      const reason =
        PLAIN_REASON[range.reasonCode] ?? "まだ確認できていません。";
      lines.push(
        `- ${range.name}（L${range.startLine}-L${range.endLine}）: ${reason}`,
      );
    }
  }
  return lines.join("\n");
}

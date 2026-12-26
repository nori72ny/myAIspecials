/**
 * Split-review wiring adapter (2026-12-26, isolated proposal against
 * main 8fa12c80; parent 009b4c98 + JARVIS-only delta, no legacy overlap).
 *
 * This module is the ONLY new surface the chat router would call.
 * It changes no existing file by itself: the proposed router hook is
 * one guarded branch before the single-shot execute() (see record
 * CODE_SPLIT_WIRING_DIFF_2026-12-26.md). Default mode is OFF, so an
 * unconfigured deployment is byte-identical to today.
 *
 * Boundaries kept here:
 * - Only review/security classification with fenced code can split.
 *   Unfenced text is never guessed into code (fail closed to the
 *   existing single-shot path, which also keeps E-05 on findings
 *   JSON + partial adoption).
 * - The unit runner is injected. The production runner must be the
 *   Cloudflare free/no-retention executor only, through its existing
 *   pre-egress sanitizer; this adapter never sends anything itself
 *   and never logs code or finding bodies.
 * - Neuron pre-flight: if the day estimate plus this plan's worst
 *   case crosses the stop line, splitting does not start and the
 *   caller falls back unchanged (reason recorded, nothing hidden).
 * - shadow mode decides and reports the decision only; it must not
 *   call the runner (no extra generation, no quota burn).
 */

import {
  buildOriginSplitReviewBatchPrompt,
  buildOriginSplitReviewPlan,
  decideOriginSplitReview,
  estimateOriginSplitReviewWorstCaseNeurons,
  ORIGIN_SPLIT_REVIEW_BUDGET,
  renderOriginSplitReview,
  runOriginSplitReview,
} from "./originSplitReview.js";
import type {
  OriginSplitReviewGateReason,
  OriginSplitReviewUnitRecord,
  OriginSplitReviewUnitResult,
} from "./originSplitReview.js";

export type OriginSplitReviewMode = "off" | "shadow" | "enforce";

/** Exact-match switch; anything else (including unset) is OFF. */
export function resolveOriginSplitReviewMode(
  env: Record<string, string | undefined>,
): OriginSplitReviewMode {
  const raw = env.ORIGIN_SPLIT_REVIEW_MODE;
  return raw === "shadow" || raw === "enforce" ? raw : "off";
}

/**
 * Extracts fenced code blocks from the user message, concatenated in
 * order. Returns "" when there is no fenced block: the split path
 * must not guess where prose ends and code begins.
 */
export function extractOriginSplitReviewCode(message: string): string {
  const blocks: string[] = [];
  const fence = /```[^\n`]*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(message)) !== null) {
    if (match[1].trim()) blocks.push(match[1].replace(/\n$/, ""));
  }
  return blocks.join("\n\n");
}

export type OriginSplitReviewWiringReason =
  | OriginSplitReviewGateReason
  | "neuron-stop-line"
  | "shadow-only";

export interface OriginSplitReviewWiringDecision {
  useSplit: boolean;
  reason: OriginSplitReviewWiringReason;
  batchCount: number;
  worstCaseNeurons: number;
}

/**
 * Pure decision: mode + classification + code + neuron pre-flight.
 * `dayNeuronEstimate` is the caller's ledger lower bound; unknown
 * (undefined) is treated as already at the stop line (fail closed),
 * because starting up to 6 sends on an unknown balance is exactly
 * how the free pool gets burned silently.
 */
export function decideOriginSplitReviewWiring(input: {
  mode: OriginSplitReviewMode;
  classification: string;
  message: string;
  dayNeuronEstimate?: number;
}): OriginSplitReviewWiringDecision {
  const code = extractOriginSplitReviewCode(input.message);
  const plan = buildOriginSplitReviewPlan(code);
  const worstCaseNeurons = estimateOriginSplitReviewWorstCaseNeurons(plan);
  const base = { batchCount: plan.batches.length, worstCaseNeurons };
  if (input.mode === "off") {
    return { useSplit: false, reason: "disabled", ...base };
  }
  const gate = decideOriginSplitReview({
    enabled: true,
    classification: input.classification,
    code,
    plan,
  });
  if (!gate.useSplit) return { useSplit: false, reason: gate.reason, ...base };
  const day = input.dayNeuronEstimate;
  if (
    typeof day !== "number"
    || !Number.isFinite(day)
    || day + worstCaseNeurons > ORIGIN_SPLIT_REVIEW_BUDGET.neuronStopLinePerDay
  ) {
    return { useSplit: false, reason: "neuron-stop-line", ...base };
  }
  if (input.mode === "shadow") {
    return { useSplit: false, reason: "shadow-only", ...base };
  }
  return { useSplit: true, reason: "split", ...base };
}

/**
 * Production runner shape. `prompt` already carries the minimal unit
 * instruction and original L-numbers; the runner owns transport,
 * timeout, sanitization and the free-route proof, and must map a
 * 429 / pool-exhausted upstream to errorCode "429" (or a code
 * containing 3036/4006) so the executor stops unstarted units.
 */
export type OriginSplitReviewPromptRunner = (
  prompt: string,
  timeoutMs: number,
) => Promise<OriginSplitReviewUnitResult>;

export interface OriginSplitReviewWiringResult {
  decision: OriginSplitReviewWiringDecision;
  /** Rendered form-A text; present only when the split path ran. */
  text?: string;
  status?: "complete" | "partial" | "failed";
  units?: OriginSplitReviewUnitRecord[];
}

/**
 * Runs the split path when the decision allows it; otherwise returns
 * the decision alone and the caller proceeds with the existing
 * single-shot path unchanged. A throwing runner is a unit failure,
 * never an exception escaping into the chat path.
 */
export async function tryOriginSplitReview(input: {
  mode: OriginSplitReviewMode;
  classification: string;
  message: string;
  dayNeuronEstimate?: number;
  runner: OriginSplitReviewPromptRunner;
  now?: () => number;
}): Promise<OriginSplitReviewWiringResult> {
  const decision = decideOriginSplitReviewWiring(input);
  if (!decision.useSplit) return { decision };
  const code = extractOriginSplitReviewCode(input.message);
  const plan = buildOriginSplitReviewPlan(code);
  const run = await runOriginSplitReview(
    plan,
    async (batch, _attempt, timeoutMs) => {
      try {
        return await input.runner(
          buildOriginSplitReviewBatchPrompt(batch),
          timeoutMs,
        );
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        return {
          kind: "error" as const,
          errorCode: typeof code === "string" && code ? code : "RUNNER_ERROR",
          retryable: false,
        };
      }
    },
    { now: input.now },
  );
  return {
    decision,
    text: renderOriginSplitReview(run.aggregate),
    status: run.aggregate.status,
    units: run.units,
  };
}

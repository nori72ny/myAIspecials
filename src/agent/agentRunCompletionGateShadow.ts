import {
  evaluateAgentRunCompletionGate,
  type AgentRunCompletionBlocker,
  type AgentRunCompletionVerdict,
  type AgentRunEfficiencySummary,
  type AgentTrajectoryMatch,
} from './agentRunCompletionGate.js';
import type { AgentRunPlanStep, AgentRunStepState } from './agentRunRecord.js';

/**
 * Shadow-mode adapter for the deterministic completion gate
 * (2026-12-31 level-up, isolated slice — not yet wired).
 *
 * Purpose: before the gate is ever allowed to BLOCK a completion
 * mark, run it in shadow at the exact point where the advancer is
 * about to call `runStore.finish(runId, driverId, 'completed')`
 * (agentRunAdvancer.ts, end of the advance) and record only its
 * verdict. Real runs then prove (or refute) the gate's premises —
 * above all `STEP_COMPLETED_WITHOUT_ATTEMPT` ("an executed step
 * always carries attempts >= 1"), which was derived from reading
 * the code, not from production records. A shadow record with
 * `wouldHaveBlocked: true` on a run that completed fine is a false
 * positive to diagnose BEFORE enforcement, not after.
 *
 * Hard rules of shadow mode:
 * - Behavior never changes. The caller must not branch on the
 *   return value; completion proceeds exactly as today.
 * - Fail-closed switch: only the exact env value `'true'` (the
 *   same convention as `agentStepArtifactsEnabled` /
 *   `agentRateLimitHoldEnabled` in agentRunRecord.ts) or an
 *   explicit boolean `true` enables observation. Unknown values
 *   ('TRUE', '1', 'yes', 1, undefined, ...) stay OFF.
 * - Observation can never break the run: gate evaluation errors
 *   and sink errors (sync throw or async rejection) are swallowed
 *   and surfaced only inside the shadow record itself.
 * - The record carries counts and reason codes only — no goal, no
 *   plan params, no artifact bodies, no run id. Nothing personal
 *   or secret can leak through it, whichever sink the caller uses.
 * - No I/O of its own: the caller supplies the sink (log line,
 *   diagnostics store, measurement collector). No model calls, $0.
 */

export const ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED_ENV =
  'ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED' as const;

/** Exact-'true' switch, fail-closed on every other value. */
export function agentCompletionGateShadowEnabled(
  env: Record<string, string | undefined>,
): boolean {
  return env[ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED_ENV] === 'true';
}

export type AgentRunCompletionGateShadowRecord = {
  kind: 'agent_completion_gate_shadow';
  version: 1;
  /** Epoch ms from the injected clock, or null if it misbehaved. */
  evaluatedAt: number | null;
  verdict: AgentRunCompletionVerdict;
  canMarkCompleted: boolean;
  /** True when enforcement WOULD have stopped this completion mark.
   * In shadow mode nothing was stopped; this is the false-positive
   * signal to review before any enforcement wiring. */
  wouldHaveBlocked: boolean;
  blockers: AgentRunCompletionBlocker[];
  /** Deduplicated blocker codes, for cheap aggregation. */
  blockerCodes: string[];
  remainingStepIndexes: number[];
  counts: {
    planned: number;
    completed: number;
    queued: number;
    running: number;
    failed: number;
    blocked: number;
  };
  trajectory: AgentTrajectoryMatch | null;
  efficiency: AgentRunEfficiencySummary | null;
  /** Set only when shadow evaluation itself failed; the run was
   * unaffected either way. */
  shadowErrorCode?: 'SHADOW_EVALUATION_FAILED';
};

export type AgentRunCompletionGateShadowSink = (
  record: AgentRunCompletionGateShadowRecord,
) => void | Promise<void>;

export type AgentRunCompletionGateShadowInput = {
  plan: readonly AgentRunPlanStep[] | null;
  stepsState: readonly AgentRunStepState[];
  /** Actual dispatch order, when the caller has it (see the gate). */
  executedToolNames?: readonly string[];
  /** Only boolean `true` enables; anything else is OFF. */
  enabled: unknown;
  sink?: AgentRunCompletionGateShadowSink;
  /** Injectable clock for tests; defaults to Date.now. */
  now?: () => number;
};

function safeNow(now: (() => number) | undefined): number | null {
  try {
    const value = (now ?? Date.now)();
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Evaluate the completion gate in shadow and hand the record to
 * the sink. Returns the record, or null when shadow mode is off.
 * Never throws; never mutates its inputs; the caller must ignore
 * the result for control flow (record-only by contract).
 */
export function observeAgentRunCompletionGateShadow(
  input: AgentRunCompletionGateShadowInput,
): AgentRunCompletionGateShadowRecord | null {
  if (input.enabled !== true) return null;

  let record: AgentRunCompletionGateShadowRecord;
  try {
    const result = evaluateAgentRunCompletionGate({
      plan: input.plan,
      stepsState: input.stepsState,
      ...(input.executedToolNames ? { executedToolNames: input.executedToolNames } : {}),
    });
    record = {
      kind: 'agent_completion_gate_shadow',
      version: 1,
      evaluatedAt: safeNow(input.now),
      verdict: result.verdict,
      canMarkCompleted: result.canMarkCompleted,
      wouldHaveBlocked: !result.canMarkCompleted,
      blockers: result.blockers,
      blockerCodes: [...new Set(result.blockers.map((blocker) => blocker.code))],
      remainingStepIndexes: result.remainingStepIndexes,
      counts: result.counts,
      trajectory: result.trajectory,
      efficiency: result.efficiency,
    };
  } catch {
    // Malformed runtime input (e.g. a legacy record shape the gate
    // cannot read) must not disturb completion. Report it as an
    // invalid shadow verdict with its own code, distinct from any
    // gate blocker, so aggregation never confuses the two.
    record = {
      kind: 'agent_completion_gate_shadow',
      version: 1,
      evaluatedAt: safeNow(input.now),
      verdict: 'invalid',
      canMarkCompleted: false,
      wouldHaveBlocked: true,
      blockers: [],
      blockerCodes: ['SHADOW_EVALUATION_FAILED'],
      remainingStepIndexes: [],
      counts: { planned: 0, completed: 0, queued: 0, running: 0, failed: 0, blocked: 0 },
      trajectory: null,
      efficiency: null,
      shadowErrorCode: 'SHADOW_EVALUATION_FAILED',
    };
  }

  if (input.sink) {
    try {
      const maybePromise = input.sink(record);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        // Fire-and-forget: a slow or failing sink must neither delay
        // nor fail the completion mark it merely observes.
        maybePromise.catch(() => undefined);
      }
    } catch {
      // Swallowed by design (see header). The record is still
      // returned so a caller-side collector can keep it.
    }
  }
  return record;
}

/** Env-switch convenience wrapper for the advancer call site. */
export function observeAgentRunCompletionGateShadowFromEnv(
  env: Record<string, string | undefined>,
  input: Omit<AgentRunCompletionGateShadowInput, 'enabled'>,
): AgentRunCompletionGateShadowRecord | null {
  return observeAgentRunCompletionGateShadow({
    ...input,
    enabled: agentCompletionGateShadowEnabled(env),
  });
}

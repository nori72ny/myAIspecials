/**
 * Enforcement decision for the deterministic completion gate
 * (2027-01-02, isolated slice — wiring patch alongside, not applied
 * to production by this slice).
 *
 * Shadow mode (agentRunCompletionGateShadow.ts) only observes.
 * This module is the separate, independently switched decision
 * that actually stops a completion mark when the gate verdict is
 * `incomplete` or `invalid`. The advancer wiring evaluates the
 * gate at the exact point where it is about to call
 * `runStore.finish(runId, driverId, 'completed')` and, on a block
 * decision, finishes the run as `failed` with the decision's
 * error code instead — the same terminal shape the advancer
 * already uses when completion verification fails
 * (`failRun('COMPLETION_VERIFICATION_FAILED')`) and when the plan
 * snapshot is missing (`AGENT_RUN_PLAN_MISSING`).
 *
 * Why `failed`, not `held` or `progress` (existing state machine):
 * - `progress` (stay `running`) at the completion point loops:
 *   the step loop has already exited, so the next advance reaches
 *   the same gate with the same state and blocks again forever.
 * - `held` resumes only through re-plan + fresh approval
 *   (held -> awaiting_approval; there is no held -> queued edge).
 *   Re-planning a run whose steps already completed risks
 *   re-dispatching completed write steps, and no existing hold
 *   reason describes "completion evidence inconsistent"
 *   (quota/rate-limit/dependency/user-pause are all waits for an
 *   external condition; nothing external will fix this record).
 * - `failed` is terminal, preserves stepsState and the dispatch
 *   log for diagnosis, never re-executes anything, and matches
 *   the completion-verification precedent. Rolling back is
 *   removing the env switch, which affects future runs; a run
 *   already failed by the gate stays failed and diagnosable
 *   rather than being silently resurrected.
 *
 * Hard rules:
 * - Independent switch: only the exact env value `'true'` (or an
 *   explicit boolean `true` from injected deps) enables
 *   enforcement. Unknown values ('TRUE', '1', 'yes', 1,
 *   undefined, ...) stay OFF — fail-closed on the switch itself,
 *   so a typo can never turn enforcement on. The shadow switch
 *   neither enables nor is required by this one; the wiring
 *   records dispatch evidence when either switch is on, so
 *   enforce-only operation still supplies the trajectory.
 * - OFF is behavior-identical: the evaluator is not even called
 *   and the sink is never touched.
 * - No silent failure: every block carries a stable error code
 *   for the advancer outcome and a structured record (verdict,
 *   blocker codes, counts only — no goal, no params, no artifact
 *   bodies, no run id) for the sink. A throwing sink never
 *   un-blocks a completion and never crashes the advance; the
 *   outcome error code still records why.
 * - Fail closed on the gate itself: an evaluator exception, an
 *   unknown verdict, or an internally inconsistent result
 *   (canMarkCompleted without verdict 'complete', or blockers
 *   present on a 'complete' verdict) blocks completion. Shadow
 *   mode swallows evaluation errors because it only observes;
 *   enforcement must not.
 * - Pure decision, no I/O of its own: the caller supplies the
 *   evaluator (evaluateAgentRunCompletionGate bound to plan /
 *   stepsState / executedToolNames) and the sink. No model
 *   calls, $0. Structural result type: the gate's result object
 *   satisfies it without this module importing the gate, which
 *   keeps the decision testable in isolation.
 */

export const ORIGIN_AGENT_COMPLETION_GATE_ENFORCE_ENABLED_ENV =
  'ORIGIN_AGENT_COMPLETION_GATE_ENFORCE_ENABLED' as const;

/** Exact-'true' switch, fail-closed on every other value. */
export function agentCompletionGateEnforceEnabled(
  env: Record<string, string | undefined>,
): boolean {
  return env[ORIGIN_AGENT_COMPLETION_GATE_ENFORCE_ENABLED_ENV] === 'true';
}

export type CompletionGateEnforceErrorCode =
  | 'AGENT_COMPLETION_GATE_INCOMPLETE'
  | 'AGENT_COMPLETION_GATE_INVALID'
  | 'AGENT_COMPLETION_GATE_EVALUATION_FAILED';

/** Structural subset of AgentRunCompletionGateResult the decision
 * reads. Extra fields on the real result are ignored. */
export type CompletionGateResultLike = {
  verdict: string;
  canMarkCompleted: boolean;
  blockers: readonly { code: string; stepIndex?: number }[];
  remainingStepIndexes: readonly number[];
  counts: {
    planned: number;
    completed: number;
    queued: number;
    running: number;
    failed: number;
    blocked: number;
  };
};

export type AgentRunCompletionGateEnforceRecord = {
  kind: 'agent_completion_gate_enforce_blocked';
  version: 1;
  /** Epoch ms from the injected clock, or null if it misbehaved. */
  evaluatedAt: number | null;
  verdict: 'incomplete' | 'invalid';
  errorCode: CompletionGateEnforceErrorCode;
  /** Blocker codes with plan indexes only; nothing else crosses. */
  blockers: { code: string; stepIndex?: number }[];
  /** Deduplicated blocker codes, for cheap aggregation. */
  blockerCodes: string[];
  remainingStepIndexes: number[];
  counts: CompletionGateResultLike['counts'];
};

export type AgentRunCompletionGateEnforceSink = (
  record: AgentRunCompletionGateEnforceRecord,
) => void | Promise<void>;

export type CompletionGateEnforceDecision =
  | { action: 'allow'; enforced: boolean }
  | {
      action: 'block';
      enforced: true;
      errorCode: CompletionGateEnforceErrorCode;
      record: AgentRunCompletionGateEnforceRecord;
    };

export type CompletionGateEnforceInput = {
  /** Only boolean `true` enables; anything else is OFF. */
  enabled: unknown;
  /** Bound gate evaluation; called only when enforcement is on. */
  evaluate: () => CompletionGateResultLike;
  sink?: AgentRunCompletionGateEnforceSink;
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

function safeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function safeCounts(counts: CompletionGateResultLike['counts'] | undefined): CompletionGateResultLike['counts'] {
  return {
    planned: safeCount(counts?.planned),
    completed: safeCount(counts?.completed),
    queued: safeCount(counts?.queued),
    running: safeCount(counts?.running),
    failed: safeCount(counts?.failed),
    blocked: safeCount(counts?.blocked),
  };
}

const BLOCKER_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Copy only closed-shape code + integer index; a malformed entry
 * contributes a fixed placeholder code, never free text. */
function safeBlockers(
  blockers: CompletionGateResultLike['blockers'] | undefined,
): { code: string; stepIndex?: number }[] {
  if (!Array.isArray(blockers)) return [];
  return blockers.map((blocker) => {
    const code = blocker && typeof blocker.code === 'string' && BLOCKER_CODE_PATTERN.test(blocker.code)
      ? blocker.code
      : 'COMPLETION_GATE_BLOCKER_MALFORMED';
    return typeof blocker?.stepIndex === 'number'
      && Number.isInteger(blocker.stepIndex)
      && blocker.stepIndex >= 0
      ? { code, stepIndex: blocker.stepIndex }
      : { code };
  });
}

function safeIndexes(indexes: readonly number[] | undefined): number[] {
  if (!Array.isArray(indexes)) return [];
  return indexes.filter(
    (index) => typeof index === 'number' && Number.isInteger(index) && index >= 0,
  );
}

/**
 * Decide whether the completion mark may proceed. Never throws,
 * never mutates its inputs. When enforcement is off the evaluator
 * is not called at all, so the caller's advance is unchanged.
 */
export function decideCompletionGateEnforce(
  input: CompletionGateEnforceInput,
): CompletionGateEnforceDecision {
  if (input.enabled !== true) return { action: 'allow', enforced: false };

  const block = (
    verdict: 'incomplete' | 'invalid',
    errorCode: CompletionGateEnforceErrorCode,
    result: CompletionGateResultLike | null,
    fallbackBlockerCode: string,
  ): CompletionGateEnforceDecision => {
    const blockers = result ? safeBlockers(result.blockers) : [];
    if (blockers.length === 0) blockers.push({ code: fallbackBlockerCode });
    const record: AgentRunCompletionGateEnforceRecord = {
      kind: 'agent_completion_gate_enforce_blocked',
      version: 1,
      evaluatedAt: safeNow(input.now),
      verdict,
      errorCode,
      blockers,
      blockerCodes: [...new Set(blockers.map((blocker) => blocker.code))],
      remainingStepIndexes: result ? safeIndexes(result.remainingStepIndexes) : [],
      counts: safeCounts(result?.counts),
    };
    if (input.sink) {
      try {
        const maybePromise = input.sink(record);
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => undefined);
        }
      } catch {
        // The block stands; the outcome error code is the record
        // of last resort. A broken log sink must neither allow
        // the completion nor crash the advance.
      }
    }
    return { action: 'block', enforced: true, errorCode, record };
  };

  let result: CompletionGateResultLike;
  try {
    result = input.evaluate();
  } catch {
    return block('invalid', 'AGENT_COMPLETION_GATE_EVALUATION_FAILED', null,
      'COMPLETION_GATE_EVALUATION_FAILED');
  }

  if (!result || typeof result !== 'object') {
    return block('invalid', 'AGENT_COMPLETION_GATE_EVALUATION_FAILED', null,
      'COMPLETION_GATE_EVALUATION_FAILED');
  }
  if (result.verdict === 'complete') {
    // Allow only a fully consistent complete verdict. Anything
    // else claiming completion is an invalid record, not a pass.
    if (result.canMarkCompleted === true && safeBlockers(result.blockers).length === 0) {
      return { action: 'allow', enforced: true };
    }
    return block('invalid', 'AGENT_COMPLETION_GATE_INVALID', result,
      'COMPLETION_GATE_RESULT_INCONSISTENT');
  }
  if (result.verdict === 'incomplete') {
    return block('incomplete', 'AGENT_COMPLETION_GATE_INCOMPLETE', result,
      'COMPLETION_GATE_INCOMPLETE');
  }
  if (result.verdict === 'invalid') {
    return block('invalid', 'AGENT_COMPLETION_GATE_INVALID', result,
      'COMPLETION_GATE_INVALID');
  }
  return block('invalid', 'AGENT_COMPLETION_GATE_EVALUATION_FAILED', result,
    'COMPLETION_GATE_VERDICT_UNKNOWN');
}

/** Env-switch convenience wrapper for the advancer call site. */
export function decideCompletionGateEnforceFromEnv(
  env: Record<string, string | undefined>,
  input: Omit<CompletionGateEnforceInput, 'enabled'>,
): CompletionGateEnforceDecision {
  return decideCompletionGateEnforce({
    ...input,
    enabled: agentCompletionGateEnforceEnabled(env),
  });
}

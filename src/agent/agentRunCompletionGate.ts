import type { AgentRunPlanStep, AgentRunStepState } from './agentRunRecord.js';

/**
 * Deterministic completion gate for a persisted agent run
 * (2026-12-30 level-up, isolated slice — not yet wired).
 *
 * Why this exists: the advancer verifies each step as it executes
 * (tool executed + artifact verified + task completed) and, for
 * write steps, re-verifies the repository before finishing. What no
 * single place did was re-check the WHOLE run against its approved
 * plan at the moment completion is claimed — the classic premature
 * completion failure (Anthropic, "Effective harnesses for
 * long-running agents": an item list with a deterministic completion
 * condition per item; never complete while any item is unmet).
 * agentPartialLedger covers report wording for the workspace view;
 * this module covers the run record itself, plus the two companion
 * measurements the agent specialist skill prescribes:
 *
 * - Trajectory (Google ADK evaluation criteria): the planned tool
 *   sequence vs the actually-dispatched tool sequence, matched
 *   IN_ORDER (major steps in order; extra dispatches such as retries
 *   are reported, not punished). Only evaluated when the caller can
 *   supply the dispatched sequence — stepsState alone is stored in
 *   plan order, so deriving "execution order" from it would be
 *   circular and is deliberately not done.
 * - Efficiency: step attempts, model-call count / outcome / total
 *   duration, and provider-attempt count, aggregated from evidence
 *   already persisted in stepsState (liveDetail.modelCalls /
 *   providerAttempts). No new recording, no bodies, counts only.
 *
 * The gate is a pure function: no I/O, no mutation of its inputs,
 * no model calls. It never upgrades a run by itself — wiring it in
 * front of runStore.finish(..., 'completed') (advancer) and using
 * its verdict for measurement are separate, approval-gated steps.
 * Until then it changes no production behavior.
 */

export type AgentRunCompletionBlockerCode =
  /** No approved plan snapshot: completion cannot be judged. */
  | 'PLAN_MISSING'
  /** An empty plan has no item whose condition could be met. */
  | 'PLAN_EMPTY'
  /** Fewer step states than plan steps: some items were never tracked. */
  | 'STEPS_STATE_MISSING'
  /** More step states than plan steps: state exists for unapproved work. */
  | 'STEPS_STATE_EXTRA'
  /** A step state id is not the canonical `task-<index+1>` for its slot. */
  | 'STEP_ID_MISMATCH'
  /** The same step id appears twice. */
  | 'STEP_ID_DUPLICATE'
  /** A plan step depends on itself, a later step, or out of range. */
  | 'DEPENDENCY_INVALID'
  /** A completed step whose dependency is not completed. */
  | 'DEPENDENCY_NOT_COMPLETED'
  /** A step claims completion with zero recorded attempts. */
  | 'STEP_COMPLETED_WITHOUT_ATTEMPT'
  /** A plan item is not completed yet (queued/running/failed/blocked). */
  | 'STEP_NOT_COMPLETED'
  /** A planned tool never appears in the dispatched sequence, in order. */
  | 'TRAJECTORY_STEP_MISSING';

export type AgentRunCompletionBlocker = {
  code: AgentRunCompletionBlockerCode;
  /** Plan index the blocker belongs to, when it is step-specific. */
  stepIndex?: number;
};

/** Structural blockers mean the record itself is inconsistent, as
 * opposed to merely unfinished. A run with any of these must never
 * be marked completed, and "keep advancing" is not the remedy —
 * the record needs diagnosis first. */
const STRUCTURAL_BLOCKERS: ReadonlySet<AgentRunCompletionBlockerCode> = new Set([
  'PLAN_MISSING',
  'PLAN_EMPTY',
  'STEPS_STATE_MISSING',
  'STEPS_STATE_EXTRA',
  'STEP_ID_MISMATCH',
  'STEP_ID_DUPLICATE',
  'DEPENDENCY_INVALID',
  'DEPENDENCY_NOT_COMPLETED',
  'STEP_COMPLETED_WITHOUT_ATTEMPT',
]);

export type AgentTrajectoryMatch = {
  /** Every planned step was found in the dispatched sequence, in order. */
  inOrder: boolean;
  plannedCount: number;
  executedCount: number;
  matchedCount: number;
  /** Planned indexes with no in-order dispatch. */
  missingPlannedIndexes: number[];
  /** Dispatched indexes not consumed by the match (retries, repairs,
   * or unplanned work — reported for measurement, not a blocker). */
  extraExecutedIndexes: number[];
};

/**
 * IN_ORDER trajectory match: greedy subsequence matching of the
 * planned tool sequence against the dispatched tool sequence.
 * Duplicates are handled positionally (the second planned `search`
 * needs a second dispatched `search` after the first match).
 */
export function matchAgentTrajectoryInOrder(
  plannedToolNames: readonly string[],
  executedToolNames: readonly string[],
): AgentTrajectoryMatch {
  const missingPlannedIndexes: number[] = [];
  const consumed = new Set<number>();
  let cursor = 0;
  let matchedCount = 0;
  plannedToolNames.forEach((toolName, plannedIndex) => {
    let found = -1;
    for (let i = cursor; i < executedToolNames.length; i += 1) {
      if (executedToolNames[i] === toolName) { found = i; break; }
    }
    if (found === -1) {
      missingPlannedIndexes.push(plannedIndex);
    } else {
      consumed.add(found);
      cursor = found + 1;
      matchedCount += 1;
    }
  });
  const extraExecutedIndexes: number[] = [];
  executedToolNames.forEach((_, executedIndex) => {
    if (!consumed.has(executedIndex)) extraExecutedIndexes.push(executedIndex);
  });
  return {
    inOrder: missingPlannedIndexes.length === 0,
    plannedCount: plannedToolNames.length,
    executedCount: executedToolNames.length,
    matchedCount,
    missingPlannedIndexes,
    extraExecutedIndexes,
  };
}

export type AgentRunEfficiencySummary = {
  /** Sum of per-step recorded attempts. */
  stepAttemptsTotal: number;
  /** Model dispatches with persisted evidence (liveDetail.modelCalls). */
  modelCallCount: number;
  modelCallSucceeded: number;
  modelCallFailed: number;
  /** Sum of recorded model-call durations; malformed values excluded. */
  modelCallDurationMsTotal: number;
  /** Provider failover attempts with persisted evidence. */
  providerAttemptCount: number;
  /** Steps carrying at least one model-call evidence entry. */
  stepsWithModelCallEvidence: number;
  /** stepsWithModelCallEvidence / stepCount, or null when no steps.
   * Low coverage means the efficiency numbers undercount — they are
   * a floor from persisted evidence, never an estimate. */
  modelCallEvidenceCoverage: number | null;
};

function finiteNonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Aggregate efficiency evidence already persisted in stepsState. */
export function summarizeAgentRunEfficiency(
  stepsState: readonly AgentRunStepState[],
): AgentRunEfficiencySummary {
  let stepAttemptsTotal = 0;
  let modelCallCount = 0;
  let modelCallSucceeded = 0;
  let modelCallFailed = 0;
  let modelCallDurationMsTotal = 0;
  let providerAttemptCount = 0;
  let stepsWithModelCallEvidence = 0;
  for (const step of stepsState) {
    stepAttemptsTotal += finiteNonNegative(step.attempts);
    const modelCalls = step.liveDetail?.modelCalls ?? [];
    if (modelCalls.length > 0) stepsWithModelCallEvidence += 1;
    for (const call of modelCalls) {
      modelCallCount += 1;
      if (call.outcome === 'succeeded') modelCallSucceeded += 1;
      else if (call.outcome === 'failed') modelCallFailed += 1;
      modelCallDurationMsTotal += finiteNonNegative(call.durationMs);
    }
    providerAttemptCount += step.liveDetail?.providerAttempts?.length ?? 0;
  }
  return {
    stepAttemptsTotal,
    modelCallCount,
    modelCallSucceeded,
    modelCallFailed,
    modelCallDurationMsTotal,
    providerAttemptCount,
    stepsWithModelCallEvidence,
    modelCallEvidenceCoverage: stepsState.length === 0
      ? null
      : stepsWithModelCallEvidence / stepsState.length,
  };
}

export type AgentRunCompletionVerdict = 'complete' | 'incomplete' | 'invalid';

export type AgentRunCompletionGateResult = {
  verdict: AgentRunCompletionVerdict;
  /** True only when every plan item's condition is met and the
   * record is structurally consistent. The single boolean a caller
   * may use to allow marking the run completed. */
  canMarkCompleted: boolean;
  blockers: AgentRunCompletionBlocker[];
  /** Plan indexes not yet completed, in plan order. */
  remainingStepIndexes: number[];
  counts: {
    planned: number;
    completed: number;
    queued: number;
    running: number;
    failed: number;
    blocked: number;
  };
  /** Null when the caller did not supply a dispatched sequence. */
  trajectory: AgentTrajectoryMatch | null;
  efficiency: AgentRunEfficiencySummary;
};

export type AgentRunCompletionGateInput = {
  plan: readonly AgentRunPlanStep[] | null;
  stepsState: readonly AgentRunStepState[];
  /** Tool names in actual dispatch order, when the caller has them
   * (execution records). Omit rather than reconstruct from
   * stepsState, which is stored in plan order. */
  executedToolNames?: readonly string[];
};

export function evaluateAgentRunCompletionGate(
  input: AgentRunCompletionGateInput,
): AgentRunCompletionGateResult {
  const { plan, stepsState } = input;
  const blockers: AgentRunCompletionBlocker[] = [];
  const counts = { planned: 0, completed: 0, queued: 0, running: 0, failed: 0, blocked: 0 };
  const remainingStepIndexes: number[] = [];
  const efficiency = summarizeAgentRunEfficiency(stepsState);
  const trajectory = plan && input.executedToolNames
    ? matchAgentTrajectoryInOrder(plan.map((step) => step.toolName), input.executedToolNames)
    : null;

  const finish = (): AgentRunCompletionGateResult => {
    const structural = blockers.some((blocker) => STRUCTURAL_BLOCKERS.has(blocker.code));
    const verdict: AgentRunCompletionVerdict = blockers.length === 0
      ? 'complete'
      : structural ? 'invalid' : 'incomplete';
    return {
      verdict,
      canMarkCompleted: verdict === 'complete',
      blockers,
      remainingStepIndexes,
      counts,
      trajectory,
      efficiency,
    };
  };

  if (!plan) {
    blockers.push({ code: 'PLAN_MISSING' });
    return finish();
  }
  counts.planned = plan.length;
  if (plan.length === 0) {
    blockers.push({ code: 'PLAN_EMPTY' });
    return finish();
  }
  if (stepsState.length < plan.length) blockers.push({ code: 'STEPS_STATE_MISSING' });
  if (stepsState.length > plan.length) blockers.push({ code: 'STEPS_STATE_EXTRA' });

  const seenIds = new Set<string>();
  stepsState.forEach((step, index) => {
    if (seenIds.has(step.id)) blockers.push({ code: 'STEP_ID_DUPLICATE', stepIndex: index });
    seenIds.add(step.id);
    if (index < plan.length && step.id !== `task-${index + 1}`) {
      blockers.push({ code: 'STEP_ID_MISMATCH', stepIndex: index });
    }
  });

  plan.forEach((planStep, index) => {
    const state = stepsState[index];
    const status = state?.status;
    if (status === 'completed') counts.completed += 1;
    else {
      remainingStepIndexes.push(index);
      if (status === 'queued') counts.queued += 1;
      else if (status === 'running') counts.running += 1;
      else if (status === 'failed') counts.failed += 1;
      else if (status === 'blocked') counts.blocked += 1;
      // A missing state slot is already STEPS_STATE_MISSING; do not
      // double-report it as merely unfinished.
      if (state) blockers.push({ code: 'STEP_NOT_COMPLETED', stepIndex: index });
    }
    if (status === 'completed' && !(typeof state.attempts === 'number' && state.attempts >= 1)) {
      blockers.push({ code: 'STEP_COMPLETED_WITHOUT_ATTEMPT', stepIndex: index });
    }
    for (const dependency of planStep.dependsOn ?? []) {
      if (!Number.isInteger(dependency) || dependency < 0 || dependency >= index) {
        blockers.push({ code: 'DEPENDENCY_INVALID', stepIndex: index });
      } else if (status === 'completed' && stepsState[dependency]?.status !== 'completed') {
        blockers.push({ code: 'DEPENDENCY_NOT_COMPLETED', stepIndex: index });
      }
    }
  });

  if (trajectory) {
    for (const stepIndex of trajectory.missingPlannedIndexes) {
      // Only a blocker once the step claims completion; a step that
      // has not run yet is already STEP_NOT_COMPLETED, and its tool
      // legitimately has no dispatch yet.
      if (stepsState[stepIndex]?.status === 'completed') {
        blockers.push({ code: 'TRAJECTORY_STEP_MISSING', stepIndex });
      }
    }
  }

  return finish();
}

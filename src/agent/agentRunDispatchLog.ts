import type { AgentRunPlanStep, AgentRunStepState } from './agentRunRecord.js';

/**
 * Append-only dispatch log: the missing evidence supply for the
 * completion gate's trajectory check (2027-01-02 level-up,
 * isolated slice — not yet wired).
 *
 * Why this exists: agentRunCompletionGate can match the planned
 * tool sequence against the actually-dispatched sequence IN_ORDER,
 * but no caller could supply the dispatched sequence. stepsState
 * is stored in plan order, so reconstructing "execution order"
 * from it would be circular (the gate deliberately refuses).
 * World-class agent harnesses (Claude Code transcripts, ADK
 * trajectory evaluation) keep an append-only event record of what
 * was actually dispatched, in order, and grade against that.
 *
 * This module is that record's pure core:
 * - appendAgentRunDispatchEvent: idempotent append. Re-dispatch
 *   protection is the advancer's existing concern; here a repeated
 *   (stepIndex, attempt) is a replay/resume artifact and is
 *   absorbed without duplicating the sequence, so a resumed run
 *   cannot fabricate extra trajectory evidence.
 * - normalizeAgentRunDispatchLog: strict validation of an
 *   untrusted persisted value. Malformed entries are dropped and
 *   counted, never silently repaired into plausible evidence.
 * - dispatchSequenceFromLog: the executedToolNames supply for
 *   evaluateAgentRunCompletionGate / the shadow adapter.
 * - deriveDispatchSequenceFromStepEvidence: an honest fallback
 *   for runs recorded before a dispatch log exists. It uses only
 *   persisted per-step startedAt evidence and refuses (null)
 *   whenever that evidence is missing or ambiguous — it never
 *   falls back to plan order.
 *
 * Hard rules, same as the gate and its shadow adapter:
 * - Pure functions: no I/O, no mutation of inputs, no model
 *   calls, $0. Wiring (advancer append at dispatch time, record
 *   persistence, shadow supply) is a separate approval-gated step.
 * - Counts, indexes and tool names only. No params, no goal, no
 *   artifact bodies, no run id — nothing personal or secret can
 *   ride this record.
 * - Bounded: the log is capped; overflow is reported, not
 *   silently truncated, so a capped log is never mistaken for a
 *   complete trajectory.
 */

/** One actual tool dispatch, in dispatch order. `seq` is the
 * position in the log (0-based) and must equal its index. */
export type AgentRunDispatchEvent = {
  seq: number;
  stepIndex: number;
  /** 1-based attempt number of that step at dispatch time. */
  attempt: number;
  toolName: string;
  /** Epoch ms at dispatch, from the caller's clock. */
  dispatchedAt: number;
};

/** Upper bound on recorded dispatches per run. Generous versus
 * any real plan (steps x attempts), small enough that a runaway
 * loop cannot grow the record without bound. */
export const AGENT_RUN_DISPATCH_LOG_MAX_EVENTS = 1024;

export type AgentRunDispatchAppendResult = {
  log: AgentRunDispatchEvent[];
  appended: boolean;
  /** Why nothing was appended; absent when appended. */
  reason?: 'duplicate' | 'cap_exceeded' | 'invalid_event';
};

function isValidDispatchFields(event: {
  stepIndex: unknown;
  attempt: unknown;
  toolName: unknown;
  dispatchedAt: unknown;
}): boolean {
  return Number.isInteger(event.stepIndex) && (event.stepIndex as number) >= 0
    && Number.isInteger(event.attempt) && (event.attempt as number) >= 1
    && typeof event.toolName === 'string' && event.toolName.length > 0
    && typeof event.dispatchedAt === 'number' && Number.isFinite(event.dispatchedAt)
    && event.dispatchedAt >= 0;
}

/**
 * Append one dispatch. Idempotent on (stepIndex, attempt): a
 * replayed or resumed dispatch of the same attempt returns the
 * log unchanged. The input log is never mutated; when nothing is
 * appended the same array reference is returned so callers can
 * cheaply detect the no-op.
 */
export function appendAgentRunDispatchEvent(
  log: readonly AgentRunDispatchEvent[],
  event: Omit<AgentRunDispatchEvent, 'seq'>,
): AgentRunDispatchAppendResult {
  if (!isValidDispatchFields(event)) {
    return { log: log as AgentRunDispatchEvent[], appended: false, reason: 'invalid_event' };
  }
  const duplicate = log.some(
    (existing) => existing.stepIndex === event.stepIndex && existing.attempt === event.attempt,
  );
  if (duplicate) {
    return { log: log as AgentRunDispatchEvent[], appended: false, reason: 'duplicate' };
  }
  if (log.length >= AGENT_RUN_DISPATCH_LOG_MAX_EVENTS) {
    return { log: log as AgentRunDispatchEvent[], appended: false, reason: 'cap_exceeded' };
  }
  return {
    log: [...log, { ...event, seq: log.length }],
    appended: true,
  };
}

export type AgentRunDispatchLogNormalization = {
  events: AgentRunDispatchEvent[];
  /** Entries dropped as malformed (including seq mismatches and
   * duplicate step/attempt pairs). Zero means the persisted log
   * was exactly well-formed. */
  droppedCount: number;
  /** Adjacent pairs whose dispatchedAt goes backwards. Reported,
   * not dropped: clock skew across advances is possible, and the
   * seq order — not wall time — is the trajectory evidence. */
  timeAnomalyCount: number;
  /** True when the value was an array within the cap and every
   * entry survived validation. Only a valid log may be treated
   * as complete trajectory evidence. */
  valid: boolean;
};

/** Strictly validate an untrusted persisted dispatch log. */
export function normalizeAgentRunDispatchLog(
  value: unknown,
): AgentRunDispatchLogNormalization {
  if (!Array.isArray(value)) {
    return { events: [], droppedCount: 0, timeAnomalyCount: 0, valid: false };
  }
  const events: AgentRunDispatchEvent[] = [];
  const seen = new Set<string>();
  let droppedCount = 0;
  let timeAnomalyCount = 0;
  for (const entry of value) {
    if (events.length >= AGENT_RUN_DISPATCH_LOG_MAX_EVENTS) {
      droppedCount += 1;
      continue;
    }
    const candidate = entry as Partial<AgentRunDispatchEvent> | null;
    if (
      !candidate || typeof candidate !== 'object'
      || candidate.seq !== events.length + droppedCount
      || !isValidDispatchFields(candidate as AgentRunDispatchEvent)
    ) {
      droppedCount += 1;
      continue;
    }
    const key = `${candidate.stepIndex}:${candidate.attempt}`;
    if (seen.has(key)) {
      droppedCount += 1;
      continue;
    }
    seen.add(key);
    const previous = events[events.length - 1];
    if (previous && (candidate.dispatchedAt as number) < previous.dispatchedAt) {
      timeAnomalyCount += 1;
    }
    events.push({
      seq: events.length,
      stepIndex: candidate.stepIndex as number,
      attempt: candidate.attempt as number,
      toolName: candidate.toolName as string,
      dispatchedAt: candidate.dispatchedAt as number,
    });
  }
  return {
    events,
    droppedCount,
    timeAnomalyCount,
    valid: droppedCount === 0,
  };
}

/** The executedToolNames supply for the completion gate. */
export function dispatchSequenceFromLog(
  log: readonly AgentRunDispatchEvent[],
): string[] {
  return log.map((event) => event.toolName);
}

export type AgentRunDispatchSummary = {
  dispatchCount: number;
  /** Dispatches beyond the first attempt of a step (retries). */
  retryDispatchCount: number;
  /** Distinct plan steps dispatched at least once. */
  stepsDispatched: number;
};

export function summarizeAgentRunDispatchLog(
  log: readonly AgentRunDispatchEvent[],
): AgentRunDispatchSummary {
  const steps = new Set<number>();
  let retryDispatchCount = 0;
  for (const event of log) {
    steps.add(event.stepIndex);
    if (event.attempt > 1) retryDispatchCount += 1;
  }
  return {
    dispatchCount: log.length,
    retryDispatchCount,
    stepsDispatched: steps.size,
  };
}

export type AgentRunDerivedDispatchSequence = {
  /** Tool names in evidenced dispatch order, or null when the
   * persisted evidence cannot establish an order. Null means
   * "trajectory not evaluated" — never substitute plan order. */
  sequence: string[] | null;
  reason?: 'no_completed_steps' | 'started_at_missing' | 'started_at_ambiguous';
};

/**
 * Fallback for runs recorded before a dispatch log exists: order
 * completed steps by their persisted liveDetail.startedAt.
 * Limitations, by construction: startedAt is the LAST attempt's
 * start, so retries are invisible and this can only ever support
 * the IN_ORDER check, never efficiency or retry claims. Any
 * completed step without a finite startedAt, or two completed
 * steps sharing one, makes the order unprovable -> null.
 */
export function deriveDispatchSequenceFromStepEvidence(
  plan: readonly AgentRunPlanStep[],
  stepsState: readonly AgentRunStepState[],
): AgentRunDerivedDispatchSequence {
  const completed: { toolName: string; startedAt: number }[] = [];
  for (let index = 0; index < plan.length; index += 1) {
    const state = stepsState[index];
    if (state?.status !== 'completed') continue;
    const startedAt = state.liveDetail?.startedAt;
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || startedAt < 0) {
      return { sequence: null, reason: 'started_at_missing' };
    }
    completed.push({ toolName: plan[index].toolName, startedAt });
  }
  if (completed.length === 0) {
    return { sequence: null, reason: 'no_completed_steps' };
  }
  const seenTimes = new Set<number>();
  for (const entry of completed) {
    if (seenTimes.has(entry.startedAt)) {
      return { sequence: null, reason: 'started_at_ambiguous' };
    }
    seenTimes.add(entry.startedAt);
  }
  completed.sort((a, b) => a.startedAt - b.startedAt);
  return { sequence: completed.map((entry) => entry.toolName) };
}

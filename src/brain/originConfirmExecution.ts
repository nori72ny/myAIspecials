/**
 * S4: execution binding for pre-execution confirmation
 * (brain confirm UI design 2026-12-26).
 *
 * A confirmation is bound to the plan hash from S2. Execution happens only
 * when the user approved that exact plan, it has not expired, and the plan
 * presented at execution time still hashes to the same value. Cancel,
 * timeout, navigation, and plan changes never execute. Shadow only:
 * nothing in the production path imports this yet.
 */

import {
  planHashOf,
  type ConfirmDecision,
  type PlannedStep,
} from './originConfirmDecision.js';

export type ConfirmSessionStatus =
  | 'awaiting'
  | 'approved'
  | 'cancelled'
  | 'expired'
  | 'invalidated';

export interface ConfirmSession {
  planHash: string;
  decision: ConfirmDecision;
  status: ConfirmSessionStatus;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface ConfirmRecord {
  event:
    | 'confirmation_shown'
    | 'approved'
    | 'cancelled'
    | 'expired'
    | 'invalidated_plan_changed'
    | 'execution_allowed'
    | 'execution_blocked';
  planHash: string;
  strictestClass: ConfirmDecision['strictestClass'];
  reasons: string[];
  atMs: number;
}

export const DEFAULT_CONFIRM_TTL_MS = 5 * 60 * 1000;

function record(
  event: ConfirmRecord['event'],
  session: ConfirmSession,
  atMs: number,
): ConfirmRecord {
  // Records carry no targets, destinations, or request text: only the
  // plan hash, class, and reason codes, so audit logs hold no secrets.
  return {
    event,
    planHash: session.planHash,
    strictestClass: session.decision.strictestClass,
    reasons: [...session.decision.reasons],
    atMs,
  };
}

export function createConfirmSession(
  decision: ConfirmDecision,
  nowMs: number,
  ttlMs: number = DEFAULT_CONFIRM_TTL_MS,
): { session: ConfirmSession; record: ConfirmRecord } {
  const session: ConfirmSession = {
    planHash: decision.planHash,
    decision,
    status: 'awaiting',
    createdAtMs: nowMs,
    expiresAtMs: nowMs + Math.max(0, ttlMs),
  };
  return { session, record: record('confirmation_shown', session, nowMs) };
}

function transition(
  session: ConfirmSession,
  next: ConfirmSessionStatus,
  event: ConfirmRecord['event'],
  nowMs: number,
): { session: ConfirmSession; record: ConfirmRecord } {
  // Only an awaiting session can transition; a decided session is final,
  // so a late approval after cancel/timeout can never revive execution.
  if (session.status !== 'awaiting') {
    return { session, record: record('execution_blocked', session, nowMs) };
  }
  const updated = { ...session, status: next };
  return { session: updated, record: record(event, updated, nowMs) };
}

export function approveConfirmSession(session: ConfirmSession, nowMs: number) {
  if (session.status === 'awaiting' && nowMs > session.expiresAtMs) {
    return transition(session, 'expired', 'expired', nowMs);
  }
  return transition(session, 'approved', 'approved', nowMs);
}

export function cancelConfirmSession(session: ConfirmSession, nowMs: number) {
  return transition(session, 'cancelled', 'cancelled', nowMs);
}

/** Timeout, navigation away, or reload: the pending confirmation dies. */
export function expireConfirmSession(session: ConfirmSession, nowMs: number) {
  return transition(session, 'expired', 'expired', nowMs);
}

/**
 * Replanning discards the pending confirmation. The new plan needs its own
 * decision and confirmation; an old approval is never reused.
 */
export function invalidateForPlanChange(session: ConfirmSession, nowMs: number) {
  return transition(session, 'invalidated', 'invalidated_plan_changed', nowMs);
}

export interface ExecutionCheck {
  allowed: boolean;
  /** Machine-readable block reason when not allowed. */
  blockReason: string | null;
  record: ConfirmRecord;
}

/**
 * Final gate immediately before executing side-effect steps.
 * Fail closed on every mismatch.
 */
export function verifyBeforeExecution(
  session: ConfirmSession,
  currentSteps: readonly PlannedStep[],
  nowMs: number,
): ExecutionCheck {
  const block = (blockReason: string): ExecutionCheck => ({
    allowed: false,
    blockReason,
    record: record('execution_blocked', session, nowMs),
  });

  if (!session.decision.confirmationRequired) {
    // S2 said no confirmation needed; this gate is not the path for it.
    return block('CONFIRMATION_NOT_REQUIRED');
  }
  if (session.status !== 'approved') return block('NOT_APPROVED');
  if (nowMs > session.expiresAtMs) return block('EXPIRED');
  if (planHashOf(currentSteps) !== session.planHash) {
    return block('PLAN_HASH_MISMATCH');
  }
  return {
    allowed: true,
    blockReason: null,
    record: record('execution_allowed', session, nowMs),
  };
}

/**
 * Run `execute` only when the gate allows it. For class A, a recording
 * failure also blocks execution (fail closed); other classes proceed.
 */
export function executeWithConfirmation<T>(
  session: ConfirmSession,
  currentSteps: readonly PlannedStep[],
  nowMs: number,
  execute: () => T,
  writeRecord: (entry: ConfirmRecord) => void,
): { executed: boolean; result: T | null; blockReason: string | null } {
  const check = verifyBeforeExecution(session, currentSteps, nowMs);
  if (!check.allowed) {
    try {
      writeRecord(check.record);
    } catch {
      // Blocked either way; recording failure must not unblock.
    }
    return { executed: false, result: null, blockReason: check.blockReason };
  }
  try {
    writeRecord(check.record);
  } catch {
    if (session.decision.strictestClass === 'A') {
      return { executed: false, result: null, blockReason: 'RECORD_FAILED_CLASS_A' };
    }
  }
  return { executed: true, result: execute(), blockReason: null };
}

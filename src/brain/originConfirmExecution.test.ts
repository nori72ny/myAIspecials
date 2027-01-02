import { describe, expect, it } from 'vitest';
import { decideConfirmation, type PlannedStep } from './originConfirmDecision.js';
import {
  approveConfirmSession,
  cancelConfirmSession,
  createConfirmSession,
  executeWithConfirmation,
  expireConfirmSession,
  invalidateForPlanChange,
  verifyBeforeExecution,
} from './originConfirmExecution.js';

const SEND_PLAN: PlannedStep[] = [
  { toolId: 'file_writer', operationKind: 'send_email', target: '報告書', destination: 'メール' },
];

function awaitingSession(nowMs = 1_000) {
  const decision = decideConfirmation(SEND_PLAN);
  expect(decision.confirmationRequired).toBe(true);
  return createConfirmSession(decision, nowMs).session;
}

describe('S4 execution binding', () => {
  it('executes only after approval of the exact plan', () => {
    const session = awaitingSession();
    expect(verifyBeforeExecution(session, SEND_PLAN, 2_000).allowed).toBe(false);
    const approved = approveConfirmSession(session, 2_000).session;
    expect(verifyBeforeExecution(approved, SEND_PLAN, 3_000).allowed).toBe(true);
  });

  it('blocks when the plan changed after approval (hash mismatch)', () => {
    const approved = approveConfirmSession(awaitingSession(), 2_000).session;
    const changed: PlannedStep[] = [{ ...SEND_PLAN[0], target: '別の報告書' }];
    const check = verifyBeforeExecution(approved, changed, 3_000);
    expect(check.allowed).toBe(false);
    expect(check.blockReason).toBe('PLAN_HASH_MISMATCH');
  });

  it('cancel and timeout never execute, and late approval cannot revive', () => {
    const cancelled = cancelConfirmSession(awaitingSession(), 2_000).session;
    expect(verifyBeforeExecution(cancelled, SEND_PLAN, 3_000).allowed).toBe(false);
    const revived = approveConfirmSession(cancelled, 3_000).session;
    expect(revived.status).toBe('cancelled');
    expect(verifyBeforeExecution(revived, SEND_PLAN, 3_000).allowed).toBe(false);

    const expired = expireConfirmSession(awaitingSession(), 2_000).session;
    expect(verifyBeforeExecution(expired, SEND_PLAN, 3_000).allowed).toBe(false);
  });

  it('approval after the TTL expires instead of approving', () => {
    const session = awaitingSession(0);
    const late = approveConfirmSession(session, session.expiresAtMs + 1).session;
    expect(late.status).toBe('expired');
    expect(verifyBeforeExecution(late, SEND_PLAN, session.expiresAtMs + 1).allowed).toBe(false);
  });

  it('plan change invalidates the pending confirmation', () => {
    const invalidated = invalidateForPlanChange(awaitingSession(), 2_000).session;
    expect(invalidated.status).toBe('invalidated');
    expect(verifyBeforeExecution(invalidated, SEND_PLAN, 3_000).allowed).toBe(false);
  });

  it('executeWithConfirmation runs the callback only when allowed', () => {
    let runs = 0;
    const records: string[] = [];
    const blocked = executeWithConfirmation(
      awaitingSession(),
      SEND_PLAN,
      2_000,
      () => { runs += 1; return 'done'; },
      (entry) => records.push(entry.event),
    );
    expect(blocked.executed).toBe(false);
    expect(runs).toBe(0);

    const approved = approveConfirmSession(awaitingSession(), 2_000).session;
    const allowed = executeWithConfirmation(
      approved,
      SEND_PLAN,
      3_000,
      () => { runs += 1; return 'done'; },
      (entry) => records.push(entry.event),
    );
    expect(allowed.executed).toBe(true);
    expect(allowed.result).toBe('done');
    expect(runs).toBe(1);
    expect(records).toEqual(['execution_blocked', 'execution_allowed']);
  });

  it('class A execution is blocked when recording fails', () => {
    const approved = approveConfirmSession(awaitingSession(), 2_000).session;
    let runs = 0;
    const result = executeWithConfirmation(
      approved,
      SEND_PLAN,
      3_000,
      () => { runs += 1; return 'done'; },
      () => { throw new Error('record unavailable'); },
    );
    expect(result.executed).toBe(false);
    expect(result.blockReason).toBe('RECORD_FAILED_CLASS_A');
    expect(runs).toBe(0);
  });

  it('records carry no target or destination text', () => {
    const { record } = createConfirmSession(decideConfirmation(SEND_PLAN), 1_000);
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain('報告書');
    expect(serialized).not.toContain('メール');
  });
});

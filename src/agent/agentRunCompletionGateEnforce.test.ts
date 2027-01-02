// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  ORIGIN_AGENT_COMPLETION_GATE_ENFORCE_ENABLED_ENV,
  agentCompletionGateEnforceEnabled,
  decideCompletionGateEnforce,
  decideCompletionGateEnforceFromEnv,
  type CompletionGateResultLike,
} from './agentRunCompletionGateEnforce.js';

/**
 * Completion-gate enforcement decision (2027-01-02): the separate
 * switch that actually stops a completion mark. OFF must not even
 * evaluate; ON blocks incomplete/invalid (and any gate failure)
 * with a stable reason code and a counts-and-codes-only record.
 */

const counts = { planned: 2, completed: 2, queued: 0, running: 0, failed: 0, blocked: 0 };

function result(overrides: Partial<CompletionGateResultLike>): CompletionGateResultLike {
  return {
    verdict: 'complete',
    canMarkCompleted: true,
    blockers: [],
    remainingStepIndexes: [],
    counts,
    ...overrides,
  };
}

const incomplete = result({
  verdict: 'incomplete',
  canMarkCompleted: false,
  blockers: [{ code: 'TRAJECTORY_STEP_MISSING', stepIndex: 1 }],
});

const invalid = result({
  verdict: 'invalid',
  canMarkCompleted: false,
  blockers: [
    { code: 'STEP_COMPLETED_WITHOUT_ATTEMPT', stepIndex: 0 },
    { code: 'STEP_COMPLETED_WITHOUT_ATTEMPT', stepIndex: 1 },
  ],
});

describe('agentCompletionGateEnforceEnabled（影とは独立・fail-closed）', () => {
  it("正確に 'true' のときだけ有効、未知値は無効側", () => {
    const env = (value: string | undefined) => ({
      [ORIGIN_AGENT_COMPLETION_GATE_ENFORCE_ENABLED_ENV]: value,
    });
    expect(agentCompletionGateEnforceEnabled(env('true'))).toBe(true);
    for (const value of [undefined, '', 'TRUE', 'True', '1', 'yes', ' true', 'true ', 'false']) {
      expect(agentCompletionGateEnforceEnabled(env(value))).toBe(false);
    }
    expect(agentCompletionGateEnforceEnabled({})).toBe(false);
  });

  it('影スイッチONだけではenforceは有効にならない', () => {
    expect(agentCompletionGateEnforceEnabled({
      ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED: 'true',
    })).toBe(false);
  });
});

describe('decideCompletionGateEnforce', () => {
  it('OFF: 評価もsinkも呼ばず完了を許可する（挙動完全不変）', () => {
    const evaluate = vi.fn(() => incomplete);
    const sink = vi.fn();
    for (const enabled of [false, undefined, 'true', 1, null]) {
      expect(decideCompletionGateEnforce({ enabled, evaluate, sink }))
        .toEqual({ action: 'allow', enforced: false });
    }
    expect(evaluate).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it('ON + complete: 許可し記録は出さない', () => {
    const sink = vi.fn();
    expect(decideCompletionGateEnforce({ enabled: true, evaluate: () => result({}), sink }))
      .toEqual({ action: 'allow', enforced: true });
    expect(sink).not.toHaveBeenCalled();
  });

  it('ON + incomplete: 理由コード付きで止め、件数とコードのみ記録する', () => {
    const records: unknown[] = [];
    const decision = decideCompletionGateEnforce({
      enabled: true,
      evaluate: () => incomplete,
      sink: (record) => { records.push(record); },
      now: () => 1234,
    });
    expect(decision.action).toBe('block');
    if (decision.action !== 'block') return;
    expect(decision.errorCode).toBe('AGENT_COMPLETION_GATE_INCOMPLETE');
    expect(decision.record.verdict).toBe('incomplete');
    expect(decision.record.evaluatedAt).toBe(1234);
    expect(decision.record.blockerCodes).toEqual(['TRAJECTORY_STEP_MISSING']);
    expect(decision.record.blockers).toEqual([{ code: 'TRAJECTORY_STEP_MISSING', stepIndex: 1 }]);
    expect(records).toEqual([decision.record]);
    expect(Object.keys(decision.record).sort()).toEqual([
      'blockerCodes', 'blockers', 'counts', 'errorCode', 'evaluatedAt',
      'kind', 'remainingStepIndexes', 'verdict', 'version',
    ]);
  });

  it('ON + invalid: invalidとして止め、blockerコードは重複排除する', () => {
    const decision = decideCompletionGateEnforce({ enabled: true, evaluate: () => invalid });
    expect(decision.action).toBe('block');
    if (decision.action !== 'block') return;
    expect(decision.errorCode).toBe('AGENT_COMPLETION_GATE_INVALID');
    expect(decision.record.blockerCodes).toEqual(['STEP_COMPLETED_WITHOUT_ATTEMPT']);
    expect(decision.record.blockers).toHaveLength(2);
  });

  it('ON + 評価例外: 無言で許可せずfail closedで止める', () => {
    const decision = decideCompletionGateEnforce({
      enabled: true,
      evaluate: () => { throw new Error('boom'); },
    });
    expect(decision.action).toBe('block');
    if (decision.action !== 'block') return;
    expect(decision.errorCode).toBe('AGENT_COMPLETION_GATE_EVALUATION_FAILED');
    expect(decision.record.blockerCodes).toEqual(['COMPLETION_GATE_EVALUATION_FAILED']);
  });

  it('ON + 矛盾した結果・未知verdict: すべて止める', () => {
    const cases: CompletionGateResultLike[] = [
      result({ canMarkCompleted: false }),
      result({ blockers: [{ code: 'STEP_NOT_COMPLETED', stepIndex: 0 }] }),
      result({ verdict: 'done' }),
      result({ verdict: 'incomplete', canMarkCompleted: true, blockers: [] }),
    ];
    for (const gateResult of cases) {
      expect(decideCompletionGateEnforce({ enabled: true, evaluate: () => gateResult }).action)
        .toBe('block');
    }
  });

  it('ON + 不正なblocker: 自由文は記録へ渡らない', () => {
    const decision = decideCompletionGateEnforce({
      enabled: true,
      evaluate: () => result({
        verdict: 'invalid',
        canMarkCompleted: false,
        blockers: [{ code: 'secret goal text here', stepIndex: -1 }],
      }),
    });
    expect(decision.action).toBe('block');
    if (decision.action !== 'block') return;
    expect(decision.record.blockers).toEqual([{ code: 'COMPLETION_GATE_BLOCKER_MALFORMED' }]);
    expect(JSON.stringify(decision.record)).not.toContain('secret');
  });

  it('sink失敗（同期throw・非同期reject）でもブロックは外れない', async () => {
    expect(decideCompletionGateEnforce({
      enabled: true,
      evaluate: () => incomplete,
      sink: () => { throw new Error('sink down'); },
    }).action).toBe('block');
    expect(decideCompletionGateEnforce({
      enabled: true,
      evaluate: () => incomplete,
      sink: () => Promise.reject(new Error('sink down')),
    }).action).toBe('block');
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  });

  it('envラッパ: enforce envだけで止まり、影envだけでは止まらない', () => {
    expect(decideCompletionGateEnforceFromEnv(
      { [ORIGIN_AGENT_COMPLETION_GATE_ENFORCE_ENABLED_ENV]: 'true' },
      { evaluate: () => incomplete },
    ).action).toBe('block');
    expect(decideCompletionGateEnforceFromEnv(
      { ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED: 'true' },
      { evaluate: () => incomplete },
    )).toEqual({ action: 'allow', enforced: false });
  });
});

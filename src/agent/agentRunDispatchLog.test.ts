import { describe, expect, it } from 'vitest';
import {
  AGENT_RUN_DISPATCH_LOG_MAX_EVENTS,
  appendAgentRunDispatchEvent,
  deriveDispatchSequenceFromStepEvidence,
  dispatchSequenceFromLog,
  normalizeAgentRunDispatchLog,
  summarizeAgentRunDispatchLog,
  type AgentRunDispatchEvent,
} from './agentRunDispatchLog';
import { evaluateAgentRunCompletionGate } from './agentRunCompletionGate';
import type { AgentRunPlanStep, AgentRunStepState } from './agentRunRecord';

const ev = (
  stepIndex: number,
  attempt: number,
  toolName: string,
  dispatchedAt: number,
): Omit<AgentRunDispatchEvent, 'seq'> => ({ stepIndex, attempt, toolName, dispatchedAt });

const planStep = (toolName: AgentRunPlanStep['toolName'], dependsOn: number[] = []): AgentRunPlanStep => ({
  toolName,
  params: {},
  dependsOn,
});

const state = (
  index: number,
  status: AgentRunStepState['status'],
  startedAt?: number,
): AgentRunStepState => ({
  id: `task-${index + 1}`,
  status,
  attempts: status === 'queued' ? 0 : 1,
  ...(startedAt !== undefined ? { liveDetail: { startedAt } } : {}),
});

describe('appendAgentRunDispatchEvent（冪等な追記）', () => {
  it('seqを位置で採番し、入力を変更しない', () => {
    const first = appendAgentRunDispatchEvent([], ev(0, 1, 'web_search_grounding', 100));
    const second = appendAgentRunDispatchEvent(first.log, ev(1, 1, 'document_generator', 200));
    expect(second.appended).toBe(true);
    expect(second.log.map((event) => event.seq)).toEqual([0, 1]);
    expect(first.log).toHaveLength(1);
  });

  it('同一(stepIndex, attempt)の再送は重複として吸収する（再開・再生で軌跡を捏造しない）', () => {
    const first = appendAgentRunDispatchEvent([], ev(0, 1, 'web_search_grounding', 100));
    const replay = appendAgentRunDispatchEvent(first.log, ev(0, 1, 'web_search_grounding', 150));
    expect(replay.appended).toBe(false);
    expect(replay.reason).toBe('duplicate');
    expect(replay.log).toBe(first.log);
  });

  it('同一ステップの再試行（attempt違い）は別dispatchとして残る', () => {
    const first = appendAgentRunDispatchEvent([], ev(0, 1, 'web_search_grounding', 100));
    const retry = appendAgentRunDispatchEvent(first.log, ev(0, 2, 'web_search_grounding', 300));
    expect(retry.appended).toBe(true);
    expect(dispatchSequenceFromLog(retry.log)).toEqual([
      'web_search_grounding',
      'web_search_grounding',
    ]);
  });

  it('不正なイベントは追記しない', () => {
    const log: AgentRunDispatchEvent[] = [];
    for (const bad of [
      ev(-1, 1, 'web_search_grounding', 100),
      ev(0, 0, 'web_search_grounding', 100),
      ev(0, 1, '', 100),
      ev(0, 1, 'web_search_grounding', Number.NaN),
      ev(0.5, 1, 'web_search_grounding', 100),
    ]) {
      const result = appendAgentRunDispatchEvent(log, bad);
      expect(result.appended).toBe(false);
      expect(result.reason).toBe('invalid_event');
    }
  });

  it('上限超過は黙って切り捨てず cap_exceeded で報告する', () => {
    const full: AgentRunDispatchEvent[] = Array.from(
      { length: AGENT_RUN_DISPATCH_LOG_MAX_EVENTS },
      (_, i) => ({ seq: i, stepIndex: i, attempt: 1, toolName: 'web_search_grounding', dispatchedAt: i }),
    );
    const result = appendAgentRunDispatchEvent(full, ev(9999, 1, 'document_generator', 1));
    expect(result.appended).toBe(false);
    expect(result.reason).toBe('cap_exceeded');
    expect(result.log).toHaveLength(AGENT_RUN_DISPATCH_LOG_MAX_EVENTS);
  });
});

describe('normalizeAgentRunDispatchLog（保存値の厳格検証）', () => {
  it('正常なログはそのまま valid', () => {
    const stored = [
      { seq: 0, stepIndex: 0, attempt: 1, toolName: 'web_search_grounding', dispatchedAt: 100 },
      { seq: 1, stepIndex: 1, attempt: 1, toolName: 'document_generator', dispatchedAt: 200 },
    ];
    const result = normalizeAgentRunDispatchLog(stored);
    expect(result.valid).toBe(true);
    expect(result.droppedCount).toBe(0);
    expect(dispatchSequenceFromLog(result.events)).toEqual([
      'web_search_grounding',
      'document_generator',
    ]);
  });

  it('配列でない値は valid=false・空', () => {
    for (const bad of [null, undefined, {}, 'log', 42]) {
      const result = normalizeAgentRunDispatchLog(bad);
      expect(result.valid).toBe(false);
      expect(result.events).toEqual([]);
    }
  });

  it('seq不一致・重複・不正項目は落として数え、valid=falseにする', () => {
    const stored = [
      { seq: 0, stepIndex: 0, attempt: 1, toolName: 'web_search_grounding', dispatchedAt: 100 },
      { seq: 5, stepIndex: 1, attempt: 1, toolName: 'document_generator', dispatchedAt: 200 },
      { seq: 2, stepIndex: 0, attempt: 1, toolName: 'web_search_grounding', dispatchedAt: 300 },
      { seq: 3, stepIndex: 1, attempt: 1, toolName: '', dispatchedAt: 400 },
    ];
    const result = normalizeAgentRunDispatchLog(stored);
    expect(result.valid).toBe(false);
    expect(result.droppedCount).toBe(3);
    expect(result.events).toHaveLength(1);
  });

  it('時刻の逆行は落とさず異常として数える（順序証拠はseq）', () => {
    const stored = [
      { seq: 0, stepIndex: 0, attempt: 1, toolName: 'web_search_grounding', dispatchedAt: 200 },
      { seq: 1, stepIndex: 1, attempt: 1, toolName: 'document_generator', dispatchedAt: 100 },
    ];
    const result = normalizeAgentRunDispatchLog(stored);
    expect(result.valid).toBe(true);
    expect(result.timeAnomalyCount).toBe(1);
    expect(result.events).toHaveLength(2);
  });
});

describe('summarizeAgentRunDispatchLog', () => {
  it('dispatch数・再試行数・到達ステップ数を数える', () => {
    let log: AgentRunDispatchEvent[] = [];
    log = appendAgentRunDispatchEvent(log, ev(0, 1, 'web_search_grounding', 100)).log;
    log = appendAgentRunDispatchEvent(log, ev(0, 2, 'web_search_grounding', 200)).log;
    log = appendAgentRunDispatchEvent(log, ev(1, 1, 'document_generator', 300)).log;
    expect(summarizeAgentRunDispatchLog(log)).toEqual({
      dispatchCount: 3,
      retryDispatchCount: 1,
      stepsDispatched: 2,
    });
  });
});

describe('deriveDispatchSequenceFromStepEvidence（既存run向けの正直な代替）', () => {
  const plan = [planStep('web_search_grounding'), planStep('document_generator', [0])];

  it('startedAt証拠が揃えば実dispatch順を返す（計画順と逆でも証拠優先）', () => {
    const result = deriveDispatchSequenceFromStepEvidence(plan, [
      state(0, 'completed', 200),
      state(1, 'completed', 100),
    ]);
    expect(result.sequence).toEqual(['document_generator', 'web_search_grounding']);
  });

  it('startedAt欠落の完了ステップがあれば null（計画順で代用しない）', () => {
    const result = deriveDispatchSequenceFromStepEvidence(plan, [
      state(0, 'completed', 100),
      state(1, 'completed'),
    ]);
    expect(result.sequence).toBeNull();
    expect(result.reason).toBe('started_at_missing');
  });

  it('startedAt同値で順序が証明できなければ null', () => {
    const result = deriveDispatchSequenceFromStepEvidence(plan, [
      state(0, 'completed', 100),
      state(1, 'completed', 100),
    ]);
    expect(result.sequence).toBeNull();
    expect(result.reason).toBe('started_at_ambiguous');
  });

  it('完了ステップが無ければ null', () => {
    const result = deriveDispatchSequenceFromStepEvidence(plan, [
      state(0, 'queued'),
      state(1, 'queued'),
    ]);
    expect(result.sequence).toBeNull();
    expect(result.reason).toBe('no_completed_steps');
  });
});

describe('完了ゲートへの供給（統合）', () => {
  it('dispatch列が計画順なら軌跡込みで complete', () => {
    let log: AgentRunDispatchEvent[] = [];
    log = appendAgentRunDispatchEvent(log, ev(0, 1, 'web_search_grounding', 100)).log;
    log = appendAgentRunDispatchEvent(log, ev(0, 2, 'web_search_grounding', 150)).log;
    log = appendAgentRunDispatchEvent(log, ev(1, 1, 'document_generator', 200)).log;
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('web_search_grounding'), planStep('document_generator', [0])],
      stepsState: [state(0, 'completed', 100), state(1, 'completed', 200)],
      executedToolNames: dispatchSequenceFromLog(log),
    });
    expect(result.verdict).toBe('complete');
    expect(result.trajectory?.inOrder).toBe(true);
    expect(result.trajectory?.extraExecutedIndexes).toEqual([1]);
  });

  it('完了主張ステップのdispatchが無ければ TRAJECTORY_STEP_MISSING で止まる', () => {
    const log = appendAgentRunDispatchEvent([], ev(0, 1, 'web_search_grounding', 100)).log;
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('web_search_grounding'), planStep('document_generator', [0])],
      stepsState: [state(0, 'completed', 100), state(1, 'completed', 200)],
      executedToolNames: dispatchSequenceFromLog(log),
    });
    expect(result.canMarkCompleted).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toContain('TRAJECTORY_STEP_MISSING');
  });
});

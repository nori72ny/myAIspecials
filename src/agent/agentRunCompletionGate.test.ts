import { describe, expect, it } from 'vitest';
import {
  evaluateAgentRunCompletionGate,
  matchAgentTrajectoryInOrder,
  summarizeAgentRunEfficiency,
} from './agentRunCompletionGate';
import type { AgentRunPlanStep, AgentRunStepState } from './agentRunRecord';

const planStep = (toolName: AgentRunPlanStep['toolName'], dependsOn: number[] = []): AgentRunPlanStep => ({
  toolName,
  params: {},
  dependsOn,
});

const state = (
  index: number,
  status: AgentRunStepState['status'],
  attempts = status === 'queued' ? 0 : 1,
  extra: Partial<AgentRunStepState> = {},
): AgentRunStepState => ({ id: `task-${index + 1}`, status, attempts, ...extra });

const codes = (input: Parameters<typeof evaluateAgentRunCompletionGate>[0]) =>
  evaluateAgentRunCompletionGate(input).blockers.map((blocker) => blocker.code);

describe('evaluateAgentRunCompletionGate（早すぎる完了宣言の防止）', () => {
  it('全項目完了・構造正常のときだけ complete / canMarkCompleted', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('web_search_grounding'), planStep('document_generator', [0])],
      stepsState: [state(0, 'completed'), state(1, 'completed')],
    });
    expect(result.verdict).toBe('complete');
    expect(result.canMarkCompleted).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.remainingStepIndexes).toEqual([]);
    expect(result.counts).toEqual({ planned: 2, completed: 2, queued: 0, running: 0, failed: 0, blocked: 0 });
    expect(result.trajectory).toBeNull();
  });

  it('未完了項目が1つでもあれば incomplete で完了にできない', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('web_search_grounding'), planStep('document_generator', [0])],
      stepsState: [state(0, 'completed'), state(1, 'queued')],
    });
    expect(result.verdict).toBe('incomplete');
    expect(result.canMarkCompleted).toBe(false);
    expect(result.remainingStepIndexes).toEqual([1]);
    expect(result.blockers).toEqual([{ code: 'STEP_NOT_COMPLETED', stepIndex: 1 }]);
  });

  it('failed / blocked / running は残りとして数え、完了にしない', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('file_reader'), planStep('file_writer'), planStep('verification_runner')],
      stepsState: [state(0, 'failed'), state(1, 'blocked'), state(2, 'running')],
    });
    expect(result.verdict).toBe('incomplete');
    expect(result.counts).toMatchObject({ completed: 0, failed: 1, blocked: 1, running: 1 });
    expect(result.remainingStepIndexes).toEqual([0, 1, 2]);
  });

  it('plan が無い・空は invalid（判定材料なしに完了と言わない）', () => {
    expect(codes({ plan: null, stepsState: [] })).toEqual(['PLAN_MISSING']);
    expect(evaluateAgentRunCompletionGate({ plan: null, stepsState: [] }).verdict).toBe('invalid');
    expect(codes({ plan: [], stepsState: [] })).toEqual(['PLAN_EMPTY']);
    expect(evaluateAgentRunCompletionGate({ plan: [], stepsState: [] }).canMarkCompleted).toBe(false);
  });

  it('stepsState が計画より少ない・多いは invalid', () => {
    const plan = [planStep('file_reader'), planStep('file_writer')];
    expect(codes({ plan, stepsState: [state(0, 'completed')] })).toContain('STEPS_STATE_MISSING');
    expect(evaluateAgentRunCompletionGate({ plan, stepsState: [state(0, 'completed')] }).verdict).toBe('invalid');
    expect(codes({
      plan: [planStep('file_reader')],
      stepsState: [state(0, 'completed'), state(1, 'completed')],
    })).toContain('STEPS_STATE_EXTRA');
  });

  it('id のずれ・重複は invalid', () => {
    const plan = [planStep('file_reader'), planStep('file_writer')];
    expect(codes({
      plan,
      stepsState: [state(0, 'completed'), { id: 'task-9', status: 'completed', attempts: 1 }],
    })).toContain('STEP_ID_MISMATCH');
    expect(codes({
      plan,
      stepsState: [state(0, 'completed'), { id: 'task-1', status: 'completed', attempts: 1 }],
    })).toEqual(expect.arrayContaining(['STEP_ID_DUPLICATE', 'STEP_ID_MISMATCH']));
  });

  it('attempt 0 の完了主張は invalid', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('file_reader')],
      stepsState: [state(0, 'completed', 0)],
    });
    expect(result.verdict).toBe('invalid');
    expect(result.blockers).toEqual([{ code: 'STEP_COMPLETED_WITHOUT_ATTEMPT', stepIndex: 0 }]);
  });

  it('依存先が未完了なのに完了しているステップは invalid', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('file_reader'), planStep('file_writer', [0])],
      stepsState: [state(0, 'failed'), state(1, 'completed')],
    });
    expect(result.verdict).toBe('invalid');
    expect(result.blockers).toContainEqual({ code: 'DEPENDENCY_NOT_COMPLETED', stepIndex: 1 });
  });

  it('自己依存・前方依存・範囲外依存は invalid', () => {
    expect(codes({ plan: [planStep('file_reader', [0])], stepsState: [state(0, 'queued')] }))
      .toContain('DEPENDENCY_INVALID');
    expect(codes({
      plan: [planStep('file_reader', [1]), planStep('file_writer')],
      stepsState: [state(0, 'queued'), state(1, 'queued')],
    })).toContain('DEPENDENCY_INVALID');
    expect(codes({ plan: [planStep('file_reader', [-1])], stepsState: [state(0, 'queued')] }))
      .toContain('DEPENDENCY_INVALID');
  });

  it('入力を変更しない', () => {
    const plan = [planStep('file_reader')];
    const stepsState = [state(0, 'completed')];
    const snapshot = JSON.stringify({ plan, stepsState });
    evaluateAgentRunCompletionGate({ plan, stepsState, executedToolNames: ['file_reader'] });
    expect(JSON.stringify({ plan, stepsState })).toBe(snapshot);
  });
});

describe('matchAgentTrajectoryInOrder（軌跡 IN_ORDER 照合）', () => {
  it('主要ステップが順序どおりなら inOrder、再試行は extra として報告のみ', () => {
    const match = matchAgentTrajectoryInOrder(
      ['web_search_grounding', 'document_generator'],
      ['web_search_grounding', 'web_search_grounding', 'document_generator'],
    );
    expect(match.inOrder).toBe(true);
    expect(match.matchedCount).toBe(2);
    expect(match.missingPlannedIndexes).toEqual([]);
    expect(match.extraExecutedIndexes).toEqual([1]);
  });

  it('順序が逆なら後の計画ステップが欠落として出る', () => {
    const match = matchAgentTrajectoryInOrder(
      ['file_reader', 'file_writer'],
      ['file_writer', 'file_reader'],
    );
    expect(match.inOrder).toBe(false);
    expect(match.missingPlannedIndexes).toEqual([1]);
  });

  it('同じツールの繰り返しは回数まで照合する', () => {
    const match = matchAgentTrajectoryInOrder(
      ['web_search_grounding', 'web_search_grounding'],
      ['web_search_grounding'],
    );
    expect(match.inOrder).toBe(false);
    expect(match.missingPlannedIndexes).toEqual([1]);
    expect(match.matchedCount).toBe(1);
  });

  it('完了主張ステップの dispatch が軌跡に無ければゲートで止まる', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('file_reader'), planStep('file_writer', [0])],
      stepsState: [state(0, 'completed'), state(1, 'completed')],
      executedToolNames: ['file_reader'],
    });
    expect(result.canMarkCompleted).toBe(false);
    expect(result.blockers).toEqual([{ code: 'TRAJECTORY_STEP_MISSING', stepIndex: 1 }]);
    expect(result.trajectory?.inOrder).toBe(false);
  });

  it('未実行ステップは軌跡欠落で二重に数えない', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('file_reader'), planStep('file_writer', [0])],
      stepsState: [state(0, 'completed'), state(1, 'queued')],
      executedToolNames: ['file_reader'],
    });
    expect(result.blockers).toEqual([{ code: 'STEP_NOT_COMPLETED', stepIndex: 1 }]);
  });

  it('軌跡が順序どおりなら完了を妨げない', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('file_reader'), planStep('verification_runner', [0])],
      stepsState: [state(0, 'completed'), state(1, 'completed')],
      executedToolNames: ['file_reader', 'file_reader', 'verification_runner'],
    });
    expect(result.verdict).toBe('complete');
    expect(result.trajectory?.extraExecutedIndexes).toEqual([1]);
  });
});

describe('summarizeAgentRunEfficiency（効率指標の集計）', () => {
  it('attempt・モデル呼び出し・所要時間・provider試行を集計する', () => {
    const summary = summarizeAgentRunEfficiency([
      state(0, 'completed', 2, {
        liveDetail: {
          modelCalls: [
            { providerId: 'p1', outcome: 'failed', errorCode: 'X', durationMs: 100 },
            { providerId: 'p1', outcome: 'succeeded', durationMs: 250 },
          ],
          providerAttempts: [{ providerId: 'p1', outcome: 'failed' }],
        },
      }),
      state(1, 'completed', 1, {
        liveDetail: { modelCalls: [{ providerId: 'p2', outcome: 'succeeded', durationMs: 50 }] },
      }),
      state(2, 'queued', 0),
    ]);
    expect(summary).toEqual({
      stepAttemptsTotal: 3,
      modelCallCount: 3,
      modelCallSucceeded: 2,
      modelCallFailed: 1,
      modelCallDurationMsTotal: 400,
      providerAttemptCount: 1,
      stepsWithModelCallEvidence: 2,
      modelCallEvidenceCoverage: 2 / 3,
    });
  });

  it('証拠が無いステップは 0 として数え、カバレッジで過小評価を明示する', () => {
    const summary = summarizeAgentRunEfficiency([state(0, 'completed'), state(1, 'completed')]);
    expect(summary.modelCallCount).toBe(0);
    expect(summary.modelCallEvidenceCoverage).toBe(0);
    expect(summarizeAgentRunEfficiency([]).modelCallEvidenceCoverage).toBeNull();
  });

  it('壊れた数値（NaN・負・Infinity）は集計に入れない', () => {
    const summary = summarizeAgentRunEfficiency([
      state(0, 'completed', Number.NaN, {
        liveDetail: {
          modelCalls: [
            { providerId: 'p1', outcome: 'succeeded', durationMs: -5 },
            { providerId: 'p1', outcome: 'succeeded', durationMs: Number.POSITIVE_INFINITY },
            { providerId: 'p1', outcome: 'succeeded', durationMs: 10 },
          ],
        },
      }),
    ]);
    expect(summary.stepAttemptsTotal).toBe(0);
    expect(summary.modelCallDurationMsTotal).toBe(10);
    expect(summary.modelCallCount).toBe(3);
  });

  it('ゲート結果にも効率集計が含まれる', () => {
    const result = evaluateAgentRunCompletionGate({
      plan: [planStep('attachment_analyzer')],
      stepsState: [state(0, 'completed', 3, {
        liveDetail: { modelCalls: [{ providerId: 'p1', outcome: 'succeeded', durationMs: 42 }] },
      })],
    });
    expect(result.efficiency.stepAttemptsTotal).toBe(3);
    expect(result.efficiency.modelCallCount).toBe(1);
    expect(result.efficiency.modelCallEvidenceCoverage).toBe(1);
  });
});

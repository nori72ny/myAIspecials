import { describe, expect, it, vi } from 'vitest';
import {
  ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED_ENV,
  agentCompletionGateShadowEnabled,
  observeAgentRunCompletionGateShadow,
  observeAgentRunCompletionGateShadowFromEnv,
} from './agentRunCompletionGateShadow';
import type { AgentRunPlanStep, AgentRunStepState } from './agentRunRecord';

const planStep = (
  toolName: AgentRunPlanStep['toolName'],
  dependsOn: number[] = [],
  params: AgentRunPlanStep['params'] = {},
): AgentRunPlanStep => ({ toolName, params, dependsOn });

const state = (
  index: number,
  status: AgentRunStepState['status'],
  attempts = status === 'queued' ? 0 : 1,
): AgentRunStepState => ({ id: `task-${index + 1}`, status, attempts });

const completeInput = {
  plan: [planStep('web_search_grounding'), planStep('document_generator', [0])],
  stepsState: [state(0, 'completed'), state(1, 'completed')],
};

describe('agentCompletionGateShadowEnabled（スイッチはfail-closed）', () => {
  it("正確に 'true' のときだけ有効", () => {
    expect(agentCompletionGateShadowEnabled({
      [ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED_ENV]: 'true',
    })).toBe(true);
  });

  it('未知値・未設定はすべて無効側に倒れる', () => {
    for (const value of [undefined, '', 'TRUE', 'True', '1', 'yes', 'on', ' true', 'true ']) {
      expect(agentCompletionGateShadowEnabled({
        [ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED_ENV]: value,
      })).toBe(false);
    }
    expect(agentCompletionGateShadowEnabled({})).toBe(false);
  });
});

describe('observeAgentRunCompletionGateShadow（記録のみ・挙動不変）', () => {
  it('無効時は null を返し sink も呼ばない（未知値も無効）', () => {
    const sink = vi.fn();
    for (const enabled of [false, undefined, null, 'true', 1, 'yes']) {
      expect(observeAgentRunCompletionGateShadow({ ...completeInput, enabled, sink })).toBeNull();
    }
    expect(sink).not.toHaveBeenCalled();
  });

  it('全項目完了なら complete / wouldHaveBlocked=false を記録する', () => {
    const sink = vi.fn();
    const record = observeAgentRunCompletionGateShadow({
      ...completeInput, enabled: true, sink, now: () => 1_767_000_000_000,
    });
    expect(record).toMatchObject({
      kind: 'agent_completion_gate_shadow',
      version: 1,
      evaluatedAt: 1_767_000_000_000,
      verdict: 'complete',
      canMarkCompleted: true,
      wouldHaveBlocked: false,
      blockers: [],
      blockerCodes: [],
      remainingStepIndexes: [],
      counts: { planned: 2, completed: 2, queued: 0, running: 0, failed: 0, blocked: 0 },
      trajectory: null,
    });
    expect(record?.efficiency.stepAttemptsTotal).toBe(2);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith(record);
  });

  it('未完了なら incomplete と理由コードを記録する（止めはしない）', () => {
    const record = observeAgentRunCompletionGateShadow({
      plan: completeInput.plan,
      stepsState: [state(0, 'completed'), state(1, 'queued')],
      enabled: true,
    });
    expect(record?.verdict).toBe('incomplete');
    expect(record?.wouldHaveBlocked).toBe(true);
    expect(record?.blockerCodes).toEqual(['STEP_NOT_COMPLETED']);
    expect(record?.remainingStepIndexes).toEqual([1]);
  });

  it('構造異常は invalid、blockerCodes は重複を除く', () => {
    const record = observeAgentRunCompletionGateShadow({
      plan: [planStep('file_reader'), planStep('file_writer', [0])],
      stepsState: [state(0, 'completed', 0), state(1, 'completed', 0)],
      enabled: true,
    });
    expect(record?.verdict).toBe('invalid');
    expect(record?.blockers).toHaveLength(2);
    expect(record?.blockerCodes).toEqual(['STEP_COMPLETED_WITHOUT_ATTEMPT']);
  });

  it('軌跡を渡せば trajectory 要約も記録する', () => {
    const record = observeAgentRunCompletionGateShadow({
      ...completeInput,
      executedToolNames: ['web_search_grounding'],
      enabled: true,
    });
    expect(record?.trajectory?.inOrder).toBe(false);
    expect(record?.blockerCodes).toEqual(['TRAJECTORY_STEP_MISSING']);
    expect(record?.wouldHaveBlocked).toBe(true);
  });

  it('記録に plan params 等の中身を含めない', () => {
    const marker = 'SHADOW-LEAK-MARKER';
    const record = observeAgentRunCompletionGateShadow({
      plan: [planStep('file_reader', [], { path: marker })],
      stepsState: [{ ...state(0, 'completed'), summary: marker }],
      enabled: true,
    });
    expect(JSON.stringify(record)).not.toContain(marker);
  });

  it('入力を変更しない', () => {
    const input = { ...completeInput, enabled: true as const };
    const snapshot = JSON.stringify(input);
    observeAgentRunCompletionGateShadow(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('sink が同期例外を投げても例外を伝播せず記録を返す', () => {
    const record = observeAgentRunCompletionGateShadow({
      ...completeInput,
      enabled: true,
      sink: () => { throw new Error('sink down'); },
    });
    expect(record?.verdict).toBe('complete');
  });

  it('sink の非同期拒否も握りつぶす（未処理拒否にしない）', async () => {
    const record = observeAgentRunCompletionGateShadow({
      ...completeInput,
      enabled: true,
      sink: () => Promise.reject(new Error('async sink down')),
    });
    expect(record?.verdict).toBe('complete');
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  });

  it('壊れた入力でも例外を投げず SHADOW_EVALUATION_FAILED として記録する', () => {
    const record = observeAgentRunCompletionGateShadow({
      plan: completeInput.plan,
      // Runtime-malformed legacy shape the gate cannot read.
      stepsState: null as unknown as AgentRunStepState[],
      enabled: true,
    });
    expect(record).toMatchObject({
      verdict: 'invalid',
      canMarkCompleted: false,
      wouldHaveBlocked: true,
      blockerCodes: ['SHADOW_EVALUATION_FAILED'],
      shadowErrorCode: 'SHADOW_EVALUATION_FAILED',
      efficiency: null,
    });
  });

  it('時計が壊れていれば evaluatedAt は null（判定は続行）', () => {
    const record = observeAgentRunCompletionGateShadow({
      ...completeInput,
      enabled: true,
      now: () => Number.NaN,
    });
    expect(record?.evaluatedAt).toBeNull();
    expect(record?.verdict).toBe('complete');
  });
});

describe('observeAgentRunCompletionGateShadowFromEnv', () => {
  it('env が true のときだけ記録し、それ以外は null', () => {
    const sink = vi.fn();
    expect(observeAgentRunCompletionGateShadowFromEnv({}, { ...completeInput, sink })).toBeNull();
    expect(sink).not.toHaveBeenCalled();
    const record = observeAgentRunCompletionGateShadowFromEnv(
      { [ORIGIN_AGENT_COMPLETION_GATE_SHADOW_ENABLED_ENV]: 'true' },
      { ...completeInput, sink },
    );
    expect(record?.verdict).toBe('complete');
    expect(sink).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  agentPlanStepInputHash,
  buildStoredAgentPlan,
  clearAgentPlanFromIndexedDB,
  evaluateStoredAgentPlanRestore,
  loadAgentPlanFromIndexedDB,
  saveAgentPlanToIndexedDB,
  withLiveStepStates,
  type StoredAgentPlan,
} from './agentPlanStore';

const basePlan = {
  runId: 'run-1',
  goal: '調べてまとめてください',
  planToken: 'signed-token',
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  selectedTool: 'web_search_grounding',
  params: { query: 'テスト' },
  steps: [
    { toolName: 'web_search_grounding', params: { query: 'テスト' } },
    { toolName: 'document_generator', params: { content: 'まとめる' } },
  ],
  plan: [
    { id: 'task-1', title: '調べる' },
    { id: 'task-2', title: 'まとめる' },
  ],
};

describe('agentPlanStore pure decisions (adjudication 2026-11-29)', () => {
  it('hashes a step input deterministically, independent of param key order', () => {
    const a = agentPlanStepInputHash('document_generator', { content: 'x', title: 'y' });
    const b = agentPlanStepInputHash('document_generator', { title: 'y', content: 'x' });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    // A changed param or a different tool is a different input.
    expect(agentPlanStepInputHash('document_generator', { content: 'x', title: 'z' })).not.toBe(a);
    expect(agentPlanStepInputHash('file_writer', { content: 'x', title: 'y' })).not.toBe(a);
  });

  it('builds the stored form with every step pending and hashed', () => {
    const stored = buildStoredAgentPlan(basePlan, 123);
    expect(stored.planId).toBe('run-1');
    expect(stored.savedAt).toBe(123);
    expect(stored.stepStates.map((state) => state.status)).toEqual(['pending', 'pending']);
    expect(stored.stepStates[0]?.inputHash).toBe(
      agentPlanStepInputHash('web_search_grounding', { query: 'テスト' }),
    );
  });

  it('restores an unexpired, unchanged plan', () => {
    const stored = buildStoredAgentPlan(basePlan, Date.now());
    expect(evaluateStoredAgentPlanRestore(stored, Date.now())).toEqual({ kind: 'restore' });
  });

  it('refuses a plan whose approval window has lapsed', () => {
    const stored = buildStoredAgentPlan(
      { ...basePlan, expiresAt: new Date(Date.now() - 1_000).toISOString() },
      Date.now(),
    );
    expect(evaluateStoredAgentPlanRestore(stored, Date.now())).toEqual({ kind: 'expired' });
  });

  it('refuses a plan whose stored steps were changed under it', () => {
    const stored = buildStoredAgentPlan(basePlan, Date.now());
    const tampered: StoredAgentPlan = {
      ...stored,
      steps: [
        stored.steps[0]!,
        { toolName: 'document_generator', params: { content: 'すり替えられた内容' } },
      ],
    };
    expect(evaluateStoredAgentPlanRestore(tampered, Date.now())).toEqual({ kind: 'input_changed' });
    const truncated: StoredAgentPlan = { ...stored, stepStates: stored.stepStates.slice(0, 1) };
    expect(evaluateStoredAgentPlanRestore(truncated, Date.now())).toEqual({ kind: 'input_changed' });
  });

  it('maps live step statuses onto the stored states, hashes preserved', () => {
    const stored = buildStoredAgentPlan(basePlan, Date.now());
    const updated = withLiveStepStates(stored, ['completed', 'failed']);
    expect(updated.stepStates.map((state) => state.status)).toEqual(['done', 'failed']);
    expect(updated.stepStates.map((state) => state.inputHash)).toEqual(
      stored.stepStates.map((state) => state.inputHash),
    );
    const partial = withLiveStepStates(stored, ['running', undefined]);
    expect(partial.stepStates.map((state) => state.status)).toEqual(['pending', 'pending']);
  });

  it('the IndexedDB surface is fail-soft outside a browser', async () => {
    const stored = buildStoredAgentPlan(basePlan, Date.now());
    await expect(saveAgentPlanToIndexedDB(stored)).resolves.toBeUndefined();
    await expect(loadAgentPlanFromIndexedDB()).resolves.toBeNull();
    await expect(clearAgentPlanFromIndexedDB()).resolves.toBeUndefined();
  });
});

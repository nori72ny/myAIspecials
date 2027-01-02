// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { advanceAgentRun } from './agentRunAdvancer.js';
import type { AgentRunConsumptionStore } from './agentOrchestratorV3.js';
import { InMemoryAgentRunStore } from './agentRunStoreMemory.fixture.js';
import type { AgentRunRecord, AgentRunStore } from './agentRunRecord.js';
import type { AgentRunCompletionGateEnforceRecord } from './agentRunCompletionGateEnforce.js';
import type { ToolName, ToolParams, ToolResult } from './toolRegistry.js';

/**
 * Completion-gate enforce wiring (2027-01-02): the independent
 * switch that actually stops the completion mark. OFF is
 * behavior-identical (no evaluation, no evidence recording when
 * shadow is also off); ON finishes an incomplete/invalid run as
 * failed with the gate error code instead of completed.
 * NOTE: authored in isolation; not yet executed against the
 * advancer (see ENFORCE_WIRING_2027-01-02.md evidence stage).
 */

const OWNER = createHash('sha256').update('enforce-wiring-owner').digest('hex');
const RUN_ID = 'run-enforce-wiring-01';
const DAY_MS = 24 * 60 * 60 * 1_000;

function makeConsumptionStore(): AgentRunConsumptionStore {
  const consumed = new Set<string>();
  return {
    consume: vi.fn(async (runId: string) => {
      if (consumed.has(runId)) return false;
      consumed.add(runId);
      return true;
    }),
  };
}

const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => ({
  ok: true,
  tool: name,
  artifact: `artifact:${name}`,
  message: 'ok',
}));
const okVerifier = async (artifact: string) => ({ ok: true, artifact, attempts: 0 });

async function seedRun(store: AgentRunStore): Promise<AgentRunRecord> {
  const steps: ToolName[] = ['repository_explorer', 'document_generator'];
  const created = await store.create({
    runId: RUN_ID,
    ownerBinding: OWNER,
    goal: 'Enforce wiring test goal',
    status: 'queued',
    plan: steps.map((toolName, index) => ({
      toolName,
      params: {},
      dependsOn: index === 0 ? [] : [index - 1],
    })),
    planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
    stepsState: steps.map((_, index) => ({ id: `task-${index + 1}`, status: 'queued' as const, attempts: 0 })),
    expiresAt: Date.now() + DAY_MS,
  });
  if (!created) throw new Error('seed failed');
  return created;
}

/** Store wrapper whose claim returns a lease record with the given
 * step states / dispatch log overlaid, simulating a run recorded
 * by an earlier advance whose evidence is inconsistent. */
function storeWithClaimOverlay(
  inner: InMemoryAgentRunStore,
  overlay: Partial<AgentRunRecord>,
): AgentRunStore {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'claim') {
        return async (runId: string, driverId: string, leaseSeconds: number) => {
          const lease = await target.claim(runId, driverId, leaseSeconds);
          return lease ? { ...lease, ...overlay } : lease;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const completedStates = (attempts: number) => ([
  { id: 'task-1', status: 'completed' as const, attempts },
  { id: 'task-2', status: 'completed' as const, attempts },
]);

describe('completion-gate enforce wiring in the advancer', () => {
  it('enforce OFF + shadow OFF: completes, no evidence saved, no record', async () => {
    const store = new InMemoryAgentRunStore();
    const seeded = await seedRun(store);
    const sink = vi.fn();
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: false,
        completionGateEnforceEnabled: false,
        completionGateEnforceSink: sink,
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    expect(sink).not.toHaveBeenCalled();
    expect((await store.get(RUN_ID, OWNER))?.dispatchLog).toBeUndefined();
  });

  it('enforce ON alone (shadow OFF): evidence recorded, normal run completes', async () => {
    const store = new InMemoryAgentRunStore();
    const seeded = await seedRun(store);
    const sink = vi.fn();
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: false,
        completionGateEnforceEnabled: true,
        completionGateEnforceSink: sink,
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    expect(sink).not.toHaveBeenCalled();
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.dispatchLog?.map((event) => event.toolName))
      .toEqual(['repository_explorer', 'document_generator']);
  });

  it('enforce ON + trajectory missing a completed step: failed, never completed', async () => {
    const inner = new InMemoryAgentRunStore();
    const seeded = await seedRun(inner);
    const store = storeWithClaimOverlay(inner, {
      stepsState: completedStates(1),
      dispatchLog: [{
        seq: 0, stepIndex: 0, attempt: 1,
        toolName: 'repository_explorer', dispatchedAt: Date.now(),
      }],
    });
    const records: AgentRunCompletionGateEnforceRecord[] = [];
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: false,
        completionGateEnforceEnabled: true,
        completionGateEnforceSink: (record) => { records.push(record); },
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.errorCode).toBe('AGENT_COMPLETION_GATE_INCOMPLETE');
    expect((await inner.get(RUN_ID, OWNER))?.status).toBe('failed');
    expect(records).toHaveLength(1);
    expect(records[0].blockerCodes).toEqual(['TRAJECTORY_STEP_MISSING']);
    expect(JSON.stringify(records[0])).not.toContain('Enforce wiring test goal');
  });

  it('enforce OFF + same inconsistent evidence: completes (switch independence)', async () => {
    const inner = new InMemoryAgentRunStore();
    const seeded = await seedRun(inner);
    const store = storeWithClaimOverlay(inner, {
      stepsState: completedStates(1),
      dispatchLog: [{
        seq: 0, stepIndex: 0, attempt: 1,
        toolName: 'repository_explorer', dispatchedAt: Date.now(),
      }],
    });
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: false,
        completionGateEnforceEnabled: false,
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
  });

  it('enforce ON + completed without attempt: failed as invalid', async () => {
    const inner = new InMemoryAgentRunStore();
    const seeded = await seedRun(inner);
    const store = storeWithClaimOverlay(inner, { stepsState: completedStates(0) });
    const records: AgentRunCompletionGateEnforceRecord[] = [];
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: false,
        completionGateEnforceEnabled: true,
        completionGateEnforceSink: (record) => { records.push(record); },
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.errorCode).toBe('AGENT_COMPLETION_GATE_INVALID');
    expect(records[0].blockerCodes).toEqual(['STEP_COMPLETED_WITHOUT_ATTEMPT']);
  });
});

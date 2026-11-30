import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { advanceAgentRun } from './agentRunAdvancer.js';
import type { AgentRunConsumptionStore } from './agentOrchestratorV3.js';
import { InMemoryAgentRunStore } from './agentRunStoreMemory.fixture.js';
import type { AgentRunRecord, AgentRunStore } from './agentRunRecord.js';
import type { ToolName, ToolParams, ToolResult } from './toolRegistry.js';

/**
 * Stage-1 proof for background continuation (design
 * AGENT_BACKGROUND_CONTINUATION_DESIGN_2026-11-30): a run driven partway
 * by one driver — the browser, in production — is completed by a
 * completely independent driver — the scheduled background worker —
 * after the first driver disappears. The two drivers share nothing but
 * the persisted store: separate dependency objects, separate consumption
 * stores, separate tool executors. Everything the second driver needs
 * (step states, the quota reservation journal, the first step's
 * artifact) must come from the record alone, exactly as it must when
 * the second driver is a different process on a different machine.
 */

const OWNER = createHash('sha256').update('background-continuation-owner').digest('hex');
const RUN_ID = 'run-background-continuation-0001';
const DAY_MS = 24 * 60 * 60 * 1_000;
const LEASE_SECONDS = 120;

function makeConsumptionStore() {
  const consumed = new Set<string>();
  const store: AgentRunConsumptionStore = {
    consume: vi.fn(async (runId: string) => {
      if (consumed.has(runId)) return false;
      consumed.add(runId);
      return true;
    }),
  };
  return store;
}

const okVerifier = async (artifact: string) => ({ ok: true, artifact, attempts: 0 });

async function seedChainRun(store: AgentRunStore, clock: number): Promise<AgentRunRecord> {
  const created = await store.create({
    runId: RUN_ID,
    ownerBinding: OWNER,
    goal: 'Background continuation proof goal',
    status: 'queued',
    plan: [
      { toolName: 'file_reader', params: { path: 'notes.txt' }, dependsOn: [] },
      {
        toolName: 'document_generator',
        params: { contentFromPreviousArtifact: true },
        dependsOn: [0],
        inputFrom: 0,
      },
    ],
    planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
    stepsState: [
      { id: 'task-1', status: 'queued' as const, attempts: 0 },
      { id: 'task-2', status: 'queued' as const, attempts: 0 },
    ],
    expiresAt: clock + DAY_MS,
  });
  if (!created) throw new Error('seed failed');
  return created;
}

describe('background continuation across drivers', () => {
  it('completes a run with a fresh driver after the first driver disappears mid-run', async () => {
    let clock = 1_700_000_000_000;
    const store = new InMemoryAgentRunStore(() => clock);
    const seeded = await seedChainRun(store, clock);

    // Driver A (the browser): its file_reader step takes a minute of
    // clock, so the chunk budget ends the advance after step 1 — the
    // production shape of "the app was closed between chunks".
    const toolA = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => {
      clock += 60_000;
      return { ok: true, tool: name, artifact: 'FILE TEXT', message: 'ok' };
    });
    const first = await advanceAgentRun(
      { runStore: store, consumptionStore: makeConsumptionStore(), runTool: toolA, verifyArtifact: okVerifier, now: () => clock, stepArtifactsEnabled: true },
      seeded,
      'driver-browser-a',
      { budgetMs: 50, leaseSeconds: LEASE_SECONDS },
    );
    expect(first.kind).toBe('progress');
    const midway = await store.get(RUN_ID, OWNER);
    expect(midway?.status).toBe('running');
    expect(midway?.stepsState.map((step) => step.status)).toEqual(['completed', 'queued']);
    // Step 1's artifact is persisted, not held in driver A's memory.
    const persisted = await store.listStepArtifacts(RUN_ID);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.artifact).toBe('FILE TEXT');

    // Driver B (the background worker) is a different process: fresh
    // dependencies, a fresh consumption store, its own tool executor.
    // While driver A's lease is still live it can neither claim the run
    // nor execute anything.
    const consumeB = vi.fn(async (_runId: string) => true);
    const callsB: Array<{ name: ToolName; input: ToolParams }> = [];
    const toolB = vi.fn(async (name: ToolName, input: ToolParams): Promise<ToolResult> => {
      callsB.push({ name, input });
      return { ok: true, tool: name, artifact: JSON.stringify({ content: `doc:${String(input.content)}` }), message: 'ok' };
    });
    const depsB = {
      runStore: store,
      consumptionStore: { consume: consumeB } as AgentRunConsumptionStore,
      runTool: toolB,
      verifyArtifact: okVerifier,
      now: () => clock,
      stepArtifactsEnabled: true,
    };
    const blocked = await advanceAgentRun(depsB, midway!, 'driver-worker-b', { budgetMs: 60_000, leaseSeconds: LEASE_SECONDS });
    expect(blocked.kind).toBe('busy');
    expect(toolB).not.toHaveBeenCalled();

    // The lease lapses (the worker's tick cadence always exceeds it) and
    // driver B takes over from the persisted record alone.
    clock += (LEASE_SECONDS + 1) * 1_000;
    const resumed = await store.get(RUN_ID, OWNER);
    const second = await advanceAgentRun(depsB, resumed!, 'driver-worker-b', { budgetMs: 60_000, leaseSeconds: LEASE_SECONDS });
    expect(second.kind).toBe('completed');
    // Step 2 received step 1's artifact hydrated from the store — the
    // only place it still existed.
    expect(callsB).toHaveLength(1);
    expect(callsB[0]?.name).toBe('document_generator');
    expect(callsB[0]?.input.content).toBe('FILE TEXT');
    // The replay reservation was journaled in the record by driver A,
    // so driver B never re-consumes the run in its own process.
    expect(consumeB).not.toHaveBeenCalled();
    const finished = await store.get(RUN_ID, OWNER);
    expect(finished?.status).toBe('completed');
    expect(finished?.stepsState.map((step) => step.status)).toEqual(['completed', 'completed']);
  });

  it('never advances a held or awaiting-approval run, whoever asks', async () => {
    let clock = 1_700_000_000_000;
    const store = new InMemoryAgentRunStore(() => clock);
    const tool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => ({
      ok: true, tool: name, artifact: 'x', message: 'ok',
    }));
    const deps = {
      runStore: store,
      consumptionStore: makeConsumptionStore(),
      runTool: tool,
      verifyArtifact: okVerifier,
      now: () => clock,
      stepArtifactsEnabled: true,
    };

    // Awaiting approval: approval is a human gate no driver may cross.
    const awaiting = await store.create({
      runId: 'run-background-continuation-0002',
      ownerBinding: OWNER,
      goal: 'Awaiting approval',
      status: 'awaiting_approval',
      plan: [{ toolName: 'file_reader', params: { path: 'notes.txt' }, dependsOn: [] }],
      planDigest: createHash('sha256').update('plan:awaiting').digest('hex'),
      stepsState: [{ id: 'task-1', status: 'queued' as const, attempts: 0 }],
      expiresAt: clock + DAY_MS,
    });
    const awaitingOutcome = await advanceAgentRun(deps, awaiting!, 'driver-worker-b', { budgetMs: 60_000, leaseSeconds: LEASE_SECONDS });
    expect(awaitingOutcome.kind).toBe('not_runnable');

    // Held: a held run must be re-planned and re-approved through the
    // resume flow; the background driver leaves it exactly as parked.
    const queued = await seedChainRun(store, clock);
    const held = await store.transition({
      runId: RUN_ID,
      ownerBinding: OWNER,
      expectedStatus: 'queued',
      nextStatus: 'held',
      expectedVersion: queued.version,
      hold: { reason: 'quota_exhausted', heldSince: clock, resumeCondition: { kind: 'quota_reset', provider: 'origin' }, resumeAttempts: 0 },
    });
    expect(held).not.toBeNull();
    const heldOutcome = await advanceAgentRun(deps, held!, 'driver-worker-b', { budgetMs: 60_000, leaseSeconds: LEASE_SECONDS });
    expect(heldOutcome.kind).toBe('not_runnable');
    expect(tool).not.toHaveBeenCalled();
    const stillHeld = await store.get(RUN_ID, OWNER);
    expect(stillHeld?.status).toBe('held');
  });
});

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  advanceAgentRun,
  buildStepLiveDetail,
  resolveStepParams,
  rowsOutputFromAnalyzerArtifact,
  valueTableFromAnalyzerArtifact,
} from './agentRunAdvancer.js';
import {
  AGENT_RUN_CONSUMPTION_MAX_TTL_MS,
  AGENT_RUN_CONSUMPTION_RESERVATION_TTL_MS,
  type AgentRunConsumptionStore,
} from './agentOrchestratorV3.js';
import { InMemoryAgentRunStore } from './agentRunStoreMemory.fixture.js';
import { InMemoryAgentRunWriteLockStore } from './agentRunWriteLockStoreMemory.fixture.js';
import type { AgentRunRecord, AgentRunStepState, AgentRunStore } from './agentRunRecord.js';
import type { ToolName, ToolParams, ToolResult } from './toolRegistry.js';

const OWNER = createHash('sha256').update('advancer-test-owner').digest('hex');
const RUN_ID = 'run-advancer-0001';
const DAY_MS = 24 * 60 * 60 * 1_000;

function makeConsumptionStore(available = true) {
  const consumed = new Set<string>();
  const store: AgentRunConsumptionStore = {
    consume: vi.fn(async (runId: string) => {
      if (!available || consumed.has(runId)) return false;
      consumed.add(runId);
      return true;
    }),
  };
  return { store, consumed };
}

function makeRunTool(artifacts: Partial<Record<ToolName, string>> = {}) {
  return vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => ({
    ok: true,
    tool: name,
    artifact: artifacts[name] ?? `artifact:${name}`,
    message: 'ok',
  }));
}

const okVerifier = async (artifact: string) => ({ ok: true, artifact, attempts: 0 });

async function seedRun(
  store: AgentRunStore,
  steps: Array<{ toolName: ToolName; params?: ToolParams }>,
  status: 'queued' | 'awaiting_approval' = 'queued',
): Promise<AgentRunRecord> {
  const created = await store.create({
    runId: RUN_ID,
    ownerBinding: OWNER,
    goal: 'Advancer test goal',
    status,
    plan: steps.map((step, index) => ({
      toolName: step.toolName,
      params: step.params ?? {},
      dependsOn: index === 0 ? [] : [index - 1],
      ...(step.params?.contentFromPreviousArtifact === true && index > 0 ? { inputFrom: index - 1 } : {}),
    })),
    planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
    stepsState: steps.map((_, index) => ({ id: `task-${index + 1}`, status: 'queued' as const, attempts: 0 })),
    expiresAt: Date.now() + DAY_MS,
  });
  if (!created) throw new Error('seed failed');
  return created;
}

describe('advanceAgentRun', () => {
  it('completes a two-step run in one advance and reserves consumption once', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore, consumed } = makeConsumptionStore();
    const runTool = makeRunTool();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }, { toolName: 'document_generator' }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    // PR-D1: the completed outcome carries the final step's artifact body
    // finalized by this advance, as a delivery-only hand-off.
    expect(outcome).toMatchObject({ kind: 'completed', artifact: 'artifact:document_generator' });
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(consumed.has(RUN_ID)).toBe(true);
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('completed');
    expect(record?.stepsState.map((step) => step.status)).toEqual(['completed', 'completed']);
    expect(record?.stepsState[0]?.summary).toBe('completed:repository_explorer');
    expect(record?.quotaLedger.origin?.execution_reserved).toBe(1);
    // The persisted record never gains the artifact body.
    expect(JSON.stringify(record)).not.toContain('artifact:document_generator');
    expect(record?.stepsState[1]).not.toHaveProperty('artifact');
  });

  it('reserves replay protection within the consumption store TTL contract', async () => {
    const store = new InMemoryAgentRunStore();
    // A fake that enforces the Postgres store's contract, which the
    // plain in-memory fake historically did not: the reservation expiry
    // must be in the future and at most the shared maximum TTL out.
    // Passing the record's own expiry (a day here; seven days in
    // production) verbatim used to make every advance fail this check.
    const seen: number[] = [];
    const consumptionStore: AgentRunConsumptionStore = {
      consume: vi.fn(async (_runId: string, expiresAt: number) => {
        const nowMs = Date.now();
        if (!Number.isFinite(expiresAt) || expiresAt <= nowMs || expiresAt > nowMs + AGENT_RUN_CONSUMPTION_MAX_TTL_MS) {
          throw new Error('INVALID_AGENT_RUN_EXPIRY');
        }
        seen.push(expiresAt);
        return true;
      }),
    };
    const runTool = makeRunTool();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);

    const before = Date.now();
    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );
    const after = Date.now();

    expect(outcome.kind).toBe('completed');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThanOrEqual(before + AGENT_RUN_CONSUMPTION_RESERVATION_TTL_MS);
    expect(seen[0]).toBeLessThanOrEqual(after + AGENT_RUN_CONSUMPTION_MAX_TTL_MS);
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('completed');
  });

  it('completes without an artifact when this advance finalized no step', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool();
    const created = await store.create({
      runId: RUN_ID,
      ownerBinding: OWNER,
      goal: 'Advancer test goal',
      status: 'queued',
      plan: [{ toolName: 'repository_explorer', params: {}, dependsOn: [] }],
      planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
      stepsState: [{ id: 'task-1', status: 'completed', attempts: 1, artifactRef: 'task-1', summary: 'completed:repository_explorer' }],
      expiresAt: Date.now() + DAY_MS,
    });
    expect(created).not.toBeNull();

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      created!,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    expect(outcome).not.toHaveProperty('artifact');
    expect(runTool).not.toHaveBeenCalled();
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('completed');
  });

  it('stops at the budget between steps and a live lease blocks a second advance', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    let clock = 1_000_000;
    const baseTool = makeRunTool();
    const runTool = vi.fn(async (name: ToolName, input: ToolParams): Promise<ToolResult> => {
      clock += 5;
      return baseTool(name, input);
    });
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }, { toolName: 'document_generator' }]);
    const deps = {
      runStore: store,
      consumptionStore,
      runTool,
      verifyArtifact: okVerifier,
      now: () => clock,
    };

    const first = await advanceAgentRun(deps, seeded, 'driver-alpha-01', { budgetMs: 1 });
    expect(first.kind).toBe('progress');
    expect(first).not.toHaveProperty('artifact');
    expect(runTool).toHaveBeenCalledTimes(1);
    const midway = await store.get(RUN_ID, OWNER);
    expect(midway?.status).toBe('running');
    expect(midway?.stepsState[0]?.status).toBe('completed');
    expect(midway?.stepsState[1]?.status).toBe('queued');

    // The first driver still holds a live lease, so another advance is busy
    // and runs nothing. Resumption after lease expiry is covered separately.
    const second = await advanceAgentRun(deps, midway!, 'driver-alpha-01', { budgetMs: 60_000 });
    expect(second.kind).toBe('busy');
    expect(runTool).toHaveBeenCalledTimes(1);
  });

  it('resumes after the lease expires and does not consume twice', async () => {
    let clock = Date.now();
    const store = new InMemoryAgentRunStore(() => clock);
    const { store: consumptionStore } = makeConsumptionStore();
    const consumeSpy = consumptionStore.consume as ReturnType<typeof vi.fn>;
    const baseTool = makeRunTool();
    const runTool = vi.fn(async (name: ToolName, input: ToolParams): Promise<ToolResult> => {
      clock += 5;
      return baseTool(name, input);
    });
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }, { toolName: 'document_generator' }]);
    const deps = {
      runStore: store,
      consumptionStore,
      runTool,
      verifyArtifact: okVerifier,
      now: () => clock,
    };

    const first = await advanceAgentRun(deps, seeded, 'driver-alpha-01', { budgetMs: 1, leaseSeconds: 30 });
    expect(first.kind).toBe('progress');
    clock += 31_000;
    const recovered = await store.recoverStale(RUN_ID);
    expect(recovered?.status).toBe('queued');
    const second = await advanceAgentRun(deps, recovered!, 'driver-beta-02', { budgetMs: 60_000, leaseSeconds: 30 });
    // The resuming advance delivers the artifact of the step it finalized.
    expect(second).toMatchObject({ kind: 'completed', artifact: 'artifact:document_generator' });
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(consumeSpy).toHaveBeenCalledTimes(1);
  });

  it('fails the run when the shared reservation was already taken', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore(false);
    const runTool = makeRunTool();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_RUN_ALREADY_CONSUMED' });
    expect(runTool).not.toHaveBeenCalled();
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('failed');
  });

  it('refuses to advance without replay protection and leaves the run queued', async () => {
    const store = new InMemoryAgentRunStore();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);

    const outcome = await advanceAgentRun(
      { runStore: store, runTool: makeRunTool(), verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'unavailable', errorCode: 'AGENT_REPLAY_PROTECTION_UNAVAILABLE' });
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('queued');
  });

  it('never advances a non-runnable record (approval pending, terminal)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool();
    const pending = await seedRun(store, [{ toolName: 'repository_explorer' }], 'awaiting_approval');

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      pending,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('not_runnable');
    expect(runTool).not.toHaveBeenCalled();
  });

  it('reports busy while another driver holds a live lease', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);
    const lease = await store.claim(RUN_ID, 'driver-other-99', 120);
    expect(lease).not.toBeNull();

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool: makeRunTool(), verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('busy');
  });

  it('fails the run when a step fails verification', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);

    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore,
        runTool: makeRunTool(),
        verifyArtifact: async (artifact) => ({ ok: false, artifact, attempts: 2 }),
      },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'ARTIFACT_VERIFICATION_FAILED' });
    expect(outcome).not.toHaveProperty('artifact');
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('failed');
    expect(record?.stepsState[0]?.errorCode).toBe('ARTIFACT_VERIFICATION_FAILED');
  });

  it('threads the previous textual artifact into a dataflow step in the same advance', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ file_reader: 'PREVIOUS FILE TEXT' });
    const seeded = await seedRun(store, [
      { toolName: 'file_reader', params: { path: 'README.md' } },
      { toolName: 'document_generator', params: { title: 'Summary', contentFromPreviousArtifact: true } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    const secondCall = runTool.mock.calls[1];
    expect(secondCall?.[0]).toBe('document_generator');
    expect(secondCall?.[1]).toMatchObject({ title: 'Summary', content: 'PREVIOUS FILE TEXT' });
    expect(secondCall?.[1]).not.toHaveProperty('contentFromPreviousArtifact');
  });

  it('fails closed when a dataflow step has no artifact from this advance', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool();
    const seeded = await seedRun(store, [
      { toolName: 'document_generator', params: { title: 'Only step', contentFromPreviousArtifact: true } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_STEP_INPUT_UNAVAILABLE' });
    expect(runTool).not.toHaveBeenCalled();
  });

  it('preserves the tool failure code embedded in its message instead of reporting a verification failure', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName): Promise<ToolResult> => ({
      ok: false,
      tool: name,
      message: 'Grounded research failed closed (NO_RESULTS).',
    }));
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '猫の平均寿命' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'NO_RESULTS' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('failed');
    expect(record?.stepsState[0]?.errorCode).toBe('NO_RESULTS');
  });

  it('preserves a bare tool failure code verbatim', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName): Promise<ToolResult> => ({
      ok: false,
      tool: name,
      message: 'AGENT_DOCUMENT_PARAMS_INVALID',
    }));
    const seeded = await seedRun(store, [{ toolName: 'document_generator' }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_DOCUMENT_PARAMS_INVALID' });
    expect((await store.get(RUN_ID, OWNER))?.stepsState[0]?.errorCode).toBe('AGENT_DOCUMENT_PARAMS_INVALID');
  });

  it('collapses a tool failure message without a code token to TOOL_EXECUTION_FAILED', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName): Promise<ToolResult> => ({
      ok: false,
      tool: name,
      message: 'A research query is required.',
    }));
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: {} }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'TOOL_EXECUTION_FAILED' });
    expect((await store.get(RUN_ID, OWNER))?.stepsState[0]?.errorCode).toBe('TOOL_EXECUTION_FAILED');
  });

  it('keeps ARTIFACT_VERIFICATION_FAILED when the tool ran but produced no verifiable artifact', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName): Promise<ToolResult> => ({ ok: true, tool: name, message: 'ok' }));
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'ARTIFACT_VERIFICATION_FAILED' });
    expect((await store.get(RUN_ID, OWNER))?.stepsState[0]?.errorCode).toBe('ARTIFACT_VERIFICATION_FAILED');
  });

  it('runs the repository completion gate for file_writer plans', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedRun(store, [{ toolName: 'file_writer', params: { path: 'src/example.ts', content: 'export {};' } }]);

    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore,
        writeLockStore: new InMemoryAgentRunWriteLockStore(),
        runTool: makeRunTool(),
        verifyArtifact: okVerifier,
        verifyCompletion: async () => ({ ok: false }),
      },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'COMPLETION_VERIFICATION_FAILED' });
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('failed');
  });

  it('records live detail for a research step: timing, the executed query and up to three truncated sources (PR-L1)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        { title: 't'.repeat(150), url: 'https://example.jp/1', excerpt: 'e'.repeat(200), domain: 'example.jp', evidenceLevel: 'extracted', sourceAuthority: null, freshness: 'recent' },
        { title: 'Second', url: 'https://example.jp/2', excerpt: 'short', domain: 'example.jp' },
        { title: 'Third', url: 'https://example.jp/3', excerpt: 'short', domain: 'example.jp' },
        { title: 'Fourth', url: 'https://example.jp/4', excerpt: 'short', domain: 'example.jp' },
        { title: 'Fifth', url: 'https://example.jp/5', excerpt: 'short', domain: 'example.jp' },
      ],
    });
    const runTool = makeRunTool({ web_search_grounding: artifact });
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '富士山の標高' } }]);

    const before = Date.now();
    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );
    const after = Date.now();

    expect(outcome.kind).toBe('completed');
    const detail = (await store.get(RUN_ID, OWNER))?.stepsState[0]?.liveDetail;
    expect(detail?.query).toBe('富士山の標高');
    expect(detail?.startedAt).toBeGreaterThanOrEqual(before);
    expect(detail?.finishedAt).toBeLessThanOrEqual(after);
    expect(detail?.finishedAt).toBeGreaterThanOrEqual(detail?.startedAt ?? 0);
    expect(detail?.sources).toHaveLength(3);
    expect(detail?.sources?.[0]).toEqual({
      title: 't'.repeat(120),
      url: 'https://example.jp/1',
      domain: 'example.jp',
      excerpt: 'e'.repeat(160),
    });
    expect(detail?.sources?.map((source) => source.title)).not.toContain('Fourth');
    // Only the display fields are recorded: provider bookkeeping from the
    // artifact (evidence level, authority, freshness) never enters it.
    expect(JSON.stringify(detail)).not.toContain('evidenceLevel');
    expect(JSON.stringify(detail)).not.toContain('sourceAuthority');
  });

  it('persists the running step with its query before the tool executes, so a live view can show it mid-run (Q17-03)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const artifact = JSON.stringify({
      sources: [{ title: '気象庁 東京の天気', url: 'https://www.jma.go.jp/tokyo', domain: 'jma.go.jp', excerpt: '晴れ' }],
    });
    let duringExecution: AgentRunStepState | undefined;
    const runTool = vi.fn(async (name: ToolName): Promise<ToolResult> => {
      duringExecution = (await store.get(RUN_ID, OWNER))?.stepsState[0];
      return { ok: true, tool: name, artifact, message: 'ok' };
    });
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '東京の天気' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    // While the tool was running, the record already showed the step as
    // running with the query it was searching — and nothing it could
    // not know yet (no finish time, no sources).
    expect(duringExecution?.status).toBe('running');
    expect(duringExecution?.liveDetail?.query).toBe('東京の天気');
    expect(typeof duringExecution?.liveDetail?.startedAt).toBe('number');
    expect(duringExecution?.liveDetail?.finishedAt).toBeUndefined();
    expect(duringExecution?.liveDetail?.sources).toBeUndefined();
    // Completion replaces the start detail, keeping the same startedAt
    // and adding the finish time and the sources actually returned.
    const final = (await store.get(RUN_ID, OWNER))?.stepsState[0];
    expect(final?.status).toBe('completed');
    expect(final?.liveDetail?.startedAt).toBe(duringExecution?.liveDetail?.startedAt);
    expect(typeof final?.liveDetail?.finishedAt).toBe('number');
    expect(final?.liveDetail?.sources).toHaveLength(1);
  });

  it('does not execute the step when the step-start write loses the fence (Q17-03)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const originalUpdateProgress = store.updateProgress.bind(store);
    let stepStateWrites = 0;
    store.updateProgress = async (...args: Parameters<typeof originalUpdateProgress>) => {
      // Fail only the step-start write (the first patch carrying a
      // stepsState); the earlier reservation write goes through.
      if (typeof args[2] === 'object' && args[2] !== null && 'stepsState' in args[2]) {
        stepStateWrites += 1;
        if (stepStateWrites === 1) return false;
      }
      return originalUpdateProgress(...args);
    };
    const runTool = makeRunTool();
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '東京の天気' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('busy');
    expect(runTool).not.toHaveBeenCalled();
    expect((await store.get(RUN_ID, OWNER))?.stepsState[0]?.status).toBe('queued');
  });

  it('records timing-only live detail for a non-research step (PR-L1)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool: makeRunTool(), verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    const detail = (await store.get(RUN_ID, OWNER))?.stepsState[0]?.liveDetail;
    expect(typeof detail?.startedAt).toBe('number');
    expect(typeof detail?.finishedAt).toBe('number');
    expect(detail?.query).toBeUndefined();
    expect(detail?.sources).toBeUndefined();
  });

  it('still completes and persists progress when the research artifact cannot be parsed for live detail (PR-L1 fail-soft)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ web_search_grounding: 'not-json{{{' });
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '猫の平均寿命' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('completed');
    expect(record?.stepsState[0]?.status).toBe('completed');
    const detail = record?.stepsState[0]?.liveDetail;
    expect(detail?.query).toBe('猫の平均寿命');
    expect(typeof detail?.startedAt).toBe('number');
    expect(detail?.sources).toBeUndefined();
  });

  it('drops secret-tripping live fields instead of failing the progress write (PR-L1 fail-soft)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        { title: 'Clean', url: 'https://example.jp/clean', excerpt: 'plain excerpt', domain: 'example.jp' },
        { title: 'Leaky excerpt', url: 'https://example.jp/leaky', excerpt: "the token = 'supersecretvalue' appears here", domain: 'example.jp' },
        { title: "password = 'hunter2' の解説", url: 'https://example.jp/dropped', excerpt: 'short', domain: 'example.jp' },
      ],
    });
    const runTool = makeRunTool({ web_search_grounding: artifact });
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '富士山の標高' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    // Without the fail-soft screening, the steps-state secret check
    // would reject the progress write and fail the whole run.
    expect(outcome.kind).toBe('completed');
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('completed');
    const sources = record?.stepsState[0]?.liveDetail?.sources;
    expect(sources).toHaveLength(2);
    expect(sources?.[0]?.title).toBe('Clean');
    expect(sources?.[1]?.title).toBe('Leaky excerpt');
    expect(sources?.[1]?.excerpt).toBeUndefined();
    expect(JSON.stringify(record)).not.toContain('supersecretvalue');
    expect(JSON.stringify(record)).not.toContain('hunter2');
  });

  it('records the analyzer parse failure (chunk index + reason, no body) in the step live detail (Basel observability)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'AGENT_DATA_OUTPUT_INVALID (chunk 2, parse: row-key-missing)' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 0, chunkCount: 4 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    // The terminal code is still the bare AGENT_DATA_OUTPUT_INVALID.
    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_DATA_OUTPUT_INVALID' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]).toMatchObject({ status: 'failed', errorCode: 'AGENT_DATA_OUTPUT_INVALID' });
    // The live detail says which chunk failed and why — index and
    // reason token only; nothing of any response body is recorded.
    expect(record?.stepsState[1]?.liveDetail?.parseFailure).toEqual({ chunkIndex: 2, reason: 'row-key-missing' });
    expect(JSON.stringify(record?.stepsState[1]?.liveDetail)).not.toContain('rows');
    expect(record?.stepsState[0]?.liveDetail?.parseFailure).toBeUndefined();
  });

  it('records no parse failure for an analyzer failure without the fixed message shape', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'AGENT_DATA_OUTPUT_INVALID' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 0, chunkCount: 4 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_DATA_OUTPUT_INVALID' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]?.liveDetail?.parseFailure).toBeUndefined();
  });

  it('records the analyzer coverage failure breakdown (scope, range, counts, numeric columns) in the step live detail (Basel segment-2 observability)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    // The production-shaped message: human-readable counts first,
    // then the fixed machine-readable parenthetical.
    const message = 'AGENT_DATA_COVERAGE_INSUFFICIENT (対象60件中59件を処理、未処理1件、重複0件、対象外0件、数値不一致1件) (coverage: scope=local, range=0+4, expected=60, covered=59, missing=1, duplicated=0, unexpected=0, numericMismatch=Loss_Amount_CNY)';
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 0, chunkCount: 4 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    // The terminal code is still the bare AGENT_DATA_COVERAGE_INSUFFICIENT.
    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_DATA_COVERAGE_INSUFFICIENT' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]).toMatchObject({ status: 'failed', errorCode: 'AGENT_DATA_COVERAGE_INSUFFICIENT' });
    // The live detail carries the deterministic breakdown only —
    // counts and the disagreeing column's name; no key values, no
    // row data.
    expect(record?.stepsState[1]?.liveDetail?.coverageFailure).toEqual({
      scope: 'local',
      chunkOffset: 0,
      chunkCount: 4,
      expected: 60,
      covered: 59,
      missing: 1,
      duplicated: 0,
      unexpected: 0,
      numericMismatch: ['Loss_Amount_CNY'],
    });
    expect(record?.stepsState[0]?.liveDetail?.coverageFailure).toBeUndefined();
  });

  it('records the per-column sums of an analyzer coverage failure in the step live detail (coverage observability follow-on)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    // The production Basel signature: all 60 keys covered, the one
    // numeric column short by exactly 10,000,000 with no unreadable
    // values — a transcription error, now readable from the record
    // itself instead of being indistinguishable from a notation
    // failure.
    const message = 'AGENT_DATA_COVERAGE_INSUFFICIENT (対象60件中60件を処理、未処理0件、重複0件、対象外0件、数値不一致1件) (coverage: scope=local, range=0+2, expected=60, covered=60, missing=0, duplicated=0, unexpected=0, numericMismatch=Loss_Amount_CNY, numeric=Loss_Amount_CNY:212750000:202750000:-10000000:0)';
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 0, chunkCount: 2 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_DATA_COVERAGE_INSUFFICIENT' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]?.liveDetail?.coverageFailure).toEqual({
      scope: 'local',
      chunkOffset: 0,
      chunkCount: 2,
      expected: 60,
      covered: 60,
      missing: 0,
      duplicated: 0,
      unexpected: 0,
      numericMismatch: ['Loss_Amount_CNY'],
      numericDetails: [
        { column: 'Loss_Amount_CNY', expectedSum: 212750000, outputSum: 202750000, difference: -10000000, unparseableCount: 0 },
      ],
    });
  });

  it('records no coverage failure for an analyzer coverage failure without the fixed message shape', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'AGENT_DATA_COVERAGE_INSUFFICIENT' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 0, chunkCount: 4 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_DATA_COVERAGE_INSUFFICIENT' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]?.liveDetail?.coverageFailure).toBeUndefined();
  });

  it('records the failover attempts of the failed dispatch in the step live detail (AGORA observability)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'PROVIDER_TIMEOUT (attempts: cloudflare-workers-ai-free|@cf/openai/gpt-oss-120b|availability-error|PROVIDER_TIMEOUT|25000|2; groq-free|openai/gpt-oss-120b|failed|PROVIDER_TIMEOUT|45000|1)' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 4, chunkCount: 2 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    // The terminal code is still the bare PROVIDER_TIMEOUT.
    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_TIMEOUT' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]).toMatchObject({ status: 'failed', errorCode: 'PROVIDER_TIMEOUT' });
    // The live detail now says which routes the failing dispatch
    // tried, how each attempt ended and how long it took — the
    // breakdown the AGORA timeout diagnosis could not recover.
    expect(record?.stepsState[1]?.liveDetail?.providerAttempts).toEqual([
      { providerId: 'cloudflare-workers-ai-free', modelId: '@cf/openai/gpt-oss-120b', outcome: 'availability-error', errorCode: 'PROVIDER_TIMEOUT', durationMs: 25_000, transportRequestCount: 2 },
      { providerId: 'groq-free', modelId: 'openai/gpt-oss-120b', outcome: 'failed', errorCode: 'PROVIDER_TIMEOUT', durationMs: 45_000, transportRequestCount: 1 },
    ]);
    expect(record?.stepsState[0]?.liveDetail?.providerAttempts).toBeUndefined();
  });

  it('records no provider attempts for an analyzer failure without the fixed message shape, and drops malformed entries', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'PROVIDER_TIMEOUT (attempts: groq-free|openai/gpt-oss-120b|failed|PROVIDER_TIMEOUT|45000|1; bad entry; groq-free|openai/gpt-oss-120b|melted|PROVIDER_TIMEOUT|1|1)' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 4, chunkCount: 2 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_TIMEOUT' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]?.liveDetail?.providerAttempts).toEqual([
      { providerId: 'groq-free', modelId: 'openai/gpt-oss-120b', outcome: 'failed', errorCode: 'PROVIDER_TIMEOUT', durationMs: 45_000, transportRequestCount: 1 },
    ]);
  });

  it('records the final failure\'s finish reason and reasoning tokens in the step live detail (Basel 案C)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'PROVIDER_INVALID_RESPONSE (attempts: groq-free|openai/gpt-oss-120b|failed|PROVIDER_INVALID_RESPONSE|12000|1) (finish: length; reasoningTokens: 2400)' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'attachment_analyzer', params: { outputKind: 'rows', chunkOffset: 4, chunkCount: 2 } },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_INVALID_RESPONSE' });
    const record = await store.get(RUN_ID, OWNER);
    // The message's detail parenthetical round-trips into the
    // record: the next Basel-shaped failure can be subtyped from
    // the record alone — length-limited, budget spent on
    // reasoning — instead of expiring with the provider logs.
    expect(record?.stepsState[1]?.liveDetail?.providerFailureDetail).toEqual({
      finishReason: 'length',
      reasoningTokens: 2400,
    });
    expect(record?.stepsState[0]?.liveDetail?.providerFailureDetail).toBeUndefined();
  });

  it('records no provider failure detail when the message carries none, and drops malformed fields (Basel 案C)', async () => {
    const bare = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: undefined,
      failureMessage: 'PROVIDER_TIMEOUT (attempts: groq-free|openai/gpt-oss-120b|failed|PROVIDER_TIMEOUT|45000|1)',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(bare?.providerAttempts).toHaveLength(1);
    expect(bare?.providerFailureDetail).toBeUndefined();

    const partial = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: undefined,
      failureMessage: 'PROVIDER_INVALID_RESPONSE (finish: length; reasoningTokens: lots)',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(partial?.providerFailureDetail).toEqual({ finishReason: 'length' });

    const malformed = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: undefined,
      failureMessage: 'PROVIDER_INVALID_RESPONSE (finish: banana; reasoningTokens: -5)',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(malformed?.providerFailureDetail).toBeUndefined();
  });

  it('records the throwing step as failed with the restored code when a tool throws', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    // A tool that throws instead of returning ok:false — the
    // production shape of the repository writer failing on the
    // read-only deployment bundle (ALE attempt 3). The exception
    // escapes the step loop; the run must still record which step
    // failed and why, instead of leaving it queued with no code.
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => {
      if (name === 'file_writer') throw new Error('AGENT_REPOSITORY_WRITE_FAILED');
      return { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' };
    });
    const seeded = await seedRun(store, [
      { toolName: 'repository_explorer' },
      { toolName: 'file_writer', params: { path: 'artifacts/attachment-result.md', content: 'composed result' } },
    ]);

    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore,
        writeLockStore: new InMemoryAgentRunWriteLockStore(),
        runTool,
        verifyArtifact: okVerifier,
      },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_REPOSITORY_WRITE_FAILED' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('failed');
    expect(record?.stepsState[0]?.status).toBe('completed');
    expect(record?.stepsState[1]?.status).toBe('failed');
    expect(record?.stepsState[1]?.errorCode).toBe('AGENT_REPOSITORY_WRITE_FAILED');
  });
});

describe('resolveStepParams raw bundle resolution (artifact format)', () => {
  const bundle = JSON.stringify({ kind: 'data-analysis', outputKind: 'findings', findings: [] });
  const rendered = '- 所見1';
  const lookup = {
    previousText: rendered,
    byStep: new Map([[1, rendered]]),
    rawByStep: new Map([[1, bundle]]),
  };

  it('gives a structured document step the raw analyzer bundle', () => {
    const resolved = resolveStepParams(
      { toolName: 'document_generator', params: { format: 'json', jsonTopLevelKeys: ['root_causes'], contentFromStep: 1 } },
      lookup,
    );
    expect(resolved).toEqual({ params: { format: 'json', jsonTopLevelKeys: ['root_causes'], content: bundle } });
  });

  it('keeps giving a plain document step the rendered text', () => {
    const resolved = resolveStepParams(
      { toolName: 'document_generator', params: { format: 'markdown', contentFromStep: 1 } },
      lookup,
    );
    expect(resolved).toEqual({ params: { format: 'markdown', content: rendered } });
  });

  it('fails closed when a structured document step names a step with no raw bundle', () => {
    const resolved = resolveStepParams(
      { toolName: 'document_generator', params: { format: 'json', jsonTopLevelKeys: ['root_causes'], contentFromStep: 2 } },
      lookup,
    );
    expect(resolved).toEqual({ error: 'AGENT_STEP_INPUT_UNAVAILABLE' });
  });

  it('gives a multi-file role document step the raw analyzer bundle (対策6)', () => {
    const resolved = resolveStepParams(
      { toolName: 'document_generator', params: { outputRole: 'rows-csv', outputFilename: 'classified_events.csv', contentFromStep: 1 } },
      lookup,
    );
    expect(resolved).toEqual({
      params: { outputRole: 'rows-csv', outputFilename: 'classified_events.csv', content: bundle },
    });
  });

  it('gives a research-synthesis document step the raw sources artifact (audit 2026-12-07)', () => {
    const sourcesArtifact = JSON.stringify({ provider: 'Tavily', sources: [{ title: 't', url: 'https://example.com', excerpt: 'e' }] });
    const synthesisLookup = {
      previousText: undefined,
      byStep: new Map<number, string>(),
      rawByStep: new Map([[0, sourcesArtifact]]),
    };
    const resolved = resolveStepParams(
      { toolName: 'document_generator', params: { format: 'markdown', synthesisSource: 'research', contentFromStep: 0 } },
      synthesisLookup,
    );
    expect(resolved).toEqual({
      params: { format: 'markdown', synthesisSource: 'research', content: sourcesArtifact },
    });
  });
});

describe('advanceAgentRun rate-limit hold (design CAPACITY_RATE_LIMIT_QUANTIFICATION_2026-11-22 §2-B)', () => {
  const rateLimitedTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => ({
    ok: false,
    tool: name,
    message: 'PROVIDER_RATE_LIMITED',
  }));

  /** Succeeds for every step except the analyzer, which is rate-limited. */
  const analyzerRateLimitedTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
    name === 'attachment_analyzer'
      ? { ok: false, tool: name, message: 'PROVIDER_RATE_LIMITED' }
      : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
  ));

  async function seedAnalyzerRun(
    store: AgentRunStore,
    stepsState?: AgentRunRecord['stepsState'],
  ): Promise<AgentRunRecord> {
    const created = await store.create({
      runId: RUN_ID,
      ownerBinding: OWNER,
      goal: 'Advancer rate-limit hold test goal',
      status: 'queued',
      plan: [
        { toolName: 'repository_explorer', params: {}, dependsOn: [] },
        { toolName: 'attachment_analyzer', params: { outputKind: 'findings', chunkOffset: 0, chunkCount: 4 }, dependsOn: [0] },
      ],
      planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
      stepsState: stepsState ?? [
        { id: 'task-1', status: 'queued' as const, attempts: 0 },
        { id: 'task-2', status: 'queued' as const, attempts: 0 },
      ],
      expiresAt: Date.now() + DAY_MS,
    });
    if (!created) throw new Error('seed failed');
    return created;
  }

  it('with the switch OFF (default), a rate-limited analyzer step fails the run exactly as before', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'PROVIDER_RATE_LIMITED' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedAnalyzerRun(store);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('failed');
    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_RATE_LIMITED' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('failed');
    expect(record?.stepsState[1]).toMatchObject({ status: 'failed', attempts: 1, errorCode: 'PROVIDER_RATE_LIMITED' });
    expect(record?.stepsState[1]?.rateLimitHolds).toBeUndefined();
  });

  it('with the switch ON, a rate-limited analyzer step parks the run as held instead of failing it', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer'
        ? { ok: false, tool: name, message: 'PROVIDER_RATE_LIMITED' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedAnalyzerRun(store);
    const fixedNow = Date.now();

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true, now: () => fixedNow },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('rate_limited');
    expect(outcome).toMatchObject({ kind: 'rate_limited', retryAt: fixedNow + 60_000 });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('held');
    expect(record?.hold).toEqual({
      reason: 'rate_limited',
      resumeCondition: { kind: 'at_time', at: fixedNow + 60_000 },
      heldSince: fixedNow,
      resumeAttempts: 0,
    });
    // The completed step stays completed; the parked step returns to
    // queued with its pre-execution attempt count, the provider code
    // kept, and its park count incremented.
    expect(record?.stepsState[0]).toMatchObject({ status: 'completed', attempts: 1 });
    expect(record?.stepsState[1]).toMatchObject({
      status: 'queued',
      attempts: 0,
      errorCode: 'PROVIDER_RATE_LIMITED',
      rateLimitHolds: 1,
    });
    // The executed step's declared charge stays journaled (the ledger
    // counts attempts, not outcomes). The seeded step declares 4
    // chunks, but the charge is capped at the 2-chunk segment size.
    expect(record?.quotaLedger['origin-llm']?.calls).toBe(2);
  });

  it('resumes the parked run through the §8 flow and completes it from the parked step', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    let analyzerFails = true;
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => (
      name === 'attachment_analyzer' && analyzerFails
        ? { ok: false, tool: name, message: 'PROVIDER_RATE_LIMITED' }
        : { ok: true, tool: name, artifact: `artifact:${name}`, message: 'ok' }
    ));
    const seeded = await seedAnalyzerRun(store);
    const parked = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true },
      seeded,
      'driver-alpha-01',
    );
    expect(parked.kind).toBe('rate_limited');

    // §8 resume: held -> awaiting_approval -> queued, fresh approval
    // each time; the record's progress is never rewritten by the
    // transitions themselves.
    const held = await store.get(RUN_ID, OWNER);
    if (!held) throw new Error('held record missing');
    const awaiting = await store.transition({
      runId: RUN_ID,
      ownerBinding: OWNER,
      expectedStatus: 'held',
      expectedVersion: held.version,
      nextStatus: 'awaiting_approval',
      approvalDeadlineAt: Date.now() + 10 * 60_000,
    });
    if (!awaiting) throw new Error('held -> awaiting_approval failed');
    const queued = await store.transition({
      runId: RUN_ID,
      ownerBinding: OWNER,
      expectedStatus: 'awaiting_approval',
      expectedVersion: awaiting.version,
      nextStatus: 'queued',
    });
    if (!queued) throw new Error('awaiting_approval -> queued failed');
    expect(queued.stepsState[1]).toMatchObject({ status: 'queued', attempts: 0, rateLimitHolds: 1 });

    analyzerFails = false;
    runTool.mockClear();
    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true },
      queued,
      'driver-alpha-02',
    );

    expect(outcome.kind).toBe('completed');
    // Only the parked step re-executed; the completed step did not.
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(runTool).toHaveBeenCalledWith('attachment_analyzer', expect.anything());
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('completed');
    expect(record?.stepsState.map((step) => step.status)).toEqual(['completed', 'completed']);
  });

  it('fails terminally once the step has been parked the maximum number of times', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedAnalyzerRun(store, [
      { id: 'task-1', status: 'completed', attempts: 1, artifactRef: 'task-1', summary: 'completed:repository_explorer' },
      { id: 'task-2', status: 'queued', attempts: 0, rateLimitHolds: 5 },
    ]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool: rateLimitedTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('failed');
    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_RATE_LIMITED' });
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('failed');
    expect(record?.hold).toBeNull();
  });

  it('fails terminally when the run is older than the hold elapsed cap', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedAnalyzerRun(store);
    const future = Date.now() + 61 * 60_000;

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool: analyzerRateLimitedTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true, now: () => future },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('failed');
    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_RATE_LIMITED' });
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('failed');
  });

  it('parks only analyzer steps and only on PROVIDER_RATE_LIMITED', async () => {
    // A non-analyzer step failing with the same code still fails.
    const storeA = new InMemoryAgentRunStore();
    const { store: consumptionA } = makeConsumptionStore();
    const seededA = await seedRun(storeA, [{ toolName: 'document_generator' }]);
    const outcomeA = await advanceAgentRun(
      { runStore: storeA, consumptionStore: consumptionA, runTool: rateLimitedTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true },
      seededA,
      'driver-alpha-01',
    );
    expect(outcomeA.kind).toBe('failed');
    expect((await storeA.get(RUN_ID, OWNER))?.status).toBe('failed');

    // An analyzer step failing with another transient code still fails.
    const storeB = new InMemoryAgentRunStore();
    const { store: consumptionB } = makeConsumptionStore();
    const unavailableTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => ({
      ok: false,
      tool: name,
      message: 'PROVIDER_UNAVAILABLE',
    }));
    const seededB = await seedAnalyzerRun(storeB);
    const outcomeB = await advanceAgentRun(
      { runStore: storeB, consumptionStore: consumptionB, runTool: unavailableTool, verifyArtifact: okVerifier, rateLimitHoldEnabled: true },
      seededB,
      'driver-alpha-01',
    );
    expect(outcomeB.kind).toBe('failed');
    expect(outcomeB).toMatchObject({ kind: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' });
    expect((await storeB.get(RUN_ID, OWNER))?.status).toBe('failed');
  });

  it('honors the env switch when the deps override is absent', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const seeded = await seedAnalyzerRun(store);
    process.env.ORIGIN_AGENT_RATE_LIMIT_HOLD_ENABLED = 'true';
    try {
      const outcome = await advanceAgentRun(
        { runStore: store, consumptionStore, runTool: analyzerRateLimitedTool, verifyArtifact: okVerifier },
        seeded,
        'driver-alpha-01',
      );
      expect(outcome.kind).toBe('rate_limited');
    } finally {
      delete process.env.ORIGIN_AGENT_RATE_LIMIT_HOLD_ENABLED;
    }
  });
});

describe('step live detail: reconciliation summary (misreading countermeasure)', () => {
  it('surfaces the reconciler summary from the step artifact', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        reconciliation: { mode: 'enforce', candidateCount: 3, keptCount: 2, droppedCount: 1, pickedUpCount: 1 },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.reconciliation).toEqual({
      mode: 'enforce', candidateCount: 3, keptCount: 2, droppedCount: 1, pickedUpCount: 1,
    });
  });

  it('omits the field when the artifact carries no reconciliation block', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({ kind: 'data-analysis' }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.reconciliation).toBeUndefined();
  });

  it('surfaces the failure reason code of a failed reconciliation (D4)', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        reconciliation: {
          mode: 'shadow', candidateCount: 2, keptCount: 0, droppedCount: 0, pickedUpCount: 0,
          failed: true, failureCode: 'PROVIDER_INVALID_RESPONSE',
        },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.reconciliation).toEqual({
      mode: 'shadow', candidateCount: 2, keptCount: 0, droppedCount: 0, pickedUpCount: 0,
      failed: true, failureCode: 'PROVIDER_INVALID_RESPONSE',
    });
  });

  it('drops a malformed failure code fail-soft and never projects one without a failure (D4)', () => {
    const malformed = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        reconciliation: {
          mode: 'shadow', candidateCount: 2, keptCount: 0, droppedCount: 0, pickedUpCount: 0,
          failed: true, failureCode: 'not a code!',
        },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(malformed?.reconciliation?.failed).toBe(true);
    expect(malformed?.reconciliation?.failureCode).toBeUndefined();
    const unfailed = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        reconciliation: {
          mode: 'shadow', candidateCount: 2, keptCount: 1, droppedCount: 1, pickedUpCount: 0,
          failureCode: 'PROVIDER_INVALID_RESPONSE',
        },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(unfailed?.reconciliation?.failureCode).toBeUndefined();
  });
});
describe('step live detail: analyzer execution trace (coverage observability follow-on)', () => {
  it('surfaces the execution trace from the failure message parenthetical', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: undefined,
      failureMessage: 'AGENT_DATA_OUTPUT_INVALID (chunk 3, parse: row-key-missing) (execution: servings=groq-free|openai/gpt-oss-120b; repair=1)',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.parseFailure).toEqual({ chunkIndex: 3, reason: 'row-key-missing' });
    expect(detail?.analyzerExecution).toEqual({
      servings: [{ providerId: 'groq-free', modelId: 'openai/gpt-oss-120b' }],
      repairRetried: true,
    });
  });

  it('surfaces the execution trace of a provider-failed first dispatch in the same shape (D8)', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: undefined,
      // The production Basel failure message after D8: the first
      // dispatch died on an invalid response, and the exercised
      // route rides the execution segment alongside the attempts.
      failureMessage: 'PROVIDER_INVALID_RESPONSE (attempts: cloudflare-workers-ai-free|@cf/google/gemma-4-26b-a4b-it|failed|PROVIDER_INVALID_RESPONSE|22895|4) (execution: servings=cloudflare-workers-ai-free|@cf/google/gemma-4-26b-a4b-it; repair=0)',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.providerAttempts).toEqual([
      { providerId: 'cloudflare-workers-ai-free', modelId: '@cf/google/gemma-4-26b-a4b-it', outcome: 'failed', errorCode: 'PROVIDER_INVALID_RESPONSE', durationMs: 22_895, transportRequestCount: 4 },
    ]);
    expect(detail?.analyzerExecution).toEqual({
      servings: [{ providerId: 'cloudflare-workers-ai-free', modelId: '@cf/google/gemma-4-26b-a4b-it' }],
      repairRetried: false,
    });
  });

  it('surfaces the execution trace from the success artifact execution block', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        execution: { servings: [{ providerId: 'cloudflare-workers-ai-free', modelId: '@cf/openai/gpt-oss-120b' }], repairRetried: false },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.analyzerExecution).toEqual({
      servings: [{ providerId: 'cloudflare-workers-ai-free', modelId: '@cf/openai/gpt-oss-120b' }],
      repairRetried: false,
    });
  });

  it('omits the trace when neither carrier is present or the shapes are malformed', () => {
    const bare = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: JSON.stringify({ kind: 'data-analysis' }),
      failureMessage: 'AGENT_DATA_OUTPUT_INVALID',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(bare?.analyzerExecution).toBeUndefined();
    const poisoned = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: JSON.stringify({ execution: { servings: [{ providerId: 'Bad Provider' }], repairRetried: 'yes' } }),
      failureMessage: 'PROVIDER_TIMEOUT (execution: servings=bad provider|m; repair=1)',
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(poisoned?.analyzerExecution).toBeUndefined();
  });
});

describe('step live detail: wave-1 observability (対策1(a)(c)(d))', () => {
  it('surfaces the kept/dropped indexes from the reconciler artifact', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        reconciliation: {
          mode: 'shadow', candidateCount: 0, keptCount: 2, droppedCount: 3, pickedUpCount: 0,
          keptIndexes: [0, 3],
          droppedIndexes: [
            { index: 1, reason: 'agreement-mismatch' },
            { index: 2, reason: 'abbreviation' },
            { index: 4, reason: 'boilerplate' },
          ],
        },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.reconciliation?.keptIndexes).toEqual([0, 3]);
    expect(detail?.reconciliation?.droppedIndexes).toEqual([
      { index: 1, reason: 'agreement-mismatch' },
      { index: 2, reason: 'abbreviation' },
      { index: 4, reason: 'boilerplate' },
    ]);
  });

  it('projects a bundle without index lists exactly as before (unjudged or older bundle)', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_reconciler',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        reconciliation: { mode: 'shadow', candidateCount: 1, keptCount: 2, droppedCount: 0, pickedUpCount: 0, failed: true },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.reconciliation).toEqual({
      mode: 'shadow', candidateCount: 1, keptCount: 2, droppedCount: 0, pickedUpCount: 0, failed: true,
    });
  });

  it('reads the column set back from a final rows bundle only', () => {
    const finalBundle = JSON.stringify({
      kind: 'data-analysis',
      outputKind: 'rows',
      rows: [
        { Event_ID: 'OR001', Loss_Event_Category: 'EL1', Business_Line: 'BL2', Loss_Amount_CNY: '100' },
        { Event_ID: 'OR002', Loss_Event_Category: 'EL4', Business_Line: 'BL7', Loss_Amount_CNY: '200' },
      ],
      coverage: { totalChunks: 2, processedChunks: 2, chunkRange: { offset: 0, count: 2 } },
      chunkRange: { offset: 0, count: 2 },
    });
    expect(rowsOutputFromAnalyzerArtifact(finalBundle)).toEqual({
      columns: ['Event_ID', 'Loss_Event_Category', 'Business_Line', 'Loss_Amount_CNY'],
      rowCount: 2,
    });
    // An intermediate bundle (the set not fully processed) must
    // not masquerade as the deliverable's column set.
    const intermediateBundle = JSON.stringify({
      kind: 'data-analysis',
      outputKind: 'rows',
      rows: [{ Event_ID: 'OR001', Loss_Amount_CNY: '100' }],
      coverage: { totalChunks: 3, processedChunks: 2, chunkRange: { offset: 0, count: 2 } },
      chunkRange: { offset: 0, count: 2 },
    });
    expect(rowsOutputFromAnalyzerArtifact(intermediateBundle)).toBeUndefined();
    // A findings bundle carries no rows output.
    const findingsBundle = JSON.stringify({ kind: 'data-analysis', outputKind: 'findings', findings: [] });
    expect(rowsOutputFromAnalyzerArtifact(findingsBundle)).toBeUndefined();
    expect(rowsOutputFromAnalyzerArtifact(undefined)).toBeUndefined();
    expect(rowsOutputFromAnalyzerArtifact('not json')).toBeUndefined();
  });

  it('surfaces the rows output through buildStepLiveDetail', () => {
    const detail = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: JSON.stringify({
        kind: 'data-analysis',
        outputKind: 'rows',
        rows: [{ Event_ID: 'OR001', Loss_Amount_CNY: '100' }],
        coverage: { totalChunks: 1, processedChunks: 1, chunkRange: { offset: 0, count: 1 } },
        chunkRange: { offset: 0, count: 1 },
      }),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.rowsOutput).toEqual({ columns: ['Event_ID', 'Loss_Amount_CNY'], rowCount: 1 });
  });

  it('reads the value-table summary back from a final audit bundle, fail-soft', () => {
    const bundle = JSON.stringify({
      kind: 'data-analysis',
      outputKind: 'findings',
      valueTable: {
        entryCount: 12,
        groupCount: 6,
        groups: [
          { entity: '买方一', attribute: '金額', entries: 2, distinctValues: 2 },
          { entity: '买方二', attribute: '資金源泉', entries: 2, distinctValues: 1 },
        ],
      },
    });
    expect(valueTableFromAnalyzerArtifact(bundle)).toEqual({
      entryCount: 12,
      groupCount: 6,
      groups: [
        { entity: '买方一', attribute: '金額', entries: 2, distinctValues: 2 },
        { entity: '买方二', attribute: '資金源泉', entries: 2, distinctValues: 1 },
      ],
    });
    expect(valueTableFromAnalyzerArtifact(JSON.stringify({ kind: 'data-analysis' }))).toBeUndefined();
    expect(valueTableFromAnalyzerArtifact(JSON.stringify({ valueTable: { entryCount: 'x' } }))).toBeUndefined();
    const detail = buildStepLiveDetail({
      toolName: 'attachment_analyzer',
      params: {},
      artifact: bundle,
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
    });
    expect(detail?.valueTable?.entryCount).toBe(12);
  });
});

describe('step timing record (D7 countermeasure A)', () => {
  it('buildStepLiveDetail keeps validated model calls and drops malformed ones', () => {
    const detail = buildStepLiveDetail({
      toolName: 'repository_explorer',
      params: {},
      artifact: undefined,
      startedAt: 1_000,
      finishedAt: 2_000,
      modelCalls: [
        { providerId: 'groq-free', modelId: 'openai/gpt-oss-120b', outcome: 'succeeded', durationMs: 321 },
        { providerId: 'bad provider!', outcome: 'succeeded', durationMs: 1 },
        { providerId: 'groq-free', outcome: 'succeeded', durationMs: -1 },
      ] as never,
    });
    expect(detail?.modelCalls).toEqual([
      { providerId: 'groq-free', modelId: 'openai/gpt-oss-120b', outcome: 'succeeded', durationMs: 321 },
    ]);
  });

  it('records a step\'s model call timings in its persisted live detail', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const timings = [
      { providerId: 'cloudflare-workers-ai-free', outcome: 'failed' as const, errorCode: 'PROVIDER_UNAVAILABLE', durationMs: 100 },
      { providerId: 'groq-free', modelId: 'openai/gpt-oss-120b', outcome: 'succeeded' as const, durationMs: 321 },
      { providerId: 'Bearer supersecretvalue', outcome: 'succeeded' as const, durationMs: 1 },
    ];
    const runTool = vi.fn(async (name: ToolName, _input: ToolParams): Promise<ToolResult> => ({
      ok: true,
      tool: name,
      artifact: `artifact:${name}`,
      message: 'ok',
      modelCallTimings: timings,
    }));
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);
    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    const record = await store.get(RUN_ID, OWNER);
    // The malformed third entry never reaches the record.
    expect(record?.stepsState[0]?.liveDetail?.modelCalls).toEqual([timings[0], timings[1]]);
    expect(JSON.stringify(record?.stepsState[0]?.liveDetail)).not.toContain('supersecretvalue');
  });

  it('records start and finish for a step whose tool throws instead of returning', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = vi.fn(async (): Promise<ToolResult> => {
      throw new Error('REPOSITORY_READ_ONLY');
    });
    const seeded = await seedRun(store, [{ toolName: 'repository_explorer' }]);
    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('failed');
    const record = await store.get(RUN_ID, OWNER);
    const step = record?.stepsState[0];
    expect(step?.status).toBe('failed');
    expect(typeof step?.liveDetail?.startedAt).toBe('number');
    expect(typeof step?.liveDetail?.finishedAt).toBe('number');
    expect(step?.liveDetail?.finishedAt).toBeGreaterThanOrEqual(step?.liveDetail?.startedAt ?? 0);
  });
});

describe('advanceAgentRun answer composition for research-final runs (2026-12-09)', () => {
  const researchArtifact = JSON.stringify({
    provider: 'tavily',
    sources: [
      { title: '首都 – Wikipedia', url: 'https://ja.wikipedia.org/wiki/capital', excerpt: '日本の首都は東京である。', domain: 'ja.wikipedia.org', evidenceLevel: 'extracted', sourceAuthority: null, freshness: 'recent' },
    ],
  });
  const answerBody = '日本の首都は東京です[1]。\n\n- 首都は東京です[1]。\n\n出典\n- 首都 – Wikipedia (https://ja.wikipedia.org/wiki/capital)';

  it('composes the result body at completion, records it on the final step, charges origin-llm once and delivers the answer envelope', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ web_search_grounding: researchArtifact });
    const modelCall = vi.fn(async () => ({ ok: true as const, text: answerBody }));
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '日本の首都' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, toolContext: { modelCall } },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    expect(modelCall).toHaveBeenCalledTimes(1);
    // The delivered artifact is the answer envelope, with the screened
    // sources riding inside as the evidence.
    if (outcome.kind === 'completed') {
      const delivered = JSON.parse(outcome.artifact ?? '{}') as { kind?: string; title?: string; body?: string; sources?: unknown[] };
      expect(delivered.kind).toBe('agent-answer');
      expect(delivered.title).toBe('Advancer test goal');
      expect(delivered.body).toBe(answerBody);
      expect(delivered.sources).toHaveLength(1);
    }
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[0]?.liveDetail?.composedResult).toEqual({
      kind: 'answer',
      title: 'Advancer test goal',
      body: answerBody,
      // The claim gate ran over the composed body and its ledger
      // summary is recorded with the result (2026-12-11).
      numericGate: {
        outcome: 'pass',
        factClaims: 0,
        supported: 0,
        unsupported: 0,
        replacedInConclusion: 0,
        droppedSentences: 0,
        unsupportedRaws: [],
        contradicted: 0,
        insufficient: 0,
        notFound: 0,
        contradictions: 0,
        escalationStages: 1,
        modelCalls: 1,
        escalationQueries: [],
        sufficiencyGaps: ['count'],
      },
    });
    expect(record?.quotaLedger['origin-llm']?.calls).toBe(1);
  });

  it('falls back to the extractive answer when composition fails but a source states the value (2026-12-10)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const populationArtifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        { title: '政府統計の総合窓口', url: 'https://www.e-stat.go.jp/', excerpt: '政府統計の総合窓口です。サイトマップとお問い合わせはこちら。', domain: 'www.e-stat.go.jp', evidenceLevel: 'extracted', sourceAuthority: null, freshness: 'recent' },
        { title: '総人口1億2304万人 - 日本経済新聞', url: 'https://www.nikkei.com/article/example', excerpt: '25年10月1日時点の総人口は1億2304万9524人で、前年同月に比べ51万人減少した。', domain: 'www.nikkei.com', evidenceLevel: 'extracted', sourceAuthority: null, freshness: 'recent' },
      ],
    });
    const runTool = makeRunTool({ web_search_grounding: populationArtifact });
    const modelCall = vi.fn(async () => ({ ok: false as const, code: 'PROVIDER_UNAVAILABLE' }));
    const created = await store.create({
      runId: RUN_ID,
      ownerBinding: OWNER,
      goal: '日本の人口はどのくらいですか',
      status: 'queued',
      plan: [{ toolName: 'web_search_grounding', params: { query: '日本の人口' }, dependsOn: [] }],
      planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
      stepsState: [{ id: 'task-1', status: 'queued' as const, attempts: 0 }],
      expiresAt: Date.now() + DAY_MS,
    });
    if (!created) throw new Error('seed failed');

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, toolContext: { modelCall } },
      created,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      const delivered = JSON.parse(outcome.artifact ?? '{}') as { kind?: string; body?: string };
      expect(delivered.kind).toBe('agent-answer');
      expect(delivered.body).toContain('1億2304万9524人');
    }
    const record = await store.get(RUN_ID, OWNER);
    const composed = record?.stepsState[0]?.liveDetail?.composedResult;
    expect(composed?.kind).toBe('answer');
    // The fallback is deterministic: no origin-llm charge.
    expect(record?.quotaLedger['origin-llm']).toBeUndefined();
  });

  it('completes as evidence-only when composition fails: no charge, sources artifact marked, no body recorded', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ web_search_grounding: researchArtifact });
    const modelCall = vi.fn(async () => ({ ok: false as const, code: 'PROVIDER_UNAVAILABLE' }));
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '日本の首都' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, toolContext: { modelCall } },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      const delivered = JSON.parse(outcome.artifact ?? '{}') as { resultKind?: string; sources?: unknown[] };
      expect(delivered.resultKind).toBe('evidence-only');
      expect(delivered.sources).toHaveLength(1);
    }
    const record = await store.get(RUN_ID, OWNER);
    const composed = record?.stepsState[0]?.liveDetail?.composedResult;
    expect(composed).toEqual({ kind: 'evidence-only', title: 'Advancer test goal' });
    expect(composed).not.toHaveProperty('body');
    expect(record?.quotaLedger['origin-llm']).toBeUndefined();
  });

  it('does not compose for a run whose final step is not research', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool();
    const modelCall = vi.fn(async () => ({ ok: true as const, text: answerBody }));
    const seeded = await seedRun(store, [{ toolName: 'web_search_grounding', params: { query: '日本の首都' } }, { toolName: 'file_reader', params: { path: 'README.md' } }]);

    const outcome = await advanceAgentRun(
      { runStore: store, consumptionStore, runTool, verifyArtifact: okVerifier, toolContext: { modelCall } },
      seeded,
      'driver-alpha-01',
    );

    expect(outcome.kind).toBe('completed');
    expect(modelCall).not.toHaveBeenCalled();
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.stepsState[1]?.liveDetail?.composedResult).toBeUndefined();
    expect(record?.stepsState[0]?.liveDetail?.composedResult).toBeUndefined();
  });
});

describe('coding-job dispatch hold (stage 1, 2026-12-24)', () => {
  const receipt = (jobId?: string) => JSON.stringify({
    kind: 'coding-job',
    ...(jobId ? { jobId } : {}),
    status: 'dispatched',
    completionCertified: false,
  });

  it('parks the run held on the dispatched job instead of failing or completing it', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ code_interpreter: receipt('job-stage1-0001') });
    const seeded = await seedRun(store, [{ toolName: 'code_interpreter', params: { instruction: 'Fix the parser.' } }]);

    // No verifyArtifact stub: the real verifier must still refuse the
    // uncertified receipt (虚偽完了防止は緩めない).
    const outcome = await advanceAgentRun({ runStore: store, consumptionStore, runTool }, seeded, 'driver-alpha-01');

    expect(outcome).toMatchObject({ kind: 'coding_job_dispatched', jobId: 'job-stage1-0001' });
    expect(runTool).toHaveBeenCalledTimes(1);
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('held');
    expect(record?.hold).toMatchObject({
      reason: 'dependency_wait',
      resumeCondition: { kind: 'dependency', targetKind: 'coding_job', targetId: 'job-stage1-0001' },
    });
    expect(record?.stepsState[0]).toMatchObject({
      status: 'blocked',
      errorCode: 'AGENT_CODING_JOB_NOT_CERTIFIED',
      codingJobId: 'job-stage1-0001',
    });

    // A held run is never advanced again from here.
    const again = await advanceAgentRun({ runStore: store, consumptionStore, runTool }, record!, 'driver-alpha-02');
    expect(again.kind).toBe('not_runnable');
    expect(runTool).toHaveBeenCalledTimes(1);
  });

  it('never re-executes a step that already dispatched a job (double-dispatch guard)', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ code_interpreter: receipt('job-stage1-second') });
    const created = await store.create({
      runId: RUN_ID,
      ownerBinding: OWNER,
      goal: 'Advancer test goal',
      status: 'queued',
      plan: [{ toolName: 'code_interpreter', params: { instruction: 'Fix the parser.' }, dependsOn: [] }],
      planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
      stepsState: [{
        id: 'task-1',
        status: 'blocked',
        attempts: 1,
        errorCode: 'AGENT_CODING_JOB_NOT_CERTIFIED',
        codingJobId: 'job-stage1-0001',
      }],
      expiresAt: Date.now() + DAY_MS,
    });
    expect(created).not.toBeNull();

    const outcome = await advanceAgentRun({ runStore: store, consumptionStore, runTool }, created!, 'driver-alpha-01');

    expect(outcome).toMatchObject({ kind: 'coding_job_dispatched', jobId: 'job-stage1-0001' });
    expect(runTool).not.toHaveBeenCalled();
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.status).toBe('held');
    expect(record?.hold?.resumeCondition).toMatchObject({ targetKind: 'coding_job', targetId: 'job-stage1-0001' });
    expect(record?.stepsState[0]?.codingJobId).toBe('job-stage1-0001');
  });

  it('keeps the fail-closed path for a dispatch receipt naming no job', async () => {
    const store = new InMemoryAgentRunStore();
    const { store: consumptionStore } = makeConsumptionStore();
    const runTool = makeRunTool({ code_interpreter: receipt() });
    const seeded = await seedRun(store, [{ toolName: 'code_interpreter', params: { instruction: 'Fix the parser.' } }]);

    const outcome = await advanceAgentRun({ runStore: store, consumptionStore, runTool }, seeded, 'driver-alpha-01');

    expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'AGENT_CODING_JOB_NOT_CERTIFIED' });
    expect((await store.get(RUN_ID, OWNER))?.status).toBe('failed');
  });
});

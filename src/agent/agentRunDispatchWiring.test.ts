// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { QueryResult } from 'pg';
import { advanceAgentRun } from './agentRunAdvancer.js';
import type { AgentRunConsumptionStore } from './agentOrchestratorV3.js';
import { InMemoryAgentRunStore } from './agentRunStoreMemory.fixture.js';
import {
  normalizeAgentRunDispatchLogForWrite,
  type AgentRunRecord,
  type AgentRunStore,
} from './agentRunRecord.js';
import type { AgentRunCompletionGateShadowRecord } from './agentRunCompletionGateShadow.js';
import { PostgresAgentRunStore, type AgentRunSqlExecutor } from './supabaseAgentRunStore.js';
import type { ToolName, ToolParams, ToolResult } from './toolRegistry.js';

/**
 * Dispatch wiring (2027-01-02): advancer append + record save +
 * shadow supply, all behind the completion-gate shadow switch.
 * OFF must be byte-identical to before the wiring; ON is
 * record-only and must never change the run's outcome.
 */

const OWNER = createHash('sha256').update('dispatch-wiring-owner').digest('hex');
const RUN_ID = 'run-dispatch-wiring-01';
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
    goal: 'Dispatch wiring test goal',
    status: 'queued',
    plan: steps.map((toolName, index) => ({
      toolName,
      params: index === 0 ? { query: 'secret-ish param value' } : {},
      dependsOn: index === 0 ? [] : [index - 1],
    })),
    planDigest: createHash('sha256').update(`plan:${RUN_ID}`).digest('hex'),
    stepsState: steps.map((_, index) => ({ id: `task-${index + 1}`, status: 'queued' as const, attempts: 0 })),
    expiresAt: Date.now() + DAY_MS,
  });
  if (!created) throw new Error('seed failed');
  return created;
}

describe('dispatch wiring in the advancer', () => {
  it('shadow OFF: no dispatch log is saved and no shadow record is emitted', async () => {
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
        completionGateShadowSink: sink,
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    expect(sink).not.toHaveBeenCalled();
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.dispatchLog).toBeUndefined();
  });

  it('shadow ON: dispatches are appended, saved, and supplied to the shadow verdict', async () => {
    const store = new InMemoryAgentRunStore();
    const seeded = await seedRun(store);
    const records: AgentRunCompletionGateShadowRecord[] = [];
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: true,
        completionGateShadowSink: (record) => { records.push(record); },
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    const record = await store.get(RUN_ID, OWNER);
    expect(record?.dispatchLog?.map(({ seq, stepIndex, attempt, toolName }) => (
      { seq, stepIndex, attempt, toolName }
    ))).toEqual([
      { seq: 0, stepIndex: 0, attempt: 1, toolName: 'repository_explorer' },
      { seq: 1, stepIndex: 1, attempt: 1, toolName: 'document_generator' },
    ]);
    // Counts, indexes and tool names only: no params, no goal.
    const serialized = JSON.stringify(record?.dispatchLog);
    expect(serialized).not.toContain('secret-ish');
    expect(serialized).not.toContain('Dispatch wiring test goal');
    expect(records).toHaveLength(1);
    expect(records[0].wouldHaveBlocked).toBe(false);
    expect(records[0].trajectory).not.toBeNull();
    expect(records[0].trajectory?.missingPlannedIndexes).toEqual([]);
  });

  it('shadow ON but the dispatch-carrying write throws: the run still completes unchanged', async () => {
    const inner = new InMemoryAgentRunStore();
    const seeded = await seedRun(inner);
    const store: AgentRunStore = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === 'updateProgress') {
          return async (runId: string, driverId: string, patch: Parameters<AgentRunStore['updateProgress']>[2]) => {
            if (patch.dispatchLog !== undefined) throw new Error('AGENT_RUN_DISPATCH_LOG_INVALID');
            return target.updateProgress(runId, driverId, patch);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const records: AgentRunCompletionGateShadowRecord[] = [];
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: true,
        completionGateShadowSink: (record) => { records.push(record); },
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    const record = await inner.get(RUN_ID, OWNER);
    expect(record?.status).toBe('completed');
    expect(record?.dispatchLog).toBeUndefined();
    // Supply fell back to step-evidence derivation, not plan order:
    // trajectory is evaluated from persisted startedAt evidence.
    expect(records).toHaveLength(1);
    expect(records[0].wouldHaveBlocked).toBe(false);
  });

  it('shadow ON resume: a persisted log is continued, not restarted', async () => {
    const inner = new InMemoryAgentRunStore();
    const seeded = await seedRun(inner);
    const store: AgentRunStore = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === 'claim') {
          return async (runId: string, driverId: string, leaseSeconds: number) => {
            const lease = await target.claim(runId, driverId, leaseSeconds);
            if (!lease) return lease;
            // Simulate an earlier shadow-ON advance that dispatched
            // and completed step 0, then stopped.
            return {
              ...lease,
              stepsState: [
                { id: 'task-1', status: 'completed' as const, attempts: 1, artifactRef: 'task-1', summary: 'completed:repository_explorer' },
                { id: 'task-2', status: 'queued' as const, attempts: 0 },
              ],
              dispatchLog: [{
                seq: 0, stepIndex: 0, attempt: 1,
                toolName: 'repository_explorer', dispatchedAt: Date.now() - 1_000,
              }],
            };
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const records: AgentRunCompletionGateShadowRecord[] = [];
    const outcome = await advanceAgentRun(
      {
        runStore: store,
        consumptionStore: makeConsumptionStore(),
        runTool,
        verifyArtifact: okVerifier,
        completionGateShadowEnabled: true,
        completionGateShadowSink: (record) => { records.push(record); },
      },
      seeded,
      'driver-alpha-01',
    );
    expect(outcome.kind).toBe('completed');
    const record = await inner.get(RUN_ID, OWNER);
    expect(record?.dispatchLog?.map((event) => [event.seq, event.stepIndex, event.toolName])).toEqual([
      [0, 0, 'repository_explorer'],
      [1, 1, 'document_generator'],
    ]);
    expect(records[0]?.trajectory?.missingPlannedIndexes).toEqual([]);
  });
});

describe('normalizeAgentRunDispatchLogForWrite', () => {
  it('accepts an exactly well-formed log', () => {
    const log = [{ seq: 0, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: 1 }];
    expect(normalizeAgentRunDispatchLogForWrite(log)).toEqual(log);
    expect(normalizeAgentRunDispatchLogForWrite([])).toEqual([]);
  });

  it('refuses seq mismatches, duplicates and free-text tool names whole', () => {
    expect(() => normalizeAgentRunDispatchLogForWrite([
      { seq: 1, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: 1 },
    ])).toThrow('AGENT_RUN_DISPATCH_LOG_INVALID');
    expect(() => normalizeAgentRunDispatchLogForWrite([
      { seq: 0, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: 1 },
      { seq: 1, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: 2 },
    ])).toThrow('AGENT_RUN_DISPATCH_LOG_INVALID');
    expect(() => normalizeAgentRunDispatchLogForWrite([
      { seq: 0, stepIndex: 0, attempt: 1, toolName: 'not a tool name!', dispatchedAt: 1 },
    ])).toThrow('AGENT_RUN_DISPATCH_LOG_INVALID');
    expect(() => normalizeAgentRunDispatchLogForWrite(undefined))
      .toThrow('AGENT_RUN_DISPATCH_LOG_INVALID');
  });
});

type Row = Record<string, unknown>;
function result<T extends Row>(rows: T[]): QueryResult<T> {
  return { command: 'TEST', rowCount: rows.length, oid: 0, fields: [], rows } as QueryResult<T>;
}
class Recorder implements AgentRunSqlExecutor {
  readonly calls: Array<{ text: string; values: readonly unknown[] }> = [];
  readonly responses: Row[][] = [];
  query<T extends Row = Row>(text: string, values: readonly unknown[] = []): Promise<QueryResult<T>> {
    this.calls.push({ text, values });
    return Promise.resolve(result((this.responses.shift() ?? []) as T[]));
  }
}

const now = 1_700_000_000_000;
function dbRow(overrides: Row = {}): Row {
  return {
    run_id: 'run-12345678-abcd',
    owner_binding: 'a'.repeat(64),
    goal: 'Survey the repository',
    status: 'planning',
    plan: null,
    plan_digest: null,
    steps_state: [],
    parent_run_id: null,
    priority: 0,
    hold: null,
    quota_ledger: {},
    dispatch_log: [],
    prior_resume_attempts: null,
    approval_deadline_ms: null,
    version: 1,
    created_ms: String(now),
    updated_ms: String(now),
    expires_ms: String(now + 3_600_000),
    ...overrides,
  };
}

describe('Postgres store dispatch_log persistence', () => {
  it('updateProgress writes dispatch_log through parameters only', async () => {
    const database = new Recorder();
    database.responses.push([{ run_id: 'run-12345678-abcd' }]);
    const store = new PostgresAgentRunStore(database);
    const log = [{ seq: 0, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: now }];
    await expect(store.updateProgress('run-12345678-abcd', 'driver-alpha-1', { dispatchLog: log }))
      .resolves.toBe(true);
    expect(database.calls[0].text).toContain('dispatch_log = case when $7 then $8::jsonb');
    expect(database.calls[0].values[6]).toBe(true);
    expect(database.calls[0].values[7]).toBe(JSON.stringify(log));
  });

  it('updateProgress with artifacts keeps the shipped parameter numbering', async () => {
    // Regression (PR #2014 CI): dispatch_log first rode at $7/$8 in
    // the artifacts statement too, renumbering the artifact batch
    // ($7 -> $9) and breaking agentRunStepArtifacts.test.ts, which
    // pins the shipped numbering. In that statement the dispatch
    // log rides after the artifact parameters instead.
    const database = new Recorder();
    database.responses.push([{ run_id: 'run-12345678-abcd' }]);
    const store = new PostgresAgentRunStore(database);
    const log = [{ seq: 0, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: now }];
    await expect(store.updateProgress('run-12345678-abcd', 'driver-alpha-1', {
      dispatchLog: log,
      artifacts: [{
        stepIndex: 0,
        stepFingerprint: 'a'.repeat(64),
        attempt: 1,
        artifact: 'first',
      }],
    })).resolves.toBe(true);
    const { text, values } = database.calls[0];
    expect(text).toContain('jsonb_to_recordset($7::jsonb)');
    expect(text).toContain('dispatch_log = case when $10 then $11::jsonb');
    expect(values[9]).toBe(true);
    expect(values[10]).toBe(JSON.stringify(log));
  });

  it('updateProgress refuses a malformed dispatch log before any SQL', async () => {
    const database = new Recorder();
    const store = new PostgresAgentRunStore(database);
    await expect(store.updateProgress('run-12345678-abcd', 'driver-alpha-1', {
      dispatchLog: [{ seq: 3, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: now }],
    })).rejects.toThrow('AGENT_RUN_DISPATCH_LOG_INVALID');
    expect(database.calls).toHaveLength(0);
  });

  it('reads back a well-formed log; malformed or empty degrades to absent', async () => {
    const log = [{ seq: 0, stepIndex: 0, attempt: 1, toolName: 'file_reader', dispatchedAt: now }];
    const database = new Recorder();
    database.responses.push([dbRow({ dispatch_log: log })]);
    database.responses.push([dbRow({ dispatch_log: [{ seq: 9 }] })]);
    database.responses.push([dbRow({ dispatch_log: [] })]);
    const store = new PostgresAgentRunStore(database);
    await expect(store.get('run-12345678-abcd', 'a'.repeat(64)))
      .resolves.toMatchObject({ dispatchLog: log });
    const malformed = await store.get('run-12345678-abcd', 'a'.repeat(64));
    expect(malformed?.dispatchLog).toBeUndefined();
    const empty = await store.get('run-12345678-abcd', 'a'.repeat(64));
    expect(empty?.dispatchLog).toBeUndefined();
    expect(database.calls[0].text).toContain('dispatch_log');
  });
});

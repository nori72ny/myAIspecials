// @vitest-environment node
import { createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAgentInteropV1Router, interopResultText, interopRunIdForRequest, INTEROP_EVIDENCE_ONLY_NOTICE, type InteropAuditEvent } from './agentInteropV1.js';
import type { AgentModelExecutor } from './agentModelCall.js';
import {
  INTEROP_RUN_OWNER_BINDING,
  INTEROP_TOKEN_TTL_MS,
  issueInteropToken,
  verifyInteropToken,
} from './agentInteropToken.js';
import { InMemoryAgentRunStore } from './agentRunStoreMemory.fixture.js';

/**
 * Interop slice 1 (agent.run pass-through) at the HTTP surface:
 * the acceptance conditions of the design §10 — a SOLA agent request
 * becomes a trackable run, confirmed personal data is refused with a
 * reason code outside permitted capabilities, and a re-send never
 * executes twice — plus the §7.2/§7.3 receiver-side defenses.
 */

const SECRET = 'interop-test-secret'.repeat(3);
const env = { ORIGIN_INTEROP_SECRET: SECRET, APP_URL: 'https://origin.example', ORIGIN_INTEROP_SESSION_ENABLED: 'true' };
// Anchored to the real clock: run expiry validation compares
// against wall time, so a fixed past date rots (2026-12-13 CI:
// T0 + run TTL fell behind real now and creation 400'd).
const T0 = Date.now();
const GOAL = 'package.json の中身を確認して';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function appFor(options?: {
  env?: NodeJS.ProcessEnv;
  withStore?: boolean;
  /** Wire the advancer (run-progress fix): the stub tool runner stands
   * in for the provider tools so the advance stays hermetic. */
  advance?: { runTool?: (name: string, input: unknown) => Promise<{ ok: boolean; tool: string; artifact?: string; message: string }> };
  /** Stub model executor (answer composition join): lets a test
   * drive the advancer's result composition deterministically. */
  modelCall?: AgentModelExecutor;
}) {
  const runStore = new InMemoryAgentRunStore();
  const auditEvents: InteropAuditEvent[] = [];
  let current = T0;
  const app = express();
  app.use(express.json());
  app.use(createAgentInteropV1Router(options?.env ?? env, {
    runStore: options?.withStore === false ? undefined : runStore,
    now: () => current,
    audit: (event) => auditEvents.push(event),
    ...(options?.advance ? {
      consumptionStore: { consume: async () => true },
      runTool: options.advance.runTool as never,
      verifyArtifact: async (artifact: string) => ({ ok: true, artifact, attempts: 1 }),
      verifyCompletion: async () => ({ ok: true }),
    } : {}),
    ...(options?.modelCall ? { modelCall: options.modelCall } : {}),
  }));
  return { app, runStore, auditEvents, setNow: (ms: number) => { current = ms; } };
}

const tokenWith = (scopes: Array<'agent.run' | 'image.generate'>, at = T0) =>
  issueInteropToken(scopes, env, at).token;

function agentRunRequest(overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1,
    requestId: 'sola-req-0001',
    from: 'sola',
    capability: 'agent.run',
    input: { params: { goal: GOAL } },
    privacy: { containsPersonal: 'none' },
    callback: 'run',
    ...overrides,
  };
}

describe('interop session tokens', () => {
  it('round-trips and rejects tampering, wrong secrets and expiry', () => {
    const { token } = issueInteropToken(['agent.run'], env, T0);
    expect(verifyInteropToken(token, env, T0 + 1)?.scopes).toEqual(['agent.run']);
    expect(verifyInteropToken(`${token}x`, env, T0 + 1)).toBeNull();
    expect(verifyInteropToken(token, { ORIGIN_INTEROP_SECRET: 'another-secret-value'.repeat(3) }, T0 + 1)).toBeNull();
    expect(verifyInteropToken(token, env, T0 + INTEROP_TOKEN_TTL_MS + 1)).toBeNull();
    expect(verifyInteropToken(token, {}, T0 + 1)).toBeNull();
    expect(verifyInteropToken(undefined, env, T0 + 1)).toBeNull();
  });

  it('uses an owner binding distinct from the operator and browser namespaces', () => {
    const operator = sha256('origin.agent.runs.owner.operator.v1');
    expect(INTEROP_RUN_OWNER_BINDING).not.toBe(operator);
    expect(INTEROP_RUN_OWNER_BINDING).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('POST /api/interop/v1/session', () => {
  it('mints a token for a same-origin browser request (owner session)', async () => {
    const { app, auditEvents } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Host', 'origin.example')
      .set('Origin', 'https://origin.example')
      .send({ scopes: ['agent.run'] });
    expect(response.status).toBe(201);
    expect(response.body.scopes).toEqual(['agent.run']);
    expect(typeof response.body.token).toBe('string');
    expect(verifyInteropToken(response.body.token, env, T0 + 1)).not.toBeNull();
    expect(auditEvents.some((event) => event.event === 'session-issued')).toBe(true);
  });

  it('refuses a non-same-origin caller (SOLA cannot mint for itself)', async () => {
    const { app } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/session')
      .send({ scopes: ['agent.run'] });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('AUTH_REQUIRED');
  });

  it('refuses contradictory fetch metadata (same-host Origin + cross-site)', async () => {
    const { app, auditEvents } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Host', 'origin.example')
      .set('Origin', 'https://origin.example')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ scopes: ['agent.run'] });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('AUTH_REQUIRED');
    expect(auditEvents.some((event) => event.event === 'session-issued')).toBe(false);
  });

  // 外部8.05/10是正: ヘッダ無し＋APP_URL Origin明示・別Hostでも発行しない。
  it('refuses headerless APP_URL origin on a different host', async () => {
    const { app, auditEvents } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Host', 'other.example')
      .set('Origin', 'https://origin.example')
      .send({ scopes: ['agent.run'] });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('AUTH_REQUIRED');
    expect(auditEvents.some((event) => event.event === 'session-issued')).toBe(false);
  });

  it('refuses scopes for capabilities this slice does not implement', async () => {
    const { app } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Host', 'origin.example')
      .set('Origin', 'https://origin.example')
      .send({ scopes: ['image.generate'] });
    expect(response.status).toBe(422);
    expect(response.body.code).toBe('CAPABILITY_UNAVAILABLE');
  });

  it('fails closed when the interop secret is not configured', async () => {
    const { app } = appFor({ env: { APP_URL: 'https://origin.example', ORIGIN_INTEROP_SESSION_ENABLED: 'true' } });
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Origin', 'https://origin.example')
      .send({});
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('INTEROP_NOT_CONFIGURED');
  });
});

describe('POST /api/interop/v1/requests (agent.run)', () => {
  it('creates a durable run and returns its id and the run view', async () => {
    const { app, runStore } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest());
    expect(response.status).toBe(201);
    expect(response.body.runId).toBe(interopRunIdForRequest('sola-req-0001'));
    expect(response.body.run.status).toBe('queued');
    expect(response.body.run.goal).toBe(GOAL);
    expect(response.body.run.plan.length).toBeGreaterThan(0);
    const stored = await runStore.get(response.body.runId, INTEROP_RUN_OWNER_BINDING);
    expect(stored).not.toBeNull();
    expect(stored?.status).toBe('queued');
    // The run is not visible under another mode's binding.
    const operatorBinding = sha256('origin.agent.runs.owner.operator.v1');
    expect(await runStore.get(response.body.runId, operatorBinding)).toBeNull();
  });

  it('replay of the same request returns the same run without a second execution', async () => {
    const { app, runStore } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const first = await request(app).post('/api/interop/v1/requests').set('Authorization', auth).send(agentRunRequest());
    const second = await request(app).post('/api/interop/v1/requests').set('Authorization', auth).send(agentRunRequest());
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.idempotent).toBe(true);
    expect(second.body.runId).toBe(first.body.runId);
    const runs = await runStore.listByOwner(INTEROP_RUN_OWNER_BINDING);
    expect(runs).toHaveLength(1);
  });

  it('conflicts (409) when a requestId is reused with a different payload', async () => {
    const { app, runStore } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    await request(app).post('/api/interop/v1/requests').set('Authorization', auth).send(agentRunRequest());
    const conflict = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: 'README.md の中身を確認して' } } }));
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('INTEROP_REQUEST_ID_CONFLICT');
    expect(await runStore.listByOwner(INTEROP_RUN_OWNER_BINDING)).toHaveLength(1);
  });

  it('refuses confirmed personal data with a reason code and creates nothing', async () => {
    const { app, runStore, auditEvents } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const atRequestLevel = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ privacy: { containsPersonal: 'confirmed' } }));
    expect(atRequestLevel.status).toBe(403);
    expect(atRequestLevel.body.code).toBe('PERSONAL_DATA_NOT_PERMITTED');
    const atEnvelopeLevel = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({
        requestId: 'sola-req-0002',
        input: { params: { goal: GOAL }, privacy: { containsPersonal: 'confirmed' } },
      }));
    expect(atEnvelopeLevel.status).toBe(403);
    expect(atEnvelopeLevel.body.code).toBe('PERSONAL_DATA_NOT_PERMITTED');
    expect(await runStore.listByOwner(INTEROP_RUN_OWNER_BINDING)).toHaveLength(0);
    expect(auditEvents.some((event) => event.reasonCode === 'PERSONAL_DATA_NOT_PERMITTED')).toBe(true);
  });

  it('accepts possible-personal input (guard-passed excerpts are SOLA-side duty)', async () => {
    const { app } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest({ privacy: { containsPersonal: 'possible' } }));
    expect(response.status).toBe(201);
  });

  it('requires a valid, unexpired, capability-scoped token', async () => {
    const { app, setNow } = appFor();
    const noToken = await request(app).post('/api/interop/v1/requests').send(agentRunRequest());
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe('AUTH_REQUIRED');
    const garbage = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', 'Bearer not-a-token')
      .send(agentRunRequest());
    expect(garbage.status).toBe(401);
    const token = tokenWith(['agent.run']);
    setNow(T0 + INTEROP_TOKEN_TTL_MS + 1);
    const expired = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${token}`)
      .send(agentRunRequest());
    expect(expired.status).toBe(401);
    setNow(T0);
    const wrongScope = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${tokenWith([])}`)
      .send(agentRunRequest());
    expect(wrongScope.status).toBe(403);
    expect(wrongScope.body.code).toBe('CAPABILITY_NOT_PERMITTED');
  });

  it('refuses unimplemented capabilities, wrong versions and sync callbacks by reason code', async () => {
    const { app } = appFor();
    const imageAuth = `Bearer ${tokenWith(['image.generate'])}`;
    const image = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', imageAuth)
      .send(agentRunRequest({ capability: 'image.generate' }));
    expect(image.status).toBe(422);
    expect(image.body.code).toBe('CAPABILITY_UNAVAILABLE');
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const version = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ formatVersion: 2 }));
    expect(version.status).toBe(400);
    expect(version.body.code).toBe('INTEROP_FORMAT_VERSION_UNSUPPORTED');
    const sync = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ callback: 'sync' }));
    expect(sync.status).toBe(422);
    expect(sync.body.code).toBe('INTEROP_CALLBACK_UNSUPPORTED');
  });

  it('refuses a goal the planner cannot plan, creating nothing', async () => {
    const { app, runStore } = appFor();
    const response = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest({ input: { params: { goal: '何か面白いことをして' } } }));
    expect(response.status).toBe(422);
    expect(response.body.code).toBe('INTEROP_PLAN_UNAVAILABLE');
    expect(await runStore.listByOwner(INTEROP_RUN_OWNER_BINDING)).toHaveLength(0);
  });

  it('fails closed when the run store is unavailable', async () => {
    const { app } = appFor({ withStore: false });
    const response = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest());
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('INTEROP_RUN_STORE_UNAVAILABLE');
  });

  it('audits digests and reason codes only — never the goal text', async () => {
    const { app, auditEvents } = appFor();
    await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest());
    const accepted = auditEvents.find((event) => event.event === 'request-accepted');
    expect(accepted?.requestDigest).toBe(sha256(GOAL));
    expect(JSON.stringify(auditEvents)).not.toContain(GOAL);
    expect(JSON.stringify(auditEvents)).not.toContain(SECRET);
  });
});

describe('CORS for the SOLA browser origin', () => {
  const SOLA_ORIGIN = 'https://sola-personal.nori72ny.workers.dev';

  it('answers a preflight from the SOLA origin with the allow headers', async () => {
    const { app } = appFor();
    const response = await request(app)
      .options('/api/interop/v1/requests')
      .set('Origin', SOLA_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization, content-type');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(SOLA_ORIGIN);
    expect(response.headers['access-control-allow-methods']).toBe('GET, POST, OPTIONS');
    expect(response.headers['access-control-allow-headers']).toBe('Authorization, Content-Type');
    expect(response.headers.vary).toContain('Origin');
  });

  it('answers preflights for the read route as well, without any token', async () => {
    const { app, runStore } = appFor();
    const response = await request(app)
      .options('/api/interop/v1/runs/run-interop-00000000000000000000000000000000')
      .set('Origin', SOLA_ORIGIN)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(SOLA_ORIGIN);
    expect(await runStore.listByOwner(INTEROP_RUN_OWNER_BINDING)).toHaveLength(0);
  });

  it('puts no CORS headers on a preflight from any other origin', async () => {
    const { app } = appFor();
    const response = await request(app)
      .options('/api/interop/v1/requests')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization, content-type');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers['access-control-allow-methods']).toBeUndefined();
    expect(response.headers['access-control-allow-headers']).toBeUndefined();
  });

  it('carries the allow-origin header on success and error responses alike', async () => {
    const { app } = appFor();
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Origin', SOLA_ORIGIN)
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest());
    expect(created.status).toBe(201);
    expect(created.headers['access-control-allow-origin']).toBe(SOLA_ORIGIN);
    expect(created.headers.vary).toContain('Origin');
    const rejected = await request(app)
      .post('/api/interop/v1/requests')
      .set('Origin', SOLA_ORIGIN)
      .send(agentRunRequest({ requestId: 'sola-req-0401' }));
    expect(rejected.status).toBe(401);
    expect(rejected.headers['access-control-allow-origin']).toBe(SOLA_ORIGIN);
    const read = await request(app)
      .get(`/api/interop/v1/runs/${created.body.runId}`)
      .set('Origin', SOLA_ORIGIN)
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`);
    expect(read.status).toBe(200);
    expect(read.headers['access-control-allow-origin']).toBe(SOLA_ORIGIN);
  });

  it('puts no CORS headers on responses to other origins, and CORS never replaces the token check', async () => {
    const { app } = appFor();
    const otherOrigin = await request(app)
      .post('/api/interop/v1/requests')
      .set('Origin', 'https://other.example')
      .set('Authorization', `Bearer ${tokenWith(['agent.run'])}`)
      .send(agentRunRequest());
    expect(otherOrigin.status).toBe(201);
    expect(otherOrigin.headers['access-control-allow-origin']).toBeUndefined();
    const solaWithoutToken = await request(app)
      .post('/api/interop/v1/requests')
      .set('Origin', SOLA_ORIGIN)
      .send(agentRunRequest({ requestId: 'sola-req-9999' }));
    expect(solaWithoutToken.status).toBe(401);
    expect(solaWithoutToken.body.code).toBe('AUTH_REQUIRED');
  });
});

describe('GET /api/interop/v1/runs/:runId', () => {
  it('reads back state in the existing run view shape', async () => {
    const { app } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app).post('/api/interop/v1/requests').set('Authorization', auth).send(agentRunRequest());
    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(read.status).toBe(200);
    expect(read.body.run).toEqual(created.body.run);
    expect(Object.keys(read.body.run)).toEqual(expect.arrayContaining([
      'runId', 'status', 'goal', 'plan', 'planDigest', 'stepsState', 'createdAt', 'updatedAt', 'expiresAt',
    ]));
  });

  it('answers 404 for unknown runs and 401 without a token', async () => {
    const { app } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const missing = await request(app).get('/api/interop/v1/runs/run-interop-00000000000000000000000000000000').set('Authorization', auth);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('INTEROP_RUN_NOT_FOUND');
    const anonymous = await request(app).get('/api/interop/v1/runs/run-interop-00000000000000000000000000000000');
    expect(anonymous.status).toBe(401);
  });
});

describe('GET /api/interop/v1/runs/:runId advances the run (run-progress fix, 2026-12-07)', () => {
  // The production repro: a run created 2026-12-07 09:42 JST for the
  // goal below sat queued for 41 minutes, attempts 0, because nothing
  // ever called the advancer on an interop run. The status read is now
  // the driver, so the same poll that used to report 'queued' forever
  // moves the run forward.
  const reproGoal = '日本の首都を調べてください';
  const toolCalls: string[] = [];
  const stubTool = async (name: string) => {
    toolCalls.push(name);
    return { ok: true, tool: name, artifact: '日本の首都は東京です。', message: 'ok' };
  };

  it('advances a queued run on status read and returns the fresh view', async () => {
    const { app, runStore } = appFor({ advance: { runTool: stubTool } });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    expect(created.status).toBe(201);
    expect(created.body.run.status).toBe('queued');

    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(read.status).toBe(200);
    // The read drove the run to completion and returns the fresh view,
    // not the queued snapshot the create call returned.
    expect(read.body.run.status).toBe('completed');
    expect(read.body.run.stepsState.every((step: { status: string }) => step.status === 'completed')).toBe(true);
    expect(toolCalls.length).toBeGreaterThan(0);
    const stored = await runStore.get(created.body.runId, INTEROP_RUN_OWNER_BINDING);
    expect(stored?.status).toBe('completed');
  });

  it('does not advance a terminal run again on a later read', async () => {
    toolCalls.length = 0;
    const { app } = appFor({ advance: { runTool: stubTool } });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    const first = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(first.body.run.status).toBe('completed');
    const callsAfterFirst = toolCalls.length;
    const second = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(second.status).toBe(200);
    expect(second.body.run.status).toBe('completed');
    expect(toolCalls.length).toBe(callsAfterFirst);
  });

  it('leaves the read readable when a step fails during advancement', async () => {
    const { app } = appFor({
      advance: {
        runTool: async () => { throw new Error('provider down'); },
      },
    });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    expect(created.status).toBe(201);
    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    // The step threw, so the advancer fails the run — and the status
    // read still answers 200 with that fresh view instead of a 500.
    // A failed run is terminal, so it is not advanced again.
    expect(read.status).toBe(200);
    expect(read.body.run.status).toBe('failed');
  });

  it('stays read-only when no advancement deps are wired', async () => {
    const { app } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(read.status).toBe(200);
    expect(read.body.run).toEqual(created.body.run);
    expect(read.body.run.status).toBe('queued');
  });
});

describe('GET /api/interop/v1/runs/:runId carries the final answer (interop result read, 2026-12-07)', () => {
  // SOLA's cut: the run read carried no result body at all — the
  // step's real output lives only in the artifact route, and the
  // completing advance's hand-off is delivery-only. A completed run
  // must now carry its final answer as readable `run.result`.
  const reproGoal = '日本の首都を調べてください';
  // The real web_search_grounding artifact shape: a sources JSON
  // envelope, not prose — so the read must render it, never return
  // the JSON string itself.
  const searchArtifact = JSON.stringify({
    provider: 'wikipedia',
    sources: [{
      title: '東京',
      url: 'https://ja.wikipedia.org/wiki/東京',
      excerpt: '東京は、日本の首都であり、最大の都市である。',
      domain: 'ja.wikipedia.org',
      evidenceLevel: 'high',
      sourceAuthority: 'official',
      freshness: 'stable',
    }],
  });
  const searchTool = async (name: string) => {
    if (name !== 'web_search_grounding') throw new Error(`unexpected tool ${name}`);
    return { ok: true, tool: name, artifact: searchArtifact, message: 'Grounded research completed with 1 source(s).' };
  };

  it('includes the final answer text for a completed search run', async () => {
    const { app } = appFor({ advance: { runTool: searchTool } });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    expect(created.status).toBe(201);
    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(read.status).toBe(200);
    expect(read.body.run.status).toBe('completed');
    expect(typeof read.body.run.result).toBe('string');
    expect(read.body.run.result).toContain('東京は、日本の首都であり、最大の都市である。');
    expect(read.body.run.result).toContain('https://ja.wikipedia.org/wiki/東京');
    // Readable text, never the raw artifact JSON.
    expect(read.body.run.result).not.toContain('"sources"');
  });

  it('renders the composed answer (title + body) when the advancer composed one (answer composition join, 2026-12-09)', async () => {
    const composedBody = '日本の首都は東京です。[1]\n\n出典:\n[1] 東京 — https://ja.wikipedia.org/wiki/東京';
    const { app } = appFor({
      advance: { runTool: searchTool },
      modelCall: async () => ({ ok: true, text: composedBody }),
    });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    expect(created.status).toBe(201);
    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(read.status).toBe(200);
    expect(read.body.run.status).toBe('completed');
    expect(read.body.run.result).toBe(`${reproGoal}\n\n${composedBody}`);
    expect(read.body.run.result).not.toContain('最大の都市である');
  });

  it('opens with the evidence-only notice when composition was not possible (answer composition join, 2026-12-09)', async () => {
    const { app } = appFor({ advance: { runTool: searchTool } });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    const read = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(read.body.run.status).toBe('completed');
    expect(typeof read.body.run.result).toBe('string');
    expect(read.body.run.result.startsWith(INTEROP_EVIDENCE_ONLY_NOTICE)).toBe(true);
    expect(read.body.run.result).toContain('東京は、日本の首都であり、最大の都市である。');
    expect(read.body.run.result).toContain('https://ja.wikipedia.org/wiki/東京');
  });

  it('renders an answer envelope artifact as title + body, and marks evidence-only artifacts with the notice', () => {
    const envelope = JSON.stringify({
      kind: 'agent-answer', version: 1, title: '日本の首都について',
      body: '日本の首都は東京です。', sources: [],
    });
    expect(interopResultText('web_search_grounding', envelope)).toBe('日本の首都について\n\n日本の首都は東京です。');
    const evidenceOnly = JSON.stringify({
      provider: 'wikipedia', resultKind: 'evidence-only', title: '日本の首都を調べてください',
      sources: [{ title: '東京', url: 'https://ja.wikipedia.org/wiki/東京', excerpt: '東京は、日本の首都であり、最大の都市である。' }],
    });
    const rendered = interopResultText('web_search_grounding', evidenceOnly);
    expect(rendered?.startsWith(INTEROP_EVIDENCE_ONLY_NOTICE)).toBe(true);
    expect(rendered).toContain('https://ja.wikipedia.org/wiki/東京');
  });

  it('returns the same result on a later read (persisted, not completing-poll-only)', async () => {
    const { app } = appFor({ advance: { runTool: searchTool } });
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    const first = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(first.body.run.status).toBe('completed');
    expect(typeof first.body.run.result).toBe('string');
    const second = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(second.status).toBe(200);
    expect(second.body.run.status).toBe('completed');
    expect(second.body.run.result).toBe(first.body.run.result);
  });

  it('omits result while the run is not completed, and for a failed run', async () => {
    const { app } = appFor();
    const auth = `Bearer ${tokenWith(['agent.run'])}`;
    const created = await request(app)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    const queued = await request(app).get(`/api/interop/v1/runs/${created.body.runId}`).set('Authorization', auth);
    expect(queued.body.run.status).toBe('queued');
    expect('result' in queued.body.run).toBe(false);

    const { app: failingApp } = appFor({
      advance: { runTool: async () => { throw new Error('provider down'); } },
    });
    const failedCreated = await request(failingApp)
      .post('/api/interop/v1/requests')
      .set('Authorization', auth)
      .send(agentRunRequest({ input: { params: { goal: reproGoal } } }));
    const failed = await request(failingApp).get(`/api/interop/v1/runs/${failedCreated.body.runId}`).set('Authorization', auth);
    expect(failed.body.run.status).toBe('failed');
    expect('result' in failed.body.run).toBe(false);
  });

  it('renders document and file artifacts as text, and skips unrenderable ones', () => {
    expect(interopResultText('document_generator', JSON.stringify({ content: '営業日報のひな形です。' })))
      .toBe('営業日報のひな形です。');
    expect(interopResultText('file_reader', 'package.json の中身です。')).toBe('package.json の中身です。');
    expect(interopResultText('code_interpreter', 'print("hello")')).toBe('print("hello")');
    expect(interopResultText('repository_explorer', JSON.stringify([{ path: 'src/index.ts' }]))).toBeUndefined();
    expect(interopResultText('verification_runner', JSON.stringify({ ok: true }))).toBeUndefined();
    expect(interopResultText('web_search_grounding', JSON.stringify({ provider: 'wikipedia', sources: [] }))).toBeUndefined();
    expect(interopResultText('web_search_grounding', 'not json')).toBeUndefined();
  });
});

describe('POST /api/interop/v1/session default-off (unauthenticated-chain fix)', () => {
  it('refuses to mint for a forged same-origin Origin header unless explicitly enabled', async () => {
    const { app, auditEvents } = appFor({
      env: { ORIGIN_INTEROP_SECRET: SECRET, APP_URL: 'https://origin.example' },
    });
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Host', 'origin.example')
      .set('Origin', 'https://origin.example')
      .send({ scopes: ['agent.run'] });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('INTEROP_SESSION_DISABLED');
    expect(response.body.token).toBeUndefined();
    expect(auditEvents.some((event) => event.event === 'session-issued')).toBe(false);
  });

  it('treats any value other than the exact string true as disabled', async () => {
    const { app } = appFor({
      env: { ORIGIN_INTEROP_SECRET: SECRET, APP_URL: 'https://origin.example', ORIGIN_INTEROP_SESSION_ENABLED: '1' },
    });
    const response = await request(app)
      .post('/api/interop/v1/session')
      .set('Host', 'origin.example')
      .set('Origin', 'https://origin.example')
      .send({ scopes: ['agent.run'] });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('INTEROP_SESSION_DISABLED');
  });
});

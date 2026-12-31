// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { McpConnectionService, type McpConnectionRecord, type McpConnectionStore } from './mcpConnections.js';
import { createMcpManagementMutationGuard, createMcpManagementRouter } from './mcpManagementRouter.js';
import type { ConnectorAuditEntry, ConnectorAuditRecorder } from './connectorAuditLog.js';

const origin = 'https://origin.example.com';
const clock = Date.parse('2026-09-20T00:00:00.000Z');
const server = { id: 'docs', label: 'Documents', endpoint: 'https://mcp.example.com/mcp', zeroCostApproved: true as const,
  zeroCostEvidence: { evidenceId: 'fixture-2026-09-20', verifiedAt: '2026-09-20T00:00:00.000Z', expiresAt: '2026-09-27T00:00:00.000Z',
    termsUrl: 'https://mcp.example.com/pricing', billingPlan: 'free' as const, paidFallback: false as const } };
/** Test-only store. Production must provide the durable atomic implementation. */
function fixture(failProbe = false) {
  const records = new Map<string, McpConnectionRecord>();
  const granted = new Map<string, Array<{ name: string; fingerprint: string }>>();
  const toolCatalog = [{
    alias: 'mcp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    fingerprint: 'b'.repeat(64),
    tool: { name: 'read_repository', description: 'Read repository metadata', inputSchema: { type: 'object' as const, properties: {} } },
  }];
  const store: McpConnectionStore = {
    async list(owner) { return [...records.values()].filter(r => r.ownerId === owner); },
    async get(owner, id) { const r = records.get(id); return r?.ownerId === owner ? structuredClone(r) : undefined; },
    async insert(record, limit) { const own = [...records.values()].filter(r => r.ownerId === record.ownerId); if (own.length >= limit || own.some(r => r.serverId === record.serverId)) return false; records.set(record.id, structuredClone(record)); return true; },
    async replace(record, version) { const old = records.get(record.id); if (!old || old.ownerId !== record.ownerId || old.version !== version) return false; records.set(record.id, structuredClone(record)); return true; },
    async remove(owner, id, version) { const old = records.get(id); return old?.ownerId === owner && old.version === version ? records.delete(id) : false; },
  };
  const token = 'secret-service-token';
  const close = vi.fn(async () => {}); const connect = vi.fn(async () => { if (failProbe) throw new Error(token); });
  const createProbe = vi.fn(() => ({ connect, close, catalog: () => structuredClone(toolCatalog) }));
  const toolGrants = {
    async list(owner: string, connectionId: string) {
      const record = records.get(connectionId);
      return record?.ownerId === owner ? structuredClone(granted.get(connectionId) ?? []) : [];
    },
    async replace(owner: string, serverId: string, connectionId: string, expectedVersion: number, grants: Array<{ name: string; fingerprint: string }>) {
      const record = records.get(connectionId);
      if (!record || record.ownerId !== owner || record.serverId !== serverId || record.version !== expectedVersion || record.status !== 'verified') {
        throw new Error('MCP_TOOL_GRANT_CONNECTION_CHANGED');
      }
      granted.set(connectionId, structuredClone(grants));
    },
  };
  const resolveCredential = vi.fn(async () => token as string | undefined);
  const disconnectCredential = vi.fn(async () => {});
  const service = new McpConnectionService({ servers: [server], store, toolGrants, resolveCredential, disconnectCredential, createProbe, now: () => clock });
  const app = express(); app.use(express.json());
  // Header identity is ONLY a test adapter; never use this in production.
  app.use(createMcpManagementRouter({ appOrigin: origin, service, authenticate: async req => req.get('test-user') ? { subjectId: req.get('test-user')! } : null }));
  const headers = { origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage', 'test-user': 'alice' };
  async function register() { return (await request(app).post('/api/mcp/connections').set(headers).send({ serverId: 'docs' }).expect(201)).body.connection as McpConnectionRecord; }
  return { app, records, granted, toolCatalog, store, toolGrants, token, service, close, connect, createProbe, resolveCredential, disconnectCredential, headers, register };
}

describe('MCP management ownership, credentials and concurrency', () => {
  it('stores connection metadata only and returns no broker credential', async () => {
    const f = fixture(); const record = await f.register();
    const stored = f.records.get(record.id)!;
    expect(stored).not.toHaveProperty('credential'); expect(record).not.toHaveProperty('credential'); expect(record).not.toHaveProperty('ownerId');
    expect(f.resolveCredential).toHaveBeenCalledWith('alice', 'docs');
    const status = await request(f.app).get('/api/mcp/status').set('test-user', 'alice').expect(200);
    expect(status.body.connections).toHaveLength(1); expect(status.body.servers).toEqual([{ id: 'docs', label: 'Documents', authMode: 'broker' }]);
    expect(status.text).not.toContain(f.token); expect(status.headers['cache-control']).toBe('no-store');
  });
  it('requires authentication before reads and all writes', async () => {
    const f = fixture(); expect((await request(f.app).get('/api/mcp/status')).body).toEqual({ configured: true, authenticated: false });
    // M-01: mutation条件を満たす正規形だけが認証へ進み、未認証は401。
    await request(f.app).post('/api/mcp/connections').set({ origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage' }).send({ serverId: 'docs' }).expect(401);
    expect(f.resolveCredential).not.toHaveBeenCalled();
  });
  it('hides another owner’s connections and blocks probing/deleting them', async () => {
    const f = fixture(); const record = await f.register();
    expect((await request(f.app).get('/api/mcp/status').set('test-user', 'bob')).body.connections).toEqual([]);
    const headers = { ...f.headers, 'test-user': 'bob' };
    await request(f.app).post(`/api/mcp/connections/${record.id}/check`).set(headers).send({ version: 1 }).expect(404);
    await request(f.app).delete(`/api/mcp/connections/${record.id}`).set(headers).send({ version: 1 }).expect(404);
    expect(f.createProbe).not.toHaveBeenCalled(); expect(f.disconnectCredential).not.toHaveBeenCalled(); expect(f.records.size).toBe(1);
  });
  it.each(['https://evil.example.com', 'null', 'https://origin.example.com.evil.com'])('blocks cross-origin registration from %s', async unsafeOrigin => {
    const f = fixture(); await request(f.app).post('/api/mcp/connections').set({ ...f.headers, origin: unsafeOrigin }).send({ serverId: 'docs' }).expect(403);
  });
  // N-03: 正規Origin＋intentでも fetch metadata 矛盾（cross-site）は403。
  it('blocks contradictory fetch metadata on mutations', async () => {
    const f = fixture();
    await request(f.app).post('/api/mcp/connections')
      .set({ ...f.headers, 'sec-fetch-site': 'cross-site' }).send({ serverId: 'docs' }).expect(403);
    await request(f.app).post('/api/mcp/connections')
      // 外部8.42/10是正: same-origin申告は実Host一致が前提（本番相当に明示）
      .set({ ...f.headers, host: 'origin.example.com', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' })
      .send({ serverId: 'docs' }).expect(201);
    // 外部8.05/10是正: 正規Origin＋intentでも実Hostが別なら403。
    const g = fixture();
    await request(g.app).post('/api/mcp/connections')
      .set({ ...g.headers, host: 'other.example.com' }).send({ serverId: 'docs' }).expect(403);
  });
  it('requires mutation intent for deletes and rejects spoofed identity/secret fields', async () => {
    const f = fixture(); const record = await f.register();
    await request(f.app).delete(`/api/mcp/connections/${record.id}`).set({ origin, 'test-user': 'alice' }).send({ version: 1 }).expect(403);
    await request(f.app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs', ownerId: 'bob', token: 'secret' }).expect(400);
  });
  it('fails closed for an unknown server, missing broker credentials or duplicate registration', async () => {
    const f = fixture(); await request(f.app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'evil' }).expect(400);
    f.resolveCredential.mockResolvedValueOnce(undefined); await request(f.app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs' }).expect(409);
    await f.register(); await request(f.app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs' }).expect(409);
  });
  it('removes expired free evidence from status and blocks register, probe and OAuth before credential or network use', async () => {
    const f = fixture(); const existing = await f.register(); let current = clock;
    const service = new McpConnectionService({ servers: [server], store: f.store, resolveCredential: f.resolveCredential,
      disconnectCredential: f.disconnectCredential, createProbe: f.createProbe, now: () => current });
    const begin = vi.fn(); const complete = vi.fn();
    const app = express(); app.use(express.json()); app.use(createMcpManagementRouter({ appOrigin: origin, service,
      oauth: { supports: () => true, begin, complete },
      authenticate: async () => ({ subjectId: 'alice', sessionBinding: '33333333-3333-4333-8333-333333333333' }) }));
    current = Date.parse(server.zeroCostEvidence.expiresAt);
    expect((await request(app).get('/api/mcp/status').expect(200)).body.servers).toEqual([]);
    await request(app).post('/api/mcp/connections').set({ origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage' }).send({ serverId: 'docs' }).expect(409);
    await request(app).post(`/api/mcp/connections/${existing.id}/check`).set({ origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage' }).send({ version: 1 }).expect(409);
    await request(app).post('/api/mcp/oauth/docs/start').set({ origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage' }).send({}).expect(409);
    await request(app).get('/api/mcp/oauth/docs/callback?state=x&code=y').expect(409);
    expect(begin).not.toHaveBeenCalled(); expect(complete).not.toHaveBeenCalled(); expect(f.createProbe).not.toHaveBeenCalled();
    expect(f.resolveCredential).toHaveBeenCalledTimes(1);
  });
  it('fails closed at the kill switch before credential resolution or any live connection when MCP is disabled', async () => {
    const f = fixture(); const record = await f.register();
    // Bring the connection to verified (version 2) through the ungated fixture service.
    await f.service.probe('alice', record.id, 1);
    expect(f.records.get(record.id)?.status).toBe('verified');

    const disabled = new McpConnectionService({ servers: [server], store: f.store, toolGrants: f.toolGrants,
      resolveCredential: f.resolveCredential, disconnectCredential: f.disconnectCredential, createProbe: f.createProbe,
      enabled: () => false, now: () => clock });
    const app = express(); app.use(express.json());
    app.use(createMcpManagementRouter({ appOrigin: origin, service: disabled,
      authenticate: async req => req.get('test-user') ? { subjectId: req.get('test-user')! } : null }));

    const credentialReads = f.resolveCredential.mock.calls.length;
    f.createProbe.mockClear();

    const checked = await request(app).post(`/api/mcp/connections/${record.id}/check`).set(f.headers).send({ version: 2 });
    expect(checked.status).toBe(503); expect(checked.body.code).toBe('MCP_NOT_CONFIGURED');

    const tools = await request(app).get(`/api/mcp/connections/${record.id}/tools?version=2`).set('test-user', 'alice');
    expect(tools.status).toBe(503); expect(tools.body.code).toBe('MCP_NOT_CONFIGURED');

    const grants = await request(app).post(`/api/mcp/connections/${record.id}/grants`).set(f.headers)
      .send({ version: 2, grants: [{ alias: f.toolCatalog[0].alias, fingerprint: f.toolCatalog[0].fingerprint }] });
    expect(grants.status).toBe(503); expect(grants.body.code).toBe('MCP_NOT_CONFIGURED');
    expect(f.granted.get(record.id)).toBeUndefined();

    expect(f.resolveCredential.mock.calls.length).toBe(credentialReads);
    expect(f.createProbe).not.toHaveBeenCalled();

    // Registration is deliberately outside the gate (it opens no external
    // connection): it still resolves the broker credential and reaches the
    // store, surfacing the duplicate as before instead of the gate's 503.
    const duplicate = await request(app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs' });
    expect(duplicate.status).toBe(409); expect(duplicate.body.code).toBe('MCP_CONNECTION_LIMIT_OR_DUPLICATE');
    expect(f.resolveCredential.mock.calls.length).toBe(credentialReads + 1);
  });
  it('re-resolves the current broker credential before every probe and revokes before deletion', async () => {
    const f = fixture(); const record = await f.register();
    f.resolveCredential.mockResolvedValueOnce('fresh-service-token');
    const checked = await request(f.app).post(`/api/mcp/connections/${record.id}/check`).set(f.headers).send({ version: 1 }).expect(200);
    expect(checked.body.verified).toBe(true); expect(checked.body.connection.version).toBe(2); expect(f.close).toHaveBeenCalledOnce();
    expect(f.createProbe).toHaveBeenCalledWith('alice', server, 'fresh-service-token');
    await request(f.app).delete(`/api/mcp/connections/${record.id}`).set(f.headers).send({ version: 1 }).expect(409);
    expect(f.disconnectCredential).not.toHaveBeenCalled();
    await request(f.app).delete(`/api/mcp/connections/${record.id}`).set(f.headers).send({ version: 2 }).expect(200);
    expect(f.disconnectCredential).toHaveBeenCalledWith('alice', 'docs'); expect(f.records.size).toBe(0);
  });
  it('requires a verified live catalog and exact fingerprint before persisting owner tool grants', async () => {
    const f = fixture(); const record = await f.register();
    await request(f.app).post(`/api/mcp/connections/${record.id}/check`).set(f.headers).send({ version: 1 }).expect(200);

    const tools = await request(f.app).get(`/api/mcp/connections/${record.id}/tools?version=2`).set('test-user', 'alice').expect(200);
    expect(tools.body.tools).toEqual([expect.objectContaining({ alias: f.toolCatalog[0].alias, name: 'read_repository', fingerprint: f.toolCatalog[0].fingerprint })]);
    expect(tools.text).not.toContain(f.token);

    await request(f.app).post(`/api/mcp/connections/${record.id}/grants`).set(f.headers)
      .send({ version: 2, grants: [{ alias: f.toolCatalog[0].alias, fingerprint: f.toolCatalog[0].fingerprint }] }).expect(200);
    expect(f.granted.get(record.id)).toEqual([{ name: 'read_repository', fingerprint: f.toolCatalog[0].fingerprint }]);

    const approved = await request(f.app).get(`/api/mcp/connections/${record.id}/grants?version=2`).set('test-user', 'alice').expect(200);
    expect(approved.body.grants).toEqual([{ name: 'read_repository', fingerprint: f.toolCatalog[0].fingerprint }]);

    await request(f.app).post(`/api/mcp/connections/${record.id}/grants`).set(f.headers)
      .send({ version: 2, grants: [{ alias: f.toolCatalog[0].alias, fingerprint: 'c'.repeat(64) }] }).expect(409);
    expect(f.granted.get(record.id)).toEqual([{ name: 'read_repository', fingerprint: f.toolCatalog[0].fingerprint }]);

    await request(f.app).get(`/api/mcp/connections/${record.id}/tools?version=2`).set('test-user', 'bob').expect(404);
  });

  it('never falls back to a persisted token when broker resolution fails', async () => {
    const f = fixture(); const record = await f.register();
    f.resolveCredential.mockResolvedValueOnce(undefined);
    await request(f.app).post(`/api/mcp/connections/${record.id}/check`).set(f.headers).send({ version: 1 }).expect(409);
    expect(f.createProbe).not.toHaveBeenCalled(); expect(f.records.get(record.id)?.version).toBe(1);
  });
  it('reports probe failure without leaking upstream messages', async () => {
    const f = fixture(true); const record = await f.register();
    const result = await request(f.app).post(`/api/mcp/connections/${record.id}/check`).set(f.headers).send({ version: 1 }).expect(200);
    expect(result.body.verified).toBe(false); expect(result.body.connection.status).toBe('failed'); expect(result.text).not.toContain(f.token); expect(f.close).toHaveBeenCalledOnce();
  });
  it('never resurrects a connection removed while a probe is pending', async () => {
    const f = fixture(); const record = await f.register();
    let finish!: () => void; f.connect.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const probe = f.service.probe('alice', record.id, 1);
    await vi.waitFor(() => expect(f.connect).toHaveBeenCalled());
    await f.service.remove('alice', record.id, 1); finish();
    await expect(probe).rejects.toThrow('MCP_CONNECTION_CHANGED'); expect(f.records.size).toBe(0);
  });
  it('does not delete metadata when broker disconnect fails', async () => {
    const f = fixture(); const record = await f.register();
    f.disconnectCredential.mockRejectedValueOnce(new Error('remote unknown'));
    await request(f.app).delete(`/api/mcp/connections/${record.id}`).set(f.headers).send({ version: 1 }).expect(503);
    expect(f.records.has(record.id)).toBe(true);
  });
  it('exposes OAuth capability, binds start/callback to the session and auto-registers metadata', async () => {
    const f = fixture();
    const supports = vi.fn((serverId: string) => serverId === 'docs');
    const begin = vi.fn(async (_identity: { ownerId: string; sessionBinding: string }, _serverId: string) => ({ authorizationUrl: 'https://auth.example.com/authorize?state=public-state&code_challenge=challenge' }));
    const complete = vi.fn(async (_identity: { ownerId: string; sessionBinding: string }, _serverId: string, _query: URLSearchParams) => ({ linked: true as const, serverId: 'docs' }));
    const app = express(); app.use(express.json());
    app.use(createMcpManagementRouter({
      appOrigin: origin,
      service: f.service,
      oauth: { begin, complete, supports },
      authenticate: async req => req.get('test-user') ? { subjectId: req.get('test-user')!, sessionBinding: req.get('test-session') ?? undefined } : null,
    }));
    const headers = { origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage', 'test-user': 'alice', 'test-session': '33333333-3333-4333-8333-333333333333' };
    const status = await request(app).get('/api/mcp/status').set({ 'test-user': 'alice', 'test-session': headers['test-session'] }).expect(200);
    expect(status.body.servers).toEqual([{ id: 'docs', label: 'Documents', authMode: 'oauth' }]);

    const started = await request(app).post('/api/mcp/oauth/docs/start').set(headers).send({}).expect(200);
    expect(started.body).toEqual({ ok: true, authorizationUrl: 'https://auth.example.com/authorize?state=public-state&code_challenge=challenge' });
    expect(begin).toHaveBeenCalledWith({ ownerId: 'alice', sessionBinding: headers['test-session'] }, 'docs');
    expect(started.text).not.toContain('refresh_token');

    const callback = await request(app).get('/api/mcp/oauth/docs/callback?iss=https%3A%2F%2Fauth.example.com%2F&state=state&code=code')
      .set({ 'test-user': 'alice', 'test-session': headers['test-session'] }).expect(303);
    expect(callback.headers.location).toBe('https://origin.example.com/?mcp=linked');
    expect(complete).toHaveBeenCalledOnce();
    const [identity, callbackServer, query] = complete.mock.calls[0];
    expect(identity).toEqual({ ownerId: 'alice', sessionBinding: headers['test-session'] });
    expect(callbackServer).toBe('docs'); expect(query).toBeInstanceOf(URLSearchParams); expect(query.get('code')).toBe('code');
    expect([...f.records.values()]).toEqual([expect.objectContaining({ ownerId: 'alice', serverId: 'docs', status: 'registered' })]);

    // A fresh callback cannot duplicate metadata; real broker state consumption blocks
    // replay earlier, while this route-level mock verifies idempotent registration logic.
    await request(app).get('/api/mcp/oauth/docs/callback?iss=https%3A%2F%2Fauth.example.com%2F&state=next&code=next')
      .set({ 'test-user': 'alice', 'test-session': headers['test-session'] }).expect(303);
    expect(f.records.size).toBe(1);

    await request(app).post('/api/mcp/oauth/docs/start').set({ ...headers, 'test-session': '' }).send({}).expect(401);
  });
  it('rejects OAuth start for a server not reviewed by the broker', async () => {
    const f = fixture();
    const app = express(); app.use(express.json());
    app.use(createMcpManagementRouter({ appOrigin: origin, service: f.service,
      oauth: { supports: () => false, begin: vi.fn(), complete: vi.fn() },
      authenticate: async () => ({ subjectId: 'alice', sessionBinding: '33333333-3333-4333-8333-333333333333' }) }));
    await request(app).post('/api/mcp/oauth/docs/start').set({ origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage' }).send({}).expect(409);
  });
  it('keeps OAuth disabled when no server broker is configured', async () => {
    const f = fixture();
    await request(f.app).post('/api/mcp/oauth/docs/start').set({ ...f.headers, 'test-session': '33333333-3333-4333-8333-333333333333' }).send({}).expect(503);
  });
  it('is disabled by default, without pretending the user is authenticated', async () => {
    const app = express(); app.use(express.json()); app.use(createMcpManagementRouter());
    expect((await request(app).get('/api/mcp/status')).body).toEqual({ configured: false, authenticated: false });
    await request(app).post('/api/mcp/connections').send({ serverId: 'docs' }).expect(503);
  });
});

describe('MCP management mutation early rejection (M-01)', () => {
  it('rejects cross-origin mutations before authentication on every mutation route', async () => {
    const f = fixture();
    const authenticate = vi.fn(async () => ({ subjectId: 'alice', sessionBinding: '33333333-3333-4333-8333-333333333333' }));
    const begin = vi.fn();
    const app = express(); app.use(express.json());
    app.use(createMcpManagementRouter({ appOrigin: origin, service: f.service,
      oauth: { supports: () => true, begin, complete: vi.fn() }, authenticate }));
    const id = '11111111-1111-4111-8111-111111111111';
    const evil = { origin: 'https://evil.example.com', host: 'origin.example.com', 'x-origin-mcp-intent': 'manage' };
    await request(app).post('/api/mcp/connections').set(evil).send({ serverId: 'docs' }).expect(403);
    await request(app).post(`/api/mcp/connections/${id}/check`).set(evil).send({ version: 1 }).expect(403);
    await request(app).post(`/api/mcp/connections/${id}/grants`).set(evil).send({ version: 1, grants: [] }).expect(403);
    await request(app).delete(`/api/mcp/connections/${id}`).set(evil).send({ version: 1 }).expect(403);
    await request(app).post('/api/mcp/oauth/docs/start').set(evil).send({}).expect(403);
    // intent欠落・Host不一致も認証前に403（401で認証状態を漏らさない）。
    await request(app).post('/api/mcp/connections').set({ origin, host: 'origin.example.com' }).send({ serverId: 'docs' }).expect(403);
    await request(app).post('/api/mcp/connections').set({ origin, host: 'other.example.com', 'x-origin-mcp-intent': 'manage' }).send({ serverId: 'docs' }).expect(403);
    expect(authenticate).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(f.records.size).toBe(0);
  });
  it('guard rejects before JSON body parsing and leaves other MCP paths alone', async () => {
    const f = fixture();
    const authenticate = vi.fn(async () => ({ subjectId: 'alice' }));
    const deps = { appOrigin: origin, service: f.service, authenticate };
    const app = express();
    app.use(createMcpManagementMutationGuard(deps));
    app.use(express.json());
    app.use(createMcpManagementRouter(deps));
    app.post('/api/mcp/chat', (_req, res) => res.json({ ok: true }));
    // 越境＋壊れたJSON: 解析エラー400ではなく403が先に返る。
    const blocked = await request(app).post('/api/mcp/connections')
      .set({ origin: 'https://evil.example.com', host: 'origin.example.com', 'x-origin-mcp-intent': 'manage', 'content-type': 'application/json' })
      .send('{broken').expect(403);
    expect(blocked.body.code).toBe('MCP_CROSS_ORIGIN_BLOCKED');
    expect(authenticate).not.toHaveBeenCalled();
    // 正規形＋壊れたJSONは従来どおり解析エラー（ガードは通過させる）。
    await request(app).post('/api/mcp/connections')
      .set({ origin, host: 'origin.example.com', 'x-origin-mcp-intent': 'manage', 'content-type': 'application/json' })
      .send('{broken').expect(400);
    // 別経路（chat）と安全メソッドには介入しない。
    await request(app).post('/api/mcp/chat').set({ origin: 'https://evil.example.com' }).send({}).expect(200);
    await request(app).get('/api/mcp/status').expect(200);
  });
});

describe('MCP management connector audit (PR-1a)', () => {
  function auditRecorder() {
    const entries: ConnectorAuditEntry[] = [];
    const recorder: ConnectorAuditRecorder = { record: async entry => { entries.push(structuredClone(entry)); } };
    return { entries, recorder };
  }
  function auditedApp(f: ReturnType<typeof fixture>, audit?: ConnectorAuditRecorder) {
    const app = express(); app.use(express.json());
    app.use(createMcpManagementRouter({ appOrigin: origin, service: f.service, audit,
      authenticate: async req => req.get('test-user') ? { subjectId: req.get('test-user')! } : null }));
    return app;
  }

  it('records register, status, probe, grants and remove with identifiers and summaries only', async () => {
    const f = fixture(); const { entries, recorder } = auditRecorder(); const app = auditedApp(f, recorder);
    const created = await request(app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs' }).expect(201);
    const connection = created.body.connection as McpConnectionRecord;
    await request(app).get('/api/mcp/status').set('test-user', 'alice').expect(200);
    await request(app).post(`/api/mcp/connections/${connection.id}/check`).set(f.headers).send({ version: 1 }).expect(200);
    await request(app).post(`/api/mcp/connections/${connection.id}/grants`).set(f.headers)
      .send({ version: 2, grants: [{ alias: f.toolCatalog[0].alias, fingerprint: f.toolCatalog[0].fingerprint }] }).expect(200);
    await request(app).delete(`/api/mcp/connections/${connection.id}`).set(f.headers).send({ version: 2 }).expect(200);

    expect(entries.map(e => e.action)).toEqual([
      'mcp.connection.register', 'mcp.status.read', 'mcp.connection.probe', 'mcp.grants.update', 'mcp.connection.remove',
    ]);
    for (const e of entries) {
      expect(e.ownerId).toBe('alice'); expect(e.outcome).toBe('succeeded'); expect(e.errorCode).toBeUndefined();
      expect(typeof e.durationMs).toBe('number'); expect(e.durationMs!).toBeGreaterThanOrEqual(0);
    }
    expect(entries[0]).toMatchObject({ connectorId: 'docs', kind: 'manage' });
    expect(entries[0].approved).toBeFalsy();
    expect(entries[0].summary).toContain(`connection=${connection.id}`);
    expect(entries[1]).toMatchObject({ connectorId: 'mcp', kind: 'read' });
    expect(entries[2].summary).toContain('verified=true');
    expect(entries[3]).toMatchObject({ action: 'mcp.grants.update', approved: true });
    expect(entries[3].summary).toContain('approved=1');
    // The broker credential used throughout this flow appears nowhere.
    expect(JSON.stringify(entries)).not.toContain(f.token);
  });

  it('records failures with the management error code', async () => {
    const f = fixture(); const { entries, recorder } = auditRecorder(); const app = auditedApp(f, recorder);
    await request(app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'evil' }).expect(400);
    const created = await request(app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs' }).expect(201);
    const connection = created.body.connection as McpConnectionRecord;
    await request(app).delete(`/api/mcp/connections/${connection.id}`).set(f.headers).send({ version: 99 }).expect(409);
    const failed = entries.filter(e => e.outcome === 'failed');
    expect(failed.map(e => [e.action, e.errorCode])).toEqual([
      ['mcp.connection.register', 'MCP_SERVER_NOT_ALLOWED'],
      ['mcp.connection.remove', 'MCP_CONNECTION_CHANGED'],
    ]);
  });

  it('never echoes unvalidated caller input into an audit entry', async () => {
    const f = fixture(); const { entries, recorder } = auditRecorder(); const app = auditedApp(f, recorder);
    const junk = 'raw-token-material with spaces and no valid format';
    await request(app).post('/api/mcp/connections').set(f.headers).send({ serverId: junk }).expect(400);
    expect(entries).toHaveLength(1);
    expect(entries[0].connectorId).toBe('mcp');
    expect(entries[0].summary).toBe('');
    expect(JSON.stringify(entries)).not.toContain('raw-token-material');
  });

  it('records nothing when the caller is unauthenticated', async () => {
    const f = fixture(); const { entries, recorder } = auditRecorder(); const app = auditedApp(f, recorder);
    expect((await request(app).get('/api/mcp/status')).body).toEqual({ configured: true, authenticated: false });
    expect(entries).toHaveLength(0);
  });

  it('keeps management working when the recorder itself throws', async () => {
    const f = fixture();
    const broken: ConnectorAuditRecorder = { record: async () => { throw new Error('audit store on fire'); } };
    const app = auditedApp(f, broken);
    await request(app).post('/api/mcp/connections').set(f.headers).send({ serverId: 'docs' }).expect(201);
  });

  it('records the OAuth-callback auto-registration', async () => {
    const f = fixture(); const { entries, recorder } = auditRecorder();
    const app = express(); app.use(express.json());
    app.use(createMcpManagementRouter({
      appOrigin: origin,
      service: f.service,
      audit: recorder,
      oauth: {
        supports: (serverId: string) => serverId === 'docs',
        begin: vi.fn(async () => ({ authorizationUrl: 'https://auth.example.com/authorize?state=x' })),
        complete: vi.fn(async () => ({ linked: true as const, serverId: 'docs' })),
      },
      authenticate: async req => req.get('test-user') ? { subjectId: req.get('test-user')!, sessionBinding: req.get('test-session') ?? undefined } : null,
    }));
    await request(app).get('/api/mcp/oauth/docs/callback?state=state&code=code')
      .set({ 'test-user': 'alice', 'test-session': '33333333-3333-4333-8333-333333333333' }).expect(303);
    const registrations = entries.filter(e => e.action === 'mcp.connection.register');
    expect(registrations).toHaveLength(1);
    expect(registrations[0]).toMatchObject({ ownerId: 'alice', connectorId: 'docs', outcome: 'succeeded' });
    expect(registrations[0].summary).toContain('via=oauth-callback');
  });
});

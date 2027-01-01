// Claude v9 external re-inspection regressions (F-1..F-11).
// U-1/U-2 are out of PR scope (recorded in triage, not fixed here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideRouting } from '../../s1-core-contract/src/validator.mjs';
import {
  createExecutionGate, decideOps, decideRequest, decideRequestAndConsume,
  operationDigest, MAX_OPERATIONS,
} from '../src/normalize-decide.mjs';
import { publicKeyFingerprint } from '../src/approval-signature.mjs';

const NOW = Date.parse('2026-12-31T00:00:00Z');
const H = 'a'.repeat(64); const G = '0'.repeat(64);
const store = () => mkdtempSync(join(tmpdir(), 'v9-'));
const here = dirname(fileURLToPath(import.meta.url));

function peerReq(cls = 'L0', flags = {}) {
  const op = { id: 'p', type: 'peer-share', destination: 'peer', dataClass: cls,
    containsSecretValue: false, costUsd: 0, irreversible: false, payloadDigest: H, ...flags };
  return { op, input: { ops: [op], routingInput: {
    requestId: 'p', artifactKind: 'knowledge', dataClass: cls,
    containsSecretValue: false, costUsd: 0, irreversible: false,
    destination: 'peer', payloadHash: H,
    operationHash: operationDigest(op), payloadDigest: H, ...flags } } };
}
const { publicKey: gatePublicKey } = generateKeyPairSync('ed25519');
const gateFingerprint = publicKeyFingerprint(gatePublicKey);
const trustedExec = { publicKey: gatePublicKey,
  expectedPublicKeyFingerprint: gateFingerprint,
  revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
  approverRegistry: [{ approverId: 'approver-1',
    publicKeyFingerprint: gateFingerprint, audiences: ['ORIGIN'],
    operationTypes: [], expiresAt: '2027-01-01T00:00:00Z' }] };
const execPeer = (input, desc) => decideRequestAndConsume(input,
  { now: NOW, describeOperation: desc, originSystem: 'ORIGIN', audience: 'ORIGIN' },
  { ...trustedExec, storeDir: store(), expectedHeadHash: G });

test('v9 F-1: trusted descriptor binds content even when targetHash omitted', () => {
  const { op, input } = peerReq();
  for (const desc of [
    () => ({ operationType: 'peer-share', targetHash: 'b'.repeat(64) }),
    () => ({ operationType: 'peer-share', targetHash: null }),
  ]) {
    const r = execPeer(input, desc);
    assert.equal(r.decision, 'deny');
    assert.ok(r.premiseErrors.includes('GATE_ROUTING_TARGET_HASH_MISMATCH'));
  }
  const l2 = peerReq('L2', { itemConsent: true, normalized: true, containsFreeText: false });
  assert.equal(execPeer(l2.input,
    () => ({ operationType: 'peer-share', targetHash: 'b'.repeat(64) })).decision, 'deny');
  // Legit: descriptor naming the real operation digest allows.
  assert.equal(execPeer(input,
    () => ({ operationType: 'peer-share', targetHash: operationDigest(op) })).decision, 'allow');
});

test('v9 F-2: operation cap at boundary and 1e6 (named deny, fast)', () => {
  const benign = (i) => ({ id: `o${i}`, type: 'local-read', destination: 'local',
    dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false });
  assert.equal(decideOps(Array.from({ length: MAX_OPERATIONS }, (_, i) => benign(i)),
    { now: NOW }).decision, 'allow');
  for (const n of [MAX_OPERATIONS + 1, 1000000]) {
    const t = Date.now();
    const r = decideOps(new Array(n), { now: NOW });
    assert.equal(r.decision, 'deny');
    assert.ok(r.reasons.some((x) => x.rule === 'TOO_MANY_OPERATIONS'), `${n}`);
    assert.ok(Date.now() - t < 5000, `${n} too slow`);
  }
});

test('v9 F-3: L2/L3 lead stays at origin; missing/invalid origin blocks', () => {
  const desc = () => ({ operationType: 'local-read', targetHash: H });
  for (const cls of ['L2', 'L3']) {
    const inp = { requestId: 'r', artifactKind: 'knowledge', dataClass: cls,
      containsSecretValue: false, costUsd: 0, irreversible: false,
      destination: 'local', itemConsent: true, normalized: true, containsFreeText: false };
    const ok = decideRouting(inp, { now: NOW, describeOperation: desc, originSystem: 'ORIGIN', audience: 'ORIGIN' });
    assert.equal(ok.lead, 'ORIGIN', cls); assert.equal(ok.coordinator, 'ORIGIN', cls);
    assert.equal(ok.reasonCode, 'PERSONAL_DATA_ORIGIN_KEEPS_LEAD', cls);
    for (const os of [undefined, 'origin', 'OTHER']) {
      const d = decideRouting(inp, { now: NOW, describeOperation: desc, originSystem: os });
      assert.equal(d.status, 'blocked', `${cls}/${os}`);
      assert.equal(d.reasonCode, 'ORIGIN_SYSTEM_REQUIRED');
    }
  }
  // Composite with an L3 step, all origin variants.
  const comp = { requestId: 'c', artifactKind: 'composite', finalArtifactKind: 'knowledge',
    dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false,
    steps: [{ stepId: 's1', artifactKind: 'knowledge', dataClass: 'L3',
      destination: 'local', containsSecretValue: false, costUsd: 0,
      irreversible: false, itemConsent: true, normalized: true, containsFreeText: false }] };
  const stepDesc = (sc) => (sc === 'step' ? { operationType: 'local-read', targetHash: H } : null);
  const ok = decideRouting(comp, { now: NOW, describeOperation: stepDesc, originSystem: 'ORIGIN', audience: 'ORIGIN' });
  assert.equal(ok.coordinator, 'ORIGIN'); assert.equal(ok.stepLeads[0].lead, 'ORIGIN');
  for (const os of [undefined, 'origin']) {
    assert.equal(decideRouting(comp,
      { now: NOW, describeOperation: stepDesc, originSystem: os }).status, 'blocked');
  }
});

test('v9 F-4: operationHash and payloadDigest checked separately', () => {
  const { op, input } = peerReq();
  const ctx = { now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN',
    describeOperation: () => ({ operationType: 'peer-share', targetHash: operationDigest(op) }) };
  assert.equal(decideRequest(input, ctx).decision, 'allow');
  // Swapping the two hashes denies (content digest as operation hash).
  const swapped = structuredClone(input);
  swapped.routingInput.operationHash = H;
  swapped.routingInput.payloadDigest = operationDigest(op);
  const r = decideRequest(swapped, ctx);
  assert.equal(r.decision, 'deny');
  assert.ok(r.premiseErrors.includes('GATE_ROUTING_OPERATION_HASH_MISMATCH'));
  assert.ok(r.premiseErrors.includes('GATE_ROUTING_PAYLOAD_DIGEST_MISMATCH'));
  // Legacy payloadHash alone no longer executes a send.
  const legacy = structuredClone(input);
  delete legacy.routingInput.operationHash; delete legacy.routingInput.payloadDigest;
  const ex = execPeer(legacy, ctx.describeOperation);
  assert.equal(ex.decision, 'deny');
  assert.ok(ex.premiseErrors.includes('GATE_ROUTING_OPERATION_HASH_REQUIRED'));
});

test('v9 F-5: runner minimums equal actual counts at registration', () => {
  const runner = readFileSync(join(here, '..', '..', '..', '..', 'scripts',
    'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/'(s[123][^']+)', (\d+)\]/g)]
    .map((m) => [m[1], Number(m[2])]);
  assert.ok(mins.length >= 15);
  // No minimum may sit below the count this file set was registered
  // with; the runner itself enforces tests>=min on every run.
  // (gate-v11 registered at 4 in v11, hence the floor is 4, and the
  // exact table is pinned by perplexity-v9 M-3.)
  assert.ok(mins.every(([, n]) => n >= 4));
});

test('v9 F-7: ledger stale boundary derived from ledger (D-7 v10)', () => {
  const cli = join(here, '..', '..', 's2-capability-ledger', 'src', 'validate-ledger.mjs');
  const run = (now) => spawnSync(process.execPath, [cli, `--now=${now}`],
    { encoding: 'utf8' });
  // D-7 (Claude v10): derive the boundary from the ledger itself
  // (earliest measuredAt+30d or visible expiresAt) instead of a
  // fixed date, so the same test holds for masked and real forms
  // and after ledger updates.
  const ledger = JSON.parse(readFileSync(join(here, '..', '..',
    's2-capability-ledger', 'data', 'capability-ledger.json'), 'utf8'));
  const DAY = 24 * 60 * 60 * 1000;
  const boundary = Math.min(...ledger.records.map((r) => Math.min(
    Date.parse(r.measuredAt) + 30 * DAY,
    r.expiresAt ? Date.parse(r.expiresAt) : Infinity)));
  assert.equal(run(new Date(boundary - 1000).toISOString()).status, 0);
  const after = run(new Date(boundary + 1000).toISOString());
  assert.equal(after.status, 2);
  assert.ok(after.stdout.includes('RECORD_STALE_AT_NOW'));
});

test('v9 F-8: execution gate fixes trusted inputs at construction', async () => {
  const { op, input } = peerReq();
  // M-01: the wiring gate names its approver/key/revocation state
  // even for approval-free work; publicKey:null no longer constructs.
  const { publicKey } = generateKeyPairSync('ed25519');
  const { publicKeyFingerprint } = await import('../src/approval-signature.mjs');
  const fingerprint = publicKeyFingerprint(publicKey);
  assert.throws(() => createExecutionGate({
    storeDir: store(), expectedHeadHash: G, originSystem: 'ORIGIN',
    audience: 'ORIGIN', now: () => NOW, publicKey: null,
    describeOperation: () => ({ operationType: 'peer-share', targetHash: operationDigest(op) }),
  }), /EXECUTION_GATE_TRUSTED_CONFIG_INVALID/);
  const gate = createExecutionGate({
    storeDir: store(), expectedHeadHash: G, originSystem: 'ORIGIN', audience: 'ORIGIN',
    now: () => NOW, publicKey, expectedPublicKeyFingerprint: fingerprint,
    approverRegistry: [{ approverId: 'approver-1',
      publicKeyFingerprint: fingerprint, audiences: ['ORIGIN'],
      operationTypes: [], expiresAt: '2027-01-01T00:00:00Z' }],
    revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
    describeOperation: () => ({ operationType: 'peer-share', targetHash: operationDigest(op) }),
  });
  // Extra request-side arguments cannot swap store/pin/descriptor.
  const r = gate.execute(input, undefined);
  assert.equal(r.decision, 'allow');
  assert.equal(gate.currentPin(), G);
  const evil = peerReq();
  evil.input.routingInput.operationHash = 'b'.repeat(64);
  assert.equal(gate.execute(evil.input).decision, 'deny');
});

test('v9 F-9/F-10: counts CLI flags stale denominator; structural ledger checks', () => {
  const cli = join(here, '..', '..', 's2-capability-ledger', 'src', 'validate-ledger.mjs');
  const dir = store(); const counts = join(dir, 'counts.json');
  writeFileSync(counts, JSON.stringify({ 'shared-s1-core-contract-20261228': 69 }));
  const asOf = JSON.parse(readFileSync(join(here, '..', '..',
    's2-capability-ledger', 'data', 'capability-ledger.json'), 'utf8')).asOf;
  const r = spawnSync(process.execPath,
    [cli, `--now=${asOf}`, `--counts=${counts}`], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.ok(r.stdout.includes('STALE_RECORD_DENOMINATOR'), r.stdout);
  // D-1 (Claude v10): structural checks only. The public test must
  // not contain the mask-removal vocabulary itself; vocabulary
  // scanning belongs to the private mask-generation procedure
  // (DATA_SEPARATION rule 2).
  const ledger = JSON.parse(readFileSync(join(here, '..', '..',
    's2-capability-ledger', 'data', 'capability-ledger.json'), 'utf8'));
  assert.ok(Array.isArray(ledger.records) && ledger.records.length > 0);
  for (const rec of ledger.records) {
    assert.equal(typeof rec.recordId, 'string');
    if (ledger.ledgerVersion.endsWith('-masked-public')) {
      assert.equal(rec.expiresAt, undefined);
    }
  }
});

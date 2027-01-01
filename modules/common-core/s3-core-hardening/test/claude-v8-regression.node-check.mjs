// Claude v8 external re-inspection regressions (C1/C2/H1/H2/H3/M1/M2/M3/L1).
// Each test names the defence it pins, so removing that defence
// (mutation) fails this file instead of surviving silently (H3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  utimesSync, writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  decideRouting, snapshotFrozen, validateShareRequest,
} from '../../s1-core-contract/src/validator.mjs';
import {
  consumeApprovalId, readConsumedLog,
} from '../../s1-core-contract/src/consume.mjs';
import { freshnessReport, loadLedger } from '../../s2-capability-ledger/src/ledger.mjs';
import {
  decideOps, decideRequest, decideRequestAndConsume, operationDigest,
} from '../src/normalize-decide.mjs';
import { approvalPayload, signApproval, publicKeyFingerprint } from '../src/approval-signature.mjs';

const NOW = Date.parse('2026-12-31T00:00:00Z');
const H = 'a'.repeat(64);
const GENESIS = '0'.repeat(64);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const fingerprint = publicKeyFingerprint(publicKey);
const trustedExec = { publicKey, expectedPublicKeyFingerprint: fingerprint,
  revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
  approverRegistry: [{ approverId: 'approver-1',
    publicKeyFingerprint: fingerprint, audiences: ['ORIGIN'],
    operationTypes: ['billing'], expiresAt: '2027-01-01T00:00:00Z' }] };
const base = { containsSecretValue: false, costUsd: 0, irreversible: true, sanitized: true };
const store = () => mkdtempSync(join(tmpdir(), 'v8-'));
const billingOp = (approvalId, payloadDigest = H) => {
  const op = {
    id: 'r1', type: 'billing', destination: 'external', dataClass: 'L0',
    ...base, payloadDigest, endpoint: 'https://endpoint.example.com/x', approvalId,
  };
  op.targetHash = operationDigest(op);
  return op;
};
const cardFor = (approvalId, targetHash) => signApproval(approvalPayload({ audience: 'ORIGIN',
  approvalId, operationType: 'billing', targetHash, nonce: 'n'.repeat(20),
  issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
}), privateKey);
function execute(approvalId, card, dir, pin) {
  const op = billingOp(approvalId);
  const fake = {
    approvalId, operationType: 'billing', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', targetHash: op.targetHash,
    issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
    status: 'approved', costUsd: 0,
  };
  return decideRequestAndConsume(
    { ops: [op], routingInput: {
      requestId: 'r1', artifactKind: 'execution', dataClass: 'L0', ...base,
      destination: 'external', endpoint: op.endpoint, payloadHash: op.targetHash,
      operationHash: op.targetHash, payloadDigest: op.payloadDigest,
      approval: { approvalId } } },
    { now: NOW, audience: 'ORIGIN', verifiedApprovals: new Map([[approvalId, fake]]),
      resolveApproval: () => fake,
      describeOperation: () => ({ operationType: 'billing', targetHash: op.targetHash }) },
    { ...trustedExec, storeDir: dir, expectedHeadHash: pin,
      signedApprovals: new Map([[approvalId, card]]) });
}

test('v8 C1: a signed card cannot be replayed under another Map key', () => {
  const card = cardFor('signed-once', billingOp('x').targetHash);
  const dir = store();
  const first = execute('signed-once', card, dir, GENESIS);
  assert.equal(first.decision, 'allow');
  for (const forged of ['forged-2', 'forged-3']) {
    const r = execute(forged, card, dir, first.consumedHeadHash);
    assert.equal(r.decision, 'deny', forged);
    assert.ok(r.premiseErrors.some((e) => e.includes('APPROVAL_ID_MISMATCH')));
  }
  // Gate side too: a verifiedApprovals record naming another id is
  // invalid even under the right Map key.
  const op = billingOp('a1');
  const wrong = {
    approvalId: 'someone-else', operationType: 'billing', targetHash: op.targetHash,
    issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
    status: 'approved', costUsd: 0,
  };
  assert.equal(decideOps([op],
    { now: NOW, audience: 'ORIGIN', verifiedApprovals: new Map([['a1', wrong]]) }).decision, 'deny');
});

test('v8 H3: execution entry binds the signature to the gate op target', () => {
  const card = cardFor('a1', billingOp('x', 'b'.repeat(64)).targetHash);
  assert.equal(execute('a1', card, store(), GENESIS).decision, 'deny');
});

const freeRequest = {
  ops: [{ id: 'f', type: 'local-read', destination: 'local', dataClass: 'L0',
    ...base, irreversible: false }],
  routingInput: { requestId: 'f', artifactKind: 'execution', dataClass: 'L0',
    ...base, irreversible: false, destination: 'local' },
};
const freeCtx = {
  now: NOW, audience: 'ORIGIN', originSystem: 'ORIGIN',
  describeOperation: () => ({ operationType: 'local-read', targetHash: operationDigest(freeRequest.ops[0]) }), // F-1 v9
};

test('v8 H1: approval-free execution honours the pin; pin/store are required', () => {
  const dir = store();
  const mismatch = decideRequestAndConsume(freeRequest, freeCtx,
    { storeDir: dir, expectedHeadHash: 'c'.repeat(64) });
  assert.equal(mismatch.decision, 'deny');
  assert.ok(mismatch.premiseErrors.includes('CONSUMED_HEAD_MISMATCH_VS_PIN'));
  const unpinned = decideRequestAndConsume(freeRequest, freeCtx, { storeDir: dir });
  assert.equal(unpinned.decision, 'deny');
  assert.ok(unpinned.premiseErrors.includes('CONSUMED_HEAD_PIN_REQUIRED'));
  const noStore = decideRequestAndConsume(freeRequest, freeCtx,
    { targetHash: H, audience: 'ORIGIN', expectedHeadHash: GENESIS });
  assert.equal(noStore.decision, 'deny');
  assert.ok(noStore.premiseErrors.includes('CONSUMPTION_STORE_REQUIRED'));
  const ok = decideRequestAndConsume(freeRequest, freeCtx,
    { ...trustedExec, storeDir: dir, expectedHeadHash: GENESIS });
  assert.equal(ok.decision, 'allow');
  assert.equal(ok.consumedHeadHash, GENESIS);
});

test('v8 M2: execution without a trusted descriptor denies', () => {
  const r = decideRequestAndConsume(freeRequest, { now: NOW },
    { storeDir: store(), expectedHeadHash: GENESIS });
  assert.equal(r.decision, 'deny');
  assert.ok(r.premiseErrors.includes('TRUSTED_DESCRIPTION_REQUIRED'));
  // Pure judgement may still use the gate-derived fallback.
  assert.equal(decideRequest(freeRequest, { now: NOW }).decision, 'allow');
});

test('v8 H2: sends bind payload digest and external endpoint', () => {
  const peer = { id: 'p', type: 'peer-share', destination: 'peer', dataClass: 'L0',
    ...base, irreversible: false };
  const noDigest = decideOps([peer], { now: NOW });
  assert.equal(noDigest.decision, 'deny');
  assert.ok(noDigest.reasons.some((r) => r.rule === 'PAYLOAD_DIGEST_REQUIRED'));
  assert.equal(decideOps([{ ...peer, payloadDigest: H }], { now: NOW }).decision, 'allow');
  const peerL2 = { ...peer, dataClass: 'L2', itemConsent: true,
    normalized: true, containsFreeText: false };
  assert.equal(decideOps([peerL2], { now: NOW }).decision, 'deny');
  assert.equal(decideOps([{ ...peerL2, payloadDigest: H }], { now: NOW }).decision, 'allow');
  // External send with bound approval but no endpoint.
  const ext0 = { id: 'e', type: 'external-send', destination: 'external',
    dataClass: 'L0', ...base, payloadDigest: H, approvalId: 'a1' };
  const digest = operationDigest(ext0);
  const rec = { approvalId: 'a1', operationType: 'external-send', targetHash: digest,
    issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
    status: 'approved', costUsd: 0 };
  const noEndpoint = decideOps([{ ...ext0, targetHash: digest }],
    { now: NOW, audience: 'ORIGIN', verifiedApprovals: new Map([['a1', rec]]) });
  assert.equal(noEndpoint.decision, 'deny');
  assert.ok(noEndpoint.reasons.some((r) => r.rule === 'ENDPOINT_REQUIRED'));
  // S1 share inspection agrees.
  assert.ok(validateShareRequest({ dataClass: 'L0', destination: 'peer',
    containsSecretValue: false, costUsd: 0 }).errors.includes('PAYLOAD_HASH_REQUIRED'));
  assert.ok(validateShareRequest({ dataClass: 'L0', destination: 'external',
    containsSecretValue: false, costUsd: 0, payloadHash: H,
    approval: { approvalId: 'a1' } }).errors.includes('ENDPOINT_REQUIRED'));
  // Endpoint swap between gate and routing is a premise violation.
  const op = billingOp('a1');
  const fake = { approvalId: 'a1', operationType: 'billing', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
    targetHash: op.targetHash, issuedAt: '2026-12-30T23:00:00Z',
    expiresAt: '2026-12-31T10:00:00Z', status: 'approved', costUsd: 0 };
  const swapped = decideRequest(
    { ops: [op], routingInput: {
      requestId: 'r1', artifactKind: 'execution', dataClass: 'L0', ...base,
      destination: 'external', endpoint: 'https://endpoint.example.com/other',
      payloadHash: op.targetHash, approval: { approvalId: 'a1' } } },
    { now: NOW, audience: 'ORIGIN', verifiedApprovals: new Map([['a1', fake]]),
      resolveApproval: () => fake,
      describeOperation: () => ({ operationType: 'billing', targetHash: op.targetHash }) });
  assert.equal(swapped.decision, 'deny');
  assert.ok(swapped.premiseErrors.includes('GATE_ROUTING_ENDPOINT_MISMATCH'));
});

test('v8 H3: L4 is denied for peer share at the public S1 entry', () => {
  const r = validateShareRequest(
    { dataClass: 'L4', destination: 'peer', containsSecretValue: false, costUsd: 0 });
  assert.equal(r.ok, false);
  assert.ok(r.errors.includes('L4_SHARE_DENIED'));
});

test('v8 H3: consumption-log prevHash chain break is detected', () => {
  const dir = store();
  const first = consumeApprovalId(dir, 'one', { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: GENESIS });
  assert.equal(first.ok, true);
  const second = consumeApprovalId(dir, 'two', { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: first.headHash });
  assert.equal(second.ok, true);
  const logPath = join(dir, 'consumed.log');
  const lines = readFileSync(logPath, 'utf8').trim().split('\n');
  const entry = JSON.parse(lines[1]);
  entry.prevHash = GENESIS; // break the link, keep shape valid
  // Recompute entryHash so ONLY the prevHash link is broken; without
  // this the hash check catches it and the chain check is unpinned
  // (mutation survived in spot-check, 2026-12-31).
  const { entryHash, ...rest } = entry;
  const canon = JSON.stringify(Object.fromEntries(
    Object.keys(rest).sort().map((k) => [k, rest[k]])));
  entry.entryHash = createHash('sha256').update(canon).digest('hex');
  lines[1] = JSON.stringify(entry);
  writeFileSync(logPath, `${lines.join('\n')}\n`);
  assert.throws(() => readConsumedLog(logPath), /CHAIN_BREAK|HASH_MISMATCH/);
});

test('v8 H3: a stale lock with a live owner is never stolen', () => {
  const dir = store();
  const lockDir = join(dir, '.consumed.lock');
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify(
    { pid: process.pid, token: 'live-owner', hostname: hostname() }));
  const old = new Date(Date.now() - 60000);
  utimesSync(lockDir, old, old);
  const r = consumeApprovalId(dir, 'x',
    { now: NOW, lockTimeoutMs: 50, lockStaleMs: 0, expectedHeadHash: GENESIS });
  assert.equal(r.ok, false);
  assert.ok(existsSync(join(lockDir, 'owner.json')), 'live lock must survive');
});

test('v8 H3/M4: redacted expiry is unknown freshness, never fresh', () => {
  const ledger = structuredClone(loadLedger());
  ledger.records[0].expiresAtRedacted = true;
  delete ledger.records[0].expiresAt;
  const report = freshnessReport(ledger, NOW);
  assert.equal(report[0].fresh, null);
  assert.equal(report[0].expiryStatus, 'redacted-private');
});

test('v8 M1: capability override does not move the lead on personal data', () => {
  const snap = (recordId, allAxesMin, passed) => ({
    source: 'capability-ledger', recordId,
    evidenceRef: `capability-ledger:${recordId}`, taskCategory: 'cat',
    allAxesMin, passed, denominator: 50, evidenceStage: 'EXECUTED',
    measuredAt: '2026-12-30T00:00:00Z',
    // D-04 (Perplexity v8, integrated): R5 snapshots must carry an
    // explicit expiry or they cannot drive a lead change at all;
    // M1 is about usable snapshots on personal data.
    expiresAt: '2027-01-15T00:00:00Z',
  });
  const capability = { ORIGIN: snap('a', 5, false), SOLA: snap('b', 9.5, true) };
  const describe = () => ({ operationType: 'local-read', targetHash: null });
  const personal = decideRouting({
    requestId: 'r', artifactKind: 'execution', dataClass: 'L2',
    destination: 'local', costUsd: 0, irreversible: false,
    containsSecretValue: false, taskCategory: 'cat',
    // D-09 follow-up (Perplexity v8, integrated): top-level L2 local
    // also requires the consent trio in both gates; without it the
    // request blocks before lead selection and M1 is not exercised.
    itemConsent: true, normalized: true, containsFreeText: false,
  }, { now: NOW, describeOperation: describe, capability, originSystem: 'ORIGIN', audience: 'ORIGIN' });
  assert.notEqual(personal.reasonCode, 'CAPABILITY_OVERRIDE');
  assert.equal(personal.lead, 'ORIGIN');
  assert.equal(personal.interopAllowed, false);
});

test('v8 M3: ledger CLI rejects a tampered ledger via the pin', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const dataDir = join(here, '..', '..', 's2-capability-ledger', 'data');
  const cli = join(here, '..', '..', 's2-capability-ledger', 'src', 'validate-ledger.mjs');
  const dir = store();
  const ledgerPath = join(dir, 'capability-ledger.json');
  const pinPath = join(dir, 'ledger-pin.json');
  copyFileSync(join(dataDir, 'capability-ledger.json'), ledgerPath);
  copyFileSync(join(dataDir, 'ledger-pin.json'), pinPath);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  const rec = ledger.records.find((x) => x.numerator !== undefined
    && x.numerator < x.denominator);
  rec.numerator = rec.denominator;
  writeFileSync(ledgerPath, JSON.stringify(ledger));
  const r = spawnSync(process.execPath, [cli, ledgerPath, pinPath],
    { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.ok(r.stdout.includes('LEDGER_DIGEST_MISMATCH'));
  // Missing pin fails closed too.
  const noPin = spawnSync(process.execPath, [cli, ledgerPath, join(dir, 'absent.json')],
    { encoding: 'utf8' });
  assert.notEqual(noPin.status, 0);
  assert.ok(noPin.stdout.includes('LEDGER_PIN_REQUIRED'));
});

test('v8 L1: oversized sparse input is refused fast, by name', () => {
  assert.throws(() => snapshotFrozen({ unknown: new Array(3_000_000) }),
    /INPUT_TOO_LARGE/);
  const r = decideOps([{ id: 'x', type: 'local-read', destination: 'local',
    dataClass: 'L0', ...base, irreversible: false,
    unknown: new Array(3_000_000) }], { now: NOW });
  assert.equal(r.decision, 'deny');
});

// Signed approval prototype tests. Keys are ephemeral in-memory test keys
// generated per run; no real key is created, written or stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  operationHash, approvalPayload, signApproval, verifyApproval,
  consumeSignedApproval, readConsumedLog, verifiedApprovalsFromRecords,
  makeApprovalResolver,
} from '../src/approval-signature.mjs';
import { decideOps, decideRequest, decideRequestAndConsume, decideNormalizedOps, normalizeOp, operationDigest } from '../src/normalize-decide.mjs';
import { validateApproval } from '../../s1-core-contract/src/validator.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const NOW = '2026-12-30T12:00:00+09:00';
const descriptor = { type: 'production-publish', target: 'origin-personal', commit: 'abc123' };
const payloadDigest = operationHash(descriptor);
// The approval target is the digest of the exact operation (C-2).
const publishOp = {
  id: 'pub', type: 'production-publish', destination: 'external', dataClass: 'L1',
  containsSecretValue: false, costUsd: 0, irreversible: true, sanitized: true,
  payloadDigest, approvalId: 'appr-test-1',
};
publishOp.targetHash = operationDigest(normalizeOp(publishOp));
const targetHash = publishOp.targetHash;
const payload = approvalPayload({
  approvalId: 'appr-test-1', operationType: 'production-publish', targetHash,
  issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
  nonce: '0123456789abcdef0123',
});
const record = signApproval(payload, privateKey);
const verifyOpts = {
  publicKey, expectedOperationType: 'production-publish', expectedTargetHash: targetHash, now: NOW,
};

test('valid signed approval verifies; operation hash is descriptor-bound', () => {
  assert.deepEqual(verifyApproval(record, verifyOpts), { ok: true, errors: [] });
  assert.notEqual(operationHash({ ...descriptor, commit: 'def456' }), payloadDigest);
  // Key order in the descriptor does not change the hash (canonical form).
  assert.equal(operationHash({ commit: 'abc123', target: 'origin-personal', type: 'production-publish' }), payloadDigest);
});

test('tampering with payload or signature is rejected', () => {
  const tamperedPayload = { ...record, payload: { ...payload, expiresAt: '2026-12-31T13:00:00+09:00' } };
  assert.equal(verifyApproval(tamperedPayload, verifyOpts).ok, false);
  const sig = Buffer.from(record.signature, 'base64');
  sig[0] ^= 1;
  assert.equal(verifyApproval({ ...record, signature: sig.toString('base64') }, verifyOpts).ok, false);
  assert.equal(verifyApproval({ ...record, signature: record.signature + 'junk' }, verifyOpts).ok, false);
  assert.equal(verifyApproval(record, { ...verifyOpts, publicKey: other.publicKey }).ok, false);
  assert.equal(verifyApproval({ ...record, alg: 'none' }, verifyOpts).ok, false);
});

test('expired / not-yet-valid / over-long TTL are rejected at the verifier clock', async () => {
  assert.ok(verifyApproval(record, { ...verifyOpts, now: '2026-12-30T13:00:00+09:00' })
    .errors.includes('EXPIRED')); // expiry instant itself is expired
  assert.ok(verifyApproval(record, { ...verifyOpts, now: '2026-12-30T10:59:59+09:00' })
    .errors.includes('NOT_YET_VALID'));
  // Signer refuses over-long TTL; verifier must also refuse if a record
  // was produced some other way (crafted here with raw crypto).
  assert.throws(() => signApproval(
    { ...payload, approvalId: 'x', expiresAt: '2026-12-31T11:00:01+09:00' }, privateKey));
  const { sign } = await import('node:crypto');
  const { canonicalize } = await import('../src/canonical.mjs');
  const longPayload = { ...payload, approvalId: 'x', expiresAt: '2026-12-31T11:00:01+09:00' };
  const longLived = {
    alg: 'Ed25519', payload: longPayload,
    signature: sign(null, Buffer.from(canonicalize(longPayload)), privateKey).toString('base64'),
  };
  assert.ok(verifyApproval(longLived, verifyOpts).errors.includes('TTL_EXCEEDS_24H'));
  // A requester-supplied clock is not an input: omitting verifier now fails.
  assert.ok(verifyApproval(record, { ...verifyOpts, now: undefined })
    .errors.includes('VERIFIER_NOW_REQUIRED'));
});

test('approval cannot be diverted to another operation or type', () => {
  const otherHash = operationHash({ ...descriptor, commit: 'evil' });
  assert.ok(verifyApproval(record, { ...verifyOpts, expectedTargetHash: otherHash })
    .errors.includes('TARGET_HASH_MISMATCH'));
  assert.ok(verifyApproval(record, { ...verifyOpts, expectedOperationType: 'data-delete' })
    .errors.includes('OPERATION_TYPE_MISMATCH'));
  assert.ok(verifyApproval(record, { ...verifyOpts, expectedTargetHash: undefined })
    .errors.includes('EXPECTED_TARGET_HASH_REQUIRED'));
});

test('single consumption via append-only log; reuse is rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3-approval-'));
  const logPath = join(dir, 'consumed.log');
  const first = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir });
  assert.equal(first.ok, true);
  assert.match(first.headHash, /^[0-9a-f]{64}$/);
  const again = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir });
  assert.equal(again.ok, false);
  assert.ok(again.errors.includes('ALREADY_CONSUMED'));
  // Log is append-only lines; a second distinct approval appends, not rewrites.
  const second = signApproval({ ...payload, approvalId: 'appr-test-2', nonce: 'fedcba9876543210fedc' }, privateKey);
  assert.equal(consumeSignedApproval(second, { ...verifyOpts, storeDir: dir }).ok, true);
  const lines = readFileSync(logPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(readConsumedLog(logPath)[0].approvalId, 'appr-test-1');
  // Expired approvals are not consumed (and do not burn the log).
  const expired = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir, now: '2026-12-30T14:00:00+09:00' });
  assert.equal(expired.ok, false);
  assert.equal(readConsumedLog(logPath).length, 2);
});

test('corrupt consumed log fails closed (throws, never silently allows)', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3-approval-corrupt-'));
  const logPath = join(dir, 'consumed.log');
  writeFileSync(logPath, '{"approvalId":"appr-test-1"}\n{"truncated"');
  assert.throws(() => consumeSignedApproval(record, { ...verifyOpts, storeDir: dir }));
});

test('integration: only a verified approval reaches the decision gate', () => {
  const op = publishOp;
  // Unverified claim: deny.
  assert.equal(decideOps([op], { now: NOW }).decision, 'deny');
  // After signature verification the wiring layer may register it.
  assert.equal(verifyApproval(record, verifyOpts).ok, true);
  const verifiedApprovals = verifiedApprovalsFromRecords([record], { publicKey, now: NOW });
  assert.equal(verifiedApprovals.size, 1);
  // One card, both layers (H-3): the signed payload is an S1 card, and
  // the resolver hands S1 exactly the verified record.
  assert.equal(validateApproval(payload, {
    now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: targetHash,
  }).ok, true);
  const resolver = makeApprovalResolver([record], { publicKey, now: NOW });
  assert.equal(resolver(payload.approvalId).targetHash, targetHash);
  assert.equal(resolver('nope'), null);
  assert.equal(decideOps([op], { now: NOW, verifiedApprovals }).decision, 'allow');
  // Same approval stretched over two operations: deny.
  assert.equal(decideOps([op, { ...op, id: 'pub2' }], { now: NOW, verifiedApprovals }).decision, 'deny');
});

test('regression D10/H-3: one signed model-inference card passes gate + routing together', () => {
  const op = {
    id: 'm', type: 'model-inference', destination: 'model-inference', dataClass: 'L1',
    containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true,
    payloadDigest: operationHash({ prompt: 'synthetic' }), approvalId: 'appr-model-1',
  };
  op.targetHash = operationDigest(normalizeOp(op));
  const modelRecord = signApproval(approvalPayload({
    approvalId: 'appr-model-1', operationType: 'model-inference', targetHash: op.targetHash,
    issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
    nonce: '0123456789abcdef0123',
  }), privateKey);
  const routingInput = {
    requestId: 'm', artifactKind: 'knowledge', dataClass: 'L1', containsSecretValue: false,
    costUsd: 0, irreversible: false, destination: 'model-inference',
    sanitized: true, payloadHash: op.targetHash, approval: { approvalId: 'appr-model-1' },
  };
  const ctx = {
    now: NOW,
    verifiedApprovals: verifiedApprovalsFromRecords([modelRecord], { publicKey, now: NOW }),
    resolveApproval: makeApprovalResolver([modelRecord], { publicKey, now: NOW }),
    describeOperation: () => ({ operationType: 'model-inference', targetHash: op.targetHash }),
  };
  const joint = decideRequest({ ops: [op], routingInput }, ctx);
  assert.equal(joint.gate.decision, 'allow');
  assert.equal(joint.routing.status, 'routed');
  assert.equal(joint.decision, 'allow');
  // Mutating the op after approval breaks the joint decision (C-2).
  assert.equal(decideRequest({ ops: [{ ...op, dataClass: 'L2' }], routingInput }, ctx).decision, 'deny');
  // Without the verified resolver the routing side refuses (C-3).
  const { resolveApproval, ...noResolver } = ctx;
  assert.equal(decideRequest({ ops: [op], routingInput }, noResolver).decision, 'deny');
});

test('regression H-5: short nonce is rejected at signing', () => {
  assert.throws(() => signApproval({ ...payload, nonce: 'short' }, privateKey), /NONCE_TOO_SHORT/);
});

test('regression RE4: decideRequest binds gate ops to routing units (probe P3)', async () => {
  const { decideRequest: dr } = await import('../src/normalize-decide.mjs');
  const readOp = { id: 'a', type: 'local-read', destination: 'local', dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false };
  const unrelated = dr({ ops: [readOp], routingInput: { requestId: 'x', artifactKind: 'execution', dataClass: 'L3', costUsd: 0, irreversible: false, containsSecretValue: false } }, { now: NOW });
  assert.equal(unrelated.decision, 'deny');
  assert.ok(unrelated.premiseErrors.length > 0);
  const matched = dr({ ops: [readOp], routingInput: { requestId: 'a', artifactKind: 'execution', dataClass: 'L0', costUsd: 0, irreversible: false, containsSecretValue: false, destination: 'local' } }, { now: NOW });
  assert.equal(matched.decision, 'allow');
  assert.deepEqual(matched.premiseErrors, []);
  // Secret flag omitted on the routing side: premise code, deny (P6 joint path).
  const noFlag = dr({ ops: [readOp], routingInput: { requestId: 'a', artifactKind: 'execution', dataClass: 'L0', costUsd: 0, irreversible: false, destination: 'local' } }, { now: NOW });
  assert.equal(noFlag.decision, 'deny');
  assert.ok(noFlag.premiseErrors.includes('SECRET_FLAG_REQUIRED'));
});

test('regression RE4: malformed normalized op, frozen ops, endpoint binding (P5/P7)', async () => {
  const { decideNormalizedOps } = await import('../src/normalize-decide.mjs');
  const bad = decideNormalizedOps([{ id: 'p', type: 'peer-share', destination: 'peer', dataClass: 'L1', containsSecretValue: false, costUsd: 0, irreversible: 'yes', approvalId: null, unknownFields: [] }], { now: NOW });
  assert.equal(bad.decision, 'deny');
  const raw = { id: 'e', type: 'external-send', destination: 'external', dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true, endpoint: 'https://example.invalid/a', payloadDigest: operationHash({ x: 1 }), approvalId: 'appr-e' };
  const normalized = normalizeOp(raw);
  assert.ok(Object.isFrozen(normalized) && Object.isFrozen(normalized.unknownFields));
  raw.endpoint = 'https://example.invalid/b';
  assert.equal(normalized.endpoint, 'https://example.invalid/a');
  const targetHash = operationDigest(normalized);
  const rec = signApproval(approvalPayload({
    approvalId: 'appr-e', operationType: 'external-send', targetHash,
    issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
    nonce: '0123456789abcdef0123',
  }), privateKey);
  assert.ok(Object.isFrozen(rec) && Object.isFrozen(rec.payload));
  const verified = verifiedApprovalsFromRecords([rec], { publicKey, now: NOW });
  assert.ok(Object.isFrozen(verified.get('appr-e')));
  const withHash = { ...raw, endpoint: 'https://example.invalid/a', targetHash };
  assert.equal(decideOps([withHash], { now: NOW, verifiedApprovals: verified }).decision, 'allow');
  // Recipient swap after approval: digest recomputation invalidates it.
  assert.equal(decideOps([{ ...withHash, endpoint: 'https://example.invalid/b' }], { now: NOW, verifiedApprovals: verified }).decision, 'deny');
});

// --- External re-re-re-inspection (ORIGIN PR #1972, Genspark) X-3..X-7 ---
const HASH64 = 'a'.repeat(64);
const boundGateOp = (over = {}) => {
  const op = {
    id: 'm', type: 'model-inference', destination: 'model-inference', dataClass: 'L2',
    containsSecretValue: false, costUsd: 0, irreversible: false,
    itemConsent: true, normalized: true, containsFreeText: false,
    modelSendConsent: true, zdrRoute: true,
    payloadDigest: HASH64, approvalId: 'appr-x', ...over,
  };
  op.targetHash = operationDigest(op);
  return op;
};
const gateCtx = (op) => ({
  now: NOW,
  verifiedApprovals: new Map([['appr-x', {
    operationType: op.type, targetHash: op.targetHash,
    expiresAt: '2026-12-30T13:00:00+09:00',
  }]]),
});

test('regression X-4: L2 model inference needs modelSendConsent + zdrRoute in S3 too', () => {
  const op = boundGateOp();
  assert.equal(decideOps([op], gateCtx(op)).decision, 'allow');
  for (const over of [{ modelSendConsent: false }, { modelSendConsent: undefined },
    { zdrRoute: false }, { zdr: false, zdrRoute: undefined }]) {
    const bad = boundGateOp(over);
    const r = decideOps([bad], gateCtx(bad));
    assert.equal(r.decision, 'deny', JSON.stringify(over));
  }
  const noConsent = decideOps([boundGateOp({ modelSendConsent: undefined })],
    gateCtx(boundGateOp({ modelSendConsent: undefined })));
  assert.ok(noConsent.reasons.some((r) => r.rule === 'L2_MODEL_SEND_CONSENT_REQUIRED'));
  // Old name 'zdr' is an alias, normalized to zdrRoute; conflict denies.
  assert.equal(normalizeOp({ ...op, zdrRoute: undefined, zdr: true }).zdrRoute, true);
  assert.deepEqual(normalizeOp({ ...op, zdr: false }).unknownFields, ['zdr']);
  assert.equal(decideOps([{ ...op, zdr: false }], gateCtx(op)).decision, 'deny');
});

test('regression X-6/X-7: digest is normalization-invariant; normalizeOp is idempotent', () => {
  const raw = { id: 'x', type: 'local-read', destination: 'local', dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false };
  assert.equal(operationDigest(raw), operationDigest(normalizeOp(raw)));
  assert.equal(operationDigest(raw), operationDigest(normalizeOp(normalizeOp(raw))));
  assert.deepEqual(normalizeOp(normalizeOp(raw)), normalizeOp(raw));
  assert.deepEqual(normalizeOp(raw).unknownFields, []);
  assert.equal(decideOps([normalizeOp(raw)], { now: NOW }).decision, 'allow');
  assert.equal(decideNormalizedOps([normalizeOp(raw)], { now: NOW }).decision, 'allow');
  // Signing the raw-form digest now passes the gate (no trap either way).
  const op = boundGateOp();
  assert.equal(op.targetHash, operationDigest(normalizeOp(op)));
  assert.equal(decideOps([op], gateCtx(op)).decision, 'allow');
});

test('regression X-3: decideRequest cross-checks both inputs, incl. composite top and interop', () => {
  const readOp = { id: 's', type: 'local-read', destination: 'local', dataClass: 'L1', containsSecretValue: false, costUsd: 0, irreversible: false };
  // Composite top declaring a peer send no gate op represents.
  const topSend = decideRequest({
    ops: [readOp],
    routingInput: {
      requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
      dataClass: 'L1', costUsd: 0, irreversible: false, containsSecretValue: false,
      destination: 'peer',
      steps: [{ stepId: 's', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false, destination: 'local' }],
    },
  }, { now: NOW });
  assert.equal(topSend.decision, 'deny');
  assert.ok(topSend.premiseErrors.includes('GATE_ROUTING_TOP_DESTINATION_UNBOUND'));
  // Caller descriptor describing a different operation than the gate op.
  const described = decideRequest({
    ops: [{ ...readOp, id: 'a' }],
    routingInput: { requestId: 'a', artifactKind: 'execution', dataClass: 'L1', costUsd: 0, irreversible: false, containsSecretValue: false, destination: 'local' },
  }, { now: NOW, describeOperation: () => ({ operationType: 'data-delete', targetHash: HASH64 }) });
  assert.equal(described.decision, 'deny');
  assert.ok(described.premiseErrors.includes('GATE_ROUTING_OPERATION_TYPE_MISMATCH'));
  // L3 work: local-only, interop never allowed through the joint entry.
  const l3 = decideRequest({
    ops: [{ ...readOp, id: 'a', dataClass: 'L3' }],
    routingInput: { requestId: 'a', artifactKind: 'execution', dataClass: 'L3', costUsd: 0, irreversible: false, containsSecretValue: false, destination: 'local' },
  }, { now: NOW });
  assert.equal(l3.routing.interopAllowed, false);
  // Consent flag present on one side only (X-4 joint path).
  const op = boundGateOp();
  const routingInput = {
    requestId: 'm', artifactKind: 'knowledge', dataClass: 'L2', costUsd: 0,
    irreversible: false, containsSecretValue: false, destination: 'model-inference',
    itemConsent: true, normalized: true, containsFreeText: false,
    zdrRoute: true, payloadHash: op.targetHash, approval: { approvalId: 'appr-x' },
  };
  const ctx = {
    ...gateCtx(op),
    resolveApproval: () => ({
      approvalId: 'appr-x', operationType: 'model-inference', operationCount: 1,
      targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
      expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null, costUsd: 0, status: 'approved',
    }),
  };
  // modelSendConsent omitted on routing side: deny, not allow.
  assert.equal(decideRequest({ ops: [op], routingInput }, ctx).decision, 'deny');
  assert.equal(decideRequest(
    { ops: [op], routingInput: { ...routingInput, modelSendConsent: true } }, ctx).decision, 'allow');
});

test('regression X-5: decideRequestAndConsume allows once; replay denies', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3-x5-'));
  const op = boundGateOp();
  const routingInput = {
    requestId: 'm', artifactKind: 'knowledge', dataClass: 'L2', costUsd: 0,
    irreversible: false, containsSecretValue: false, destination: 'model-inference',
    itemConsent: true, normalized: true, containsFreeText: false,
    modelSendConsent: true, zdrRoute: true,
    payloadHash: op.targetHash, approval: { approvalId: 'appr-x' },
  };
  const ctx = {
    ...gateCtx(op),
    resolveApproval: () => ({
      approvalId: 'appr-x', operationType: 'model-inference', operationCount: 1,
      targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
      expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null, costUsd: 0, status: 'approved',
    }),
  };
  // No consumption store: approval-bearing allow is refused.
  assert.equal(decideRequestAndConsume({ ops: [op], routingInput }, ctx, {}).decision, 'deny');
  const first = decideRequestAndConsume({ ops: [op], routingInput }, ctx, { storeDir: dir });
  assert.equal(first.decision, 'allow');
  assert.deepEqual(first.consumedApprovalIds, ['appr-x']);
  const replay = decideRequestAndConsume({ ops: [op], routingInput }, ctx, { storeDir: dir });
  assert.equal(replay.decision, 'deny');
});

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
  makeApprovalResolver, publicKeyFingerprint,
} from '../src/approval-signature.mjs';
import { decideOps, decideRequest, decideRequestAndConsume, decideNormalizedOps, normalizeOp, operationDigest } from '../src/normalize-decide.mjs';
import { CONTRACT, validateApproval, validateShareRequest } from '../../s1-core-contract/src/validator.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const NOW = '2026-12-30T12:00:00+09:00';
const GENESIS = '0'.repeat(64); // F-04: external head pin for a fresh store
const descriptor = { type: 'production-publish', target: 'origin-personal', commit: 'abc123' };
const payloadDigest = operationHash(descriptor);
// The approval target is the digest of the exact operation (C-2).
const publishOp = {
  id: 'pub', type: 'production-publish', destination: 'external', dataClass: 'L1',
  containsSecretValue: false, costUsd: 0, irreversible: true, sanitized: true,
  payloadDigest, endpoint: 'https://endpoint.example.com/publish', approvalId: 'appr-test-1',
};
publishOp.targetHash = operationDigest(normalizeOp(publishOp));
const targetHash = publishOp.targetHash;
const payload = approvalPayload({ audience: 'ORIGIN',
  approvalId: 'appr-test-1', operationType: 'production-publish', targetHash,
  issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
  nonce: '0123456789abcdef0123',
});
const record = signApproval(payload, privateKey);
const fingerprint = publicKeyFingerprint(publicKey);
// Trusted-side execution config (2027-01-02 residual bypass):
// state-changing entries require the key pin, explicit revocation
// lists and an approver registry; pure verify helpers accept them.
const trustedExec = {
  publicKey, expectedPublicKeyFingerprint: fingerprint,
  revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
  approverRegistry: [{ approverId: 'approver-1',
    publicKeyFingerprint: fingerprint, audiences: ['ORIGIN'],
    operationTypes: ['production-publish', 'model-inference'],
    expiresAt: '2027-01-01T00:00:00+09:00' }],
};
const verifyOpts = {
  publicKey, expectedOperationType: 'production-publish', expectedTargetHash: targetHash, expectedAudience: 'ORIGIN', now: NOW,
  expectedPublicKeyFingerprint: fingerprint,
  revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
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
  assert.ok(verifyApproval(record, { ...verifyOpts, expectedTargetHash: otherHash, expectedAudience: 'ORIGIN' })
    .errors.includes('TARGET_HASH_MISMATCH'));
  assert.ok(verifyApproval(record, { ...verifyOpts, expectedOperationType: 'data-delete' })
    .errors.includes('OPERATION_TYPE_MISMATCH'));
  assert.ok(verifyApproval(record, { ...verifyOpts, expectedTargetHash: undefined, expectedAudience: 'ORIGIN' })
    .errors.includes('EXPECTED_TARGET_HASH_REQUIRED'));
});

test('single consumption via append-only log; reuse is rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3-approval-'));
  const logPath = join(dir, 'consumed.log');
  const first = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir, expectedHeadHash: GENESIS });
  assert.equal(first.ok, true);
  assert.match(first.headHash, /^[0-9a-f]{64}$/);
  const again = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir, expectedHeadHash: first.headHash });
  assert.equal(again.ok, false);
  assert.ok(again.errors.includes('ALREADY_CONSUMED'));
  // Log is append-only lines; a second distinct approval appends, not rewrites.
  const second = signApproval({ ...payload, approvalId: 'appr-test-2', nonce: 'fedcba9876543210fedc' }, privateKey);
  const secondResult = consumeSignedApproval(second, { ...verifyOpts, storeDir: dir, expectedHeadHash: first.headHash });
  assert.equal(secondResult.ok, true);
  const lines = readFileSync(logPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(readConsumedLog(logPath)[0].approvalId, 'appr-test-1');
  // Expired approvals are not consumed (and do not burn the log).
  const expired = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir, expectedHeadHash: secondResult.headHash, now: '2026-12-30T14:00:00+09:00' });
  assert.equal(expired.ok, false);
  assert.equal(readConsumedLog(logPath).length, 2);
});

test('corrupt consumed log fails closed (throws, never silently allows)', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3-approval-corrupt-'));
  const logPath = join(dir, 'consumed.log');
  writeFileSync(logPath, '{"approvalId":"appr-test-1"}\n{"truncated"');
  assert.throws(() => consumeSignedApproval(record, { ...verifyOpts, storeDir: dir, expectedHeadHash: GENESIS }));
});

test('integration: only a verified approval reaches the decision gate', () => {
  const op = publishOp;
  // Unverified claim: deny.
  assert.equal(decideOps([op], { now: NOW }).decision, 'deny');
  // After signature verification the wiring layer may register it.
  assert.equal(verifyApproval(record, verifyOpts).ok, true);
  const verifiedApprovals = verifiedApprovalsFromRecords([record], { publicKey, now: NOW, expectedAudience: 'ORIGIN' });
  assert.equal(verifiedApprovals.size, 1);
  // One card, both layers (H-3): the signed payload is an S1 card, and
  // the resolver hands S1 exactly the verified record.
  assert.equal(validateApproval(payload, {
    now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: targetHash, expectedAudience: 'ORIGIN',
  }).ok, true);
  const resolver = makeApprovalResolver([record], { publicKey, now: NOW, expectedAudience: 'ORIGIN' });
  assert.equal(resolver(payload.approvalId).targetHash, targetHash);
  assert.equal(resolver('nope'), null);
  assert.equal(decideOps([op], { now: NOW, audience: 'ORIGIN', verifiedApprovals }).decision, 'allow');
  // Same approval stretched over two operations: deny.
  assert.equal(decideOps([op, { ...op, id: 'pub2' }], { now: NOW, audience: 'ORIGIN', verifiedApprovals }).decision, 'deny');
});

test('regression D10/H-3: one signed model-inference card passes gate + routing together', () => {
  const op = {
    id: 'm', type: 'model-inference', destination: 'model-inference', dataClass: 'L1',
    containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true,
    payloadDigest: operationHash({ prompt: 'synthetic' }), approvalId: 'appr-model-1',
  };
  op.targetHash = operationDigest(normalizeOp(op));
  const modelRecord = signApproval(approvalPayload({ audience: 'ORIGIN',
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
    now: NOW, audience: 'ORIGIN',
    verifiedApprovals: verifiedApprovalsFromRecords([modelRecord], { publicKey, now: NOW, expectedAudience: 'ORIGIN' }),
    resolveApproval: makeApprovalResolver([modelRecord], { publicKey, now: NOW, expectedAudience: 'ORIGIN' }),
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
  const raw = { id: 'e', type: 'external-send', destination: 'external', dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true, endpoint: 'https://endpoint.example.com/a', payloadDigest: operationHash({ x: 1 }), approvalId: 'appr-e' };
  const normalized = normalizeOp(raw);
  assert.ok(Object.isFrozen(normalized) && Object.isFrozen(normalized.unknownFields));
  raw.endpoint = 'https://endpoint.example.com/b';
  assert.equal(normalized.endpoint, 'https://endpoint.example.com/a');
  const targetHash = operationDigest(normalized);
  const rec = signApproval(approvalPayload({ audience: 'ORIGIN',
    approvalId: 'appr-e', operationType: 'external-send', targetHash,
    issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
    nonce: '0123456789abcdef0123',
  }), privateKey);
  assert.ok(Object.isFrozen(rec) && Object.isFrozen(rec.payload));
  const verified = verifiedApprovalsFromRecords([rec], { publicKey, now: NOW, expectedAudience: 'ORIGIN' });
  assert.ok(Object.isFrozen(verified.get('appr-e')));
  const withHash = { ...raw, endpoint: 'https://endpoint.example.com/a', targetHash };
  assert.equal(decideOps([withHash], { now: NOW, audience: 'ORIGIN', verifiedApprovals: verified }).decision, 'allow');
  // Recipient swap after approval: digest recomputation invalidates it.
  assert.equal(decideOps([{ ...withHash, endpoint: 'https://endpoint.example.com/b' }], { now: NOW, audience: 'ORIGIN', verifiedApprovals: verified }).decision, 'deny');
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
// D4 (Claude v7): execution requires the signed record + publicKey.
const signedFor = (op, approvalId = 'appr-x') => signApproval(approvalPayload({ audience: 'ORIGIN',
  approvalId, operationType: op.type, targetHash: op.targetHash,
  issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
  nonce: '0123456789abcdef0123',
}), privateKey);
const gateCtx = (op) => ({
  now: NOW, audience: 'ORIGIN',
  verifiedApprovals: new Map([['appr-x', {
    approvalId: 'appr-x', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: op.type, targetHash: op.targetHash,
    expiresAt: '2026-12-30T13:00:00+09:00',
    // Full gate-checked shape (Claude v5).
    issuedAt: '2026-12-30T11:00:00+09:00', status: 'approved', costUsd: 0,
  }]]),
  // v8 M2: the execution entry requires a trusted descriptor.
  describeOperation: () => ({ operationType: op.type, targetHash: op.targetHash }),
  originSystem: 'ORIGIN', // F-3 v9 (audience is set above; duplicate removed for CodeQL)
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
    zdrRoute: true, payloadHash: op.targetHash, operationHash: op.targetHash, payloadDigest: HASH64, approval: { approvalId: 'appr-x' },
  };
  const ctx = {
    ...gateCtx(op),
    resolveApproval: () => ({
      approvalId: 'appr-x', operationType: 'model-inference', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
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
    payloadHash: op.targetHash, operationHash: op.targetHash, payloadDigest: HASH64, approval: { approvalId: 'appr-x' },
  };
  const ctx = {
    ...gateCtx(op),
    resolveApproval: () => ({
      approvalId: 'appr-x', operationType: 'model-inference', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
      targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
      expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null, costUsd: 0, status: 'approved',
    }),
  };
  // No consumption store: approval-bearing allow is refused.
  assert.equal(decideRequestAndConsume({ ops: [op], routingInput }, ctx, {}).decision, 'deny');
  // D4: hand-built verifiedApprovals without signature proof refuse.
  const unsigned = decideRequestAndConsume({ ops: [op], routingInput }, ctx, { ...trustedExec, storeDir: dir, expectedHeadHash: '0'.repeat(64) });
  assert.equal(unsigned.decision, 'deny');
  assert.ok(unsigned.premiseErrors.includes('SIGNATURE_VERIFICATION_REQUIRED'));
  const execOpts = { ...trustedExec, storeDir: dir, signedApprovals: [signedFor(op)], expectedHeadHash: '0'.repeat(64) };
  const first = decideRequestAndConsume({ ops: [op], routingInput }, ctx, execOpts);
  assert.equal(first.decision, 'allow');
  assert.deepEqual(first.consumedApprovalIds, ['appr-x']);
  // D4: the consumption head is returned for pinning.
  assert.match(first.consumedHeadHash, /^[0-9a-f]{64}$/);
  const replay = decideRequestAndConsume({ ops: [op], routingInput }, ctx,
    { ...execOpts, expectedHeadHash: first.consumedHeadHash });
  assert.equal(replay.decision, 'deny');
});

// --- External re-inspection (SOLA PR #17 v5, Perplexity) D-1..D-3 ---
const cardFor = (type, targetHash, approvalId = 'appr-1') => ({
  approvalId, operationType: type, operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', targetHash,
  issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
  consumedAt: null, costUsd: 0, status: 'approved',
});

test('regression D-2: all 16 STRICT types pass both gates with one card', () => {
  const { strictTypes, fixedDestinations } = CONTRACT.operations;
  assert.equal(strictTypes.length, 16);
  for (const type of strictTypes) {
    const destination = fixedDestinations[type];
    for (const dataClass of destination === 'external' ? ['L0', 'L1'] : ['L0']) {
      const op0 = {
        id: 'req-1', type, destination, dataClass, containsSecretValue: false,
        costUsd: 0, irreversible: true, sanitized: true, itemConsent: true,
        normalized: true, containsFreeText: false, modelSendConsent: true,
        zdrRoute: true, payloadDigest: HASH64,
        ...(destination === 'external' ? { endpoint: 'https://endpoint.example.com/strict' } : {}),
      };
      const digest = operationDigest(op0);
      const op = { ...op0, targetHash: digest, approvalId: 'appr-1' };
      const record = cardFor(type, digest);
      const routingInput = {
        requestId: 'req-1', artifactKind: 'execution', dataClass, destination,
        costUsd: 0, irreversible: true, containsSecretValue: false,
        sanitized: true, itemConsent: true, normalized: true,
        containsFreeText: false, modelSendConsent: true, zdrRoute: true,
        // v8 H2: peer routing names the gate op's payloadDigest;
        // external/model routing names the approval targetHash.
        payloadHash: destination === 'peer' ? HASH64 : digest,
        approval: { approvalId: 'appr-1' },
        ...(destination === 'external' ? { endpoint: 'https://endpoint.example.com/strict' } : {}),
      };
      const ctx = {
        now: NOW, audience: 'ORIGIN',
        verifiedApprovals: new Map([['appr-1', record]]),
        resolveApproval: (id) => (id === 'appr-1' ? record : null),
        describeOperation: () => ({ operationType: type, targetHash: digest }),
      };
      const joint = decideRequest({ ops: [op], routingInput }, ctx);
      assert.equal(joint.gate.decision, 'allow', `${type}/${dataClass} gate`);
      assert.equal(joint.routing.status, 'routed', `${type}/${dataClass} routing ${JSON.stringify(joint.routing.shareErrors)}`);
      assert.equal(joint.decision, 'allow', `${type}/${dataClass} joint`);
      // Substituting an external-send card never passes the joint gate.
      if (type !== 'external-send') {
        const wrong = cardFor('external-send', digest);
        const denied = decideRequest({ ops: [op], routingInput }, {
          ...ctx,
          verifiedApprovals: new Map([['appr-1', wrong]]),
          resolveApproval: () => wrong,
        });
        assert.equal(denied.decision, 'deny', `${type}/${dataClass} wrong card`);
      }
    }
  }
});

test('regression D-3: L2 consent conditions agree in S1 and S3 (32 combinations)', () => {
  let bothPass = 0;
  for (let mask = 0; mask < 32; mask++) {
    const flags = {
      itemConsent: !!(mask & 1), normalized: !!(mask & 2),
      containsFreeText: !!(mask & 4), modelSendConsent: !!(mask & 8),
      zdrRoute: !!(mask & 16),
    };
    const s1 = validateShareRequest({
      dataClass: 'L2', destination: 'model-inference', containsSecretValue: false,
      costUsd: 0, payloadHash: HASH64, approval: { approvalId: 'appr-1' }, ...flags,
    }, {
      now: NOW, expectedOperationType: 'model-inference', expectedTargetHash: HASH64, audience: 'ORIGIN',
      resolveApproval: () => cardFor('model-inference', HASH64),
    });
    const op0 = {
      id: 'req-1', type: 'model-inference', destination: 'model-inference',
      dataClass: 'L2', containsSecretValue: false, costUsd: 0, irreversible: false,
      sanitized: true, payloadDigest: HASH64, ...flags,
    };
    const digest = operationDigest(op0);
    const s3 = decideOps([{ ...op0, targetHash: digest, approvalId: 'appr-1' }], {
      now: NOW, audience: 'ORIGIN',
      verifiedApprovals: new Map([['appr-1', cardFor('model-inference', digest)]]),
    });
    assert.equal(s1.ok, s3.decision === 'allow', JSON.stringify(flags));
    if (s1.ok) bothPass++;
    // Denied combinations carry the same explicit consent reason in S3.
    if (!s1.ok && s1.errors.some((e) => e.startsWith('L2_'))) {
      const s3Rules = s3.reasons.map((r) => r.rule);
      for (const e of s1.errors.filter((x) => x.startsWith('L2_'))) {
        assert.ok(s3Rules.includes(e), `${JSON.stringify(flags)} missing ${e} in ${s3Rules}`);
      }
    }
  }
  assert.equal(bothPass, 1); // only item+normalized+no-free-text+modelSend+zdr
});

test('regression D-1: joint entry checks composite steps under an L3 top', () => {
  const stepOp0 = {
    id: 'a', type: 'data-delete', destination: 'local', dataClass: 'L3',
    containsSecretValue: false, costUsd: 0, irreversible: false,
    payloadDigest: HASH64,
  };
  const digest = operationDigest(stepOp0);
  const record = cardFor('data-delete', digest);
  const routingInput = {
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L3', costUsd: 0, irreversible: false, containsSecretValue: false,
    steps: [{
      stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: 0,
      containsSecretValue: false, destination: 'local',
      approval: { approvalId: 'appr-1' },
    }],
  };
  const ctx = {
    now: NOW, audience: 'ORIGIN',
    verifiedApprovals: new Map([['appr-1', record]]),
    resolveApproval: () => record,
    describeOperation: (sc) => (sc === 'step'
      ? { operationType: 'data-delete', targetHash: digest } : null),
    originSystem: 'ORIGIN', // F-3 v9 (audience is set above; duplicate removed for CodeQL)
  };
  const okJoint = decideRequest(
    { ops: [{ ...stepOp0, targetHash: digest, approvalId: 'appr-1' }], routingInput }, ctx);
  assert.equal(okJoint.routing.status, 'local-only');
  assert.equal(okJoint.routing.interopAllowed, false);
  assert.equal(okJoint.decision, 'allow');
  // Same shape with an L4 step: routing blocks (not local-only), joint denies.
  const l4Routing = {
    ...routingInput,
    steps: [{ ...routingInput.steps[0], dataClass: 'L4', approval: undefined }],
  };
  const l4Op = {
    id: 'a', type: 'local-read', destination: 'local', dataClass: 'L4',
    containsSecretValue: false, costUsd: 0, irreversible: false,
  };
  const l4Joint = decideRequest({ ops: [l4Op], routingInput: l4Routing }, {
    now: NOW,
    describeOperation: (sc) => (sc === 'step'
      ? { operationType: 'local-read', targetHash: HASH64 } : null),
  });
  assert.equal(l4Joint.routing.status, 'blocked');
  assert.ok(l4Joint.routing.shareErrors.includes('a:L4_DENIED'));
  assert.equal(l4Joint.decision, 'deny');
});

test('regression Claude-v5: gate re-checks status/cost/issuedAt/TTL; pure decideRequest never consumes', () => {
  const op = boundGateOp();
  const good = {
    approvalId: 'appr-x', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: op.type, targetHash: op.targetHash,
    issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
    status: 'approved', costUsd: 0,
  };
  const gate = (rec) => decideOps([op],
    { now: NOW, audience: 'ORIGIN', verifiedApprovals: new Map([['appr-x', rec]]) }).decision;
  assert.equal(gate(good), 'allow');
  for (const bad of [
    { ...good, status: 'rejected' },
    { ...good, costUsd: 999 },
    { ...good, issuedAt: '2026-11-30T11:00:00+09:00' }, // TTL >> 24h
    { ...good, issuedAt: '2026-12-30T12:30:00+09:00' }, // not yet issued at NOW
    { operationType: op.type, targetHash: op.targetHash, expiresAt: good.expiresAt },
  ]) assert.equal(gate(bad), 'deny', JSON.stringify(bad));
  // Pure judgement must not burn the card via ctx.consumeApproval;
  // consumption happens once, in decideRequestAndConsume.
  const routingInput = {
    requestId: 'm', artifactKind: 'knowledge', dataClass: 'L2', costUsd: 0,
    irreversible: false, containsSecretValue: false, destination: 'model-inference',
    itemConsent: true, normalized: true, containsFreeText: false,
    modelSendConsent: true, zdrRoute: true,
    payloadHash: op.targetHash, operationHash: op.targetHash, payloadDigest: HASH64, approval: { approvalId: 'appr-x' },
  };
  const consumed = [];
  const ctx = {
    ...gateCtx(op),
    consumeApproval: (id) => { consumed.push(id); return true; },
    resolveApproval: () => ({
      approvalId: 'appr-x', operationType: 'model-inference', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
      targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
      expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null, costUsd: 0, status: 'approved',
    }),
  };
  assert.equal(decideRequest({ ops: [op], routingInput }, ctx).decision, 'allow');
  assert.deepEqual(consumed, []);
  const dir = mkdtempSync(join(tmpdir(), 's3-claude-v5-'));
  const exec = decideRequestAndConsume({ ops: [op], routingInput }, ctx,
    { ...trustedExec, storeDir: dir, signedApprovals: [signedFor(op)], expectedHeadHash: '0'.repeat(64) });
  assert.equal(exec.decision, 'allow');
  assert.deepEqual(exec.consumedApprovalIds, ['appr-x']);
  assert.deepEqual(consumed, []);
});

test('regression M-1: S1 and S3 agree on same-class L2 composite step consent', () => {
  const consent = { itemConsent: true, normalized: true, containsFreeText: false };
  const routingInput = (stepOver = {}) => ({
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L2', costUsd: 0, irreversible: false, containsSecretValue: false,
    ...consent,
    steps: [{
      stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: 0,
      containsSecretValue: false, destination: 'peer', dataClass: 'L2',
      payloadHash: HASH64, ...stepOver,
    }],
  });
  const gateOp = (over = {}) => ({
    id: 'a', type: 'peer-share', destination: 'peer', dataClass: 'L2',
    containsSecretValue: false, costUsd: 0, irreversible: false,
    payloadDigest: HASH64, ...over,
  });
  // Consent only on the parent: gate denies, routing blocks (it used
  // to route by borrowing), joint denies — both gates agree.
  const borrowed = decideRequest(
    { ops: [gateOp()], routingInput: routingInput() }, { now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN' });
  assert.equal(borrowed.gate.decision, 'deny');
  assert.ok(borrowed.gate.reasons.some((r) => r.rule === 'L2_ITEM_CONSENT_REQUIRED'));
  assert.equal(borrowed.routing.status, 'blocked');
  assert.ok(borrowed.routing.shareErrors.includes('a:L2_ITEM_CONSENT_REQUIRED'));
  assert.equal(borrowed.decision, 'deny');
  // Consent smuggled onto the gate op only: premise mismatch, and
  // routing no longer routes either.
  const smuggled = decideRequest(
    { ops: [gateOp(consent)], routingInput: routingInput() }, { now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN' });
  assert.equal(smuggled.gate.decision, 'allow');
  assert.equal(smuggled.routing.status, 'blocked');
  assert.ok(smuggled.premiseErrors.includes('GATE_ROUTING_FLAG_MISMATCH:itemConsent'));
  assert.equal(smuggled.decision, 'deny');
  // The step's own consent: both gates allow.
  const own = decideRequest(
    { ops: [gateOp(consent)], routingInput: routingInput(consent) }, { now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN' });
  assert.equal(own.gate.decision, 'allow');
  assert.equal(own.routing.status, 'routed');
  assert.deepEqual(own.premiseErrors, []);
  assert.equal(own.decision, 'allow');
});

test('regression D2/D4/D6 (Claude v7): getter cannot re-consume; execution needs signature; hostile input denies', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3-claude-v7-'));
  // D2: payload getter presents the signed payload to verification
  // and a fresh approvalId to consumption (period-3 cycle). The
  // same signed card must never consume twice.
  let n = 0;
  const evil = {
    alg: 'Ed25519', signature: record.signature,
    get payload() {
      n += 1;
      return n % 3 === 1 ? payload : { ...payload, approvalId: `fresh-${n}` };
    },
  };
  const first = consumeSignedApproval(evil, { ...verifyOpts, storeDir: dir, expectedHeadHash: GENESIS });
  const second = consumeSignedApproval(evil, { ...verifyOpts, storeDir: dir, expectedHeadHash: first.headHash ?? GENESIS });
  assert.ok(!(first.ok && second.ok), 'same signed card consumed twice via getter');
  // Clean record still consumes exactly once in a fresh store.
  const dir2 = mkdtempSync(join(tmpdir(), 's3-claude-v7-clean-'));
  const clean = consumeSignedApproval(record, { ...verifyOpts, storeDir: dir2, expectedHeadHash: GENESIS });
  assert.equal(clean.ok, true);
  assert.equal(consumeSignedApproval(record, { ...verifyOpts, storeDir: dir2, expectedHeadHash: clean.headHash }).ok, false);
  // D6: throwing-getter record / ops deny, never throw.
  const thrower = {};
  Object.defineProperty(thrower, 'payload', {
    enumerable: true, get() { throw new Error('boom'); },
  });
  assert.equal(verifyApproval(thrower, verifyOpts).ok, false);
  assert.equal(consumeSignedApproval(thrower, { ...verifyOpts, storeDir: dir2, expectedHeadHash: clean.headHash }).ok, false);
  assert.equal(decideOps(thrower, { now: NOW }).decision, 'deny');
  assert.equal(decideRequest(thrower, { now: NOW }).decision, 'deny');
  assert.equal(decideRequestAndConsume(thrower, { now: NOW }, { storeDir: dir2 }).decision, 'deny');
  // D4: wrong-key / wrong-operation signed records refuse execution.
  const op = boundGateOp();
  const routingInput = {
    requestId: 'm', artifactKind: 'knowledge', dataClass: 'L2', costUsd: 0,
    irreversible: false, containsSecretValue: false, destination: 'model-inference',
    itemConsent: true, normalized: true, containsFreeText: false,
    modelSendConsent: true, zdrRoute: true,
    payloadHash: op.targetHash, operationHash: op.targetHash, payloadDigest: HASH64, approval: { approvalId: 'appr-x' },
  };
  const ctx = {
    ...gateCtx(op),
    resolveApproval: () => ({
      approvalId: 'appr-x', operationType: 'model-inference', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
      targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
      expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null, costUsd: 0, status: 'approved',
    }),
  };
  const dir3 = mkdtempSync(join(tmpdir(), 's3-claude-v7-exec-'));
  const wrongKey = signApproval(approvalPayload({ audience: 'ORIGIN',
    approvalId: 'appr-x', operationType: 'model-inference', targetHash: op.targetHash,
    issuedAt: '2026-12-30T11:00:00+09:00', expiresAt: '2026-12-30T13:00:00+09:00',
    nonce: '0123456789abcdef0123',
  }), other.privateKey);
  const denied = decideRequestAndConsume({ ops: [op], routingInput }, ctx,
    { ...trustedExec, storeDir: dir3, signedApprovals: [wrongKey], expectedHeadHash: '0'.repeat(64) });
  assert.equal(denied.decision, 'deny');
  assert.ok(denied.premiseErrors.some((e) => e.startsWith('SIGNATURE_INVALID:appr-x:')));
  assert.equal(denied.consumedHeadHash, null);
});

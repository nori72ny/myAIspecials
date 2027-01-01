// F-2 (Claude v6): negative tests for every safety condition whose
// removal previously survived the suite (mutation survivors). Each
// case pairs an allow baseline with exactly one broken condition and
// asserts the named refusal, so deleting the guard turns this file
// red. Also F-7 (key type), F-8 (deep nesting), F-10 (truncated
// consumed-log recovery procedure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decideOps, decideRequest, normalizeOp, operationDigest,
} from '../src/normalize-decide.mjs';
import { approvalPayload, signApproval, verifyApproval } from '../src/approval-signature.mjs';
import { canonicalize } from '../src/canonical.mjs';
import { decideRouting, validateShareRequest } from '../../s1-core-contract/src/validator.mjs';
import {
  consumeApprovalId, readConsumedLog, consumedLogPath,
} from '../../s1-core-contract/src/consume.mjs';

const NOW = '2026-12-30T12:00:00+09:00';
const HASH = 'a'.repeat(64);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');

function boundPublishOp(over = {}) {
  const op = {
    id: 'pub', type: 'production-publish', destination: 'external',
    dataClass: 'L1', containsSecretValue: false, costUsd: 0,
    irreversible: true, sanitized: true,
    payloadDigest: HASH, endpoint: 'https://endpoint.example.com/publish',
    approvalId: 'appr-1', ...over,
  };
  op.targetHash = operationDigest(normalizeOp(op));
  return op;
}
function gateCtx(op) {
  return {
    now: NOW, audience: 'ORIGIN',
    verifiedApprovals: new Map([['appr-1', {
      approvalId: 'appr-1', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: op.type, targetHash: op.targetHash,
      issuedAt: '2026-12-30T11:00:00+09:00',
      expiresAt: '2026-12-30T13:00:00+09:00', status: 'approved', costUsd: 0,
    }]]),
  };
}

test('F-2: S3 external STRICT requires L1 sanitized (mutation survivor)', () => {
  const good = boundPublishOp();
  assert.equal(decideOps([good], gateCtx(good)).decision, 'allow');
  for (const sanitized of [false, undefined]) {
    const op = boundPublishOp({ sanitized });
    const d = decideOps([op], gateCtx(op));
    assert.equal(d.decision, 'deny', `sanitized=${sanitized}`);
  }
});

test('F-2: decideRequest premise mismatches each deny by name', () => {
  const op = {
    id: 'req-1', type: 'local-read', destination: 'local', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false,
  };
  const routing = {
    requestId: 'req-1', artifactKind: 'execution', dataClass: 'L0',
    costUsd: 0, irreversible: false, containsSecretValue: false,
  };
  const base = decideRequest({ ops: [op], routingInput: routing }, { now: NOW });
  assert.equal(base.decision, 'allow', JSON.stringify(base.premiseErrors));
  const cases = [
    [{ dataClass: 'L1' }, 'GATE_ROUTING_DATA_CLASS_MISMATCH'],
    [{ destination: 'peer' }, 'GATE_ROUTING_DESTINATION_MISMATCH'],
    [{ costUsd: 1 }, 'GATE_ROUTING_COST_MISMATCH'],
    [{ irreversible: true }, 'GATE_ROUTING_IRREVERSIBLE_MISMATCH'],
    [{ containsSecretValue: undefined }, 'SECRET_FLAG_REQUIRED'],
    [{ sanitized: true }, 'GATE_ROUTING_FLAG_MISMATCH:sanitized'],
    [{ approval: { approvalId: 'appr-x' } }, 'GATE_ROUTING_APPROVAL_MISMATCH'],
  ];
  for (const [over, expected] of cases) {
    const r = { ...routing, ...over };
    if (over.containsSecretValue === undefined && 'containsSecretValue' in over) {
      delete r.containsSecretValue;
    }
    const d = decideRequest({ ops: [op], routingInput: r }, { now: NOW });
    assert.equal(d.decision, 'deny', expected);
    assert.ok(d.premiseErrors.includes(expected),
      `${expected} not in ${JSON.stringify(d.premiseErrors)}`);
  }
  // Described type / targetHash diverging from the gate op.
  const typeD = decideRequest({ ops: [op], routingInput: routing }, {
    now: NOW,
    describeOperation: () => ({ operationType: 'local-write', targetHash: HASH }),
  });
  assert.equal(typeD.decision, 'deny');
  assert.ok(typeD.premiseErrors.includes('GATE_ROUTING_OPERATION_TYPE_MISMATCH'));
  const hashOp = { ...op, targetHash: HASH };
  const hashD = decideRequest({ ops: [hashOp], routingInput: routing }, {
    now: NOW,
    describeOperation: () => ({ operationType: 'local-read', targetHash: 'b'.repeat(64) }),
  });
  assert.equal(hashD.decision, 'deny');
  assert.ok(hashD.premiseErrors.includes('GATE_ROUTING_TARGET_HASH_MISMATCH'));
  // Send payload hash diverging from the gate target hash.
  const sendOp = boundPublishOp({ id: 'req-1' });
  const sendRouting = {
    requestId: 'req-1', artifactKind: 'execution', dataClass: 'L1',
    costUsd: 0, irreversible: true, containsSecretValue: false,
    sanitized: true, destination: 'external',
    endpoint: 'https://endpoint.example.com/publish',
    payloadHash: 'c'.repeat(64), approval: { approvalId: 'appr-1' },
  };
  const sendD = decideRequest(
    { ops: [sendOp], routingInput: sendRouting },
    { ...gateCtx(sendOp),
      resolveApproval: () => ({
        approvalId: 'appr-1', operationType: 'production-publish',
        operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', targetHash: sendOp.targetHash,
        issuedAt: '2026-12-30T11:00:00+09:00',
        expiresAt: '2026-12-30T13:00:00+09:00',
        consumedAt: null, costUsd: 0, status: 'approved',
      }) });
  assert.equal(sendD.decision, 'deny');
  assert.ok(sendD.premiseErrors.includes('GATE_ROUTING_PAYLOAD_HASH_MISMATCH'),
    JSON.stringify(sendD.premiseErrors));
});

test('F-2: S1 approval-id and payload-hash mismatches refuse by name', () => {
  const card = {
    approvalId: 'appr-OTHER', operationType: 'production-publish',
    operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', targetHash: HASH,
    issuedAt: '2026-12-30T11:00:00+09:00',
    expiresAt: '2026-12-30T13:00:00+09:00',
    consumedAt: null, costUsd: 0, status: 'approved',
  };
  const d = decideRouting({
    requestId: 'r', artifactKind: 'execution', dataClass: 'L1', costUsd: 0,
    irreversible: true, containsSecretValue: false, sanitized: true,
    payloadHash: HASH, endpoint: 'https://endpoint.example.com/publish',
    approval: { approvalId: 'appr-1' },
  }, {
    now: NOW,
    describeOperation: () => ({ operationType: 'production-publish', targetHash: HASH }),
    resolveApproval: () => card,
  });
  assert.equal(d.status, 'approval-required');
  assert.ok(d.approvalErrors.includes('APPROVAL_ID_MISMATCH'),
    JSON.stringify(d.approvalErrors));
  const v = validateShareRequest({
    dataClass: 'L1', destination: 'external', containsSecretValue: false,
    sanitized: true, costUsd: 0, payloadHash: 'b'.repeat(64),
    endpoint: 'https://endpoint.example.com/publish',
    approval: { approvalId: 'appr-1' },
  }, {
    now: NOW, expectedOperationType: 'external-send', expectedTargetHash: HASH, expectedAudience: 'ORIGIN',
    resolveApproval: () => ({ ...card, approvalId: 'appr-1', operationType: 'external-send' }),
  });
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('PAYLOAD_HASH_MISMATCH'), JSON.stringify(v.errors));
});

test('F-2/F-10: consumed-log tamper refuses; truncated tail recovers per procedure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inspection-gaps-log-'));
  const nowMs = Date.parse(NOW);
  const first = consumeApprovalId(dir, 'appr-a', { targetHash: HASH, audience: 'ORIGIN', now: nowMs, expectedHeadHash: '0'.repeat(64) });
  assert.equal(first.ok, true);
  // Tamper: rewrite the recorded approvalId; hash chain must refuse.
  const logPath = consumedLogPath(dir);
  const original = readFileSync(logPath, 'utf8');
  writeFileSync(logPath, original.replace('appr-a', 'appr-z'));
  assert.throws(() => readConsumedLog(logPath), /CONSUMED_LOG_HASH_MISMATCH/);
  writeFileSync(logPath, original);
  // Truncated tail (crash mid-append): fail closed, never auto-repair.
  appendFileSync(logPath, '{"approvalId":"partial"');
  assert.throws(() => readConsumedLog(logPath), /CONSUMED_LOG_TRUNCATED_LINE/);
  assert.throws(
    () => consumeApprovalId(dir, 'appr-b', { targetHash: HASH, audience: 'ORIGIN', now: nowMs, expectedHeadHash: first.headHash }),
    /CONSUMED_LOG_TRUNCATED_LINE/);
  // Documented manual recovery (S1 README): verify the complete-line
  // prefix head equals the external pin, drop ONLY the partial tail,
  // keep ids/ markers, resume pinned to the prefix head.
  const text = readFileSync(logPath, 'utf8');
  const prefix = text.slice(0, text.lastIndexOf('\n') + 1);
  writeFileSync(logPath, prefix);
  const entries = readConsumedLog(logPath);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entryHash, first.headHash); // pin match
  // Already-consumed stays consumed (marker + log), new id consumes.
  assert.equal(consumeApprovalId(dir, 'appr-a',
    { targetHash: HASH, audience: 'ORIGIN', now: nowMs, expectedHeadHash: first.headHash }).ok, false);
  assert.equal(consumeApprovalId(dir, 'appr-b',
    { targetHash: HASH, audience: 'ORIGIN', now: nowMs, expectedHeadHash: first.headHash }).ok, true);
});

test('F-7 (Claude v6): non-Ed25519 keys never verify or sign as Ed25519', () => {
  // CodeQL (Claude v7): RSA-2048, not a weak 512-bit key. The trap
  // being tested is key TYPE, not signature length: an RSA signature
  // must never verify/sign as Ed25519 whatever its length. The
  // same-length (64-byte) forgery is covered separately by passing
  // arbitrary 64 bytes as the signature under an Ed25519 alg label.
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const payload = approvalPayload({ audience: 'ORIGIN',
    approvalId: 'appr-rsa', operationType: 'production-publish',
    targetHash: HASH, issuedAt: '2026-12-30T11:00:00+09:00',
    expiresAt: '2026-12-30T13:00:00+09:00', nonce: '0123456789abcdef0123',
  });
  const sig = cryptoSign(null, Buffer.from(canonicalize(payload), 'utf8'), rsa.privateKey);
  assert.equal(sig.length, 256); // RSA-2048 signature, not Ed25519-length
  const v = verifyApproval(
    { alg: 'Ed25519', payload, signature: sig.toString('base64') },
    { publicKey: rsa.publicKey, expectedOperationType: 'production-publish',
      expectedTargetHash: HASH, expectedAudience: 'ORIGIN', now: NOW });
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('PUBLIC_KEY_NOT_ED25519'));
  assert.throws(() => signApproval(payload, rsa.privateKey), /PRIVATE_KEY_NOT_ED25519/);
  // Arbitrary 64 bytes (Ed25519 signature length) under an Ed25519
  // label do not verify either.
  const forged = verifyApproval(
    { alg: 'Ed25519', payload, signature: Buffer.alloc(64, 7).toString('base64') },
    { publicKey, expectedOperationType: 'production-publish',
      expectedTargetHash: HASH, expectedAudience: 'ORIGIN', now: NOW });
  assert.equal(forged.ok, false);
  // Same trap under the RSA key itself (Perplexity v7 D2, integrated):
  // refused by key type, by name.
  const trap = verifyApproval(
    { alg: 'Ed25519', payload, signature: Buffer.alloc(64, 7).toString('base64') },
    { publicKey: rsa.publicKey, expectedOperationType: 'production-publish',
      expectedTargetHash: HASH, expectedAudience: 'ORIGIN', now: NOW });
  assert.equal(trap.ok, false);
  assert.ok(trap.errors.includes('PUBLIC_KEY_NOT_ED25519'));
  // Genuine Ed25519 still verifies.
  const good = signApproval(payload, privateKey);
  assert.equal(verifyApproval(good, {
    publicKey, expectedOperationType: 'production-publish',
    expectedTargetHash: HASH, expectedAudience: 'ORIGIN', now: NOW,
  }).ok, true);
});

test('F-8 (Claude v6): deep nesting denies at the gate, never throws', () => {
  let deep = { leaf: 1 };
  for (let i = 0; i < 20000; i += 1) deep = { a: deep };
  const d = decideOps({
    id: 'op', type: 'local-read', destination: 'local', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false, junk: deep,
  }, { now: NOW });
  assert.equal(d.decision, 'deny');
  assert.throws(() => canonicalize(deep), /INPUT_TOO_DEEP/);
});

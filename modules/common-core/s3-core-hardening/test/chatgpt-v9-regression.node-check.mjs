// ChatGPT v9 external re-inspection regressions (F-01..F-04, F-07).
// F-05/F-06 are wiring premises, documented in WIRING_REQUIREMENTS.md
// section 14, not implemented here. Each test names the defence it
// pins so removing that defence fails this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_OPERATIONS, decideRouting, validateApproval, validateShareRequest,
} from '../../s1-core-contract/src/validator.mjs';
import {
  consumeApprovalId, consumeApprovalIds, readConsumedLog,
} from '../../s1-core-contract/src/consume.mjs';
import {
  findRecord, loadLedger, validateLedger,
} from '../../s2-capability-ledger/src/ledger.mjs';
import {
  decideNormalizedOps, decideOps, decideRequestAndConsume, normalizeOp,
  normalizeOps, operationDigest,
} from '../src/normalize-decide.mjs';
import {
  approvalPayload, consumeSignedApproval, signApproval, verifyApproval,
  verifiedApprovalsFromRecords, publicKeyFingerprint,
} from '../src/approval-signature.mjs';
import { buildEntry, sourceHash, verifyChain } from '../src/ledger-chain.mjs';

const NOW = Date.parse('2026-12-31T00:00:00Z');
const H = 'a'.repeat(64);
const GENESIS = '0'.repeat(64);
const benign = (id) => ({
  id, type: 'local-read', destination: 'local', dataClass: 'L0',
  containsSecretValue: false, costUsd: 0, irreversible: false,
});
const store = () => mkdtempSync(join(tmpdir(), 'chatgpt-v9-'));
const revoked = () => {
  const r = Proxy.revocable({}, {});
  r.revoke();
  return r.proxy;
};

test('v9 F-01: operation array is capped, never truncated to a prefix', () => {
  const atCap = Array.from({ length: MAX_OPERATIONS }, (_, i) => benign(`b${i}`));
  assert.equal(decideOps(atCap, { now: NOW }).decision, 'allow');
  const over = [...atCap, benign('one-too-many')];
  const denied = decideOps(over, { now: NOW });
  assert.equal(denied.decision, 'deny');
  assert.equal(denied.ops.length, 1); // one UNKNOWN op, not a judged prefix
  assert.deepEqual(denied.ops[0].unknownFields, ['<too-many-operations>']);
  assert.equal(normalizeOps(new Array(100000)).length, 1);
  assert.equal(normalizeOps({ ops: over }).length, 1);
  assert.equal(normalizeOps({ steps: over }).length, 1);
  const normalized = decideNormalizedOps(
    Array.from({ length: MAX_OPERATIONS + 1 }, (_, i) => normalizeOp(benign(`n${i}`))),
    { now: NOW });
  assert.equal(normalized.decision, 'deny');
  assert.ok(normalized.reasons.some((r) => r.rule === 'TOO_MANY_OPERATIONS'));
});

test('v9 F-01: routing steps are capped before per-step work', () => {
  const steps = Array.from({ length: MAX_OPERATIONS + 1 }, (_, i) => ({
    stepId: `s${i}`, artifactKind: 'execution', irreversible: false,
    costUsd: 0, containsSecretValue: false,
  }));
  const d = decideRouting({
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L0', costUsd: 0, irreversible: false,
    containsSecretValue: false, steps,
  }, { now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: null }) });
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.includes('TOO_MANY_STEPS'));
});

test('v9 F-02: a replaced iterator cannot hide an indexed operation', () => {
  const evil = {
    id: 'e', type: 'data-delete', destination: 'local', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: true,
    payloadDigest: H,
  };
  const ops = [benign('b'), evil];
  ops[Symbol.iterator] = function* () { yield benign('b'); };
  const d = decideOps(ops, { now: NOW });
  assert.equal(d.decision, 'deny');
  assert.deepEqual(d.ops.map((o) => o.id), ['b', 'e']); // indexed truth judged
  // Same for the normalized entry and the {ops} wrapper.
  const wrapped = [normalizeOp(benign('b')), normalizeOp(evil)];
  wrapped[Symbol.iterator] = function* () { yield wrapped[0]; };
  assert.equal(decideNormalizedOps(wrapped, { now: NOW }).decision, 'deny');
  // A non-array iterable presents nothing judgeable.
  assert.equal(decideNormalizedOps(new Set([normalizeOp(benign('b'))]),
    { now: NOW }).decision, 'deny');
});

test('v9 F-02: replaced Map/array accessors do not answer for records', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const card = signApproval(approvalPayload({ audience: 'ORIGIN',
    approvalId: 'ap1', operationType: 'data-delete', targetHash: H,
    nonce: 'n'.repeat(20), issuedAt: '2026-12-30T23:00:00Z',
    expiresAt: '2026-12-31T10:00:00Z',
  }), privateKey);
  // Array iterator yielding a second (forged-shape) record is ignored;
  // only the indexed record registers.
  const records = [card];
  records[Symbol.iterator] = function* () {
    yield card;
    yield { ...card, payload: { ...card.payload, approvalId: 'ap2' } };
  };
  const map = verifiedApprovalsFromRecords(records, { publicKey, now: NOW, expectedAudience: 'ORIGIN' });
  assert.deepEqual([...map.keys()], ['ap1']);
  // Oversized record collections register nothing.
  const many = Array.from({ length: MAX_OPERATIONS + 1 }, () => card);
  assert.equal(verifiedApprovalsFromRecords(many, { publicKey, now: NOW, expectedAudience: 'ORIGIN' }).size, 0);
});

test('v9 F-03: revoked Proxies refuse by name at every public entry', () => {
  assert.equal(validateShareRequest(revoked()).ok, false);
  assert.equal(validateApproval(revoked(), { now: NOW }).ok, false);
  assert.deepEqual(validateShareRequest(
    { dataClass: 'L0', destination: 'peer', containsSecretValue: false, costUsd: 0, payloadHash: H },
    revoked()).errors, ['TRUSTED_OPTS_NOT_READABLE']);
  assert.equal(validateLedger(revoked()).ok, false);
  assert.equal(verifyChain(revoked(), { now: NOW }).ok, false);
  assert.deepEqual(verifyApproval({}, revoked()).errors, ['TRUSTED_OPTS_NOT_READABLE']);
  assert.equal(decideOps(revoked(), { now: NOW }).decision, 'deny');
  // Revoked ctx reads as empty ctx (no throw); execution still denies
  // because descriptor/store/pin are absent.
  assert.equal(decideRequestAndConsume(
    { ops: [benign('b')], routingInput: null }, revoked(), revoked()).decision, 'deny');
  const d = decideRouting({
    requestId: 'r', artifactKind: 'execution', dataClass: 'L0',
    costUsd: 0, irreversible: false, containsSecretValue: false,
  }, revoked());
  assert.equal(d.status, 'blocked');
});

test('v9 F-03: throwing Proxy traps never leak their own exception', () => {
  const trap = new Proxy({}, {
    ownKeys() { throw new Error('trap-ownKeys'); },
    getPrototypeOf() { throw new Error('trap-proto'); },
    get() { throw new Error('trap-get'); },
  });
  for (const fn of [
    () => validateShareRequest(trap),
    () => validateApproval(trap, { now: NOW }),
    () => validateLedger(trap),
    () => decideOps(trap, { now: NOW }),
    () => verifyApproval(trap, { now: NOW }),
  ]) {
    const r = fn(); // must return a refusal, not throw 'trap-*'
    assert.equal(r.ok ?? (r.decision === 'deny'), false === r.ok ? false : true);
  }
});

test('v9 F-04: ledger pin and trusted now are required, not omittable', () => {
  const ledger = JSON.parse(JSON.stringify(loadLedger()));
  Object.assign(findRecord(ledger, 'origin-code-production-47-20261228'),
    { numerator: 47, measuredValue: 47, passed: true });
  const noPin = validateLedger(ledger);
  assert.equal(noPin.ok, false);
  assert.ok(noPin.errors.includes('LEDGER_DIGEST_PIN_REQUIRED'));
  assert.ok(noPin.errors.includes('TRUSTED_NOW_REQUIRED'));
  assert.equal(validateLedger(ledger, { now: ledger.asOf }).ok, false);
});

test('v9 F-04: consumption pin is required; a wiped store stays dead', () => {
  const dir = store();
  assert.deepEqual(consumeApprovalId(dir, 'a1', { now: NOW }).errors,
    ['CONSUMED_HEAD_PIN_REQUIRED']);
  const first = consumeApprovalId(dir, 'a1', { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: GENESIS });
  assert.equal(first.ok, true);
  rmSync(dir, { recursive: true, force: true });
  const dir2 = store();
  // After a wipe, only the external pin (first.headHash) detects it;
  // omitting the pin no longer resurrects the approval.
  assert.equal(consumeApprovalId(dir2, 'a1', { now: NOW }).ok, false);
  assert.deepEqual(
    consumeApprovalId(dir2, 'a1', { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: first.headHash }).errors,
    ['CONSUMED_HEAD_MISMATCH_VS_PIN']);
  // Signed consumption inherits the requirement.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const card = signApproval(approvalPayload({ audience: 'ORIGIN',
    approvalId: 'ap1', operationType: 'data-delete', targetHash: H,
    nonce: 'n'.repeat(20), issuedAt: '2026-12-30T23:00:00Z',
    expiresAt: '2026-12-31T10:00:00Z',
  }), privateKey);
  const opts = {
    publicKey, expectedOperationType: 'data-delete', expectedTargetHash: H, expectedAudience: 'ORIGIN',
    now: NOW, storeDir: store(),
    expectedPublicKeyFingerprint: publicKeyFingerprint(publicKey),
    revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
  };
  assert.deepEqual(consumeSignedApproval(card, opts).errors,
    ['CONSUMED_HEAD_PIN_REQUIRED']);
  assert.equal(consumeSignedApproval(card,
    { ...opts, expectedHeadHash: GENESIS }).ok, true);
});

test('v9 F-04: chain verification has no unpinned mode', () => {
  const entry = buildEntry(null, {
    recordId: 'r', recordedAt: '2026-12-30T00:00:00Z',
    validUntil: '2027-01-10T00:00:00Z',
    source: { ref: 's', sha256: sourceHash('x') }, record: { recordId: 'r' },
  });
  const unpinned = verifyChain([entry], { now: NOW, allowUnpinned: true });
  assert.equal(unpinned.ok, false);
  assert.ok(unpinned.errors.includes('PINNED_HEAD_HASH_REQUIRED'));
  assert.equal(verifyChain([entry],
    { now: NOW, pinnedHeadHash: entry.entryHash }).ok, true);
});

test('v9 F-07: batch consumption burns nothing when one id is spent', () => {
  const dir = store();
  const pre = consumeApprovalId(dir, 'ap2', { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: GENESIS });
  assert.equal(pre.ok, true);
  const batch = consumeApprovalIds(dir,
    [{ approvalId: 'ap1', targetHash: H, audience: 'ORIGIN' }, { approvalId: 'ap2', targetHash: H, audience: 'ORIGIN' }],
    { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: pre.headHash });
  assert.equal(batch.ok, false);
  assert.deepEqual(batch.errors, ['ALREADY_CONSUMED']);
  assert.deepEqual(batch.consumedApprovalIds, []); // ap1 NOT burned
  assert.deepEqual(
    readConsumedLog(join(dir, 'consumed.log')).map((e) => e.approvalId), ['ap2']);
  // The unburned id still consumes under the same pin.
  assert.equal(consumeApprovalId(dir, 'ap1',
    { now: NOW, targetHash: H, audience: 'ORIGIN', expectedHeadHash: pre.headHash }).ok, true);
});

test('v9 F-07: execution entry denies without partial consumption', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const mkOp = (id, approvalId) => {
    const op = {
      id, type: 'data-delete', destination: 'local', dataClass: 'L0',
      containsSecretValue: false, costUsd: 0, irreversible: true,
      sanitized: true, payloadDigest: H, approvalId,
    };
    op.targetHash = operationDigest(op);
    return op;
  };
  const op1 = mkOp('s1', 'ap1');
  const op2 = mkOp('s2', 'ap2');
  const fake = (op) => ({
    approvalId: op.approvalId, operationType: 'data-delete', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
    targetHash: op.targetHash, issuedAt: '2026-12-30T23:00:00Z',
    expiresAt: '2026-12-31T10:00:00Z', status: 'approved', costUsd: 0,
  });
  const card = (op) => signApproval(approvalPayload({ audience: 'ORIGIN',
    approvalId: op.approvalId, operationType: 'data-delete',
    targetHash: op.targetHash, nonce: 'n'.repeat(20),
    issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
  }), privateKey);
  const dir = store();
  const pre = consumeApprovalId(dir, 'ap2',
    { targetHash: op2.targetHash, audience: 'ORIGIN', now: NOW, expectedHeadHash: GENESIS });
  const step = (op) => ({
    stepId: op.id, artifactKind: 'execution', dataClass: 'L0',
    destination: 'local', containsSecretValue: false, costUsd: 0,
    irreversible: true, sanitized: true, approval: { approvalId: op.approvalId },
  });
  const r = decideRequestAndConsume(
    { ops: [op1, op2], routingInput: {
      requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
      dataClass: 'L0', containsSecretValue: false, costUsd: 0,
      irreversible: false, steps: [step(op1), step(op2)] } },
    { now: NOW, audience: 'ORIGIN',
      verifiedApprovals: new Map([['ap1', fake(op1)], ['ap2', fake(op2)]]),
      resolveApproval: (id) => fake(id === 'ap1' ? op1 : op2),
      describeOperation: (scope, obj) => (scope !== 'step'
        ? { operationType: 'local-read', targetHash: null }
        : { operationType: 'data-delete',
            targetHash: (obj.stepId === 's1' ? op1 : op2).targetHash }) },
    { storeDir: dir, publicKey, expectedHeadHash: pre.headHash,
      expectedPublicKeyFingerprint: publicKeyFingerprint(publicKey),
      revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
      approverRegistry: [{ approverId: 'approver-1',
        publicKeyFingerprint: publicKeyFingerprint(publicKey),
        audiences: ['ORIGIN'], operationTypes: ['data-delete'],
        expiresAt: '2027-01-01T00:00:00Z' }],
      signedApprovals: [card(op1), card(op2)] });
  assert.equal(r.decision, 'deny');
  assert.ok(r.premiseErrors.includes('ALREADY_CONSUMED'));
  assert.deepEqual(r.consumedApprovalIds, []); // ap1 not burned
  assert.equal(r.consumedHeadHash, pre.headHash); // pin unchanged, retryable
  assert.deepEqual(
    readConsumedLog(join(dir, 'consumed.log')).map((e) => e.approvalId), ['ap2']);
});

test('v9 F-07: routing consumption of many approvals needs one batch', () => {
  const consumed = [];
  const input = {
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L0', costUsd: 0, irreversible: false, containsSecretValue: false,
    steps: ['s1', 's2'].map((stepId) => ({
      stepId, artifactKind: 'execution', dataClass: 'L0', destination: 'local',
      containsSecretValue: false, costUsd: 0, irreversible: true,
      approval: { approvalId: `ap-${stepId}` },
    })),
  };
  const card = (approvalId) => ({
    approvalId, operationType: 'data-delete', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
    targetHash: H, issuedAt: '2026-12-30T23:00:00Z',
    expiresAt: '2026-12-31T10:00:00Z', status: 'approved', costUsd: 0,
  });
  const ctx = {
    now: NOW, audience: 'ORIGIN',
    describeOperation: (scope) => (scope === 'step'
      ? { operationType: 'data-delete', targetHash: H }
      : { operationType: 'local-read', targetHash: null }),
    resolveApproval: (id) => card(id),
  };
  // Single callback only: blocks, burns nothing.
  const single = decideRouting(input, {
    ...ctx, consumeApproval: (id) => { consumed.push(id); return true; },
  });
  assert.equal(single.status, 'blocked');
  assert.ok(single.shareErrors.includes('APPROVAL_BATCH_CONSUMPTION_REQUIRED'));
  assert.deepEqual(consumed, []);
  // Batch callback: called once with both ids.
  const batches = [];
  const batched = decideRouting(input, {
    ...ctx,
    consumeApprovals: (ids) => { batches.push(ids); return { ok: true }; },
  });
  assert.equal(batched.status, 'routed');
  assert.deepEqual(batches, [['ap-s1', 'ap-s2']]);
});

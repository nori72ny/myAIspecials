import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionGate, decideRequestAndConsume, normalizeOp, operationDigest } from '../src/normalize-decide.mjs';
import { approvalPayload, signApproval, verifiedApprovalsFromRecords, publicKeyFingerprint, consumeSignedApproval } from '../src/approval-signature.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const NOW = Date.parse('2026-12-01T00:30:00Z');
const D = 'a'.repeat(64);
function card(id) {
  const base = { id: 's1', type: 'production-publish', destination: 'external', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: true, payloadDigest: D,
    endpoint: 'https://endpoint.example.com/x', approvalId: id };
  const h = operationDigest(base);
  const rec = signApproval(approvalPayload({ approvalId: id, audience: 'SOLA', operationType: base.type,
    targetHash: h, issuedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-01T01:00:00Z',
    nonce: 'n'.repeat(20) }), privateKey);
  const input = { ops: [normalizeOp({ ...base, targetHash: h })],
    routingInput: { requestId: 's1', artifactKind: 'execution', dataClass: 'L0', costUsd: 0,
      irreversible: true, containsSecretValue: false, destination: 'external',
      endpoint: base.endpoint, payloadHash: h, operationHash: h, payloadDigest: D,
      approval: { approvalId: id } },
    verifiedApprovals: verifiedApprovalsFromRecords([rec],
      { publicKey, now: NOW, expectedAudience: 'SOLA' }) };
  return { h, rec, input };
}
const fingerprint = publicKeyFingerprint(publicKey);
const registry = [{ approverId: 'approver-1', publicKeyFingerprint: fingerprint,
  audiences: ['SOLA'], operationTypes: ['production-publish'],
  expiresAt: '2026-12-02T00:00:00Z' }];
const gate = (cards, extra = {}) => createExecutionGate({ publicKey, originSystem: 'SOLA',
  audience: 'SOLA', storeDir: mkdtempSync(join(tmpdir(), 'gate-')), expectedHeadHash: '0'.repeat(64),
  expectedPublicKeyFingerprint: fingerprint, approverRegistry: registry,
  revokedApprovalIds: [], revokedPublicKeyFingerprints: [],
  now: () => NOW,
  describeOperation: () => ({ operationType: 'production-publish', targetHash: cards[0].h }),
  resolveApproval: (id) => cards.find((c) => c.rec.payload.approvalId === id)?.rec.payload,
  ...extra });

test('gate advances its pin across two consecutive allows', () => {
  const cards = [card('c1'), card('c2')];
  const g = gate(cards);
  assert.equal(g.execute(cards[0].input, [cards[0].rec]).decision, 'allow');
  assert.equal(g.execute(cards[1].input, [cards[1].rec]).decision, 'allow');
});
test('requester cannot replace the trusted descriptor', () => {
  const c = card('c3');
  const g = gate([c], { describeOperation: () => ({ operationType: 'local-read', targetHash: c.h }) });
  const forged = { ...c.input,
    describeOperation: () => ({ operationType: 'production-publish', targetHash: c.h }) };
  assert.equal(g.execute(forged, [c.rec]).decision, 'deny');
});
test('constant trusted clock is refused', () => {
  assert.throws(() => gate([card('c4')], { now: NOW }), /TRUSTED_CLOCK_MUST_BE_FUNCTION/);
  // M-01 (2027-01-02): a gate without approver registry, key
  // fingerprint pin, or explicit revocation lists refuses to
  // construct; a revoked card denies and is not consumed; a revoked
  // or expired approver registration stops the gate.
  const c5 = card('c5');
  assert.throws(() => gate([c5], { approverRegistry: undefined }),
    /APPROVER_REGISTRY_REQUIRED/);
  assert.throws(() => gate([c5], { expectedPublicKeyFingerprint: undefined }),
    /PUBLIC_KEY_FINGERPRINT_PIN_REQUIRED/);
  assert.throws(() => gate([c5], { revokedApprovalIds: undefined }),
    /REVOKED_APPROVAL_IDS_REQUIRED/);
  assert.throws(() => gate([c5],
    { expectedPublicKeyFingerprint: 'b'.repeat(64) }),
    /PUBLIC_KEY_FINGERPRINT_MISMATCH/);
  const revoked = gate([c5], { revokedApprovalIds: ['c5'] })
    .execute(c5.input, [c5.rec]);
  assert.equal(revoked.decision, 'deny');
  assert.ok(revoked.premiseErrors.some((e) => e.includes('APPROVAL_REVOKED')),
    JSON.stringify(revoked.premiseErrors));
  assert.deepEqual(revoked.consumedApprovalIds, []);
  const keyRevoked = gate([c5],
    { revokedPublicKeyFingerprints: [fingerprint] }).execute(c5.input, [c5.rec]);
  assert.equal(keyRevoked.decision, 'deny');
  assert.ok(keyRevoked.premiseErrors.some((e) => e.includes('PUBLIC_KEY_REVOKED')));
  const approverRevoked = gate([c5], { approverRegistry: [
    { ...registry[0], revoked: true }] }).execute(c5.input, [c5.rec]);
  assert.equal(approverRevoked.decision, 'deny');
  assert.ok(approverRevoked.premiseErrors.includes('APPROVER_REVOKED'));
  const approverExpired = gate([c5], { approverRegistry: [
    { ...registry[0], expiresAt: '2026-12-01T00:00:00Z' }] })
    .execute(c5.input, [c5.rec]);
  assert.equal(approverExpired.decision, 'deny');
  assert.ok(approverExpired.premiseErrors
    .includes('APPROVER_REGISTRATION_EXPIRED'));
  assert.equal(gate([c5]).approverId, 'approver-1');
  // Residual bypasses (2027-01-02): direct execution/consumption
  // entries without trusted config, ops-getter TOCTOU against the
  // registry check, revoked key on approval-free work, malformed
  // revocation contents, and post-construction registry revocation
  // must all deny without consuming.
  const direct = decideRequestAndConsume(c5.input,
    { now: NOW, verifiedApprovals: c5.input.verifiedApprovals,
      originSystem: 'SOLA', audience: 'SOLA',
      describeOperation: () => ({ operationType: 'production-publish', targetHash: c5.h }),
      resolveApproval: () => c5.rec.payload },
    { storeDir: mkdtempSync(join(tmpdir(), 'gate-')),
      expectedHeadHash: '0'.repeat(64), signedApprovals: [c5.rec], publicKey });
  assert.equal(direct.decision, 'deny');
  assert.ok(direct.premiseErrors.includes('APPROVER_REGISTRY_REQUIRED'));
  assert.deepEqual(direct.consumedApprovalIds, []);
  const directConsume = consumeSignedApproval(c5.rec,
    { publicKey, now: NOW, expectedOperationType: 'production-publish',
      expectedTargetHash: c5.h, expectedAudience: 'SOLA',
      storeDir: mkdtempSync(join(tmpdir(), 'gate-')),
      expectedHeadHash: '0'.repeat(64) });
  assert.equal(directConsume.ok, false);
  assert.ok(directConsume.errors.includes('PUBLIC_KEY_FINGERPRINT_PIN_REQUIRED'));
  let opsReads = 0;
  const getterInput = { routingInput: c5.input.routingInput,
    verifiedApprovals: c5.input.verifiedApprovals,
    get ops() { opsReads += 1; return c5.input.ops; } };
  assert.equal(gate([c5]).execute(getterInput, [c5.rec]).decision, 'allow');
  assert.equal(opsReads, 1);
  const billing = (() => {
    const base = { id: 's1', type: 'billing', destination: 'external',
      dataClass: 'L0', containsSecretValue: false, costUsd: 0,
      irreversible: true, payloadDigest: D,
      endpoint: 'https://endpoint.example.com/x', approvalId: 'c6' };
    const h = operationDigest(base);
    const rec = signApproval(approvalPayload({ approvalId: 'c6',
      audience: 'SOLA', operationType: 'billing', targetHash: h,
      issuedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-01T01:00:00Z',
      nonce: 'n'.repeat(20) }), privateKey);
    return { h, rec, input: { ops: [normalizeOp({ ...base, targetHash: h })],
      routingInput: { requestId: 's1', artifactKind: 'execution',
        dataClass: 'L0', costUsd: 0, irreversible: true,
        containsSecretValue: false, destination: 'external',
        endpoint: base.endpoint, payloadHash: h, operationHash: h,
        payloadDigest: D, approval: { approvalId: 'c6' } },
      verifiedApprovals: verifiedApprovalsFromRecords([rec],
        { publicKey, now: NOW, expectedAudience: 'SOLA' }) } };
  })();
  const unregistered = gate([billing], {
    describeOperation: () => ({ operationType: 'billing', targetHash: billing.h }),
    resolveApproval: () => billing.rec.payload,
  }).execute(billing.input, [billing.rec]);
  assert.equal(unregistered.decision, 'deny');
  assert.ok(unregistered.premiseErrors
    .includes('APPROVER_OPERATION_TYPE_NOT_REGISTERED:billing'));
  assert.deepEqual(unregistered.consumedApprovalIds, []);
  assert.throws(() => gate([c5], { revokedApprovalIds: [123] }),
    /REVOCATION_LIST_INVALID/);
  const c7 = card('c7');
  const liveRegistry = [{ ...registry[0] }];
  const liveGate = gate([c7], { approverRegistry: liveRegistry });
  liveRegistry[0].revoked = true;
  const revokedLater = liveGate.execute(c7.input, [c7.rec]);
  assert.equal(revokedLater.decision, 'deny');
  assert.ok(revokedLater.premiseErrors.includes('APPROVER_REVOKED'));
  assert.deepEqual(revokedLater.consumedApprovalIds, []);
});
test('S3 op identifiers use the 256 cap', () => {
  assert.equal(normalizeOp({ id: 'i'.repeat(257) }).id, null);
  assert.equal(normalizeOp({ approvalId: 'i'.repeat(257) }).approvalId, null);
});

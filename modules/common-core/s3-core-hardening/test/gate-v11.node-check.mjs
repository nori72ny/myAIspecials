import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionGate, normalizeOp, operationDigest } from '../src/normalize-decide.mjs';
import { approvalPayload, signApproval, verifiedApprovalsFromRecords } from '../src/approval-signature.mjs';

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
const gate = (cards, extra = {}) => createExecutionGate({ publicKey, originSystem: 'SOLA',
  audience: 'SOLA', storeDir: mkdtempSync(join(tmpdir(), 'gate-')), expectedHeadHash: '0'.repeat(64),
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
});
test('S3 op identifiers use the 256 cap', () => {
  assert.equal(normalizeOp({ id: 'i'.repeat(257) }).id, null);
  assert.equal(normalizeOp({ approvalId: 'i'.repeat(257) }).approvalId, null);
});

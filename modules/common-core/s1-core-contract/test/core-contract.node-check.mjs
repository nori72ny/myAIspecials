import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CONTRACT,
  interopContainsPersonal,
  validateShareRequest,
  validateApproval,
  validateEvidenceClaim,
  validateCapabilityRecord,
  decideRouting as decideRoutingRaw,
  validateRoutingDecision as validateRoutingDecisionRaw,
  REASON_RULE,
  snapshotFrozen,
} from '../src/validator.mjs';

// Trusted-clock injection (N-06): tests pin the trusted now; production
// wiring must inject the system clock. Payload input.now is never trusted.
// X-1: a trusted operation description is required for every routing
// unit. The helper supplies the executor description these cases
// intend (benign local-read, or the shorthand/step bindings a case
// passes); raw-import cases below prove absence is blocked.
const withDescriptor = (opts) => {
  const o = { now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN', ...opts }; // F-3 v9: trusted origin; raw cases prove absence blocks
  if (typeof o.describeOperation !== 'function') {
    o.describeOperation = (scope, obj) => {
      if (scope === 'step') return o.stepApprovals?.[obj?.stepId]
        ?? { operationType: 'local-read', targetHash: HASH };
      if (o.expectedOperationType !== undefined || o.expectedTargetHash !== undefined) {
        return { operationType: o.expectedOperationType, targetHash: o.expectedTargetHash };
      }
      return { operationType: 'local-read', targetHash: HASH };
    };
  }
  return o;
};
const decideRouting = (input, opts = {}) => decideRoutingRaw(input, withDescriptor(opts));
const validateRoutingDecision = (decision, input, opts = {}) =>
  validateRoutingDecisionRaw(decision, input, withDescriptor(opts));
// Trusted-side approval plumbing (D2/C-3): payload carries only an
// approvalId; resolver + executor binding travel in opts.
const trusted = (record, operationType = 'production-publish', targetHash = HASH) => ({
  audience: 'ORIGIN',
  resolveApproval: (id) => (record && record.approvalId === id ? record : null),
  expectedOperationType: operationType,
  expectedTargetHash: targetHash, expectedAudience: 'ORIGIN',
});
const trustedSteps = (records, bindings) => ({
  audience: 'ORIGIN',
  resolveApproval: (id) => records[id] ?? null,
  stepApprovals: bindings,
});

const here = dirname(fileURLToPath(import.meta.url));
const NOW = '2026-12-28T00:00:00.000Z';
const HASH = 'a'.repeat(64);
const ENDPOINT = 'https://endpoint.example.com/endpoint'; // v8 H2: external sends bind an endpoint

const approval = (over = {}) => ({
  approvalId: 'appr-1',
  operationType: 'production-publish',
  operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
  targetHash: HASH,
  issuedAt: '2026-12-27T23:00:00.000Z',
  expiresAt: '2026-12-28T01:00:00.000Z',
  consumedAt: null,
  costUsd: 0,
  status: 'approved',
  ...over,
});
const snap = (over = {}) => ({
  allAxesMin: 9.5,
  denominator: 20,
  evidenceStage: 'EXECUTED',
  measuredAt: '2026-12-20T00:00:00.000Z',
  evidenceRef: 'capability-ledger:ev-1',
  source: 'capability-ledger',
  owner: 'ORIGIN',
  recordId: 'ev-1',
  taskCategory: 'code',
  passed: true,
  expiresAt: '2027-01-15T00:00:00.000Z',
  ...over,
});
const route = (over = {}) => ({
  requestId: 'req-1',
  artifactKind: 'execution',
  dataClass: 'L1',
  costUsd: 0,
  irreversible: false,
  containsSecretValue: false,
  // F-1 (Claude v6): destination-omitted external-effect STRICT types
  // now require L1 sanitized; the benign default input declares it.
  sanitized: true,
  // D1/D3 (Claude v7): destination-omitted non-local types run the
  // full share inspection for their fixed destination, payloadHash
  // included; the benign default declares it.
  payloadHash: HASH,
  // v8 H2: external-fixed STRICT types (e.g. production-publish)
  // require a bound endpoint even when destination is omitted.
  endpoint: ENDPOINT,
  taskCategory: 'code',
  now: NOW,
  ...over,
});

test('contract and schema files are valid JSON with required sections', () => {
  const schema = JSON.parse(readFileSync(join(here, '..', 'contract', 'core-contract.schema.json'), 'utf8'));
  assert.equal(CONTRACT.status, 'shadow-unwired');
  assert.deepEqual(Object.keys(CONTRACT.dataClasses), ['L0', 'L1', 'L2', 'L3', 'L4']);
  for (const def of ['shareRequest', 'approval', 'evidenceClaim', 'capabilityRecord', 'routingInput', 'routingDecision']) {
    assert.ok(schema.$defs[def], `missing $defs.${def}`);
  }
  assert.equal(CONTRACT.routing.rulesInOrder.length, 6);
});

test('data class to interop mapping L0-L4, unknown fails closed', () => {
  assert.equal(interopContainsPersonal('L0'), 'none');
  assert.equal(interopContainsPersonal('L1'), 'none');
  assert.equal(interopContainsPersonal('L2'), 'possible');
  assert.equal(interopContainsPersonal('L3'), 'confirmed');
  assert.equal(interopContainsPersonal('L4'), 'confirmed');
  assert.equal(interopContainsPersonal('L9'), 'confirmed');
  assert.equal(interopContainsPersonal(undefined), 'confirmed');
});

test('share: L0/L1 peer share allowed', () => {
  assert.equal(validateShareRequest({ dataClass: 'L0', destination: 'peer', containsSecretValue: false, costUsd: 0, payloadHash: HASH }).ok, true);
  assert.equal(validateShareRequest({ dataClass: 'L1', destination: 'peer', containsSecretValue: false, costUsd: 0, payloadHash: HASH }).ok, true);
});

test('share: L3/L4 always denied, secret value denied', () => {
  for (const destination of ['peer', 'external', 'model-inference']) {
    assert.equal(validateShareRequest({ dataClass: 'L3', destination }).ok, false);
    assert.equal(validateShareRequest({ dataClass: 'L4', destination }).ok, false);
  }
  assert.equal(validateShareRequest({ dataClass: 'L1', destination: 'peer', containsSecretValue: true }).ok, false);
  assert.equal(validateShareRequest({ dataClass: 'L9', destination: 'peer' }).ok, false);
});

test('share: L2 conditional peer and model-inference rules', () => {
  const good = { dataClass: 'L2', destination: 'peer', itemConsent: true, normalized: true, containsFreeText: false, containsSecretValue: false, costUsd: 0, payloadHash: HASH };
  assert.equal(validateShareRequest(good).ok, true);
  assert.equal(validateShareRequest({ ...good, itemConsent: false }).ok, false);
  assert.equal(validateShareRequest({ ...good, normalized: false }).ok, false);
  assert.equal(validateShareRequest({ ...good, containsFreeText: true }).ok, false);
  assert.equal(validateShareRequest({ dataClass: 'L2', destination: 'external' }).ok, false);
  // D-3: itemConsent + normalized are required for model inference too.
  const model = { dataClass: 'L2', destination: 'model-inference', containsSecretValue: false, itemConsent: true, normalized: true, modelSendConsent: true, zdrRoute: true, containsFreeText: false, costUsd: 0, payloadHash: HASH, approval: { approvalId: 'appr-1' } };
  const modelOpts = { now: NOW, ...trusted(approval({ operationType: 'model-inference' }), 'model-inference') };
  assert.equal(validateShareRequest(model, modelOpts).ok, true);
  assert.equal(validateShareRequest({ ...model, zdrRoute: false }, modelOpts).ok, false);
  assert.equal(validateShareRequest({ ...model, modelSendConsent: false }, modelOpts).ok, false);
});

test('approval: valid STRICT approval passes', () => {
  assert.equal(validateApproval(approval(), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, true);
  // Bare hex64 only, unified with S3 (D6): prefixed hashes are rejected.
  assert.equal(validateApproval(approval({ targetHash: `sha256:${HASH}` }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
});

test('approval: expiry boundary, consumed, future issue denied', () => {
  assert.equal(validateApproval(approval({ expiresAt: NOW }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ expiresAt: '2026-12-28T00:00:00.001Z' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, true);
  assert.equal(validateApproval(approval({ consumedAt: '2026-12-27T23:30:00.000Z' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ issuedAt: '2026-12-28T00:00:01.000Z' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
});

test('approval: hash binding, one operation, status, non-zero cost denied', () => {
  assert.equal(validateApproval(approval(), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: 'b'.repeat(64), expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ targetHash: 'xyz' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ operationCount: 2 }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ status: 'pending' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ costUsd: 0.01 }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ costUsd: null }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(approval({ operationType: 'unknown-op' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  assert.equal(validateApproval(null, { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
});

test('evidence: stages, denominators, independence, production ref', () => {
  assert.equal(validateEvidenceClaim({ stage: 'TEST-COVERED', passed: true }, { now: NOW }).ok, true);
  assert.equal(validateEvidenceClaim({ stage: 'UNVERIFIED', passed: true }, { now: NOW }).ok, false);
  assert.equal(validateEvidenceClaim({ stage: 'UNVERIFIED', passed: false }, { now: NOW }).ok, true);
  assert.equal(validateEvidenceClaim({ stage: 'EXECUTED', passed: true, numerator: 17, denominator: 17, measuredAt: NOW }, { now: NOW }).ok, true);
  assert.equal(validateEvidenceClaim({ stage: 'EXECUTED', passed: true, numerator: 18, denominator: 17, measuredAt: NOW }, { now: NOW }).ok, false);
  assert.equal(validateEvidenceClaim({ stage: 'EXECUTED', passed: true, measuredAt: NOW }, { now: NOW }).ok, false);
  assert.equal(validateEvidenceClaim({ stage: 'PRODUCTION-VERIFIED', passed: true, numerator: 1, denominator: 1, measuredAt: NOW }, { now: NOW }).ok, false);
  assert.equal(validateEvidenceClaim({ stage: 'INDEPENDENTLY-PASSED', passed: true, numerator: 1, denominator: 1, measuredAt: NOW, independent: true, creatorId: 'a', evaluatorId: 'a' }, { now: NOW }).ok, false);
  assert.equal(validateEvidenceClaim({ stage: 'INDEPENDENTLY-PASSED', passed: true, numerator: 1, denominator: 1, measuredAt: NOW, independent: true, creatorId: 'a', evaluatorId: 'b' }, { now: NOW }).ok, true);
  assert.equal(validateEvidenceClaim({ stage: 'EXECUTED', passed: true, numerator: 1, denominator: 1, measuredAt: '2026-12-29T00:00:00.000Z' }, { now: NOW }).ok, false);
});

test('capability record: valid and boundary rejections', () => {
  const rec = { capabilityId: 'cap-1', owner: 'ORIGIN', measuredValue: 9.2, allAxesMin: 9.0, unit: 'score10', numerator: 17, denominator: 17, evidenceStage: 'EXECUTED', measuredAt: NOW, passed: true, independent: false };
  assert.equal(validateCapabilityRecord(rec, { now: NOW }).ok, true);
  assert.equal(validateCapabilityRecord({ ...rec, denominator: 0 }, { now: NOW }).ok, false);
  assert.equal(validateCapabilityRecord({ ...rec, measuredValue: 10.1 }, { now: NOW }).ok, false);
  assert.equal(validateCapabilityRecord({ ...rec, unit: 'ratio', measuredValue: 1 }, { now: NOW }).ok, true);
  assert.equal(validateCapabilityRecord({ ...rec, unit: 'ratio', measuredValue: 1.01 }, { now: NOW }).ok, false);
  assert.equal(validateCapabilityRecord({ ...rec, measuredAt: '2026-12-29T00:00:00.000Z' }, { now: NOW }).ok, false);
});

test('routing R3: execution to ORIGIN, knowledge to SOLA', () => {
  const a = decideRouting(route());
  assert.equal(a.lead, 'ORIGIN');
  assert.equal(a.reasonCode, 'ARTIFACT_EXECUTION');
  const b = decideRouting(route({ artifactKind: 'knowledge' }));
  assert.equal(b.lead, 'SOLA');
  assert.equal(b.reasonCode, 'ARTIFACT_KNOWLEDGE');
});

test('routing R1: non-zero/unknown cost blocked, L3/L4 local-only', () => {
  assert.equal(decideRouting(route({ costUsd: 1 })).status, 'blocked');
  assert.equal(decideRouting(route({ costUsd: null })).status, 'blocked');
  assert.equal(decideRouting(route({ costUsd: undefined })).status, 'blocked');
  const local = decideRouting(route({ dataClass: 'L3' }));
  assert.equal(local.status, 'local-only');
  assert.equal(local.interopAllowed, false);
  // L4 and unknown classification are blocked everywhere (D7), L3 local-only.
  assert.equal(decideRouting(route({ dataClass: 'L4' })).status, 'blocked');
  assert.equal(decideRouting(route({ dataClass: 'L9' })).status, 'blocked');
});

test('routing R2: irreversible needs valid approval', () => {
  const noApproval = decideRouting(route({ irreversible: true }));
  assert.equal(noApproval.status, 'approval-required');
  assert.equal(noApproval.requiresApproval, true);
  const expired = decideRouting(route({ irreversible: true, approval: { approvalId: 'appr-1' } }), trusted(approval({ expiresAt: NOW })));
  assert.equal(expired.status, 'approval-required');
  assert.ok(expired.approvalErrors.includes('APPROVAL_EXPIRED'));
  const approved = decideRouting(route({
    irreversible: true,
    approval: { approvalId: 'appr-1' },
  }), trusted(approval()));
  assert.equal(approved.status, 'routed');
  assert.equal(approved.lead, 'ORIGIN');
});

test('routing R4: composite decomposes, coordinator is final-artifact side', () => {
  const d = decideRouting(route({
    artifactKind: 'composite',
    finalArtifactKind: 'knowledge',
    steps: [
      { stepId: 's1', artifactKind: 'knowledge', irreversible: false, costUsd: 0, containsSecretValue: false },
      { stepId: 's2', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false },
    ],
  }));
  assert.equal(d.status, 'routed');
  assert.equal(d.coordinator, 'SOLA');
  assert.deepEqual(d.stepLeads, [
    { stepId: 's1', lead: 'SOLA' },
    { stepId: 's2', lead: 'ORIGIN' },
  ]);
  assert.equal(decideRouting(route({ artifactKind: 'composite', steps: [] })).status, 'blocked');
});

test('routing R5: capability override only on measured fail/pass', () => {
  const d = decideRouting(route(), {
    capability: {
      ORIGIN: snap({ allAxesMin: 8.9, recordId: 'origin-ev', evidenceRef: 'capability-ledger:origin-ev' }),
      SOLA: snap({ owner: 'SOLA', allAxesMin: 9.0, recordId: 'sola-ev', evidenceRef: 'capability-ledger:sola-ev' }),
    },
  });
  assert.equal(d.lead, 'SOLA');
  assert.equal(d.reasonCode, 'CAPABILITY_OVERRIDE');
  assert.deepEqual(d.capabilityEvidenceRefs, ['capability-ledger:origin-ev', 'capability-ledger:sola-ev']);
  // Default lead exactly at threshold: no override.
  const noOverride = decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 9.0 }), SOLA: snap({ owner: 'SOLA', allAxesMin: 10 }) } });
  assert.equal(noOverride.lead, 'ORIGIN');
  // Peer below threshold: no override.
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0 }), SOLA: snap({ owner: 'SOLA', allAxesMin: 8.9 }) } }).lead, 'ORIGIN');
});

test('routing R5 boundaries: stale, small denominator, UNVERIFIED, future', () => {
  const base = { ORIGIN: snap({ allAxesMin: 8.0 }), SOLA: snap({ owner: 'SOLA', allAxesMin: 9.5 }) };
  // Exactly 30 days old is fresh.
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0, measuredAt: '2026-11-28T00:00:00.000Z' }), SOLA: base.SOLA } }).lead, 'SOLA');
  // 30 days + 1ms is stale.
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0, measuredAt: '2026-11-27T23:59:59.999Z' }), SOLA: base.SOLA } }).lead, 'ORIGIN');
  // Denominator exactly at minimum is sufficient; below is not.
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0, denominator: 10 }), SOLA: snap({ owner: 'SOLA', allAxesMin: 9.5, denominator: 10 }) } }).lead, 'SOLA');
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0, denominator: 9 }), SOLA: base.SOLA } }).lead, 'ORIGIN');
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0, evidenceStage: 'UNVERIFIED' }), SOLA: base.SOLA } }).lead, 'ORIGIN');
  assert.equal(decideRouting(route(), { capability: { ORIGIN: snap({ allAxesMin: 8.0, measuredAt: '2026-12-29T00:00:00.000Z' }), SOLA: base.SOLA } }).lead, 'ORIGIN');
});

test('routing R6: unknown kind uses default with reason code; deterministic', () => {
  const input = route({ artifactKind: 'unknown' });
  const a = decideRouting(input);
  const b = decideRouting(input);
  assert.deepEqual(a, b);
  assert.equal(a.lead, CONTRACT.routing.defaultLead);
  assert.equal(a.reasonCode, 'ROUTING_DEFAULT');
});

test('validateRoutingDecision: reasonless lead change denied', () => {
  const input = route();
  const good = decideRouting(input);
  assert.equal(validateRoutingDecision(good, input).ok, true);
  const swapped = { ...good, lead: 'SOLA', coordinator: 'SOLA', reasonCode: 'ARTIFACT_EXECUTION' };
  assert.equal(validateRoutingDecision(swapped, input).ok, false);
  const noReason = { ...good, lead: 'SOLA', reasonCode: '' };
  const v = validateRoutingDecision(noReason, input);
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('REASON_CODE_REQUIRED'));
  const fakeOverride = { ...good, lead: 'SOLA', reasonCode: 'CAPABILITY_OVERRIDE', capabilityEvidenceRefs: [] };
  assert.equal(validateRoutingDecision(fakeOverride, input).ok, false);
});

const bound = { irreversible: true, approval: { approvalId: 'appr-1' } };
test('regression: approval must be bound to the requested operation and target', () => {
  // Executor binding missing / mismatched, resolver missing, self-made
  // card only: all approval-required (D2/C-3).
  assert.equal(decideRouting(route(bound)).status, 'approval-required');
  assert.equal(decideRouting(route(bound), trusted(approval(), 'data-delete')).status, 'approval-required');
  // D3 (Perplexity v7, integrated): payload/target mismatch blocks by name.
  const mismatch = decideRouting(route(bound), trusted(approval(), 'production-publish', 'b'.repeat(64)));
  assert.equal(mismatch.status, 'blocked');
  assert.ok(mismatch.shareErrors.includes('PAYLOAD_HASH_MISMATCH'));
  assert.equal(decideRouting(route(bound), { expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).status, 'approval-required');
  assert.equal(decideRouting(route({ irreversible: true, approval: approval() })).status, 'approval-required');
  assert.equal(decideRouting(route(bound), trusted(approval())).status, 'routed');
  for (const irreversible of [undefined, 'true', 1]) assert.equal(decideRouting(route({ irreversible })).status, 'blocked');
  assert.equal(decideRouting(route({ dataClass: 'L3', irreversible: true })).status, 'approval-required');
});
test('regression: L2 has no broad interop; external send is STRICT and $0', () => {
  const l2 = decideRouting(route({ dataClass: 'L2' }));
  assert.equal(l2.interopAllowed, false);
  assert.equal(l2.status, 'blocked');
  const ext = { dataClass: 'L1', destination: 'external', containsSecretValue: false, sanitized: true, costUsd: 0, payloadHash: HASH, endpoint: ENDPOINT, approval: { approvalId: 'appr-1' } };
  const extOpts = { now: NOW, ...trusted(approval({ operationType: 'external-send' }), 'external-send') };
  assert.equal(validateShareRequest(ext, extOpts).ok, true);
  for (const over of [{ approval: undefined }, { costUsd: null }, { sanitized: false }, { payloadHash: undefined }, { containsSecretValue: 'true' }]) {
    assert.equal(validateShareRequest({ ...ext, ...over }, extOpts).ok, false);
  }
  // No trusted resolver/binding: self-made card in payload is not enough.
  assert.equal(validateShareRequest({ ...ext, approval: approval({ operationType: 'external-send' }) }, { now: NOW }).ok, false);
});
test('regression: tampered decision fields and unrelated capability override are rejected', () => {
  const input = route({ irreversible: true });
  const d = decideRouting(input);
  for (const over of [{ requiresApproval: false }, { interopAllowed: true }, { coordinator: 'SOLA' }, { ruleId: 'X' }]) {
    assert.equal(validateRoutingDecision({ ...d, ...over }, input).ok, false);
  }
  const capability = { ORIGIN: snap({ allAxesMin: 1 }), SOLA: snap({ owner: 'SOLA', taskCategory: 'news' }) };
  assert.equal(decideRouting(route(), { capability }).lead, 'ORIGIN');
});

test('regression: an approval card can be consumed only once, and TTL is capped', async () => {
  const { consumeApproval, readConsumedHead } = await import('../src/consume.mjs');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'appr-'));
  // F-04: the external head pin is required (genesis for a fresh store).
  assert.equal(consumeApproval(dir, 'a-1'), false);
  assert.equal(consumeApproval(dir, 'a-1', '0'.repeat(64), { targetHash: HASH, audience: 'ORIGIN' }), true);
  assert.equal(consumeApproval(dir, 'a-1', readConsumedHead(dir), { targetHash: HASH, audience: 'ORIGIN' }), false);
  assert.equal(validateApproval(approval({ expiresAt: '2126-01-01T00:00:00Z' }), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
});

test('regression F-01: L2 routing requires consent, normalization, no free text', () => {
  const good = { dataClass: 'L2', itemConsent: true, normalized: true, containsFreeText: false, containsSecretValue: false };
  const d = decideRouting(route(good));
  assert.equal(d.status, 'routed');
  assert.equal(d.interopAllowed, false); // possible-personal: never broad interop
  for (const over of [{ itemConsent: false }, { itemConsent: undefined }, { normalized: false },
                      { containsFreeText: true }, { containsFreeText: undefined },
                      { containsSecretValue: true }, { containsSecretValue: 'true' }]) {
    const r = decideRouting(route({ ...good, ...over }));
    assert.equal(r.status, 'blocked', JSON.stringify(over));
    assert.equal(r.interopAllowed, false);
    assert.ok(r.shareErrors.length > 0);
  }
});

test('regression F-02: L0/L1 external and model sends are approval-bound', () => {
  for (const dataClass of ['L0', 'L1']) {
    for (const destination of ['external', 'model-inference']) {
      const type = destination === 'external' ? 'external-send' : 'model-inference';
      const opts = { now: NOW, ...trusted(approval({ operationType: type }), type) };
      const base = { dataClass, destination, containsSecretValue: false, sanitized: true, costUsd: 0, payloadHash: HASH, ...(destination === 'external' ? { endpoint: ENDPOINT } : {}), approval: { approvalId: 'appr-1' } };
      assert.equal(validateShareRequest(base, opts).ok, true, `${dataClass}/${destination}`);
      for (const over of [{ approval: undefined }, { payloadHash: undefined }, { costUsd: null }, { costUsd: 0.01 }]) {
        assert.equal(validateShareRequest({ ...base, ...over }, opts).ok, false, `${dataClass}/${destination} ${JSON.stringify(over)}`);
      }
      if (dataClass === 'L1') assert.equal(validateShareRequest({ ...base, sanitized: false }, opts).ok, false);
    }
  }
  // Routing with an explicit external destination must not bypass this.
  assert.equal(decideRouting(route({ destination: 'external' })).status, 'blocked');
  assert.equal(decideRouting(route({ destination: 'model-inference' })).status, 'blocked');
  const okRoute = decideRouting(
    route({ destination: 'external', sanitized: true, payloadHash: HASH, approval: { approvalId: 'appr-1' } }),
    trusted(approval({ operationType: 'external-send' }), 'external-send'),
  );
  assert.equal(okRoute.status, 'routed');
});

test('regression F-03: validateApproval rejects omitted binding', () => {
  assert.equal(validateApproval(approval(), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval(), { now: NOW, expectedOperationType: 'production-publish' }).ok, false);
  assert.equal(validateApproval(approval(), { now: NOW, expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
  const v = validateApproval(approval(), { now: NOW });
  assert.ok(v.errors.includes('EXPECTED_OPERATION_TYPE_REQUIRED'));
  assert.ok(v.errors.includes('EXPECTED_TARGET_HASH_REQUIRED'));
});

test('regression F-04: every decision field is tamper-evident', () => {
  const input = route({
    artifactKind: 'composite', finalArtifactKind: 'knowledge',
    steps: [{ stepId: 's1', artifactKind: 'knowledge', irreversible: false, costUsd: 0, containsSecretValue: false }, { stepId: 's2', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false }],
  });
  const d = decideRouting(input);
  assert.equal(validateRoutingDecision(d, input).ok, true);
  for (const over of [
    { interopAllowed: false }, { ruleId: 'R6-DEFAULT' }, { coordinator: 'ORIGIN' },
    { requiresApproval: true }, { approvalErrors: ['X'] }, { shareErrors: ['X'] },
    { capabilityEvidenceRefs: ['x'] }, { stepLeads: [{ stepId: 's1', lead: 'ORIGIN' }, { stepId: 's2', lead: 'ORIGIN' }] },
    { extraField: true },
  ]) {
    assert.equal(validateRoutingDecision({ ...d, ...over }, input).ok, false, JSON.stringify(over));
  }
});

test('regression F-05: composite steps are checked per step', () => {
  const comp = (steps) => route({ artifactKind: 'composite', finalArtifactKind: 'execution', steps });
  const plain = [{ stepId: 'a', artifactKind: 'knowledge', irreversible: false, costUsd: 0, containsSecretValue: false }, { stepId: 'b', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false }]; // M-1 v9: every step declares the secret flag
  assert.equal(decideRouting(comp(plain)).status, 'routed');
  // Irreversible step without its own bound approval.
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'execution', irreversible: true, costUsd: 0, containsSecretValue: false }])).status, 'approval-required');
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'execution', irreversible: 'true', costUsd: 0, containsSecretValue: false }])).status, 'blocked');
  const boundStep = { stepId: 'a', artifactKind: 'execution', irreversible: true, costUsd: 0, containsSecretValue: false, sanitized: true, payloadHash: HASH, endpoint: ENDPOINT, approval: { approvalId: 'appr-1' } }; // F-1: external-effect step declares secret flag + sanitized
  const stepOpts = trustedSteps({ 'appr-1': approval() }, { a: { operationType: 'production-publish', targetHash: HASH } });
  assert.equal(decideRouting(comp([boundStep]), stepOpts).status, 'routed');
  const wrongHash = trustedSteps({ 'appr-1': approval() }, { a: { operationType: 'production-publish', targetHash: 'b'.repeat(64) } });
  // D3 (Perplexity v7, integrated): payload/target mismatch blocks by name.
  const wrongHashD = decideRouting(comp([boundStep]), wrongHash);
  assert.equal(wrongHashD.status, 'blocked');
  assert.ok(wrongHashD.shareErrors.includes('a:PAYLOAD_HASH_MISMATCH'));
  // Paid / unknown-cost step, external-send step, L3 step, duplicate ids.
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: 1 }])).status, 'blocked');
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: null }])).status, 'blocked');
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'knowledge', irreversible: false, costUsd: 0, destination: 'external' }])).status, 'blocked');
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'knowledge', irreversible: false, costUsd: 0, dataClass: 'L3' }])).status, 'blocked');
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'knowledge', irreversible: false, costUsd: 0, dataClass: 'L2' }])).status, 'blocked');
  assert.equal(decideRouting(comp([{ stepId: 'a', artifactKind: 'knowledge', irreversible: false, costUsd: 0 }, { stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: 0 }])).status, 'blocked');
});

test('regression R5/F-5: peer must pass; overridden side is measured below threshold (passed=false allowed)', () => {
  const cap = (mine, theirs) => ({ ORIGIN: snap({ allAxesMin: 8.0, ...mine }), SOLA: snap({ owner: 'SOLA', allAxesMin: 9.5, ...theirs }) });
  assert.equal(decideRouting(route(), { capability: cap({}, {}) }).lead, 'SOLA');
  // F-5: mine passed=false with allAxesMin<9 is exactly the ledger-
  // representable below-threshold state; it now overrides.
  assert.equal(decideRouting(route(), { capability: cap({ passed: false }, {}) }).lead, 'SOLA');
  for (const [mine, theirs] of [
    [{}, { passed: false }], [{}, { passed: undefined }], [{ passed: undefined }, {}],
    [{}, { evidenceStage: 'TEST-COVERED' }], [{ evidenceStage: 'TEST-COVERED' }, {}],
    [{}, { evidenceStage: 'CODE-PROVEN' }], [{}, { taskCategory: undefined }],
  ]) {
    assert.equal(decideRouting(route(), { capability: cap(mine, theirs) }).lead, 'ORIGIN', JSON.stringify([mine, theirs]));
  }
});

// PR #17 external re-inspection (Claude, Sonnet 5.6) probe P1-P12 as
// assert-backed regressions. Each case routed / passed before the fix.
const step = (over = {}) => ({ stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false, sanitized: true, payloadHash: HASH, endpoint: ENDPOINT, ...over });
const compRoute = (steps, over = {}) =>
  route({ artifactKind: 'composite', finalArtifactKind: 'execution', steps, ...over });

test('regression N-01: composite step secret / unknown class fails closed', () => {
  for (const over of [{ containsSecretValue: true }, { dataClass: 'L9' }, { dataClass: 'l3' }, { dataClass: 'L4' }]) {
    const d = decideRouting(compRoute([step(over)]));
    assert.equal(d.status, 'blocked', JSON.stringify(over));
    assert.equal(d.interopAllowed, false, JSON.stringify(over));
  }
  // Top-level secret value blocks even on the L3 local-only path.
  assert.equal(decideRouting(route({ dataClass: 'L3', containsSecretValue: true })).status, 'blocked');
});

test('regression N-02/N-03: steps are never ignored (non-composite, L3 top)', () => {
  const p4 = decideRouting(route({ steps: [step({ irreversible: true, destination: 'external', costUsd: 5 })] }));
  assert.equal(p4.status, 'blocked');
  assert.equal(p4.interopAllowed, false);
  const p3 = decideRouting(compRoute([step({ irreversible: true })], { dataClass: 'L3' }));
  assert.equal(p3.status, 'blocked'); // not local-only without approval
  assert.equal(p3.interopAllowed, false);
  // Even a fully approved irreversible step may not act on confirmed data.
  const approvedStep = step({ irreversible: true, approval: { approvalId: 'appr-1' } });
  assert.equal(decideRouting(compRoute([approvedStep], { dataClass: 'L3' })).status, 'blocked');
  assert.equal(decideRouting(route({ artifactKind: 'composite', steps: [] })).status, 'blocked');
  assert.equal(decideRouting(compRoute([null])).status, 'blocked');
});

test('regression N-04/N-05: step cost omission and approval reuse denied', () => {
  const ext = step({ destination: 'external', sanitized: true, payloadHash: HASH, approval: { approvalId: 'appr-1' } });
  delete ext.costUsd;
  assert.equal(decideRouting(compRoute([ext])).status, 'blocked'); // P7
  const noCost = step(); delete noCost.costUsd;
  assert.equal(decideRouting(compRoute([noCost])).status, 'blocked');
  const boundStep = (id) => step({ stepId: id, irreversible: true, approval: { approvalId: 'appr-1' } });
  assert.equal(decideRouting(compRoute([boundStep('a'), boundStep('b'), boundStep('c')])).status, 'blocked'); // P5 one card, 3 steps
  assert.equal(decideRouting(compRoute([boundStep('a')], { irreversible: true, approval: { approvalId: 'appr-1' } })).status, 'blocked'); // P10 top+step same card
  // Distinct cards per step still route.
  const distinct = ['a', 'b'].map((id) => step({ stepId: id, irreversible: true, approval: { approvalId: `appr-${id}` } }));
  const distinctOpts = trustedSteps(
    { 'appr-a': approval({ approvalId: 'appr-a' }), 'appr-b': approval({ approvalId: 'appr-b' }) },
    { a: { operationType: 'production-publish', targetHash: HASH }, b: { operationType: 'production-publish', targetHash: HASH } },
  );
  assert.equal(decideRouting(compRoute(distinct), distinctOpts).status, 'routed');
});

test('regression step irreversible omission fails closed (P8)', () => {
  const s = step(); delete s.irreversible;
  const d = decideRouting(compRoute([s]));
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.some((e) => e.includes('IRREVERSIBLE_FLAG_REQUIRED')));
});

test('regression N-06: payload now cannot revive an expired approval (P6)', () => {
  const expired = approval({ issuedAt: '2020-01-01T00:00:00Z', expiresAt: '2020-01-01T01:00:00Z' });
  const input = route({ irreversible: true, approval: { approvalId: 'appr-1' }, now: '2020-01-01T00:30:00Z' });
  assert.equal(decideRoutingRaw(input, { now: NOW }).status, 'blocked');
  assert.equal(decideRoutingRaw(input).status, 'blocked'); // system clock
  // Future-dated payload now is equally untrusted.
  assert.equal(decideRoutingRaw(route({ now: '2999-01-01T00:00:00Z' }), { now: NOW }).status, 'blocked');
  assert.equal(decideRoutingRaw(route({ now: 'not-a-date' }), { now: NOW }).status, 'blocked');
  // Payload now omitted: trusted clock alone decides, valid approval routes.
  const noPayloadNow = route({ irreversible: true, approval: { approvalId: 'appr-1' } });
  delete noPayloadNow.now;
  assert.equal(decideRoutingRaw(noPayloadNow, { now: NOW, ...trusted(approval()) }).status, 'routed');
  assert.equal(decideRoutingRaw(route({ irreversible: true, approval: { approvalId: 'appr-1' } }),
    { now: NOW, ...trusted(expired) }).status, 'approval-required');
});

test('regression N-07: L2 free-text omission denied; L2 step has no broad interop (P9/P11)', () => {
  assert.equal(validateShareRequest({ dataClass: 'L2', destination: 'peer', itemConsent: true, normalized: true }).ok, false);
  const model = { dataClass: 'L2', destination: 'model-inference', containsSecretValue: false, modelSendConsent: true, zdrRoute: true, costUsd: 0, payloadHash: HASH, approval: { approvalId: 'appr-1' } };
  const modelOpts = { now: NOW, ...trusted(approval({ operationType: 'model-inference' }), 'model-inference') };
  assert.equal(validateShareRequest(model, modelOpts).ok, false); // containsFreeText omitted
  const d = decideRouting(compRoute([step({ dataClass: 'L2', itemConsent: true, normalized: true, containsFreeText: false })]));
  assert.equal(d.status, 'routed');
  assert.equal(d.interopAllowed, false);
  // Step-declared L2 may not borrow top-level consent for a peer
  // share. (D1 Perplexity v7, integrated: an omitted-destination
  // local step is local, as in S3, and needs no peer consent;
  // explicit peer does.)
  const borrowed = decideRouting(compRoute(
    [step({ dataClass: 'L2', destination: 'peer' })],
    { itemConsent: true, normalized: true, containsFreeText: false }),
  { describeOperation: (scope) => (scope === 'step'
    ? { operationType: 'peer-share', targetHash: HASH }
    : { operationType: 'local-read', targetHash: HASH }) });
  assert.equal(borrowed.status, 'blocked');
});

test('regression N-11: only strict ISO instants with timezone are accepted (P12)', () => {
  const opts = { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' };
  for (const bad of ['December 27, 2026 23:00 UTC', '2026-12-27T23:00:00', '2026-12-27 23:00:00Z', '2026-02-30T23:00:00Z', '2026-12-27']) {
    assert.equal(validateApproval(approval({ issuedAt: bad }), opts).ok, false, bad);
    assert.equal(validateApproval(approval({ expiresAt: bad }), opts).ok, false, bad);
  }
  assert.equal(validateApproval(approval({ issuedAt: '2026-12-28T08:00:00+09:00', expiresAt: '2026-12-28T10:00:00+09:00' }), opts).ok, true);
  // Date-only measurement days remain valid for capability records.
  const rec = { capabilityId: 'cap-1', owner: 'ORIGIN', measuredValue: 1, unit: 'count', numerator: 1, denominator: 1, evidenceStage: 'EXECUTED', measuredAt: '2026-12-27', passed: true, independent: false };
  assert.equal(validateCapabilityRecord(rec, { now: NOW }).ok, true);
  assert.equal(validateCapabilityRecord({ ...rec, measuredAt: 'December 27, 2026' }, { now: NOW }).ok, false);
  assert.equal(validateCapabilityRecord({ ...rec, numerator: 0.5 }, { now: NOW }).ok, false);
  assert.equal(validateCapabilityRecord({ ...rec, denominator: 1.5 }, { now: NOW }).ok, false);
});

// --- Re-re-inspection regressions: Genspark D1-D11 / Claude C-1..C-4 ---
test('regression D1/C-4: nested steps, unknown fields, typos, missing requestId blocked', () => {
  const nested = decideRouting(compRoute([step({
    steps: [{ stepId: 'evil', artifactKind: 'execution', dataClass: 'L4', containsSecretValue: true, costUsd: 5, irreversible: true, destination: 'external' }],
  })]));
  assert.equal(nested.status, 'blocked');
  assert.equal(nested.interopAllowed, false);
  assert.ok(nested.shareErrors.some((e) => e.includes('NESTED_STEPS_DENIED')));
  for (const over of [{ approved: true }, { destinaton: 'external' }, { containsSecret: true }, { dataclass: 'L4' }, { bypass: 1 }]) {
    const d = decideRouting(route(over));
    assert.equal(d.status, 'blocked', JSON.stringify(over));
    assert.ok(d.shareErrors.some((e) => e.includes('UNKNOWN_FIELD')), JSON.stringify(over));
  }
  const noReq = route(); delete noReq.requestId;
  assert.equal(decideRouting(noReq).status, 'blocked');
  assert.ok(decideRouting(noReq).shareErrors.includes('REQUEST_ID_REQUIRED'));
  assert.equal(decideRouting(route({ artifactKind: 'bogus' })).status, 'blocked');
  assert.equal(decideRouting(compRoute([step({ bogusField: 1 })])).status, 'blocked');
  assert.equal(decideRouting(compRoute([step({ destination: 'moon' })])).status, 'blocked');
});

test('regression D2/C-3/C-4: self-declared binding and self-made cards never route', () => {
  // Requester declares expected values matching its own card: rejected.
  const selfDeclared = decideRouting(route({
    irreversible: true, approval: approval({ operationType: 'data-delete' }),
    expectedOperationType: 'data-delete', expectedTargetHash: HASH, expectedAudience: 'ORIGIN',
  }));
  assert.equal(selfDeclared.status, 'blocked');
  assert.ok(selfDeclared.shareErrors.some((e) => e.includes('EXPECTED_BINDING_IN_PAYLOAD_DENIED')));
  // Every STRICT type described by the executor with irreversible:false
  // and no destination stops at approval-required, never routed (C-4;
  // D-09: destination derives from the type, STRICT approval still
  // required regardless of the irreversible flag).
  for (const type of ['billing', 'production-publish', 'data-delete', 'credential-change', 'external-send', 'merge-outside-conditional-approval']) {
    const d = decideRouting(route({ irreversible: false }), {
      describeOperation: () => ({ operationType: type, targetHash: HASH }),
    });
    assert.equal(d.status, 'approval-required', type);
  }
  // Executor-described strict op with approvalId but no resolver.
  const noResolver = decideRouting(route({ irreversible: true, approval: { approvalId: 'appr-1' } }), {
    describeOperation: () => ({ operationType: 'production-publish', targetHash: HASH }),
  });
  assert.equal(noResolver.status, 'approval-required');
  assert.ok(noResolver.approvalErrors.includes('VERIFIED_APPROVAL_RESOLVER_REQUIRED'));
});

test('regression D3/M-1: inline capability denied; provenance-less snapshot cannot override', () => {
  const inline = decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 1 }), SOLA: snap({ owner: 'SOLA', allAxesMin: 9.9 }) },
  }));
  assert.equal(inline.status, 'blocked');
  assert.ok(inline.shareErrors.some((e) => e.includes('INLINE_CAPABILITY_DENIED')));
  const forged = {
    ORIGIN: snap({ allAxesMin: 1, source: undefined, recordId: undefined, evidenceRef: 'made-up' }),
    SOLA: snap({ owner: 'SOLA', allAxesMin: 9.9, source: undefined, recordId: undefined, evidenceRef: 'made-up' }),
  };
  assert.equal(decideRouting(route(), { capability: forged }).lead, 'ORIGIN');
});

test('regression D7/H-1/H-2: confirmed sends blocked; step cannot downgrade class', () => {
  for (const dataClass of ['L3', 'L4', 'L9']) {
    for (const destination of ['external', 'model-inference', 'peer']) {
      assert.equal(decideRouting(route({ dataClass, destination })).status, 'blocked', `${dataClass}/${destination}`);
    }
  }
  assert.equal(decideRouting(route({ dataClass: 'L3', destination: 'local' })).status, 'local-only');
  assert.equal(decideRouting(route({ dataClass: 'L4', destination: 'local' })).status, 'blocked');
  // Top L2, step declares L0 and sends external: effective class is L2.
  const downgrade = decideRouting(compRoute(
    [step({ dataClass: 'L0', destination: 'external', sanitized: true, payloadHash: HASH, approval: { approvalId: 'appr-1' } })],
    { dataClass: 'L2', itemConsent: true, normalized: true, containsFreeText: false },
  ), trustedSteps(
    { 'appr-1': approval({ operationType: 'external-send' }) },
    { a: { operationType: 'external-send', targetHash: HASH } },
  ));
  assert.equal(downgrade.status, 'blocked');
});

test('regression C-1 (S1 side): L2/L3 on remote-effect operation blocked even labelled local', () => {
  for (const dataClass of ['L2', 'L3']) {
    const d = decideRouting(route({
      dataClass, destination: 'local', irreversible: true,
      itemConsent: true, normalized: true, containsFreeText: false,
      approval: { approvalId: 'appr-1' },
    }), {
      ...trusted(approval(), 'production-publish'),
      describeOperation: () => ({ operationType: 'production-publish', targetHash: HASH }),
    });
    assert.equal(d.status, 'blocked', dataClass);
    assert.ok(d.shareErrors.some((e) => e.includes('PERSONAL_DATA_ON_REMOTE_EFFECT_DENIED')
      || e.includes('OPERATION_DESTINATION_MISMATCH')), dataClass);
  }
});

test('regression D10: model-inference approval type is the same in share and routing', () => {
  const opts = trusted(approval({ operationType: 'model-inference' }), 'model-inference');
  const d = decideRouting(route({
    destination: 'model-inference', sanitized: true, payloadHash: HASH,
    approval: { approvalId: 'appr-1' },
  }), opts);
  assert.equal(d.status, 'routed');
  // An external-send card no longer substitutes for model inference.
  const wrong = decideRouting(route({
    destination: 'model-inference', sanitized: true, payloadHash: HASH,
    approval: { approvalId: 'appr-1' },
  }), trusted(approval({ operationType: 'external-send' }), 'external-send'));
  assert.equal(wrong.status, 'blocked');
});

test('regression D6: datetime rules are the strict unified form', () => {
  const opts = { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' };
  for (const bad of ['2026-12-27T23:00Z', '2026-12-27T23:00:00.123456Z', '2026-12-27T23:00:00+14:30', '2026-12-27T23:00:60Z']) {
    assert.equal(validateApproval(approval({ issuedAt: bad }), opts).ok, false, bad);
  }
  assert.equal(validateApproval(approval({ issuedAt: '2026-12-27T23:00:00.123Z' }), opts).ok, true);
});

test('regression D8/H-4: unified consumption, stale lock recovery, head pin', async () => {
  const { consumeApproval, consumeApprovalId, readConsumedHead, readConsumedLog, consumedLogPath } =
    await import('../src/consume.mjs');
  const { mkdtempSync, mkdirSync, utimesSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'consume-unified-'));
  const first = consumeApprovalId(dir, 'appr-x', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: '0'.repeat(64) });
  assert.equal(first.ok, true);
  // Same ID through the legacy boolean API is already consumed (one store).
  assert.equal(consumeApproval(dir, 'appr-x', first.headHash, { targetHash: HASH, audience: 'ORIGIN' }), false);
  assert.equal(readConsumedHead(dir), first.headHash);
  assert.equal(readConsumedLog(consumedLogPath(dir)).length, 1);
  // Wrong pinned head (e.g. log deleted/replaced) fails closed.
  assert.equal(consumeApprovalId(dir, 'appr-y', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: 'b'.repeat(64) }).ok, false);
  const second = consumeApprovalId(dir, 'appr-y', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: first.headHash });
  assert.equal(second.ok, true);
  // Stale lock from a crashed holder is recovered, not a permanent DoS.
  const lockDir = join(dir, '.consumed.lock');
  mkdirSync(lockDir);
  const old = new Date(Date.now() - 3600_000);
  utimesSync(lockDir, old, old);
  const third = consumeApprovalId(dir, 'appr-z', { targetHash: HASH, audience: 'ORIGIN', lockStaleMs: 1000, expectedHeadHash: second.headHash });
  assert.equal(third.ok, true);
  // Fresh lock fails closed with a reason.
  mkdirSync(lockDir);
  const locked = consumeApprovalId(dir, 'appr-w', { targetHash: HASH, audience: 'ORIGIN', lockTimeoutMs: 50, lockStaleMs: 3600_000, expectedHeadHash: third.headHash });
  assert.equal(locked.ok, false);
  assert.ok(locked.errors.includes('CONSUMED_LOG_LOCK_TIMEOUT'));
});

test('regression H-5: unknown destination reason code is asserted', () => {
  const d = decideRouting(route({ dataClass: 'L3', destination: 'moon' }));
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.includes('UNKNOWN_DESTINATION'));
});

test('regression RE4-1: every STRICT type needs approval even irreversible:false + fixed destination', () => {
  const { fixedDestinations, strictTypes } = CONTRACT.operations;
  for (const t of strictTypes) {
    const d = decideRouting(
      route({ destination: fixedDestinations[t] }),
      { describeOperation: () => ({ operationType: t, targetHash: HASH }) },
    );
    assert.ok(d.status === 'blocked' || d.status === 'approval-required', `${t}: ${d.status}`);
    assert.notEqual(d.status, 'routed', t);
  }
  // Composite step and L3 local variants (probe P1b/P1c, secret flag explicit).
  const comp = decideRouting(route({
    artifactKind: 'composite', finalArtifactKind: 'execution',
    steps: [{ stepId: 's', artifactKind: 'execution', irreversible: false, costUsd: 0, destination: 'local', containsSecretValue: false }],
  }), { describeOperation: (sc) => (sc === 'step' ? { operationType: 'data-delete', targetHash: HASH } : null) });
  assert.equal(comp.status, 'approval-required');
  const l3 = decideRouting(route({ dataClass: 'L3', destination: 'local' }),
    { expectedOperationType: 'data-delete', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' });
  assert.equal(l3.status, 'approval-required');
  assert.equal(l3.requiresApproval, true);
});

test('regression RE4-2: descriptor missing/throwing is a premise violation, not a pass', () => {
  for (const describeOperation of [() => { throw new Error('boom'); }, () => null]) {
    const d = decideRouting(route(), { describeOperation });
    assert.equal(d.status, 'blocked');
    assert.ok(d.shareErrors.includes('OPERATION_DESCRIPTION_REQUIRED'));
  }
});

test('regression RE4-3: binding/decision frozen; post-decision mutation cannot rebind', () => {
  const input = route({ irreversible: true, approval: { approvalId: 'appr-1' } });
  const record = approval();
  const d = decideRouting(input, trusted(record));
  assert.equal(d.status, 'routed');
  assert.ok(Object.isFrozen(d));
  assert.throws(() => { d.status = 'blocked'; }, TypeError);
  // Mutating caller objects after the decision does not alter it, and a
  // mutated approval record is re-judged from a fresh frozen snapshot.
  input.destination = 'external';
  record.targetHash = 'b'.repeat(64);
  assert.equal(d.status, 'routed');
  assert.equal(decideRouting(route({ irreversible: true, approval: { approvalId: 'appr-1' } }),
    trusted(record)).status, 'approval-required');
  // Shifting getter: destination read once from the snapshot.
  let reads = 0;
  const evil = route({ irreversible: true, approval: { approvalId: 'appr-1' } });
  Object.defineProperty(evil, 'destination', { enumerable: true, get: () => (++reads === 1 ? undefined : 'external') });
  assert.equal(decideRouting(evil, trusted(approval())).status, 'routed');
  assert.ok(Object.isFrozen(CONTRACT) && Object.isFrozen(CONTRACT.operations));
});

test('regression RE4-4: secret flag omitted with a destination is SECRET_FLAG_REQUIRED', () => {
  const d = decideRouting(route({ destination: 'local', containsSecretValue: undefined }));
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.includes('SECRET_FLAG_REQUIRED'));
  const v = validateShareRequest({ dataClass: 'L1', destination: 'peer' });
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('SECRET_FLAG_REQUIRED'));
});

test('regression RE4-5: consume marker holds even if the log is empty/lock broken', async () => {
  const { consumeApprovalId } = await import('../src/consume.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'appr-re4-'));
  mkdirSync(join(dir, 'ids'), { recursive: true });
  writeFileSync(join(dir, 'ids', createHash('sha256').update('a-9').digest('hex')), '');
  assert.deepEqual(consumeApprovalId(dir, 'a-9', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: '0'.repeat(64) }).errors, ['ALREADY_CONSUMED']);
  const a10 = consumeApprovalId(dir, 'a-10', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: '0'.repeat(64) });
  assert.equal(a10.ok, true);
  assert.deepEqual(consumeApprovalId(dir, 'a-10', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: a10.headHash }).errors, ['ALREADY_CONSUMED']);
});

// --- External re-re-re-inspection (ORIGIN PR #1972, Genspark) X-1..X-9 ---
test('regression X-1: no trusted operation description never routes (S1 alone)', () => {
  // The 6 local-fixed STRICT types with irreversible:false +
  // destination:'local' routed when describeOperation was absent.
  for (const type of ['data-delete', 'allowlist-host-expansion', 'credential-change',
    'self-update-adoption', 'model-route-switch', 'data-change']) {
    const absent = decideRoutingRaw(route({ destination: 'local' }), { now: NOW });
    assert.equal(absent.status, 'blocked', type);
    assert.ok(absent.shareErrors.includes('OPERATION_DESCRIPTION_REQUIRED'), type);
    const described = decideRoutingRaw(route({ destination: 'local' }),
      { now: NOW, describeOperation: () => ({ operationType: type, targetHash: HASH }) });
    assert.equal(described.status, 'approval-required', type);
  }
  // Null/throwing/absent descriptor, composite step, and composite top
  // declaring a destination: all blocked, none routed.
  const comp = route({
    artifactKind: 'composite', finalArtifactKind: 'execution',
    steps: [{ stepId: 's', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false }],
  });
  assert.equal(decideRoutingRaw(comp, { now: NOW }).status, 'blocked');
  assert.equal(decideRoutingRaw(comp, { now: NOW, describeOperation: () => null }).status, 'blocked');
  const compTopSend = decideRoutingRaw({ ...comp, destination: 'peer' }, {
    now: NOW,
    describeOperation: (sc) => (sc === 'step' ? { operationType: 'local-read', targetHash: HASH } : null),
  });
  assert.equal(compTopSend.status, 'blocked');
  assert.ok(compTopSend.shareErrors.includes('OPERATION_DESCRIPTION_REQUIRED'));
  // Shorthand binding without a known operationType is not a description.
  assert.equal(decideRoutingRaw(route(), { now: NOW, expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).status, 'blocked');
});

test('regression X-2: peer share has no $0 exception', () => {
  for (const costUsd of [5, 'free', undefined, null, -1, NaN]) {
    const v = validateShareRequest(
      { dataClass: 'L1', destination: 'peer', containsSecretValue: false, costUsd, payloadHash: HASH });
    assert.equal(v.ok, false, String(costUsd));
    assert.ok(v.errors.includes('COST_NONZERO_DENIED'), String(costUsd));
  }
  assert.equal(validateShareRequest(
    { dataClass: 'L1', destination: 'peer', containsSecretValue: false, costUsd: 0, payloadHash: HASH }).ok, true);
});

test('regression X-5: consumeApproval couples judgement to single use; replay blocked', async () => {
  const { consumeApprovalId } = await import('../src/consume.mjs');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'appr-x5-'));
  const opts = {
    ...trusted(approval()),
    consumeApproval: (id) => consumeApprovalId(dir, id, { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: '0'.repeat(64) }),
  };
  const input = route({ irreversible: true, approval: { approvalId: 'appr-1' } });
  assert.equal(decideRouting(input, opts).status, 'routed');
  const replay = decideRouting(input, opts);
  assert.equal(replay.status, 'blocked');
  assert.equal(replay.reasonCode, 'APPROVAL_CONSUMPTION_FAILED');
  assert.equal(replay.ruleId, 'R2-IRREVERSIBLE');
  // Validating a decision must not consume (callback stripped).
  let consumeCalls = 0;
  const v = validateRoutingDecision(decideRouting(route()), route(),
    { consumeApproval: () => { consumeCalls++; return true; } });
  assert.equal(v.ok, true);
  assert.equal(consumeCalls, 0);
});

test('regression X-9: reasonCode/ruleId pairs come from one map', () => {
  const cases = [
    route(), route({ artifactKind: 'knowledge' }), route({ artifactKind: 'unknown' }),
    route({ costUsd: 1 }), route({ dataClass: 'L3' }), route({ dataClass: 'L4' }),
    route({ destination: 'external' }), route({ bogus: 1 }),
    route({ irreversible: true }),
    route({ artifactKind: 'composite', steps: [{ stepId: 's', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false }] }),
    route({ artifactKind: 'composite', finalArtifactKind: 'knowledge', steps: [{ stepId: 's', artifactKind: 'knowledge', irreversible: false, costUsd: 0, containsSecretValue: false }] }),
  ];
  for (const input of cases) {
    const d = decideRouting(input);
    assert.equal(REASON_RULE[d.reasonCode], d.ruleId, `${d.reasonCode}/${d.ruleId}`);
  }
  const good = decideRouting(route());
  const mismatched = { ...good, ruleId: 'R6-DEFAULT' };
  const v = validateRoutingDecision(mismatched, route());
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('REASON_RULE_MISMATCH'));
});

// --- External re-inspection (SOLA PR #17 v5, Perplexity) D-1..D-5 ---
test('regression D-1: composite top L3 never skips step checks (25 combinations)', () => {
  const consent = { itemConsent: true, normalized: true, containsFreeText: false };
  const localStep = (over = {}) => ({
    stepId: 'a', artifactKind: 'execution', irreversible: false, costUsd: 0,
    containsSecretValue: false, destination: 'local', ...over,
  });
  const comp = (steps, over = {}) => route({
    artifactKind: 'composite', finalArtifactKind: 'execution', steps, ...over,
  });
  // Full direct product: top class x step class, benign local step.
  for (const top of ['L0', 'L1', 'L2', 'L3', 'L4']) {
    for (const st of ['L0', 'L1', 'L2', 'L3', 'L4']) {
      const d = decideRouting(comp([localStep({ dataClass: st, ...consent })],
        { dataClass: top, ...consent }));
      const want = (top === 'L4' || st === 'L4') ? 'blocked'
        : top === 'L3' ? 'local-only' : 'routed';
      assert.equal(d.status, want, `top=${top} step=${st}`);
      if (['L3', 'L4'].includes(top) || ['L3', 'L4'].includes(st)) {
        assert.equal(d.interopAllowed, false, `top=${top} step=${st} interop`);
      }
    }
  }
  // The major case by name: L4 step under an L3 top is blocked, named.
  const l4 = decideRouting(comp([localStep({ dataClass: 'L4' })], { dataClass: 'L3' }));
  assert.equal(l4.status, 'blocked');
  assert.ok(l4.shareErrors.includes('a:L4_DENIED'));
  // STRICT step under L3 top needs its own bound approval...
  const strictOpts = {
    describeOperation: (sc) => (sc === 'step'
      ? { operationType: 'data-delete', targetHash: HASH }
      : { operationType: 'local-read', targetHash: HASH }),
  };
  const noCard = decideRouting(comp([localStep()], { dataClass: 'L3' }), strictOpts);
  assert.equal(noCard.status, 'approval-required');
  assert.equal(noCard.reasonCode, 'STEP_IRREVERSIBLE_APPROVAL_REQUIRED');
  // ...and with one it stays local-only, leads and approval flag set.
  const withCard = decideRouting(
    comp([localStep({ approval: { approvalId: 'appr-1' } })], { dataClass: 'L3' }),
    { ...strictOpts, resolveApproval: () => approval({ operationType: 'data-delete' }) },
  );
  assert.equal(withCard.status, 'local-only');
  assert.equal(withCard.requiresApproval, true);
  assert.deepEqual(withCard.stepLeads, [{ stepId: 'a', lead: 'ORIGIN' }]);
  assert.equal(withCard.interopAllowed, false);
  // A step declaring a non-local destination under L3 is denied.
  const peerStep = decideRouting(
    comp([localStep({ destination: 'peer' })], { dataClass: 'L3' }));
  assert.equal(peerStep.status, 'blocked');
  // Top-level approval-required must not mask an L4 step either.
  const masked = decideRouting(comp([localStep({ dataClass: 'L4' })],
    { irreversible: true }));
  assert.equal(masked.status, 'blocked');
  assert.ok(masked.shareErrors.includes('a:L4_DENIED'));
});

test('regression D-2: external-fixed STRICT types keep their own approval type in S1', () => {
  const { strictTypes, fixedDestinations } = CONTRACT.operations;
  const externalTypes = strictTypes.filter((t) => fixedDestinations[t] === 'external');
  assert.equal(externalTypes.length, 8); // external-send + the 7 that could not pass
  for (const type of externalTypes) {
    const req = {
      dataClass: 'L1', destination: 'external', sanitized: true,
      containsSecretValue: false, costUsd: 0, payloadHash: HASH, endpoint: ENDPOINT,
      approval: { approvalId: 'appr-1' },
    };
    const opts = { now: NOW, ...trusted(approval({ operationType: type }), type) };
    assert.equal(validateShareRequest(req, opts).ok, true, type);
    // A card of another type (incl. external-send) does not substitute.
    if (type !== 'external-send') {
      const wrong = validateShareRequest(req,
        { now: NOW, ...trusted(approval({ operationType: 'external-send' }), type) });
      assert.equal(wrong.ok, false, type);
      assert.ok(wrong.errors.includes('OPERATION_TYPE_MISMATCH'), type);
    }
  }
  // No described type: destination default external-send still applies.
  const plain = {
    dataClass: 'L0', destination: 'external', containsSecretValue: false,
    costUsd: 0, payloadHash: HASH, endpoint: ENDPOINT, approval: { approvalId: 'appr-1' },
  };
  assert.equal(validateShareRequest(plain, {
    now: NOW, expectedTargetHash: HASH, audience: 'ORIGIN',
    resolveApproval: () => approval({ operationType: 'external-send' }),
  }).ok, true);
  // A described type fixed elsewhere is a mismatch, not re-derived.
  const mismatched = validateShareRequest(plain, {
    now: NOW, ...trusted(approval({ operationType: 'data-delete' }), 'data-delete'),
  });
  assert.equal(mismatched.ok, false);
  assert.ok(mismatched.errors.includes('OPERATION_TYPE_DESTINATION_MISMATCH'));
});

test('regression D-3: L2 model inference requires itemConsent + normalized in S1', () => {
  const model = {
    dataClass: 'L2', destination: 'model-inference', containsSecretValue: false,
    itemConsent: true, normalized: true, modelSendConsent: true, zdrRoute: true,
    containsFreeText: false, costUsd: 0, payloadHash: HASH,
    approval: { approvalId: 'appr-1' },
  };
  const opts = { now: NOW, ...trusted(approval({ operationType: 'model-inference' }), 'model-inference') };
  assert.equal(validateShareRequest(model, opts).ok, true);
  for (const [over, code] of [
    [{ itemConsent: false }, 'L2_ITEM_CONSENT_REQUIRED'],
    [{ itemConsent: undefined }, 'L2_ITEM_CONSENT_REQUIRED'],
    [{ normalized: false }, 'L2_NORMALIZED_ITEM_REQUIRED'],
    [{ normalized: undefined }, 'L2_NORMALIZED_ITEM_REQUIRED'],
  ]) {
    const v = validateShareRequest({ ...model, ...over }, opts);
    assert.equal(v.ok, false, JSON.stringify(over));
    assert.ok(v.errors.includes(code), JSON.stringify(over));
  }
});

test('regression D-4: stale consumption lock is never stolen from a live owner', async () => {
  const { consumeApprovalId, readConsumedLog, consumedLogPath } =
    await import('../src/consume.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } =
    await import('node:fs');
  const { tmpdir } = await import('node:os');
  const old = new Date(Date.now() - 3600_000);
  // Live owner (this process), old-looking lock: timeout, lock intact.
  const dir = mkdtempSync(join(tmpdir(), 'consume-d4-live-'));
  const lockDir = join(dir, '.consumed.lock');
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, 'owner.json'),
    JSON.stringify({ pid: process.pid, token: 'live-holder' }));
  utimesSync(lockDir, old, old);
  const live = consumeApprovalId(dir, 'appr-live', { targetHash: HASH, audience: 'ORIGIN', lockTimeoutMs: 100, lockStaleMs: 1000, expectedHeadHash: '0'.repeat(64) });
  assert.equal(live.ok, false);
  assert.ok(live.errors.includes('CONSUMED_LOG_LOCK_TIMEOUT'));
  assert.equal(JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8')).token, 'live-holder');
  // Dead owner, stale lock: recovered (D8 behaviour preserved).
  const dir2 = mkdtempSync(join(tmpdir(), 'consume-d4-dead-'));
  const lock2 = join(dir2, '.consumed.lock');
  mkdirSync(lock2);
  writeFileSync(join(lock2, 'owner.json'),
    JSON.stringify({ pid: 999999, token: 'dead-holder' }));
  utimesSync(lock2, old, old);
  assert.equal(consumeApprovalId(dir2, 'appr-dead',
    { targetHash: HASH, audience: 'ORIGIN', lockTimeoutMs: 100, lockStaleMs: 1000, expectedHeadHash: '0'.repeat(64) }).ok, true);
  assert.equal(existsSync(lock2), false); // our lock released after use
  // D2 (Claude v7): opts getters are read exactly once BEFORE the
  // lock is taken, so a getter can no longer swap the lock owner
  // mid-consume. The swap attempt fails closed (the lock dir does
  // not exist yet at opts-read time), nothing is burned, and a
  // clean retry consumes. The in-consume lockStillOurs checks
  // remain for manual removal / foreign tooling.
  const dir3 = mkdtempSync(join(tmpdir(), 'consume-d4-lost-'));
  const opts = {
    get expectedHeadHash() {
      writeFileSync(join(dir3, '.consumed.lock', 'owner.json'),
        JSON.stringify({ pid: process.pid, token: 'successor' }));
      return undefined;
    },
  };
  const lost = consumeApprovalId(dir3, 'appr-lost', opts);
  assert.equal(lost.ok, false);
  assert.ok(lost.errors.includes('TRUSTED_OPTS_NOT_READABLE'));
  assert.equal(readConsumedLog(consumedLogPath(dir3)).length, 0);
  assert.equal(consumeApprovalId(dir3, 'appr-lost', { targetHash: HASH, audience: 'ORIGIN', expectedHeadHash: '0'.repeat(64) }).ok, true);
});

test('regression D-5: unknown reason code is named, never silently R1', () => {
  assert.equal(REASON_RULE.UNKNOWN_REASON_CODE, 'R1-SAFETY');
  const good = decideRouting(route());
  const v = validateRoutingDecision(
    { ...good, reasonCode: 'TOTALLY_UNKNOWN_CODE', ruleId: 'R1-SAFETY' }, route());
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('UNKNOWN_REASON_CODE'));
  assert.ok(v.errors.includes('REASON_RULE_MISMATCH'));
});

test('regression Claude-v5: __proto__ field survives snapshot and is rejected; unused approval never consumed', () => {
  const parsed = JSON.parse('{"requestId":"r1","artifactKind":"execution","dataClass":"L0",'
    + '"costUsd":0,"irreversible":false,"__proto__":{"x":1}}');
  assert.ok(Object.keys(snapshotFrozen(parsed)).includes('__proto__'));
  const d = decideRouting(parsed);
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.includes('UNKNOWN_FIELD:__proto__'), JSON.stringify(d.shareErrors));
  // An approvalId on a benign reversible local-read unit is not
  // applicable: blocked by name, and the consumption coupling must
  // not burn a card that was never validated.
  const consumed = [];
  const benign = decideRouting(
    route({ dataClass: 'L0', approval: { approvalId: 'victim-card' } }),
    { consumeApproval: (id) => { consumed.push(id); return true; } },
  );
  assert.equal(benign.status, 'blocked');
  assert.ok(benign.shareErrors.includes('APPROVAL_NOT_APPLICABLE'));
  assert.deepEqual(consumed, []);
});

// --- External re-inspection (ORIGIN PR #1972 v6, Perplexity) M-1/L-1 ---
test('regression M-1: same-class L2 step never borrows parent consent', () => {
  const consent = { itemConsent: true, normalized: true, containsFreeText: false };
  const peerOpts = {
    describeOperation: (sc) => (sc === 'step'
      ? { operationType: 'peer-share', targetHash: HASH }
      : { operationType: 'local-read', targetHash: HASH }),
  };
  // Top L2 with consent, step L2 (same class) without its own: the
  // parent consent used to be borrowed and S1 routed while the S3
  // gate denied the identical step.
  for (const stepOver of [
    { dataClass: 'L2', destination: 'peer' },
    { destination: 'peer' }, // class omitted: effective L2 from parent
    { dataClass: 'L0', destination: 'peer' }, // declared lower, effective L2
    { dataClass: 'L1', destination: 'peer' },
    { dataClass: 'L2', destination: 'peer', itemConsent: true }, // partial borrow
  ]) {
    const d = decideRouting(
      compRoute([step(stepOver)], { dataClass: 'L2', ...consent }), peerOpts);
    assert.equal(d.status, 'blocked', JSON.stringify(stepOver));
    assert.ok(d.shareErrors.some((e) => e.startsWith('a:L2_')), JSON.stringify(stepOver));
  }
  const named = decideRouting(
    compRoute([step({ dataClass: 'L2', destination: 'peer' })],
      { dataClass: 'L2', ...consent }), peerOpts);
  assert.deepEqual(named.shareErrors, [
    'a:L2_ITEM_CONSENT_REQUIRED',
    'a:L2_NORMALIZED_ITEM_REQUIRED',
    'a:L2_FREE_TEXT_DENIED',
  ]);
  // The step's own consent still routes. E-3 (Perplexity v11): a
  // local L2 step needs its OWN trio too (unified with top-level
  // F-01 and the S3 gate); parent consent is not borrowed locally.
  assert.equal(decideRouting(
    compRoute([step({ dataClass: 'L2', destination: 'peer', ...consent })],
      { dataClass: 'L2', ...consent }), peerOpts).status, 'routed');
  assert.equal(decideRouting(
    compRoute([step({ dataClass: 'L2', destination: 'local' })],
      { dataClass: 'L2', ...consent })).status, 'blocked');
  assert.equal(decideRouting(
    compRoute([step({ dataClass: 'L2', destination: 'local', ...consent })],
      { dataClass: 'L2', ...consent })).status, 'routed');
  // Secret flag is the step's own too (borrowable before when the
  // step omitted destination and defaulted to peer).
  const secretBorrow = step({ dataClass: 'L2', ...consent });
  delete secretBorrow.containsSecretValue;
  const sd = decideRouting(compRoute([secretBorrow], { dataClass: 'L2', ...consent }));
  assert.equal(sd.status, 'blocked');
  assert.ok(sd.shareErrors.includes('a:SECRET_FLAG_REQUIRED'));
  // Model-inference step: parent item consent does not substitute,
  // even with the step's own modelSendConsent/zdrRoute and approval.
  const modelStep = (over = {}) => step({
    dataClass: 'L2', destination: 'model-inference',
    modelSendConsent: true, zdrRoute: true,
    payloadHash: HASH, approval: { approvalId: 'appr-1' }, ...over,
  });
  const modelOpts = trustedSteps(
    { 'appr-1': approval({ operationType: 'model-inference' }) },
    { a: { operationType: 'model-inference', targetHash: HASH } },
  );
  const md = decideRouting(
    compRoute([modelStep()], { dataClass: 'L2', ...consent }), modelOpts);
  assert.equal(md.status, 'blocked');
  assert.ok(md.shareErrors.includes('a:L2_ITEM_CONSENT_REQUIRED'));
  assert.equal(decideRouting(
    compRoute([modelStep(consent)], { dataClass: 'L2', ...consent }),
    modelOpts).status, 'routed');
});

test('regression L-1/F-3: runner resolves from script location, requires every expected file', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, copyFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  // Locate the real runner (repo layout <root>/scripts, or isolated copy).
  let runnerSrc = null;
  for (let dir = here, i = 0; i < 6; i++, dir = join(dir, '..')) {
    const candidate = join(dir, 'scripts', 'run-common-core-tests.mjs');
    if (existsSync(candidate)) { runnerSrc = candidate; break; }
  }
  assert.ok(runnerSrc, 'run-common-core-tests.mjs not found above test dir');
  const EXPECTED = [
    's1-core-contract/test/core-contract.node-check.mjs',
    's2-capability-ledger/test/capability-ledger.node-check.mjs',
    's3-core-hardening/test/approval-signature.node-check.mjs',
    's3-core-hardening/test/chatgpt-v9-regression.node-check.mjs',
    's3-core-hardening/test/claude-v8-regression.node-check.mjs',
    's3-core-hardening/test/claude-v9-regression.node-check.mjs',
    's3-core-hardening/test/claude-v10-regression.node-check.mjs',
    's3-core-hardening/test/cross-product-differential.node-check.mjs',
    's3-core-hardening/test/inspection-gaps.node-check.mjs',
    's3-core-hardening/test/ledger-chain.node-check.mjs',
    's3-core-hardening/test/property.node-check.mjs',
    's3-core-hardening/test/perplexity-v8-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v9-regressions.node-check.mjs',
    's3-core-hardening/test/gate-v11.node-check.mjs',
    's3-core-hardening/test/v11-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v12-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v13-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v14-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v15-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v16-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v17-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v18-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v19-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v20-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v21-regressions.node-check.mjs',
    's3-core-hardening/test/holdout-20270101-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v23-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v24-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v25-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v26-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v27-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v28-regressions.node-check.mjs',
    's3-core-hardening/test/perplexity-v29-regressions.node-check.mjs',
  ];
  // v8 H3: the runner also enforces a per-file minimum test count,
  // so each staged dummy carries enough tests to clear every minimum.
  const dummy = "import { test } from 'node:test';\n"
    + Array.from({ length: 70 }, (_, i) => `test('dummy ${i}', () => {});`).join('\n') + '\n';
  // Stage a fake repo: scripts/runner + modules/common-core/<expected>.
  // Run it from an unrelated cwd: script-relative resolution must
  // still find the modules (F-3; cwd-relative used to FAIL/SKIP).
  const stage = (setup) => {
    const dir = mkdtempSync(join(tmpdir(), 'common-core-runner-'));
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    copyFileSync(runnerSrc, join(dir, 'scripts', 'run-common-core-tests.mjs'));
    copyFileSync(join(runnerSrc, '..', 'pin-env.mjs'),
      join(dir, 'scripts', 'pin-env.mjs')); // v25: shared env pinning
    setup(dir);
    // The staged runner is an independent process: clear the outer
    // test-runner context, or its inner `node --test` runs are
    // skipped as recursive and report no counts (v8 runner parses
    // per-file summaries, so a skipped inner run must not pass).
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath,
      [join(dir, 'scripts', 'run-common-core-tests.mjs')],
      { cwd: tmpdir(), encoding: 'utf8', env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const addFiles = (dir, files) => {
    for (const f of files) {
      const full = join(dir, 'modules', 'common-core', f);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, dummy);
    }
  };
  // Modules absent entirely: FAIL, never SKIP exit 0.
  const absent = stage(() => {});
  assert.equal(absent.status, 1);
  assert.match(absent.out, /FAIL: modules\/common-core absent/);
  // One expected file deleted (suite would silently shrink): FAIL by name.
  const shrunk = stage((d) => addFiles(d, EXPECTED.slice(0, -1)));
  assert.equal(shrunk.status, 1);
  assert.match(shrunk.out, /perplexity-v29-regressions\.node-check\.mjs/); // last EXPECTED entry (367 form, v29)
  // Empty modules dir: every expected file named.
  const empty = stage((d) => mkdirSync(join(d, 'modules', 'common-core'), { recursive: true }));
  assert.equal(empty.status, 1);
  assert.match(empty.out, /core-contract\.node-check\.mjs/);
  // All expected files present, run from foreign cwd: runs all 20
  // (cross-product at v7; Claude v8 and Perplexity v8 regression
  // files added at v8 integration; ChatGPT v9, Claude v9 and
  // Perplexity v9 at v9 integration).
  const full = stage((d) => addFiles(d, EXPECTED));
  assert.equal(full.status, 0, full.out);
  assert.match(full.out, /running 33 test file\(s\)/);
});

test('regression F-1 (Claude v6): destination-omitted external STRICT cannot skip send checks', () => {
  for (const type of ['production-publish', 'external-send', 'billing',
    'external-connection', 'software-update', 'production-rollback',
    'permission-change', 'merge-outside-conditional-approval']) {
    const consumed = [];
    const d = decideRoutingRaw(route({
      irreversible: true, sanitized: undefined, containsSecretValue: undefined,
      approval: { approvalId: 'appr-1' },
    }), {
      now: NOW,
      describeOperation: () => ({ operationType: type, targetHash: HASH }),
      resolveApproval: () => approval({ operationType: type }),
      consumeApproval: (id) => { consumed.push(id); return true; },
    });
    assert.equal(d.status, 'blocked', type);
    assert.ok(d.shareErrors.includes('SECRET_FLAG_REQUIRED'), `${type}: ${d.shareErrors}`);
    assert.ok(d.shareErrors.includes('L1_SANITIZED_REQUIRED'), `${type}: ${d.shareErrors}`);
    assert.deepEqual(consumed, [], `${type}: approval must not be consumed`);
  }
  // Declaring secret flag + sanitized (still no destination) routes
  // with the bound approval: the fix targets omission, not the type.
  const okRoute = decideRoutingRaw(route({
    irreversible: true, approval: { approvalId: 'appr-1' },
  }), {
    now: NOW, audience: 'ORIGIN',
    describeOperation: () => ({ operationType: 'production-publish', targetHash: HASH }),
    resolveApproval: () => approval(),
  });
  assert.equal(okRoute.status, 'routed');
  // Step level too: composite external-effect step without flags blocks.
  const comp = decideRouting(compRoute([step({
    irreversible: true, sanitized: undefined, containsSecretValue: undefined,
    approval: { approvalId: 'appr-1' },
  })]), trustedSteps({ 'appr-1': approval() },
    { a: { operationType: 'production-publish', targetHash: HASH } }));
  assert.equal(comp.status, 'blocked');
});

test('regression F-6/F-9 (Claude v6): unknown requiresApproval; non-STRICT destination mismatch', () => {
  const unknown = decideRouting(route({
    artifactKind: 'unknown', irreversible: true, approval: { approvalId: 'appr-1' },
  }), trusted(approval({ operationType: 'data-delete' }), 'data-delete'));
  assert.equal(unknown.status, 'routed');
  assert.equal(unknown.requiresApproval, true);
  for (const [type, destination] of [['local-read', 'peer'], ['local-write', 'peer'],
    ['peer-share', 'local'], ['local-read', 'external'], ['peer-share', 'external']]) {
    for (const dataClass of ['L0', 'L1', 'L2']) {
      const d = decideRoutingRaw(route({
        dataClass, destination,
        itemConsent: true, normalized: true, containsFreeText: false,
      }), { now: NOW, describeOperation: () => ({ operationType: type, targetHash: HASH }) });
      assert.equal(d.status, 'blocked', `${type}->${destination} ${dataClass}`);
      assert.ok(d.shareErrors.includes('OPERATION_DESTINATION_MISMATCH'),
        `${type}->${destination}: ${d.shareErrors}`);
    }
  }
});

test('regression F-8 (Claude v6): deep nesting blocks with INPUT_TOO_DEEP, never throws', () => {
  let deep = { leaf: 1 };
  for (let i = 0; i < 20000; i += 1) deep = { a: deep };
  const d = decideRoutingRaw(route({ junk: deep }),
    { now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: HASH }) });
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.includes('INPUT_TOO_DEEP'));
  // Deep nesting inside a known field is also refused, not routed.
  const d2 = decideRoutingRaw(route({ approval: { approvalId: deep } }),
    { now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: HASH }) });
  assert.equal(d2.status, 'blocked');
  assert.equal(validateShareRequest({
    dataClass: 'L0', destination: 'peer', containsSecretValue: false, costUsd: 0, junk: deep,
  }).ok, false);
  assert.equal(validateApproval({ ...approval(), junk: deep },
    { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' }).ok, false);
});

test('regression D1/D3 (Claude v7): destination omission never downgrades the fixed destination', () => {
  const consent = { itemConsent: true, normalized: true, containsFreeText: false };
  // D1 top: L2 model-inference, destination omitted, no model
  // consent / ZDR / payload hash -> blocked, approval not consumed.
  const consumed = [];
  const d1 = decideRoutingRaw(route({
    dataClass: 'L2', irreversible: true, payloadHash: undefined,
    ...consent, approval: { approvalId: 'appr-1' },
  }), {
    now: NOW,
    describeOperation: () => ({ operationType: 'model-inference', targetHash: HASH }),
    resolveApproval: () => approval({ operationType: 'model-inference' }),
    consumeApproval: (id) => { consumed.push(id); return true; },
  });
  assert.equal(d1.status, 'blocked');
  // Integration: Perplexity D3 makes the missing payload binding a
  // structural block by name, returned before the share inspection
  // enumerates the consent codes. With the payload bound, the same
  // omission surfaces the model-consent codes (Claude D1).
  assert.ok(d1.shareErrors.includes('PAYLOAD_HASH_REQUIRED'), `${d1.shareErrors}`);
  assert.deepEqual(consumed, []);
  const d1b = decideRoutingRaw(route({
    dataClass: 'L2', irreversible: true, ...consent,
    approval: { approvalId: 'appr-1' },
  }), {
    now: NOW,
    describeOperation: () => ({ operationType: 'model-inference', targetHash: HASH }),
    resolveApproval: () => approval({ operationType: 'model-inference' }),
  });
  assert.equal(d1b.status, 'blocked');
  for (const code of ['L2_MODEL_SEND_CONSENT_REQUIRED', 'L2_ZDR_ROUTE_REQUIRED']) {
    assert.ok(d1b.shareErrors.includes(code), `${code}: ${d1b.shareErrors}`);
  }
  // Fully consented destination-omitted model inference still routes.
  const d1ok = decideRoutingRaw(route({
    dataClass: 'L2', irreversible: true, ...consent,
    modelSendConsent: true, zdrRoute: true, approval: { approvalId: 'appr-1' },
  }), {
    now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN', // F-3 v9
    describeOperation: () => ({ operationType: 'model-inference', targetHash: HASH }),
    resolveApproval: () => approval({ operationType: 'model-inference' }),
  });
  assert.equal(d1ok.status, 'routed');
  // D1 step: composite L2 model-inference step, destination omitted.
  const d1s = decideRoutingRaw(compRoute([step({
    dataClass: 'L2', irreversible: true, payloadHash: undefined,
    ...consent, approval: { approvalId: 'appr-1' },
  })], { dataClass: 'L2', ...consent }), {
    now: NOW,
    describeOperation: (scope) => (scope === 'step'
      ? { operationType: 'model-inference', targetHash: HASH }
      : { operationType: 'local-read', targetHash: HASH }),
    resolveApproval: () => approval({ operationType: 'model-inference' }),
  });
  assert.equal(d1s.status, 'blocked');
  // Structural payload-binding block (Perplexity D3) precedes the
  // step share inspection, as at the top level.
  assert.ok(d1s.shareErrors.some((e) => e.includes('PAYLOAD_HASH_REQUIRED')),
    `${d1s.shareErrors}`);
  // D3 top + step: L3 peer-share with destination omitted is a send,
  // never local-only.
  const d3 = decideRoutingRaw(route({ dataClass: 'L3' }), {
    now: NOW,
    describeOperation: () => ({ operationType: 'peer-share', targetHash: HASH }),
  });
  assert.equal(d3.status, 'blocked');
  assert.ok(d3.shareErrors.includes('SEND_DENIED_ON_CONFIRMED'));
  const d3s = decideRoutingRaw(compRoute([step({})], { dataClass: 'L3' }), {
    now: NOW,
    describeOperation: (scope) => (scope === 'step'
      ? { operationType: 'peer-share', targetHash: HASH }
      : { operationType: 'local-read', targetHash: HASH }),
  });
  assert.equal(d3s.status, 'blocked');
  assert.ok(d3s.shareErrors.some((e) => e.includes('SEND_DENIED_ON_CONFIRMED')));
  // L3 local work with destination omitted stays local-only.
  const l3local = decideRoutingRaw(route({ dataClass: 'L3' }), {
    now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN',
    describeOperation: () => ({ operationType: 'local-read', targetHash: HASH }),
  });
  assert.equal(l3local.status, 'local-only');
});

test('regression D2/D6 (Claude v7): getters and hostile inputs refuse, never throw or split', () => {
  const thrower = {};
  Object.defineProperty(thrower, 'dataClass', {
    enumerable: true, get() { throw new Error('boom'); },
  });
  assert.equal(validateShareRequest(thrower).ok, false);
  assert.equal(decideRoutingRaw(thrower, { now: NOW }).status, 'blocked');
  assert.equal(validateApproval(thrower, { now: NOW }).ok, false);
  // Non-plain nested approval object: getters must not stay live.
  const proto = {};
  let reads = 0;
  Object.defineProperty(proto, 'approvalId', {
    get() { reads += 1; return reads <= 2 ? 'appr-1' : 'other'; },
  });
  const d = decideRoutingRaw(route({
    irreversible: true, approval: Object.create(proto),
  }), {
    now: NOW,
    describeOperation: () => ({ operationType: 'production-publish', targetHash: HASH }),
    resolveApproval: () => approval(),
    consumeApproval: () => true,
  });
  assert.equal(d.status, 'blocked');
  // Throwing trusted-opts getter: blocked, not an exception.
  const badOpts = {};
  Object.defineProperty(badOpts, 'now', { get() { throw new Error('boom'); } });
  assert.equal(decideRoutingRaw(route(), badOpts).status, 'blocked');
});

test('regression D1 (Perplexity v7): omitted step destination = binding fixed destination, else local', () => {
  // Top L1 + single L2 step, destination omitted, local-read binding:
  // omission derives local (not peer). E-3 (Perplexity v11): local L2
  // still needs the step's own consent trio, as top-level/S3 do.
  const local = decideRouting(compRoute(
    [step({ artifactKind: 'knowledge', dataClass: 'L2' })], { dataClass: 'L1' }));
  assert.equal(local.status, 'blocked');
  assert.ok(local.shareErrors.some((e) => e.includes('L2_ITEM_CONSENT_REQUIRED')));
  const localConsented = decideRouting(compRoute(
    [step({ artifactKind: 'knowledge', dataClass: 'L2', itemConsent: true,
      normalized: true, containsFreeText: false })], { dataClass: 'L1' }));
  assert.equal(localConsented.status, 'routed');
  // Explicit peer share without consent stays blocked.
  const peer = decideRouting(compRoute(
    [step({ artifactKind: 'knowledge', dataClass: 'L2', destination: 'peer' })],
    { dataClass: 'L1' }),
  { describeOperation: (scope) => (scope === 'step'
    ? { operationType: 'peer-share', targetHash: HASH }
    : { operationType: 'local-read', targetHash: HASH }) });
  assert.equal(peer.status, 'blocked');
  // Omission never downgrades a binding-fixed remote step to local:
  // model-inference step without model consent / payload hash blocks.
  const model = decideRouting(compRoute(
    [step({ dataClass: 'L2', itemConsent: true, normalized: true, containsFreeText: false })],
    { dataClass: 'L1' }),
  { describeOperation: (scope) => (scope === 'step'
    ? { operationType: 'model-inference', targetHash: HASH }
    : { operationType: 'local-read', targetHash: HASH }) });
  assert.equal(model.status, 'blocked');
});

test('regression D3 (Perplexity v7): omitted-destination external STRICT binds payloadHash', () => {
  const opts = {
    resolveApproval: () => approval(),
    describeOperation: () => ({ operationType: 'production-publish', targetHash: HASH }),
  };
  const base = { irreversible: true, payloadHash: undefined, approval: { approvalId: 'appr-1' } };
  const noHash = decideRouting(route(base), opts);
  assert.equal(noHash.status, 'blocked');
  assert.ok(noHash.shareErrors.includes('PAYLOAD_HASH_REQUIRED'));
  const mismatch = decideRouting(route({ ...base, payloadHash: 'b'.repeat(64) }), opts);
  assert.equal(mismatch.status, 'blocked');
  assert.ok(mismatch.shareErrors.includes('PAYLOAD_HASH_MISMATCH'));
  assert.equal(decideRouting(route({ ...base, payloadHash: HASH }), opts).status, 'routed');
});

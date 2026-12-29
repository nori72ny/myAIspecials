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
  decideRouting,
  validateRoutingDecision,
} from '../src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const NOW = '2026-12-28T00:00:00.000Z';
const HASH = 'a'.repeat(64);

const approval = (over = {}) => ({
  approvalId: 'appr-1',
  operationType: 'production-publish',
  operationCount: 1,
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
  evidenceRef: 'evidence-1',
  ...over,
});
const route = (over = {}) => ({
  requestId: 'req-1',
  artifactKind: 'execution',
  dataClass: 'L1',
  costUsd: 0,
  irreversible: false,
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
  assert.equal(validateShareRequest({ dataClass: 'L0', destination: 'peer' }).ok, true);
  assert.equal(validateShareRequest({ dataClass: 'L1', destination: 'peer' }).ok, true);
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
  const good = { dataClass: 'L2', destination: 'peer', itemConsent: true, normalized: true, containsFreeText: false };
  assert.equal(validateShareRequest(good).ok, true);
  assert.equal(validateShareRequest({ ...good, itemConsent: false }).ok, false);
  assert.equal(validateShareRequest({ ...good, normalized: false }).ok, false);
  assert.equal(validateShareRequest({ ...good, containsFreeText: true }).ok, false);
  assert.equal(validateShareRequest({ dataClass: 'L2', destination: 'external' }).ok, false);
  const model = { dataClass: 'L2', destination: 'model-inference', modelSendConsent: true, zdrRoute: true };
  assert.equal(validateShareRequest(model).ok, true);
  assert.equal(validateShareRequest({ ...model, zdrRoute: false }).ok, false);
  assert.equal(validateShareRequest({ ...model, modelSendConsent: false }).ok, false);
});

test('approval: valid STRICT approval passes', () => {
  assert.equal(validateApproval(approval(), { now: NOW, expectedOperationType: 'production-publish', expectedTargetHash: `sha256:${HASH}` }).ok, true);
});

test('approval: expiry boundary, consumed, future issue denied', () => {
  assert.equal(validateApproval(approval({ expiresAt: NOW }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ expiresAt: '2026-12-28T00:00:00.001Z' }), { now: NOW }).ok, true);
  assert.equal(validateApproval(approval({ consumedAt: '2026-12-27T23:30:00.000Z' }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ issuedAt: '2026-12-28T00:00:01.000Z' }), { now: NOW }).ok, false);
});

test('approval: hash binding, one operation, status, non-zero cost denied', () => {
  assert.equal(validateApproval(approval(), { now: NOW, expectedTargetHash: 'b'.repeat(64) }).ok, false);
  assert.equal(validateApproval(approval({ targetHash: 'xyz' }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ operationCount: 2 }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ status: 'pending' }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ costUsd: 0.01 }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ costUsd: null }), { now: NOW }).ok, false);
  assert.equal(validateApproval(approval({ operationType: 'unknown-op' }), { now: NOW }).ok, false);
  assert.equal(validateApproval(null, { now: NOW }).ok, false);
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
  const rec = { capabilityId: 'cap-1', owner: 'ORIGIN', measuredValue: 9.2, allAxesMin: 9.0, unit: 'score10', numerator: 17, denominator: 17, evidenceStage: 'EXECUTED', measuredAt: NOW };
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
  assert.equal(decideRouting(route({ dataClass: 'L4' })).status, 'local-only');
  assert.equal(decideRouting(route({ dataClass: 'L9' })).status, 'local-only');
});

test('routing R2: irreversible needs valid approval', () => {
  const noApproval = decideRouting(route({ irreversible: true }));
  assert.equal(noApproval.status, 'approval-required');
  assert.equal(noApproval.requiresApproval, true);
  const expired = decideRouting(route({ irreversible: true, approval: approval({ expiresAt: NOW }) }));
  assert.equal(expired.status, 'approval-required');
  assert.ok(expired.approvalErrors.includes('APPROVAL_EXPIRED'));
  const approved = decideRouting(route({
    irreversible: true,
    approval: approval(),
    expectedOperationType: 'production-publish',
    expectedTargetHash: HASH,
  }));
  assert.equal(approved.status, 'routed');
  assert.equal(approved.lead, 'ORIGIN');
});

test('routing R4: composite decomposes, coordinator is final-artifact side', () => {
  const d = decideRouting(route({
    artifactKind: 'composite',
    finalArtifactKind: 'knowledge',
    steps: [
      { stepId: 's1', artifactKind: 'knowledge' },
      { stepId: 's2', artifactKind: 'execution' },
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
  const d = decideRouting(route({
    capability: {
      ORIGIN: snap({ allAxesMin: 8.9, evidenceRef: 'origin-ev' }),
      SOLA: snap({ allAxesMin: 9.0, evidenceRef: 'sola-ev' }),
    },
  }));
  assert.equal(d.lead, 'SOLA');
  assert.equal(d.reasonCode, 'CAPABILITY_OVERRIDE');
  assert.deepEqual(d.capabilityEvidenceRefs, ['origin-ev', 'sola-ev']);
  // Default lead exactly at threshold: no override.
  const noOverride = decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 9.0 }), SOLA: snap({ allAxesMin: 10 }) },
  }));
  assert.equal(noOverride.lead, 'ORIGIN');
  // Peer below threshold: no override.
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0 }), SOLA: snap({ allAxesMin: 8.9 }) },
  })).lead, 'ORIGIN');
});

test('routing R5 boundaries: stale, small denominator, UNVERIFIED, future', () => {
  const base = { ORIGIN: snap({ allAxesMin: 8.0 }), SOLA: snap({ allAxesMin: 9.5 }) };
  // Exactly 30 days old is fresh.
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0, measuredAt: '2026-11-28T00:00:00.000Z' }), SOLA: base.SOLA },
  })).lead, 'SOLA');
  // 30 days + 1ms is stale.
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0, measuredAt: '2026-11-27T23:59:59.999Z' }), SOLA: base.SOLA },
  })).lead, 'ORIGIN');
  // Denominator exactly at minimum is sufficient; below is not.
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0, denominator: 10 }), SOLA: snap({ allAxesMin: 9.5, denominator: 10 }) },
  })).lead, 'SOLA');
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0, denominator: 9 }), SOLA: base.SOLA },
  })).lead, 'ORIGIN');
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0, evidenceStage: 'UNVERIFIED' }), SOLA: base.SOLA },
  })).lead, 'ORIGIN');
  assert.equal(decideRouting(route({
    capability: { ORIGIN: snap({ allAxesMin: 8.0, measuredAt: '2026-12-29T00:00:00.000Z' }), SOLA: base.SOLA },
  })).lead, 'ORIGIN');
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

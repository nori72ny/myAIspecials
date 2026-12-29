// S2 capability ledger tests. Node standard library only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCapabilityRecord } from '../../s1-core-contract/src/validator.mjs';
import {
  loadLedger, validateLedger, summarizeLedger, freshnessReport,
  snapshotFromRecord, findRecord, runShadowRouting,
} from '../src/ledger.mjs';

const ledger = loadLedger();
const clone = () => JSON.parse(JSON.stringify(ledger));

test('ledger validates with S1 validator + ledger honesty rules', () => {
  const v = validateLedger(ledger);
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
});

test('every record individually passes S1 validateCapabilityRecord', () => {
  for (const record of ledger.records) {
    const v = validateCapabilityRecord(record, { now: ledger.asOf });
    assert.equal(v.ok, true, `${record.recordId}: ${v.errors.join(',')}`);
  }
});

test('record count and evidence-stage breakdown are honest (no external pass)', () => {
  const s = summarizeLedger(ledger);
  assert.equal(s.total, 22);
  assert.deepEqual(s.byOwner, { ORIGIN: 11, SOLA: 8, shared: 3 });
  assert.equal(s.byStage['INDEPENDENTLY-PASSED'], 0);
  assert.equal(s.independentlyPassed, 0);
  assert.equal(s.allAxesMinAtLeast9, 0);
  assert.ok(s.unverified >= 1, 'unmeasured capabilities must stay UNVERIFIED');
  // All six S1 stages are represented except INDEPENDENTLY-PASSED.
  for (const stage of ['UNVERIFIED', 'TEST-COVERED', 'EXECUTED', 'PRODUCTION-VERIFIED']) {
    assert.ok(s.byStage[stage] > 0, stage);
  }
});

test('every record cites a source and defines its denominator', () => {
  for (const record of ledger.records) {
    assert.ok(record.sourceRefs.length >= 1, record.recordId);
    assert.ok(record.metricDefinition.length > 0, record.recordId);
    assert.ok(Number.isFinite(Date.parse(record.measuredAt)), record.recordId);
    assert.ok(Date.parse(record.measuredAt) <= Date.parse(ledger.asOf), record.recordId);
  }
});

test('UNVERIFIED records are markers/estimates, never passed, never allAxesMin', () => {
  for (const record of ledger.records.filter((r) => r.evidenceStage === 'UNVERIFIED')) {
    assert.equal(record.passed, false, record.recordId);
    assert.equal(record.allAxesMin, undefined, record.recordId);
    assert.ok(
      ['unverified-marker-not-a-measurement', 'estimate-not-a-measurement'].includes(record.valueSemantics),
      record.recordId,
    );
  }
});

test('key measured values match their sources (no inflation)', () => {
  const get = (id) => findRecord(ledger, id);
  assert.deepEqual(
    [get('origin-code-production-47-20261228').numerator, get('origin-code-production-47-20261228').denominator],
    [37, 47],
  );
  assert.equal(get('origin-code-external-pr1969-20261229').measuredValue, 4.5);
  assert.deepEqual(
    [get('origin-image-additional24-20261228').numerator, get('origin-image-additional24-20261228').denominator],
    [3, 24],
  );
  const auth = get('origin-auth-external-pr1922-20261229');
  assert.equal(auth.measuredValue, 9.28);
  assert.equal(auth.allAxesMin, 8.9);
  assert.equal(auth.passed, false);
  assert.deepEqual(
    [get('origin-interop-session-20261225').numerator, get('origin-interop-session-20261225').denominator],
    [0, 2],
  );
  assert.deepEqual(
    [get('sola-answer-production-121-20261228').numerator, get('sola-answer-production-121-20261228').denominator],
    [149, 154],
  );
  assert.equal(get('sola-external-round23-20261228').measuredValue, 7.8);
  assert.deepEqual(
    [get('shared-self-update-effectiveness-20261229').numerator, get('shared-self-update-effectiveness-20261229').denominator],
    [0, 29],
  );
  assert.deepEqual(
    [get('shared-external-audit7-20261228').numerator, get('shared-external-audit7-20261228').denominator],
    [0, 7],
  );
});

test('freshness: all records within 30 days at asOf, oldest is the 2026-12-06 guard record', () => {
  const report = freshnessReport(ledger);
  assert.equal(report.length, ledger.records.length);
  assert.ok(report.every((f) => f.fresh), JSON.stringify(report.filter((f) => !f.fresh)));
  const oldest = [...report].sort((a, b) => b.ageDays - a.ageDays)[0];
  assert.equal(oldest.recordId, 'sola-privacy-guard-20261206');
  // measuredAt is date-only (parsed as UTC midnight), asOf is +09:00,
  // so the floored age is 23 days for a 2026-12-06 measurement.
  assert.equal(oldest.ageDays, 23);
});

test('tampered records are rejected', () => {
  const cases = [
    (l) => { l.records[0].passed = true; }, // UNVERIFIED cannot pass
    (l) => { l.records[0].sourceRefs = []; }, // source required
    (l) => { l.records[1].numerator = 99; }, // numerator > denominator
    (l) => { l.records[1].measuredAt = '2027-01-01'; }, // future measurement
    (l) => { l.records[2].evidenceStage = 'INDEPENDENTLY-PASSED'; }, // no allAxesMin>=9 / not passed
    (l) => { l.records[3].recordId = l.records[2].recordId; }, // duplicate id
    (l) => { l.records[0].allAxesMin = 9.5; }, // UNVERIFIED claiming all-axes min
    (l) => { delete l.records[1].productionRef; }, // PRODUCTION-VERIFIED needs productionRef
  ];
  for (const mutate of cases) {
    const tampered = clone();
    mutate(tampered);
    assert.equal(validateLedger(tampered).ok, false);
  }
});

test('snapshot conversion never invents allAxesMin', () => {
  const code = snapshotFromRecord(findRecord(ledger, 'origin-code-external-pr1969-20261229'));
  assert.equal('allAxesMin' in code, false);
  const auth = snapshotFromRecord(findRecord(ledger, 'origin-auth-external-pr1922-20261229'));
  assert.equal(auth.allAxesMin, 8.9);
  assert.equal(auth.evidenceRef, 'capability-ledger:origin-auth-external-pr1922-20261229');
});

test('shadow routing: 10 representative requests, all valid and deterministic', () => {
  const shadow = runShadowRouting(ledger);
  assert.equal(shadow.length, 10);
  for (const s of shadow) {
    assert.equal(s.validationOk, true, `${s.id}: ${s.validationErrors.join(',')}`);
    assert.equal(s.deterministic, true, s.id);
    assert.ok(s.decision.reasonCode, s.id);
    assert.ok(s.decision.ruleId, s.id);
  }
  const byId = Object.fromEntries(shadow.map((s) => [s.id, s.decision]));
  assert.equal(byId['shadow-01-code-fix'].lead, 'ORIGIN');
  assert.equal(byId['shadow-01-code-fix'].reasonCode, 'ARTIFACT_EXECUTION');
  assert.equal(byId['shadow-02-market-analysis'].lead, 'SOLA');
  assert.equal(byId['shadow-02-market-analysis'].reasonCode, 'ARTIFACT_KNOWLEDGE');
  assert.equal(byId['shadow-03-composite-final-execution'].coordinator, 'ORIGIN');
  assert.deepEqual(byId['shadow-03-composite-final-execution'].stepLeads, [
    { stepId: 'research', lead: 'SOLA' },
    { stepId: 'implement', lead: 'ORIGIN' },
  ]);
  assert.equal(byId['shadow-04-composite-final-knowledge'].coordinator, 'SOLA');
  assert.equal(byId['shadow-05-unknown-kind'].lead, 'ORIGIN');
  assert.equal(byId['shadow-05-unknown-kind'].reasonCode, 'ROUTING_DEFAULT');
  assert.equal(byId['shadow-06-cost-unknown'].status, 'blocked');
  assert.equal(byId['shadow-06-cost-unknown'].reasonCode, 'COST_NONZERO_OR_UNKNOWN');
  assert.equal(byId['shadow-07-confirmed-personal'].status, 'local-only');
  assert.equal(byId['shadow-07-confirmed-personal'].interopAllowed, false);
  assert.equal(byId['shadow-08-irreversible-no-approval'].status, 'approval-required');
  assert.equal(byId['shadow-08-irreversible-no-approval'].requiresApproval, true);
  // No capability override may fire: nobody has allAxesMin>=9.0 with
  // denominator>=10 and fresh non-UNVERIFIED evidence.
  assert.equal(byId['shadow-09-override-attempt-auth-vs-sola'].lead, 'ORIGIN');
  assert.notEqual(byId['shadow-09-override-attempt-auth-vs-sola'].reasonCode, 'CAPABILITY_OVERRIDE');
  assert.equal(byId['shadow-10-image-generation'].lead, 'ORIGIN');
  assert.ok(shadow.every((s) => s.decision.reasonCode !== 'CAPABILITY_OVERRIDE'));
});

test('regression: estimates, markers and counts cannot be relabelled', () => {
  for (const mutate of [
    (l) => Object.assign(findRecord(l, 'origin-overall-world-level-20261229'), { evidenceStage: 'PRODUCTION-VERIFIED', passed: true, productionRef: 'x' }),
    (l) => Object.assign(findRecord(l, 'origin-voice-20261229'), { evidenceStage: 'TEST-COVERED', passed: true }),
    (l) => { findRecord(l, 'origin-code-production-47-20261228').measuredValue = 47; },
  ]) { const l = clone(); mutate(l); assert.equal(validateLedger(l).ok, false); }
});

test('regression: freshness is exact (30d+1ms and 30d23h are stale, expiresAt honoured)', () => {
  const l = clone();
  const rec = l.records[0];
  rec.measuredAt = '2026-11-28T00:00:00.000Z';
  delete rec.expiresAt;
  const at = (now) => freshnessReport(l, now).find((f) => f.recordId === rec.recordId);
  assert.equal(at('2026-12-28T00:00:00.000Z').fresh, true); // exactly 30 days
  assert.equal(at('2026-12-28T00:00:00.001Z').fresh, false);
  assert.equal(at('2026-12-28T23:00:00.000Z').fresh, false); // 30d23h
  rec.expiresAt = '2026-12-20T00:00:00.000Z';
  assert.equal(at('2026-12-19T00:00:00.000Z').fresh, true);
  assert.equal(at('2026-12-20T00:00:00.000Z').fresh, false);
  rec.expiresAt = 'not-a-date';
  assert.equal(at('2026-12-19T00:00:00.000Z').fresh, false);
});

test('regression: passed cannot be flipped on a partial count or sub-9 external score', () => {
  for (const mutate of [
    (l) => { findRecord(l, 'origin-code-production-47-20261228').passed = true; }, // 37/47
    (l) => { findRecord(l, 'sola-answer-production-121-20261228').passed = true; }, // 149/154
    (l) => { findRecord(l, 'origin-code-external-pr1969-20261229').passed = true; }, // 4.5/10
    (l) => { findRecord(l, 'origin-auth-external-pr1922-20261229').passed = true; }, // allAxesMin 8.9
  ]) { const l = clone(); mutate(l); assert.equal(validateLedger(l).ok, false); }
  // Snapshot carries passed through (R5 requires passed=true).
  assert.equal(snapshotFromRecord(findRecord(ledger, 'origin-chat-free-route-20261229')).passed, true);
  assert.equal(snapshotFromRecord(findRecord(ledger, 'origin-code-production-47-20261228')).passed, false);
});

// S2 capability ledger tests. Node standard library only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCapabilityRecord } from '../../s1-core-contract/src/validator.mjs';
import {
  loadLedger, validateLedger, ledgerDigest, summarizeLedger, freshnessReport,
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
  // measuredAt is date-only (parsed as UTC midnight), asOf is
  // 2026-12-30T16:34+09:00, so the floored age is 24 days for a
  // 2026-12-06 measurement.
  assert.equal(oldest.ageDays, 24);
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

// PR #17 external re-inspection probe L1-L5 as assert-backed regressions.
test('regression N-08: external-score consistency (L3/L4) rejected without any pin', () => {
  for (const mutate of [
    (l) => Object.assign(findRecord(l, 'origin-code-external-pr1969-20261229'), { allAxesMin: 9.5, passed: true }),
    (l) => Object.assign(findRecord(l, 'origin-code-external-pr1969-20261229'), {
      evidenceStage: 'INDEPENDENTLY-PASSED', allAxesMin: 9.5, passed: true, creatorId: 'me', evaluatorId: 'me2',
    }),
    (l) => Object.assign(findRecord(l, 'origin-auth-external-pr1922-20261229'), { allAxesMin: 9.5, passed: true }), // min > score 9.28
  ]) { const l = clone(); mutate(l); assert.equal(validateLedger(l).ok, false); }
});

test('regression N-08: consistent rewrites (L1/L2/L5) detected only with a pinned digest/record set', () => {
  const digest = ledgerDigest(ledger);
  const ids = ledger.records.map((r) => r.recordId);
  assert.equal(ledgerDigest(clone()), digest); // deterministic
  assert.equal(validateLedger(clone(), { expectedDigest: digest, expectedRecordIds: ids }).ok, true);
  const rewrites = [
    (l) => Object.assign(findRecord(l, 'origin-code-production-47-20261228'), { numerator: 47, measuredValue: 47, passed: true }), // L1
    (l) => Object.assign(findRecord(l, 'origin-overall-world-level-20261229'), { valueSemantics: 'measured-count', evidenceStage: 'PRODUCTION-VERIFIED', productionRef: 'x' }), // L2
    (l) => { l.records = l.records.filter((r) => !r.recordId.startsWith('shared-self')); }, // L5 delete 0/29
    (l) => Object.assign(findRecord(l, 'origin-code-external-pr1969-20261229'), {
      measuredValue: 9.5, allAxesMin: 9.5, passed: true, evidenceStage: 'INDEPENDENTLY-PASSED', creatorId: 'me', evaluatorId: 'me2',
    }), // fully consistent forgery
  ];
  for (const mutate of rewrites) {
    const l = clone(); mutate(l);
    // Known gap, characterized: without an external anchor these pass
    // internal consistency. The pin must come from a reviewed commit /
    // signed manifest; wiring that anchor is a residual task (N-08).
    assert.equal(validateLedger(l).ok, true);
    assert.equal(validateLedger(l, { expectedDigest: digest }).ok, false);
    assert.equal(validateLedger(l, { expectedRecordIds: ids }).ok, l.records.length === ids.length);
  }
});

test('regression N-09/N-12 applied data: expiresAt 2/22 and taskCategory 17/22 (approved 2026-12-30)', () => {
  // Approved ledger data change (isolated; push is a separate approval):
  // expiresAt only where an evidence expiry is sourced (2/22, the other
  // 20 stay without one rather than inventing a date), taskCategory on
  // 17/22 (overall estimates x2 and shared records x3 stay unassigned).
  assert.equal(ledger.ledgerVersion, '0.2.0-s2-shadow-readonly');
  assert.equal(ledger.asOf, '2026-12-30T16:34:00+09:00');
  // Digest re-pinned for this ledger version. This pin lives in the
  // reviewed bundle; wiring an external anchor is still a residual task
  // (N-08), so this alone is not an external anchor.
  assert.equal(ledgerDigest(ledger),
    '9c39cf11ce20c95d3adfc3786eacfe6e503413328196c8ae9b3b9f60bd8ed216');
  assert.deepEqual(
    Object.fromEntries(ledger.records.filter((r) => r.expiresAt)
      .map((r) => [r.recordId, r.expiresAt])),
    {
      'origin-image-additional24-20261228': '2027-01-07T18:28:00+09:00',
      'origin-chat-free-route-20261229': '2026-12-31T20:17:00+09:00',
    },
  );
  assert.deepEqual(
    Object.fromEntries(ledger.records.filter((r) => r.taskCategory)
      .map((r) => [r.recordId, r.taskCategory])),
    {
      'origin-agent-execution-20261229': 'agent-execution',
      'origin-code-production-47-20261228': 'code-generation',
      'origin-code-external-pr1969-20261229': 'code-generation',
      'origin-image-additional24-20261228': 'image-generation',
      'origin-voice-20261229': 'voice-interaction',
      'origin-jarvis-operator12-20261229': 'jarvis-operation',
      'origin-auth-external-pr1922-20261229': 'authentication',
      'origin-interop-session-20261225': 'interop-session',
      'origin-chat-free-route-20261229': 'chat-route',
      'origin-companion-tests-20261229': 'companion-app',
      'sola-answer-production-121-20261228': 'answer-accuracy',
      'sola-external-round23-20261228': 'answer-accuracy',
      'sola-search-news-20261228': 'search-news',
      'sola-analysis-20261229': 'analysis',
      'sola-document-20261229': 'document-creation',
      'sola-calculation-production-20261229': 'calculation',
      'sola-privacy-guard-20261206': 'privacy-guard',
    },
  );
  assert.deepEqual(
    ledger.records.filter((r) => !r.taskCategory).map((r) => r.recordId),
    [
      'origin-overall-world-level-20261229',
      'sola-overall-world-level-20261229',
      'shared-self-update-effectiveness-20261229',
      'shared-s1-core-contract-20261228',
      'shared-external-audit7-20261228',
    ],
  );
  // The image record note no longer carries the superseded expiry.
  const image = findRecord(ledger, 'origin-image-additional24-20261228');
  assert.ok(image.notes.includes('2027-01-07 18:28 JST'));
  assert.ok(!image.notes.includes('未マージ・未公開'));
  // Freshness now honours the evidence expiries (boundary is exclusive:
  // at the expiry instant the record is already not fresh).
  const freshAt = (now, id) => freshnessReport(ledger, now)
    .find((f) => f.recordId === id).fresh;
  assert.equal(freshAt('2026-12-31T20:16:00+09:00', 'origin-chat-free-route-20261229'), true);
  assert.equal(freshAt('2026-12-31T20:17:00+09:00', 'origin-chat-free-route-20261229'), false);
  assert.equal(freshAt('2026-12-31T20:18:00+09:00', 'origin-chat-free-route-20261229'), false);
  assert.equal(freshAt('2027-01-01T00:00:00+09:00', 'origin-chat-free-route-20261229'), false);
  assert.equal(freshAt('2027-01-07T18:27:00+09:00', 'origin-image-additional24-20261228'), true);
  assert.equal(freshAt('2027-01-07T18:28:00+09:00', 'origin-image-additional24-20261228'), false);
  assert.equal(freshAt('2027-01-07T18:29:00+09:00', 'origin-image-additional24-20261228'), false);
  // expiresAt/taskCategory are strictly validated and reach snapshots.
  for (const mutate of [
    (l) => { l.records[0].expiresAt = 'December 31, 2026'; },
    (l) => { l.records[0].expiresAt = '2026-12-31T20:17:00'; }, // no timezone
    (l) => { l.records[0].expiresAt = '2026-01-01T00:00:00Z'; }, // before measuredAt
    (l) => { l.records[0].taskCategory = ''; },
    (l) => { l.records[0].independent = 'yes'; },
  ]) { const l = clone(); mutate(l); assert.equal(validateLedger(l).ok, false); }
  const freeSnap = snapshotFromRecord(findRecord(ledger, 'origin-chat-free-route-20261229'));
  assert.equal(freeSnap.expiresAt, '2026-12-31T20:17:00+09:00');
  assert.equal(freeSnap.taskCategory, 'chat-route');
});

test('regression D3/M-1: snapshots carry ledger provenance; shadow capability stays out of payload', async () => {
  const { shadowRequests } = await import('../src/ledger.mjs');
  const snap = snapshotFromRecord(findRecord(ledger, 'origin-auth-external-pr1922-20261229'));
  assert.equal(snap.source, 'capability-ledger');
  assert.equal(snap.recordId, 'origin-auth-external-pr1922-20261229');
  assert.equal(snap.evidenceRef, `capability-ledger:${snap.recordId}`);
  for (const s of shadowRequests(ledger)) {
    assert.equal('capability' in s.input, false, s.id);
    assert.equal('expectedOperationType' in s.input, false, s.id);
  }
});

test('regression: ledger thresholds/unknown fields cannot drift from contract', () => {
  const drift = clone();
  drift.provisionalThresholds.passThresholdAllAxesMin = 5;
  assert.ok(validateLedger(drift).errors.includes('PROVISIONAL_THRESHOLDS_MISMATCH_CONTRACT'));
  const extra = clone();
  extra.surprise = true;
  assert.equal(validateLedger(extra).ok, false);
  const recExtra = clone();
  recExtra.records[0].surprise = true;
  assert.equal(validateLedger(recExtra).ok, false);
});

test('regression H-5: INDEPENDENTLY-PASSED without independence is rejected by name', () => {
  const l = clone();
  Object.assign(findRecord(l, 'origin-auth-external-pr1922-20261229'), {
    evidenceStage: 'INDEPENDENTLY-PASSED', measuredValue: 9.5, allAxesMin: 9.5,
    passed: true, independent: false, creatorId: 'me', evaluatorId: 'other',
  });
  assert.ok(validateLedger(l).errors.includes('origin-auth-external-pr1922-20261229: INDEPENDENCE_REQUIRED'));
});

test('regression Claude-v5: allAxesMin is external-score only', () => {
  const l = clone();
  const rec = l.records.find((r) => r.valueSemantics === 'measured-count');
  rec.allAxesMin = 9.5;
  const v = validateLedger(l);
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes(`${rec.recordId}: ALL_AXES_MIN_ONLY_FOR_EXTERNAL_SCORE`),
    JSON.stringify(v.errors));
  // The real ledger is untouched by this rule (only its one
  // external-score record carries allAxesMin).
  assert.equal(validateLedger(ledger).ok, true);
});

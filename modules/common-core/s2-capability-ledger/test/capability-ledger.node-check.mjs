// S2 capability ledger tests. Node standard library only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateCapabilityRecord } from '../../s1-core-contract/src/validator.mjs';
import {
  loadLedger, validateLedger, ledgerDigest, summarizeLedger, freshnessReport, evidenceReadiness,
  verifyEvidenceAnchor,
  snapshotFromRecord, findRecord, runShadowRouting,
} from '../src/ledger.mjs';

const ledger = loadLedger();
// Data-separation pin (2026-12-30 owner decision): code and tests are
// identical in ORIGIN (public, masked ledger) and SOLA (private, real
// ledger); only data/ differs. Data-bound expectations (digest,
// evidence expiries) therefore live in data/ledger-pin.json, which is
// part of the data side -- the masked pin carries no expiry values.
const pin = JSON.parse(readFileSync(new URL('../data/ledger-pin.json', import.meta.url), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(ledger));
// F-04 (ChatGPT v9): validateLedger requires the external digest pin
// and a trusted now. Structural-mutation tests pin the mutated ledger
// itself so the structural error under test is what fails; that is a
// test convenience only -- wiring must pin from an external anchor.
const validatePinned = (l, opts = {}) => {
  let digest;
  try { digest = ledgerDigest(l); } catch { digest = '0'.repeat(64); }
  let asOf;
  try { asOf = l?.asOf; } catch { asOf = undefined; }
  return validateLedger(l, { expectedDigest: digest, now: asOf, ...opts });
};

test('ledger validates with S1 validator + ledger honesty rules', () => {
  const v = validatePinned(ledger);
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
  assert.equal(s.total, 23);
  assert.deepEqual(s.byOwner, { ORIGIN: 11, SOLA: 8, shared: 4 });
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
  // D5 (Claude v7): default freshness is at real now; the at-asOf
  // view is explicit.
  const report = freshnessReport(ledger, ledger.asOf);
  assert.equal(report.length, ledger.records.length);
  // D4 (Perplexity v7, integrated): redacted-expiry records are
  // unknown (null) at asOf, never fresh and never stale; every
  // other record is fresh. This holds in both data forms, before
  // and after the masked form is tagged by the mask generator.
  const redactedIds = ledger.records
    .filter((r) => r.expiresAtRedacted === true).map((r) => r.recordId);
  assert.deepEqual(
    report.filter((f) => f.fresh === null).map((f) => f.recordId), redactedIds);
  assert.ok(report.every((f) => f.fresh === true || f.fresh === null),
    JSON.stringify(report.filter((f) => f.fresh === false)));
  const oldest = [...report].sort((a, b) => b.ageDays - a.ageDays)[0];
  assert.equal(oldest.recordId, 'sola-privacy-guard-20261206');
  // measuredAt is date-only (parsed as UTC midnight), asOf is
  // 2027-01-02T02:50+09:00, so the floored age is 26 days for a
  // 2026-12-06 measurement.
  assert.equal(oldest.ageDays, 26);
  // M-02 (2027-01-02 external 8.78, major 2): readiness is fail
  // closed -- unknown/stale and INDEPENDENTLY-PASSED=0 keep
  // readyForPassCounting false in both data forms, and a missing
  // trusted now is unknown, never fresh.
  const readiness = evidenceReadiness(ledger, ledger.asOf);
  assert.equal(readiness.readyForPassCounting, false);
  assert.equal(readiness.stale, 0);
  assert.equal(readiness.unknown, redactedIds.length);
  assert.ok(readiness.reasons.includes('INDEPENDENTLY_PASSED_ZERO'));
  assert.ok(readiness.reasons.includes('ALL_AXES_MIN_9_ZERO'));
  if (redactedIds.length) {
    assert.ok(readiness.reasons.includes('FRESHNESS_UNKNOWN_RECORDS_PRESENT'));
  }
  const noNow = evidenceReadiness(ledger);
  assert.equal(noNow.readyForPassCounting, false);
  assert.ok(noNow.reasons.includes('TRUSTED_NOW_REQUIRED'));
  // A passed record aged past expiry is stale-passed, never counted.
  const aged = evidenceReadiness(ledger, '2027-03-01T00:00:00+09:00');
  assert.equal(aged.readyForPassCounting, false);
  assert.ok(aged.stalePassedRecordIds.length >= 1);
  assert.ok(aged.reasons.includes('STALE_PASSED_RECORDS_PRESENT'));
  assert.equal(summarizeLedger(ledger, ledger.asOf).readiness.readyForPassCounting, false);
  // M-02 anchor: without an external anchor readiness is never
  // ready; a matching anchor verifies, a rewritten ledger or a
  // data-adjacent manifest shape does not.
  assert.equal(readiness.anchorStatus, 'not-externally-anchored');
  assert.ok(readiness.reasons.includes('EXTERNAL_ANCHOR_REQUIRED'));
  const anchor = { ledgerDigest: ledgerDigest(ledger),
    recordIds: ledger.records.map((r) => r.recordId), asOf: ledger.asOf,
    ledgerVersion: ledger.ledgerVersion, anchorSource: 'reviewed-commit',
    anchoredAt: ledger.asOf };
  assert.equal(verifyEvidenceAnchor(ledger, anchor, ledger.asOf).ok, true);
  const anchored = evidenceReadiness(ledger, ledger.asOf, anchor);
  assert.equal(anchored.anchorStatus, 'externally-anchored');
  assert.ok(!anchored.reasons.includes('EXTERNAL_ANCHOR_REQUIRED'));
  assert.equal(anchored.readyForPassCounting, false);
  const rewritten = clone(); rewritten.records[0].passed = true;
  assert.equal(verifyEvidenceAnchor(rewritten, anchor, ledger.asOf).ok, false);
  assert.ok(evidenceReadiness(rewritten, ledger.asOf, anchor).reasons
    .includes('EVIDENCE_ANCHOR_MISMATCH'));
  assert.equal(verifyEvidenceAnchor(ledger,
    { ...anchor, anchorStatus: 'not-externally-anchored' }, ledger.asOf).ok, false);
  assert.equal(verifyEvidenceAnchor(ledger,
    { ...anchor, recordIds: [...anchor.recordIds].reverse() }, ledger.asOf).ok, false);
});

test('tampered records are rejected', () => {
  const cases = [
    (l) => { l.records[0].passed = true; }, // UNVERIFIED cannot pass
    (l) => { l.records[0].sourceRefs = []; }, // source required
    (l) => { l.records[1].numerator = 99; }, // numerator > denominator
    (l) => { l.records[1].measuredAt = '2027-01-03'; }, // future measurement
    (l) => { l.records[2].evidenceStage = 'INDEPENDENTLY-PASSED'; }, // no allAxesMin>=9 / not passed
    (l) => { l.records[3].recordId = l.records[2].recordId; }, // duplicate id
    (l) => { l.records[0].allAxesMin = 9.5; }, // UNVERIFIED claiming all-axes min
    (l) => { delete l.records[1].productionRef; }, // PRODUCTION-VERIFIED needs productionRef
  ];
  for (const mutate of cases) {
    const tampered = clone();
    mutate(tampered);
    assert.equal(validatePinned(tampered).ok, false);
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
  ]) { const l = clone(); mutate(l); assert.equal(validatePinned(l).ok, false); }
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
  ]) { const l = clone(); mutate(l); assert.equal(validatePinned(l).ok, false); }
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
  ]) { const l = clone(); mutate(l); assert.equal(validatePinned(l).ok, false); }
});

test('regression N-08/F-04: consistent rewrites need the external pin; omission refuses', () => {
  const digest = ledgerDigest(ledger);
  const ids = ledger.records.map((r) => r.recordId);
  assert.equal(ledgerDigest(clone()), digest); // deterministic
  assert.equal(validatePinned(clone(), { expectedDigest: digest, expectedRecordIds: ids }).ok, true);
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
    // F-04 (ChatGPT v9): without the external anchor these no longer
    // validate at all -- pin omission is a named refusal, and a
    // record-id set without the digest pin is not a pin.
    assert.equal(validateLedger(l).ok, false);
    assert.ok(validateLedger(l).errors.includes('LEDGER_DIGEST_PIN_REQUIRED'));
    assert.equal(validateLedger(l, { now: l.asOf, expectedRecordIds: ids }).ok, false);
    assert.equal(validatePinned(l, { expectedDigest: digest }).ok, false);
    assert.equal(validatePinned(l, { expectedDigest: digest, expectedRecordIds: ids }).ok, false);
  }
});

test('regression N-09/N-12 applied data + data separation pin (masked public / real private)', () => {
  // expiresAt only where an evidence expiry is sourced (real ledger
  // 2/23; masked public ledger 0/23 -- exact expiry timing is attack
  // surface and stays in the private ledger), taskCategory on 18/23
  // (overall estimates x2 and shared records x3 stay unassigned).
  assert.equal(ledger.ledgerVersion, pin.ledgerVersion);
  assert.equal(ledger.asOf, pin.asOf);
  // Digest pinned per data variant in data/ledger-pin.json. The pin
  // lives beside the data it pins, so it is not an external anchor
  // (N-08 residual); it only catches drift between data and pin.
  assert.equal(ledgerDigest(ledger), pin.digest);
  // M-02 evidence manifest: matches digest/asOf/record set, states
  // not-externally-anchored and readyForPassCounting=false. It is
  // drift detection beside the ledger, not an external anchor.
  const manifest = JSON.parse(readFileSync(
    new URL('../data/evidence-manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.ledgerDigest, pin.digest);
  assert.equal(manifest.asOf, ledger.asOf);
  assert.deepEqual(manifest.recordIds, ledger.records.map((r) => r.recordId));
  assert.equal(manifest.anchorStatus, 'not-externally-anchored');
  assert.equal(manifest.readyForPassCounting, false);
  assert.equal(manifest.independentlyPassed, 0);
  assert.equal(manifest.externalInspection.score, 8.78);
  assert.equal(manifest.externalInspection.majorFindings, 2);
  assert.deepEqual(
    Object.fromEntries(ledger.records.filter((r) => r.expiresAt)
      .map((r) => [r.recordId, r.expiresAt])),
    pin.expiresAt,
  );
  const masked = ledger.ledgerVersion.endsWith('-masked-public');
  if (masked) {
    // C2 (Claude v8): the vocabulary scan that used to live here
    // enumerated, in this public test file, exactly what masking
    // removes -- concatenation is not concealment, and
    // DATA_SEPARATION.md rule 2 forbids writing the scan vocabulary
    // on the public side. The scan itself belongs to the private
    // mask-generation step, run over the whole public tree before
    // push; it must not be re-added here in any encoding (hashes of
    // short terms are brute-forceable). What stays public is only
    // structural: no expiry values, no URLs, empty pin expiries.
    const text = JSON.stringify(ledger);
    assert.ok(!text.includes('://'), 'masked ledger contains a URL');
    assert.ok(ledger.records.every((r) => r.expiresAt === undefined),
      'masked ledger carries an expiresAt value');
    assert.equal(Object.keys(pin.expiresAt).length, 0);
  }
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
      'shared-common-core-external-20270102': 'external-audit',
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
  // Freshness honours evidence expiries where present (boundary is
  // exclusive: at the expiry instant the record is already not fresh).
  // Expected instants come from the data pin, never literals here, so
  // the identical test file publishes no expiry timing.
  const freshAt = (now, id) => freshnessReport(ledger, now)
    .find((f) => f.recordId === id).fresh;
  for (const [id, expiresAt] of Object.entries(pin.expiresAt)) {
    const t = Date.parse(expiresAt);
    assert.equal(freshAt(new Date(t - 60_000).toISOString(), id), true, id);
    assert.equal(freshAt(expiresAt, id), false, id);
    assert.equal(freshAt(new Date(t + 60_000).toISOString(), id), false, id);
  }
  // expiresAt/taskCategory are strictly validated and reach snapshots.
  for (const mutate of [
    (l) => { l.records[0].expiresAt = 'December 31, 2026'; },
    (l) => { l.records[0].expiresAt = '2027-01-01T00:00:00'; }, // no timezone
    (l) => { l.records[0].expiresAt = '2026-01-01T00:00:00Z'; }, // before measuredAt
    (l) => { l.records[0].taskCategory = ''; },
    (l) => { l.records[0].independent = 'yes'; },
  ]) { const l = clone(); mutate(l); assert.equal(validatePinned(l).ok, false); }
  const freeSnap = snapshotFromRecord(findRecord(ledger, 'origin-chat-free-route-20261229'));
  assert.equal(freeSnap.expiresAt, pin.expiresAt['origin-chat-free-route-20261229']);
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
  assert.ok(validatePinned(drift).errors.includes('PROVISIONAL_THRESHOLDS_MISMATCH_CONTRACT'));
  const extra = clone();
  extra.surprise = true;
  assert.equal(validatePinned(extra).ok, false);
  const recExtra = clone();
  recExtra.records[0].surprise = true;
  assert.equal(validatePinned(recExtra).ok, false);
});

test('regression H-5: INDEPENDENTLY-PASSED without independence is rejected by name', () => {
  const l = clone();
  Object.assign(findRecord(l, 'origin-auth-external-pr1922-20261229'), {
    evidenceStage: 'INDEPENDENTLY-PASSED', measuredValue: 9.5, allAxesMin: 9.5,
    passed: true, independent: false, creatorId: 'me', evaluatorId: 'other',
  });
  assert.ok(validatePinned(l).errors.includes('origin-auth-external-pr1922-20261229: INDEPENDENCE_REQUIRED'));
});

test('regression Claude-v5: allAxesMin is external-score only', () => {
  const l = clone();
  const rec = l.records.find((r) => r.valueSemantics === 'measured-count');
  rec.allAxesMin = 9.5;
  const v = validatePinned(l);
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes(`${rec.recordId}: ALL_AXES_MIN_ONLY_FOR_EXTERNAL_SCORE`),
    JSON.stringify(v.errors));
  // The real ledger is untouched by this rule (only its one
  // external-score record carries allAxesMin).
  assert.equal(validatePinned(ledger).ok, true);
});

test('regression F-4 (Claude v6): stale denominator is flagged against current count', async () => {
  const { stalenessReport } = await import('../src/ledger.mjs');
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = dirname(fileURLToPath(import.meta.url));
  const s1Src = readFileSync(join(here,
    '../../s1-core-contract/test/core-contract.node-check.mjs'), 'utf8');
  const actualS1 = (s1Src.match(/^test\(/gm) ?? []).length;
  const rec = findRecord(ledger, 'shared-s1-core-contract-20261228');
  // M-02 ledger refresh (2027-01-02): the record now matches the
  // current S1 suite (68/68); simulate the next growth to prove the
  // stale-denominator guard still fires.
  assert.equal(rec.denominator, actualS1,
    `S1 tests ${actualS1} vs ledger ${rec.denominator}`);
  const grown = actualS1 + 1;
  const report = stalenessReport(ledger,
    { 'shared-s1-core-contract-20261228': grown });
  assert.deepEqual(report, [{
    recordId: rec.recordId, recordedDenominator: rec.denominator,
    currentDenominator: grown, passed: true, stale: true,
  }]);
  // validateLedger refuses it when current counts are supplied, and
  // accepts a matching count (no false stale).
  const v = validatePinned(ledger,
    { currentCounts: { 'shared-s1-core-contract-20261228': grown } });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('STALE_RECORD_DENOMINATOR')), JSON.stringify(v.errors));
  assert.equal(validatePinned(ledger,
    { currentCounts: { 'shared-s1-core-contract-20261228': rec.denominator } }).ok, true);
});

test('regression F-5 (Claude v6): caseCount/inspectionCount split reaches snapshot', async () => {
  const { decideRouting } = await import('../../s1-core-contract/src/validator.mjs');
  const mk = (over) => snapshotFromRecord({
    recordId: 'x', owner: 'ORIGIN', denominator: 1, inspectionCount: 1, caseCount: 20,
    evidenceStage: 'EXECUTED', measuredAt: '2026-12-29', taskCategory: 'code',
    valueSemantics: 'external-score', expiresAt: '2027-01-15T00:00:00+09:00', ...over,
  });
  const mine = mk({ recordId: 'mine', owner: 'ORIGIN', passed: false, allAxesMin: 8.0 });
  const theirs = mk({ recordId: 'theirs', owner: 'SOLA', passed: true, allAxesMin: 9.5 });
  assert.equal(mine.caseCount, 20);
  assert.equal(mine.inspectionCount, 1);
  const input = {
    requestId: 'r', artifactKind: 'execution', dataClass: 'L1', costUsd: 0,
    irreversible: false, containsSecretValue: false, sanitized: true, taskCategory: 'code',
  };
  const opts = (capability) => ({
    now: '2026-12-30T12:00:00+09:00',
    describeOperation: () => ({ operationType: 'local-read', targetHash: 'a'.repeat(64) }),
    capability,
  });
  // Ledger-representable pair (mine passed=false, denominator=1
  // inspection, caseCount=20) now fires R5.
  const d = decideRouting(input, opts({ ORIGIN: mine, SOLA: theirs }));
  assert.equal(d.reasonCode, 'CAPABILITY_OVERRIDE');
  assert.equal(d.lead, 'SOLA');
  // Each condition removed in turn: no override.
  for (const [m, t] of [
    [mk({ recordId: 'mine', passed: false, allAxesMin: 9.0 }), theirs],
    [mine, mk({ recordId: 'theirs', owner: 'SOLA', passed: false, allAxesMin: 9.5 })],
    [mk({ recordId: 'mine', passed: false, allAxesMin: 8.0, caseCount: 9 }), theirs],
    [mine, mk({ recordId: 'theirs', owner: 'SOLA', passed: true, allAxesMin: 9.5, caseCount: undefined })],
    [mk({ recordId: 'mine', passed: false, allAxesMin: 8.0, evidenceStage: 'TEST-COVERED' }), theirs],
  ]) {
    assert.equal(decideRouting(input, opts({ ORIGIN: m, SOLA: t })).lead, 'ORIGIN');
  }
  // Malformed counts are rejected by ledger validation by name.
  const bad = clone();
  bad.records[0].caseCount = 0;
  assert.ok(validatePinned(bad).errors.some((e) => e.includes('CASE_COUNT_MUST_BE_POSITIVE_INTEGER')));
});

test('regression D5/D6 (Claude v7): freshness judged at trusted now, not fixed asOf; hostile ledger refuses', () => {
  const future = '2027-03-01T00:00:00+09:00';
  // At a future trusted now every record is stale and validation fails.
  const v = validatePinned(ledger, { now: future });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('RECORD_STALE_AT_NOW')), JSON.stringify(v.errors.slice(0, 3)));
  assert.equal(freshnessReport(ledger, future).every((f) => !f.fresh), true);
  // At asOf (explicit) the same ledger is fresh and validates.
  assert.equal(validatePinned(ledger, { now: ledger.asOf }).ok, true);
  // asOf in the future relative to trusted now is refused.
  assert.equal(validatePinned(ledger, { now: '2026-12-01T00:00:00+09:00' }).ok, false);
  // Hostile getter ledger: refusal, never a throw.
  const thrower = {};
  Object.defineProperty(thrower, 'records', {
    enumerable: true, get() { throw new Error('boom'); },
  });
  assert.equal(validatePinned(thrower).ok, false);
  assert.equal(freshnessReport(thrower)[0].fresh, false);
});

test('regression D4 (Perplexity v7): redacted expiry is freshness-unknown, never fresh', () => {
  const masked = clone();
  delete masked.records[0].expiresAt;
  masked.records[0].expiresAtRedacted = true;
  assert.equal(validatePinned(masked).ok, true);
  const report = freshnessReport(masked, masked.asOf);
  assert.equal(report[0].fresh, null);
  assert.equal(report[0].expiryStatus, 'redacted-private');
  // The snapshot carries the marker so R5 cannot treat it as fresh.
  assert.equal(snapshotFromRecord(masked.records[0]).expiresAtRedacted, true);
  // Contradictory / non-true markers are refused by name.
  const both = clone();
  both.records[0].expiresAt = '2027-01-01T00:00:00+09:00';
  both.records[0].expiresAtRedacted = true;
  assert.ok(validatePinned(both).errors
    .some((e) => e.includes('EXPIRES_AT_REDACTED_MUST_BE_TRUE_WITHOUT_EXPIRES_AT')));
  const falsy = clone();
  falsy.records[0].expiresAtRedacted = false;
  assert.ok(validatePinned(falsy).errors
    .some((e) => e.includes('EXPIRES_AT_REDACTED_MUST_BE_TRUE_WITHOUT_EXPIRES_AT')));
  // Integration (Claude D5 x Perplexity D4): unknown is not stale at
  // a trusted now inside the age window, and age-provable staleness
  // of a redacted record still reports false, never null.
  assert.equal(validatePinned(masked, { now: masked.asOf }).ok, true);
  const aged = freshnessReport(masked, '2027-03-01T00:00:00+09:00');
  assert.equal(aged[0].fresh, false);
  assert.equal(aged[0].expiryStatus, 'redacted-private');
});

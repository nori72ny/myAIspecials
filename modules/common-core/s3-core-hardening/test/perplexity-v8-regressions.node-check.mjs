// Perplexity v8 regressions D-02..D-09 (D-01 is package.json wiring,
// asserted in the triage record; D-05 is the cross-product pins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideRouting } from '../../s1-core-contract/src/validator.mjs';
import { decideOps, normalizeOp, operationDigest } from '../src/normalize-decide.mjs';
import { loadLedger, freshnessReport } from '../../s2-capability-ledger/src/ledger.mjs';

const NOW = '2026-12-30T12:00:00+09:00';
const HASH = 'a'.repeat(64);
const GOOD = {
  itemConsent: true, normalized: true, containsFreeText: false,
  modelSendConsent: true, zdrRoute: true, sanitized: true,
};
function build(type, destination, dataClass = 'L0', irreversible = false, recordOver = {}) {
  const op = {
    id: 'req-1', type, dataClass, costUsd: 0, irreversible,
    containsSecretValue: false, ...GOOD, payloadDigest: HASH, approvalId: 'appr-1',
  };
  if (destination !== undefined) op.destination = destination;
  // H2 (Claude v8, integrated): external ops must bind an endpoint.
  if (destination === 'external') op.endpoint = 'https://endpoint.example.com/x';
  op.targetHash = operationDigest(normalizeOp(op));
  const record = {
    approvalId: 'appr-1', operationType: type, operationCount: 1,
    payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
    targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
    expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null,
    costUsd: 0, status: 'approved', ...recordOver,
  };
  const ctx = {
    now: NOW, audience: 'ORIGIN',
    verifiedApprovals: new Map([['appr-1', record]]),
    resolveApproval: (id) => (id === 'appr-1' ? record : null),
    describeOperation: () => ({ operationType: type, targetHash: op.targetHash }),
  };
  const routing = {
    requestId: 'req-1', artifactKind: 'execution', dataClass, costUsd: 0,
    irreversible, containsSecretValue: false, ...GOOD,
    payloadHash: op.targetHash, approval: { approvalId: 'appr-1' },
  };
  if (destination !== undefined) routing.destination = destination;
  if (destination === 'external') routing.endpoint = op.endpoint;
  return { op, routing, ctx };
}

test('D-02: masked ledger redacted-expiry markers are freshness-unknown (real form: no markers)', () => {
  const ledger = loadLedger();
  const masked = ledger.ledgerVersion.endsWith('-masked-public');
  const redacted = ledger.records.filter((r) => r.expiresAtRedacted === true);
  if (masked) {
    assert.deepEqual(redacted.map((r) => r.recordId).sort(), [
      'origin-chat-free-route-20261229', 'origin-image-additional24-20261228',
    ]);
    assert.equal(ledger.records.filter((r) => r.expiresAt).length, 0);
    const report = freshnessReport(ledger, ledger.asOf);
    // M-02 ledger refresh: derive from the ledger itself (23 records
    // at 2027-01-02) instead of a frozen fresh count.
    assert.equal(report.filter((f) => f.fresh === true).length,
      ledger.records.length - redacted.length);
    assert.equal(report.filter((f) => f.fresh === null).length, redacted.length);
    assert.equal(report.filter((f) => f.fresh === false).length, 0);
  } else {
    assert.equal(redacted.length, 0);
    assert.equal(ledger.records.filter((r) => r.expiresAt).length, 2);
  }
});

test('D-03: irreversible peer-share/local ops deny in both gates', () => {
  for (const [type, dest] of [['peer-share', 'peer'], ['local-read', 'local'], ['local-write', 'local']]) {
    const { op, routing, ctx } = build(type, dest, 'L0', true);
    const s3 = decideOps([op], ctx);
    assert.equal(s3.decision, 'deny', type);
    assert.ok(s3.reasons.some((r) => r.rule === 'IRREVERSIBLE_NON_STRICT_DENIED'), type);
    assert.notEqual(decideRouting(routing, ctx).status, 'routed', type);
  }
});

test('D-04: R5 requires an explicit sourced expiry on both snapshots', () => {
  const snap = (over = {}) => ({
    allAxesMin: 9.5, denominator: 20, evidenceStage: 'EXECUTED',
    measuredAt: '2026-12-20T00:00:00.000Z', evidenceRef: 'capability-ledger:ev-1',
    source: 'capability-ledger', owner: 'ORIGIN', recordId: 'ev-1', taskCategory: 'code',
    passed: true, expiresAt: '2027-01-15T00:00:00.000Z', ...over,
  });
  const route = {
    requestId: 'r', artifactKind: 'execution', dataClass: 'L1', costUsd: 0,
    irreversible: false, containsSecretValue: false, sanitized: true, taskCategory: 'code',
  };
  const ctx = (capability) => ({
    now: '2026-12-28T00:00:00.000Z',
    describeOperation: () => ({ operationType: 'local-read', targetHash: HASH }),
    capability,
  });
  assert.equal(decideRouting(route, ctx({
    ORIGIN: snap({ allAxesMin: 8 }), SOLA: snap({ owner: 'SOLA' }),
  })).reasonCode, 'CAPABILITY_OVERRIDE');
  const noExpiry = snap({ owner: 'SOLA' }); delete noExpiry.expiresAt;
  assert.equal(decideRouting(route, ctx({
    ORIGIN: snap({ allAxesMin: 8 }), SOLA: noExpiry,
  })).lead, 'ORIGIN');
  const mineNoExpiry = snap({ allAxesMin: 8 }); delete mineNoExpiry.expiresAt;
  assert.equal(decideRouting(route, ctx({
    ORIGIN: mineNoExpiry, SOLA: snap({ owner: 'SOLA' }),
  })).lead, 'ORIGIN');
});

test('D-07: ledger CLI --now is reproducible; stale-only exits 2', () => {
  const cli = new URL('../../s2-capability-ledger/src/validate-ledger.mjs', import.meta.url).pathname;
  // M-02 ledger refresh: judge at the ledger's own asOf and derive
  // the stale boundary from the ledger, not frozen calendar dates.
  const ledger = loadLedger();
  const okOut = execFileSync(process.execPath,
    [cli, `--now=${ledger.asOf}`], { encoding: 'utf8' });
  assert.ok(okOut.includes(`evaluatedAt: ${ledger.asOf} (--now)`));
  const DAY = 24 * 60 * 60 * 1000;
  const boundary = Math.min(...ledger.records.map((r) => Math.min(
    Date.parse(r.measuredAt) + 30 * DAY,
    r.expiresAt ? Date.parse(r.expiresAt) : Infinity)));
  let stale;
  try {
    execFileSync(process.execPath,
      [cli, `--now=${new Date(boundary + 1000).toISOString()}`],
      { encoding: 'utf8' });
  } catch (e) { stale = e; }
  assert.equal(stale.status, 2);
  assert.match(String(stale.stdout), /result: STALE \(exit 2\)/);
});

test('D-08: approval record shape is re-checked at the S3 gate', () => {
  for (const over of [
    { operationCount: 2 }, { operationCount: undefined }, { approved: true },
    { payloadType: 'bogus' }, { nonce: 'short' }, { approvalId: 'appr-OTHER' },
  ]) {
    const { op, ctx } = build('production-publish', 'external', 'L0', true, over);
    assert.equal(decideOps([op], ctx).decision, 'deny', JSON.stringify(over));
  }
  const { op, ctx } = build('production-publish', 'external', 'L0', true);
  assert.equal(decideOps([op], ctx).decision, 'allow');
});

test('D-09: omitted destination derives the fixed destination in both gates', () => {
  assert.equal(normalizeOp({ type: 'peer-share' }).destination, 'peer');
  assert.equal(normalizeOp({ type: 'local-read' }).destination, 'local');
  assert.equal(normalizeOp({ type: 'bogus' }).destination, 'UNKNOWN');
  assert.equal(normalizeOp({ type: 'local-read', destination: 'bogus' }).destination, 'UNKNOWN');
  // Omitted and declared forms bind to the same digest.
  const base = {
    id: 'x', type: 'production-publish', dataClass: 'L0', costUsd: 0,
    irreversible: true, containsSecretValue: false, sanitized: true, payloadDigest: HASH,
  };
  assert.equal(operationDigest(base),
    operationDigest({ ...base, destination: 'external' }));
  const { op, routing, ctx } = build('local-read', undefined);
  delete op.approvalId; delete routing.approval;
  op.targetHash = operationDigest(normalizeOp(op));
  assert.equal(decideOps([op], ctx).decision, 'allow');
  assert.equal(decideRouting(routing, ctx).status, 'routed');
});

test('v8 integration: ledger CLI composes pin check (M3) with --now (D-07) in any arg order', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const dataDir = join(here, '..', '..', 's2-capability-ledger', 'data');
  const cli = join(here, '..', '..', 's2-capability-ledger', 'src', 'validate-ledger.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'common-core-cli-'));
  const ledgerPath = join(dir, 'capability-ledger.json');
  const pinPath = join(dir, 'ledger-pin.json');
  copyFileSync(join(dataDir, 'capability-ledger.json'), ledgerPath);
  copyFileSync(join(dataDir, 'ledger-pin.json'), pinPath);
  const asOf = JSON.parse(readFileSync(ledgerPath, 'utf8')).asOf;
  for (const args of [
    [ledgerPath, pinPath, `--now=${asOf}`],
    [`--now=${asOf}`, ledgerPath, pinPath],
  ]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /validation: OK/);
  }
  // Tampered ledger + reproducible instant: pin mismatch is a
  // validation defect (exit 1), never masked as stale (exit 2).
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  const rec = ledger.records.find((x) => x.numerator !== undefined
    && x.numerator < x.denominator);
  rec.numerator = rec.denominator;
  writeFileSync(ledgerPath, JSON.stringify(ledger));
  const bad = spawnSync(process.execPath,
    [cli, `--now=${asOf}`, ledgerPath, pinPath], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /LEDGER_DIGEST_MISMATCH/);
});

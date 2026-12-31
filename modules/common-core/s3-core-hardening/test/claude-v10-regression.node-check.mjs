// Claude v10 (SOLA PR #17) regressions: D-1..D-8 plus the audit
// candidates fixed in the same isolated slice. The D-1 removal
// vocabulary is never written here; vocabulary scanning stays in the
// private-side mask generation procedure (DATA_SEPARATION rule 2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideRouting, snapshotFrozen, validateApproval,
  validateCapabilityRecord, validateEvidenceClaim,
} from '../../s1-core-contract/src/validator.mjs';
import {
  consumeApprovalId, consumedLogPath, readConsumedLog,
} from '../../s1-core-contract/src/consume.mjs';
import {
  validateLedger, ledgerDigest, summarizeLedger, freshnessReport,
} from '../../s2-capability-ledger/src/ledger.mjs';
import {
  approvalPayload, makeApprovalResolver, resolveSignedApproval,
  signApproval, verifiedApprovalsFromRecords, verifyApproval,
} from '../src/approval-signature.mjs';
import { canonicalHash } from '../src/canonical.mjs';
import {
  decideOps, decideRequest, normalizeOp, operationDigest,
} from '../src/normalize-decide.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const commonCore = join(here, '..', '..');
const NOW = Date.parse('2026-12-31T00:00:00Z');
const H = 'a'.repeat(64);
const GENESIS = '0'.repeat(64);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const signedCard = (over = {}) => signApproval(approvalPayload({
  approvalId: 'appr-v10', audience: 'ORIGIN', operationType: 'billing',
  targetHash: H, issuedAt: '2026-12-30T23:00:00Z',
  expiresAt: '2026-12-31T10:00:00Z', nonce: 'n'.repeat(20), ...over,
}), privateKey);

test('v10 D-1: public tests carry structure only, masked ledger has no expiry values', () => {
  const src = readFileSync(join(here, 'claude-v9-regression.node-check.mjs'), 'utf8');
  const bad = src.split('\n').filter((l) => /[^\x00-\x7f]/.test(l) && l.includes('assert'));
  assert.deepEqual(bad, []);
  const ledger = JSON.parse(readFileSync(
    join(commonCore, 's2-capability-ledger', 'data', 'capability-ledger.json'), 'utf8'));
  assert.ok(Array.isArray(ledger.records) && ledger.records.length > 0);
  for (const r of ledger.records) assert.equal(typeof r.recordId, 'string');
  if (String(ledger.ledgerVersion).endsWith('-masked-public')) {
    for (const r of ledger.records) assert.equal(r.expiresAt, undefined);
  }
});

test('v10 D-2: audience is signed and cross-system cards do not verify or resolve', () => {
  const card = signedCard();
  assert.equal(card.payload.audience, 'ORIGIN');
  const base = {
    publicKey, expectedOperationType: 'billing', expectedTargetHash: H, now: NOW,
  };
  assert.equal(verifyApproval(card, { ...base, expectedAudience: 'ORIGIN' }).ok, true);
  const cross = verifyApproval(card, { ...base, expectedAudience: 'SOLA' });
  assert.equal(cross.ok, false);
  assert.ok(cross.errors.includes('AUDIENCE_MISMATCH'));
  assert.equal(verifyApproval(card, base).ok, false); // expected audience required
  assert.equal(resolveSignedApproval(card, { publicKey, now: NOW, expectedAudience: 'SOLA' }), null);
  assert.equal(makeApprovalResolver([card],
    { publicKey, now: NOW, expectedAudience: 'SOLA' })('appr-v10'), null);
  assert.throws(() => approvalPayload({
    approvalId: 'x', audience: 'ORIGIN', operationType: 'billing', targetHash: H,
    issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
    nonce: 'n'.repeat(20), issuer: 'someone',
  }), /UNKNOWN_FIELD:issuer/);
});

test('v10 D-2 audit: ambiguous duplicate ids and unsigned extra fields never resolve', () => {
  const a = signedCard();
  const b = signedCard({ targetHash: 'b'.repeat(64) });
  const opts = { publicKey, now: NOW, expectedAudience: 'ORIGIN' };
  assert.equal(makeApprovalResolver([a, b], opts)('appr-v10'), null);
  assert.equal(makeApprovalResolver([b, a], opts)('appr-v10'), null);
  assert.equal(verifiedApprovalsFromRecords([a, b], opts).has('appr-v10'), false);
  assert.ok(makeApprovalResolver([a, a], opts)('appr-v10'));
  assert.equal(resolveSignedApproval({ ...a, audience: 'SOLA' }, opts), null);
});

test('v10 D-3: identifier lengths are capped at every entry', () => {
  const big = 'x'.repeat(1000);
  const card = {
    payloadType: 'origin-sola-approval/v1', approvalId: big, audience: 'ORIGIN',
    operationType: 'billing', operationCount: 1, targetHash: H,
    issuedAt: '2026-12-30T23:00:00Z', expiresAt: '2026-12-31T10:00:00Z',
    consumedAt: null, costUsd: 0, status: 'approved', nonce: 'n'.repeat(20),
  };
  const v = validateApproval(card, {
    now: NOW, expectedOperationType: 'billing', expectedTargetHash: H,
    expectedAudience: 'ORIGIN',
  });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('IDENTIFIER_TOO_LONG')));
  const dir = mkdtempSync(join(tmpdir(), 'v10-'));
  const c = consumeApprovalId(dir, big, {
    targetHash: H, audience: 'ORIGIN', now: NOW, expectedHeadHash: GENESIS,
  });
  assert.equal(c.ok, false);
  const r = decideRouting({
    requestId: big, artifactKind: 'execution', dataClass: 'L0', costUsd: 0,
    irreversible: false, containsSecretValue: false,
  }, { now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: H }) });
  assert.notEqual(r.status, 'routed');
  const longSig = { ...signedCard(), signature: 'A'.repeat(1000) };
  const sv = verifyApproval(longSig, {
    publicKey, expectedOperationType: 'billing', expectedTargetHash: H,
    now: NOW, expectedAudience: 'ORIGIN',
  });
  assert.ok(sv.errors.includes('SIGNATURE_MALFORMED'));
});

test('v10 D-4: declared targetHash must equal the recomputed operation digest', () => {
  const op = {
    id: 'p', type: 'peer-share', destination: 'peer', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false,
    payloadDigest: H, targetHash: 'b'.repeat(64),
  };
  assert.notEqual(op.targetHash, operationDigest(op));
  assert.equal(decideOps([op], { now: NOW }).decision, 'deny');
  const echo = decideRequest({
    ops: [op],
    routingInput: {
      requestId: 'p', artifactKind: 'knowledge', dataClass: 'L0',
      containsSecretValue: false, costUsd: 0, irreversible: false,
      destination: 'peer', payloadHash: H, payloadDigest: H,
    },
  }, {
    now: NOW, originSystem: 'ORIGIN', audience: 'ORIGIN',
    describeOperation: () => ({ operationType: 'peer-share', targetHash: 'b'.repeat(64) }),
  });
  assert.equal(echo.decision, 'deny');
  const good = { ...op }; good.targetHash = operationDigest(good);
  assert.equal(decideOps([good], { now: NOW }).decision, 'allow');
});

test('v10 D-5/D-8: unknown-field reasons are capped and long keys are not echoed', () => {
  const input = {
    requestId: 'r', artifactKind: 'execution', dataClass: 'L0', costUsd: 0,
    irreversible: false, containsSecretValue: false,
  };
  for (let i = 0; i < 500; i++) input[`unknown_${i}`] = 1;
  const r = decideRouting(input, {
    now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: H }),
  });
  assert.ok(r.shareErrors.length <= 80, String(r.shareErrors.length));
  assert.ok(r.shareErrors.some((e) => e.includes('TOO_MANY_UNKNOWN_FIELDS')));
  assert.ok(Math.max(...r.shareErrors.map((e) => e.length)) <= 256);
  const longKey = decideRouting({ ...input, ['k'.repeat(1000)]: 1 }, {
    now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: H }),
  });
  assert.ok(longKey.shareErrors.every((e) => e.length <= 256));
  const n = normalizeOp({ id: 'x', type: 'local-read', ['k'.repeat(1000)]: 1 });
  assert.ok(n.unknownFields.every((k) => k.length <= 128));
});

test('v10 D-6: sparse arrays and shared-reference DAGs hit named budgets', () => {
  const nested = Array.from({ length: 200 }, () => new Array(20000));
  assert.throws(() => snapshotFrozen({ nested }),
    (e) => (e.code ?? e.message).includes('INPUT_TOO_LARGE')
      || (e.code ?? '').length > 0);
  let dag = { x: 1 };
  for (let i = 0; i < 18; i++) dag = { a: dag, b: dag };
  assert.throws(() => canonicalHash(dag), /INPUT_TOO_LARGE/);
});

test('v10 D-7: freshness boundary follows the record, not a fixed date', () => {
  const ledger = { records: [{ recordId: 'r', measuredAt: '2026-12-06' }] };
  const boundary = Date.parse('2026-12-06T00:00:00Z') + 30 * 24 * 60 * 60 * 1000;
  assert.equal(freshnessReport(ledger, boundary - 1)[0].fresh, true);
  assert.equal(freshnessReport(ledger, boundary + 1)[0].fresh, false);
});

test('v10 consume format: targetHash and audience are required and recorded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v10-'));
  assert.equal(consumeApprovalId(dir, 'a1', {
    now: NOW, expectedHeadHash: GENESIS,
  }).ok, false);
  const ok = consumeApprovalId(dir, 'a1', {
    targetHash: H, audience: 'SOLA', now: NOW, expectedHeadHash: GENESIS,
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const log = readConsumedLog(consumedLogPath(dir));
  assert.equal(log.length, 1);
  assert.equal(log[0].audience, 'SOLA');
  assert.equal(log[0].targetHash, H);
  const replay = consumeApprovalId(dir, 'a1', {
    targetHash: H, audience: 'ORIGIN', now: NOW, expectedHeadHash: ok.headHash,
  });
  assert.equal(replay.ok, false);
});

test('v10 ledger audit: duplicate pin ids, header claims, null records', () => {
  const ledger = JSON.parse(readFileSync(
    join(commonCore, 's2-capability-ledger', 'data', 'capability-ledger.json'), 'utf8'));
  const ids = ledger.records.map((r) => r.recordId);
  const dup = [...ids]; dup[dup.length - 1] = dup[0];
  const v = validateLedger(ledger, {
    now: ledger.asOf, expectedDigest: ledgerDigest(ledger), expectedRecordIds: dup,
  });
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('LEDGER_RECORD_SET_MISMATCH'));
  const claimed = JSON.parse(JSON.stringify(ledger));
  claimed.status = 'production-passed';
  const v2 = validateLedger(claimed, {
    now: claimed.asOf, expectedDigest: ledgerDigest(claimed),
  });
  assert.ok(v2.errors.includes('LEDGER_STATUS_INVALID'));
  assert.doesNotThrow(() => summarizeLedger({ records: [null, { evidenceStage: 'EXECUTED', owner: '__proto__' }] }));
  assert.equal(freshnessReport({ records: [null] }, NOW)[0].fresh, false);
});

test('v10 evidence audit: numerator required, non-finite measurements refused', () => {
  assert.equal(validateEvidenceClaim(
    { stage: 'EXECUTED', passed: true, denominator: 17, measuredAt: NOW },
    { now: NOW }).ok, false);
  const rec = {
    capabilityId: 'cap-1', owner: 'ORIGIN', measuredValue: Infinity,
    unit: 'count', numerator: 1, denominator: 1, evidenceStage: 'EXECUTED',
    measuredAt: NOW, passed: true, independent: false,
  };
  assert.equal(validateCapabilityRecord(rec, { now: NOW }).ok, false);
  assert.equal(validateCapabilityRecord(
    { ...rec, measuredValue: 1, passed: 'yes' }, { now: NOW }).ok, false);
});

test('v10 R5 audit: snapshot owner must match the side it is presented for', () => {
  const snap = (owner, allAxesMin) => ({
    allAxesMin, denominator: 20, evidenceStage: 'EXECUTED',
    measuredAt: '2026-12-20T00:00:00.000Z',
    evidenceRef: `capability-ledger:${owner}-ev`, source: 'capability-ledger',
    owner, recordId: `${owner}-ev`, taskCategory: 'code', passed: true,
    expiresAt: '2027-01-15T00:00:00.000Z',
  });
  const route = {
    requestId: 'r', artifactKind: 'execution', dataClass: 'L1', costUsd: 0,
    irreversible: false, containsSecretValue: false, sanitized: true,
    taskCategory: 'code',
  };
  const opts = (capability) => ({
    now: '2026-12-28T00:00:00.000Z',
    describeOperation: () => ({ operationType: 'local-read', targetHash: H }),
    capability,
  });
  assert.equal(decideRouting(route, opts({
    ORIGIN: snap('ORIGIN', 8), SOLA: snap('SOLA', 9.5),
  })).reasonCode, 'CAPABILITY_OVERRIDE');
  // Swapped owners: the strong snapshot is not SOLA's, so no override.
  assert.equal(decideRouting(route, opts({
    ORIGIN: snap('SOLA', 8), SOLA: snap('ORIGIN', 9.5),
  })).lead, 'ORIGIN');
});

test('v10 normalize audit: prototype-named types keep a string destination', () => {
  for (const type of ['constructor', '__proto__', 'toString']) {
    const n = normalizeOp({ id: 'x', type, dataClass: 'L0' });
    assert.equal(n.type, 'UNKNOWN');
    assert.equal(n.destination, 'UNKNOWN');
  }
});

test('v10 CLI audit: unknown flags and broken ledgers report NG by name', () => {
  const cli = join(commonCore, 's2-capability-ledger', 'src', 'validate-ledger.mjs');
  let flagErr;
  try { execFileSync(process.execPath, [cli, '--bogus'], { encoding: 'utf8' }); }
  catch (e) { flagErr = e; }
  assert.equal(flagErr.status, 1);
  assert.match(String(flagErr.stdout), /UNKNOWN_CLI_FLAG/);
  const dir = mkdtempSync(join(tmpdir(), 'v10-'));
  const ledgerPath = join(dir, 'ledger.json');
  const pinPath = join(dir, 'pin.json');
  writeFileSync(ledgerPath, '{}');
  writeFileSync(pinPath, JSON.stringify({ digest: GENESIS }));
  let broken;
  try {
    execFileSync(process.execPath,
      [cli, ledgerPath, pinPath, '--now=2026-12-31T00:00:00Z'], { encoding: 'utf8' });
  } catch (e) { broken = e; }
  assert.equal(broken.status, 1);
  const out = String(broken.stdout);
  assert.ok(out.indexOf('validation: NG') >= 0
    && out.indexOf('validation: NG') < out.indexOf('shadow:'), out);
});

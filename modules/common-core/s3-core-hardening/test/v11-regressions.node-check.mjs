// v11 external-inspection regressions (Perplexity E-1..E-8, Claude
// H-3/M-1..M-3). E-8: each fixed defect gets a detection test that
// fails on the v11 frozen form, including mutation-style variants
// (endpoint matrix, consent matrix) rather than single examples.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateShareRequest, decideRouting, validateApproval,
  validateCapabilityRecord, isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';
import { decideOps, normalizeOp } from '../src/normalize-decide.mjs';
import { loadLedger, validateLedger, ledgerDigest } from '../../s2-capability-ledger/src/ledger.mjs';

const H = 'a'.repeat(64);
const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');

test('E-1: endpoint format matrix (https public only) in S1 and S3', () => {
  const bad = [
    'http://example.com/x', 'https://user:pass@example.com/x',
    'https://user@example.com/x', 'not a url', 'javascript:alert(1)',
    'https://127.0.0.1/x', 'https://10.0.0.1/x', 'https://172.16.0.1/x',
    'https://192.168.1.1/x', 'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/x', 'https://[::1]/x', 'https://[fe80::1]/x',
    'https://[fd00::1]/x', 'https://[::ffff:127.0.0.1]/x',
    'https://localhost/x', 'https://svc.local/x', 'https://svc.internal/x',
    'https://intranet/x', 'https://example.com/x#frag',
    'https://exa mple.com/x', '', 'https://', 'ftp://example.com/x',
  ];
  for (const ep of bad) {
    assert.equal(isValidEndpoint(ep), false, ep);
    const v = validateShareRequest({
      dataClass: 'L0', destination: 'external', containsSecretValue: false,
      costUsd: 0, payloadHash: H, endpoint: ep,
    });
    assert.ok(v.errors.includes(ep === '' ? 'ENDPOINT_REQUIRED' : 'ENDPOINT_INVALID'),
      `${ep} -> ${v.errors}`);
    if (ep !== '') {
      const d = decideOps([{
        id: 'e', type: 'external-send', destination: 'external', dataClass: 'L0',
        containsSecretValue: false, costUsd: 0, irreversible: true,
        payloadDigest: H, endpoint: ep,
      }], { now: Date.now(), audience: 'ORIGIN' });
      assert.equal(d.decision, 'deny', ep);
      assert.ok(d.reasons.some((r) => r.rule === 'ENDPOINT_INVALID'), ep);
    }
  }
  for (const ep of ['https://endpoint.example.com/x', 'https://api.example.com:8443/v1',
    'https://8.8.8.8/x', 'https://[2606:4700:4700::1111]/x']) {
    assert.equal(isValidEndpoint(ep), true, ep);
  }
  // Missing stays ENDPOINT_REQUIRED (M-2 separation), not INVALID.
  const missing = validateShareRequest({
    dataClass: 'L0', destination: 'external', containsSecretValue: false,
    costUsd: 0, payloadHash: H,
  });
  assert.ok(missing.errors.includes('ENDPOINT_REQUIRED'));
  assert.ok(!missing.errors.includes('ENDPOINT_INVALID'));
});

test('E-3: L2 local consent trio is one rule (top, step, direct, S3)', () => {
  const trio = { itemConsent: true, normalized: true, containsFreeText: false };
  const describe = () => ({ operationType: 'local-read', targetHash: H });
  const opts = { originSystem: 'SOLA', audience: 'SOLA', describeOperation: describe };
  // 8-combination consent matrix: only the full trio passes, everywhere.
  for (let mask = 0; mask < 8; mask++) {
    const flags = {
      itemConsent: !!(mask & 1), normalized: !!(mask & 2),
      containsFreeText: !(mask & 4),
    };
    const pass = mask === 7;
    const top = decideRouting({
      requestId: 'r', artifactKind: 'knowledge', dataClass: 'L2',
      destination: 'local', costUsd: 0, irreversible: false,
      containsSecretValue: false, ...flags,
    }, opts);
    assert.equal(top.status === 'routed', pass, `top mask=${mask}`);
    const step = decideRouting({
      requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'knowledge',
      dataClass: 'L0', costUsd: 0, irreversible: false, containsSecretValue: false,
      steps: [{
        stepId: 's', artifactKind: 'knowledge', dataClass: 'L2',
        destination: 'local', costUsd: 0, irreversible: false,
        containsSecretValue: false, ...flags,
      }],
    }, opts);
    assert.equal(step.status === 'routed', pass, `step mask=${mask} ${step.shareErrors}`);
    const direct = validateShareRequest({
      dataClass: 'L2', destination: 'local', containsSecretValue: false,
      costUsd: 0, ...flags,
    });
    assert.equal(direct.ok, pass, `direct mask=${mask}`);
    const gate = decideOps([{
      id: 'l', type: 'local-read', destination: 'local', dataClass: 'L2',
      containsSecretValue: false, costUsd: 0, irreversible: false, ...flags,
    }], { now: Date.now(), audience: 'SOLA' });
    assert.equal(gate.decision === 'allow', pass, `gate mask=${mask}`);
  }
  assert.ok(trio.itemConsent);
});

test('E-2: WIRING §14 no longer claims composite steps lack endpoint', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  assert.ok(!wiring.includes('現行スキーマに `endpoint` が無く'));
  assert.ok(wiring.includes('## 18.'));
  // And the code fact: a composite external step WITH endpoint reaches
  // approval-required (schema carries endpoint), not a premise deny.
  const d = decideRouting({
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L0', costUsd: 0, irreversible: false, containsSecretValue: false,
    steps: [{
      stepId: 's', artifactKind: 'execution', dataClass: 'L0',
      destination: 'external', costUsd: 0, irreversible: true,
      containsSecretValue: false, payloadHash: H,
      endpoint: 'https://endpoint.example.com/x', approval: { approvalId: 'a1' },
    }],
  }, {
    originSystem: 'ORIGIN', audience: 'ORIGIN',
    describeOperation: (sc) => ({
      operationType: sc === 'step' ? 'external-send' : 'local-read', targetHash: H,
    }),
  });
  assert.equal(d.status, 'approval-required');
});

test('M-1/M-2: identifier caps and reason-code separation', () => {
  assert.equal(normalizeOp({ id: 'i'.repeat(256) }).id.length, 256);
  assert.equal(normalizeOp({ id: 'i'.repeat(257) }).id, null);
  assert.equal(normalizeOp({ approvalId: 'i'.repeat(257) }).approvalId, null);
  const card = {
    approvalId: 'a', audience: 'SOLA', operationType: 'external-send',
    payloadType: 'origin-sola-approval/v1', operationCount: 1, targetHash: H,
    status: 'approved', costUsd: 0,
    issuedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-01T01:00:00Z',
  };
  const opts = {
    now: Date.parse('2026-12-01T00:30:00Z'),
    expectedOperationType: 'external-send', expectedTargetHash: H,
    expectedAudience: 'SOLA',
  };
  const longNonce = validateApproval({ ...card, nonce: 'n'.repeat(257) }, opts);
  assert.ok(longNonce.errors.includes('IDENTIFIER_TOO_LONG:nonce'));
  assert.ok(!longNonce.errors.includes('NONCE_TOO_SHORT'));
  const shortNonce = validateApproval({ ...card, nonce: 'short' }, opts);
  assert.ok(shortNonce.errors.includes('NONCE_TOO_SHORT'));
  const cap = validateCapabilityRecord({
    capabilityId: 'c'.repeat(257), owner: 'ORIGIN', evidenceStage: 'EXECUTED',
    denominator: 1, numerator: 1, passed: true, independent: false,
    unit: 'count', measuredValue: 1, measuredAt: '2026-12-01',
  }, { now: Date.parse('2026-12-02T00:00:00Z') });
  assert.ok(cap.errors.includes('IDENTIFIER_TOO_LONG:capabilityId'));
});

test('E-4: masked sourceRefs are record-specific; duplicates rejected', () => {
  const ledger = loadLedger();
  const refs = ledger.records.flatMap((r) => r.sourceRefs.map((s) => s.locator));
  assert.equal(new Set(refs).size, refs.length, 'every locator distinct');
  // Masked form: locator is the record-specific private-ledger pointer.
  // Real form: locators are the detailed sources themselves; they must
  // still be non-empty and distinct (checked above), not recordId-shaped.
  if (String(ledger.ledgerVersion).endsWith('-masked-public')) {
    for (const r of ledger.records) {
      for (const s of r.sourceRefs) assert.ok(s.locator.includes(r.recordId), s.locator);
    }
  } else {
    for (const r of ledger.records) {
      for (const s of r.sourceRefs) assert.ok(s.locator && s.file, r.recordId);
    }
  }
  const dup = JSON.parse(JSON.stringify(ledger));
  dup.records[0].sourceRefs = [dup.records[0].sourceRefs[0], dup.records[0].sourceRefs[0]];
  const v = validateLedger(dup, {
    now: ledger.asOf, expectedDigest: ledgerDigest(dup),
  });
  assert.ok(v.errors.some((e) => e.includes('SOURCE_REF_DUPLICATE')), v.errors.join(','));
});

test('E-5/M-3: ledger CLI records environment and denominator check state', () => {
  const cli = join(core, 's2-capability-ledger', 'src', 'validate-ledger.mjs');
  // M-02: evaluate at the ledger's own asOf so a refreshed ledger
  // does not self-NG on a hard-coded past instant.
  const run = (extra) => execFileSync(process.execPath,
    [cli, `--now=${loadLedger().asOf}`, ...extra], { encoding: 'utf8' });
  const plain = run([]);
  assert.match(plain, /environment: node=v\d+\.\d+\.\d+ platform=\S+ arch=\S+ timezone=\S+/);
  assert.match(plain, /denominator staleness was NOT checked -- pass --counts=/);
  const dir = mkdtempSync(join(tmpdir(), 'v11-counts-'));
  const countsPath = join(dir, 'counts.json');
  writeFileSync(countsPath, JSON.stringify({ 'shared-s1-core-contract-20261228': 69 }));
  let out = '';
  try { out = run([`--counts=${countsPath}`]); } catch (e) { out = e.stdout; }
  assert.match(out, /staleness was checked against the --counts file/);
  assert.match(out, /STALE_RECORD_DENOMINATOR_68_VS_CURRENT_69/);
});

test('E-6/E-7: CI evidence is explicit and test-output logs are current', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  // CI execution of the suite remains UNVERIFIED until a real run is
  // recorded; the doc must say so, not imply green.
  assert.match(wiring, /CI.*未確認|未確認.*CI/);
  for (const mod of ['s1-core-contract', 's2-capability-ledger', 's3-core-hardening']) {
    const log = readFileSync(join(core, mod, 'test-output.log'), 'utf8');
    assert.match(log, /v25 rebase run/, mod); // 327 form on current main: was v24 isolated pin
    assert.match(log, /environment: node=v\d+/, mod);
    assert.ok(!/tests 75\b/.test(log), `${mod} log must not be the 167-era log`);
  }
});

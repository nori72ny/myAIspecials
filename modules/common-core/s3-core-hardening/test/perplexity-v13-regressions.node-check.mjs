// v13 external-inspection regressions (Perplexity F-1..F-7).
// F-4/F-1/F-5/F-3 cases fail on the v13 frozen form (228): the pure
// allowlist/DNS decision and the three check scripts did not exist,
// and test-output.log was the stale 224 form. F-2/F-7 pin WIRING §20
// obligations; CI evidence and real-data execution remain unobtained.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { decideEndpointDestination } from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = [], cwd = repo) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd, timeout: 120000 });
};

test('F-4: allowlist exact match + all-public DNS answers only', () => {
  const allow = [{ scheme: 'https', host: 'api.example.com', port: 443 }];
  const ok = decideEndpointDestination('https://api.example.com/x',
    { allowlist: allow, dnsAnswers: ['8.8.8.8', '2606:4700:4700::1111'] });
  assert.deepEqual(ok, { allowed: true, reasons: [] });
  const deny = [
    ['https://api.example.com/x', { allowlist: allow, dnsAnswers: ['8.8.8.8', '169.254.169.254'] }, 'DNS_ANSWER_NOT_PUBLIC'],
    ['https://api.example.com/x', { allowlist: allow, dnsAnswers: ['64:ff9b::a9fe:a9fe'] }, 'DNS_ANSWER_NOT_PUBLIC'],
    ['https://api.example.com/x', { allowlist: allow, dnsAnswers: [] }, 'DNS_ANSWERS_REQUIRED'],
    ['https://api.example.com/x', { allowlist: allow }, 'DNS_ANSWERS_REQUIRED'],
    ['https://evil.example.com/x', { allowlist: allow, dnsAnswers: ['8.8.8.8'] }, 'ENDPOINT_NOT_ALLOWLISTED'],
    ['https://api.example.com:8443/x', { allowlist: allow, dnsAnswers: ['8.8.8.8'] }, 'ENDPOINT_NOT_ALLOWLISTED'],
    ['https://api.example.com/x', { allowlist: [{ scheme: 'https', host: '*.example.com' }], dnsAnswers: ['8.8.8.8'] }, 'ENDPOINT_NOT_ALLOWLISTED'],
    ['https://api.example.com/x', { dnsAnswers: ['8.8.8.8'] }, 'ALLOWLIST_REQUIRED'],
    ['http://api.example.com/x', { allowlist: allow, dnsAnswers: ['8.8.8.8'] }, 'ENDPOINT_INVALID'],
    ['https://[64:ff9b::a9fe:a9fe]/x', { allowlist: [{ scheme: 'https', host: '64:ff9b::a9fe:a9fe' }] }, 'ENDPOINT_INVALID'],
  ];
  for (const [ep, opts, reason] of deny) {
    const d = decideEndpointDestination(ep, opts);
    assert.equal(d.allowed, false, ep);
    assert.ok(d.reasons.includes(reason), `${ep} -> ${d.reasons}`);
  }
  // IP-literal allowlisted endpoint needs no DNS answers.
  assert.equal(decideEndpointDestination('https://8.8.8.8/x',
    { allowlist: [{ scheme: 'https', host: '8.8.8.8' }] }).allowed, true);
});

test('F-1: test-output.log files are the current form, not stale', () => {
  const r = run('check-test-output-logs.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /s3-core-hardening: 209\/209 current/); // v21: 199+10
});

test('F-5: ledger deadline is reported read-only, stale exits 2', () => {
  const ledger = join(core, 's2-capability-ledger', 'data', 'capability-ledger.json');
  const before = createHash('sha256').update(readFileSync(ledger)).digest('hex');
  const fresh = run('check-ledger-deadline.mjs', ['--now', '2026-12-31T00:00:00Z']);
  assert.equal(fresh.status, 0, `${fresh.stdout}${fresh.stderr}`);
  assert.match(fresh.stdout, /state=fresh/);
  const stale = run('check-ledger-deadline.mjs', ['--now', '2027-01-06T00:00:00Z']);
  assert.equal(stale.status, 2, `${stale.stdout}${stale.stderr}`);
  assert.match(stale.stdout, /state=STALE/);
  const after = createHash('sha256').update(readFileSync(ledger)).digest('hex');
  assert.equal(after, before, 'deadline check must not rewrite the ledger');
});

test('F-3: form-parity digest detects divergence, names the form', () => {
  const r = run('check-form-parity.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const m = /form=(masked|real) sharedFiles=(\d+) sha256=([0-9a-f]{64})/.exec(r.stdout);
  assert.ok(m, r.stdout);
  assert.equal(run('check-form-parity.mjs', ['--compare', m[3]]).status, 0);
  assert.equal(run('check-form-parity.mjs', ['--compare', '0'.repeat(64)]).status, 1);
});

test('F-6: README, WIRING and runner counts agree (301 / 25 files)', () => {
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 25);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 301);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('301件'), 'doc states 301');
  assert.ok(!readme.includes('224件、期待ファイル15件'), 'stale README count gone');
});

test('F-2/F-7: WIRING §20 states CI, mutation, split and notice duties', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s20 = wiring.slice(wiring.indexOf('## 20.'));
  assert.ok(s20.length > 0, 'WIRING §20 exists');
  for (const needle of ['F-1', 'F-2', 'F-3', 'F-4', 'F-5', 'F-6', 'F-7',
    'CI証拠', '故意失敗', 'mutation-check', 'PR分割', '周知',
    'decideEndpointDestination', '合格ではない']) {
    assert.ok(s20.includes(needle), `§20 mentions ${needle}`);
  }
});

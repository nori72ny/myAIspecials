// v14 external-inspection regressions (Perplexity D-1..D-7).
// D-1 cases fail on the v14 frozen form (234): leading-zero IPv4 was
// judged decimal-public (012.0.0.1, 172.037.0.1) while URL/resolver
// layers read it as octal-private (10.0.0.1, 172.31.0.1), and
// 010.0.0.1 was silently normalised to public 8.0.0.1 as an endpoint
// yet refused as a DNS answer. D-2/D-3/D-5/D-7 pin WIRING §21
// obligations; CI evidence, base rebase, ledger update and wiring
// remain unobtained / not done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  decideEndpointDestination, isCanonicalIpv4, isPublicIpAddress,
  isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};

test('D-1: leading-zero IPv4 is non-canonical and never public', () => {
  for (const v of ['012.0.0.1', '172.037.0.1', '010.0.0.1', '08.8.8.8',
    '8.8.8.08', '00.8.8.8', '0177.0.0.1', '0x7f.0.0.1', '2130706433',
    '127.1', '::ffff:012.0.0.1', '::ffff:172.037.0.1']) {
    assert.equal(isPublicIpAddress(v), false, v);
  }
  for (const v of ['012.0.0.1', '08.8.8.8', '8.8.8.08', '0177.0.0.1']) {
    assert.equal(isCanonicalIpv4(v), false, v);
  }
  // Canonical forms keep their previous judgement (no over-refusal).
  assert.equal(isCanonicalIpv4('8.8.8.8'), true);
  assert.equal(isCanonicalIpv4('0.0.0.0'), true);
  assert.equal(isPublicIpAddress('8.8.8.8'), true);
  assert.equal(isPublicIpAddress('10.0.0.1'), false);
  assert.equal(isPublicIpAddress('::ffff:8.8.8.8'), true);
});

test('D-1: endpoint, allowlist and DNS answer use the same canonical rule', () => {
  for (const u of ['https://012.0.0.1/', 'https://010.0.0.1/',
    'https://172.037.0.1/', 'https://08.8.8.8/',
    'https://[::ffff:012.0.0.1]/']) {
    assert.equal(isValidEndpoint(u), false, u);
  }
  assert.equal(isValidEndpoint('https://8.8.8.8/'), true);
  // The v14 bypass: a leading-zero DNS answer must deny, not allow.
  const bypass = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['012.0.0.1'],
  });
  assert.equal(bypass.allowed, false);
  assert.ok(bypass.reasons.includes('DNS_ANSWER_NOT_PUBLIC'));
  // A non-canonical allowlist entry never matches a canonical host.
  const entry = decideEndpointDestination('https://8.8.8.8/', {
    allowlist: [{ scheme: 'https', host: '08.8.8.8' }],
  });
  assert.equal(entry.allowed, false);
  assert.ok(entry.reasons.includes('ENDPOINT_NOT_ALLOWLISTED'));
});

test('D-4: ledger STALE names its reason; redacted expiry is not plain fresh', () => {
  // Bundled ledger is masked in ORIGIN and real in SOLA: at the fixed
  // clock both are inside the window, but only the masked form may
  // report redacted-unknown; the real form reports plain fresh here
  // (its expiresAt deadline is later that day). Form-aware so the
  // shared suite passes in BOTH forms (push-time parity correction).
  const bundledAsOf = JSON.parse(readFileSync(join(core,
    's2-capability-ledger', 'data', 'capability-ledger.json'), 'utf8')).asOf;
  const bundled = run('check-ledger-deadline.mjs', ['--now', bundledAsOf]);
  assert.equal(bundled.status, 0, `${bundled.stdout}${bundled.stderr}`);
  assert.match(bundled.stdout, /staleReason=none/);
  if (/expiresAtRedacted=[1-9]/.test(bundled.stdout)) {
    assert.match(bundled.stdout, /state=fresh-with-redacted-unknown/);
  } else {
    assert.match(bundled.stdout, /expiresAtRedacted=0 state=fresh /);
  }
  // Redacted fixture: window-fresh but expiry unjudged is never
  // plain fresh, in either form.
  const rdir = mkdtempSync(join(tmpdir(), 'v14-ledger-redacted-'));
  const rfixture = join(rdir, 'ledger.json');
  writeFileSync(rfixture, JSON.stringify({
    asOf: '2026-12-31T00:00:00Z', records: [
      { recordId: 'fixture-redacted', measuredAt: '2026-12-30T00:00:00Z', expiresAtRedacted: true },
    ] }));
  const redacted = run('check-ledger-deadline.mjs',
    ['--now', '2026-12-31T00:00:00Z', '--ledger', rfixture]);
  assert.equal(redacted.status, 0, `${redacted.stdout}${redacted.stderr}`);
  assert.match(redacted.stdout, /state=fresh-with-redacted-unknown/);
  assert.match(redacted.stdout, /staleReason=none/);
  // Window fixture (bundled real form goes STALE by expiresAt first,
  // so the window reason is pinned on a fixture, not the bundle).
  const wdir = mkdtempSync(join(tmpdir(), 'v14-ledger-window-'));
  const wfixture = join(wdir, 'ledger.json');
  writeFileSync(wfixture, JSON.stringify({
    asOf: '2026-12-31T00:00:00Z', records: [
      { recordId: 'fixture-window', measuredAt: '2026-12-06T00:00:00Z', expiresAtRedacted: true },
    ] }));
  const window = run('check-ledger-deadline.mjs',
    ['--now', '2027-01-06T00:00:00Z', '--ledger', wfixture]);
  assert.equal(window.status, 2);
  assert.match(window.stdout, /state=STALE staleReason=window-30d/);
  // Real-form shape: fresh measuredAt but a passed expiresAt is STALE
  // for the expiresAt reason, and the check stays read-only.
  const dir = mkdtempSync(join(tmpdir(), 'v14-ledger-'));
  const fixture = join(dir, 'ledger.json');
  writeFileSync(fixture, JSON.stringify({
    asOf: '2026-12-31T00:00:00Z', records: [
      { recordId: 'fixture-expired', measuredAt: '2026-12-30T00:00:00Z', expiresAt: '2026-12-30T12:00:00Z' },
    ] }));
  const before = createHash('sha256').update(readFileSync(fixture)).digest('hex');
  const expired = run('check-ledger-deadline.mjs',
    ['--now', '2026-12-31T00:00:00Z', '--ledger', fixture]);
  assert.equal(expired.status, 2, `${expired.stdout}${expired.stderr}`);
  assert.match(expired.stdout, /state=STALE staleReason=expiresAt/);
  assert.equal(createHash('sha256').update(readFileSync(fixture)).digest('hex'), before);
});

test('D-6: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  // Inside a mutant copy this file is the kill target; spawning the
  // mutation check again would recurse. Declaration count only there.
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-2/D-3: WIRING §21 keeps CI evidence unobtained and base-red open', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s21 = wiring.slice(wiring.indexOf('## 21.'));
  assert.ok(s21.length > 0, 'WIRING §21 exists');
  for (const needle of ['D-2', 'D-3', 'CI証拠', '未取得', '403',
    'rebase', 'base赤', '故意失敗', 'CI証拠と言わない']) {
    assert.ok(s21.includes(needle), `§21 mentions ${needle}`);
  }
});

test('D-5/D-7: WIRING §21 keeps wiring unwired and published parts separate', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s21 = wiring.slice(wiring.indexOf('## 21.'));
  for (const needle of ['D-5', 'D-7', '未配線', '接続固定', 'TLS SNI',
    '既定OFF', '本番公開済み', 'Draft', '合格ではない']) {
    assert.ok(s21.includes(needle), `§21 mentions ${needle}`);
  }
});

test('D-1..D-7: counts agree at 343 / 30 files with v14 provenance', () => {
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v14 D-1..D-7 +7'), 'runner provenance');
  assert.ok(wiring.includes('isCanonicalIpv4'), '§21 names the single source');
});

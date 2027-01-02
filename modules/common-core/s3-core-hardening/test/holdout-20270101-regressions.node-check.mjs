// Holdout regressions (2027-01-01, pre-external-inspection prep).
// Unseen cases probed against the v21 frozen form (291) before the
// v21 package is sent out: every case below was judged allowed /
// silently dropped / ignored there (repro log kept with the prep
// record). This is internal holdout evidence only -- not an
// external inspection, not CI evidence, not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  isValidEndpoint, decideEndpointDestination, isPublicIpAddress,
  snapshotFrozen,
} from '../../s1-core-contract/src/validator.mjs';
import { canonicalize } from '../src/canonical.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = [], cwd = repo) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(cwd, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd, timeout: 120000 });
};

test('H-1: empty fragment/query and impossible TLDs are refused; real forms keep judgement', () => {
  for (const e of ['https://endpoint.example.com/#',
    'https://endpoint.example.com/?', 'https://a.b/',
    'https://example.c/', 'https://example.1a/',
    'https://example.a1/']) {
    assert.equal(isValidEndpoint(e), false, e);
  }
  const denied = decideEndpointDestination('https://a.b/', {
    allowlist: [{ scheme: 'https', host: 'a.b' }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(denied.allowed, false);
  for (const e of ['https://endpoint.example.com/',
    'https://endpoint.example.com/?x=1',
    'https://endpoint.example.co/',
    'https://endpoint.example.xn--p1ai/']) {
    assert.equal(isValidEndpoint(e), true, e);
  }
});

test('H-2: bracketed IPv4 DNS answers fail closed; bracketed IPv6 keeps judgement', () => {
  assert.equal(isPublicIpAddress('[8.8.8.8]'), false);
  assert.equal(isPublicIpAddress('8.8.8.8]'), false);
  assert.equal(isPublicIpAddress('[2001:4860:4860::8888]'), true);
  assert.equal(isPublicIpAddress('[::1]'), false);
  assert.equal(isPublicIpAddress('8.8.8.8'), true);
});

test('H-3: canonicalize refuses hidden properties and lone surrogates by name', () => {
  const sym = Symbol('x');
  const nonEnum = { a: 1 };
  Object.defineProperty(nonEnum, 'evil', { value: 2, enumerable: false });
  const arrExtra = [1, 2]; arrExtra.evil = 3;
  for (const v of [{ a: 1, [sym]: 2 }, nonEnum, arrExtra]) {
    assert.throws(() => canonicalize(v), /HIDDEN_PROPERTY/);
  }
  assert.throws(() => canonicalize('\ud800'), /LONE_SURROGATE/);
  assert.throws(() => canonicalize({ ['\udc00']: 1 }), /LONE_SURROGATE/);
  assert.equal(canonicalize({ a: [1, 2] }), '{"a":[1,2]}');
  assert.equal(canonicalize('é'), '"é"');
});

test('H-4: snapshot refuses hidden properties instead of dropping them', () => {
  const sym = Symbol('x');
  const nonEnum = { a: 1 };
  Object.defineProperty(nonEnum, 'evil', { value: 2, enumerable: false });
  const arrExtra = [1, 2]; arrExtra.evil = 3;
  const arrSym = [1]; arrSym[Symbol.iterator] = function* () { yield 9; };
  for (const v of [{ a: 1, [sym]: 2 }, nonEnum, arrExtra, arrSym]) {
    assert.throws(() => snapshotFrozen(v),
      (e) => e.code === 'HIDDEN_PROPERTY');
  }
  assert.deepEqual(snapshotFrozen({ a: [1, 2] }), { a: [1, 2] });
});

test('H-5: runner, mutation and log-check refuse unknown arguments', () => {
  for (const script of ['run-common-core-tests.mjs',
    'mutation-check.mjs', 'check-test-output-logs.mjs']) {
    const r = run(script, ['--bogus']);
    assert.equal(r.status, 1, script);
    assert.match(r.stderr, /FAIL: bad argument/, script);
  }
});

test('H-6: parity check refuses non-regular files instead of blocking on them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'holdout-parity-'));
  cpSync(join(repo, 'modules'), join(dir, 'modules'), { recursive: true });
  cpSync(join(repo, 'scripts'), join(dir, 'scripts'), { recursive: true });
  const fifo = join(dir, 'modules', 'common-core', 'pipe.fifo');
  const mk = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  assert.equal(mk.status, 0, mk.stderr);
  const r = run('check-form-parity.mjs', [], dir);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /non-regular file refused/);
});

test('H-7: WIRING section 29 records the holdout prep and its limits', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s28 = wiring.slice(wiring.indexOf('## 29.'));
  assert.ok(s28.length > 0, 'WIRING section 29 exists');
  for (const needle of ['H-1', 'H-6', '未見', '外部検査ではない',
    '合格ではない', 'push', '費用$0']) {
    assert.ok(s28.includes(needle), `section 29 mentions ${needle}`);
  }
});

test('H-8: counts agree at 335 / 29 with holdout provenance', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 29);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 335);
  for (const doc of [readme, wiring]) {
    assert.ok(doc.includes('335件'), 'doc states 319');
  }
  assert.ok(runner.includes('holdout 2027-01-01 H-1..H-8 +8'),
    'runner provenance');
});

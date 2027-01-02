// v25 external-inspection regressions (Perplexity major-1).
// The v25 inspection failed with one major finding: in a caller
// environment carrying FORCE_COLOR / CLICOLOR_FORCE the 327/327
// evidence collapsed (A4 7.5 / A5 8.0 / A7 7.5, A1-A3/A6
// unjudgeable). Reproduced on the v25 form: ANSI codes in
// node --test summary lines break the runner count parse
// (tests=null); the v23 D-1 pinning stripped FORCE_COLOR only, so
// CLICOLOR_FORCE/CLICOLOR survived into every runner test child;
// and only the runner/mutation pinned at all -- deadline, parity,
// log-check and validate-ledger ran the caller's NODE_OPTIONS
// preload inside the evidence process. The fix is one shared
// module (scripts/pin-env.mjs) used by every evidence entry
// point and every child spawn, plus ANSI-tolerant count parsing.
// The Perplexity body was not retrieved in this isolated work, so
// detail beyond the headings is the coordinator's summary and
// must be re-triaged against the body. CI evidence remains
// unobtained. Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  HOSTILE_ENV_KEYS, needsPin, pinnedEnv, stripAnsi,
} from '../../../../scripts/pin-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const ENTRY_POINTS = ['scripts/run-common-core-tests.mjs',
  'scripts/mutation-check.mjs', 'scripts/check-ledger-deadline.mjs',
  'scripts/check-form-parity.mjs', 'scripts/check-test-output-logs.mjs',
  'modules/common-core/s2-capability-ledger/src/validate-ledger.mjs'];
const spawn = (argv, envExtra = {}) => {
  const env = { ...process.env, ...envExtra };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, argv,
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};
const ESC = '\x1b';

test('major-1: shared pin list covers FORCE_COLOR and CLICOLOR_FORCE', () => {
  for (const k of ['NODE_OPTIONS', 'NODE_PATH', 'FORCE_COLOR',
    'CLICOLOR_FORCE', 'CLICOLOR']) {
    assert.ok(HOSTILE_ENV_KEYS.includes(k), `hostile key pinned: ${k}`);
    assert.equal(needsPin({ [k]: '1' }), true, `${k} triggers pin`);
    assert.equal(needsPin({ [k]: '0' }), true,
      `${k}=0 still triggers pin (meaning differs per tool)`);
  }
  assert.equal(needsPin({}), false, 'clean env needs no pin');
  assert.equal(needsPin({ TZ: 'UTC' }), false, 'UTC needs no pin');
  assert.equal(needsPin({ TZ: 'Asia/Tokyo' }), true, 'non-UTC TZ pins');
  assert.equal(needsPin({ FORCE_COLOR: '' }), false,
    'empty value does not force colour');
});

test('major-1: pinnedEnv strips colour/injection and cannot be unpinned', () => {
  const env = pinnedEnv({
    FORCE_COLOR: '1', CLICOLOR_FORCE: '1', CLICOLOR: '1',
    NODE_OPTIONS: '--require x', NODE_PATH: '/x',
    NODE_TEST_CONTEXT: 'child', TZ: 'Asia/Tokyo', KEEP: 'yes',
    COMMON_CORE_ENV_PINNED: '1', COMMON_CORE_ENV_PIN_DEPTH: '1',
  }, { FORCE_COLOR: '3', NO_COLOR: '0', TZ: 'Asia/Tokyo',
    COMMON_CORE_MUTATION_NESTED: '1' });
  for (const k of [...HOSTILE_ENV_KEYS, 'NODE_TEST_CONTEXT',
    'COMMON_CORE_ENV_PINNED', 'COMMON_CORE_ENV_PIN_DEPTH']) {
    assert.equal(env[k], undefined, `${k} stripped`);
  }
  assert.equal(env.NO_COLOR, '1');
  assert.equal(env.TZ, 'UTC');
  assert.equal(env.LC_ALL, 'C');
  assert.equal(env.KEEP, 'yes', 'unrelated variables survive');
  assert.equal(env.COMMON_CORE_MUTATION_NESTED, '1', 'extra survives');
});

test('major-1: every evidence entry point uses the shared pin, none copies it', () => {
  for (const rel of ENTRY_POINTS) {
    const src = readFileSync(join(repo, rel), 'utf8');
    assert.ok(src.includes('ensurePinnedEnv(import.meta.url)'),
      `${rel} calls shared ensurePinnedEnv`);
    assert.ok(src.includes('pin-env.mjs'), `${rel} imports shared module`);
    assert.ok(!/delete (childEnv|pinnedEnv|env)\.(FORCE_COLOR|NODE_OPTIONS)/.test(src),
      `${rel} carries no copy-pasted pinning list`);
    // Node-major guard stays ahead of the pin so an unsupported
    // major fails closed even under a version-faking preload.
    assert.ok(src.indexOf('SUPPORTED_NODE_MAJORS')
      < src.indexOf('ensurePinnedEnv(import.meta.url)'),
      `${rel} guards Node major before pinning`);
  }
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  assert.ok(runner.includes('const childEnv = pinnedEnv();'),
    'runner children use shared pinnedEnv');
  const mutation = readFileSync(
    join(repo, 'scripts/mutation-check.mjs'), 'utf8');
  assert.ok(mutation.includes("pinnedEnv(process.env, { COMMON_CORE_MUTATION_NESTED: '1' })"),
    'mutation children use shared pinnedEnv');
});

test('major-1: staged runner under FORCE_COLOR/CLICOLOR_FORCE stays plain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v25-runner-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const f of ['run-common-core-tests.mjs', 'pin-env.mjs']) {
    copyFileSync(join(repo, 'scripts', f), join(dir, 'scripts', f));
  }
  const runnerSrc = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const expected = [...runnerSrc.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)]
    .map((m) => [m[2], Number(m[3])]);
  assert.equal(expected.length, 30);
  for (const [f, min] of expected) {
    const full = join(dir, 'modules', 'common-core', f);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, "import { test } from 'node:test';\n"
      + "console.log('CHILDENV FORCE_COLOR=' + process.env.FORCE_COLOR"
      + " + ' CLICOLOR_FORCE=' + process.env.CLICOLOR_FORCE"
      + " + ' CLICOLOR=' + process.env.CLICOLOR);\n"
      + Array.from({ length: min }, (_, i) => `test('dummy ${i}', () => {});`)
        .join('\n') + '\n');
  }
  const r = spawn([join(dir, 'scripts', 'run-common-core-tests.mjs')], {
    FORCE_COLOR: '1', CLICOLOR_FORCE: '1', CLICOLOR: '1',
    TZ: 'America/New_York',
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(!r.stdout.includes(ESC), 'no ANSI codes in evidence output');
  assert.match(r.stdout, /running 30 test file\(s\)/);
  assert.match(r.stdout, /\[common-core\] total 343\/343/);
  const childLines = r.stdout.split('\n')
    .filter((l) => l.startsWith('CHILDENV'));
  assert.equal(childLines.length, 30, 'every test child reported its env');
  for (const l of childLines) {
    assert.equal(l, 'CHILDENV FORCE_COLOR=undefined'
      + ' CLICOLOR_FORCE=undefined CLICOLOR=undefined', l);
  }
});

test('major-1: light entry points re-exec pinned under hostile env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v25-preload-'));
  const preload = join(dir, 'marker.cjs');
  writeFileSync(preload, "console.log('PRELOAD-MARKER');\n");
  const hostile = {
    FORCE_COLOR: '1', CLICOLOR_FORCE: '1', CLICOLOR: '1',
    TZ: 'America/New_York',
    NODE_OPTIONS: `--require ${preload}`,
  };
  const cases = [
    [['scripts/check-test-output-logs.mjs'], /current/],
    [['scripts/check-form-parity.mjs'], /\[form-parity\] form=/],
    [['scripts/check-ledger-deadline.mjs', '--now', '2027-01-02T00:00:00Z'],
      /\[ledger-deadline\] records=23 /],
    [['modules/common-core/s2-capability-ledger/src/validate-ledger.mjs',
      '--now=2027-01-02T02:50:00+09:00'], /validation: OK/],
  ];
  for (const [argv, needle] of cases) {
    const r = spawn([join(repo, argv[0]), ...argv.slice(1)], hostile);
    assert.equal(r.status, 0, `${argv[0]}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, needle, argv[0]);
    assert.ok(!`${r.stdout}${r.stderr}`.includes(ESC),
      `${argv[0]} output carries no ANSI`);
    // Preload runs once in the pre-pin process only; the pinned
    // re-exec that produces the evidence must not run it again.
    assert.equal(r.stdout.split('PRELOAD-MARKER').length - 1, 1,
      `${argv[0]} preload ran only pre-pin`);
  }
  // validate-ledger prints its timezone: pinned evidence says UTC
  // even though the caller asked for America/New_York.
  const v = spawn([join(repo,
    'modules/common-core/s2-capability-ledger/src/validate-ledger.mjs'),
  '--now=2027-01-02T02:50:00+09:00'], hostile);
  assert.match(v.stdout, /timezone=UTC/, v.stdout);
});

test('major-1: count parse survives ANSI summary lines (stripAnsi)', () => {
  const coloured = `${ESC}[34mℹ tests 335${ESC}[39m\n`
    + `${ESC}[34mℹ pass 335${ESC}[39m\n`;
  const count = (text, label) => {
    const all = [...text.matchAll(
      new RegExp(`^[^\\n]*\\b${label} (\\d+)\\s*$`, 'gm'))];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  assert.equal(count(coloured, 'tests'), null,
    'raw ANSI summary collapses the parse (the v25 failure)');
  assert.equal(count(stripAnsi(coloured), 'tests'), 335);
  assert.equal(count(stripAnsi(coloured), 'pass'), 335);
  assert.equal(stripAnsi('plain'), 'plain');
  assert.equal(stripAnsi(null), '');
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  assert.ok(runner.includes('stripAnsi(r.stdout)'),
    'runner parses counts from ANSI-stripped output');
});

test('major-1: mutation check covers thirty-three mutants incl. CLICOLOR pin', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33,
    'thirty-three mutants declared');
  assert.ok(src.includes('CLICOLOR_FORCE pin removed (major-1 v25)'),
    'clicolor mutant declared');
  assert.ok(src.includes("file: 'scripts/pin-env.mjs'"),
    'env mutants target the shared module');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = spawn([join(repo, 'scripts', 'mutation-check.mjs')], {
    FORCE_COLOR: '1', CLICOLOR_FORCE: '1',
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33,
    r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
  assert.ok(!r.stdout.includes(ESC), 'mutation evidence carries no ANSI');
});

test('major-1: WIRING section 35 records the colour-env fix; counts 335/29', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s35 = wiring.slice(wiring.indexOf('## 35.'));
  assert.ok(s35.length > 0, 'WIRING section 35 exists');
  assert.ok(wiring.indexOf('## 34.') < wiring.indexOf('## 35.'),
    'section 35 follows section 34 (no collision)');
  for (const needle of ['重大1', 'FORCE_COLOR', 'CLICOLOR_FORCE',
    'pin-env.mjs', 'ensurePinnedEnv', '335件', '29ファイル',
    '327維持', 'ANSI', 'tests=null', '全証拠入口6件',
    '外部再検査まで言わない', 'CI証拠は未取得', '未配線',
    'マージ・公開・Draft解除しない', '費用$0', '合格ではない']) {
    assert.ok(s35.includes(needle), `section 35 mentions ${needle}`);
  }
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[3]), 0), 343);
  assert.ok(readme.includes('343件'), 'README states 343');
  assert.ok(runner.includes('Perplexity v25 major-1 +8'),
    'runner provenance');
});

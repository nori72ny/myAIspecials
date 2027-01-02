// v24 external-inspection regressions (Perplexity major-1).
// The v24 inspection failed with one major finding: 319/319 could
// not be reproduced by the third party because the inspector's
// sandbox runs Node 20 and every evidence entry point pinned
// SUPPORTED_NODE_MAJORS = [22, 24], rejecting the run before a
// single test executed (A1-A4 unjudgeable). The suite uses no
// post-20 API: a direct Node v20.19.5 run of the 319 form failed
// only through the guard/meta-pin cascade. These tests pin the
// widened [20, 22, 24] support (measured on 20 and 24, 22 still
// unmeasured), keep unsupported majors fail-closed, and pin the
// concrete CI primary-evidence procedure in WIRING section 34
// (renumbered from 33 on the current-main rebase: section 33 is
// the merged bypass-closure section and must not be overwritten).
// CI evidence itself remains unobtained. Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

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

test('major-1: every evidence entry point supports Node 20/22/24', () => {
  for (const rel of ENTRY_POINTS) {
    const src = readFileSync(join(repo, rel), 'utf8');
    assert.ok(src.includes('const SUPPORTED_NODE_MAJORS = [20, 22, 24];'),
      `${rel} supports Node 20 (third-party reproduction)`);
    // (mutation-check legitimately contains the old pin as a mutant)
  }
  for (const mod of ['s1-core-contract', 's2-capability-ledger',
    's3-core-hardening']) {
    const pkg = JSON.parse(readFileSync(
      join(core, mod, 'package.json'), 'utf8'));
    assert.equal(pkg.engines?.node, '20.x || 22.x || 24.x',
      `${mod} engines`);
  }
  const major = Number(process.versions.node.split('.')[0]);
  assert.ok([20, 22, 24].includes(major), `current node ${process.version}`);
});

test('major-1: light evidence entry points run on the current major', () => {
  // On the inspector's Node 20 these all exited 1 with
  // "unsupported node major" before doing any work.
  const cases = [
    [['scripts/check-test-output-logs.mjs'], /current/],
    [['scripts/check-form-parity.mjs'], /\[form-parity\] form=/],
    [['scripts/check-ledger-deadline.mjs', '--now', '2027-01-02T00:00:00Z'],
      /\[ledger-deadline\] records=23 /],
    [['modules/common-core/s2-capability-ledger/src/validate-ledger.mjs',
      '--now=2027-01-02T02:50:00+09:00'], /validation: OK/],
  ];
  for (const [argv, needle] of cases) {
    const r = spawn([join(repo, argv[0]), ...argv.slice(1)]);
    assert.equal(r.status, 0, `${argv[0]}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, needle, argv[0]);
    assert.ok(!`${r.stdout}${r.stderr}`.includes('unsupported node major'),
      argv[0]);
  }
});

test('major-1: runner reproduces the full staged suite on this major', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v24-runner-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'),
    join(dir, 'scripts', 'run-common-core-tests.mjs'));
  copyFileSync(join(repo, 'scripts', 'pin-env.mjs'),
    join(dir, 'scripts', 'pin-env.mjs')); // v25: shared env pinning
  const runnerSrc = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const expected = [...runnerSrc.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)]
    .map((m) => [m[2], Number(m[3])]);
  assert.equal(expected.length, 30);
  for (const [f, min] of expected) {
    const full = join(dir, 'modules', 'common-core', f);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, "import { test } from 'node:test';\n"
      + Array.from({ length: min }, (_, i) => `test('dummy ${i}', () => {});`)
        .join('\n') + '\n');
  }
  const r = spawn([join(dir, 'scripts', 'run-common-core-tests.mjs')]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /running 30 test file\(s\)/);
  assert.match(r.stdout,
    new RegExp(`environment: node=v${process.versions.node.split('.')[0]}\\.`));
  assert.match(r.stdout, /\[common-core\] total 343\/343/); // v25 form
});

test('major-1: unsupported majors still fail closed (widening is not removal)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v24-fake-node-'));
  const preload = join(dir, 'fake18.cjs');
  writeFileSync(preload,
    "Object.defineProperty(process.versions, 'node', { value: '18.19.0' });\n"
    + "Object.defineProperty(process, 'version', { value: 'v18.19.0' });\n");
  const r = spawn([join(repo, 'scripts', 'check-ledger-deadline.mjs')],
    { NODE_OPTIONS: `--require ${preload}` });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /unsupported node major \(v18\.19\.0\)/);
  assert.match(r.stderr, /supported majors are 20, 22, 24/);
  assert.ok(!r.stdout.includes('state=fresh'), r.stdout);
});

test('major-1: mutation check covers thirty-three mutants incl. the Node 20 pin', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33,
    'thirty-three mutants declared');
  assert.ok(src.includes('Node 20 reproduction pin removed (major-1 v24)'),
    'node-20 mutant declared');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = spawn([join(repo, 'scripts', 'mutation-check.mjs')]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33,
    r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('CI: WIRING section 34 concretises primary-evidence retrieval', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s34 = wiring.slice(wiring.indexOf('## 34.'));
  assert.ok(s34.length > 0, 'WIRING section 34 exists');
  assert.ok(wiring.indexOf('## 33. 残る迂回経路の遮断') !== -1
    && wiring.indexOf('## 33.') < wiring.indexOf('## 34.'),
    'section 33 stays the bypass-closure section (no collision)');
  for (const needle of ['gh run list', 'gh run view', '--log',
    'head SHA', 'base SHA', '故意失敗', 'artifact', 'sha256',
    '20／22／24マトリクス', '403', 'CI証拠は未取得',
    'CI証拠と言わない', 'total 327/327', 'environment: node=',
    '演繹', 'マージ・公開しない', '費用$0', '合格ではない']) {
    assert.ok(s34.includes(needle), `section 34 mentions ${needle}`);
  }
});

test('major-1: WIRING section 34 records Node 20 measurement honestly', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s34 = wiring.slice(wiring.indexOf('## 34.'));
  for (const needle of ['重大1', '第三者再現', 'Node 20',
    'v20.19.5', '327/327', '[20, 22, 24]', 'fail closed',
    'Node 22は未実測', 'A1〜A4', '判断できなかった',
    '外部再検査まで言わない', '実データ形', '未配線']) {
    assert.ok(s34.includes(needle), `section 34 mentions ${needle}`);
  }
});

test('major-1: counts agree at 343 / 30 with v24 provenance', () => {
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[3]), 0), 343);
  assert.ok(readme.includes('343件'), 'README states 343');
  assert.ok(readme.includes('20.x／22.x／24.x'), 'README states Node range');
  assert.ok(runner.includes('Perplexity v24 major-1 +8'),
    'runner provenance');
});

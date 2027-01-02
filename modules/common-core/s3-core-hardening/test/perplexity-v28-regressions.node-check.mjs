// v28 external-inspection regressions (Perplexity D1..D4).
// v28: fail, 351/351 reproduced by the inspector on Node 20.
// Headings only (body not retrieved here; session
// bfe9f798-fcbd-4435-a47d-b9a7bd0e5bc2): D1 log proof,
// D2 counts-comparison zero display, D3 CI-proposal evidence,
// D4 document references. Reproduced on the 351 form before the
// fix: a staged s3 log with a substring name ('contract'), a
// masked->real form swap in the header, 0ms duration with a fake
// platform/arch, or shuffled pass lines all passed
// check-test-output-logs as "current"; the CI proposal total
// grep 'total ([0-9]+)/\1' accepted 0/0 and 1/1, so a zero or
// shrunk run read as CI evidence. D3 (CI primary evidence,
// failure 3, job logs unobtained, unpinned actions in the
// proposal) cannot be closed in isolation; section 38 records
// acceptance and keeps it open. Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const spawn = (argv, cwd = repo) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, argv,
    { encoding: 'utf8', env, cwd, timeout: 120000 });
};
const tamperTrial = (mutate) => {
  const dir = mkdtempSync(join(tmpdir(), 'v28-log-'));
  cpSync(repo, dir, { recursive: true });
  const logPath = join(dir,
    'modules/common-core/s3-core-hardening/test-output.log');
  const lines = readFileSync(logPath, 'utf8').split('\n')
    .filter((l) => l.length > 0);
  mutate(lines);
  writeFileSync(logPath, `${lines.join('\n')}\n`);
  return spawn([join(dir, 'scripts/check-test-output-logs.mjs')], dir);
};

test('D1: log check requires exact titles, not substrings', () => {
  const r = tamperTrial((lines) => { lines[2] = '✔ contract (1ms)'; });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /FAIL s3-core-hardening/);
  assert.match(r.stderr, /exactTitlesOk=false/);
});

test('D1: log check binds header form and sane environment', () => {
  const swapped = tamperTrial((lines) => {
    lines[0] = lines[0].replace('masked form', 'real form');
  });
  // In the real-data form the pristine header already says real;
  // swap the other way there. Either mismatch must fail.
  const r = swapped.status === 1 ? swapped : tamperTrial((lines) => {
    lines[0] = lines[0].replace('real form', 'masked form');
  });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  const fake = tamperTrial((lines) => {
    lines[1] = 'environment: node=v24.0.0 platform=plan9 arch=mips timezone=UTC';
    lines[2] = lines[2].replace(/\(\d+(?:\.\d+)?ms\)$/, '(0ms)');
  });
  assert.equal(fake.status, 1, `${fake.stdout}${fake.stderr}`);
});

test('D1: log check requires declaration order, not any order', () => {
  const r = tamperTrial((lines) => {
    [lines[2], lines[3]] = [lines[3], lines[2]];
  });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /exactTitlesOk=false/);
});

test('D2: CI total gate is exact 367/367, never 0/0 or shrunk', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s38 = wiring.slice(wiring.indexOf('## 38.'));
  assert.ok(s38.includes("grep -E '^\\[common-core\\] total 367/367$'"),
    'section 38 pins the exact-total grep');
  assert.ok(!s38.includes("grep -E '^\\[common-core\\] total ([0-9]+)"),
    'zero/shrunk-accepting backreference grep removed');
  for (const line of ['[common-core] total 0/0',
    '[common-core] total 1/1', '[common-core] total 366/366']) {
    assert.ok(!/^\[common-core\] total 367\/367$/.test(line),
      `${line} must not pass the gate`);
  }
  assert.ok(/^\[common-core\] total 367\/367$/
    .test('[common-core] total 367/367'));
});

test('D3: CI proposal evidence acceptance is explicit and blocking', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s38 = wiring.slice(wiring.indexOf('## 38.'));
  for (const needle of ['if-no-files-found: error',
    'check-test-output-logs.mjs', 'check-form-parity.mjs',
    'check-ledger-deadline.mjs', 'mutation-check.mjs',
    'timezone=UTC', '故意失敗', 'head／base',
    '未固定アクション', 'push禁止']) {
    assert.ok(s38.includes(needle), `section 38 mentions ${needle}`);
  }
});

test('D4: document references resolve (sections, files, counts)', () => {
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const sep = readFileSync(join(core, 'DATA_SEPARATION.md'), 'utf8');
  const s3readme = readFileSync(join(core, 's3-core-hardening/README.md'),
    'utf8');
  assert.ok(readme.includes('367件') && readme.includes('期待ファイル33件'));
  assert.ok(readme.includes('§34〜§39'), 'README section range current');
  assert.ok(sep.includes('59共有ファイル'), 'parity scope current');
  assert.ok(s3readme.includes('31ファイル'), 's3 file count current');
  const headings = new Set([...wiring.matchAll(/^## (\d+)\./gm)]
    .map((m) => m[1]));
  for (const doc of [readme, sep]) {
    for (const m of doc.matchAll(/§(\d+)/g)) {
      assert.ok(headings.has(m[1]), `referenced section ${m[1]} exists`);
    }
  }
  for (const rel of ['scripts/run-common-core-tests.mjs',
    'scripts/pin-env.mjs', 'scripts/check-test-output-logs.mjs',
    'scripts/check-form-parity.mjs', 'scripts/mutation-check.mjs',
    'modules/common-core/WIRING_REQUIREMENTS.md',
    'modules/common-core/DATA_SEPARATION.md']) {
    assert.ok(existsSync(join(repo, rel)), `referenced file ${rel} exists`);
  }
});

test('D3: CI failure and proposal limits stay open, not a pass', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s38 = wiring.slice(wiring.indexOf('## 38.'));
  for (const needle of ['failure 3', 'ジョブログ未取得',
    'CI一次証拠は未取得', '合格ではない', '本文未取得']) {
    assert.ok(s38.includes(needle), `section 38 mentions ${needle}`);
  }
  assert.ok(!s38.includes('CI証拠を取得済み'), 'no false CI claim');
});

test('D1..D4 (v28): mutation covers thirty-seven mutants; counts 367/33', () => {
  const src = readFileSync(join(repo, 'scripts/mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 37,
    'thirty-seven mutants declared');
  assert.ok(src.includes('log-check exact-title guard removed (D1 v28)'),
    'exact-title mutant declared');
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)];
  assert.equal(mins.length, 33);
  assert.equal(mins.reduce((s, x) => s + Number(x[3]), 0), 367);
  assert.ok(runner.includes('Perplexity v28 D1..D4 +8'),
    'runner provenance');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = spawn([join(repo, 'scripts/mutation-check.mjs')]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length,
    37, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

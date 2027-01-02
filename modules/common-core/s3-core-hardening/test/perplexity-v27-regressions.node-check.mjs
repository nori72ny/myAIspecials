// v27 external-inspection regressions (Perplexity D-1..D-7).
// v27: fail, 343/343 reproduced by the inspector on Node 20,
// T1 8.5/T2 8.0/T3 7.5/T4 8.5/T5 8.0/T7 8.0 (T6 not reported to
// this isolated work). Headings only (body not retrieved here):
// D-1 CI, D-2 LC_ALL judgement gap, D-3 package.json parity
// exclusion, D-4 log proof scope, D-5 documents, D-6 S3 entry
// point, D-7 real-form evidence. Reproduced on the v27 form
// before the fix: needsPin({LC_ALL:'ja_JP.UTF-8'}) was false and
// LC_CTYPE/LC_MESSAGES/LC_TIME survived pinnedEnv (even via
// extra), so a locale-only caller environment produced evidence
// in the unpinned process; check-form-parity excluded every
// package.json (sharedFiles=51), so the three module
// package.json files that DATA_SEPARATION requires byte-identical
// (engines included) could drift between forms undetected; a
// staged s3 test-output.log with one duplicated pass name and an
// appended failure line still passed check-test-output-logs as
// "current"; the s3 package.json test script ran only 3 of its
// 28 test files, a partial entry point that looks like the
// suite. D-1 (CI failure 3, job logs unobtained) and D-7
// (real-form summary only) cannot be closed in isolation;
// section 37 records acceptance and keeps them open. Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  LOCALE_ENV_KEYS, needsPin, pinnedEnv,
} from '../../../../scripts/pin-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const spawn = (argv, envExtra = {}, cwd = repo) => {
  const env = { ...process.env, ...envExtra };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, argv,
    { encoding: 'utf8', env, cwd, timeout: 120000 });
};

test('D-2: LC_ALL and LC_* categories trigger the pin and are stripped', () => {
  for (const k of ['LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_COLLATE',
    'LC_TIME', 'LC_NUMERIC']) {
    assert.ok(LOCALE_ENV_KEYS.includes(k), `locale key listed: ${k}`);
    assert.equal(needsPin({ [k]: 'ja_JP.UTF-8' }), true,
      `${k} triggers pin`);
    assert.equal(needsPin({ [k]: 'C' }), false, `${k}=C is pinned`);
    assert.equal(needsPin({ [k]: 'C.UTF-8' }), false);
  }
  const env = pinnedEnv(
    { LC_ALL: 'ja_JP.UTF-8', LC_CTYPE: 'ja_JP.UTF-8' },
    { LC_MESSAGES: 'ja', LC_TIME: 'ja_JP.UTF-8', LC_ALL: 'ja' });
  assert.equal(env.LC_ALL, 'C');
  assert.equal(env.LC_CTYPE, undefined, 'category stripped');
  assert.equal(env.LC_MESSAGES, undefined, 'extra cannot re-add');
  assert.equal(env.LC_TIME, undefined, 'extra cannot re-add');
  assert.equal(env.LANG, 'C');
  assert.equal(env.LANGUAGE, 'C');
});

test('D-2: LC_ALL-only caller env re-execs into pinned evidence', () => {
  const r = spawn([join(repo, 'scripts/check-test-output-logs.mjs')],
    { LC_ALL: 'ja_JP.UTF-8', LANG: 'C', LANGUAGE: 'C', TZ: 'UTC' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(r.stderr.includes('[pin-env] pinned-evidence-start'),
    `LC_ALL alone must re-exec, not run unpinned: ${r.stderr}`);
  assert.match(r.stdout, /current/);
});

test('D-3: parity digest covers module package.json (55 shared files)', () => {
  const src = readFileSync(join(repo, 'scripts/check-form-parity.mjs'),
    'utf8');
  assert.ok(!src.includes('/package\\.json$/'),
    'blanket package.json exclusion removed');
  const r = spawn([join(repo, 'scripts/check-form-parity.mjs')]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /sharedFiles=55 sha256=[0-9a-f]{64}/,
    '51 + 3 module package.json + v27 test file are parity-covered');
  const bad = spawn([join(repo, 'scripts/check-form-parity.mjs'),
    '--compare', '0'.repeat(64)]);
  assert.equal(bad.status, 1, 'digest mismatch still fails closed');
  const sep = readFileSync(join(core, 'DATA_SEPARATION.md'), 'utf8');
  assert.ok(sep.includes('55共有ファイル'),
    'DATA_SEPARATION states the parity scope');
});

test('D-4: log check rejects duplicated names and failure lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v27-log-'));
  cpSync(repo, dir, { recursive: true });
  const pristine = spawn(
    [join(dir, 'scripts/check-test-output-logs.mjs')], {}, dir);
  assert.equal(pristine.status, 0,
    `${pristine.stdout}${pristine.stderr}`);
  const logPath = join(dir,
    'modules/common-core/s3-core-hardening/test-output.log');
  const lines = readFileSync(logPath, 'utf8').split('\n')
    .filter((l) => l.length > 0);
  // Duplicate one pass name over another (count unchanged) and
  // append a failure line: the v27 check called this "current".
  lines[3] = lines[2];
  lines.push('✖ staged failure (1ms)');
  writeFileSync(logPath, `${lines.join('\n')}\n`);
  const tampered = spawn(
    [join(dir, 'scripts/check-test-output-logs.mjs')], {}, dir);
  assert.equal(tampered.status, 1,
    `tampered log must fail: ${tampered.stdout}${tampered.stderr}`);
  assert.match(tampered.stderr, /FAIL s3-core-hardening/);
});

test('D-6: module test entry points run the full suite, not a subset', () => {
  for (const mod of ['s1-core-contract', 's2-capability-ledger',
    's3-core-hardening']) {
    const pkg = JSON.parse(readFileSync(
      join(core, mod, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts.test,
      'node ../../../scripts/run-common-core-tests.mjs',
      `${mod} test entry is the full pinned runner`);
    assert.equal(pkg.engines.node, '20.x || 22.x || 24.x');
  }
});

test('D-5: current-form documents agree (counts, Node 20 scope, parity)', () => {
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  assert.ok(readme.includes('351件'), 'README states 351');
  assert.ok(readme.includes('期待ファイル31件'), 'README states 31 files');
  assert.ok(readme.includes('351形のNode 20'),
    '351-form Node 20 limit explicit');
  assert.ok(readme.includes('343形は検査者がNode 20で再現'),
    'inspector Node 20 reproduction scoped to the 343 form');
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'),
    'utf8');
  const s37 = wiring.slice(wiring.indexOf('## 37.'));
  assert.ok(s37.includes('351件') && s37.includes('31ファイル'),
    'section 37 counts');
  assert.ok(s37.includes('343維持'), 'section 37 provenance');
  assert.ok(s37.includes('55共有ファイル'), 'section 37 parity scope');
});

test('D-1/D-7: CI failure and real-form limits stay open, not a pass', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'),
    'utf8');
  const s37 = wiring.slice(wiring.indexOf('## 37.'));
  for (const needle of ['D-1', 'failure 3', 'ジョブログ未取得',
    'D-7', '実台帳全文', '要約のみ', '合格ではない']) {
    assert.ok(s37.includes(needle), `section 37 mentions ${needle}`);
  }
  assert.ok(!s37.includes('CI証拠を取得済み'), 'no false CI claim');
  assert.ok(!s37.includes('実形ログ全文を同梱済み'),
    'no false real-form evidence claim');
});

test('D-1..D-7 (v27): mutation covers thirty-four mutants; counts 351/31', () => {
  const src = readFileSync(join(repo, 'scripts/mutation-check.mjs'),
    'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 34,
    'thirty-four mutants declared');
  assert.ok(src.includes('LC_ALL pin removed (D-2 v27)'),
    'lc-all mutant declared');
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)];
  assert.equal(mins.length, 31);
  assert.equal(mins.reduce((s, x) => s + Number(x[3]), 0), 351);
  assert.ok(runner.includes('Perplexity v27 D-1..D-7 +8'),
    'runner provenance');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = spawn([join(repo, 'scripts/mutation-check.mjs')],
    { FORCE_COLOR: '1', CLICOLOR_FORCE: '1' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length,
    34, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

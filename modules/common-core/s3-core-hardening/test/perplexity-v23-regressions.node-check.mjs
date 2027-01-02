// v23 external-inspection regressions (Perplexity D-1..D-5).
// D-1/D-3/D-4 cases fail on the v23 frozen form (309): FORCE_COLOR
// made node --test summary lines carry ANSI codes so the runner
// count parse found nothing (tests=null), NODE_OPTIONS preloads
// were inherited by every test child, only the runner pinned the
// Node majors (mutation/deadline/parity/log-check/validate-ledger
// emitted evidence on any runtime), the 309-form holdout guards
// H-1/H-2/H-3/H-5 had no mutants, and the ledger deadline check
// read duplicate JSON keys last-wins (two expiresAt / two records
// arrays read fresh), ignored asOf entirely (future/garbage asOf
// read fresh) and accepted duplicate recordIds. D-2 (CI) and D-5
// (Preview) pin WIRING section 32 residual obligations. The
// Perplexity body was not retrieved in this isolated work, so
// D-1..D-5 detail beyond the headings (Node-dependent tests / CI
// evidence / mutation expansion / ledger / Preview) is an inferred
// mapping of the known residuals and must be re-triaged against
// the body. CI evidence, ledger update, Preview cause and wiring
// remain unobtained / not done. Not a pass.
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
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};
const deadlineRaw = (raw, now = '2027-01-02T00:00:00Z') => {
  const dir = mkdtempSync(join(tmpdir(), 'v23-ledger-'));
  const p = join(dir, 'ledger.json');
  writeFileSync(p, raw);
  return run('check-ledger-deadline.mjs', ['--ledger', p, '--now', now]);
};
const rec = (id, extra = '') =>
  `{"recordId":"${id}","measuredAt":"2026-12-30"${extra}}`;

test('D-1: runner evidence is independent of caller FORCE_COLOR/NODE_OPTIONS/TZ', () => {
  // Stage a dummy repo (runner + 27 expected files of dummy tests)
  // and run it under a hostile caller environment: ANSI colour, a
  // NODE_OPTIONS preload that prints into test output, a non-UTC TZ.
  const dir = mkdtempSync(join(tmpdir(), 'v23-runner-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'),
    join(dir, 'scripts', 'run-common-core-tests.mjs'));
  copyFileSync(join(repo, 'scripts', 'pin-env.mjs'),
    join(dir, 'scripts', 'pin-env.mjs')); // v25: shared env pinning
  const runnerSrc = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const expected = [...runnerSrc.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)]
    .map((m) => [m[1], Number(m[2])]);
  assert.equal(expected.length, 30);
  for (const [f, min] of expected) {
    const full = join(dir, 'modules', 'common-core', f);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, "import { test } from 'node:test';\n"
      + Array.from({ length: min }, (_, i) => `test('dummy ${i}', () => {});`)
        .join('\n') + '\n');
  }
  writeFileSync(join(dir, 'preload.cjs'),
    "console.log('PRELOAD-MARKER injected into test output');\n");
  const env = {
    ...process.env, FORCE_COLOR: '1', TZ: 'America/New_York',
    NODE_OPTIONS: `--require ${join(dir, 'preload.cjs')}`,
  };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath,
    [join(dir, 'scripts', 'run-common-core-tests.mjs')],
    { encoding: 'utf8', env, cwd: tmpdir(), timeout: 120000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  // The preload unavoidably runs once in the first runner process
  // (before any user code); the pinned re-exec that produces the
  // evidence, and every test child, must not run it again.
  assert.equal(r.stdout.split('PRELOAD-MARKER').length - 1, 1,
    'preload ran only in the pre-pin process, not in evidence run');
  assert.match(r.stdout, /running 30 test file\(s\)/);
  assert.match(r.stdout, /\[common-core\] total \d+\/\d+/);
});

test('D-1: every evidence entry point pins Node majors and the reporter', () => {
  for (const rel of ['scripts/run-common-core-tests.mjs',
    'scripts/mutation-check.mjs', 'scripts/check-ledger-deadline.mjs',
    'scripts/check-form-parity.mjs', 'scripts/check-test-output-logs.mjs',
    'modules/common-core/s2-capability-ledger/src/validate-ledger.mjs']) {
    const src = readFileSync(join(repo, rel), 'utf8');
    assert.ok(src.includes('const SUPPORTED_NODE_MAJORS = [20, 22, 24];'),
      `${rel} pins node majors`);
  }
  for (const rel of ['scripts/run-common-core-tests.mjs',
    'scripts/mutation-check.mjs']) {
    const src = readFileSync(join(repo, rel), 'utf8');
    assert.ok(src.includes("'--test-reporter=spec'"), `${rel} pins reporter`);
    // v25: sanitisation lives in the shared pin-env module; entry
    // points must call it, not carry a copy-pasted delete list.
    assert.ok(src.includes('ensurePinnedEnv(import.meta.url)')
      && src.includes('pinnedEnv('), `${rel} uses shared env pinning`);
  }
  const major = Number(process.versions.node.split('.')[0]);
  assert.ok([20, 22, 24].includes(major), `current node ${process.version}`);
});

test('D-4: duplicate JSON keys fail closed, never last-wins fresh', () => {
  for (const raw of [
    `{"asOf":"2026-12-30T00:00:00Z","records":[${rec('a',
      ',"expiresAt":"2026-12-31T00:00:00Z","expiresAt":"2027-06-01T00:00:00Z"')}]}`,
    `{"asOf":"2026-12-30T00:00:00Z","records":[${rec('old',
      ',"expiresAt":"2026-12-31T00:00:00Z"')}],"records":[${rec('new')}]}`,
    // Escape spelling of the same key still collides.
    `{"asOf":"2026-12-30T00:00:00Z","records":[${rec('a',
      ',"expiresAt":"2026-12-31T00:00:00Z","expires\\u0041t":"2027-06-01T00:00:00Z"')}]}`,
  ]) {
    const r = deadlineRaw(raw);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /duplicate JSON key/);
    assert.ok(!r.stdout.includes('state=fresh'), r.stdout);
  }
  const ok = deadlineRaw(
    `{"asOf":"2026-12-30T00:00:00Z","records":[${rec('a')}]}`);
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  assert.match(ok.stdout, /state=fresh /);
});

test('D-4: asOf must be a real non-future instant covering the records', () => {
  for (const raw of [
    `{"asOf":"2027-06-01T00:00:00Z","records":[${rec('a')}]}`,
    `{"asOf":"not-a-date","records":[${rec('a')}]}`,
    `{"records":[${rec('a')}]}`,
    // asOf predates the record it summarises.
    `{"asOf":"2026-12-29T00:00:00Z","records":[${rec('a')}]}`,
  ]) {
    const r = deadlineRaw(raw);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /asOf/);
  }
});

test('D-4: duplicate or missing recordId fails closed; bundled ledger keeps judgement', () => {
  for (const raw of [
    `{"asOf":"2026-12-30T00:00:00Z","records":[${rec('a')},${rec('a')}]}`,
    '{"asOf":"2026-12-30T00:00:00Z","records":[{"measuredAt":"2026-12-30"}]}',
  ]) {
    const r = deadlineRaw(raw);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /recordId/);
  }
  const bundled = run('check-ledger-deadline.mjs',
    ['--now', '2027-01-02T00:00:00Z']);
  assert.equal(bundled.status, 0, `${bundled.stdout}${bundled.stderr}`);
  assert.match(bundled.stdout, /records=23 /);
});

test('D-3: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33,
    'thirty-three mutants declared');
  for (const needle of ['impossible-TLD guard removed (H-1',
    'bracketed-IPv4 DNS guard removed (H-2',
    'canonical hidden-property guard removed (H-3',
    'log-check unknown-argument guard removed (H-5',
    'runner env sanitisation removed (D-1 v23)',
    'ledger duplicate-key guard removed (D-4 v23)']) {
    assert.ok(src.includes(needle), `mutant declared: ${needle}`);
  }
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33,
    r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-2: WIRING section 32 keeps CI evidence unobtained', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s32 = wiring.slice(wiring.indexOf('## 32.'));
  assert.ok(s32.length > 0, 'WIRING section 32 exists');
  for (const needle of ['D-2', 'CI証拠', '未取得', '403', '故意失敗',
    'ジョブログ', '総数行', '演繹', 'CI証拠と言わない',
    '319件', 'A2', '判断できない', '合格ではない']) {
    assert.ok(s32.includes(needle), `section 32 mentions ${needle}`);
  }
});

test('D-5: WIRING section 32 keeps Preview cause undetermined', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s32 = wiring.slice(wiring.indexOf('## 32.'));
  for (const needle of ['D-5', 'Preview', 'Failed・Not deployed',
    '原因未確定', 'ビルドログ', 'base起因かPR起因か',
    'マージ・公開しない', '費用$0']) {
    assert.ok(s32.includes(needle), `section 32 mentions ${needle}`);
  }
});

test('D-1/D-4: WIRING section 32 records env pinning and ledger residuals', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s32 = wiring.slice(wiring.indexOf('## 32.'));
  for (const needle of ['D-1', 'FORCE_COLOR', 'NODE_OPTIONS',
    'SUPPORTED_NODE_MAJORS', 'D-4', '重複キー', 'asOf', 'recordId',
    'STALE', '2027-01-05', '日付書き換えで延命しない', '未配線',
    '30件へ拡充', '本文未取得', '再照合', '推定対応']) {
    assert.ok(s32.includes(needle), `section 32 mentions ${needle}`);
  }
});

test('D-1..D-5: counts agree at 343 / 30 with v23 provenance', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(
    join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) {
    assert.ok(doc.includes('343件'), 'doc states 319');
  }
  assert.ok(runner.includes('Perplexity v23 D-1..D-5 +10'),
    'runner provenance');
});

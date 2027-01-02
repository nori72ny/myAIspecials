// v20 external-inspection regressions (Perplexity D-1..D-6).
// D-2/D-3 cases fail on the v20 frozen form (281): the ledger
// deadline check skipped unparseable measuredAt/expiresAt values, so
// a mixed ledger printed fresh (exit 0), a future measuredAt was
// fresh, an all-invalid ledger crashed with a stack trace, and a
// missing/unknown argument silently fell back to the bundled ledger.
// The log check ignored test files absent from the runner minimum
// table, so counts could diverge while it said current, and the
// parity check would hash a symlinked file from outside the tree.
// D-1 (CI), D-4 (wiring) and D-6 (migration) pin WIRING section 27
// residual obligations; D-5 expands mutation coverage beyond the
// validator. The Perplexity body was not retrieved in this isolated
// work (browser.open returned no extractable text), so D-1..D-6
// detail beyond the headings is an inferred mapping of the known
// residuals and must be re-triaged against the body. CI evidence,
// ledger update, wiring and migration remain unobtained / not done.
// Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = [], cwd = repo) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(cwd, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd, timeout: 120000 });
};
// D-4 (Perplexity v23): fixtures carry asOf + recordId, which the
// deadline check now requires; the cases below keep their meaning.
const fixture = (records, now) => {
  const dir = mkdtempSync(join(tmpdir(), 'v20-ledger-'));
  const p = join(dir, 'ledger.json');
  const withIds = records.map((r, i) => (r && typeof r === 'object'
    && !Array.isArray(r) ? { recordId: `fixture-${i}`, ...r } : r));
  writeFileSync(p, JSON.stringify({ asOf: now, records: withIds }));
  return p;
};
const deadline = (records, now = '2027-01-02T00:00:00Z') =>
  run('check-ledger-deadline.mjs',
    ['--ledger', fixture(records, now), '--now', now]);

test('D-2: unparseable or non-object ledger records fail closed, never fresh', () => {
  for (const records of [
    [{ measuredAt: '2027-01-01T00:00:00Z' }, { measuredAt: 'garbage' }],
    [{ measuredAt: 'garbage' }],
    ['x'],
    [null],
    [{}],
    [{ measuredAt: 1700000000000 }],
  ]) {
    const r = deadline(records);
    assert.equal(r.status, 1, JSON.stringify(records));
    assert.match(r.stderr, /\[ledger-deadline\] FAIL:/);
    assert.ok(!r.stdout.includes('state=fresh'), r.stdout);
    assert.ok(!/RangeError|at .*\.mjs:/.test(r.stderr), 'no stack trace');
  }
});

test('D-2: invalid expiry, future or rolled-over stamps fail closed', () => {
  for (const records of [
    [{ measuredAt: '2027-01-01T00:00:00Z', expiresAt: 'garbage' }],
    [{ measuredAt: '2999-01-01T00:00:00Z' }],
    [{ measuredAt: '2026-02-30' }],
    [{ measuredAt: '2027-01-01', expiresAt: '2999-01-01', expiresAtRedacted: true }],
    [{ measuredAt: '2027-01-01', expiresAtRedacted: 'yes' }],
    [{ measuredAt: 'January 1, 2027' }],
  ]) {
    const r = deadline(records);
    assert.equal(r.status, 1, JSON.stringify(records));
    assert.match(r.stderr, /\[ledger-deadline\] FAIL:/);
  }
});

test('D-2: bad arguments never fall back to the bundled ledger; valid forms keep judgement', () => {
  for (const args of [['--ledger'], ['--bogus', 'x'],
    ['--now', '2027-01-02T00:00:00Z', '--now', '2027-01-03T00:00:00Z'],
    ['--now', 'January 2, 2027'], ['--now', '2027-01-02']]) {
    const r = run('check-ledger-deadline.mjs', args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /\[ledger-deadline\] FAIL:/);
  }
  // Date-only measuredAt (the bundled shape) and the redacted state
  // keep their previous judgement.
  const fresh = deadline([{ measuredAt: '2027-01-01', expiresAtRedacted: true }]);
  assert.equal(fresh.status, 0, `${fresh.stdout}${fresh.stderr}`);
  assert.match(fresh.stdout, /state=fresh-with-redacted-unknown/);
  const stale = deadline([{ measuredAt: '2026-12-01' }]);
  assert.equal(stale.status, 2);
  assert.match(stale.stdout, /state=STALE staleReason=window-30d/);
});

test('D-3: log check fails on an unlisted test file; current tree passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v20-logcheck-'));
  cpSync(join(repo, 'modules'), join(dir, 'modules'), { recursive: true });
  cpSync(join(repo, 'scripts'), join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'modules', 'common-core', 's3-core-hardening',
    'test', 'extra-unlisted.node-check.mjs'),
  "import test from 'node:test'; test('extra unlisted', () => {});\n");
  const r = run('check-test-output-logs.mjs', [], dir);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /unlisted test file extra-unlisted/);
  const ok = run('check-test-output-logs.mjs');
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  assert.match(ok.stdout, /s3-core-hardening: 251\/251 current/);
});

test('D-3: parity check refuses symlinks and bad arguments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v20-parity-'));
  cpSync(join(repo, 'modules'), join(dir, 'modules'), { recursive: true });
  cpSync(join(repo, 'scripts'), join(dir, 'scripts'), { recursive: true });
  symlinkSync(join(repo, 'scripts', 'mutation-check.mjs'),
    join(dir, 'modules', 'common-core', 'linked.mjs'));
  const r = run('check-form-parity.mjs', [], dir);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /symlinked file refused/);
  for (const args of [['--compare'], ['--compare', 'xyz'], ['--bogus']]) {
    assert.equal(run('check-form-parity.mjs', args).status, 1, args.join(' '));
  }
  const ok = run('check-form-parity.mjs');
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  const digest = /sha256=([0-9a-f]{64})/.exec(ok.stdout)[1];
  assert.equal(run('check-form-parity.mjs', ['--compare', digest]).status, 0);
});

test('D-5: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  for (const needle of ['approval signature verify always ok',
    'ledger-chain prev-hash break ignored',
    'ledger deadline invalid record accepted',
    'log-check unlisted test file ignored']) {
    assert.ok(src.includes(needle), `mutant declared: ${needle}`);
  }
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-1: WIRING section 27 keeps CI evidence unobtained with acceptance conditions', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s27 = wiring.slice(wiring.indexOf('## 27.'));
  assert.ok(s27.length > 0, 'WIRING section 27 exists');
  for (const needle of ['D-1', 'CI証拠', '未取得', '403', '故意失敗',
    'ローカル実走をCI証拠と言わない', 'フル長SHA', 'timeout-minutes',
    'base赤', 'rebase', '本文未取得', '再照合', '推定対応',
    'A2', '判断できない', '合格ではない']) {
    assert.ok(s27.includes(needle), `section 27 mentions ${needle}`);
  }
});

test('D-4: WIRING section 27 keeps wiring unwired and staged', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s27 = wiring.slice(wiring.indexOf('## 27.'));
  for (const needle of ['D-4', '未配線', '接続固定', 'TLS SNI',
    '既定OFF', '影モード', '本番公開済み', 'Draft', '配線承認は別途必要']) {
    assert.ok(s27.includes(needle), `section 27 mentions ${needle}`);
  }
});

test('D-6: WIRING section 27 gives a migration procedure with rollback', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s27 = wiring.slice(wiring.indexOf('## 27.'));
  for (const needle of ['D-6', '移行手順', '破壊的変更', '棚卸し',
    '影モード', '単回消費', '再発行', '段階有効化', '切り戻し',
    '費用$0', '外部再検査', '周知']) {
    assert.ok(s27.includes(needle), `section 27 mentions ${needle}`);
  }
});

test('D-3: counts agree at 343 / 30 with v20 provenance', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v20 D-1..D-6 +10'), 'runner provenance');
  const s27 = wiring.slice(wiring.indexOf('## 27.'));
  for (const needle of ['D-2', 'D-3', 'D-5', '24件', 'STALE', 'PR本文']) {
    assert.ok(s27.includes(needle), `section 27 mentions ${needle}`);
  }
});

// v26 external-inspection regressions (Perplexity D-1..D-7).
// v26: fail, major 0, A4 8.5/A5 8.5/A6 8.0/A7 8.5, A1-A3
// unjudgeable; 335/335 reproduced by the inspector in a hostile
// environment. Headings only (body not retrieved in this isolated
// work): D-1 CI evidence, D-2 Preview, D-3 ledger deadline,
// D-4 A2 evidence, D-5 wiring, D-6 preload, D-7 document
// inconsistency. Reproduced on the v26 form before the fix:
// LD_PRELOAD/DYLD_*/OPENSSL_CONF/NODE_EXTRA_CA_CERTS/COLORTERM
// were not pinned at all (ld.so error fired in BOTH the pre-pin
// process and the pinned child), LANG/LANGUAGE survived pinnedEnv,
// a NODE_OPTIONS preload marker polluted evidence stdout with no
// sentinel separating pre-pin output from pinned evidence, the
// ledger-deadline check printed no warning one day before the
// deadline, and current-form docs disagreed (README claimed
// Node 20 locally measured for the 335 form, REPRODUCE pointed at
// the v25 tree, WIRING section 34 CI procedure still said
// total 327/327). D-1/D-2/D-5 cannot be closed in isolation
// (push/Preview/wiring need approval); section 36 records the
// acceptance procedure and keeps them open. Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  HOSTILE_ENV_KEYS, needsPin, pinnedEnv,
} from '../../../../scripts/pin-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const spawn = (argv, envExtra = {}) => {
  const env = { ...process.env, ...envExtra };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, argv,
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};

test('D-6: preload-class variables are pinned (LD_PRELOAD et al.)', () => {
  for (const k of ['LD_PRELOAD', 'DYLD_INSERT_LIBRARIES',
    'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH', 'OPENSSL_CONF',
    'NODE_EXTRA_CA_CERTS', 'COLORTERM']) {
    assert.ok(HOSTILE_ENV_KEYS.includes(k), `hostile key pinned: ${k}`);
    assert.equal(needsPin({ [k]: 'x' }), true, `${k} triggers pin`);
    assert.equal(pinnedEnv({ [k]: 'x' })[k], undefined, `${k} stripped`);
    assert.equal(pinnedEnv({}, { [k]: 'x' })[k], undefined,
      `${k} cannot be re-added via extra`);
  }
});

test('D-6: locale is pinned (LANG/LANGUAGE cannot vary evidence)', () => {
  assert.equal(needsPin({ LANG: 'ja_JP.UTF-8' }), true);
  assert.equal(needsPin({ LANGUAGE: 'ja' }), true);
  assert.equal(needsPin({ LANG: 'C' }), false);
  assert.equal(needsPin({ LANG: 'C.UTF-8' }), false);
  const env = pinnedEnv({ LANG: 'ja_JP.UTF-8', LANGUAGE: 'ja' },
    { LANG: 'ja_JP.UTF-8' });
  assert.equal(env.LANG, 'C');
  assert.equal(env.LANGUAGE, 'C');
  assert.equal(env.LC_ALL, 'C');
});

test('D-6: pinned re-exec emits a sentinel after pre-pin preload output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v26-preload-'));
  const preload = join(dir, 'marker.cjs');
  writeFileSync(preload, "console.log('PRELOAD-MARKER');\n");
  const r = spawn([join(repo, 'scripts/check-test-output-logs.mjs')], {
    NODE_OPTIONS: `--require ${preload}`,
    LD_PRELOAD: '/nonexistent-v26.so',
    LANG: 'ja_JP.UTF-8',
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(r.stdout.split('PRELOAD-MARKER').length - 1, 1,
    'preload ran only pre-pin');
  assert.ok(r.stderr.includes('[pin-env] pinned-evidence-start'),
    `sentinel separates pre-pin output from evidence: ${r.stderr}`);
  assert.ok(!r.stderr.includes('cannot be preloaded')
    || r.stderr.split('cannot be preloaded').length - 1 === 1,
  'LD_PRELOAD reached only the pre-pin process, not the pinned child');
  assert.match(r.stdout, /current/);
});

test('D-3: ledger deadline warns inside 7 days, still fail-closed after', () => {
  const near = spawn([join(repo, 'scripts/check-ledger-deadline.mjs'),
    '--now', '2027-01-04T00:00:00Z']);
  assert.equal(near.status, 0, near.stdout + near.stderr);
  assert.match(near.stdout, /warning=deadline-within-7d/);
  // asOf (2027-01-02) is already inside the 7-day window, so a
  // warning=none case cannot be staged with this ledger without
  // rewriting dates; the boundary logic is warning iff
  // deadline-now <= 7d (source-pinned below).
  const dl = readFileSync(join(repo, 'scripts/check-ledger-deadline.mjs'), 'utf8');
  assert.ok(dl.includes('(deadline - now) <= 7 * DAY'), '7-day window');
  const stale = spawn([join(repo, 'scripts/check-ledger-deadline.mjs'),
    '--now', '2027-01-06T00:00:00Z']);
  assert.equal(stale.status, 2, stale.stdout + stale.stderr);
  assert.match(stale.stdout, /state=STALE/);
});

test('D-4: A2 limits stay explicit (manifest not an anchor, 0 passes)', () => {
  const manifest = JSON.parse(readFileSync(join(core,
    's2-capability-ledger/data/evidence-manifest.json'), 'utf8'));
  assert.equal(manifest.anchorStatus, 'not-externally-anchored');
  assert.equal(manifest.readyForPassCounting, false);
  assert.equal(manifest.independentlyPassed, 0);
  assert.equal(manifest.allAxesMinAtLeast9, 0);
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s36 = wiring.slice(wiring.indexOf('## 36.'));
  for (const needle of ['D-4', 'A2', '判断できない', '実台帳全文']) {
    assert.ok(s36.includes(needle), `section 36 mentions ${needle}`);
  }
});

test('D-1/D-2/D-5: CI, Preview, wiring stay open with acceptance steps', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s36 = wiring.slice(wiring.indexOf('## 36.'));
  for (const needle of ['D-1', 'D-2', 'D-5', 'CI一次証拠は未取得',
    'Preview', '原因未確定', '未配線', '承認', '343/343',
    'ジョブログ', '故意失敗']) {
    assert.ok(s36.includes(needle), `section 36 mentions ${needle}`);
  }
  assert.ok(!s36.includes('CI証拠を取得済み'), 'no false CI claim');
  assert.ok(s36.includes('「Preview確認済み」と言わない'), 'Preview claim explicitly withheld');
});

test('D-7: current-form documents agree (counts, Node, CI wording)', () => {
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  assert.ok(readme.includes('367件'), 'README states 367');
  assert.ok(readme.includes('期待ファイル33件'), 'README states 30 files');
  assert.ok(!readme.includes('20と24はローカル実測'),
    'README no longer claims Node 20 measured for the current form');
  assert.ok(readme.includes('367形は隔離ローカルでNode 20'), 'Node 20 limit explicit');
  assert.ok(readme.includes('演繹'), 'CI evidence labelled deductive');
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s36 = wiring.slice(wiring.indexOf('## 36.'));
  assert.ok(s36.includes('343件') && s36.includes('30ファイル'),
    'section 36 counts');
  assert.ok(s36.includes('335維持'), 'section 36 provenance');
});

test('D-1..D-7: mutation covers thirty-seven mutants; counts 367/33', () => {
  const src = readFileSync(join(repo, 'scripts/mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 37,
    'thirty-seven mutants declared');
  assert.ok(src.includes('LD_PRELOAD pin removed (D-6 v26)'),
    'ld-preload mutant declared');
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)];
  assert.equal(mins.length, 33);
  assert.equal(mins.reduce((s, x) => s + Number(x[3]), 0), 367);
  assert.ok(runner.includes('Perplexity v26 D-1..D-7 +8'),
    'runner provenance');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = spawn([join(repo, 'scripts/mutation-check.mjs')], {
    FORCE_COLOR: '1', CLICOLOR_FORCE: '1',
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 37,
    r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

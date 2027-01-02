// v29 external-inspection regressions (Perplexity D-01..D-07).
// v29: fail, B3 9.0 only, other axes below 9.0 (359 form).
// Headings only (body not retrieved here; session
// 9812901b-7b98-49a3-8d50-9c16d9011623): D-01 CI, D-02 Node
// 20/22, D-03 sourceRefsDigest, D-04 deadline, D-05 numeric
// display, D-06 form judgement, D-07 base diff. Reproduced on
// the 359 form before the fix: a real-form ledger mentioning
// "expiresAtRedacted" in notes read as masked, a mixed
// expiresAt+redacted ledger read as masked exit 0, a missing
// ledger read as form=unknown exit 0, a tampered sourceRef
// locator left the parity digest unchanged with no
// sourceRefsDigest anywhere, the exact deadline instant read
// fresh exit 0, the 7-day warning still exited 0, and daysLeft
// rounded 2.996 up to 3.00. D-01 (CI primary evidence) and the
// real-form sourceRefsDigest/base manifests cannot be closed in
// isolation; section 39 records acceptance and keeps them open.
// Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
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
const ledgerTrial = (mutate, script, args = []) => {
  const dir = mkdtempSync(join(tmpdir(), 'v29-form-'));
  cpSync(repo, dir, { recursive: true });
  const p = join(dir,
    'modules/common-core/s2-capability-ledger/data/capability-ledger.json');
  if (mutate === 'delete') rmSync(p);
  else {
    const ledger = JSON.parse(readFileSync(p, 'utf8'));
    mutate(ledger);
    writeFileSync(p, JSON.stringify(ledger, null, 1));
  }
  const r = spawn([join(dir, 'scripts', script), ...args], dir);
  rmSync(dir, { recursive: true, force: true });
  return r;
};

test('D-06: form judgement is structural, never substring', () => {
  const realProse = ledgerTrial((l) => {
    l.ledgerVersion = '0.3.0-s2-shadow-readonly';
    for (const r of l.records) {
      if (r.expiresAtRedacted) {
        delete r.expiresAtRedacted;
        r.expiresAt = '2027-06-01T00:00:00Z';
      }
    }
    l.records[0].notes = 'mention expiresAtRedacted in prose';
  }, 'check-form-parity.mjs');
  assert.equal(realProse.status, 0, `${realProse.stdout}${realProse.stderr}`);
  assert.match(realProse.stdout, /form=real /);
  const mixed = ledgerTrial((l) => {
    // Force the masked suffix in both forms: without it the
    // mixed-judgement mutation is unkillable on the real form
    // (integration finding 2027-01-02, real-form mutation run).
    if (!l.ledgerVersion.endsWith('-masked-public')) {
      l.ledgerVersion += '-masked-public';
    }
    l.records[0].expiresAt = '2027-06-01T00:00:00Z';
    l.records[0].expiresAtRedacted = true;
  }, 'check-form-parity.mjs');
  assert.equal(mixed.status, 1, `${mixed.stdout}${mixed.stderr}`);
  assert.match(mixed.stderr, /form judgement failed/);
  const missing = ledgerTrial('delete', 'check-form-parity.mjs');
  assert.equal(missing.status, 1, `${missing.stdout}${missing.stderr}`);
  assert.ok(!missing.stdout.includes('form=unknown'),
    'unknown form never printed as evidence');
});

test('D-06: expect-form gate and log check share the judgement', () => {
  const ok = spawn([join(repo, 'scripts/check-form-parity.mjs')]);
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  const form = /form=(masked|real) /.exec(ok.stdout)[1];
  const other = form === 'masked' ? 'real' : 'masked';
  const wrong = spawn([join(repo, 'scripts/check-form-parity.mjs'),
    '--expect-form', other]);
  assert.equal(wrong.status, 1, `${wrong.stdout}${wrong.stderr}`);
  const right = spawn([join(repo, 'scripts/check-form-parity.mjs'),
    '--expect-form', form]);
  assert.equal(right.status, 0, `${right.stdout}${right.stderr}`);
  const mixedLog = ledgerTrial((l) => {
    l.records[0].expiresAt = '2027-06-01T00:00:00Z';
    l.records[0].expiresAtRedacted = true;
  }, 'check-test-output-logs.mjs');
  assert.equal(mixedLog.status, 1, `${mixedLog.stdout}${mixedLog.stderr}`);
});

test('D-03: sourceRefsDigest binds every sourceRef', () => {
  const ok = spawn([join(repo, 'scripts/check-form-parity.mjs')]);
  const m = /sourceRefsDigest=([0-9a-f]{64}) sourceRefCount=(\d+)/
    .exec(ok.stdout);
  assert.ok(m, ok.stdout);
  assert.ok(Number(m[2]) >= 23, 'at least one ref per record');
  const gate = spawn([join(repo, 'scripts/check-form-parity.mjs'),
    '--compare-source-refs', m[1]]);
  assert.equal(gate.status, 0, `${gate.stdout}${gate.stderr}`);
  const tampered = ledgerTrial((l) => {
    l.records[0].sourceRefs[0].locator = 'tampered-locator';
  }, 'check-form-parity.mjs', ['--compare-source-refs', m[1]]);
  assert.equal(tampered.status, 1,
    `${tampered.stdout}${tampered.stderr}`);
  assert.match(tampered.stderr, /sourceRefsDigest mismatch/);
});

test('D-04: deadline boundary is stale; warning can fail closed', () => {
  const at = (now, extra = []) => spawn(
    [join(repo, 'scripts/check-ledger-deadline.mjs'),
      '--now', now, ...extra]);
  const exact = at('2027-01-05T00:00:00Z');
  assert.equal(exact.status, 2, `${exact.stdout}${exact.stderr}`);
  assert.match(exact.stdout, /state=STALE/);
  const warn = at('2027-01-02T00:00:00Z');
  assert.equal(warn.status, 0, `${warn.stdout}${warn.stderr}`);
  assert.match(warn.stdout, /warning=deadline-within-7d/);
  const strict = at('2027-01-02T00:00:00Z', ['--fail-on-warning']);
  assert.equal(strict.status, 3, `${strict.stdout}${strict.stderr}`);
  const dir = mkdtempSync(join(tmpdir(), 'v29-calm-'));
  const calmLedger = JSON.parse(readFileSync(join(core,
    's2-capability-ledger/data/capability-ledger.json'), 'utf8'));
  calmLedger.asOf = '2026-12-02T00:00:00Z';
  for (const r of calmLedger.records) r.measuredAt = '2026-12-01';
  const calmPath = join(dir, 'ledger.json');
  writeFileSync(calmPath, JSON.stringify(calmLedger));
  const calm = spawn([join(repo, 'scripts/check-ledger-deadline.mjs'),
    '--now', '2026-12-10T00:00:00Z', '--ledger', calmPath,
    '--fail-on-warning']);
  assert.equal(calm.status, 0, `${calm.stdout}${calm.stderr}`);
  assert.match(calm.stdout, /warning=none/);
  rmSync(dir, { recursive: true, force: true });
});

test('D-05: numeric display never rounds remaining time up', () => {
  const r = spawn([join(repo, 'scripts/check-ledger-deadline.mjs'),
    '--now', '2027-01-02T00:05:46Z']);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /daysLeft=2\.99 /);
  assert.ok(!r.stdout.includes('daysLeft=3.00'), r.stdout);
  const v = spawn([join(core,
    's2-capability-ledger/src/validate-ledger.mjs')]);
  assert.match(v.stdout,
    /INDEPENDENTLY-PASSED count=\d+; allAxesMin>=9\.0 count=\d+/);
  assert.ok(!v.stdout.includes('INDEPENDENTLY-PASSED: '),
    'ambiguous slash display removed');
  assert.match(v.stdout, /externalInspection=\d+(?:\.\d+)?\/10/);
});

test('D-07: base-diff gate refuses changes outside the allowlist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v29-base-'));
  const hex = (c) => c.repeat(64);
  const write = (name, obj) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(obj));
    return p;
  };
  const base = write('base.json', {
    'modules/common-core/README.md': hex('a'),
    'src/app.mjs': hex('b'),
  });
  const inside = write('head.json', {
    'modules/common-core/README.md': hex('c'),
    'src/app.mjs': hex('b'),
    'scripts/check-base-diff.mjs': hex('d'),
  });
  const ok = spawn([join(repo, 'scripts/check-base-diff.mjs'),
    '--base', base, '--head', inside]);
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  assert.match(ok.stdout, /added=1 changed=1 deleted=0 outsideAllowlist=0/);
  const outside = write('head2.json', {
    'modules/common-core/README.md': hex('a'),
    'src/app.mjs': hex('e'),
    'package.json': hex('f'),
  });
  const bad = spawn([join(repo, 'scripts/check-base-diff.mjs'),
    '--base', base, '--head', outside]);
  assert.equal(bad.status, 1, `${bad.stdout}${bad.stderr}`);
  assert.match(bad.stderr, /outside allowlist src\/app\.mjs/);
  const malformed = write('head3.json', { '../escape.mjs': hex('a') });
  const esc = spawn([join(repo, 'scripts/check-base-diff.mjs'),
    '--base', base, '--head', malformed]);
  assert.equal(esc.status, 1, `${esc.stdout}${esc.stderr}`);
  rmSync(dir, { recursive: true, force: true });
});

test('D-01/D-02: CI acceptance and Node 20/22 limits stay explicit', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s39 = wiring.slice(wiring.indexOf('## 39.'));
  for (const needle of ['failure 3', 'ジョブログ未取得',
    'CI一次証拠は未取得', '合格ではない', '本文未取得',
    '--expect-form', '--fail-on-warning', 'check-base-diff.mjs',
    'sourceRefsDigest', 'Node 20', 'Node 22', '故意失敗',
    'head／base', '未固定アクション', 'push禁止',
    "grep -E '^\\[common-core\\] total 367/367$'"]) {
    assert.ok(s39.includes(needle), `section 39 mentions ${needle}`);
  }
  assert.ok(!s39.includes('CI証拠を取得済み'), 'no false CI claim');
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  assert.ok(runner.includes('const SUPPORTED_NODE_MAJORS = [20, 22, 24];'));
  for (const rel of ['scripts/form-detect.mjs',
    'scripts/check-base-diff.mjs']) {
    assert.ok(existsSync(join(repo, rel)), `${rel} exists`);
  }
});

test('D-01..D-07 (v29): mutation covers thirty-seven; counts 367/33', () => {
  const src = readFileSync(join(repo, 'scripts/mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 37,
    'thirty-seven mutants declared');
  assert.ok(src.includes('form mixed-judgement guard removed (D-06 v29)'));
  assert.ok(src.includes('deadline warning strict guard removed (D-04 v29)'));
  const runner = readFileSync(
    join(repo, 'scripts/run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\[('([^']+\.node-check\.mjs)'), (\d+)\]/g)];
  assert.equal(mins.length, 33);
  assert.equal(mins.reduce((s, x) => s + Number(x[3]), 0), 367);
  assert.ok(runner.includes('Perplexity v29 D-01..D-07 +8'),
    'runner provenance');
  const parity = spawn([join(repo, 'scripts/check-form-parity.mjs')]);
  assert.match(parity.stdout, /sharedFiles=59 /);
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = spawn([join(repo, 'scripts/mutation-check.mjs')]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length,
    37, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

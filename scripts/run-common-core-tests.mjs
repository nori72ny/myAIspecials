// scripts/run-common-core-tests.mjs (CI wiring A, identical in ORIGIN and SOLA)
// Runs modules/common-core/*/test/*.node-check.mjs via node --test.
// Anti silent-skip (L-1 Perplexity v6 + F-3 Claude v6): this runner
// and modules/common-core land in the same PR, so absence is never a
// valid pre-merge state for a checkout that contains the runner — it
// means the modules were deleted or not checked out, and must FAIL,
// not SKIP with exit 0. The module root is resolved from this
// script's own location, never process.cwd(), so running the runner
// from another directory still runs the real suite. Every expected
// test FILE is required by name: deleting one of the files cannot
// silently shrink the suite while CI stays green.
//
// H3 (Claude v8): presence is not enough -- emptying
// property.node-check.mjs still exited 0 with a smaller suite. Each
// expected file now also has a minimum test count, enforced from the
// file's own node --test summary. Raise a minimum when tests are
// added; never lower one to make a shrink pass. Each file runs with
// a timeout and counts come from the LAST summary block, so a test
// printing summary-like lines cannot forge its counts; skipped or
// cancelled tests fail the run.
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePinnedEnv, pinnedEnv, stripAnsi } from './pin-env.mjs';
// Holdout 2027-01-01: unknown arguments fail closed instead of
// being silently ignored (the v20 CLI-strictness class).
if (process.argv.length > 2) {
  console.error('[common-core] FAIL: bad argument (no arguments accepted)');
  process.exit(1);
}


// M-3/F-5 (Perplexity+Claude v9, integrated): minimums equal the
// actual counts; a silent shrink of even one test fails. Raise a
// minimum in the same change that adds tests; never lower one.
// L-3 test-count provenance (2026-12-31, integrated tree):
//   frozen v9 package baseline            167
//   ChatGPT v9 +12  (chatgpt-v9-regression)
//   Claude v9 +8    (claude-v9-regression)
//   Perplexity v9 + L-1..L-3 +12 (perplexity-v9-regressions: 9+3)
//   Claude v10 +14 (claude-v10-regression)
//   Claude v11 patch +4 (gate-v11)
//   v11 regressions +7 (v11-regressions: Perplexity E-1..E-8 / Claude M-1..M-3)
//   total           = 224  (15 expected files)
//   Perplexity v12 D-1/D-2 +4 (perplexity-v12-regressions)
//   total           = 228  (16 expected files)
//   Perplexity v13 F-1..F-7 +6 (perplexity-v13-regressions)
//   total           = 234  (17 expected files)
//   Perplexity v14 D-1..D-7 +7 (perplexity-v14-regressions)
//   total           = 241  (18 expected files)
//   Perplexity v15 D-1..D-10 +8 (perplexity-v15-regressions)
//   total           = 249  (19 expected files)
//   Perplexity v16 C-1/D-A..D-E +8 (perplexity-v16-regressions)
//   total           = 257  (20 expected files)
//   Perplexity v17 D-1..D-7 +8 (perplexity-v17-regressions)
//   total           = 265  (21 expected files)
//   Perplexity v18 E-1..E-8 +8 (perplexity-v18-regressions)
//   total           = 273  (22 expected files)
//   Perplexity v19 D-1..D-4 +8 (perplexity-v19-regressions)
//   total           = 281  (23 expected files)
//   Perplexity v20 D-1..D-6 +10 (perplexity-v20-regressions)
//   total           = 291  (24 expected files)
//   Perplexity v21 D-1..D-6 +10 (perplexity-v21-regressions)
//   total           = 301  (25 expected files)
//   holdout 2027-01-01 H-1..H-8 +8 (holdout-20270101-regressions)
//   total           = 309  (26 expected files)
//   Perplexity v23 D-1..D-5 +10 (perplexity-v23-regressions)
//   total           = 319  (27 expected files)
//   Perplexity v24 major-1 +8 (perplexity-v24-regressions)
//   total           = 327  (28 expected files)
//   Perplexity v25 major-1 +8 (perplexity-v25-regressions)
//   total           = 335  (29 expected files)
//   Perplexity v26 D-1..D-7 +8 (perplexity-v26-regressions)
//   total           = 343  (30 expected files)
//   Perplexity v27 D-1..D-7 +8 (perplexity-v27-regressions)
//   total           = 351  (31 expected files)
//   Perplexity v28 D1..D4 +8 (perplexity-v28-regressions)
//   total           = 359  (32 expected files)
//   Perplexity v29 D-01..D-07 +8 (perplexity-v29-regressions)
//   total           = 367  (33 expected files)
const EXPECTED_FILES = [
  ['s1-core-contract/test/core-contract.node-check.mjs', 68],
  ['s2-capability-ledger/test/capability-ledger.node-check.mjs', 24],
  ['s3-core-hardening/test/approval-signature.node-check.mjs', 21],
  ['s3-core-hardening/test/chatgpt-v9-regression.node-check.mjs', 12],
  ['s3-core-hardening/test/claude-v8-regression.node-check.mjs', 12],
  ['s3-core-hardening/test/claude-v9-regression.node-check.mjs', 8],
  ['s3-core-hardening/test/claude-v10-regression.node-check.mjs', 14],
  ['s3-core-hardening/test/cross-product-differential.node-check.mjs', 7],
  ['s3-core-hardening/test/inspection-gaps.node-check.mjs', 6],
  ['s3-core-hardening/test/ledger-chain.node-check.mjs', 9],
  ['s3-core-hardening/test/perplexity-v8-regressions.node-check.mjs', 7],
  ['s3-core-hardening/test/perplexity-v9-regressions.node-check.mjs', 12],
  ['s3-core-hardening/test/property.node-check.mjs', 13],
  ['s3-core-hardening/test/gate-v11.node-check.mjs', 4],
  ['s3-core-hardening/test/v11-regressions.node-check.mjs', 7],
  ['s3-core-hardening/test/perplexity-v12-regressions.node-check.mjs', 4],
  ['s3-core-hardening/test/perplexity-v13-regressions.node-check.mjs', 6],
  ['s3-core-hardening/test/perplexity-v14-regressions.node-check.mjs', 7],
  ['s3-core-hardening/test/perplexity-v15-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v16-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v17-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v18-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v19-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v20-regressions.node-check.mjs', 10],
  ['s3-core-hardening/test/perplexity-v21-regressions.node-check.mjs', 10],
  ['s3-core-hardening/test/holdout-20270101-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v23-regressions.node-check.mjs', 10],
  ['s3-core-hardening/test/perplexity-v24-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v25-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v26-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v27-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v28-regressions.node-check.mjs', 8],
  ['s3-core-hardening/test/perplexity-v29-regressions.node-check.mjs', 8],
];

// D-3 (Perplexity v21) + major-1 (Perplexity v24): pin the Node
// majors this suite may produce evidence on. v24 failed third-party
// reproduction outright: the inspector's sandbox runs Node 20, and
// the [22, 24] pin rejected it before a single test ran, so 319/319
// could not be reproduced and A1-A4 were unjudgeable. The suite
// uses no post-20 API (direct Node v20.19.5 run: every failure was
// the guard/meta-pin cascade, no API incompatibility), so 20 is
// added WITH its measurement in the same change (WIRING section 34:
// 327/327 on Node 20 and 24 locally; 22 remains a CI-matrix
// candidate, not measured evidence -- allowing a major here does
// not claim it was run). Any other major still fails closed instead
// of silently producing a log that looks like the pinned evidence.
// Module package.json engines states the same range
// (20.x || 22.x || 24.x); keep the two in one change.
const SUPPORTED_NODE_MAJORS = [20, 22, 24];
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!SUPPORTED_NODE_MAJORS.includes(nodeMajor)) {
  console.error(`[common-core] FAIL: unsupported node major ${nodeMajor} (${process.version}); supported majors are ${SUPPORTED_NODE_MAJORS.join(', ')} (D-3 v21)`);
  process.exit(1);
}
// D-1 (Perplexity v23) + major-1 (Perplexity v25): pin the
// evidence environment via the shared module. v25 collapsed in a
// FORCE_COLOR/CLICOLOR_FORCE caller environment: the v23 copy
// stripped FORCE_COLOR only (CLICOLOR_FORCE/CLICOLOR survived
// into test children) and four of six entry points pinned
// nothing. ensurePinnedEnv re-execs once under the pinned env
// when the caller env is hostile; it runs after the Node-major
// guard so unsupported majors still fail closed first.
ensurePinnedEnv(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(repoRoot, 'modules', 'common-core');
if (!existsSync(root)) {
  console.error('[common-core] FAIL: modules/common-core absent (runner present but modules missing; refusing silent SKIP)');
  process.exit(1);
}
const missing = EXPECTED_FILES.filter(([f]) => !existsSync(join(root, f)));
if (missing.length > 0) {
  console.error(`[common-core] FAIL: expected test file(s) missing: ${missing.map(([f]) => f).join(', ')}`);
  process.exit(1);
}
const planned = EXPECTED_FILES.map(([f, min]) => ({ file: join(root, f), min }));
// Any additional module/test files are run too, never ignored
// (minimum 1: an empty extra file is still a silent shrink).
for (const d of readdirSync(root, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const t = join(root, d.name, 'test');
  if (!existsSync(t)) continue;
  for (const f of readdirSync(t).filter((x) => x.endsWith('.node-check.mjs'))) {
    const full = join(t, f);
    if (!planned.some((p) => p.file === full)) planned.push({ file: full, min: 1 });
  }
}
planned.sort((a, b) => (a.file < b.file ? -1 : 1));
console.log(`[common-core] running ${planned.length} test file(s)`);
// M-3/E-6 (v11): record execution environment with the run so local
// and CI evidence can be compared; a local run is not CI evidence.
console.log(`[common-core] environment: node=${process.version} platform=${process.platform} arch=${process.arch} timezone=${Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'unknown'}`);

// D-1 (Perplexity v23) + major-1 (Perplexity v25): the suite must
// not depend on the caller's Node environment. FORCE_COLOR made
// node --test summary lines carry ANSI codes so the count parse
// below found nothing (tests=null); CLICOLOR_FORCE/CLICOLOR were
// not stripped at all in the v23 copy and survived into every
// test child. Pin the reporter, spawn children with the shared
// pinnedEnv(), and parse counts from ANSI-stripped output so
// 20/22/24, TTY/pipe and CI/local produce the same-shaped
// evidence even if colour leaks past the pin.
const childEnv = pinnedEnv();
let totalTests = 0;
let totalPass = 0;
let failed = false;
for (const { file, min } of planned) {
  const rel = relative(root, file);
  const r = spawnSync(process.execPath,
    ['--test', '--test-reporter=spec', file],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000,
      env: childEnv });
  process.stdout.write(r.stdout ?? '');
  process.stderr.write(r.stderr ?? '');
  // The node --test summary is the LAST summary-shaped block; a test
  // printing summary-like lines earlier must not forge the counts.
  const plainStdout = stripAnsi(r.stdout);
  const count = (label) => {
    const all = [...plainStdout.matchAll(
      new RegExp(`^[^\\n]*\\b${label} (\\d+)\\s*$`, 'gm'))];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  const tests = count('tests');
  const pass = count('pass');
  const fail = count('fail');
  const skipped = count('skipped');
  const cancelled = count('cancelled');
  if (r.error || r.status !== 0 || tests === null || pass === null || fail === null
      || fail !== 0 || pass !== tests || skipped !== 0 || cancelled !== 0) {
    console.error(`[common-core] FAIL: ${rel} exit=${r.status} tests=${tests} pass=${pass} fail=${fail}`);
    failed = true;
  } else if (tests < min) {
    console.error(`[common-core] FAIL: ${rel} ran ${tests} test(s), below minimum ${min} (silent shrink refused)`);
    failed = true;
  } else {
    console.log(`[common-core] ${rel}: ${pass}/${tests} (minimum ${min})`);
  }
  totalTests += tests ?? 0;
  totalPass += pass ?? 0;
}
console.log(`[common-core] total ${totalPass}/${totalTests}`);
process.exit(failed ? 1 : 0);

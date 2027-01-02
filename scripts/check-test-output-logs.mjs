// F-1 (Perplexity v13): test-output.log freshness check (read-only).
// A log is current only if: header states form+counts, its pass-mark
// count equals the runner minimums summed per module, and every logged
// test name still exists in the current test sources. Stale logs
// (e.g. the 224-form logs shipped in v13) exit 1. Local evidence only.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePinnedEnv } from './pin-env.mjs';
// D-1 (Perplexity v23): every evidence-producing entry point pins
// the same Node majors as the runner (D-3 v21). A guard only on the
// runner left mutation/deadline/parity/log-check free to emit
// evidence-looking output on an unmeasured runtime.
const SUPPORTED_NODE_MAJORS = [20, 22, 24];
if (!SUPPORTED_NODE_MAJORS.includes(Number(process.versions.node.split('.')[0]))) {
  console.error(`FAIL: unsupported node major (${process.version}); supported majors are ${SUPPORTED_NODE_MAJORS.join(', ')} (D-1 v23)`);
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
// Holdout 2027-01-01: unknown arguments fail closed instead of
// being silently ignored (the v20 CLI-strictness class).
if (process.argv.length > 2) {
  console.error('[log-check] FAIL: bad argument (no arguments accepted)');
  process.exit(1);
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = join(repoRoot, 'modules', 'common-core');
const runner = readFileSync(join(repoRoot, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)]
  .map((m) => [m[1], Number(m[2])]);
const modules = [...new Set(mins.map(([f]) => f.split('/')[0]))];
let failed = false;
// D-3 (Perplexity v20): the runner also executes test files that are
// not in its minimum table (minimum 1), so an unlisted file makes the
// real total larger than the logged count while this check still said
// current. Unlisted, missing or duplicated expected files fail here.
{
  const listed = mins.map(([f]) => f);
  if (new Set(listed).size !== listed.length) {
    console.error('[log-check] FAIL: duplicate expected file in runner table');
    failed = true;
  }
  for (const mod of readdirSync(core, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name)) {
    const t = join(core, mod, 'test');
    if (!existsSync(t)) continue;
    for (const f of readdirSync(t).filter((x) => x.endsWith('.node-check.mjs'))) {
      if (!listed.includes(`${mod}/test/${f}`)) {
        console.error(`[log-check] FAIL ${mod}: unlisted test file ${f} (counts diverge)`);
        failed = true;
      }
    }
  }
  for (const f of listed) {
    if (!existsSync(join(core, f))) {
      console.error(`[log-check] FAIL: expected test file missing ${f}`);
      failed = true;
    }
  }
}
for (const mod of modules) {
  const expected = mins.filter(([f]) => f.startsWith(`${mod}/`))
    .reduce((s, [, n]) => s + n, 0);
  const logPath = join(core, mod, 'test-output.log');
  if (!existsSync(logPath)) { console.error(`[log-check] FAIL ${mod}: log missing`); failed = true; continue; }
  const log = readFileSync(logPath, 'utf8');
  const header = /^# .*tests=(\d+) pass=(\d+)/m.exec(log);
  const names = [...log.matchAll(/^✔ (.+?) \(\d+(?:\.\d+)?ms\)$/gm)].map((m) => m[1]);
  const src = readdirSync(join(core, mod, 'test'))
    .filter((f) => f.endsWith('.node-check.mjs'))
    .map((f) => readFileSync(join(core, mod, 'test', f), 'utf8')).join('\n');
  const stale = names.filter((n) => !src.includes(n) && !src.includes(n.replace(/ \(.*\)$/, '')));
  // D-4 (Perplexity v27): proof scope. Counts + name-existence
  // alone called a staged log "current" even with one pass name
  // duplicated over another and a failure line appended, and the
  // environment line was never judged. A current log is exactly:
  // header, pinned environment line (supported Node major,
  // timezone=UTC), then unique pass lines and nothing else.
  const lines = log.split('\n').filter((l) => l.length > 0);
  const envOk = /^environment: node=v(20|22|24)\.\d+\.\d+ platform=\S+ arch=\S+ timezone=UTC$/
    .test(lines[1] ?? '');
  const shapeOk = lines.length === expected + 2
    && lines.slice(2).every((l) => /^✔ .+ \(\d+(?:\.\d+)?ms\)$/.test(l));
  const dupNames = names.length - new Set(names).size;
  if (!header || Number(header[1]) !== expected || Number(header[2]) !== expected
      || names.length !== expected || stale.length > 0
      || !envOk || !shapeOk || dupNames > 0) {
    console.error(`[log-check] FAIL ${mod}: header=${header?.[0] ?? 'none'} logged=${names.length} expected=${expected} staleNames=${stale.length} dupNames=${dupNames} envOk=${envOk} shapeOk=${shapeOk}`);
    failed = true;
  } else console.log(`[log-check] ${mod}: ${names.length}/${expected} current`);
}
process.exit(failed ? 1 : 0);

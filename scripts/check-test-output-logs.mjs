// F-1 (Perplexity v13): test-output.log freshness check (read-only).
// A log is current only if: header states form+counts, its pass-mark
// count equals the runner minimums summed per module, and every logged
// test name still exists in the current test sources. Stale logs
// (e.g. the 224-form logs shipped in v13) exit 1. Local evidence only.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePinnedEnv } from './pin-env.mjs';
import { detectForm } from './form-detect.mjs';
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
const ledgerText = existsSync(join(core,
  's2-capability-ledger/data/capability-ledger.json'))
  ? readFileSync(join(core,
    's2-capability-ledger/data/capability-ledger.json'), 'utf8') : '';
// D-06 (Perplexity v29): same structural judgement as parity;
// the substring scan let a mixed/real ledger claim masked logs.
const judgedForm = detectForm(ledgerText);
if (!judgedForm.ok) {
  console.error(`[log-check] FAIL: form judgement failed (${judgedForm.reason ?? judgedForm.form})`);
  process.exit(1);
}
const expectedForm = judgedForm.form;
// D1 (Perplexity v28): exact-title proof. v27 shape checks still
// called a staged log "current" when a pass name was replaced by
// a substring of the sources ('contract'), the header form was
// swapped masked<->real, durations were 0ms with a fake
// platform/arch, or pass lines were shuffled. Titles are now
// extracted exactly (literal and ${CONST} template titles) in
// sorted-file declaration order and must equal the logged names
// as a sequence; the header must name this module and the form
// the ledger actually is; environment platform/arch are
// allowlisted and every duration must be > 0.
const titlesOf = (mod) => {
  const titles = [];
  for (const f of readdirSync(join(core, mod, 'test'))
      .filter((x) => x.endsWith('.node-check.mjs')).sort()) {
    const src = readFileSync(join(core, mod, 'test', f), 'utf8');
    for (const m of src.matchAll(
        /^test\('((?:[^'\\]|\\.)*)',|^test\(`([^`]*)`,/gm)) {
      let title = m[1] ?? m[2];
      title = title.replace(/\$\{(\w+)\}/g, (_, name) => {
        const c = new RegExp(`const ${name} = (\\d+)`).exec(src);
        return c ? c[1] : `\${${name}}`;
      }).replace(/\\'/g, "'").replace(/\\\\/g, '\\');
      titles.push(title);
    }
  }
  return titles;
};
for (const mod of modules) {
  const expected = mins.filter(([f]) => f.startsWith(`${mod}/`))
    .reduce((s, [, n]) => s + n, 0);
  const logPath = join(core, mod, 'test-output.log');
  if (!existsSync(logPath)) { console.error(`[log-check] FAIL ${mod}: log missing`); failed = true; continue; }
  const log = readFileSync(logPath, 'utf8');
  const header = new RegExp(`^# ${mod} test-output\\.log -- .*\\((masked|real) form, tests=(\\d+) pass=(\\d+);.*not CI evidence.*\\)$`, 'm').exec(log);
  const names = [...log.matchAll(/^✔ (.+?) \((\d+(?:\.\d+)?)ms\)$/gm)]
    .map((m) => m[1]);
  const durationsOk = [...log.matchAll(/^✔ .+? \((\d+(?:\.\d+)?)ms\)$/gm)]
    .every((m) => Number(m[1]) > 0);
  const titles = titlesOf(mod);
  const exactTitlesOk = titles.length === names.length
    && titles.every((t, i) => t === names[i]);
  const lines = log.split('\n').filter((l) => l.length > 0);
  const envOk = /^environment: node=v(20|22|24)\.\d+\.\d+ platform=(linux|darwin|win32) arch=(x64|arm64) timezone=UTC$/
    .test(lines[1] ?? '');
  const shapeOk = lines.length === expected + 2
    && lines.slice(2).every((l) => /^✔ .+ \(\d+(?:\.\d+)?ms\)$/.test(l));
  const dupNames = names.length - new Set(names).size;
  const formOk = header !== null && header[1] === expectedForm;
  if (!header || Number(header[2]) !== expected || Number(header[3]) !== expected
      || names.length !== expected || !exactTitlesOk || !durationsOk
      || !envOk || !shapeOk || dupNames > 0 || !formOk) {
    console.error(`[log-check] FAIL ${mod}: header=${header?.[0] ?? 'none'} logged=${names.length} expected=${expected} exactTitlesOk=${exactTitlesOk} durationsOk=${durationsOk} dupNames=${dupNames} envOk=${envOk} shapeOk=${shapeOk} formOk=${formOk}`);
    failed = true;
  } else console.log(`[log-check] ${mod}: ${names.length}/${expected} current`);
}
process.exit(failed ? 1 : 0);

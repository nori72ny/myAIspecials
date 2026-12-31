// F-1 (Perplexity v13): test-output.log freshness check (read-only).
// A log is current only if: header states form+counts, its pass-mark
// count equals the runner minimums summed per module, and every logged
// test name still exists in the current test sources. Stale logs
// (e.g. the 224-form logs shipped in v13) exit 1. Local evidence only.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = join(repoRoot, 'modules', 'common-core');
const runner = readFileSync(join(repoRoot, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)]
  .map((m) => [m[1], Number(m[2])]);
const modules = [...new Set(mins.map(([f]) => f.split('/')[0]))];
let failed = false;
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
  if (!header || Number(header[1]) !== expected || Number(header[2]) !== expected
      || names.length !== expected || stale.length > 0) {
    console.error(`[log-check] FAIL ${mod}: header=${header?.[0] ?? 'none'} logged=${names.length} expected=${expected} staleNames=${stale.length}`);
    failed = true;
  } else console.log(`[log-check] ${mod}: ${names.length}/${expected} current`);
}
process.exit(failed ? 1 : 0);

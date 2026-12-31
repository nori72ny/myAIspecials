// F-7 (Perplexity v13): representative mutation check (isolated copy;
// the real tree is never mutated). Each mutant must make the named
// regression file FAIL; a surviving mutant exits 1. This is a spot
// check of guard strength, not exhaustive mutation analysis.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const MUTANTS = [
  { name: 'isPublicIpAddress always true',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'export function isPublicIpAddress(value) {',
    to: 'export function isPublicIpAddress(value) { return true; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v12-regressions.node-check.mjs' },
  { name: 'allowlist exact-match always true',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'const exact = allowlist.some(',
    to: 'const exact = true || allowlist.some(',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v13-regressions.node-check.mjs' },
];
let failed = false;
for (const m of MUTANTS) {
  const dir = mkdtempSync(join(tmpdir(), 'common-core-mutant-'));
  cpSync(join(repoRoot, 'modules'), join(dir, 'modules'), { recursive: true });
  cpSync(join(repoRoot, 'scripts'), join(dir, 'scripts'), { recursive: true });
  const p = join(dir, m.file);
  const src = readFileSync(p, 'utf8');
  if (!src.includes(m.from)) { console.error(`[mutation] FAIL ${m.name}: anchor missing`); failed = true; continue; }
  writeFileSync(p, src.replace(m.from, m.to));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', join(dir, m.test)],
    { encoding: 'utf8', env, timeout: 120000 });
  if (r.status === 0) { console.error(`[mutation] SURVIVED: ${m.name}`); failed = true; }
  else console.log(`[mutation] killed: ${m.name} (test exit=${r.status})`);
}
process.exit(failed ? 1 : 0);

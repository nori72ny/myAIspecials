// scripts/run-common-core-tests.mjs (CI wiring A, identical in ORIGIN and SOLA)
// Runs modules/common-core/*/test/*.node-check.mjs via node --test.
// Anti silent-skip (L-1 Perplexity v6 + F-3 Claude v6): this runner
// and modules/common-core land in the same PR, so absence is never a
// valid pre-merge state for a checkout that contains the runner — it
// means the modules were deleted or not checked out, and must FAIL,
// not SKIP with exit 0. The module root is resolved from this
// script's own location, never process.cwd(), so running the runner
// from another directory still runs the real suite. Every expected
// test FILE is required by name: deleting one of the seven files
// cannot silently shrink the suite while CI stays green.
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED_FILES = [
  's1-core-contract/test/core-contract.node-check.mjs',
  's2-capability-ledger/test/capability-ledger.node-check.mjs',
  's3-core-hardening/test/approval-signature.node-check.mjs',
  's3-core-hardening/test/cross-product-differential.node-check.mjs',
  's3-core-hardening/test/inspection-gaps.node-check.mjs',
  's3-core-hardening/test/ledger-chain.node-check.mjs',
  's3-core-hardening/test/property.node-check.mjs',
];

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(repoRoot, 'modules', 'common-core');
if (!existsSync(root)) {
  console.error('[common-core] FAIL: modules/common-core absent (runner present but modules missing; refusing silent SKIP)');
  process.exit(1);
}
const missing = EXPECTED_FILES.filter((f) => !existsSync(join(root, f)));
if (missing.length > 0) {
  console.error(`[common-core] FAIL: expected test file(s) missing: ${missing.join(', ')}`);
  process.exit(1);
}
const files = EXPECTED_FILES.map((f) => join(root, f));
// Any additional module/test files are run too, never ignored.
for (const d of readdirSync(root, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const t = join(root, d.name, 'test');
  if (!existsSync(t)) continue;
  for (const f of readdirSync(t).filter((x) => x.endsWith('.node-check.mjs'))) {
    const full = join(t, f);
    if (!files.includes(full)) files.push(full);
  }
}
files.sort();
console.log(`[common-core] running ${files.length} test file(s)`);
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);

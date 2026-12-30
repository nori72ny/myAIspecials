// scripts/run-common-core-tests.mjs (CI wiring A, identical in ORIGIN and SOLA)
// Runs modules/common-core/*/test/*.node-check.mjs via node --test.
// Anti silent-skip: absent modules/ = explicit SKIP (exit 0, only valid
// before the common-core PR merges); present but zero test files = FAIL.
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const root = join(process.cwd(), 'modules', 'common-core');
if (!existsSync(root)) {
  console.log('[common-core] SKIP: modules/common-core absent (pre-merge state only)');
  process.exit(0);
}
const files = readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) => {
    const t = join(root, d.name, 'test');
    return existsSync(t)
      ? readdirSync(t).filter((f) => f.endsWith('.node-check.mjs')).map((f) => join(t, f))
      : [];
  })
  .sort();
if (files.length === 0) {
  console.error('[common-core] FAIL: modules/common-core exists but no *.node-check.mjs found');
  process.exit(1);
}
console.log(`[common-core] running ${files.length} test file(s)`);
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);

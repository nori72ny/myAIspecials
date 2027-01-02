// F-3 (Perplexity v13): form-parity digest (read-only). Hashes the
// files that must be IDENTICAL between masked (ORIGIN) and real-data
// (SOLA) forms, and reports which form this tree is. Run in both
// trees: equal digest + full suite green in BOTH is the only basis
// for a both-forms claim; one form never proves the other.
// --compare <digest> exits 1 on mismatch.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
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

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = join(repoRoot, 'modules', 'common-core');
// Excluded by design (form-specific): ledger data, pin, S2 README,
// test-output.log files. D-3 (Perplexity v27): the blanket
// package.json exclusion also exempted the three MODULE
// package.json files, which DATA_SEPARATION requires
// byte-identical (engines included) -- they could drift between
// forms while the digest still agreed (sharedFiles=51). Only the
// repo-root package.json is form-specific, and it is outside the
// walked trees (modules/common-core + scripts), so no package.json
// exclusion belongs here; shared files are 56 (51 + 3 module package.json + v27/v28 test files).
const EXCLUDE = [/s2-capability-ledger\/data\//, /s2-capability-ledger\/README\.md$/,
  /test-output\.log$/];
const files = [];
// D-3 (Perplexity v20): a symlinked shared file would hash content
// from outside the tree, so two forms could agree on a digest neither
// form actually contains. Refuse symlinks outright.
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) {
  const p = join(d, e.name);
  if (e.isSymbolicLink() || lstatSync(p).isSymbolicLink()) {
    console.error(`[form-parity] FAIL: symlinked file refused ${relative(repoRoot, p)}`);
    process.exit(1);
  }
  // Holdout 2027-01-01: non-regular files (FIFO/device/socket)
  // would block or stream outside content into the digest; refuse.
  if (e.isDirectory()) walk(p);
  else if (!lstatSync(p).isFile()) {
    console.error(`[form-parity] FAIL: non-regular file refused ${relative(repoRoot, p)}`);
    process.exit(1);
  } else files.push(p); } };
walk(core); walk(join(repoRoot, 'scripts'));
const shared = files.map((p) => relative(repoRoot, p)).sort()
  .filter((r) => !EXCLUDE.some((re) => re.test(r)));
const h = createHash('sha256');
for (const rel of shared) { h.update(rel); h.update('\0');
  h.update(readFileSync(join(repoRoot, rel))); h.update('\0'); }
const digest = h.digest('hex');
const ledgerPath = join(core, 's2-capability-ledger', 'data', 'capability-ledger.json');
let form = 'unknown';
if (existsSync(ledgerPath)) {
  const text = readFileSync(ledgerPath, 'utf8');
  form = text.includes('expiresAtRedacted') ? 'masked' : 'real';
}
console.log(`[form-parity] form=${form} sharedFiles=${shared.length} sha256=${digest}`);
const argv = process.argv.slice(2);
if (argv.length !== 0 && !(argv.length === 2 && argv[0] === '--compare'
    && /^[0-9a-f]{64}$/.test(argv[1]))) {
  console.error('[form-parity] FAIL: bad argument (only --compare <sha256hex>)');
  process.exit(1);
}
const i = argv.indexOf('--compare');
if (i !== -1 && argv[i + 1] !== digest) {
  console.error('[form-parity] FAIL: digest mismatch (forms diverge)');
  process.exit(1);
}

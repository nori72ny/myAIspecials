// D-07 (Perplexity v29): base-diff gate, read-only. The v29
// package stated "36 files changed vs base" but shipped no
// base..head file list, so "new module only / existing behaviour
// unchanged" could not be verified from the package. This check
// takes two JSON manifests ({ "path": "<sha256hex>", ... } for
// base and head trees) and fails closed when any added, changed
// or deleted path is outside the common-core allowlist, or when
// a manifest is malformed. It does not fetch anything: producing
// the manifests from the real base/head SHAs (and shipping them
// in the next package) stays an integration step (WIRING §39).
import { readFileSync } from 'node:fs';
import { ensurePinnedEnv } from './pin-env.mjs';

const SUPPORTED_NODE_MAJORS = [20, 22, 24];
if (!SUPPORTED_NODE_MAJORS.includes(Number(process.versions.node.split('.')[0]))) {
  console.error(`FAIL: unsupported node major (${process.version}); supported majors are ${SUPPORTED_NODE_MAJORS.join(', ')} (D-07 v29)`);
  process.exit(1);
}
ensurePinnedEnv(import.meta.url);

const argv = process.argv.slice(2);
const opt = new Map();
for (let i = 0; i < argv.length; i += 2) {
  const k = argv[i]; const v = argv[i + 1];
  if (!['--base', '--head'].includes(k) || v === undefined
      || v.startsWith('--') || opt.has(k)) {
    console.error(`[base-diff] FAIL: bad argument ${k ?? ''}`);
    process.exit(1);
  }
  opt.set(k, v);
}
if (!opt.has('--base') || !opt.has('--head')) {
  console.error('[base-diff] FAIL: --base and --head manifests required');
  process.exit(1);
}
const load = (p) => {
  let obj;
  try { obj = JSON.parse(readFileSync(p, 'utf8')); } catch {
    console.error(`[base-diff] FAIL: unreadable manifest ${p}`);
    process.exit(1);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)
      || Object.keys(obj).length === 0) {
    console.error(`[base-diff] FAIL: manifest shape ${p}`);
    process.exit(1);
  }
  for (const [path, digest] of Object.entries(obj)) {
    if (!path || path.startsWith('/') || path.split('/').includes('..')
        || path.includes('\\') || !/^[0-9a-f]{64}$/.test(digest)) {
      console.error(`[base-diff] FAIL: manifest entry ${path}`);
      process.exit(1);
    }
  }
  return obj;
};
const base = load(opt.get('--base'));
const head = load(opt.get('--head'));
// Allowlist: the common-core module tree and its named scripts.
// Anything else changing (existing app code, root package.json,
// workflows) must be judged separately, never waved through here.
const ALLOWED = [/^modules\/common-core\//,
  /^scripts\/(run-common-core-tests|pin-env|check-test-output-logs|check-form-parity|check-ledger-deadline|check-base-diff|form-detect|mutation-check)\.mjs$/];
const added = []; const changed = []; const deleted = [];
for (const p of Object.keys(head)) {
  if (!(p in base)) added.push(p);
  else if (base[p] !== head[p]) changed.push(p);
}
for (const p of Object.keys(base)) if (!(p in head)) deleted.push(p);
const outside = [...added, ...changed, ...deleted]
  .filter((p) => !ALLOWED.some((re) => re.test(p))).sort();
console.log(`[base-diff] added=${added.length} changed=${changed.length} `
  + `deleted=${deleted.length} outsideAllowlist=${outside.length}`);
if (outside.length > 0) {
  for (const p of outside) console.error(`[base-diff] FAIL: outside allowlist ${p}`);
  process.exit(1);
}

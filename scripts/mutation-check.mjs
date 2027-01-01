// F-7 (Perplexity v13) + D-6 (Perplexity v14) + D-9 (Perplexity
// v15) + D-E (Perplexity v16) + D-4 (Perplexity v17) + E-3
// (Perplexity v18) + D-4 (Perplexity v19) + D-5 (Perplexity v20)
// + D-2/D-4 (Perplexity v21):
// mutation check expanded 2 -> 6 -> 8 -> 10 -> 13 -> 15 -> 18 -> 22
// -> 24 mutants (v20 adds approval-signature verify, ledger-chain
// prev-hash, ledger-deadline invalid-record and log-check
// unlisted-file guards, so mutants are no longer validator-only;
// v21 adds the NAT64 outright-refusal and ledger null-expiry
// guards)
// (canonical-IPv4 guard, endpoint format, DNS-answer check,
// ledger STALE, port-0 guard, special-purpose IPv4 guard,
// backslash guard, canonical-authority-host guard, ::/96 guard,
// reserved-name guard, pre-path '@' guard, reserved-TLD
// suffixes, 3ffe::/16 guard, label hyphen-edge guard, label
// length guard, FQDN length guard). Still a spot check, not
// exhaustive mutation analysis; a surviving mutant exits 1.
// (isolated copy;
// the real tree is never mutated). Each mutant must make the named
// regression file FAIL; a surviving mutant exits 1. This is a spot
// check of guard strength, not exhaustive mutation analysis.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
// Holdout 2027-01-01: unknown arguments fail closed instead of
// being silently ignored (the v20 CLI-strictness class).
if (process.argv.length > 2) {
  console.error('[mutation] FAIL: bad argument (no arguments accepted)');
  process.exit(1);
}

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
  { name: 'isCanonicalIpv4 always true (leading-zero bypass returns)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'export function isCanonicalIpv4(host) {',
    to: 'export function isCanonicalIpv4(host) { return true; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v14-regressions.node-check.mjs' },
  { name: 'isValidEndpoint always true',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'export function isValidEndpoint(value) {',
    to: 'export function isValidEndpoint(value) { return true; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/v11-regressions.node-check.mjs' },
  { name: 'DNS answer public check removed',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "answers.some((a) => !isPublicIpAddress(a))) reasons.push('DNS_ANSWER_NOT_PUBLIC');",
    to: "false) reasons.push('DNS_ANSWER_NOT_PUBLIC'); // MUTANT",
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v13-regressions.node-check.mjs' },
  { name: 'port-0 guard removed (D-2 v15)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "|| rawPort === '0'",
    to: '|| false /* MUTANT */',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v15-regressions.node-check.mjs' },
  { name: 'special-purpose IPv4 guard removed (D-4 v15)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'if (a === 192 && ((b === 31 && c === 196)',
    to: 'if (false && a === 192 && ((b === 31 && c === 196) /* MUTANT */',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v15-regressions.node-check.mjs' },
  { name: 'backslash guard removed (C-1 v16)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "if (value.includes('\\\\') || !/^https:\\/\\//i.test(value)) return false;",
    to: 'if (!/^https:\\/\\//i.test(value)) return false; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v16-regressions.node-check.mjs' },
  { name: 'canonical authority host guard removed (C-1 v16)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'if (!isCanonicalAuthorityHost(rawHost)) return false;',
    to: 'if (false) return false; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v16-regressions.node-check.mjs' },
  { name: '::/96 v4-compatible guard removed (D-1 v17)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'if (zeros(6)) return true; // ::/96 v4-compatible: refuse outright',
    to: 'if (zeros(6)) return embeddedV4Private(g[6], g[7]); // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v17-regressions.node-check.mjs' },
  { name: 'reserved-name suffix guard removed (D-2 v17)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "|| RESERVED_SUFFIXES.some((sfx) => host.endsWith(sfx))) return false;",
    to: '|| false) return false; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v17-regressions.node-check.mjs' },
  { name: 'pre-path at-sign guard removed (D-3 v17)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "if (prePath.includes('@')) return false;",
    to: 'if (false) return false; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v17-regressions.node-check.mjs' },
  { name: 'reserved-TLD suffixes removed (E-1 v18)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "'.test', '.invalid', '.example'",
    to: "'.test-mutant', '.invalid-mutant', '.example-mutant'",
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v18-regressions.node-check.mjs' },
  { name: '3ffe::/16 6bone guard removed (E-2 v18)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'if (a === 0x3ffe) return true; // 3ffe::/16 6bone (deprecated)',
    to: 'if (false) return true; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v18-regressions.node-check.mjs' },
  { name: 'label hyphen-edge guard removed (D-1 v19)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: "&& !label.startsWith('-') && !label.endsWith('-'))",
    to: '&& true) // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v19-regressions.node-check.mjs' },
  { name: 'label length guard removed (D-2 v19)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: '&& label.length <= 63',
    to: '&& label.length <= 999 /* MUTANT */',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v19-regressions.node-check.mjs' },
  { name: 'FQDN length guard removed (D-2 v19)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'if (name.length > 253) return false;',
    to: 'if (false) return false; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v19-regressions.node-check.mjs' },
  { name: 'approval signature verify always ok (D-5 v20)',
    file: 'modules/common-core/s3-core-hardening/src/approval-signature.mjs',
    from: "? null : 'SIGNATURE_INVALID';",
    to: '? null : null; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/approval-signature.node-check.mjs' },
  { name: 'ledger-chain prev-hash break ignored (D-5 v20)',
    file: 'modules/common-core/s3-core-hardening/src/ledger-chain.mjs',
    from: 'if (entry.prevHash !== expectedPrev) errors.push(`${tag}:PREV_HASH_BREAK`);',
    to: 'if (false) errors.push(`${tag}:PREV_HASH_BREAK`); // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/ledger-chain.node-check.mjs' },
  { name: 'ledger deadline invalid record accepted (D-2/D-5 v20)',
    file: 'scripts/check-ledger-deadline.mjs',
    from: "if (!Number.isFinite(m)) bad('measuredAt unparseable');",
    to: "if (!Number.isFinite(m)) continue; // MUTANT",
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v20-regressions.node-check.mjs' },
  { name: 'log-check unlisted test file ignored (D-3/D-5 v20)',
    file: 'scripts/check-test-output-logs.mjs',
    from: "if (!listed.includes(`${mod}/test/${f}`)) {",
    to: 'if (false) { // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v20-regressions.node-check.mjs' },
  { name: 'NAT64 outright-refusal guard removed (D-2 v21)',
    file: 'modules/common-core/s1-core-contract/src/validator.mjs',
    from: 'if (a === 0x64 && b === 0xff9b) return true; // NAT64: refuse outright (D-2 v21)',
    to: 'if (a === 0x64 && b === 0xff9b && c === 0) return embeddedV4Private(g[6], g[7]); // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v21-regressions.node-check.mjs' },
  { name: 'ledger deadline null expiry accepted (D-4 v21)',
    file: 'scripts/check-ledger-deadline.mjs',
    from: 'const hasExpiry = r.expiresAt !== undefined;',
    to: 'const hasExpiry = r.expiresAt !== undefined && r.expiresAt !== null; // MUTANT',
    test: 'modules/common-core/s3-core-hardening/test/perplexity-v21-regressions.node-check.mjs' },
  { name: 'ledger deadline never STALE',
    file: 'scripts/check-ledger-deadline.mjs',
    from: 'const stale = now > deadline;',
    to: 'const stale = false; // MUTANT',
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
  const env = { ...process.env, COMMON_CORE_MUTATION_NESTED: '1' }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', join(dir, m.test)],
    { encoding: 'utf8', env, timeout: 120000 });
  if (r.status === 0) { console.error(`[mutation] SURVIVED: ${m.name}`); failed = true; }
  else console.log(`[mutation] killed: ${m.name} (test exit=${r.status})`);
  // D-6 v14: always remove the mutant copy (leaked copies filled /tmp).
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

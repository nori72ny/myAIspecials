// scripts/pin-env.mjs -- shared evidence-environment pinning
// (Perplexity v25 major-1, isolated fix; identical in ORIGIN and
// SOLA). The v25 inspection failed with one major finding: in a
// caller environment carrying FORCE_COLOR / CLICOLOR_FORCE the
// 327/327 evidence could not be reproduced -- ANSI colour codes in
// node --test summary lines break the runner's count parse
// (tests=null), so the total collapses. The v23 D-1 pinning had
// three structural gaps, reproduced on the v25 form:
//   (1) it stripped FORCE_COLOR only: CLICOLOR_FORCE / CLICOLOR
//       survived into every runner test child (staged dummy tests
//       printed CLICOLOR_FORCE=1 CLICOLOR=1 in the child env), so
//       any CLICOLOR-honouring reporter/tool in the chain still
//       emits ANSI even though Node core ignores those variables;
//   (2) only the runner and mutation check pinned at all --
//       check-ledger-deadline, check-form-parity,
//       check-test-output-logs and validate-ledger ran the
//       caller's NODE_OPTIONS preload inside the evidence process
//       with no re-exec;
//   (3) the pinning logic was copy-pasted in two places, so the
//       lists could drift (and did: neither copy knew CLICOLOR*).
// This module is the single source: every evidence entry point
// calls ensurePinnedEnv(import.meta.url) after its Node-major
// guard (unsupported majors still fail closed first, even under a
// NODE_OPTIONS preload that fakes process.version), and every
// child process is spawned with pinnedEnv(). Judgement code never
// reads these variables; this is about reproducible evidence only.
// Not a pass; CI evidence remains unobtained (WIRING section 35).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Variables that can inject code (NODE_OPTIONS/NODE_PATH) or force
// colour output (FORCE_COLOR honoured by Node core;
// CLICOLOR_FORCE/CLICOLOR honoured by the wider tool chain) into
// evidence. Presence with any non-empty value -- including "0",
// whose meaning differs per tool -- triggers the pinned re-exec.
export const HOSTILE_ENV_KEYS = [
  'NODE_OPTIONS', 'NODE_PATH',
  'FORCE_COLOR', 'CLICOLOR_FORCE', 'CLICOLOR', 'COLORTERM',
  // D-6 (Perplexity v26): preload-class injection beyond Node.
  // LD_PRELOAD/DYLD_* load native code into every child (v26 form:
  // ld.so error fired in the pinned child too), OPENSSL_CONF can
  // load engines, NODE_EXTRA_CA_CERTS changes the trust store.
  'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH', 'OPENSSL_CONF', 'NODE_EXTRA_CA_CERTS',
];

// D-2 (Perplexity v27): LC_ALL overrides LANG and every LC_*
// category in POSIX locale resolution, yet the v26 pin judged
// only LANG/LANGUAGE: needsPin({LC_ALL:'ja_JP.UTF-8'}) was false
// and LC_CTYPE/LC_MESSAGES/LC_TIME survived pinnedEnv (even via
// extra), so a locale-only caller environment produced evidence
// in the unpinned process. Judge and strip the whole class.
export const LOCALE_ENV_KEYS = [
  'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_COLLATE', 'LC_TIME',
  'LC_NUMERIC', 'LC_MONETARY', 'LC_PAPER', 'LC_NAME', 'LC_ADDRESS',
  'LC_TELEPHONE', 'LC_MEASUREMENT', 'LC_IDENTIFICATION',
];
const PINNED_LOCALE = /^C(\.UTF-?8)?$/i;

// True when the caller environment would make this process produce
// evidence under unpinned conditions.
export function needsPin(env = process.env) {
  return HOSTILE_ENV_KEYS.some((k) => env[k])
    || Boolean(env.TZ && env.TZ !== 'UTC')
    // D-6 (v26): locale survived pinnedEnv (LANG=ja_JP.UTF-8 kept),
    // so message language / collation could vary the evidence.
    || Boolean(env.LANG && !PINNED_LOCALE.test(env.LANG))
    || Boolean(env.LANGUAGE && env.LANGUAGE !== 'C')
    || LOCALE_ENV_KEYS.some((k) => env[k] && !PINNED_LOCALE.test(env[k]));
}

// The one pinned child environment. Extra entries are applied
// first and can never unpin: NO_COLOR/TZ/LC_ALL are forced after
// them and every hostile key is deleted after them, so a caller
// passing { FORCE_COLOR: '1' } as extra still gets a clean env.
export function pinnedEnv(base = process.env, extra = {}) {
  const env = { ...base, ...extra };
  for (const k of HOSTILE_ENV_KEYS) delete env[k];
  // D-2 (v27): strip every LC_* category after extra, then force
  // the pinned locale; extra can never re-add a category.
  for (const k of LOCALE_ENV_KEYS) delete env[k];
  env.NO_COLOR = '1'; env.TZ = 'UTC';
  env.LC_ALL = 'C'; env.LANG = 'C'; env.LANGUAGE = 'C';
  delete env.NODE_TEST_CONTEXT;
  // Pin bookkeeping never leaks into children: a spawned entry
  // point must judge its own environment from scratch.
  delete env.COMMON_CORE_ENV_PINNED;
  delete env.COMMON_CORE_ENV_PIN_DEPTH;
  return env;
}

// Sanitising child env is not enough: a caller's NODE_OPTIONS
// preload already ran inside THIS process before any guard could
// execute. If the caller environment is hostile, re-exec once
// under the pinned environment so the evidence process itself is
// the pinned one, and exit with its status. The preload
// unavoidably runs once in the pre-pin process; it must not run
// in the process that produces the evidence.
export function ensurePinnedEnv(metaUrl, argv = process.argv.slice(2)) {
  // Never trust COMMON_CORE_ENV_PINNED alone: the flag leaks into
  // child environments (runner -> test -> spawned entry point),
  // where a hostile override would then skip pinning entirely
  // (reproduced: validate-ledger printed timezone=America/New_York
  // under a leaked flag + TZ override). Judge the actual
  // environment; the pinned re-exec env is clean by construction
  // (hostile keys deleted, TZ=UTC), so this cannot loop.
  if (!needsPin()) {
    // D-6 (v26): a caller preload already ran in the pre-pin
    // process and its output cannot be retracted from the
    // evidence stream. The pinned child marks where pinned
    // evidence starts (stderr, so stdout evidence shape is
    // unchanged); anything before the sentinel is pre-pin output.
    if (process.env.COMMON_CORE_ENV_PINNED === '1'
        && Number(process.env.COMMON_CORE_ENV_PIN_DEPTH) >= 1) {
      console.error('[pin-env] pinned-evidence-start');
    }
    return false;
  }
  const depth = Number(process.env.COMMON_CORE_ENV_PIN_DEPTH) || 0;
  if (depth >= 2) {
    // Pinning did not take (broken pin-env): refuse evidence
    // instead of re-execing forever (unbounded process chain).
    console.error('[pin-env] FAIL: environment still hostile after '
      + 'pinned re-exec; refusing unpinned evidence');
    process.exit(1);
  }
  const env = pinnedEnv();
  env.COMMON_CORE_ENV_PINNED = '1';
  env.COMMON_CORE_ENV_PIN_DEPTH = String(depth + 1);
  const r = spawnSync(process.execPath, [fileURLToPath(metaUrl), ...argv],
    { env, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

// Defence in depth for count parsing: even if colour somehow
// leaks into a child's summary lines (a reporter or wrapper that
// forces ANSI despite the pinned env), the parse must still find
// the counts instead of collapsing the total to null.
export function stripAnsi(text) {
  return String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');
}

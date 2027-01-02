// F-5 (Perplexity v13): ledger deadline report, READ-ONLY. Never
// rewrites measuredAt/expiresAt to extend freshness. Exit 0 fresh,
// 2 stale (oldest record outside the 30-day window or an expiresAt
// passed), 1 unreadable. --now ISO and --ledger PATH exist for tests;
// defaults are the real clock and the bundled ledger.
import { readFileSync } from 'node:fs';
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

const args = process.argv.slice(2);
// D-2 (Perplexity v20): strict argument parsing. A missing value or an
// unknown flag previously fell back to the bundled ledger and could
// print fresh for a ledger the caller never named (fail-open).
const opt = (() => {
  const seen = new Map();
  for (let i = 0; i < args.length; i += 1) {
    const k = args[i];
    // D-04 (Perplexity v29): --fail-on-warning is a valueless flag;
    // CI uses it so the 7-day warning window cannot stay green
    // until the deadline silently passes (exit 3, distinct from
    // STALE exit 2 and unreadable exit 1).
    if (k === '--fail-on-warning') {
      if (seen.has(k)) {
        console.error(`[ledger-deadline] FAIL: bad argument ${k}`);
        process.exit(1);
      }
      seen.set(k, '1');
      continue;
    }
    const v = args[i + 1];
    if (!['--now', '--ledger'].includes(k) || v === undefined
        || v.startsWith('--') || seen.has(k)) {
      console.error(`[ledger-deadline] FAIL: bad argument ${k ?? ''}`);
      process.exit(1);
    }
    seen.set(k, v);
    i += 1;
  }
  return (k) => seen.get(k) ?? null;
})();
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const ledgerPath = opt('--ledger') ?? join(repoRoot, 'modules', 'common-core',
  's2-capability-ledger', 'data', 'capability-ledger.json');
// Strict ISO instant for --now (seconds and timezone required), the
// same shape the S1 validator accepts; Date.parse alone also accepts
// locale strings whose meaning depends on the host.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const parseStamp = (v, allowDate) => {
  if (typeof v !== 'string') return NaN;
  // D-4 (Perplexity v21): Date.parse rolls nonexistent instants
  // over instead of rejecting them (2026-02-30T00:00:00Z parsed as
  // 2026-03-02, T24:00:00 as the next day), so a rolled-over
  // expiresAt read fresh and a rolled-over --now silently shifted
  // the judgement day. Validate every component against the real
  // calendar/clock; leap second 23:59:60 is refused too (no layer
  // here can represent it).
  const inst = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(v);
  if (inst) {
    const [, y, mo, d, hh, mm, ss, tz] = inst;
    const day = new Date(Date.UTC(+y, +mo - 1, +d));
    const realDay = day.getUTCFullYear() === +y
      && day.getUTCMonth() === +mo - 1 && day.getUTCDate() === +d;
    const realClock = +hh <= 23 && +mm <= 59 && +ss <= 59;
    const realOffset = tz === 'Z'
      || (Number(tz.slice(1, 3)) <= 14 && Number(tz.slice(4, 6)) <= 59
        && !(Number(tz.slice(1, 3)) === 14 && Number(tz.slice(4, 6)) !== 0));
    return realDay && realClock && realOffset ? Date.parse(v) : NaN;
  }
  if (ISO_INSTANT.test(v)) return NaN; // shape matched but unvalidated above
  if (allowDate && ISO_DATE.test(v)) {
    const t = Date.parse(`${v}T00:00:00Z`);
    // Reject rolled-over dates (2026-02-30) instead of normalising.
    return Number.isFinite(t) && new Date(t).toISOString().startsWith(v) ? t : NaN;
  }
  return NaN;
};
const now = opt('--now') ? parseStamp(opt('--now'), false) : Date.now();
if (!Number.isFinite(now)) { console.error('[ledger-deadline] FAIL: --now unparseable'); process.exit(1); }
let rawLedger;
try { rawLedger = readFileSync(ledgerPath, 'utf8'); }
catch (e) { console.error(`[ledger-deadline] FAIL: unreadable (${e.code ?? 'parse'})`); process.exit(1); }
// D-4 (Perplexity v23): JSON.parse silently keeps the LAST of
// duplicate object keys, so a ledger carrying two expiresAt (or two
// records arrays) read fresh here while a first-wins parser reads
// the stale one -- the verdict depended on the parser, not the
// data. Scan the raw text for duplicate keys at any object level
// (keys decoded, so escape spellings collide too) and refuse.
const duplicateKey = (text) => {
  const stack = [];
  let i = 0;
  const readString = () => {
    let j = i + 1;
    while (j < text.length) {
      if (text[j] === '\\') j += 2;
      else if (text[j] === '"') break;
      else j += 1;
    }
    const token = text.slice(i, j + 1);
    i = j + 1;
    try { return JSON.parse(token); } catch { return token; }
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const s = readString();
      let j = i;
      while (j < text.length && ' \t\r\n'.includes(text[j])) j += 1;
      const top = stack[stack.length - 1];
      if (text[j] === ':' && top && top.kind === 'object') {
        if (top.keys.has(s)) return s;
        top.keys.add(s);
      }
    } else if (ch === '{') { stack.push({ kind: 'object', keys: new Set() }); i += 1; }
    else if (ch === '[') { stack.push({ kind: 'array' }); i += 1; }
    else if (ch === '}' || ch === ']') { stack.pop(); i += 1; }
    else i += 1;
  }
  return null;
};
const dupKey = duplicateKey(rawLedger);
if (dupKey !== null) {
  console.error(`[ledger-deadline] FAIL: duplicate JSON key ${JSON.stringify(dupKey)}`);
  process.exit(1);
}
let ledger;
try { ledger = JSON.parse(rawLedger); }
catch (e) { console.error(`[ledger-deadline] FAIL: unreadable (${e.code ?? 'parse'})`); process.exit(1); }
// D-4 (Perplexity v23): asOf was never read here, so a future or
// unparseable asOf still printed fresh -- the ledger's own snapshot
// instant must be a real, non-future instant and must not predate
// the records it claims to summarise (checked against measuredAt
// in the record loop below via latestMeasured).
const asOf = parseStamp(ledger?.asOf, false);
if (!Number.isFinite(asOf)) {
  console.error('[ledger-deadline] FAIL: asOf unparseable');
  process.exit(1);
}
if (asOf > now) {
  console.error('[ledger-deadline] FAIL: asOf in the future');
  process.exit(1);
}
const records = ledger && typeof ledger === 'object' && !Array.isArray(ledger)
  && Array.isArray(ledger.records) ? ledger.records : null;
if (!records || records.length === 0) { console.error('[ledger-deadline] FAIL: no records'); process.exit(1); }
const DAY = 86400000;
let oldest = null; let earliestExpiry = null; let redacted = 0;
let latestMeasured = null;
const seenRecordIds = new Set();
// D-2 (Perplexity v20): every record must carry a parseable, non-future
// measuredAt and a parseable expiresAt when present. Unparseable or
// future stamps were previously skipped, so a mixed ledger printed
// fresh, and an all-invalid ledger crashed with a stack trace.
for (const [i, r] of records.entries()) {
  const bad = (why) => {
    console.error(`[ledger-deadline] FAIL: record ${i} ${why}`);
    process.exit(1);
  };
  if (!r || typeof r !== 'object' || Array.isArray(r)) bad('not an object');
  // D-4 (Perplexity v23): duplicate or missing recordId makes the
  // record count (and any per-record claim) ambiguous; refuse.
  if (typeof r.recordId !== 'string' || r.recordId.length === 0) {
    bad('recordId missing');
  }
  if (seenRecordIds.has(r.recordId)) bad(`duplicate recordId ${r.recordId}`);
  seenRecordIds.add(r.recordId);
  const m = parseStamp(r.measuredAt, true);
  if (!Number.isFinite(m)) bad('measuredAt unparseable');
  if (m > now) bad('measuredAt in the future');
  if (oldest === null || m < oldest) oldest = m;
  if (latestMeasured === null || m > latestMeasured) latestMeasured = m;
  // D-4 (Perplexity v21): an explicit expiresAt:null was treated as
  // absent, so expiry was unjudged yet the state printed plain
  // fresh (not even fresh-with-redacted-unknown). Present means
  // present: null must fail the parse below like any bad stamp.
  const hasExpiry = r.expiresAt !== undefined;
  const hasRedacted = r.expiresAtRedacted !== undefined;
  if (hasRedacted && r.expiresAtRedacted !== true) bad('expiresAtRedacted not true');
  if (hasExpiry && hasRedacted) bad('expiresAt and expiresAtRedacted both present');
  if (hasExpiry) {
    const x = parseStamp(r.expiresAt, true);
    if (!Number.isFinite(x)) bad('expiresAt unparseable');
    if (earliestExpiry === null || x < earliestExpiry) earliestExpiry = x;
  }
  if (hasRedacted) redacted += 1;
}
if (latestMeasured !== null && asOf < latestMeasured) {
  console.error('[ledger-deadline] FAIL: asOf predates latest measuredAt');
  process.exit(1);
}
const windowEnd = oldest === null ? null : oldest + 30 * DAY;
const deadline = [windowEnd, earliestExpiry].filter((x) => x !== null)
  .reduce((a, b) => Math.min(a, b), Infinity);
// D-04 (Perplexity v29): the deadline instant itself is stale;
// now > deadline read fresh at exactly the deadline (exit 0).
const stale = now >= deadline;
// D-4 (Perplexity v14): name WHY it is stale, and never let a masked
// form read as plainly fresh when expiry values are redacted away:
// state=fresh-with-redacted-unknown means the 30-day window is fresh
// but expiresAt freshness is UNJUDGED here (the real form was STALE
// on a passed expiresAt while the masked form printed fresh).
const staleReason = !stale ? 'none'
  : (earliestExpiry !== null && now > earliestExpiry ? 'expiresAt' : 'window-30d');
const state = stale ? 'STALE' : (redacted > 0 ? 'fresh-with-redacted-unknown' : 'fresh');
// D-3 (Perplexity v26): one day before the deadline this check
// still printed plain fresh/exit 0 with no warning, so the
// 2027-01-05 09:00 JST re-update could be missed silently.
// Warn inside 7 days (exit code unchanged; STALE stays exit 2).
const warning = !stale && (deadline - now) <= 7 * DAY
  ? 'deadline-within-7d' : 'none';
// D-05 (Perplexity v29): daysLeft floors to 2dp; toFixed rounded
// 2.996 up to 3.00, overstating the time left. Displayed
// remaining time must never exceed the real remaining time.
const daysLeft = (Math.floor(((deadline - now) / DAY) * 100) / 100).toFixed(2);
console.log(`[ledger-deadline] records=${records.length} oldest=${new Date(oldest).toISOString()} `
  + `deadline=${new Date(deadline).toISOString()} daysLeft=${daysLeft} `
  + `expiresAtRedacted=${redacted} state=${state} staleReason=${staleReason} warning=${warning}`);
const warningFails = opt('--fail-on-warning') !== null && warning !== 'none';
process.exit(stale ? 2 : warningFails ? 3 : 0);

// F-5 (Perplexity v13): ledger deadline report, READ-ONLY. Never
// rewrites measuredAt/expiresAt to extend freshness. Exit 0 fresh,
// 2 stale (oldest record outside the 30-day window or an expiresAt
// passed), 1 unreadable. --now ISO and --ledger PATH exist for tests;
// defaults are the real clock and the bundled ledger.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
// D-2 (Perplexity v20): strict argument parsing. A missing value or an
// unknown flag previously fell back to the bundled ledger and could
// print fresh for a ledger the caller never named (fail-open).
const opt = (() => {
  const seen = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i]; const v = args[i + 1];
    if (!['--now', '--ledger'].includes(k) || v === undefined
        || v.startsWith('--') || seen.has(k)) {
      console.error(`[ledger-deadline] FAIL: bad argument ${k ?? ''}`);
      process.exit(1);
    }
    seen.set(k, v);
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
let ledger;
try { ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')); }
catch (e) { console.error(`[ledger-deadline] FAIL: unreadable (${e.code ?? 'parse'})`); process.exit(1); }
const records = ledger && typeof ledger === 'object' && !Array.isArray(ledger)
  && Array.isArray(ledger.records) ? ledger.records : null;
if (!records || records.length === 0) { console.error('[ledger-deadline] FAIL: no records'); process.exit(1); }
const DAY = 86400000;
let oldest = null; let earliestExpiry = null; let redacted = 0;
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
  const m = parseStamp(r.measuredAt, true);
  if (!Number.isFinite(m)) bad('measuredAt unparseable');
  if (m > now) bad('measuredAt in the future');
  if (oldest === null || m < oldest) oldest = m;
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
const windowEnd = oldest === null ? null : oldest + 30 * DAY;
const deadline = [windowEnd, earliestExpiry].filter((x) => x !== null)
  .reduce((a, b) => Math.min(a, b), Infinity);
const stale = now > deadline;
// D-4 (Perplexity v14): name WHY it is stale, and never let a masked
// form read as plainly fresh when expiry values are redacted away:
// state=fresh-with-redacted-unknown means the 30-day window is fresh
// but expiresAt freshness is UNJUDGED here (the real form was STALE
// on a passed expiresAt while the masked form printed fresh).
const staleReason = !stale ? 'none'
  : (earliestExpiry !== null && now > earliestExpiry ? 'expiresAt' : 'window-30d');
const state = stale ? 'STALE' : (redacted > 0 ? 'fresh-with-redacted-unknown' : 'fresh');
console.log(`[ledger-deadline] records=${records.length} oldest=${new Date(oldest).toISOString()} `
  + `deadline=${new Date(deadline).toISOString()} daysLeft=${((deadline - now) / DAY).toFixed(2)} `
  + `expiresAtRedacted=${redacted} state=${state} staleReason=${staleReason}`);
process.exit(stale ? 2 : 0);

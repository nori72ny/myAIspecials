// F-5 (Perplexity v13): ledger deadline report, READ-ONLY. Never
// rewrites measuredAt/expiresAt to extend freshness. Exit 0 fresh,
// 2 stale (oldest record outside the 30-day window or an expiresAt
// passed), 1 unreadable. --now ISO and --ledger PATH exist for tests;
// defaults are the real clock and the bundled ledger.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i === -1 ? null : args[i + 1]; };
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const ledgerPath = opt('--ledger') ?? join(repoRoot, 'modules', 'common-core',
  's2-capability-ledger', 'data', 'capability-ledger.json');
const now = opt('--now') ? Date.parse(opt('--now')) : Date.now();
if (!Number.isFinite(now)) { console.error('[ledger-deadline] FAIL: --now unparseable'); process.exit(1); }
let ledger;
try { ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')); }
catch (e) { console.error(`[ledger-deadline] FAIL: unreadable (${e.code ?? 'parse'})`); process.exit(1); }
const records = Array.isArray(ledger.records) ? ledger.records : [];
if (records.length === 0) { console.error('[ledger-deadline] FAIL: no records'); process.exit(1); }
const DAY = 86400000;
let oldest = null; let earliestExpiry = null; let redacted = 0;
for (const r of records) {
  const m = Date.parse(r.measuredAt);
  if (Number.isFinite(m) && (oldest === null || m < oldest)) oldest = m;
  if (r.expiresAt) { const x = Date.parse(r.expiresAt);
    if (Number.isFinite(x) && (earliestExpiry === null || x < earliestExpiry)) earliestExpiry = x; }
  if (r.expiresAtRedacted) redacted += 1;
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

#!/usr/bin/env node
// CLI: validate the S2 capability ledger with the S1 contract validator
// and print the summary + shadow routing results. Read-only, no network.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLedger, validateLedger, summarizeLedger, freshnessReport, runShadowRouting } from './ledger.mjs';

// Optional args: [ledgerPath] [pinPath] [--now=<ISO>] in any order
// (tests point the paths at copies; v8 integration: --now must not
// be mistaken for the ledger path, nor a path for the instant).
const argv = process.argv.slice(2);
const unknownFlags = argv.filter((a) => a.startsWith('--')
  && !a.startsWith('--now=') && !a.startsWith('--counts='));
if (unknownFlags.length > 0 || argv.filter((a) => a.startsWith('--now=')).length > 1
    || argv.filter((a) => a.startsWith('--counts=')).length > 1) {
  console.log('validation: NG');
  console.log('  error: UNKNOWN_CLI_FLAG');
  process.exit(1);
}
const positional = argv.filter((a) => !a.startsWith('--now=') && !a.startsWith('--counts='));
if (positional.length > 2) {
  console.log('validation: NG');
  console.log('  error: TOO_MANY_CLI_ARGUMENTS');
  process.exit(1);
}
let ledger;
try { ledger = loadLedger(positional[0]); } catch {
  console.log('validation: NG');
  console.log('  error: LEDGER_UNREADABLE');
  process.exit(1);
}
if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) {
  console.log('validation: NG');
  console.log('  error: LEDGER_REQUIRED');
  process.exit(1);
}
// M3 (Claude v8): the CLI must actually use the pin. Without
// expectedDigest a consistently rewritten ledger (e.g. 37/47 ->
// 47/47 passed) validated OK here. The pin sits beside the data, so
// this catches drift/tampering of one file, not both -- external
// anchoring remains a wiring requirement (DATA_SEPARATION rule 4).
// A missing/unreadable pin fails closed, never validates unpinned.
const pinPath = positional[1]
  ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'ledger-pin.json');
let pin;
try { pin = JSON.parse(readFileSync(pinPath, 'utf8')); } catch { pin = null; }
if (!pin || typeof pin.digest !== 'string' || pin.digest.length === 0) {
  console.log('validation: NG');
  console.log('  error: LEDGER_PIN_REQUIRED');
  process.exit(1);
}
// D5: freshness is judged at run time, not at the ledger's fixed
// asOf; a stale ledger fails this CLI instead of printing OK.
// D-07 (Perplexity v8): the evaluation instant is explicit and
// reproducible (--now=<ISO instant>, e.g. --now=<ledger.asOf> for the
// at-asOf view); without it the run time is used and printed, so a
// date-driven stale result (oldest record 2026-12-06 leaves the
// 30-day window at 2027-01-05T09:00:00+09:00 (date-only measuredAt is UTC midnight; F-7 Claude v9)) is never a silent self-NG. Stale-only
// failure exits 2, distinct from validation/shadow failure (1), so
// automation can tell "ledger needs updating" from "ledger invalid".
const nowArg = argv.find((a) => a.startsWith('--now='));
const nowIso = nowArg ? nowArg.slice('--now='.length) : new Date().toISOString();
// F-9 (Claude v9): --counts=<json file {recordId: currentDenominator}>
// lets the CLI detect stale denominators (STALE_RECORD_DENOMINATOR);
// without it the note below says denominators are asOf values.
const countsArg = argv.find((a) => a.startsWith('--counts='));
let currentCounts;
if (countsArg) {
  try { currentCounts = JSON.parse(readFileSync(countsArg.slice('--counts='.length), 'utf8')); }
  catch { currentCounts = null; }
  if (!currentCounts || typeof currentCounts !== 'object' || Array.isArray(currentCounts)) {
    console.log('validation: NG'); console.log('  error: CURRENT_COUNTS_UNREADABLE');
    process.exit(1);
  }
}
const validation = validateLedger(ledger, {
  now: nowIso, expectedDigest: pin.digest, currentCounts,
});
const summary = summarizeLedger(ledger);
const freshness = freshnessReport(ledger, nowIso);
console.log(`evaluatedAt: ${nowIso}${nowArg ? ' (--now)' : ' (run time)'}`);
// M-3 (Claude v11): record the execution environment with every
// ledger verdict, so a result can be reproduced / compared across
// machines instead of floating free of node/platform/timezone.
console.log(`environment: node=${process.version} platform=${process.platform} arch=${process.arch} ` +
  `timezone=${Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'unknown'}`);
// Validation verdict prints before shadow routing so a broken ledger
// still reports NG by name instead of dying inside the rehearsal.
console.log(`validation: ${validation.ok ? 'OK' : 'NG'}`);
for (const e of validation.errors.slice(0, 200)) console.log(`  error: ${e}`);
if (validation.errors.length > 200) {
  console.log(`  error: TOO_MANY_VALIDATION_ERRORS (${validation.errors.length} total)`);
}
let shadow;
try { shadow = runShadowRouting(ledger); } catch {
  console.log('shadow: NG');
  console.log('  error: SHADOW_ROUTING_FAILED');
  process.exit(1);
}

console.log(`ledger: ${ledger.ledgerId} ${ledger.ledgerVersion} asOf=${ledger.asOf} status=${ledger.status}`);
console.log(`records: ${summary.total} byOwner=${JSON.stringify(summary.byOwner)}`);
console.log(`byStage: ${JSON.stringify(summary.byStage)}`);
console.log(`INDEPENDENTLY-PASSED: ${summary.independentlyPassed} / allAxesMin>=9.0: ${summary.allAxesMinAtLeast9} (external pass = 0, not a pass)`);
// D4 (Perplexity v7, integrated): redacted-expiry records are
// unknown, counted separately; "fresh N/N" must never cover them.
// D5 (Perplexity v7): denominators/numerators are asOf-time values
// and may be stale against current measurements; currentCounts
// detects that when supplied, this CLI cannot know them, so it
// says so instead of printing an unqualified green.
const unknownFresh = freshness.filter((f) => f.fresh === null);
console.log(`fresh (<=30d at run time): ${freshness.filter((f) => f.fresh === true).length}/${freshness.length}` +
  (unknownFresh.length ? ` unknown=${unknownFresh.length} (${unknownFresh.map((f) => f.recordId).join(',')})` : '') +
  (freshness.some((f) => f.fresh === false) ? ` stale=${freshness.filter((f) => f.fresh === false).map((f) => f.recordId).join(',')}` : ''));
// E-5 (Perplexity v11): the denominator note must name the actual
// CLI flag and must not claim "unchecked" after --counts was given.
console.log(countsArg
  ? `note: record denominators are asOf=${ledger.asOf} values; staleness was checked ` +
    'against the --counts file supplied (a mismatch fails validation; not a pass)'
  : `note: record denominators are asOf=${ledger.asOf} values and may differ from current ` +
    'measurements (e.g. a test-count record can lag the current suite); denominator ' +
    'staleness was NOT checked -- pass --counts=<json file {recordId: currentDenominator}> ' +
    'to check it (not a pass)');
console.log('shadow routing (decision only, nothing executed):');
for (const s of shadow) {
  const d = s.decision;
  console.log(`  ${s.id}: status=${d.status} lead=${d.lead ?? '-'} coordinator=${d.coordinator ?? '-'} ` +
    `reason=${d.reasonCode} rule=${d.ruleId} interop=${d.interopAllowed} approval=${d.requiresApproval} ` +
    `valid=${s.validationOk} deterministic=${s.deterministic}`);
}
const shadowOk = shadow.every((s) => s.validationOk && s.deterministic && s.decision.reasonCode);
console.log(`shadow: ${shadow.filter((s) => s.validationOk && s.deterministic).length}/${shadow.length} valid+deterministic`);
const staleOnly = !validation.ok && shadowOk
  && validation.errors.length > 0
  && validation.errors.every((e) => e.includes('RECORD_STALE_AT_NOW'));
if (staleOnly) {
  console.log('result: STALE (exit 2) -- ledger records left the 30-day window; update the ledger, this is not a validation defect');
}
process.exit(validation.ok && shadowOk ? 0 : staleOnly ? 2 : 1);

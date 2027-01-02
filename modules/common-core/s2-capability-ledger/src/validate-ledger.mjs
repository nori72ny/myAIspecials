#!/usr/bin/env node
// CLI: validate the S2 capability ledger with the S1 contract validator
// and print the summary + shadow routing results. Read-only, no network.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePinnedEnv } from '../../../../scripts/pin-env.mjs';
import { existsSync } from 'node:fs';
import { loadLedger, validateLedger, summarizeLedger, freshnessReport, evidenceReadiness, verifyEvidenceAnchor, ledgerDigest, runShadowRouting } from './ledger.mjs';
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

// Optional args: [ledgerPath] [pinPath] [--now=<ISO>] in any order
// (tests point the paths at copies; v8 integration: --now must not
// be mistaken for the ledger path, nor a path for the instant).
const argv = process.argv.slice(2);
const unknownFlags = argv.filter((a) => a.startsWith('--')
  && !a.startsWith('--now=') && !a.startsWith('--counts=')
  && !a.startsWith('--anchor=') && a !== '--require-external-anchor');
if (unknownFlags.length > 0 || argv.filter((a) => a.startsWith('--now=')).length > 1
    || argv.filter((a) => a.startsWith('--counts=')).length > 1
    || argv.filter((a) => a.startsWith('--anchor=')).length > 1
    || argv.filter((a) => a === '--require-external-anchor').length > 1) {
  console.log('validation: NG');
  console.log('  error: UNKNOWN_CLI_FLAG');
  process.exit(1);
}
const positional = argv.filter((a) => !a.startsWith('--now=')
  && !a.startsWith('--counts=') && !a.startsWith('--anchor=')
  && a !== '--require-external-anchor');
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

// M-02 evidence manifest: when present beside the pin, it must match
// the ledger digest / asOf / record-id set exactly, or validation
// fails closed. The manifest is NOT an external anchor (it travels
// with the ledger); anchorStatus is printed so nobody reads it as one.
const manifestPath = join(dirname(pinPath), 'evidence-manifest.json');
let manifestStatus = 'absent';
if (existsSync(manifestPath)) {
  let manifest = null;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { manifest = null; }
  const recordIds = Array.isArray(ledger.records)
    ? ledger.records.map((r) => r?.recordId) : [];
  const manifestOk = manifest
    && manifest.ledgerDigest === ledgerDigest(ledger)
    && manifest.asOf === ledger.asOf
    && manifest.ledgerVersion === ledger.ledgerVersion
    && Array.isArray(manifest.recordIds)
    && manifest.recordIds.length === recordIds.length
    && manifest.recordIds.every((id, i) => id === recordIds[i])
    && manifest.readyForPassCounting === false
    && manifest.anchorStatus === 'not-externally-anchored';
  if (!manifestOk) {
    console.log('validation: NG');
    console.log('  error: EVIDENCE_MANIFEST_MISMATCH');
    process.exit(1);
  }
  manifestStatus = `verified anchorStatus=${manifest.anchorStatus} externalInspection=${manifest.externalInspection?.score ?? 'unknown'}/10`;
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
// M-02 external anchor: --anchor=<json file> supplies the digest /
// record-id set / asOf / version pinned outside this tree (reviewed
// commit or signed manifest). --require-external-anchor makes its
// absence a hard failure, so wiring/automation can never read a
// data-adjacent pin+manifest validation as externally anchored.
// Without either flag the CLI still validates (drift detection) but
// prints anchorStatus=not-externally-anchored and readiness stays
// not-ready for pass counting.
const anchorArg = argv.find((a) => a.startsWith('--anchor='));
const requireAnchor = argv.includes('--require-external-anchor');
let anchor = null;
if (anchorArg) {
  try { anchor = JSON.parse(readFileSync(anchorArg.slice('--anchor='.length), 'utf8')); }
  catch { anchor = null; }
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
    console.log('validation: NG');
    console.log('  error: EVIDENCE_ANCHOR_UNREADABLE');
    process.exit(1);
  }
} else if (requireAnchor) {
  console.log('validation: NG');
  console.log('  error: EXTERNAL_ANCHOR_REQUIRED');
  process.exit(1);
}
const anchorVerdict = anchor
  ? verifyEvidenceAnchor(ledger, anchor, nowIso)
  : { ok: false, errors: ['EVIDENCE_ANCHOR_REQUIRED'],
      anchorStatus: 'not-externally-anchored' };
if (anchor && !anchorVerdict.ok) {
  console.log('validation: NG');
  for (const e of anchorVerdict.errors) console.log(`  error: ${e}`);
  process.exit(1);
}
const validation = validateLedger(ledger, {
  now: nowIso, expectedDigest: pin.digest, currentCounts,
});
const summary = summarizeLedger(ledger, nowIso);
const readiness = evidenceReadiness(ledger, nowIso, anchor ?? undefined);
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
// D-05 (Perplexity v29): label both counts; the old slash display
// ("0 / allAxesMin>=9.0: 0") read as a fraction.
console.log(`INDEPENDENTLY-PASSED count=${summary.independentlyPassed}; allAxesMin>=9.0 count=${summary.allAxesMinAtLeast9} (external pass = 0, not a pass)`);
console.log(`evidence readiness: fresh=${readiness.fresh}/${readiness.total} stale=${readiness.stale} unknown=${readiness.unknown} ` +
  `stalePassed=${readiness.stalePassedRecordIds.length} unknownPassed=${readiness.unknownPassedRecordIds.length} ` +
  `readyForPassCounting=${readiness.readyForPassCounting} reasons=${readiness.reasons.join(',') || 'none'} (not a pass)`);
console.log(`evidence manifest: ${manifestStatus} (manifest beside the ledger is not an external anchor)`);
console.log(anchor
  ? `evidence anchor: verified anchorStatus=${anchorVerdict.anchorStatus} source=${anchor.anchorSource} anchoredAt=${anchor.anchoredAt} (provenance of the anchor file is a wiring acceptance item)`
  : 'evidence anchor: absent anchorStatus=not-externally-anchored (pass --anchor=<file> pinned outside this tree; --require-external-anchor fails closed without it)');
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

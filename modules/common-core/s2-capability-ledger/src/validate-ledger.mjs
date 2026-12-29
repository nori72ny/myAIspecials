#!/usr/bin/env node
// CLI: validate the S2 capability ledger with the S1 contract validator
// and print the summary + shadow routing results. Read-only, no network.
import { loadLedger, validateLedger, summarizeLedger, freshnessReport, runShadowRouting } from './ledger.mjs';

const ledger = loadLedger();
const validation = validateLedger(ledger);
const summary = summarizeLedger(ledger);
const freshness = freshnessReport(ledger, new Date().toISOString());
const shadow = runShadowRouting(ledger);

console.log(`ledger: ${ledger.ledgerId} ${ledger.ledgerVersion} asOf=${ledger.asOf} status=${ledger.status}`);
console.log(`records: ${summary.total} byOwner=${JSON.stringify(summary.byOwner)}`);
console.log(`byStage: ${JSON.stringify(summary.byStage)}`);
console.log(`INDEPENDENTLY-PASSED: ${summary.independentlyPassed} / allAxesMin>=9.0: ${summary.allAxesMinAtLeast9} (external pass = 0, not a pass)`);
console.log(`fresh (<=30d at run time): ${freshness.filter((f) => f.fresh).length}/${freshness.length}` +
  (freshness.some((f) => !f.fresh) ? ` stale=${freshness.filter((f) => !f.fresh).map((f) => f.recordId).join(',')}` : ''));
console.log(`validation: ${validation.ok ? 'OK' : 'NG'}`);
for (const e of validation.errors) console.log(`  error: ${e}`);
console.log('shadow routing (decision only, nothing executed):');
for (const s of shadow) {
  const d = s.decision;
  console.log(`  ${s.id}: status=${d.status} lead=${d.lead ?? '-'} coordinator=${d.coordinator ?? '-'} ` +
    `reason=${d.reasonCode} rule=${d.ruleId} interop=${d.interopAllowed} approval=${d.requiresApproval} ` +
    `valid=${s.validationOk} deterministic=${s.deterministic}`);
}
const shadowOk = shadow.every((s) => s.validationOk && s.deterministic && s.decision.reasonCode);
console.log(`shadow: ${shadow.filter((s) => s.validationOk && s.deterministic).length}/${shadow.length} valid+deterministic`);
process.exit(validation.ok && shadowOk ? 0 : 1);

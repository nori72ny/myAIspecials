// S2 capability ledger (shadow, read-only, unwired).
// Dependency-free: Node.js standard library only. No network, no writes.
// Validation reuses the S1 contract validator as the single source of truth.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CONTRACT,
  validateCapabilityRecord,
  validateEvidenceClaim,
  decideRouting,
  validateRoutingDecision,
  parseIsoInstant,
  parseDateOrInstant,
  snapshotFrozen,
  snapshotErrorCode,
  MAX_IDENTIFIER_LENGTH,
  MAX_UNKNOWN_FIELD_ENUM,
  isBoundedId,
  reasonKey,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const LEDGER_PATH = join(here, '..', 'data', 'capability-ledger.json');
export const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_LEDGER_FILE_BYTES = 8 * 1024 * 1024;
export function loadLedger(path = LEDGER_PATH) {
  const text = readFileSync(path, 'utf8');
  if (text.length > MAX_LEDGER_FILE_BYTES) throw new Error('LEDGER_FILE_TOO_LARGE');
  return JSON.parse(text);
}

const VALUE_SEMANTICS = [
  'measured-count',
  'external-score',
  'unverified-marker-not-a-measurement',
  'estimate-not-a-measurement',
];

// Extra ledger-level rules on top of the S1 record validator.
// These guard honesty invariants the S1 validator alone does not express:
// source citation, no fabricated all-axes minimum, no passed UNVERIFIED,
// and INDEPENDENTLY-PASSED only with independence + all axes >= 9.0.
// Canonical digest of the whole ledger. Internal consistency rules cannot
// detect a consistent rewrite (e.g. 37/47 -> 47/47 with passed=true, or a
// deleted record); only an externally pinned digest/record set can (N-08).
// The pin must come from a trusted anchor (reviewed commit / signed
// manifest), never from the ledger file itself.
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
export function ledgerDigest(ledger) {
  return createHash('sha256').update(canon(ledger)).digest('hex');
}

const LEDGER_FIELDS = new Set([
  'asOf', 'contractRef', 'honestyNotes', 'ledgerId', 'ledgerVersion',
  'planRef', 'policyRef', 'provisionalThresholds', 'records', 'status',
]);
export function validateLedger(rawLedger, rawOpts = {}) {
  const errors = [];
  // F-03 (ChatGPT v9): revoked/throwing Proxy refuses by name.
  let rawIsObject = false;
  try {
    rawIsObject = !!rawLedger && typeof rawLedger === 'object' && !Array.isArray(rawLedger);
  } catch { rawIsObject = false; }
  if (!rawIsObject) return { ok: false, errors: ['LEDGER_REQUIRED'] };
  // D6: judge a frozen snapshot read once; hostile getters refuse.
  let ledger; let opts;
  try {
    ledger = snapshotFrozen(rawLedger);
    opts = {
      expectedDigest: rawOpts.expectedDigest,
      expectedRecordIds: rawOpts.expectedRecordIds,
      currentCounts: rawOpts.currentCounts,
      now: rawOpts.now,
    };
  } catch (e) {
    return { ok: false, errors: [snapshotErrorCode(e)] };
  }
  const ledgerUnk = Object.keys(ledger).filter((k) => !LEDGER_FIELDS.has(k)).sort();
  if (ledgerUnk.length > MAX_UNKNOWN_FIELD_ENUM) errors.push('TOO_MANY_UNKNOWN_FIELDS');
  for (const k of ledgerUnk.slice(0, MAX_UNKNOWN_FIELD_ENUM)) {
    errors.push(`UNKNOWN_LEDGER_FIELD:${reasonKey(k)}`);
  }
  for (const f of ['ledgerId', 'ledgerVersion']) {
    if (!isBoundedId(ledger[f])) {
      errors.push(typeof ledger[f] === 'string'
        && ledger[f].length > MAX_IDENTIFIER_LENGTH
        ? `IDENTIFIER_TOO_LONG:${f}`
        : `${f === 'ledgerId' ? 'LEDGER_ID' : 'LEDGER_VERSION'}_REQUIRED`);
    }
  }
  // Header honesty fields are structural claims, not decoration: the
  // CLI prints status, so an unvalidated status could claim a pass.
  if (ledger.status !== 'shadow-unwired-readonly') errors.push('LEDGER_STATUS_INVALID');
  if (!Array.isArray(ledger.honestyNotes) || ledger.honestyNotes.length === 0
      || ledger.honestyNotes.length > 64
      || ledger.honestyNotes.some((n) => typeof n !== 'string' || !n || n.length > 2048)) {
    errors.push('HONESTY_NOTES_REQUIRED');
  }
  for (const f of ['contractRef', 'planRef', 'policyRef']) {
    if (!(typeof ledger[f] === 'string' && ledger[f].length > 0
        && ledger[f].length <= 2048)) errors.push(`${f.toUpperCase()}_REQUIRED`);
  }
  // Thresholds cited by the ledger must match the contract (single
  // source); a ledger quietly carrying different override thresholds
  // than the routing table would be a time-consistency style drift.
  const th = ledger.provisionalThresholds;
  if (!th || typeof th !== 'object' || Array.isArray(th)
      || Object.keys(th).some((k) => !['adoptedByOwnerAt',
        'capabilityOverrideMaxAgeDays', 'capabilityOverrideMinDenominator',
        'defaultLead', 'passThresholdAllAxesMin'].includes(k))
      || th.capabilityOverrideMaxAgeDays !== CONTRACT.capabilityOverride.maxAgeDays
      || th.capabilityOverrideMinDenominator !== CONTRACT.capabilityOverride.minDenominator
      || th.passThresholdAllAxesMin !== CONTRACT.capabilityOverride.passThresholdAllAxesMin
      || th.defaultLead !== CONTRACT.routing.defaultLead) {
    errors.push('PROVISIONAL_THRESHOLDS_MISMATCH_CONTRACT');
  }
  // F-04 (ChatGPT v9): the external digest pin is REQUIRED. Omitting
  // it previously validated a consistently rewritten ledger (37/47 ->
  // 47/47 passed=true) on internal consistency alone. The pin must
  // come from an external anchor (reviewed commit / signed manifest);
  // a digest computed from the ledger being judged proves nothing and
  // wiring must never supply it that way.
  if (!(typeof opts.expectedDigest === 'string'
      && /^[0-9a-f]{64}$/.test(opts.expectedDigest))) {
    errors.push('LEDGER_DIGEST_PIN_REQUIRED');
  } else if (ledgerDigest(ledger) !== opts.expectedDigest) {
    errors.push('LEDGER_DIGEST_MISMATCH');
  }
  if (opts.expectedRecordIds !== undefined) {
    const actual = Array.isArray(ledger.records) ? ledger.records.map((r) => r?.recordId) : [];
    // F-02: read the pinned id set by index; a caller-supplied
    // iterator must not present a different set than the indexed one.
    let expected = null;
    try {
      if (Array.isArray(opts.expectedRecordIds)
          && opts.expectedRecordIds.length <= 10000) {
        expected = [];
        for (let i = 0; i < opts.expectedRecordIds.length; i++) {
          expected.push(opts.expectedRecordIds[i]);
        }
      }
    } catch { expected = null; }
    const actualSet = new Set(actual);
    const expectedSet = expected ? new Set(expected) : null;
    if (!expected || expected.some((id) => !isBoundedId(id))
        || actual.length !== expected.length
        || actualSet.size !== actual.length
        || expectedSet.size !== expected.length
        || expected.some((id) => !actualSet.has(id))) {
      errors.push('LEDGER_RECORD_SET_MISMATCH');
    }
  }
  const asOf = parseIsoInstant(ledger.asOf);
  if (!Number.isFinite(asOf)) errors.push('AS_OF_REQUIRED');
  if (!Array.isArray(ledger.records) || ledger.records.length === 0) {
    errors.push('RECORDS_REQUIRED');
    return { ok: false, errors };
  }
  // D5 (Claude v7): freshness was judged only against the ledger's
  // own fixed asOf, so a stale ledger validated forever. When the
  // caller supplies a trusted now (the CLI always does), asOf must
  // not be in the future and every record must still be inside the
  // 30-day window and unexpired at that now. Without opts.now this
  // stays a reproducible structural check and claims no freshness.
  // F-04: a trusted evaluation time is likewise required; without it
  // a stale ledger validated forever against its own fixed asOf.
  if (opts.now === undefined) {
    errors.push('TRUSTED_NOW_REQUIRED');
  } else {
    const nowMs = typeof opts.now === 'number' ? opts.now : parseIsoInstant(opts.now);
    if (!Number.isFinite(nowMs)) errors.push('INVALID_NOW');
    else {
      if (Number.isFinite(asOf) && asOf > nowMs) errors.push('AS_OF_IN_FUTURE');
      for (const f of freshnessReport(ledger, nowMs)) {
        // Integration: fresh===null (redacted expiry, D4) is unknown,
        // not provably stale; it is reported as unknown by the CLI
        // and never counted fresh, but does not fail as stale. An
        // age-provable stale redacted record still reports false.
        if (f.fresh === false) errors.push(`${f.recordId}: RECORD_STALE_AT_NOW`);
      }
    }
  }
  const seenRecordIds = new Set();
  for (const record of ledger.records) {
    if (!record || typeof record !== 'object') { errors.push('RECORD_NOT_OBJECT'); continue; }
    const id = isBoundedId(record.recordId) ? record.recordId : '(invalid recordId)';
    const s1 = validateCapabilityRecord(record, { now: ledger.asOf });
    for (const e of s1.errors) errors.push(`${id}: ${e}`);

    if (!isBoundedId(record.recordId)) {
      errors.push(`${id}: ${typeof record.recordId === 'string'
        && record.recordId.length > MAX_IDENTIFIER_LENGTH
        ? 'IDENTIFIER_TOO_LONG:recordId' : 'RECORD_ID_REQUIRED'}`);
    } else if (seenRecordIds.has(record.recordId)) {
      errors.push(`${id}: DUPLICATE_RECORD_ID`);
    } else {
      seenRecordIds.add(record.recordId);
    }
    if (typeof record.labelJa !== 'string' || record.labelJa.length === 0
        || record.labelJa.length > 2048) errors.push(`${id}: LABEL_REQUIRED`);
    if (typeof record.metricDefinition !== 'string' || record.metricDefinition.length === 0
        || record.metricDefinition.length > 2048) {
      errors.push(`${id}: METRIC_DEFINITION_REQUIRED`);
    }
    if (!VALUE_SEMANTICS.includes(record.valueSemantics)) errors.push(`${id}: UNKNOWN_VALUE_SEMANTICS`);
    if (!Array.isArray(record.sourceRefs) || record.sourceRefs.length === 0
        || record.sourceRefs.length > 64 ||
        record.sourceRefs.some((s) => !s || typeof s.file !== 'string' || !s.file
          || s.file.length > 2048 || typeof s.locator !== 'string' || !s.locator
          || s.locator.length > 2048
          || Object.keys(s).some((k) => !['file', 'locator'].includes(k)))) {
      errors.push(`${id}: SOURCE_REF_REQUIRED`);
    } else if (new Set(record.sourceRefs.map((s) => `${s.file}\u0000${s.locator}`)).size
        !== record.sourceRefs.length) {
      // E-4 (Perplexity v11): duplicated citations cite nothing twice.
      // The masked form previously carried one identical generic
      // locator for all 26 refs, so no record could be traced to its
      // own source entry; masked locators are now record-specific
      // (private-ledger:<recordId>#n, detail stays private).
      errors.push(`${id}: SOURCE_REF_DUPLICATE`);
    }
    // Time consistency: measuredAt after asOf is rejected by the S1
    // record validator (now = ledger.asOf); expiresAt must follow
    // measuredAt (below) and freshness vs asOf is reported separately.
    if (typeof record.passed !== 'boolean') errors.push(`${id}: PASSED_FLAG_REQUIRED`);
    if (typeof record.independent !== 'boolean') errors.push(`${id}: INDEPENDENT_FLAG_REQUIRED`);
    // F-5: caseCount (evaluation cases) and inspectionCount are
    // distinct from denominator; when present they must be positive
    // integers, never silently coerced.
    for (const field of ['caseCount', 'inspectionCount']) {
      if (record[field] !== undefined
          && !(Number.isInteger(record[field]) && record[field] > 0)) {
        errors.push(`${id}: ${field === 'caseCount' ? 'CASE_COUNT' : 'INSPECTION_COUNT'}_MUST_BE_POSITIVE_INTEGER`);
      }
    }
    if (record.taskCategory !== undefined && !isBoundedId(record.taskCategory)) {
      errors.push(`${id}: ${typeof record.taskCategory === 'string'
        && record.taskCategory.length > MAX_IDENTIFIER_LENGTH
        ? 'IDENTIFIER_TOO_LONG:taskCategory'
        : 'TASK_CATEGORY_MUST_BE_NON_EMPTY_STRING'}`);
    }
    // D4 (Perplexity v7, integrated): expiresAtRedacted marks a
    // masked-form record whose private expiry was removed. It must
    // be exactly true and cannot coexist with a visible expiresAt.
    if (record.expiresAtRedacted !== undefined
        && (record.expiresAtRedacted !== true || record.expiresAt !== undefined)) {
      errors.push(`${id}: EXPIRES_AT_REDACTED_MUST_BE_TRUE_WITHOUT_EXPIRES_AT`);
    }
    if (record.expiresAt !== undefined) {
      const exp = parseIsoInstant(record.expiresAt);
      if (!Number.isFinite(exp)) errors.push(`${id}: EXPIRES_AT_MUST_BE_ISO_INSTANT`);
      else if (!(exp > parseDateOrInstant(record.measuredAt))) errors.push(`${id}: EXPIRES_AT_MUST_FOLLOW_MEASURED_AT`);
    }
    for (const field of ['creatorId', 'evaluatorId']) {
      if (record[field] !== undefined && !isBoundedId(record[field])) {
        errors.push(`${id}: ${typeof record[field] === 'string'
          && record[field].length > MAX_IDENTIFIER_LENGTH
          ? `IDENTIFIER_TOO_LONG:${field}`
          : `${field.toUpperCase()}_MUST_BE_NON_EMPTY_STRING`}`);
      }
    }
    if (record.evidenceStage === 'UNVERIFIED') {
      if (record.passed === true) errors.push(`${id}: UNVERIFIED_CANNOT_PASS`);
      if (!['unverified-marker-not-a-measurement', 'estimate-not-a-measurement'].includes(record.valueSemantics)) {
        errors.push(`${id}: UNVERIFIED_MUST_BE_MARKER_OR_ESTIMATE`);
      }
      if (record.allAxesMin !== undefined) errors.push(`${id}: UNVERIFIED_CANNOT_CLAIM_ALL_AXES_MIN`);
    }
    if (['estimate-not-a-measurement', 'unverified-marker-not-a-measurement'].includes(record.valueSemantics) && record.evidenceStage !== 'UNVERIFIED') {
      errors.push(`${id}: NON_MEASUREMENT_MUST_STAY_UNVERIFIED`);
    }
    if (record.valueSemantics === 'measured-count' && record.measuredValue !== record.numerator) {
      errors.push(`${id}: COUNT_VALUE_MUST_EQUAL_NUMERATOR`);
    }
    // passed=true must agree with the measurement itself: a partial
    // count (e.g. 37/47) or a sub-9.0 external score cannot be flipped
    // to passed by relabelling alone.
    if (record.passed === true && record.valueSemantics === 'measured-count' && record.numerator !== record.denominator) {
      errors.push(`${id}: PASSED_REQUIRES_FULL_COUNT`);
    }
    if (record.passed === true && record.valueSemantics === 'external-score'
        && !(typeof record.allAxesMin === 'number' && record.allAxesMin >= CONTRACT.capabilityOverride.passThresholdAllAxesMin)) {
      errors.push(`${id}: PASSED_EXTERNAL_SCORE_REQUIRES_ALL_AXES_MIN_9`);
    }
    if (record.valueSemantics === 'external-score') {
      if (record.passed === true && !(record.measuredValue >= CONTRACT.capabilityOverride.passThresholdAllAxesMin)) errors.push(`${id}: PASSED_EXTERNAL_SCORE_REQUIRES_VALUE_9`);
      if (record.allAxesMin > record.measuredValue) errors.push(`${id}: ALL_AXES_MIN_EXCEEDS_SCORE`);
    }
    if (record.evidenceStage === 'INDEPENDENTLY-PASSED') {
      if (record.passed !== true) errors.push(`${id}: INDEPENDENTLY_PASSED_MUST_PASS`);
      if (record.independent !== true) errors.push(`${id}: INDEPENDENCE_REQUIRED`);
      if (!(typeof record.allAxesMin === 'number' && record.allAxesMin >= CONTRACT.capabilityOverride.passThresholdAllAxesMin)) {
        errors.push(`${id}: INDEPENDENTLY_PASSED_REQUIRES_ALL_AXES_MIN_9`);
      }
    }
    // Claude v5: allAxesMin is an external-score concept. A measured
    // count carrying allAxesMin 9.5 would otherwise validate and flow
    // through snapshotFromRecord into R5 as if externally scored.
    if (record.allAxesMin !== undefined && record.valueSemantics !== 'external-score') {
      errors.push(`${id}: ALL_AXES_MIN_ONLY_FOR_EXTERNAL_SCORE`);
    }
    if (record.valueSemantics === 'external-score' && record.unit !== 'score10') {
      errors.push(`${id}: EXTERNAL_SCORE_UNIT_MUST_BE_SCORE10`);
    }
    // Cross-check with the S1 evidence-claim validator where it applies.
    // UNVERIFIED markers carry no measurement, so only the passed-flag
    // rule is meaningful there; measured stages must satisfy denominator
    // and measuredAt rules (already covered) plus productionRef.
    if (record.evidenceStage !== 'UNVERIFIED') {
      const claim = validateEvidenceClaim(
        {
          stage: record.evidenceStage,
          passed: record.passed,
          numerator: record.numerator,
          denominator: record.denominator,
          measuredAt: record.measuredAt,
          productionRef: record.productionRef,
          independent: record.independent,
          creatorId: record.creatorId,
          evaluatorId: record.evaluatorId,
        },
        { now: ledger.asOf },
      );
      for (const e of claim.errors) errors.push(`${id}: evidence-claim ${e}`);
    }
  }
  if (opts.currentCounts !== undefined) {
    const countsOk = opts.currentCounts && typeof opts.currentCounts === 'object'
      && !Array.isArray(opts.currentCounts)
      && Object.values(opts.currentCounts).every(
        (v) => Number.isInteger(v) && v >= 0 && v <= 1000000000);
    if (!countsOk) errors.push('CURRENT_COUNTS_INVALID');
    for (const st of countsOk ? stalenessReport(ledger, opts.currentCounts) : []) {
      if (st.stale) {
        errors.push(`${st.recordId}: STALE_RECORD_DENOMINATOR_${st.recordedDenominator}_VS_CURRENT_${st.currentDenominator}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// F-4 (Claude v6): a record whose denominator no longer matches the
// current subject measurement is STALE, however green passed=true
// looks (shared-s1 18/18 while S1 has grown past it). The ledger
// cannot know current counts by itself, so the caller supplies them
// ({recordId: currentDenominator}); validateLedger accepts the same
// map as opts.currentCounts and then refuses stale records. Updating
// the record's numbers remains an owner-approved data change.
export function stalenessReport(ledger, currentCounts = {}) {
  // F-02/F-03: index-read records; hostile shapes report nothing
  // rather than throwing or following a replaced iterator.
  try {
    if (!ledger || !Array.isArray(ledger.records)) return [];
    const out = [];
    for (let i = 0; i < ledger.records.length; i++) {
      const r = ledger.records[i];
      if (r && Object.hasOwn(currentCounts, r.recordId)) {
        out.push({
          recordId: r.recordId,
          recordedDenominator: r.denominator,
          currentDenominator: currentCounts[r.recordId],
          passed: r.passed,
          stale: r.denominator !== currentCounts[r.recordId],
        });
      }
    }
    return out;
  } catch { return []; }
}


// M-02 external anchor (2027-01-02, 8.78/10, major 2): the digest /
// record-id set / asOf / version pinned OUTSIDE this tree (reviewed
// commit, signed manifest, or another trust domain). This function
// verifies a caller-supplied anchor against the ledger; it cannot
// prove where the anchor file came from -- provenance of the anchor
// (who pinned it, where, how it is updated) is a wiring acceptance
// item (WIRING_REQUIREMENTS sec.31). The data-adjacent evidence
// manifest is explicitly NOT an anchor: an anchor object declaring
// anchorStatus 'not-externally-anchored' is refused here.
const ANCHOR_FIELDS = new Set(['ledgerDigest', 'recordIds', 'asOf',
  'ledgerVersion', 'anchorSource', 'anchoredAt']);
export function verifyEvidenceAnchor(rawLedger, rawAnchor, now) {
  const fail = (errors) => Object.freeze({
    ok: false, errors, anchorStatus: 'not-externally-anchored' });
  let ledger; let anchor;
  try {
    ledger = snapshotFrozen(rawLedger);
    anchor = snapshotFrozen(rawAnchor);
  } catch { return fail(['EVIDENCE_ANCHOR_NOT_READABLE']); }
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)
      || !Array.isArray(ledger.records)) return fail(['LEDGER_REQUIRED']);
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
    return fail(['EVIDENCE_ANCHOR_REQUIRED']);
  }
  const errors = [];
  for (const k of Object.keys(anchor).sort()) {
    if (!ANCHOR_FIELDS.has(k)) errors.push('UNKNOWN_FIELD:' + reasonKey(k));
  }
  if (typeof anchor.ledgerDigest !== 'string'
      || !/^[0-9a-f]{64}$/.test(anchor.ledgerDigest)) {
    errors.push('ANCHOR_DIGEST_INVALID');
  } else if (anchor.ledgerDigest !== ledgerDigest(ledger)) {
    errors.push('ANCHOR_DIGEST_MISMATCH');
  }
  const recordIds = ledger.records.map((r) => r?.recordId);
  if (!Array.isArray(anchor.recordIds)
      || anchor.recordIds.length !== recordIds.length
      || anchor.recordIds.some((id, i) => id !== recordIds[i] || !isBoundedId(id))
      || new Set(anchor.recordIds).size !== anchor.recordIds.length) {
    errors.push('ANCHOR_RECORD_IDS_MISMATCH');
  }
  if (anchor.asOf !== ledger.asOf) errors.push('ANCHOR_AS_OF_MISMATCH');
  if (anchor.ledgerVersion !== ledger.ledgerVersion) {
    errors.push('ANCHOR_LEDGER_VERSION_MISMATCH');
  }
  if (!isBoundedId(anchor.anchorSource)) errors.push('ANCHOR_SOURCE_REQUIRED');
  const anchoredAt = parseIsoInstant(anchor.anchoredAt);
  if (!Number.isFinite(anchoredAt)) errors.push('ANCHOR_ANCHORED_AT_INVALID');
  const at = typeof now === 'number' ? now : parseIsoInstant(now);
  if (Number.isFinite(at) && Number.isFinite(anchoredAt) && anchoredAt > at) {
    errors.push('ANCHOR_FROM_FUTURE');
  }
  return errors.length ? fail(errors) : Object.freeze({
    ok: true, errors: [], anchorStatus: 'externally-anchored' });
}

// M-02 (external re-inspection 2027-01-02, 8.78/10, major 2):
// freshness/evidence readiness in one fail-closed summary. A stale or
// freshness-unknown record -- above all a passed=true one -- must never
// be counted toward a pass, and INDEPENDENTLY-PASSED=0 stays explicit.
// readyForPassCounting is true only when every record is provably
// fresh at a trusted now, an independently passed, all-axes>=9.0
// record exists, AND a caller-supplied external anchor verifies
// against this exact ledger. Without an anchor the readiness is
// never ready, however fresh or green the ledger claims to be: a
// consistently rewritten ledger must not count toward a pass.
export function evidenceReadiness(rawLedger, now, anchor) {
  const anchorVerdict = anchor === undefined || anchor === null
    ? { ok: false, errors: ['EVIDENCE_ANCHOR_REQUIRED'],
        anchorStatus: 'not-externally-anchored' }
    : verifyEvidenceAnchor(rawLedger, anchor, now);
  const anchorReasons = anchorVerdict.ok ? []
    : [anchorVerdict.errors.includes('EVIDENCE_ANCHOR_REQUIRED')
      ? 'EXTERNAL_ANCHOR_REQUIRED' : 'EVIDENCE_ANCHOR_MISMATCH'];
  // Count directly (not via summarizeLedger) to avoid recursion:
  // summarizeLedger embeds this readiness summary.
  let snap;
  try { snap = snapshotFrozen(rawLedger); } catch { snap = null; }
  const allRecords = snap && Array.isArray(snap.records) ? snap.records : [];
  const summary = {
    total: allRecords.length,
    independentlyPassed: allRecords.filter((r) => r?.evidenceStage === 'INDEPENDENTLY-PASSED').length,
    allAxesMinAtLeast9: allRecords.filter(
      (r) => typeof r?.allAxesMin === 'number' && r.allAxesMin >= CONTRACT.capabilityOverride.passThresholdAllAxesMin,
    ).length,
  };
  const base = {
    total: summary.total,
    independentlyPassed: summary.independentlyPassed,
    allAxesMinAtLeast9: summary.allAxesMinAtLeast9,
    readyForPassCounting: false,
  };
  const at = typeof now === 'number' ? now : parseIsoInstant(now);
  if (!Number.isFinite(at)) {
    return {
      ...base, evaluatedAt: null, fresh: 0, stale: 0,
      unknown: summary.total, staleRecordIds: [],
      unknownRecordIds: [], stalePassedRecordIds: [],
      unknownPassedRecordIds: [],
      anchorStatus: anchorVerdict.anchorStatus,
      anchorErrors: anchorVerdict.errors,
      reasons: ['TRUSTED_NOW_REQUIRED', ...anchorReasons,
        ...(summary.independentlyPassed === 0 ? ['INDEPENDENTLY_PASSED_ZERO'] : []),
        ...(summary.allAxesMinAtLeast9 === 0 ? ['ALL_AXES_MIN_9_ZERO'] : [])],
    };
  }
  let ledger;
  try { ledger = snapshotFrozen(rawLedger); } catch { ledger = null; }
  const records = ledger && Array.isArray(ledger.records) ? ledger.records : [];
  const passedById = new Map(records.map((r) => [r?.recordId, r?.passed === true]));
  const report = freshnessReport(ledger, at);
  const ids = (pred) => report.filter(pred).map((f) => f.recordId);
  const staleRecordIds = ids((f) => f.fresh === false);
  const unknownRecordIds = ids((f) => f.fresh === null);
  const stalePassedRecordIds = staleRecordIds.filter((id) => passedById.get(id));
  const unknownPassedRecordIds = unknownRecordIds.filter((id) => passedById.get(id));
  const reasons = [
    ...anchorReasons,
    ...(staleRecordIds.length ? ['STALE_RECORDS_PRESENT'] : []),
    ...(unknownRecordIds.length ? ['FRESHNESS_UNKNOWN_RECORDS_PRESENT'] : []),
    ...(stalePassedRecordIds.length ? ['STALE_PASSED_RECORDS_PRESENT'] : []),
    ...(unknownPassedRecordIds.length ? ['UNKNOWN_PASSED_RECORDS_PRESENT'] : []),
    ...(summary.independentlyPassed === 0 ? ['INDEPENDENTLY_PASSED_ZERO'] : []),
    ...(summary.allAxesMinAtLeast9 === 0 ? ['ALL_AXES_MIN_9_ZERO'] : []),
  ];
  return {
    ...base,
    evaluatedAt: new Date(at).toISOString(),
    fresh: report.filter((f) => f.fresh === true).length,
    stale: staleRecordIds.length,
    unknown: unknownRecordIds.length,
    staleRecordIds, unknownRecordIds,
    stalePassedRecordIds, unknownPassedRecordIds,
    anchorStatus: anchorVerdict.anchorStatus,
    anchorErrors: anchorVerdict.errors,
    reasons,
    readyForPassCounting: reasons.length === 0 && summary.total > 0,
  };
}

export function summarizeLedger(rawLedger, now) {
  // F-02/F-03: summarize the frozen snapshot (index-copied), so a
  // replaced records iterator cannot inflate/deflate the counts and
  // a hostile ledger summarizes as empty instead of throwing.
  let ledger;
  try { ledger = snapshotFrozen(rawLedger); } catch { ledger = null; }
  const records = ledger && Array.isArray(ledger.records) ? ledger.records : [];
  const byStage = Object.create(null);
  const byOwner = Object.create(null);
  for (const stage of CONTRACT.evidenceStages) byStage[stage] = 0;
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    byStage[record.evidenceStage] = (byStage[record.evidenceStage] ?? 0) + 1;
    byOwner[record.owner] = (byOwner[record.owner] ?? 0) + 1;
  }
  return {
    total: records.length,
    byStage: { ...byStage },
    byOwner: { ...byOwner },
    independentlyPassed: records.filter((r) => r?.evidenceStage === 'INDEPENDENTLY-PASSED').length,
    allAxesMinAtLeast9: records.filter(
      (r) => typeof r?.allAxesMin === 'number' && r.allAxesMin >= CONTRACT.capabilityOverride.passThresholdAllAxesMin,
    ).length,
    unverified: byStage.UNVERIFIED ?? 0,
    // M-02: without a trusted now, readiness is unknown and
    // readyForPassCounting stays false (fail closed).
    readiness: evidenceReadiness(rawLedger, now),
  };
}

// Freshness against the adopted 30-day window. D5 (Claude v7): the
// default evaluation time is the REAL current time, not the
// ledger's fixed asOf — defaulting to asOf reported every record
// fresh forever, however old the ledger was. Callers wanting the
// reproducible at-asOf view pass ledger.asOf explicitly. The
// comparison is exact to the millisecond: 30 days + 1ms is stale
// (ageDays is display-only, floored).
export function freshnessReport(rawLedger, now = Date.now()) {
  let ledger;
  try { ledger = snapshotFrozen(rawLedger); } catch {
    return [{ recordId: null, measuredAt: null, ageDays: null, fresh: false }];
  }
  if (!ledger || !Array.isArray(ledger.records)) {
    return [{ recordId: null, measuredAt: null, ageDays: null, fresh: false }];
  }
  const at = typeof now === 'number' ? now : parseIsoInstant(now);
  const maxAgeMs = CONTRACT.capabilityOverride.maxAgeDays * DAY_MS;
  return ledger.records.map((record) => {
    if (!record || typeof record !== 'object') {
      return { recordId: null, measuredAt: null, ageDays: null, fresh: false };
    }
    const ageMs = at - parseDateOrInstant(record.measuredAt);
    const expiresOk = record.expiresAt === undefined
      || (Number.isFinite(parseIsoInstant(record.expiresAt)) && parseIsoInstant(record.expiresAt) > at);
    // D4 (Perplexity v7, integrated): redacted expiry = freshness
    // unknown (null), never fresh; the masked form must not print
    // "fresh N/N" over records whose real deadline it cannot see.
    // Integration refinement: age staleness is still provable from
    // the visible measuredAt, so an out-of-window redacted record
    // reports false (stale), not null.
    const redacted = record.expiresAtRedacted === true;
    const ageOk = Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= maxAgeMs;
    return {
      recordId: record.recordId, measuredAt: record.measuredAt,
      ageDays: Math.floor(ageMs / DAY_MS),
      fresh: redacted && ageOk ? null : ageOk && expiresOk,
      ...(redacted ? { expiryStatus: 'redacted-private' } : {}),
    };
  });
}

export function findRecord(ledger, recordId) {
  // Index read (F-02); returns the live record by design (callers in
  // tests mutate clones). Hostile shapes are 'not found', not a trap
  // exception (F-03).
  let record = null;
  try {
    if (ledger && Array.isArray(ledger.records)) {
      for (let i = 0; i < ledger.records.length; i++) {
        if (ledger.records[i]?.recordId === recordId) { record = ledger.records[i]; break; }
      }
    }
  } catch { record = null; }
  if (!record) {
    throw new Error(`record not found: ${isBoundedId(recordId) ? recordId : '(invalid recordId)'}`);
  }
  return record;
}

// Convert a ledger record into the capability snapshot shape the S1
// routing table consumes. allAxesMin is passed through only when the
// source actually establishes it; otherwise the snapshot is (correctly)
// unusable for a capability override.
export function snapshotFromRecord(record) {
  const snapshot = {
    denominator: record.denominator,
    evidenceStage: record.evidenceStage,
    measuredAt: record.measuredAt,
    evidenceRef: `capability-ledger:${record.recordId}`,
    // Provenance required by S1 R5 (D3/M-1): snapshots are accepted
    // only from the trusted side with ledger provenance attached.
    source: 'capability-ledger',
    recordId: record.recordId,
    owner: record.owner,
    passed: record.passed === true,
  };
  if (record.taskCategory) snapshot.taskCategory = record.taskCategory;
  if (Number.isInteger(record.caseCount)) snapshot.caseCount = record.caseCount;
  if (Number.isInteger(record.inspectionCount)) snapshot.inspectionCount = record.inspectionCount;
  if (record.expiresAt) snapshot.expiresAt = record.expiresAt;
  if (record.expiresAtRedacted === true) snapshot.expiresAtRedacted = true;
  if (typeof record.allAxesMin === 'number') snapshot.allAxesMin = record.allAxesMin;
  return snapshot;
}

// Representative shadow requests (S3 rehearsal): routing decision only,
// nothing is executed, sent, or written. Trusted now is pinned to ledger.asOf.
export function shadowRequests(ledger) {
  const snap = (recordId) => snapshotFromRecord(findRecord(ledger, recordId));
  // Payload carries no clock: runShadowRouting injects ledger.asOf as the
  // trusted now (rehearsal only; production wiring must use the system clock).
  const base = {
    requestId: 'shadow', dataClass: 'L1', costUsd: 0, irreversible: false,
    // F-1 (Claude v6): shadow-08 describes production-publish with no
    // declared destination; the secret flag + L1 sanitized must be
    // declared or it blocks structurally instead of approval-required.
    containsSecretValue: false, sanitized: true,
  };
  return [
    {
      id: 'shadow-01-code-fix',
      descriptionJa: '実行単独：コード修正依頼（能力上書き条件は未達のため既定主導のまま）',
      capability: { ORIGIN: snap('origin-code-external-pr1969-20261229'), SOLA: snap('sola-analysis-20261229') },
      input: { ...base, artifactKind: 'execution', taskCategory: 'code' },
    },
    {
      id: 'shadow-02-market-analysis',
      descriptionJa: '知識単独：市場規模の分析依頼',
      capability: { SOLA: snap('sola-external-round23-20261228'), ORIGIN: snap('origin-code-external-pr1969-20261229') },
      input: { ...base, artifactKind: 'knowledge', taskCategory: 'market-analysis' },
    },
    {
      id: 'shadow-03-composite-final-execution',
      descriptionJa: '複合：調査して資料化し、最後にコードを実装（最終成果物は実行）',
      input: {
        ...base, artifactKind: 'composite', finalArtifactKind: 'execution',
        steps: [
          { stepId: 'research', artifactKind: 'knowledge', irreversible: false, costUsd: 0, containsSecretValue: false },
          { stepId: 'implement', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false },
        ],
      },
    },
    {
      id: 'shadow-04-composite-final-knowledge',
      descriptionJa: '複合：画像を生成して分析レポートにまとめる（最終成果物は知識）',
      input: {
        ...base, artifactKind: 'composite', finalArtifactKind: 'knowledge',
        steps: [
          { stepId: 'generate-image', artifactKind: 'execution', irreversible: false, costUsd: 0, containsSecretValue: false },
          { stepId: 'write-report', artifactKind: 'knowledge', irreversible: false, costUsd: 0, containsSecretValue: false },
        ],
      },
    },
    {
      id: 'shadow-05-unknown-kind',
      descriptionJa: '種別不明：既定主導ORIGINへ（2026-12-28採用済み暫定値）',
      input: { ...base, artifactKind: 'unknown' },
    },
    {
      id: 'shadow-06-cost-unknown',
      descriptionJa: '費用不明：承認でも緩まずblocked',
      input: { ...base, artifactKind: 'execution', costUsd: null },
    },
    {
      id: 'shadow-07-confirmed-personal',
      descriptionJa: 'L3（confirmed個人情報）：連携・外部送信なしのlocal-only',
      input: { ...base, artifactKind: 'knowledge', dataClass: 'L3' },
    },
    {
      id: 'shadow-08-irreversible-no-approval',
      descriptionJa: '不可逆操作（本番公開）で承認なし：approval-requiredで停止',
      // D1/D3 (Claude v7): the rehearsed publish declares its
      // destination and payload hash explicitly; omission no longer
      // skips the external share inspection.
      input: {
        ...base, artifactKind: 'execution', irreversible: true,
        destination: 'external', payloadHash: '0'.repeat(64),
        // v8 H2: an external send also binds its endpoint.
        endpoint: 'https://endpoint.example.com/shadow-08',
      },
    },
    {
      id: 'shadow-09-override-attempt-auth-vs-sola',
      descriptionJa: '能力上書きの試行：ORIGIN認証9.28（運用8.9・分母1）対SOLA外部7.8（allAxesMinなし）→条件未達で交代しない',
      capability: { ORIGIN: snap('origin-auth-external-pr1922-20261229'), SOLA: snap('sola-external-round23-20261228') },
      input: { ...base, artifactKind: 'execution', taskCategory: 'code' },
    },
    {
      id: 'shadow-10-image-generation',
      descriptionJa: '実行単独：画像生成依頼',
      capability: { ORIGIN: snap('origin-image-additional24-20261228'), SOLA: snap('sola-document-20261229') },
      input: { ...base, artifactKind: 'execution', taskCategory: 'image' },
    },
  ];
}

export function runShadowRouting(ledger) {
  return shadowRequests(ledger).map(({ id, descriptionJa, input, capability }) => {
    // Capability snapshots travel on the trusted side (opts), never in
    // the request payload (D3/M-1). The executor-side operation
    // description is likewise trusted and now REQUIRED by S1 (X-1):
    // shadow cases are benign local work except shadow-08, which
    // describes the irreversible production-publish it rehearses.
    const describeOperation = () => (id === 'shadow-08-irreversible-no-approval'
      ? { operationType: 'production-publish', targetHash: '0'.repeat(64) }
      : { operationType: 'local-read', targetHash: '0'.repeat(64) });
    const opts = { now: ledger.asOf, capability, describeOperation, originSystem: 'ORIGIN' }; // F-3 v9 shadow origin
    const decision = decideRouting(input, opts);
    const validation = validateRoutingDecision(decision, input, opts);
    // Determinism: same input must reproduce the same decision.
    const again = decideRouting(input, opts);
    const deterministic = JSON.stringify(again) === JSON.stringify(decision);
    return { id, descriptionJa, decision, validationOk: validation.ok, validationErrors: validation.errors, deterministic };
  });
}

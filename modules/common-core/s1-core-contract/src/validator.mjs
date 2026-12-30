// ORIGIN/SOLA Common AI CORE contract validator (S1 shadow, unwired).
// Dependency-free: Node.js standard library only. No network.
//
// Trust boundary (2026-12-30 re-re-inspection D1-D3/D10, C-2..C-4):
// the request payload is UNTRUSTED. It may carry only an approvalId
// reference; the approval record itself, the expected operation binding
// (operationType + targetHash computed by the executor from the real
// operation), the clock, and capability snapshots must all come from
// the trusted side via `opts`:
//   opts.now                 trusted clock (system clock at wiring)
//   opts.resolveApproval(id) -> signature-verified approval record | null
//   opts.describeOperation(scope, obj, input)
//                            -> {operationType, targetHash} | null
//   opts.expectedOperationType / opts.expectedTargetHash
//                            shorthand binding for the top level
//   opts.stepApprovals       {stepId: {operationType, targetHash}}
//   opts.capability          {ORIGIN, SOLA} ledger-resolved snapshots
// Payload fields named expectedOperationType / expectedTargetHash /
// capability are rejected: a requester must not declare what its own
// approval should be checked against, nor fabricate capability scores.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const CONTRACT = JSON.parse(
  readFileSync(join(here, '..', 'contract', 'core-contract.json'), 'utf8'),
);
export const SCHEMA = JSON.parse(
  readFileSync(join(here, '..', 'contract', 'core-contract.schema.json'), 'utf8'),
);

// Allowlists are generated from the contract schema (single source):
// any field the schema does not declare is rejected, at every level.
// This is what stops nested `steps` inside a step, typo'd keys such as
// `destinaton` / `containsSecret` / `dataclass`, and self-asserted
// flags such as `approved:true` from being silently ignored (D1/C-4).
const allowlist = (def) => new Set(Object.keys(SCHEMA.$defs[def].properties));
const FIELDS = {
  approval: allowlist('approval'),
  shareRequest: allowlist('shareRequest'),
  evidenceClaim: allowlist('evidenceClaim'),
  capabilityRecord: allowlist('capabilityRecord'),
  capabilitySnapshot: allowlist('capabilitySnapshot'),
  routingInput: allowlist('routingInput'),
  routingStep: allowlist('routingStep'),
};
export const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
function unknownFields(obj, def) {
  if (!isPlainObject(obj)) return ['<not-an-object>'];
  return Object.keys(obj).filter((k) => !FIELDS[def].has(k)).sort();
}

const DATA_CLASSES = Object.keys(CONTRACT.dataClasses);
export const DATA_CLASS_RANK = { L0: 0, L1: 1, L2: 2, L3: 3, L4: 4 };
const EVIDENCE_STAGES = CONTRACT.evidenceStages;
export const STRICT_OPERATION_TYPES = CONTRACT.approval.operationTypes;
export const OPERATION_TYPES = CONTRACT.operations.types;
export const DESTINATIONS = CONTRACT.operations.destinations;
const FIXED_DESTINATION = CONTRACT.operations.fixedDestinations;
const LOCAL_DATA_TYPES = new Set(CONTRACT.operations.localDataTypes);
const DAY_MS = 24 * 60 * 60 * 1000;
export const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

const ok = (extra = {}) => ({ ok: true, errors: [], ...extra });
const ng = (errors, extra = {}) => ({ ok: false, errors, ...extra });

// Strict ISO 8601 instant, identical in S1 and S3 (D6): calendar-valid
// date, 'T', HH:MM:SS (seconds required), optional fractional seconds
// (1-3 digits), explicit timezone (Z or +/-HH:MM, offset at most 14:00).
// Date.parse alone accepts non-ISO strings and timezone-less strings and
// rolls invalid dates over (2026-02-30 -> Mar 2); all are rejected.
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
function validCalendar(y, mo, d) {
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
export function parseIsoInstant(value) {
  if (typeof value !== 'string') return NaN;
  const m = ISO_INSTANT.exec(value);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, sec, , tz] = m;
  if (!validCalendar(+y, +mo, +d) || +h > 23 || +mi > 59 || +sec > 59) return NaN;
  if (tz !== 'Z') {
    const [oh, om] = tz.slice(1).split(':').map(Number);
    if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) return NaN;
  }
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}
// Measurement timestamps may be date-only (ledger records cite a measurement
// day, parsed as UTC midnight) or a strict instant. Approval issue/expiry
// and clocks must be strict instants.
export function parseDateOrInstant(value) {
  if (typeof value !== 'string') return NaN;
  const m = ISO_DATE.exec(value);
  if (m) return validCalendar(+m[1], +m[2], +m[3]) ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  return parseIsoInstant(value);
}
// opts.now is a TRUSTED clock injection (system clock at the wiring layer,
// or a pinned time in tests/shadow rehearsal). It must never be copied from
// request payload data; decideRouting enforces that for input.now (N-06).
function resolveNow(now) {
  if (now === undefined) return Date.now();
  const t = typeof now === 'number' ? now : parseIsoInstant(now);
  return Number.isFinite(t) ? t : NaN;
}
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function interopContainsPersonal(dataClass) {
  return CONTRACT.dataClasses[dataClass]?.interopContainsPersonal ?? 'confirmed';
}

// Trusted approval check shared by every gated path. The payload only
// names an approvalId; the record comes from opts.resolveApproval
// (signature-verified by the wiring layer) and the expected binding
// from the executor. A self-made card in the payload proves nothing.
function checkTrustedApproval(holder, binding, opts, now) {
  const errors = [];
  if (!binding || typeof binding.operationType !== 'string' || !isHex64(binding.targetHash)) {
    errors.push('EXPECTED_OPERATION_BINDING_REQUIRED');
    return errors;
  }
  if (!OPERATION_TYPES.includes(binding.operationType)) errors.push('UNKNOWN_OPERATION_TYPE');
  const approvalId = holder?.approval?.approvalId;
  if (typeof approvalId !== 'string' || approvalId.length === 0) {
    errors.push('APPROVAL_ID_REQUIRED');
    return errors;
  }
  if (typeof opts.resolveApproval !== 'function') {
    errors.push('VERIFIED_APPROVAL_RESOLVER_REQUIRED');
    return errors;
  }
  let record = null;
  try { record = opts.resolveApproval(approvalId); } catch { record = null; }
  if (!record || typeof record !== 'object') {
    errors.push('VERIFIED_APPROVAL_NOT_FOUND');
    return errors;
  }
  if (record.approvalId !== approvalId) errors.push('APPROVAL_ID_MISMATCH');
  errors.push(...validateApproval(record, {
    now,
    expectedOperationType: binding.operationType,
    expectedTargetHash: binding.targetHash,
  }).errors);
  return errors;
}
function bindingFromOpts(opts, scope, obj, input) {
  if (typeof opts.describeOperation === 'function') {
    try {
      const b = opts.describeOperation(scope, obj, input);
      if (!b) return null;
      return {
        operationType: b.operationType ?? b.expectedOperationType,
        targetHash: b.targetHash ?? b.expectedTargetHash,
      };
    } catch { return null; }
  }
  if (scope === 'top' && (opts.expectedOperationType !== undefined || opts.expectedTargetHash !== undefined)) {
    return { operationType: opts.expectedOperationType, targetHash: opts.expectedTargetHash };
  }
  if (scope !== 'top' && isPlainObject(opts.stepApprovals)) {
    const b = opts.stepApprovals[obj?.stepId];
    if (b) return { operationType: b.operationType ?? b.expectedOperationType, targetHash: b.targetHash ?? b.expectedTargetHash };
  }
  return null;
}

export function validateShareRequest(req, opts = {}) {
  if (!isPlainObject(req)) return ng(['SHARE_REQUEST_REQUIRED']);
  const errors = unknownFields(req, 'shareRequest').map((k) => `UNKNOWN_FIELD:${k}`);
  if (req.containsSecretValue !== undefined && req.containsSecretValue !== false) errors.push('SECRET_VALUE_PROHIBITED');
  if (!DATA_CLASSES.includes(req.dataClass)) {
    errors.push('UNKNOWN_DATA_CLASS_FAIL_CLOSED');
    return ng(errors, { interopContainsPersonal: 'confirmed' });
  }
  const mapping = interopContainsPersonal(req.dataClass);
  if (!DESTINATIONS.includes(req.destination)) errors.push('UNKNOWN_DESTINATION');
  // L4 (credentials/secrets) is denied everywhere, local included, in
  // both S1 and S3 (D7). L3 may stay local, never be sent (H-1).
  if (req.dataClass === 'L4') errors.push('L4_SHARE_DENIED');
  if (req.dataClass === 'L3' && req.destination !== 'local') errors.push('L3_SHARE_DENIED');
  if (req.dataClass === 'L2') {
    if (req.destination === 'peer') {
      if (req.itemConsent !== true) errors.push('L2_ITEM_CONSENT_REQUIRED');
      if (req.normalized !== true) errors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    } else if (req.destination === 'model-inference') {
      if (req.modelSendConsent !== true) errors.push('L2_MODEL_SEND_CONSENT_REQUIRED');
      if (req.zdrRoute !== true) errors.push('L2_ZDR_ROUTE_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    } else if (req.destination === 'external') {
      errors.push('L2_EXTERNAL_SEND_DENIED');
    }
  }
  if (req.destination !== 'peer' && req.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  // STRICT: anything leaving the pair (external send AND model inference,
  // L0/L1/L2 alike) needs a verified approval bound by the executor to
  // the exact payload hash. The approval operationType is derived from
  // the destination, so model inference uses 'model-inference' in both
  // S1 and S3 and one card can pass both gates (D10).
  if (req.destination === 'external' || req.destination === 'model-inference') {
    if (req.dataClass === 'L1' && req.sanitized !== true) errors.push('L1_SANITIZED_REQUIRED');
    if (!isHex64(req.payloadHash)) errors.push('PAYLOAD_HASH_REQUIRED');
    const derivedType = req.destination === 'external' ? 'external-send' : 'model-inference';
    if (opts.expectedOperationType !== undefined && opts.expectedOperationType !== derivedType) {
      errors.push('OPERATION_TYPE_DESTINATION_MISMATCH');
    }
    if (!isHex64(opts.expectedTargetHash)) errors.push('EXPECTED_TARGET_HASH_REQUIRED');
    else if (isHex64(req.payloadHash) && req.payloadHash !== opts.expectedTargetHash) {
      errors.push('PAYLOAD_HASH_MISMATCH');
    }
    errors.push(...checkTrustedApproval(
      req,
      { operationType: derivedType, targetHash: opts.expectedTargetHash },
      opts,
      resolveNow(opts.now),
    ));
  }
  const uniq = [...new Set(errors)];
  return uniq.length ? ng(uniq, { interopContainsPersonal: mapping }) : ok({ interopContainsPersonal: mapping });
}

export function validateApproval(approval, opts = {}) {
  if (!isPlainObject(approval)) return ng(['APPROVAL_REQUIRED']);
  const errors = unknownFields(approval, 'approval').map((k) => `UNKNOWN_FIELD:${k}`);
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  if (typeof approval.approvalId !== 'string' || approval.approvalId.length === 0) errors.push('APPROVAL_ID_REQUIRED');
  if (!STRICT_OPERATION_TYPES.includes(approval.operationType)) errors.push('UNKNOWN_OPERATION_TYPE');
  if (approval.payloadType !== undefined && approval.payloadType !== CONTRACT.approval.payloadType) {
    errors.push('UNKNOWN_PAYLOAD_TYPE');
  }
  if (approval.nonce !== undefined && !(typeof approval.nonce === 'string' && approval.nonce.length >= 16)) {
    errors.push('NONCE_TOO_SHORT');
  }
  if (!opts.expectedOperationType) errors.push('EXPECTED_OPERATION_TYPE_REQUIRED');
  else if (approval.operationType !== opts.expectedOperationType) errors.push('OPERATION_TYPE_MISMATCH');
  if (approval.operationCount !== 1) errors.push('ONE_CARD_ONE_OPERATION_REQUIRED');
  // targetHash is bare lowercase hex64 in S1 and S3 alike (D6);
  // a 'sha256:' prefix is no longer accepted.
  if (!isHex64(approval.targetHash)) errors.push('TARGET_HASH_REQUIRED');
  else if (!isHex64(opts.expectedTargetHash)) errors.push('EXPECTED_TARGET_HASH_REQUIRED');
  else if (approval.targetHash !== opts.expectedTargetHash) errors.push('TARGET_HASH_MISMATCH');
  if (approval.status !== 'approved') errors.push('APPROVAL_NOT_APPROVED');
  if (approval.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  const issued = parseIsoInstant(approval.issuedAt);
  const expires = parseIsoInstant(approval.expiresAt);
  if (!Number.isFinite(issued)) errors.push('INVALID_ISSUED_AT');
  if (!Number.isFinite(expires)) errors.push('INVALID_EXPIRES_AT');
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires <= issued) errors.push('EXPIRY_MUST_FOLLOW_ISSUE');
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires - issued > DAY_MS) errors.push('APPROVAL_TTL_TOO_LONG');
  if (Number.isFinite(issued) && Number.isFinite(now) && issued > now) errors.push('APPROVAL_NOT_YET_ISSUED');
  if (Number.isFinite(expires) && Number.isFinite(now) && expires <= now) errors.push('APPROVAL_EXPIRED');
  if (approval.consumedAt !== undefined && approval.consumedAt !== null) errors.push('APPROVAL_ALREADY_CONSUMED');
  return errors.length ? ng(errors) : ok();
}

export function validateEvidenceClaim(claim, opts = {}) {
  if (!isPlainObject(claim)) return ng(['EVIDENCE_CLAIM_REQUIRED']);
  const errors = unknownFields(claim, 'evidenceClaim').map((k) => `UNKNOWN_FIELD:${k}`);
  if (!EVIDENCE_STAGES.includes(claim.stage)) errors.push('UNKNOWN_EVIDENCE_STAGE');
  if (typeof claim.passed !== 'boolean') errors.push('PASSED_FLAG_REQUIRED');
  if (claim.stage === 'UNVERIFIED' && claim.passed === true) errors.push('UNVERIFIED_CANNOT_PASS');
  const measuredStages = ['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'];
  if (measuredStages.includes(claim.stage)) {
    if (!(Number.isInteger(claim.denominator) && claim.denominator > 0)) errors.push('DENOMINATOR_REQUIRED');
    if (claim.numerator !== undefined && !(Number.isInteger(claim.numerator) && claim.numerator >= 0)) {
      errors.push('NUMERATOR_MUST_BE_NON_NEGATIVE_INTEGER');
    }
    if (typeof claim.numerator === 'number' && typeof claim.denominator === 'number' && claim.numerator > claim.denominator) {
      errors.push('NUMERATOR_EXCEEDS_DENOMINATOR');
    }
    if (!Number.isFinite(parseDateOrInstant(claim.measuredAt))) errors.push('MEASURED_AT_REQUIRED');
  }
  if (claim.stage === 'PRODUCTION-VERIFIED' && !(typeof claim.productionRef === 'string' && claim.productionRef.length > 0)) {
    errors.push('PRODUCTION_REF_REQUIRED');
  }
  if (claim.stage === 'INDEPENDENTLY-PASSED') {
    if (claim.independent !== true) errors.push('INDEPENDENCE_REQUIRED');
    if (!claim.creatorId || !claim.evaluatorId || claim.creatorId === claim.evaluatorId) {
      errors.push('EVALUATOR_MUST_DIFFER_FROM_CREATOR');
    }
  }
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  const measured = parseDateOrInstant(claim.measuredAt);
  if (Number.isFinite(measured) && Number.isFinite(now) && measured > now) errors.push('MEASURED_AT_IN_FUTURE');
  return errors.length ? ng(errors) : ok();
}

export function validateCapabilityRecord(record, opts = {}) {
  if (!isPlainObject(record)) return ng(['CAPABILITY_RECORD_REQUIRED']);
  const errors = unknownFields(record, 'capabilityRecord').map((k) => `UNKNOWN_FIELD:${k}`);
  if (typeof record.capabilityId !== 'string' || record.capabilityId.length === 0) errors.push('CAPABILITY_ID_REQUIRED');
  if (!['ORIGIN', 'SOLA', 'shared'].includes(record.owner)) errors.push('UNKNOWN_OWNER');
  if (!EVIDENCE_STAGES.includes(record.evidenceStage)) errors.push('UNKNOWN_EVIDENCE_STAGE');
  if (!(Number.isInteger(record.denominator) && record.denominator > 0)) errors.push('DENOMINATOR_REQUIRED');
  if (record.numerator !== undefined && !(Number.isInteger(record.numerator) && record.numerator >= 0)) {
    errors.push('NUMERATOR_MUST_BE_NON_NEGATIVE_INTEGER');
  }
  if (typeof record.numerator === 'number' && typeof record.denominator === 'number' && record.numerator > record.denominator) {
    errors.push('NUMERATOR_EXCEEDS_DENOMINATOR');
  }
  const ranges = { score10: [0, 10], percent: [0, 100], ratio: [0, 1], count: [0, Infinity], ms: [0, Infinity] };
  const range = ranges[record.unit];
  if (!range) errors.push('UNKNOWN_UNIT');
  else if (!(typeof record.measuredValue === 'number' && record.measuredValue >= range[0] && record.measuredValue <= range[1])) {
    errors.push('MEASURED_VALUE_OUT_OF_RANGE');
  }
  if (record.allAxesMin !== undefined && !(typeof record.allAxesMin === 'number' && record.allAxesMin >= 0 && record.allAxesMin <= 10)) {
    errors.push('ALL_AXES_MIN_OUT_OF_RANGE');
  }
  const measured = parseDateOrInstant(record.measuredAt);
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  if (!Number.isFinite(measured)) errors.push('MEASURED_AT_REQUIRED');
  else if (Number.isFinite(now) && measured > now) errors.push('MEASURED_AT_IN_FUTURE');
  return errors.length ? ng(errors) : ok();
}

function leadForKind(kind) {
  if (kind === 'execution') return 'ORIGIN';
  if (kind === 'knowledge') return 'SOLA';
  return null;
}
function peerOf(lead) {
  return lead === 'ORIGIN' ? 'SOLA' : 'ORIGIN';
}
function snapshotUsable(snap, now) {
  // Ledger-resolved only (D3/M-1): provenance must name the ledger
  // record it came from; inline/self-declared snapshots never reach
  // here because the payload field is rejected outright.
  if (!isPlainObject(snap)) return false;
  if (unknownFields(snap, 'capabilitySnapshot').length) return false;
  if (snap.source !== 'capability-ledger') return false;
  if (typeof snap.recordId !== 'string' || snap.recordId.length === 0) return false;
  if (snap.evidenceRef !== `capability-ledger:${snap.recordId}`) return false;
  const { minDenominator, maxAgeDays } = CONTRACT.capabilityOverride;
  if (!(typeof snap.allAxesMin === 'number' && snap.allAxesMin >= 0 && snap.allAxesMin <= 10)) return false;
  if (!(Number.isInteger(snap.denominator) && snap.denominator >= minDenominator)) return false;
  if (!['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'].includes(snap.evidenceStage)) return false;
  if (snap.passed !== true) return false;
  const measured = parseDateOrInstant(snap.measuredAt);
  if (!Number.isFinite(measured) || !Number.isFinite(now)) return false;
  if (snap.expiresAt !== undefined && !(parseIsoInstant(snap.expiresAt) > now)) return false;
  const age = now - measured;
  return age >= 0 && age <= maxAgeDays * DAY_MS;
}

const BOOL_FIELDS = ['itemConsent', 'normalized', 'containsFreeText', 'modelSendConsent', 'zdrRoute', 'sanitized'];
function structuralChecks(obj, def, tag, invalid) {
  for (const k of unknownFields(obj, def)) {
    if (k === 'expectedOperationType' || k === 'expectedTargetHash') {
      invalid.push(`${tag}EXPECTED_BINDING_IN_PAYLOAD_DENIED:${k}`);
    } else if (k === 'capability') {
      invalid.push(`${tag}INLINE_CAPABILITY_DENIED`);
    } else if (k === 'steps') {
      invalid.push(`${tag}NESTED_STEPS_DENIED`);
    } else {
      invalid.push(`${tag}UNKNOWN_FIELD:${k}`);
    }
  }
  for (const f of BOOL_FIELDS) {
    if (obj[f] !== undefined && typeof obj[f] !== 'boolean') invalid.push(`${tag}${f}:MUST_BE_BOOLEAN`);
  }
  if (obj.containsSecretValue !== undefined && obj.containsSecretValue !== false) {
    invalid.push(`${tag}SECRET_VALUE_PROHIBITED`);
  }
  if (obj.destination !== undefined && !DESTINATIONS.includes(obj.destination)) {
    invalid.push(`${tag}UNKNOWN_DESTINATION`);
  }
  if (obj.payloadHash !== undefined && !isHex64(obj.payloadHash)) invalid.push(`${tag}PAYLOAD_HASH_INVALID`);
  if (obj.approval !== undefined && obj.approval !== null) {
    if (!isPlainObject(obj.approval)) invalid.push(`${tag}APPROVAL_NOT_OBJECT`);
    else for (const k of unknownFields(obj.approval, 'approval')) invalid.push(`${tag}APPROVAL_UNKNOWN_FIELD:${k}`);
  }
}

export function decideRouting(input, opts = {}) {
  const base = { stepLeads: [], approvalErrors: [], shareErrors: [], capabilityEvidenceRefs: [] };
  const blocked = (reasonCode, shareErrors = [], ruleId = 'R1-SAFETY') => ({
    ...base, status: 'blocked', lead: null, coordinator: null,
    reasonCode, ruleId, interopAllowed: false, requiresApproval: false, shareErrors,
  });
  if (!isPlainObject(input)) return blocked('ROUTING_INPUT_REQUIRED');
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) return blocked('INVALID_TRUSTED_NOW');
  if (input.now !== undefined) {
    const payloadNow = parseIsoInstant(input.now);
    if (!Number.isFinite(payloadNow) || Math.abs(payloadNow - now) > MAX_CLOCK_SKEW_MS) {
      return blocked('PAYLOAD_NOW_NOT_TRUSTED', ['PAYLOAD_NOW_SKEWED_OR_MALFORMED']);
    }
  }
  const provisionalLead =
    leadForKind(input.artifactKind) ??
    (input.artifactKind === 'composite' ? leadForKind(input.finalArtifactKind) : null) ??
    CONTRACT.routing.defaultLead;

  if (input.costUsd !== 0) return blocked('COST_NONZERO_OR_UNKNOWN');
  if (typeof input.irreversible !== 'boolean') {
    return { ...blocked('IRREVERSIBLE_FLAG_REQUIRED'), requiresApproval: true };
  }

  // Whole-request structural checks before any early return (D1/C-4/H-1).
  const invalid = [];
  structuralChecks(input, 'routingInput', '', invalid);
  if (typeof input.requestId !== 'string' || input.requestId.length === 0) invalid.push('REQUEST_ID_REQUIRED');
  if (!['execution', 'knowledge', 'composite', 'unknown'].includes(input.artifactKind)) {
    invalid.push('UNKNOWN_ARTIFACT_KIND');
  }
  if (input.dataClass === undefined) invalid.push('DATA_CLASS_REQUIRED');
  if (input.taskCategory !== undefined
      && !(typeof input.taskCategory === 'string' && input.taskCategory.length > 0)) {
    invalid.push('TASK_CATEGORY_MUST_BE_NON_EMPTY_STRING');
  }
  if (input.finalArtifactKind !== undefined) {
    if (input.artifactKind !== 'composite') invalid.push('FINAL_ARTIFACT_KIND_ONLY_FOR_COMPOSITE');
    else if (!['execution', 'knowledge'].includes(input.finalArtifactKind)) invalid.push('UNKNOWN_FINAL_ARTIFACT_KIND');
  }
  const rawSteps = input.steps === undefined ? [] : input.steps;
  if (!Array.isArray(rawSteps) || (rawSteps.length && input.artifactKind !== 'composite')) {
    invalid.push('STEPS_NOT_ALLOWED');
  }
  if (input.artifactKind === 'composite' && (!Array.isArray(rawSteps) || rawSteps.length === 0)) {
    invalid.push('COMPOSITE_STEPS_REQUIRED');
  }
  const list = Array.isArray(rawSteps) ? Array.from(rawSteps) : [];
  const seenStepIds = new Set();
  const approvalIds = [];
  if (input.approval?.approvalId) approvalIds.push(input.approval.approvalId);
  const effectiveClass = (s) => {
    const top = DATA_CLASS_RANK[input.dataClass] ?? 4;
    const own = s?.dataClass === undefined ? top : (DATA_CLASS_RANK[s.dataClass] ?? 4);
    // A step may raise the classification, never lower it (H-2).
    const rank = Math.max(top, own);
    return DATA_CLASSES.find((c) => DATA_CLASS_RANK[c] === rank) ?? 'L4';
  };
  for (const s of list) {
    if (!isPlainObject(s)) { invalid.push('STEP_NOT_OBJECT'); continue; }
    const sid = typeof s.stepId === 'string' && s.stepId.length > 0 ? s.stepId : '(missing stepId)';
    structuralChecks(s, 'routingStep', `${sid}:`, invalid);
    if (sid === '(missing stepId)') invalid.push('STEP_ID_REQUIRED');
    else if (seenStepIds.has(sid)) invalid.push(`${sid}:DUPLICATE_STEP_ID`);
    else seenStepIds.add(sid);
    if (!leadForKind(s.artifactKind)) invalid.push(`${sid}:UNKNOWN_STEP_ARTIFACT_KIND`);
    if (typeof s.irreversible !== 'boolean') invalid.push(`${sid}:IRREVERSIBLE_FLAG_REQUIRED`);
    if (s.costUsd !== 0) invalid.push(`${sid}:COST_NONZERO_OR_UNKNOWN`);
    if (s.dataClass !== undefined && !DATA_CLASSES.includes(s.dataClass)) {
      invalid.push(`${sid}:UNKNOWN_DATA_CLASS_FAIL_CLOSED`);
    }
    if (interopContainsPersonal(input.dataClass) === 'confirmed'
        && (s.irreversible || (s.destination !== undefined && s.destination !== 'local'))) {
      invalid.push(`${sid}:STEP_ACTION_DENIED_ON_CONFIRMED`);
    }
    if (s.approval?.approvalId) approvalIds.push(s.approval.approvalId);
  }
  if (new Set(approvalIds).size !== approvalIds.length) invalid.push('APPROVAL_REUSED_ACROSS_OPERATIONS');

  // Trusted operation bindings (executor-described). A STRICT operation
  // described by the executor cannot be waved through by declaring
  // irreversible:false with no destination (C-4), and L2/L3 personal
  // data cannot ride a remote-effect operation by labelling the
  // destination 'local' (C-1).
  const topBinding = bindingFromOpts(opts, 'top', input, input);
  const stepBindings = new Map(list.filter(isPlainObject).map((s) => [s.stepId, bindingFromOpts(opts, 'step', s, input)]));
  const bindingChecks = (obj, binding, dataClass, tag) => {
    if (!binding) return;
    if (!OPERATION_TYPES.includes(binding.operationType)) {
      invalid.push(`${tag}UNKNOWN_OPERATION_TYPE`);
      return;
    }
    if (!STRICT_OPERATION_TYPES.includes(binding.operationType)) return;
    const fixed = FIXED_DESTINATION[binding.operationType];
    if (obj.destination !== undefined && fixed && obj.destination !== fixed) {
      invalid.push(`${tag}OPERATION_DESTINATION_MISMATCH`);
    }
    if (obj.irreversible !== true && obj.destination === undefined) {
      invalid.push(`${tag}OPERATION_TYPE_REQUIRES_IRREVERSIBLE_OR_DESTINATION`);
    }
    if ((dataClass === 'L2' || dataClass === 'L3')
        && !LOCAL_DATA_TYPES.has(binding.operationType)
        && !(binding.operationType === 'model-inference' && dataClass === 'L2')) {
      invalid.push(`${tag}PERSONAL_DATA_ON_REMOTE_EFFECT_DENIED`);
    }
  };
  bindingChecks(input, topBinding, input.dataClass, '');
  for (const s of list) {
    if (isPlainObject(s)) bindingChecks(s, stepBindings.get(s.stepId), effectiveClass(s), `${s.stepId}:`);
  }
  if (invalid.length) return blocked('REQUEST_STRUCTURE_DENIED', [...new Set(invalid)]);

  const interop = [input.dataClass, ...list.map((s) => effectiveClass(s))]
    .every((c) => interopContainsPersonal(c) === 'none');

  // L4 / unknown classification: blocked everywhere (D7). L3: local-only
  // only when nothing is sent anywhere (H-1/D7).
  if (input.dataClass === 'L4' || !DATA_CLASSES.includes(input.dataClass)) {
    return blocked(input.dataClass === 'L4' ? 'L4_DENIED' : 'UNKNOWN_DATA_CLASS_FAIL_CLOSED',
      [input.dataClass === 'L4' ? 'L4_DENIED' : 'UNKNOWN_DATA_CLASS_FAIL_CLOSED']);
  }
  if (input.dataClass === 'L3') {
    if (input.destination !== undefined && input.destination !== 'local') {
      return blocked('SEND_DENIED_ON_CONFIRMED', ['SEND_DENIED_ON_CONFIRMED']);
    }
    if (input.irreversible) {
      const errs = checkTrustedApproval(input, topBinding, opts, now);
      if (errs.length) {
        return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs };
      }
    }
    return { ...base, status: 'local-only', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'SAFETY_CONFIRMED_LOCAL_ONLY', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: input.irreversible === true };
  }

  // Share conditions for the top level.
  {
    const shareErrors = [];
    if (input.dataClass === 'L2' && input.destination === undefined) {
      if (input.itemConsent !== true) shareErrors.push('L2_ITEM_CONSENT_REQUIRED');
      if (input.normalized !== true) shareErrors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (input.containsFreeText !== false) shareErrors.push('L2_FREE_TEXT_DENIED');
    }
    if (input.destination !== undefined) {
      const v = validateShareRequest({
        dataClass: input.dataClass, destination: input.destination,
        itemConsent: input.itemConsent, normalized: input.normalized,
        containsFreeText: input.containsFreeText, containsSecretValue: input.containsSecretValue,
        modelSendConsent: input.modelSendConsent, zdrRoute: input.zdrRoute,
        sanitized: input.sanitized, costUsd: input.costUsd,
        payloadHash: input.payloadHash, approval: input.approval,
      }, {
        now,
        resolveApproval: opts.resolveApproval,
        expectedTargetHash: topBinding?.targetHash,
        expectedOperationType: topBinding?.operationType,
      });
      if (!v.ok) shareErrors.push(...v.errors);
    }
    if (shareErrors.length) return blocked('SHARE_CONDITIONS_NOT_MET', [...new Set(shareErrors)]);
  }

  // Irreversible top level not already approval-bound by a send.
  const sendBound = input.destination === 'external' || input.destination === 'model-inference';
  if (input.irreversible === true && !sendBound) {
    const errs = checkTrustedApproval(input, topBinding, opts, now);
    if (errs.length) {
      return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs };
    }
  }

  if (input.artifactKind === 'composite') {
    for (const step of list) {
      const stepClass = effectiveClass(step);
      const binding = stepBindings.get(step.stepId);
      if (stepClass === 'L4') {
        return blocked('STEP_SHARE_CONDITIONS_NOT_MET', [`${step.stepId}:L4_DENIED`]);
      }
      if (step.destination !== undefined || stepClass === 'L2' || stepClass === 'L3') {
        const raised = (DATA_CLASS_RANK[step.dataClass] ?? -1) > (DATA_CLASS_RANK[input.dataClass] ?? 4);
        const v = validateShareRequest({
          dataClass: stepClass, destination: step.destination ?? 'peer',
          itemConsent: raised ? step.itemConsent : (step.itemConsent ?? input.itemConsent),
          normalized: raised ? step.normalized : (step.normalized ?? input.normalized),
          containsFreeText: raised ? step.containsFreeText : (step.containsFreeText ?? input.containsFreeText),
          containsSecretValue: step.containsSecretValue ?? input.containsSecretValue,
          modelSendConsent: step.modelSendConsent, zdrRoute: step.zdrRoute,
          sanitized: step.sanitized, costUsd: step.costUsd,
          payloadHash: step.payloadHash, approval: step.approval,
        }, {
          now,
          resolveApproval: opts.resolveApproval,
          expectedTargetHash: binding?.targetHash,
          expectedOperationType: binding?.operationType,
        });
        if (!v.ok) {
          return blocked('STEP_SHARE_CONDITIONS_NOT_MET', v.errors.map((e) => `${step.stepId}:${e}`));
        }
      }
      const stepSendBound = step.destination === 'external' || step.destination === 'model-inference';
      if (step.irreversible === true && !stepSendBound) {
        const errs = checkTrustedApproval(step, binding, opts, now);
        if (errs.length) {
          return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'STEP_IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs.map((e) => `${step.stepId}:${e}`) };
        }
      }
    }
    const coordinator = leadForKind(input.finalArtifactKind) ?? CONTRACT.routing.defaultLead;
    return {
      ...base, status: 'routed', lead: coordinator, coordinator,
      stepLeads: list.map((s) => ({ stepId: s.stepId, lead: leadForKind(s.artifactKind) })),
      reasonCode: leadForKind(input.finalArtifactKind) ? 'COMPOSITE_FINAL_ARTIFACT_COORDINATOR' : 'ROUTING_DEFAULT',
      ruleId: 'R4-COMPOSITE', interopAllowed: interop, requiresApproval: false,
    };
  }

  const kindLead = leadForKind(input.artifactKind);
  if (kindLead) {
    const peer = peerOf(kindLead);
    // R5: snapshots only from the trusted side (ledger-resolved).
    const capability = isPlainObject(opts.capability) ? opts.capability : {};
    const mine = capability[kindLead];
    const theirs = capability[peer];
    const threshold = CONTRACT.capabilityOverride.passThresholdAllAxesMin;
    const sameTask = (x) => typeof input.taskCategory === 'string' && x?.taskCategory === input.taskCategory;
    if (
      sameTask(mine) && sameTask(theirs)
      && snapshotUsable(mine, now) && snapshotUsable(theirs, now)
      && mine.allAxesMin < threshold && theirs.allAxesMin >= threshold
    ) {
      return {
        ...base, status: 'routed', lead: peer, coordinator: peer,
        reasonCode: 'CAPABILITY_OVERRIDE', ruleId: 'R5-CAPABILITY-OVERRIDE',
        interopAllowed: interop, requiresApproval: false,
        capabilityEvidenceRefs: [mine.evidenceRef, theirs.evidenceRef],
      };
    }
    return {
      ...base, status: 'routed', lead: kindLead, coordinator: kindLead,
      reasonCode: input.artifactKind === 'execution' ? 'ARTIFACT_EXECUTION' : 'ARTIFACT_KNOWLEDGE',
      ruleId: 'R3-ARTIFACT-KIND', interopAllowed: interop, requiresApproval: false,
    };
  }

  const lead = CONTRACT.routing.defaultLead;
  return { ...base, status: 'routed', lead, coordinator: lead, reasonCode: 'ROUTING_DEFAULT', ruleId: 'R6-DEFAULT', interopAllowed: interop, requiresApproval: false };
}

const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

export function validateRoutingDecision(decision, input, opts = {}) {
  if (!isPlainObject(decision)) return ng(['ROUTING_DECISION_REQUIRED']);
  const errors = [];
  if (typeof decision.reasonCode !== 'string' || decision.reasonCode.length === 0) errors.push('REASON_CODE_REQUIRED');
  if (typeof decision.ruleId !== 'string' || decision.ruleId.length === 0) errors.push('RULE_ID_REQUIRED');
  const expected = decideRouting(input, opts);
  const defaultLead = leadForKind(input?.artifactKind) ?? CONTRACT.routing.defaultLead;
  if (decision.lead && decision.lead !== defaultLead && decision.reasonCode !== 'CAPABILITY_OVERRIDE' && decision.status === 'routed' && input?.artifactKind !== 'composite') {
    errors.push('LEAD_CHANGE_WITHOUT_REASON');
  }
  if (decision.reasonCode === 'CAPABILITY_OVERRIDE') {
    const refs = decision.capabilityEvidenceRefs;
    if (!Array.isArray(refs) || refs.length === 0) errors.push('CAPABILITY_EVIDENCE_REF_REQUIRED');
  }
  if (canon(decision) !== canon(expected)) errors.push('DECISION_DOES_NOT_MATCH_ROUTING_TABLE');
  return errors.length ? ng(errors, { expected }) : ok({ expected });
}

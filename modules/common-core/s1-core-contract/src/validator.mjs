// ORIGIN/SOLA Common AI CORE contract validator (S1 shadow, unwired).
// Dependency-free: Node.js standard library only. No I/O, no network.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const CONTRACT = JSON.parse(
  readFileSync(join(here, '..', 'contract', 'core-contract.json'), 'utf8'),
);

const DATA_CLASSES = Object.keys(CONTRACT.dataClasses);
const EVIDENCE_STAGES = CONTRACT.evidenceStages;
const OPERATION_TYPES = CONTRACT.approval.operationTypes;
const DAY_MS = 24 * 60 * 60 * 1000;

const ok = (extra = {}) => ({ ok: true, errors: [], ...extra });
const ng = (errors, extra = {}) => ({ ok: false, errors, ...extra });

// Strict ISO 8601 instant: calendar-valid date, 'T', time, and an explicit
// timezone (Z or +/-HH:MM). Date.parse alone accepts non-ISO strings
// ('December 29, 2026 ...') and timezone-less strings whose meaning depends
// on the host timezone, and rolls invalid dates over (2026-02-30 -> Mar 2);
// all three are rejected here (N-11).
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})$/;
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
  if (!validCalendar(+y, +mo, +d) || +h > 23 || +mi > 59 || +(sec ?? 0) > 59) return NaN;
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
// Payload-supplied input.now may differ from the trusted clock by at most
// this much (safe default 2026-12-30; confirm before wiring).
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function interopContainsPersonal(dataClass) {
  // Unknown classification fails closed as confirmed.
  return CONTRACT.dataClasses[dataClass]?.interopContainsPersonal ?? 'confirmed';
}

export function validateShareRequest(req, opts = {}) {
  if (!req || typeof req !== 'object') return ng(['SHARE_REQUEST_REQUIRED']);
  const errors = [];
  if (req.containsSecretValue !== undefined && req.containsSecretValue !== false) errors.push('SECRET_VALUE_PROHIBITED');
  if (!DATA_CLASSES.includes(req.dataClass)) {
    errors.push('UNKNOWN_DATA_CLASS_FAIL_CLOSED');
    return ng(errors, { interopContainsPersonal: 'confirmed' });
  }
  const mapping = interopContainsPersonal(req.dataClass);
  if (req.dataClass === 'L3' || req.dataClass === 'L4') {
    errors.push(`${req.dataClass}_SHARE_DENIED`);
    return ng(errors, { interopContainsPersonal: mapping });
  }
  if (req.dataClass === 'L2') {
    if (req.destination === 'peer') {
      if (req.itemConsent !== true) errors.push('L2_ITEM_CONSENT_REQUIRED');
      if (req.normalized !== true) errors.push('L2_NORMALIZED_ITEM_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    } else if (req.destination === 'model-inference') {
      if (req.modelSendConsent !== true) errors.push('L2_MODEL_SEND_CONSENT_REQUIRED');
      if (req.zdrRoute !== true) errors.push('L2_ZDR_ROUTE_REQUIRED');
      if (req.containsFreeText !== false) errors.push('L2_FREE_TEXT_DENIED');
    } else {
      errors.push('L2_EXTERNAL_SEND_DENIED');
    }
  }
  if (!['peer', 'external', 'model-inference'].includes(req.destination)) {
    errors.push('UNKNOWN_DESTINATION');
  }
  // $0 is absolute for anything leaving the pair.
  if (req.destination !== 'peer' && req.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  // STRICT (safe default adopted 2026-12-30): anything leaving the pair
  // (external send AND model inference, L0/L1/L2 alike) is approval-bound
  // to the exact payload hash; L1 is sanitized-only. Peer share is the
  // only destination that does not need this approval.
  if (req.destination === 'external' || req.destination === 'model-inference') {
    if (req.dataClass === 'L1' && req.sanitized !== true) errors.push('L1_SANITIZED_REQUIRED');
    if (!req.payloadHash) errors.push('PAYLOAD_HASH_REQUIRED');
    const v = validateApproval(req.approval, { now: opts.now, expectedOperationType: 'external-send', expectedTargetHash: req.payloadHash });
    if (!v.ok) errors.push(...v.errors);
  }
  return errors.length ? ng(errors, { interopContainsPersonal: mapping }) : ok({ interopContainsPersonal: mapping });
}

export function validateApproval(approval, opts = {}) {
  if (!approval || typeof approval !== 'object') return ng(['APPROVAL_REQUIRED']);
  const errors = [];
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) errors.push('INVALID_NOW');
  if (typeof approval.approvalId !== 'string' || approval.approvalId.length === 0) errors.push('APPROVAL_ID_REQUIRED');
  if (!OPERATION_TYPES.includes(approval.operationType)) errors.push('UNKNOWN_OPERATION_TYPE');
  // Binding is mandatory: an approval that is not checked against the
  // exact operation and target it authorizes is not a STRICT approval.
  if (!opts.expectedOperationType) errors.push('EXPECTED_OPERATION_TYPE_REQUIRED');
  else if (approval.operationType !== opts.expectedOperationType) errors.push('OPERATION_TYPE_MISMATCH');
  if (approval.operationCount !== 1) errors.push('ONE_CARD_ONE_OPERATION_REQUIRED');
  if (typeof approval.targetHash !== 'string' || !/^(sha256:)?[0-9a-f]{64}$/.test(approval.targetHash)) {
    errors.push('TARGET_HASH_REQUIRED');
  } else if (!opts.expectedTargetHash) {
    errors.push('EXPECTED_TARGET_HASH_REQUIRED');
  } else {
    const norm = (h) => String(h).replace(/^sha256:/, '');
    if (norm(approval.targetHash) !== norm(opts.expectedTargetHash)) errors.push('TARGET_HASH_MISMATCH');
  }
  if (approval.status !== 'approved') errors.push('APPROVAL_NOT_APPROVED');
  // Cost $0 is absolute: approval cannot waive a non-zero or unknown cost.
  if (approval.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  const issued = parseIsoInstant(approval.issuedAt);
  const expires = parseIsoInstant(approval.expiresAt);
  if (!Number.isFinite(issued)) errors.push('INVALID_ISSUED_AT');
  if (!Number.isFinite(expires)) errors.push('INVALID_EXPIRES_AT');
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires <= issued) errors.push('EXPIRY_MUST_FOLLOW_ISSUE');
  // TTL cap 24h (safe default adopted 2026-12-30).
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires - issued > DAY_MS) errors.push('APPROVAL_TTL_TOO_LONG');
  if (Number.isFinite(issued) && Number.isFinite(now) && issued > now) errors.push('APPROVAL_NOT_YET_ISSUED');
  if (Number.isFinite(expires) && Number.isFinite(now) && expires <= now) errors.push('APPROVAL_EXPIRED');
  if (approval.consumedAt !== undefined && approval.consumedAt !== null) errors.push('APPROVAL_ALREADY_CONSUMED');
  return errors.length ? ng(errors) : ok();
}

export function validateEvidenceClaim(claim, opts = {}) {
  if (!claim || typeof claim !== 'object') return ng(['EVIDENCE_CLAIM_REQUIRED']);
  const errors = [];
  if (!EVIDENCE_STAGES.includes(claim.stage)) errors.push('UNKNOWN_EVIDENCE_STAGE');
  if (typeof claim.passed !== 'boolean') errors.push('PASSED_FLAG_REQUIRED');
  if (claim.stage === 'UNVERIFIED' && claim.passed === true) errors.push('UNVERIFIED_CANNOT_PASS');
  const measuredStages = ['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'];
  if (measuredStages.includes(claim.stage)) {
    if (!(typeof claim.denominator === 'number' && claim.denominator > 0)) errors.push('DENOMINATOR_REQUIRED');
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
  if (!record || typeof record !== 'object') return ng(['CAPABILITY_RECORD_REQUIRED']);
  const errors = [];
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
  if (!snap || typeof snap !== 'object') return false;
  const { minDenominator, maxAgeDays } = CONTRACT.capabilityOverride;
  if (!(typeof snap.allAxesMin === 'number' && snap.allAxesMin >= 0 && snap.allAxesMin <= 10)) return false;
  if (!(typeof snap.denominator === 'number' && snap.denominator >= minDenominator)) return false;
  // R5 evidence floor (safe default 2026-12-30): EXECUTED or above and
  // an explicit passed=true; TEST-COVERED / CODE-PROVEN never override.
  if (!['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'].includes(snap.evidenceStage)) return false;
  if (snap.passed !== true) return false;
  const measured = parseDateOrInstant(snap.measuredAt);
  if (!Number.isFinite(measured) || !Number.isFinite(now)) return false;
  if (snap.expiresAt !== undefined && !(parseIsoInstant(snap.expiresAt) > now)) return false;
  const age = now - measured;
  return age >= 0 && age <= maxAgeDays * DAY_MS;
}

export function decideRouting(input, opts = {}) {
  if (!input || typeof input !== 'object') {
    return { status: 'blocked', lead: null, coordinator: null, stepLeads: [], reasonCode: 'ROUTING_INPUT_REQUIRED', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, approvalErrors: [], shareErrors: [], capabilityEvidenceRefs: [] };
  }
  const base = { stepLeads: [], approvalErrors: [], shareErrors: [], capabilityEvidenceRefs: [] };
  // Trusted clock (N-06): approval expiry and evidence freshness are judged
  // against opts.now (system clock at the wiring layer; pinned only in
  // tests/shadow), never against request payload time. A payload input.now
  // that is malformed or skewed from the trusted clock blocks the request,
  // so backdating input.now cannot revive an expired approval.
  const now = resolveNow(opts.now);
  if (!Number.isFinite(now)) {
    return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'INVALID_TRUSTED_NOW', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false };
  }
  if (input.now !== undefined) {
    const payloadNow = parseIsoInstant(input.now);
    if (!Number.isFinite(payloadNow) || Math.abs(payloadNow - now) > MAX_CLOCK_SKEW_MS) {
      return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'PAYLOAD_NOW_NOT_TRUSTED', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, shareErrors: ['PAYLOAD_NOW_SKEWED_OR_MALFORMED'] };
    }
  }
  const provisionalLead =
    leadForKind(input.artifactKind) ??
    (input.artifactKind === 'composite' ? leadForKind(input.finalArtifactKind) : null) ??
    CONTRACT.routing.defaultLead;

  // R1 safety: cost first (absolute block), then confirmed personal data.
  if (input.costUsd !== 0) {
    return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'COST_NONZERO_OR_UNKNOWN', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false };
  }
  // Missing or non-boolean irreversible fails closed.
  if (typeof input.irreversible !== 'boolean') {
    return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'IRREVERSIBLE_FLAG_REQUIRED', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: true };
  }
  // Whole-request checks: must run before any early return (L3 local-only, non-composite).
  const rawSteps = input.steps === undefined ? [] : input.steps;
  const invalid = [];
  if (input.containsSecretValue !== undefined && input.containsSecretValue !== false) invalid.push('SECRET_VALUE_PROHIBITED');
  if (!Array.isArray(rawSteps) || (rawSteps.length && input.artifactKind !== 'composite')) invalid.push('STEPS_NOT_ALLOWED');
  if (input.artifactKind === 'composite' && (!Array.isArray(rawSteps) || rawSteps.length === 0)) invalid.push('COMPOSITE_STEPS_REQUIRED');
  if (input.artifactKind === 'composite' && input.finalArtifactKind !== undefined
      && !['execution', 'knowledge'].includes(input.finalArtifactKind)) invalid.push('UNKNOWN_FINAL_ARTIFACT_KIND');
  const list = Array.isArray(rawSteps) ? rawSteps : [];
  const seenStepIds = new Set();
  const approvalIds = input.irreversible || input.destination === 'external' || input.destination === 'model-inference'
    ? [input.approval?.approvalId] : [];
  for (const s of list) {
    if (!s || typeof s !== 'object') { invalid.push('STEP_NOT_OBJECT'); continue; }
    const sid = typeof s.stepId === 'string' && s.stepId.length > 0 ? s.stepId : '(missing stepId)';
    if (sid === '(missing stepId)') invalid.push('STEP_ID_REQUIRED');
    else if (seenStepIds.has(sid)) invalid.push(`${sid}:DUPLICATE_STEP_ID`);
    else seenStepIds.add(sid);
    if (!leadForKind(s.artifactKind)) invalid.push(`${sid}:UNKNOWN_STEP_ARTIFACT_KIND`);
    // Every step must declare irreversibility and cost explicitly: omission
    // is unknown, and unknown fails closed (same rule as the top level).
    if (typeof s.irreversible !== 'boolean') invalid.push(`${sid}:IRREVERSIBLE_FLAG_REQUIRED`);
    if (s.costUsd !== 0) invalid.push(`${sid}:COST_NONZERO_OR_UNKNOWN`);
    if (s.dataClass !== undefined && !DATA_CLASSES.includes(s.dataClass)) invalid.push(`${sid}:UNKNOWN_DATA_CLASS_FAIL_CLOSED`);
    if (s.containsSecretValue !== undefined && s.containsSecretValue !== false) invalid.push(`${sid}:SECRET_VALUE_PROHIBITED`);
    if (s.destination !== undefined && !['peer', 'external', 'model-inference'].includes(s.destination)) invalid.push(`${sid}:UNKNOWN_DESTINATION`);
    if (interopContainsPersonal(input.dataClass) === 'confirmed' && (s.irreversible || s.destination !== undefined)) invalid.push(`${sid}:STEP_ACTION_DENIED_ON_CONFIRMED`);
    if (s.irreversible || s.destination === 'external' || s.destination === 'model-inference') approvalIds.push(s.approval?.approvalId);
  }
  const ids = approvalIds.filter(Boolean);
  if (new Set(ids).size !== ids.length) invalid.push('APPROVAL_REUSED_ACROSS_OPERATIONS');
  if (invalid.length) {
    return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'REQUEST_STRUCTURE_DENIED', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, shareErrors: invalid };
  }
  const interop = [input.dataClass, ...list.map((s) => s?.dataClass ?? input.dataClass)]
    .every((c) => interopContainsPersonal(c) === 'none');
  const checkApproval = (approval, expectedOperationType, expectedTargetHash) =>
    validateApproval(approval, { now, expectedOperationType, expectedTargetHash }).errors;
  if (interopContainsPersonal(input.dataClass) === 'confirmed') {
    // Local irreversible work (e.g. data-delete) still needs approval.
    const errs = input.irreversible ? checkApproval(input.approval, input.expectedOperationType, input.expectedTargetHash) : [];
    if (errs.length) return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs };
    return { ...base, status: 'local-only', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'SAFETY_CONFIRMED_LOCAL_ONLY', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: input.irreversible === true };
  }

  // R1b share conditions: routing must not bypass the share rules.
  // L2 (possible personal) routes only as a consented, normalized,
  // free-text-free item; secret values never route; an explicit
  // external / model-inference destination must pass validateShareRequest
  // (approval-bound, sanitized L1, $0) before any routed decision.
  {
    const shareErrors = [];
    if (input.containsSecretValue !== undefined && input.containsSecretValue !== false) shareErrors.push('SECRET_VALUE_PROHIBITED');
    if (input.dataClass === 'L2') {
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
      }, { now });
      if (!v.ok) shareErrors.push(...v.errors);
    }
    if (shareErrors.length) {
      return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'SHARE_CONDITIONS_NOT_MET', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, shareErrors: [...new Set(shareErrors)] };
    }
  }

  // R2 irreversible: valid STRICT approval required before execution.
  if (input.irreversible === true) {
    const errs = checkApproval(input.approval, input.expectedOperationType, input.expectedTargetHash);
    if (errs.length) {
      return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs };
    }
  }

  // R4 composite decomposition (checked before single-kind R3/R5).
  if (input.artifactKind === 'composite') {
    const steps = Array.isArray(input.steps) ? input.steps : [];
    if (steps.length === 0 || steps.some((s) => !s || !leadForKind(s.artifactKind) || !s.stepId)
        || new Set(steps.map((s) => s.stepId)).size !== steps.length) {
      return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'COMPOSITE_STEPS_REQUIRED', ruleId: 'R4-COMPOSITE', interopAllowed: false, requiresApproval: false };
    }
    // Per-step safety: a composite must not smuggle an irreversible,
    // external-send, or paid step past the top-level checks. Each step
    // is checked on its own cost / data class / destination / approval.
    for (const step of steps) {
      const stepClass = step.dataClass ?? input.dataClass;
      if (step.costUsd !== undefined && step.costUsd !== 0) {
        return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'STEP_COST_NONZERO_OR_UNKNOWN', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, shareErrors: [`${step.stepId}:COST_NONZERO_DENIED`] };
      }
      if (step.irreversible !== undefined && typeof step.irreversible !== 'boolean') {
        return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'STEP_IRREVERSIBLE_FLAG_REQUIRED', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: true, shareErrors: [`${step.stepId}:IRREVERSIBLE_FLAG_REQUIRED`] };
      }
      if (step.destination !== undefined || stepClass === 'L2' || stepClass === 'L3' || stepClass === 'L4') {
        const ownClass = step.dataClass !== undefined;
        const v = validateShareRequest({
          dataClass: stepClass, destination: step.destination ?? 'peer',
          // Consent is item-specific: a step declaring its own L2 class must
          // carry its own consent fields; inheritance applies only when the
          // step inherits the top-level class.
          itemConsent: ownClass ? step.itemConsent : (step.itemConsent ?? input.itemConsent),
          normalized: ownClass ? step.normalized : (step.normalized ?? input.normalized),
          containsFreeText: ownClass ? step.containsFreeText : (step.containsFreeText ?? input.containsFreeText),
          containsSecretValue: step.containsSecretValue ?? input.containsSecretValue,
          modelSendConsent: step.modelSendConsent, zdrRoute: step.zdrRoute,
          sanitized: step.sanitized, costUsd: step.costUsd ?? 0,
          payloadHash: step.payloadHash, approval: step.approval,
        }, { now });
        if (!v.ok) {
          return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'STEP_SHARE_CONDITIONS_NOT_MET', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, shareErrors: v.errors.map((e) => `${step.stepId}:${e}`) };
        }
      }
      if (step.irreversible === true) {
        const errs = checkApproval(step.approval, step.expectedOperationType, step.expectedTargetHash);
        if (errs.length) {
          return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'STEP_IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: errs.map((e) => `${step.stepId}:${e}`) };
        }
      }
    }
    const coordinator = leadForKind(input.finalArtifactKind) ?? CONTRACT.routing.defaultLead;
    return {
      ...base,
      status: 'routed',
      lead: coordinator,
      coordinator,
      stepLeads: steps.map((s) => ({ stepId: s.stepId, lead: leadForKind(s.artifactKind) })),
      reasonCode: leadForKind(input.finalArtifactKind) ? 'COMPOSITE_FINAL_ARTIFACT_COORDINATOR' : 'ROUTING_DEFAULT',
      ruleId: 'R4-COMPOSITE',
      interopAllowed: interop,
      requiresApproval: false,
    };
  }

  // R3 artifact kind.
  const kindLead = leadForKind(input.artifactKind);
  if (kindLead) {
    // R5 capability override.
    const peer = peerOf(kindLead);
    const mine = input.capability?.[kindLead];
    const theirs = input.capability?.[peer];
    const threshold = CONTRACT.capabilityOverride.passThresholdAllAxesMin;
    const sameTask = (x) => typeof input.taskCategory === 'string' && x?.taskCategory === input.taskCategory
      && ['EXECUTED', 'PRODUCTION-VERIFIED', 'INDEPENDENTLY-PASSED'].includes(x.evidenceStage)
      && x.passed === true
      && typeof x.evidenceRef === 'string' && x.evidenceRef.length > 0;
    if (
      sameTask(mine) &&
      sameTask(theirs) &&
      snapshotUsable(mine, now) &&
      snapshotUsable(theirs, now) &&
      mine.allAxesMin < threshold &&
      theirs.allAxesMin >= threshold
    ) {
      return {
        ...base,
        status: 'routed',
        lead: peer,
        coordinator: peer,
        reasonCode: 'CAPABILITY_OVERRIDE',
        ruleId: 'R5-CAPABILITY-OVERRIDE',
        interopAllowed: interop,
        requiresApproval: false,
        capabilityEvidenceRefs: [mine.evidenceRef, theirs.evidenceRef].filter(Boolean),
      };
    }
    return {
      ...base,
      status: 'routed',
      lead: kindLead,
      coordinator: kindLead,
      reasonCode: input.artifactKind === 'execution' ? 'ARTIFACT_EXECUTION' : 'ARTIFACT_KNOWLEDGE',
      ruleId: 'R3-ARTIFACT-KIND',
      interopAllowed: interop,
      requiresApproval: false,
    };
  }

  // R6 default.
  const lead = CONTRACT.routing.defaultLead;
  return { ...base, status: 'routed', lead, coordinator: lead, reasonCode: 'ROUTING_DEFAULT', ruleId: 'R6-DEFAULT', interopAllowed: interop, requiresApproval: false };
}

const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

export function validateRoutingDecision(decision, input, opts = {}) {
  if (!decision || typeof decision !== 'object') return ng(['ROUTING_DECISION_REQUIRED']);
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
  if (canon(decision) !== canon(expected)) {
    errors.push('DECISION_DOES_NOT_MATCH_ROUTING_TABLE');
  }
  return errors.length ? ng(errors, { expected }) : ok({ expected });
}

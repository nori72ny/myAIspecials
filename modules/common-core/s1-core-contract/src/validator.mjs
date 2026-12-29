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

function parseTime(value) {
  if (typeof value !== 'string') return NaN;
  return Date.parse(value);
}
function resolveNow(now) {
  if (now === undefined) return Date.now();
  const t = typeof now === 'number' ? now : parseTime(now);
  return Number.isFinite(t) ? t : NaN;
}

export function interopContainsPersonal(dataClass) {
  // Unknown classification fails closed as confirmed.
  return CONTRACT.dataClasses[dataClass]?.interopContainsPersonal ?? 'confirmed';
}

export function validateShareRequest(req) {
  if (!req || typeof req !== 'object') return ng(['SHARE_REQUEST_REQUIRED']);
  const errors = [];
  if (req.containsSecretValue === true) errors.push('SECRET_VALUE_PROHIBITED');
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
      if (req.containsFreeText === true) errors.push('L2_FREE_TEXT_DENIED');
    } else if (req.destination === 'model-inference') {
      if (req.modelSendConsent !== true) errors.push('L2_MODEL_SEND_CONSENT_REQUIRED');
      if (req.zdrRoute !== true) errors.push('L2_ZDR_ROUTE_REQUIRED');
      if (req.containsFreeText === true) errors.push('L2_FREE_TEXT_DENIED');
    } else {
      errors.push('L2_EXTERNAL_SEND_DENIED');
    }
  }
  if (!['peer', 'external', 'model-inference'].includes(req.destination)) {
    errors.push('UNKNOWN_DESTINATION');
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
  if (opts.expectedOperationType && approval.operationType !== opts.expectedOperationType) errors.push('OPERATION_TYPE_MISMATCH');
  if (approval.operationCount !== 1) errors.push('ONE_CARD_ONE_OPERATION_REQUIRED');
  if (typeof approval.targetHash !== 'string' || !/^(sha256:)?[0-9a-f]{64}$/.test(approval.targetHash)) {
    errors.push('TARGET_HASH_REQUIRED');
  } else if (opts.expectedTargetHash) {
    const norm = (h) => String(h).replace(/^sha256:/, '');
    if (norm(approval.targetHash) !== norm(opts.expectedTargetHash)) errors.push('TARGET_HASH_MISMATCH');
  }
  if (approval.status !== 'approved') errors.push('APPROVAL_NOT_APPROVED');
  // Cost $0 is absolute: approval cannot waive a non-zero or unknown cost.
  if (approval.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  const issued = parseTime(approval.issuedAt);
  const expires = parseTime(approval.expiresAt);
  if (!Number.isFinite(issued)) errors.push('INVALID_ISSUED_AT');
  if (!Number.isFinite(expires)) errors.push('INVALID_EXPIRES_AT');
  if (Number.isFinite(issued) && Number.isFinite(expires) && expires <= issued) errors.push('EXPIRY_MUST_FOLLOW_ISSUE');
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
    if (!Number.isFinite(parseTime(claim.measuredAt))) errors.push('MEASURED_AT_REQUIRED');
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
  const measured = parseTime(claim.measuredAt);
  if (Number.isFinite(measured) && Number.isFinite(now) && measured > now) errors.push('MEASURED_AT_IN_FUTURE');
  return errors.length ? ng(errors) : ok();
}

export function validateCapabilityRecord(record, opts = {}) {
  if (!record || typeof record !== 'object') return ng(['CAPABILITY_RECORD_REQUIRED']);
  const errors = [];
  if (typeof record.capabilityId !== 'string' || record.capabilityId.length === 0) errors.push('CAPABILITY_ID_REQUIRED');
  if (!['ORIGIN', 'SOLA', 'shared'].includes(record.owner)) errors.push('UNKNOWN_OWNER');
  if (!EVIDENCE_STAGES.includes(record.evidenceStage)) errors.push('UNKNOWN_EVIDENCE_STAGE');
  if (!(typeof record.denominator === 'number' && record.denominator > 0)) errors.push('DENOMINATOR_REQUIRED');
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
  const measured = parseTime(record.measuredAt);
  const now = resolveNow(opts.now);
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
  if (!EVIDENCE_STAGES.includes(snap.evidenceStage) || snap.evidenceStage === 'UNVERIFIED') return false;
  const measured = parseTime(snap.measuredAt);
  if (!Number.isFinite(measured) || !Number.isFinite(now)) return false;
  const age = now - measured;
  return age >= 0 && age <= maxAgeDays * DAY_MS;
}

export function decideRouting(input) {
  if (!input || typeof input !== 'object') {
    return { status: 'blocked', lead: null, coordinator: null, stepLeads: [], reasonCode: 'ROUTING_INPUT_REQUIRED', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false, approvalErrors: [], capabilityEvidenceRefs: [] };
  }
  const now = resolveNow(input.now);
  const base = { stepLeads: [], approvalErrors: [], capabilityEvidenceRefs: [] };
  const provisionalLead =
    leadForKind(input.artifactKind) ??
    (input.artifactKind === 'composite' ? leadForKind(input.finalArtifactKind) : null) ??
    CONTRACT.routing.defaultLead;

  // R1 safety: cost first (absolute block), then confirmed personal data.
  if (input.costUsd !== 0) {
    return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'COST_NONZERO_OR_UNKNOWN', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: false };
  }
  if (interopContainsPersonal(input.dataClass) === 'confirmed') {
    return { ...base, status: 'local-only', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'SAFETY_CONFIRMED_LOCAL_ONLY', ruleId: 'R1-SAFETY', interopAllowed: false, requiresApproval: input.irreversible === true };
  }

  // R2 irreversible: valid STRICT approval required before execution.
  if (input.irreversible === true) {
    const v = validateApproval(input.approval, {
      now: input.now,
      expectedOperationType: input.expectedOperationType,
      expectedTargetHash: input.expectedTargetHash,
    });
    if (!v.ok) {
      return { ...base, status: 'approval-required', lead: provisionalLead, coordinator: provisionalLead, reasonCode: 'IRREVERSIBLE_APPROVAL_REQUIRED', ruleId: 'R2-IRREVERSIBLE', interopAllowed: false, requiresApproval: true, approvalErrors: v.errors };
    }
  }

  // R4 composite decomposition (checked before single-kind R3/R5).
  if (input.artifactKind === 'composite') {
    const steps = Array.isArray(input.steps) ? input.steps : [];
    if (steps.length === 0 || steps.some((s) => !s || !leadForKind(s.artifactKind) || !s.stepId)) {
      return { ...base, status: 'blocked', lead: null, coordinator: null, reasonCode: 'COMPOSITE_STEPS_REQUIRED', ruleId: 'R4-COMPOSITE', interopAllowed: false, requiresApproval: false };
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
      interopAllowed: true,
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
    if (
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
        interopAllowed: true,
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
      interopAllowed: true,
      requiresApproval: false,
    };
  }

  // R6 default.
  const lead = CONTRACT.routing.defaultLead;
  return { ...base, status: 'routed', lead, coordinator: lead, reasonCode: 'ROUTING_DEFAULT', ruleId: 'R6-DEFAULT', interopAllowed: true, requiresApproval: false };
}

export function validateRoutingDecision(decision, input) {
  if (!decision || typeof decision !== 'object') return ng(['ROUTING_DECISION_REQUIRED']);
  const errors = [];
  if (typeof decision.reasonCode !== 'string' || decision.reasonCode.length === 0) errors.push('REASON_CODE_REQUIRED');
  if (typeof decision.ruleId !== 'string' || decision.ruleId.length === 0) errors.push('RULE_ID_REQUIRED');
  const expected = decideRouting(input);
  const defaultLead = leadForKind(input?.artifactKind) ?? CONTRACT.routing.defaultLead;
  if (decision.lead && decision.lead !== defaultLead && decision.reasonCode !== 'CAPABILITY_OVERRIDE' && decision.status === 'routed' && input?.artifactKind !== 'composite') {
    errors.push('LEAD_CHANGE_WITHOUT_REASON');
  }
  if (decision.reasonCode === 'CAPABILITY_OVERRIDE') {
    const refs = decision.capabilityEvidenceRefs;
    if (!Array.isArray(refs) || refs.length === 0) errors.push('CAPABILITY_EVIDENCE_REF_REQUIRED');
  }
  if (decision.status !== expected.status || decision.lead !== expected.lead || decision.reasonCode !== expected.reasonCode) {
    errors.push('DECISION_DOES_NOT_MATCH_ROUTING_TABLE');
  }
  return errors.length ? ng(errors, { expected }) : ok({ expected });
}

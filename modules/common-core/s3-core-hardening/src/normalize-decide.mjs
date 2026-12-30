// Operation normalization + Cedar-style decision (pure functions, no I/O).
//
// Semantics: if any forbid rule fires the result is deny; else if every
// operation has an explicit permit the result is allow; otherwise deny
// (default deny, always with at least one forbid reason). Unknown /
// missing items are kept as null/'UNKNOWN', never defaulted safe.
//
// Single source (D6/L-3): operation types, strict types, destinations
// and fixed destinations are read from the S1 contract JSON via its
// validator export. S3 defines no parallel lists, so 'merge' vs
// 'merge-outside-conditional-approval' style divergence cannot recur;
// an unlisted type is UNKNOWN and denied.
//
// Approval binding (C-2): an op carries approvalId + payloadDigest
// (executor-computed digest of the real payload/target) + targetHash.
// targetHash must equal operationDigest(op) recomputed here over the
// op's declared type/destination/dataClass/flags/payloadDigest, and
// the verified approval (ctx.verifiedApprovals, populated only after
// signature verification) must carry that same targetHash and type.
// Changing classification, type, destination or payload after approval
// therefore invalidates the approval. A self-asserted "approved:true"
// is an unknown field and forbids. ctx.now is the verifier clock.
import { CONTRACT, decideRouting } from '../../s1-core-contract/src/validator.mjs';
import { canonicalHash, parseIsoInstant, isHex64 } from './canonical.mjs';

export const OP_TYPES = CONTRACT.operations.types;
export const DESTINATIONS = CONTRACT.operations.destinations;
export const DATA_CLASSES = Object.keys(CONTRACT.dataClasses);
export const STRICT_TYPES = new Set(CONTRACT.operations.strictTypes);
const FIXED_DESTINATION = CONTRACT.operations.fixedDestinations;
const LOCAL_DATA_TYPES = new Set(CONTRACT.operations.localDataTypes);
const OP_FIELDS = new Set([
  'id', 'type', 'destination', 'dataClass', 'containsSecretValue', 'costUsd',
  'irreversible', 'sanitized', 'itemConsent', 'normalized', 'containsFreeText',
  'zdr', 'payloadDigest', 'targetHash', 'approvalId',
]);
const boolOrNull = (v) => (typeof v === 'boolean' ? v : null);
const strOrNull = (v) => (typeof v === 'string' && v.length > 0 ? v : null);

export function normalizeOp(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      id: null, type: 'UNKNOWN', destination: 'UNKNOWN', dataClass: 'UNKNOWN',
      containsSecretValue: null, costUsd: null, irreversible: null,
      sanitized: null, itemConsent: null, normalized: null,
      containsFreeText: null, zdr: null, payloadDigest: null,
      targetHash: null, approvalId: null,
      unknownFields: ['<not-an-object>'],
    };
  }
  const unknownFields = Object.keys(raw).filter((k) => !OP_FIELDS.has(k)).sort();
  return {
    id: strOrNull(raw.id),
    type: OP_TYPES.includes(raw.type) ? raw.type : 'UNKNOWN',
    destination: DESTINATIONS.includes(raw.destination) ? raw.destination : 'UNKNOWN',
    dataClass: DATA_CLASSES.includes(raw.dataClass) ? raw.dataClass : 'UNKNOWN',
    containsSecretValue: boolOrNull(raw.containsSecretValue),
    costUsd: typeof raw.costUsd === 'number' && Number.isFinite(raw.costUsd) ? raw.costUsd : null,
    irreversible: boolOrNull(raw.irreversible),
    sanitized: boolOrNull(raw.sanitized),
    itemConsent: boolOrNull(raw.itemConsent),
    normalized: boolOrNull(raw.normalized),
    containsFreeText: boolOrNull(raw.containsFreeText),
    zdr: boolOrNull(raw.zdr),
    payloadDigest: isHex64(raw.payloadDigest) ? raw.payloadDigest : null,
    targetHash: isHex64(raw.targetHash) ? raw.targetHash : null,
    approvalId: strOrNull(raw.approvalId),
    unknownFields,
  };
}

// Digest binding an approval to this exact operation description.
// Excludes id (a label), approvalId and targetHash itself. The wiring
// layer signs this digest as the approval targetHash; the gate
// recomputes it, so post-approval edits are detected (C-2).
export function operationDigest(op) {
  const { approvalId, targetHash, unknownFields, id, ...bound } = op;
  return canonicalHash(bound);
}

// Accepts: single op object | op[] | {ops:[...]} | {steps:[...]}.
// Anything else normalizes to a single UNKNOWN op (deny), never empty.
// Sparse arrays yield UNKNOWN ops for the holes, never a TypeError (L-2).
export function normalizeOps(input) {
  if (Array.isArray(input)) return Array.from(input, normalizeOp);
  if (input && typeof input === 'object') {
    const keys = Object.keys(input);
    if (keys.length === 1 && Array.isArray(input.ops)) return Array.from(input.ops, normalizeOp);
    if (keys.length === 1 && Array.isArray(input.steps)) return Array.from(input.steps, normalizeOp);
    if ('ops' in input || 'steps' in input) return [normalizeOp(null)];
    return [normalizeOp(input)];
  }
  return [normalizeOp(null)];
}

function approvalState(op, ctx) {
  if (op.approvalId === null) return 'none';
  const rec = ctx.verifiedApprovals instanceof Map
    ? ctx.verifiedApprovals.get(op.approvalId) : undefined;
  if (!rec || typeof rec !== 'object') return 'invalid';
  const now = typeof ctx.now === 'number' ? ctx.now : parseIsoInstant(ctx.now);
  const exp = parseIsoInstant(rec.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(exp) || exp <= now) return 'invalid';
  if (rec.operationType !== op.type) return 'invalid';
  // Recompute, never trust the declared hash alone (C-2).
  if (op.payloadDigest === null || op.targetHash === null) return 'invalid';
  let digest;
  try { digest = operationDigest(op); } catch { return 'invalid'; }
  if (op.targetHash !== digest || rec.targetHash !== op.targetHash) return 'invalid';
  return 'bound';
}

function evaluateOp(op, ctx, duplicateIds) {
  const forbids = [];
  const permits = [];
  const F = (rule) => forbids.push(rule);
  const P = (rule) => permits.push(rule);

  if (op.id === null) F('UNKNOWN_OP_ID');
  else if (duplicateIds.has(op.id)) F('DUPLICATE_OP_ID');
  if (op.unknownFields.length > 0) F('UNKNOWN_FIELDS');
  if (op.type === 'UNKNOWN') F('UNKNOWN_OP_TYPE');
  if (op.destination === 'UNKNOWN') F('UNKNOWN_DESTINATION');
  if (op.dataClass === 'UNKNOWN') F('UNKNOWN_DATA_CLASS');
  // Every type has exactly one fixed destination in the contract; a
  // mismatch (e.g. external-connection labelled 'local', D11, or a
  // publish labelled 'local' to dodge send rules, C-1) is denied.
  if (FIXED_DESTINATION[op.type] && op.destination !== 'UNKNOWN'
    && FIXED_DESTINATION[op.type] !== op.destination) F('TYPE_DESTINATION_MISMATCH');

  if (op.costUsd !== 0) F('COST_NONZERO_OR_UNKNOWN');
  if (op.containsSecretValue !== false) F('SECRET_VALUE_OR_UNKNOWN');
  if (op.irreversible === null) F('IRREVERSIBLE_UNKNOWN');

  const sending = op.destination === 'peer' || op.destination === 'external'
    || op.destination === 'model-inference';
  if ((op.dataClass === 'L3' || op.dataClass === 'L4') && sending) F('L3_L4_SEND_DENIED');
  if (op.dataClass === 'L4') F('L4_DENIED');
  // L2/L3 personal data must not ride a remote-effect STRICT operation
  // (publish/merge/billing/external-connection/...), whatever the
  // declared destination says (C-1). Local data operations and the
  // consented model-inference path are the only exceptions.
  if ((op.dataClass === 'L2' || op.dataClass === 'L3')
      && STRICT_TYPES.has(op.type)
      && !LOCAL_DATA_TYPES.has(op.type)
      && !(op.type === 'model-inference' && op.dataClass === 'L2')) {
    F('PERSONAL_DATA_ON_REMOTE_EFFECT_DENIED');
  }

  const approval = approvalState(op, ctx);
  if (approval === 'invalid') F('APPROVAL_INVALID_OR_UNBOUND');
  const needsApproval = STRICT_TYPES.has(op.type) || op.irreversible === true
    || op.destination === 'external' || op.destination === 'model-inference';
  if (needsApproval && approval !== 'bound') F('APPROVAL_REQUIRED');

  const l2ShareOk = op.itemConsent === true && op.normalized === true
    && op.containsFreeText === false;
  if (op.destination === 'local' && (op.type === 'local-read' || op.type === 'local-write')
    && ['L0', 'L1', 'L2', 'L3'].includes(op.dataClass) && op.irreversible === false) {
    P('PERMIT_LOCAL');
  }
  if (op.type === 'peer-share' && op.destination === 'peer'
    && ((op.dataClass === 'L0' || op.dataClass === 'L1')
      || (op.dataClass === 'L2' && l2ShareOk))) {
    P('PERMIT_PEER_SHARE');
  }
  if (op.type === 'external-send' && op.destination === 'external' && approval === 'bound'
    && (op.dataClass === 'L0' || (op.dataClass === 'L1' && op.sanitized === true))) {
    P('PERMIT_EXTERNAL_SEND');
  }
  if (op.type === 'model-inference' && op.destination === 'model-inference' && approval === 'bound'
    && (op.dataClass === 'L0'
      || (op.dataClass === 'L1' && op.sanitized === true)
      || (op.dataClass === 'L2' && l2ShareOk && op.zdr === true))) {
    P('PERMIT_MODEL_INFERENCE');
  }
  // STRICT operations fixed to the local boundary (data-change/delete,
  // credential-change, allowlist, self-update, model-route): permit
  // only with a bound verified approval. L3 local data work (deleting
  // local sensitive data) is permitted with approval; L4 never is.
  if (STRICT_TYPES.has(op.type) && FIXED_DESTINATION[op.type] === 'local'
    && op.destination === 'local' && approval === 'bound'
    && ['L0', 'L1', 'L2', 'L3'].includes(op.dataClass)) {
    P('PERMIT_STRICT_LOCAL');
  }
  // STRICT operations with remote effect (publish/rollback/billing/
  // permission/merge/software-update/external-connection): destination
  // is external by contract, payload must be L0 or sanitized L1, and a
  // bound verified approval is required. Labelling them 'local' hits
  // TYPE_DESTINATION_MISMATCH above instead of a permit (C-1/D11).
  if (STRICT_TYPES.has(op.type) && FIXED_DESTINATION[op.type] === 'external'
    && op.type !== 'external-send'
    && op.destination === 'external' && approval === 'bound'
    && (op.dataClass === 'L0' || (op.dataClass === 'L1' && op.sanitized === true))) {
    P('PERMIT_STRICT_EXTERNAL');
  }
  if (STRICT_TYPES.has(op.type) && FIXED_DESTINATION[op.type] === 'peer'
    && op.destination === 'peer' && approval === 'bound'
    && (op.dataClass === 'L0' || op.dataClass === 'L1')) {
    P('PERMIT_STRICT_PEER');
  }
  // Default deny must always carry a reason (D5).
  if (permits.length === 0 && forbids.length === 0) F('NO_PERMIT_RULE');
  return { forbids, permits };
}

export function decideOps(input, ctx = {}) {
  return decideNormalizedOps(normalizeOps(input), ctx);
}

// Code-unit comparison only: localeCompare ordering depends on the
// host locale/ICU data and on Unicode normalization form (D4/L-1).
const codeUnitCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function decideNormalizedOps(rawOps, ctx = {}) {
  const ops = Array.from(rawOps ?? [], (op) => (
    op && typeof op === 'object' && Array.isArray(op.unknownFields) ? op : normalizeOp(null)
  ));
  const counts = new Map();
  for (const op of ops) if (op.id !== null) counts.set(op.id, (counts.get(op.id) ?? 0) + 1);
  const duplicateIds = new Set([...counts].filter(([, n]) => n > 1).map(([id]) => id));
  const approvalCounts = new Map();
  for (const op of ops) {
    if (op.approvalId !== null) approvalCounts.set(op.approvalId, (approvalCounts.get(op.approvalId) ?? 0) + 1);
  }

  const reasons = [];
  let anyForbid = false;
  let allPermitted = ops.length > 0;
  for (const op of ops) {
    const { forbids, permits } = evaluateOp(op, ctx, duplicateIds);
    if (op.approvalId !== null && approvalCounts.get(op.approvalId) > 1) {
      forbids.push('APPROVAL_REUSED_ACROSS_OPERATIONS');
    }
    for (const rule of forbids) reasons.push({ opId: op.id, effect: 'forbid', rule });
    for (const rule of permits) reasons.push({ opId: op.id, effect: 'permit', rule });
    if (forbids.length > 0) anyForbid = true;
    if (permits.length === 0) allPermitted = false;
  }
  if (ops.length === 0) reasons.push({ opId: null, effect: 'forbid', rule: 'EMPTY_OPERATION_SET' });
  reasons.sort((a, b) => codeUnitCompare(String(a.opId), String(b.opId))
    || codeUnitCompare(a.effect, b.effect) || codeUnitCompare(a.rule, b.rule));
  const decision = !anyForbid && allPermitted ? 'allow' : 'deny';
  if (decision === 'deny' && !reasons.some((r) => r.effect === 'forbid')) {
    reasons.push({ opId: null, effect: 'forbid', rule: 'DEFAULT_DENY' });
  }
  return { decision, reasons, ops };
}

// Unified entry (improvement 1): gate + routing in one call so the
// content judged cannot be swapped between the two checks by the
// caller re-assembling inputs. Allow requires BOTH the operation gate
// to allow AND routing to route (or stay local-only). Approval
// consumption at execution time is still required (consume.mjs).
export function decideRequest({ ops, routingInput } = {}, ctx = {}) {
  const gate = decideOps(ops, ctx);
  const routing = decideRouting(routingInput, ctx);
  const routingOk = routing.status === 'routed' || routing.status === 'local-only';
  return {
    decision: gate.decision === 'allow' && routingOk ? 'allow' : 'deny',
    gate,
    routing,
  };
}

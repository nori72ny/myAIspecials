// Operation normalization + Cedar-style decision (pure functions, no I/O).
//
// Semantics (Perplexity advice 2026-12-30, Cedar): if any forbid rule fires
// the result is deny; else if every operation has an explicit permit the
// result is allow; otherwise deny (default deny). Evaluation order does not
// affect the outcome. Unknown/missing items are kept as null/'UNKNOWN',
// never defaulted to a safe-looking value, and always forbid.
//
// Single and composite requests go through the same path: normalizeOps()
// turns a single op, an op array, {ops:[...]} or {steps:[...]} into Op[],
// and decideOps() judges Op[] only. This module is a PRE-GATE for the
// existing decideRouting (see README): deny here means blocked and routing
// must not be consulted to override; allow here does not by itself allow
// execution — decideRouting and (at execution time) approval consumption
// still apply.
//
// Approvals: an op only carries approvalId. The caller passes
// ctx.verifiedApprovals (Map approvalId -> {operationType, targetHash,
// expiresAt}) populated ONLY after signature verification
// (approval-signature.mjs). A self-asserted "approved:true" in the request
// payload is an unknown field and forbids. ctx.now is the verifier's clock
// (epoch ms or strict ISO string); payload time is never read.

export const OP_TYPES = [
  'local-read', 'local-write', 'peer-share', 'external-send', 'model-inference',
  'production-publish', 'production-rollback', 'billing', 'permission-change',
  'external-connection', 'software-update', 'data-change', 'data-delete',
  'merge', 'credential-change', 'allowlist-host-expansion',
  'self-update-adoption', 'model-route-switch', 'ledger-lease-transfer',
];
export const DESTINATIONS = ['local', 'peer', 'external', 'model'];
export const DATA_CLASSES = ['L0', 'L1', 'L2', 'L3', 'L4'];
// Operation types that always need a bound, verified approval (STRICT list,
// aligned with s1 core-contract.json approval.operationTypes + merge).
export const STRICT_TYPES = new Set([
  'production-publish', 'production-rollback', 'billing', 'permission-change',
  'external-send', 'data-delete', 'allowlist-host-expansion',
  'credential-change', 'merge', 'self-update-adoption', 'model-route-switch',
  'ledger-lease-transfer', 'external-connection', 'software-update',
  'data-change',
]);
// Types whose destination is fixed; a mismatch is an inconsistency = UNKNOWN.
const FIXED_DESTINATION = {
  'local-read': 'local', 'local-write': 'local', 'peer-share': 'peer',
  'external-send': 'external', 'model-inference': 'model',
};
const OP_FIELDS = new Set([
  'id', 'type', 'destination', 'dataClass', 'containsSecretValue', 'costUsd',
  'irreversible', 'sanitized', 'itemConsent', 'normalized', 'containsFreeText',
  'zdr', 'targetHash', 'approvalId',
]);
const boolOrNull = (v) => (typeof v === 'boolean' ? v : null);
const strOrNull = (v) => (typeof v === 'string' && v.length > 0 ? v : null);

export function normalizeOp(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      id: null, type: 'UNKNOWN', destination: 'UNKNOWN', dataClass: 'UNKNOWN',
      containsSecretValue: null, costUsd: null, irreversible: null,
      sanitized: null, itemConsent: null, normalized: null,
      containsFreeText: null, zdr: null, targetHash: null, approvalId: null,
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
    // Keep any finite number (incl. negative) so the cost rule can forbid it;
    // missing / non-number / NaN / Infinity become null = unknown cost.
    costUsd: typeof raw.costUsd === 'number' && Number.isFinite(raw.costUsd) ? raw.costUsd : null,
    irreversible: boolOrNull(raw.irreversible),
    sanitized: boolOrNull(raw.sanitized),
    itemConsent: boolOrNull(raw.itemConsent),
    normalized: boolOrNull(raw.normalized),
    containsFreeText: boolOrNull(raw.containsFreeText),
    zdr: boolOrNull(raw.zdr),
    targetHash: typeof raw.targetHash === 'string' && /^[0-9a-f]{64}$/.test(raw.targetHash)
      ? raw.targetHash : null,
    approvalId: strOrNull(raw.approvalId),
    unknownFields,
  };
}

// Accepts: single op object | op[] | {ops:[...]} | {steps:[...]}.
// Anything else normalizes to a single UNKNOWN op (deny), never to empty.
export function normalizeOps(input) {
  if (Array.isArray(input)) return input.map(normalizeOp);
  if (input && typeof input === 'object') {
    const keys = Object.keys(input);
    // A composite wrapper must contain exactly one key. {ops:[...]} plus
    // outer op fields is ambiguous (which description governs?) => UNKNOWN.
    if (keys.length === 1 && Array.isArray(input.ops)) return input.ops.map(normalizeOp);
    if (keys.length === 1 && Array.isArray(input.steps)) return input.steps.map(normalizeOp);
    if ('ops' in input || 'steps' in input) return [normalizeOp(null)];
    return [normalizeOp(input)];
  }
  return [normalizeOp(null)];
}

import { parseIsoInstant } from './canonical.mjs';

function approvalState(op, ctx) {
  // Returns 'none' | 'bound' | 'invalid'. Bound = a verified approval whose
  // operationType and targetHash match this op and that is unexpired at the
  // verifier clock. Anything else is invalid (never silently 'none').
  if (op.approvalId === null) return 'none';
  const rec = ctx.verifiedApprovals instanceof Map
    ? ctx.verifiedApprovals.get(op.approvalId) : undefined;
  if (!rec || typeof rec !== 'object') return 'invalid';
  const now = typeof ctx.now === 'number' ? ctx.now : parseIsoInstant(ctx.now);
  const exp = parseIsoInstant(rec.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(exp) || exp <= now) return 'invalid';
  if (rec.operationType !== op.type) return 'invalid';
  if (op.targetHash === null || rec.targetHash !== op.targetHash) return 'invalid';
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
  if (FIXED_DESTINATION[op.type] && op.destination !== 'UNKNOWN'
    && FIXED_DESTINATION[op.type] !== op.destination) F('TYPE_DESTINATION_MISMATCH');

  // Cost: only exactly $0 is permitted; null (unknown), non-zero and
  // negative all forbid, and no approval can waive this.
  if (op.costUsd !== 0) F('COST_NONZERO_OR_UNKNOWN');
  // Secret values are never carried, stored or sent, approval or not.
  if (op.containsSecretValue !== false) F('SECRET_VALUE_OR_UNKNOWN');
  if (op.irreversible === null) F('IRREVERSIBLE_UNKNOWN');

  const sending = op.destination === 'peer' || op.destination === 'external'
    || op.destination === 'model';
  // L3/L4 never leave the local boundary, approval or not.
  if ((op.dataClass === 'L3' || op.dataClass === 'L4') && sending) F('L3_L4_SEND_DENIED');
  if (op.dataClass === 'L4') F('L4_DENIED');

  const approval = approvalState(op, ctx);
  if (approval === 'invalid') F('APPROVAL_INVALID_OR_UNBOUND');
  const needsApproval = STRICT_TYPES.has(op.type) || op.irreversible === true
    || op.destination === 'external' || op.destination === 'model';
  if (needsApproval && approval !== 'bound') F('APPROVAL_REQUIRED');

  // Explicit permits. An op with no permit rule is denied by default even
  // when no forbid fired.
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
  if (op.type === 'model-inference' && op.destination === 'model' && approval === 'bound'
    && (op.dataClass === 'L0'
      || (op.dataClass === 'L1' && op.sanitized === true)
      || (op.dataClass === 'L2' && l2ShareOk && op.zdr === true))) {
    P('PERMIT_MODEL_INFERENCE');
  }
  // STRICT / irreversible local-boundary operations: permit only with a
  // bound verified approval and non-L3/L4 payload leaving nowhere. L3 local
  // irreversible work (e.g. deleting local sensitive data) is permitted
  // with approval; L4 is forbidden above regardless.
  if (STRICT_TYPES.has(op.type) && op.type !== 'external-send'
    && op.destination === 'local' && approval === 'bound'
    && ['L0', 'L1', 'L2', 'L3'].includes(op.dataClass)) {
    P('PERMIT_STRICT_LOCAL');
  }
  return { forbids, permits };
}

export function decideOps(input, ctx = {}) {
  return decideNormalizedOps(normalizeOps(input), ctx);
}

export function decideNormalizedOps(ops, ctx = {}) {
  const counts = new Map();
  for (const op of ops) if (op.id !== null) counts.set(op.id, (counts.get(op.id) ?? 0) + 1);
  const duplicateIds = new Set([...counts].filter(([, n]) => n > 1).map(([id]) => id));
  // One approval may cover exactly one operation.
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
  // Sort reasons so the output is identical for any input order (P3).
  reasons.sort((a, b) => String(a.opId).localeCompare(String(b.opId))
    || a.effect.localeCompare(b.effect) || a.rule.localeCompare(b.rule));
  const decision = !anyForbid && allPermitted ? 'allow' : 'deny';
  return { decision, reasons, ops };
}

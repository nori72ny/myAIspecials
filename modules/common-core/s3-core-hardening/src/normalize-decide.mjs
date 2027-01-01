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
import {
  CONTRACT, MAX_OPERATIONS, MAX_OP_STRING_LENGTH, decideRouting, deepFreeze,
  snapshotFrozen, validateApproval, reasonKey, isBoundedId, isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';
import { consumeApprovalIds, readConsumedHead } from '../../s1-core-contract/src/consume.mjs';

// Single source: both caps are defined in the S1 validator and only
// re-exported here (H-1 integration; no parallel S3 definition).
export { MAX_OPERATIONS, MAX_OP_STRING_LENGTH };
import {
  verifyApproval, publicKeyFingerprint, revocationListErrors,
} from './approval-signature.mjs';
import { canonicalHash, parseIsoInstant, isHex64 } from './canonical.mjs';

export const OP_TYPES = CONTRACT.operations.types;
export const DESTINATIONS = CONTRACT.operations.destinations;
export const DATA_CLASSES = Object.keys(CONTRACT.dataClasses);
export const STRICT_TYPES = new Set(CONTRACT.operations.strictTypes);
const FIXED_DESTINATION = CONTRACT.operations.fixedDestinations;
const LOCAL_DATA_TYPES = new Set(CONTRACT.operations.localDataTypes);
// X-4: field names are unified with S1 (zdrRoute, modelSendConsent).
// The old S3 name 'zdr' is accepted as an input alias only and always
// normalized to zdrRoute, so one consent vocabulary crosses both gates.
const OP_FIELDS = new Set([
  'id', 'type', 'destination', 'dataClass', 'containsSecretValue', 'costUsd',
  'irreversible', 'sanitized', 'itemConsent', 'normalized', 'containsFreeText',
  'modelSendConsent', 'zdrRoute', 'payloadDigest', 'targetHash', 'approvalId', 'endpoint',
]);
const OP_INPUT_FIELDS = new Set([...OP_FIELDS, 'zdr']);
const boolOrNull = (v) => (typeof v === 'boolean' ? v : null);
// H-1 (Perplexity v9): overlong id/endpoint/approvalId strings null
// out (deny side) instead of riding unbounded into reasons/digests.
const strOrNull = (v) => (typeof v === 'string' && v.length > 0
  && v.length <= MAX_OP_STRING_LENGTH ? v : null);

const idOrNull = (v) => (isBoundedId(v) ? v : null);

const NORMALIZED_KEYS = new Set([...OP_FIELDS, 'unknownFields']);
function isNormalizedOp(op) {
  // RE4/P5: a hand-assembled "normalized" op must match normalizeOp's
  // exact output shape/types; anything else (e.g. irreversible:'yes')
  // is re-denied as UNKNOWN instead of slipping past null checks.
  if (!op || typeof op !== 'object' || Array.isArray(op)) return false;
  const keys = Object.keys(op);
  if (keys.length !== NORMALIZED_KEYS.size || keys.some((k) => !NORMALIZED_KEYS.has(k))) return false;
  const boolOrNullOk = (v) => v === null || typeof v === 'boolean';
  const strOrNullOk = (v) => v === null || (typeof v === 'string' && v.length > 0
    && v.length <= MAX_OP_STRING_LENGTH);
  return (op.id === null || isBoundedId(op.id))
    && (OP_TYPES.includes(op.type) || op.type === 'UNKNOWN')
    && (DESTINATIONS.includes(op.destination) || op.destination === 'UNKNOWN')
    && (DATA_CLASSES.includes(op.dataClass) || op.dataClass === 'UNKNOWN')
    && boolOrNullOk(op.containsSecretValue) && boolOrNullOk(op.irreversible)
    && boolOrNullOk(op.sanitized) && boolOrNullOk(op.itemConsent)
    && boolOrNullOk(op.normalized) && boolOrNullOk(op.containsFreeText)
    && boolOrNullOk(op.modelSendConsent) && boolOrNullOk(op.zdrRoute)
    && (op.costUsd === null || (typeof op.costUsd === 'number' && Number.isFinite(op.costUsd)))
    && (op.payloadDigest === null || isHex64(op.payloadDigest))
    && (op.targetHash === null || isHex64(op.targetHash))
    && (op.approvalId === null || isBoundedId(op.approvalId)) && strOrNullOk(op.endpoint)
    && Array.isArray(op.unknownFields)
    && op.unknownFields.every((k) => typeof k === 'string');
}

export function normalizeOp(rawInput) {
  // Snapshot once + freeze (RE4): later mutation of the caller's object
  // cannot change the operation that was judged / approval-bound.
  let raw;
  try {
    raw = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? snapshotFrozen(rawInput) : rawInput;
  } catch {
    // F-8 + D6 (Claude v7): too-deep, non-plain, or throwing-getter
    // input normalizes to UNKNOWN (deny), never throws.
    raw = null;
  }
  // X-7: normalization is idempotent. An already-normalized op (exact
  // shape/types) passes through unchanged instead of gaining
  // unknownFields:['unknownFields'] on the second pass.
  if (isNormalizedOp(raw)) return snapshotFrozen(raw);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return Object.freeze({
      id: null, type: 'UNKNOWN', destination: 'UNKNOWN', dataClass: 'UNKNOWN',
      containsSecretValue: null, costUsd: null, irreversible: null,
      sanitized: null, itemConsent: null, normalized: null,
      containsFreeText: null, modelSendConsent: null, zdrRoute: null, payloadDigest: null,
      targetHash: null, approvalId: null,
      endpoint: null,
      unknownFields: Object.freeze(['<not-an-object>']),
    });
  }
  const unknownAll = Object.keys(raw).filter((k) => !OP_INPUT_FIELDS.has(k)).sort();
  // D-5 (Claude v10): cap enumeration; excess is one marker, and the
  // gate forbids on any unknown field regardless of the cap.
  const unknownNamed = unknownAll.map((k) => reasonKey(k));
  const unknown = unknownNamed.length > 64
    ? [...unknownNamed.slice(0, 64), '<too-many-unknown-fields>'] : unknownNamed;
  // Alias conflict (zdr vs zdrRoute disagreeing) is unknown, not a pick.
  const zdrConflict = raw.zdr !== undefined && raw.zdrRoute !== undefined && raw.zdr !== raw.zdrRoute;
  if (zdrConflict) unknown.push('zdr');
  const unknownFields = Object.freeze(unknown);
  return Object.freeze({
    id: idOrNull(raw.id),
    type: OP_TYPES.includes(raw.type) ? raw.type : 'UNKNOWN',
    // D-09 (Perplexity v8): an OMITTED destination derives from the
    // type's fixed destination, exactly as S1 effectiveDestination
    // does (373 main-sweep divergences). An explicitly invalid
    // destination, or an unknown type, stays UNKNOWN (deny). The
    // digest is over this normalized form, so omitted and declared
    // forms of the same operation bind identically; approvals signed
    // over the old UNKNOWN-destination digest no longer verify.
    destination: raw.destination === undefined
      ? (OP_TYPES.includes(raw.type) && Object.hasOwn(FIXED_DESTINATION, raw.type)
          && DESTINATIONS.includes(FIXED_DESTINATION[raw.type])
          ? FIXED_DESTINATION[raw.type] : 'UNKNOWN')
      : (DESTINATIONS.includes(raw.destination) ? raw.destination : 'UNKNOWN'),
    dataClass: DATA_CLASSES.includes(raw.dataClass) ? raw.dataClass : 'UNKNOWN',
    containsSecretValue: boolOrNull(raw.containsSecretValue),
    costUsd: typeof raw.costUsd === 'number' && Number.isFinite(raw.costUsd) ? raw.costUsd : null,
    irreversible: boolOrNull(raw.irreversible),
    sanitized: boolOrNull(raw.sanitized),
    itemConsent: boolOrNull(raw.itemConsent),
    normalized: boolOrNull(raw.normalized),
    containsFreeText: boolOrNull(raw.containsFreeText),
    modelSendConsent: boolOrNull(raw.modelSendConsent),
    zdrRoute: zdrConflict ? null : boolOrNull(raw.zdrRoute !== undefined ? raw.zdrRoute : raw.zdr),
    payloadDigest: isHex64(raw.payloadDigest) ? raw.payloadDigest : null,
    targetHash: isHex64(raw.targetHash) ? raw.targetHash : null,
    approvalId: idOrNull(raw.approvalId),
    // Recipient binding (RE4/P7): when supplied, endpoint is part of
    // operationDigest, so swapping recipient after approval invalidates
    // it. Wiring must also fold the endpoint into payloadDigest.
    endpoint: strOrNull(raw.endpoint),
    unknownFields,
  });
}

// Digest binding an approval to this exact operation description.
// Excludes id (a label), approvalId and targetHash itself. The wiring
// layer signs this digest as the approval targetHash; the gate
// recomputes it, so post-approval edits are detected (C-2).
export function operationDigest(op) {
  // X-6: the digest is always over the NORMALIZED op, whichever form
  // the caller hands in. Signing operationDigest(rawOp) and the gate
  // recomputing over normalizeOp(rawOp) can no longer diverge (the
  // pre/post-normalization trap); unknown fields still forbid at the
  // gate via unknownFields, they are just not digest material.
  const { approvalId, targetHash, unknownFields, id, ...bound } = normalizeOp(op);
  return canonicalHash(bound);
}

// Accepts: single op object | op[] | {ops:[...]} | {steps:[...]}.
// Anything else normalizes to a single UNKNOWN op (deny), never empty.
// Sparse arrays yield UNKNOWN ops for the holes, never a TypeError (L-2).
const tooManyOps = () => [Object.freeze({
  ...normalizeOp(null),
  unknownFields: Object.freeze(['<too-many-operations>']),
})];
// F-01/F-02 (ChatGPT v9): operation arrays are capped at
// MAX_OPERATIONS and read BY INDEX. Array.from followed a replaced
// Symbol.iterator, so the gate judged only the benign prefix the
// iterator chose to yield while the indexed array still carried the
// malicious operation. Oversize denies as one UNKNOWN op, never
// truncates to a judgeable prefix.
function normalizeOpArray(arr) {
  if (arr.length > MAX_OPERATIONS) return tooManyOps();
  const out = [];
  for (let i = 0; i < arr.length; i++) out.push(normalizeOp(arr[i]));
  return out;
}
export function normalizeOps(input) {
  try {
    if (Array.isArray(input)) return normalizeOpArray(input);
    if (input && typeof input === 'object') {
      const keys = Object.keys(input);
      const ops = input.ops;
      const steps = input.steps;
      if (keys.length === 1 && Array.isArray(ops)) return normalizeOpArray(ops);
      if (keys.length === 1 && Array.isArray(steps)) return normalizeOpArray(steps);
      if ('ops' in input || 'steps' in input) return [normalizeOp(null)];
      return [normalizeOp(input)];
    }
  } catch {
    return [normalizeOp(null)]; // D6: hostile input denies, never throws
  }
  return [normalizeOp(null)];
}

function approvalState(op, ctx) {
  if (op.approvalId === null) return 'none';
  let rawRec;
  try {
    // F-02: prototype call; a replaced get must not answer for the map.
    rawRec = ctx.verifiedApprovals instanceof Map
      ? Map.prototype.get.call(ctx.verifiedApprovals, op.approvalId) : undefined;
  } catch { return 'invalid'; }
  if (!rawRec || typeof rawRec !== 'object' || Array.isArray(rawRec)) return 'invalid';
  let rec;
  try { rec = snapshotFrozen(rawRec); } catch { return 'invalid'; } // frozen snapshot judged (RE4)
  if (!Object.isFrozen(rec)) return 'invalid';
  // D-08 (Perplexity v8): re-check the full record shape with the S1
  // validator (unknown fields, operationCount, payloadType, nonce
  // length, TTL, status, cost). Previously a hand-built
  // verifiedApprovals map bypassed shape checks S1 enforces
  // (192 mutation-sweep divergences). The record's own approvalId
  // must also match the op's.
  if (rec.approvalId !== op.approvalId) return 'invalid';
  if (!validateApproval(rec, {
    now: ctx.now, expectedOperationType: op.type,
    expectedTargetHash: op.targetHash,
    // D-2: executing-system audience from the trusted ctx only.
    expectedAudience: ctx.audience,
  }).ok) return 'invalid';
  const now = typeof ctx.now === 'number' ? ctx.now : parseIsoInstant(ctx.now);
  const exp = parseIsoInstant(rec.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(exp) || exp <= now) return 'invalid';
  if (rec.consumedAt !== undefined && rec.consumedAt !== null) return 'invalid';
  // Claude v5: the gate re-checks the same card invariants S1
  // validateApproval does. A verifiedApprovals entry that is rejected,
  // paid, not yet issued, or issued with a TTL over 24h is invalid
  // here too, not only when it arrived via signature verification.
  // Hand-built maps must therefore carry issuedAt/status/costUsd
  // (verifiedApprovalsFromRecords does); missing fields fail closed.
  if (rec.status !== 'approved' || rec.costUsd !== 0) return 'invalid';
  const iss = parseIsoInstant(rec.issuedAt);
  if (!Number.isFinite(iss) || iss > now || exp - iss > 86400000) return 'invalid';
  // C1 (Claude v8): the record must name THIS approvalId. A map key
  // is caller-chosen; trusting it let one signed card be replayed
  // under fresh keys. Same check for the signed record below.
  if (rec.approvalId !== op.approvalId) return 'invalid';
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
  // H2 (Claude v8): a send without a payload digest binds nothing --
  // peer-share (approval-free L0/L1, consented L2) could be re-pointed
  // at any content. An external send without an endpoint binds no
  // recipient. Both are forbids, approval or not.
  if (sending && op.payloadDigest === null) F('PAYLOAD_DIGEST_REQUIRED');
  if (op.destination === 'external' && op.endpoint === null) F('ENDPOINT_REQUIRED');
  // E-1 (Perplexity v11): a present-but-malformed/private/plaintext
  // endpoint is ENDPOINT_INVALID (M-2: distinct from missing), on any
  // destination, mirroring S1 isValidEndpoint (single source).
  if (op.endpoint !== null && !isValidEndpoint(op.endpoint)) F('ENDPOINT_INVALID');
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

  // D-4 (Claude v10): a declared targetHash is never taken on trust.
  // It must equal operationDigest(op) recomputed here, approval or
  // not; previously an approval-free local/peer op could carry an
  // arbitrary self-declared hash and allow.
  if (op.targetHash !== null && op.targetHash !== operationDigest(op)) {
    F('TARGET_HASH_NOT_OPERATION_DIGEST');
  }
  const approval = approvalState(op, ctx);
  if (approval === 'invalid') F('APPROVAL_INVALID_OR_UNBOUND');
  const needsApproval = STRICT_TYPES.has(op.type) || op.irreversible === true
    || op.destination === 'external' || op.destination === 'model-inference';
  if (needsApproval && approval !== 'bound') F('APPROVAL_REQUIRED');
  // D-03 (Perplexity v8): an irreversible NON-STRICT operation
  // (peer-share / local-read / local-write) can never pass: S1 has no
  // approval type for it (UNKNOWN_OPERATION_TYPE), so S3 must not
  // allow it either (22 divergences). Irreversible work must be
  // described as a STRICT type with a bound approval.
  if (op.irreversible === true && !STRICT_TYPES.has(op.type)) {
    F('IRREVERSIBLE_NON_STRICT_DENIED');
  }
  // Mirror S1 APPROVAL_NOT_APPLICABLE: a bound approval attached to
  // an operation that needs none is refused, not silently burned
  // (94 divergences).
  if (op.approvalId !== null && !needsApproval) F('APPROVAL_NOT_APPLICABLE');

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
  // D-3 (Perplexity): L2 consent conditions are identical in S1 and
  // S3, with the same explicit reason codes. Peer share and model
  // inference both require itemConsent + normalized + no free text;
  // model inference additionally requires modelSendConsent + zdrRoute
  // (X-4). Previously S1 omitted the item pair for model inference
  // and S3 denied it only via NO_PERMIT_RULE, so the gates disagreed
  // on 3 of the 32 flag combinations and the reason was implicit.
  if (op.dataClass === 'L2' && op.destination === 'local') {
    // Mirror S1 F-01 top-level L2 trio for local execution ops.
    if (op.itemConsent !== true) F('L2_ITEM_CONSENT_REQUIRED');
    if (op.normalized !== true) F('L2_NORMALIZED_ITEM_REQUIRED');
    if (op.containsFreeText !== false) F('L2_FREE_TEXT_DENIED');
  }
  if (op.dataClass === 'L2'
      && (op.destination === 'peer' || op.destination === 'model-inference'
        || op.type === 'peer-share' || op.type === 'model-inference')) {
    if (op.itemConsent !== true) F('L2_ITEM_CONSENT_REQUIRED');
    if (op.normalized !== true) F('L2_NORMALIZED_ITEM_REQUIRED');
    if (op.containsFreeText !== false) F('L2_FREE_TEXT_DENIED');
  }
  if (op.dataClass === 'L2'
      && (op.type === 'model-inference' || op.destination === 'model-inference')) {
    if (op.modelSendConsent !== true) F('L2_MODEL_SEND_CONSENT_REQUIRED');
    if (op.zdrRoute !== true) F('L2_ZDR_ROUTE_REQUIRED');
  }
  if (op.type === 'model-inference' && op.destination === 'model-inference' && approval === 'bound'
    && (op.dataClass === 'L0'
      || (op.dataClass === 'L1' && op.sanitized === true)
      || (op.dataClass === 'L2' && l2ShareOk && op.modelSendConsent === true && op.zdrRoute === true))) {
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

export function decideNormalizedOps(rawOps, rawCtx = {}) {
  // D2/D6: ctx fields read once; each op snapshotted before any
  // field is judged (isNormalizedOp on a live getter object could
  // answer shape checks and evaluation differently).
  let ctx;
  try {
    ctx = {
      now: rawCtx.now, verifiedApprovals: rawCtx.verifiedApprovals,
      audience: rawCtx.audience,
    };
  } catch { ctx = { now: undefined, verifiedApprovals: undefined, audience: undefined }; }
  let list;
  try {
    // F-01/F-02: true arrays only, index-read, capped. A custom
    // iterator or a non-array iterable presents an UNKNOWN op.
    if (!Array.isArray(rawOps)) list = [null];
    else if (rawOps.length > MAX_OPERATIONS) {
      return deepFreeze({
        decision: 'deny',
        reasons: [{ opId: null, effect: 'forbid', rule: 'TOO_MANY_OPERATIONS' }],
        ops: tooManyOps(),
      });
    } else {
      list = [];
      for (let i = 0; i < rawOps.length; i++) list.push(rawOps[i]);
    }
  } catch { list = [null]; }
  const ops = list.map((op) => {
    let snap;
    try {
      snap = op && typeof op === 'object' && !Array.isArray(op) ? snapshotFrozen(op) : op;
    } catch { return normalizeOp(null); }
    if (!isNormalizedOp(snap)) return normalizeOp(null);
    return snap;
  });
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
    // F-2 (Claude v9): oversize via decideOps/normalizeOps also carries
    // the dedicated reason code, not only UNKNOWN_* fallout.
    if (op.unknownFields.includes('<too-many-operations>')) {
      forbids.push('TOO_MANY_OPERATIONS');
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
  return deepFreeze({ decision, reasons, ops });
}

// Unified entry (improvement 1): gate + routing in one call so the
// content judged cannot be swapped between the two checks by the
// caller re-assembling inputs. Allow requires BOTH the operation gate
// to allow AND routing to route (or stay local-only). This pure
// judgement is NOT an execution permission: execution must go through
// decideRequestAndConsume (X-5), which couples allow to single-use
// approval consumption.
export function decideRequest(rawInput = {}, rawCtx = {}) {
  // D2/D6: input and ctx fields are read exactly once; hostile
  // getters deny instead of throwing or splitting gate vs routing.
  let ops; let rawRoutingInput; let ctx;
  try {
    ops = rawInput?.ops;
    rawRoutingInput = rawInput?.routingInput;
    ctx = {
      now: rawCtx.now, verifiedApprovals: rawCtx.verifiedApprovals,
      resolveApproval: rawCtx.resolveApproval,
      describeOperation: rawCtx.describeOperation,
      expectedOperationType: rawCtx.expectedOperationType,
      expectedTargetHash: rawCtx.expectedTargetHash,
      stepApprovals: rawCtx.stepApprovals, capability: rawCtx.capability,
      originSystem: rawCtx.originSystem, audience: rawCtx.audience,
      requireTrustedDigest: rawCtx.requireTrustedDigest === true,
    };
  } catch {
    const gate = decideOps(null, {});
    return deepFreeze({
      decision: 'deny', premiseErrors: ['INPUT_NOT_READABLE'],
      gate, routing: decideRouting(null, {}),
    });
  }
  const gate = decideOps(ops, ctx);
  let routingInput;
  try {
    routingInput = rawRoutingInput && typeof rawRoutingInput === 'object'
      ? snapshotFrozen(rawRoutingInput) : rawRoutingInput;
  } catch {
    routingInput = null; // premise check below denies
  }
  // X-3: the routing side is described FROM the gate ops when the
  // caller supplies no descriptor, and a caller descriptor is recorded
  // and cross-checked against the gate op. Either way the operation
  // type/target routing judges is the operation the gate judged.
  const described = new Map();
  const gateById = new Map(gate.ops.map((o) => [o.id, o]));
  const describeOperation = (scope, obj) => {
    const id = scope === 'step' ? obj?.stepId : obj?.requestId;
    let binding = null;
    if (typeof ctx.describeOperation === 'function') {
      try { binding = ctx.describeOperation(scope, obj, routingInput); } catch { binding = null; }
    } else {
      const op = gateById.get(id);
      // D-4: gate-derived binding names the recomputed digest, never
      // the op's self-declared targetHash.
      if (op) binding = { operationType: op.type, targetHash: operationDigest(op) };
    }
    if (binding && typeof binding === 'object') {
      // D2: freeze the binding values read here and hand ROUTING the
      // same frozen object. Returning the caller's live object let a
      // getter describe one operation to the premise check and a
      // different one to decideRouting.
      let operationType; let targetHash;
      try {
        operationType = binding.operationType;
        targetHash = binding.targetHash;
        binding = Object.freeze({
          operationType: operationType ?? binding.expectedOperationType,
          targetHash: targetHash ?? binding.expectedTargetHash,
        });
      } catch { binding = null; }
      if (binding) described.set(`${scope}:${id}`, binding);
    }
    return binding;
  };
  // Claude v5: decideRequest is pure judgement and must never consume.
  // ctx.consumeApproval is stripped before routing; consumption happens
  // exactly once, in decideRequestAndConsume, after allow. Passing it
  // through burned the card during judgement (and double-consumed on
  // the execution path).
  const routing = decideRouting(routingInput, { ...ctx, consumeApproval: undefined, describeOperation });
  const routingOk = routing.status === 'routed' || routing.status === 'local-only';
  // RE4/P3 + X-3: gate ops and routing units must describe the SAME
  // work — id, described type/target, effective data class,
  // destination, irreversible, cost, safety/consent flags (including
  // modelSendConsent/zdrRoute, X-4), approvalId, and send payload
  // hash. A benign gate op cannot launder an unrelated routing
  // request, and composite top-level sends/irreversibility that no
  // gate op represents are premise violations.
  const premiseErrors = [];
  const isComposite = Array.isArray(routingInput?.steps) && routingInput.steps.length > 0;
  const units = isComposite ? routingInput.steps : [routingInput];
  const rank = (c) => DATA_CLASSES.indexOf(c);
  if (!routingInput || typeof routingInput !== 'object') premiseErrors.push('ROUTING_INPUT_REQUIRED');
  else if (units.length !== gate.ops.length) premiseErrors.push('GATE_ROUTING_UNIT_COUNT_MISMATCH');
  else {
    if (isComposite) {
      if (routingInput.destination !== undefined && routingInput.destination !== 'local') {
        premiseErrors.push('GATE_ROUTING_TOP_DESTINATION_UNBOUND');
      }
      if (routingInput.irreversible === true) premiseErrors.push('GATE_ROUTING_TOP_IRREVERSIBLE_UNBOUND');
      if (routingInput.approval?.approvalId) premiseErrors.push('GATE_ROUTING_TOP_APPROVAL_UNBOUND');
    }
    for (const u of units) {
      const unitId = u?.stepId ?? u?.requestId;
      const op = gateById.get(unitId);
      if (!op) { premiseErrors.push('GATE_ROUTING_OP_UNMATCHED'); continue; }
      const scope = isComposite ? 'step' : 'top';
      const binding = described.get(`${scope}:${unitId}`);
      if (!binding || binding.operationType !== op.type) {
        premiseErrors.push('GATE_ROUTING_OPERATION_TYPE_MISMATCH');
      } else {
        // F-1 (Claude v9): omitting op.targetHash must not erase the
        // trusted-descriptor comparison. On the execution path
        // (requireTrustedDigest) the expected value is the digest of
        // the gate op itself, so a descriptor naming other content --
        // or no hash -- denies. Wiring must build the descriptor from
        // real content + consent store, not hash the requester's op
        // back (WIRING_REQUIREMENTS sec.15); otherwise this is vacuous.
        // D-4: descriptor must name the recomputed operation digest.
        // Comparing against op.targetHash let a descriptor echo the
        // requester's self-declared hash and pass.
        if (binding.targetHash !== operationDigest(op)) {
          premiseErrors.push('GATE_ROUTING_TARGET_HASH_MISMATCH');
        }
      }
      const cls = rank(u.dataClass) > rank(routingInput.dataClass) ? u.dataClass : routingInput.dataClass;
      const flag = (k) => (u[k] === undefined ? null : u[k]);
      if (op.dataClass !== cls) premiseErrors.push('GATE_ROUTING_DATA_CLASS_MISMATCH');
      if (op.destination !== (u.destination ?? FIXED_DESTINATION[op.type] ?? 'local')) premiseErrors.push('GATE_ROUTING_DESTINATION_MISMATCH');
      if (op.irreversible !== u.irreversible) premiseErrors.push('GATE_ROUTING_IRREVERSIBLE_MISMATCH');
      if (op.costUsd !== u.costUsd) premiseErrors.push('GATE_ROUTING_COST_MISMATCH');
      if (op.containsSecretValue !== true && u.containsSecretValue === undefined) {
        premiseErrors.push('SECRET_FLAG_REQUIRED');
      } else if (op.containsSecretValue !== flag('containsSecretValue')) {
        premiseErrors.push('GATE_ROUTING_SECRET_FLAG_MISMATCH');
      }
      for (const k of ['itemConsent', 'normalized', 'containsFreeText', 'sanitized',
        'modelSendConsent', 'zdrRoute']) {
        if (op[k] !== flag(k) && !(op[k] === null && u[k] === undefined)) {
          premiseErrors.push(`GATE_ROUTING_FLAG_MISMATCH:${k}`);
        }
      }
      if ((u.approval?.approvalId ?? null) !== op.approvalId) {
        premiseErrors.push('GATE_ROUTING_APPROVAL_MISMATCH');
      }
      const effDest = u.destination ?? FIXED_DESTINATION[op.type];
      // M-2 (Perplexity v9, integrated with Claude F-4 below): legacy
      // payloadHash binding must not silently lapse when payloadDigest
      // is absent, judged by EFFECTIVE destination (declared, else
      // the type's fixed destination -- an omitted peer destination
      // is still a peer share):
      //  - external/model: payloadHash names the approval targetHash
      //    (computed over payloadDigest); an absent digest binds
      //    nothing and is named, not left as a bare mismatch.
      //  - peer: payloadHash names the gate payloadDigest exactly,
      //    destination declared or omitted.
      //  - local: a declared payloadHash must name the gate
      //    payloadDigest or the targetHash computed over it; with
      //    payloadDigest absent neither binding exists, so a declared
      //    hash is a mismatch, never an allow. No hash declared
      //    keeps prior semantics (approval-bound local is bound by
      //    targetHash; F-1 trusted-descriptor check above).
      if (effDest === 'external' || effDest === 'model-inference') {
        if (op.payloadDigest === null) {
          premiseErrors.push('GATE_ROUTING_PAYLOAD_DIGEST_REQUIRED');
        }
        if ((u.payloadHash ?? null) !== op.targetHash) {
          premiseErrors.push('GATE_ROUTING_PAYLOAD_HASH_MISMATCH');
        }
      } else if (effDest === 'peer') {
        if ((u.payloadHash ?? null) !== op.payloadDigest) {
          premiseErrors.push('GATE_ROUTING_PAYLOAD_HASH_MISMATCH');
        }
      } else if (u.payloadHash !== undefined
          && (op.payloadDigest === null
            || (u.payloadHash !== op.payloadDigest && u.payloadHash !== op.targetHash))) {
        premiseErrors.push('GATE_ROUTING_PAYLOAD_HASH_MISMATCH');
      }
      if ((u.endpoint ?? null) !== op.endpoint) {
        premiseErrors.push('GATE_ROUTING_ENDPOINT_MISMATCH');
      }
      // F-4 (Claude v9): operationHash (= operationDigest) and
      // payloadDigest (= content digest) are checked separately on
      // every destination when declared; on the execution path a
      // sending unit must declare both. Legacy payloadHash alone
      // (meaning depended on destination) no longer executes a send.
      if (u.operationHash !== undefined && u.operationHash !== operationDigest(op)) {
        premiseErrors.push('GATE_ROUTING_OPERATION_HASH_MISMATCH');
      }
      if (u.payloadDigest !== undefined && u.payloadDigest !== op.payloadDigest) {
        premiseErrors.push('GATE_ROUTING_PAYLOAD_DIGEST_MISMATCH');
      }
      if (ctx.requireTrustedDigest
          && ['peer', 'external', 'model-inference'].includes(effDest)) {
        if (u.operationHash === undefined) premiseErrors.push('GATE_ROUTING_OPERATION_HASH_REQUIRED');
        if (u.payloadDigest === undefined) premiseErrors.push('GATE_ROUTING_PAYLOAD_DIGEST_REQUIRED');
      }
    }
    // Interop may only be allowed for L0/L1 gate work (X-3): routing
    // interopAllowed over L2/L3/L4 ops is a premise violation even if
    // every per-unit field happened to match.
    if (routing.interopAllowed
        && gate.ops.some((o) => !['L0', 'L1'].includes(o.dataClass))) {
      premiseErrors.push('GATE_ROUTING_INTEROP_ON_PERSONAL_DATA');
    }
  }
  const bound = premiseErrors.length === 0;
  return deepFreeze({
    decision: gate.decision === 'allow' && routingOk && bound ? 'allow' : 'deny',
    premiseErrors: [...new Set(premiseErrors)],
    gate,
    routing,
  });
}

// X-5: execution entry. Judgement and single-use consumption are one
// step: allow is returned only after every approval the gate relied
// on has been consumed in the unified store, and consumed approvals
// are removed from ctx.verifiedApprovals so an immediate re-judgement
// in this process also denies. Replaying the same request therefore
// denies (ALREADY_CONSUMED), it does not allow twice.
//
// D4 (Claude v7): the execution entry additionally REQUIRES the
// signed approval records themselves (consumeOpts.signedApprovals:
// Map<approvalId, record> or record[]) and consumeOpts.publicKey,
// and re-verifies each signature bound to the gate op's type and
// targetHash before consuming. A hand-built ctx.verifiedApprovals
// map alone — which anyone can fabricate — no longer executes.
// Pure judgement (decideRequest/decideOps) still accepts the map,
// because it is not an execution permission. The result always
// carries consumedHeadHash (the consumption-log head after this
// call, or null when no store was involved) so the caller can pin
// it as the next expectedHeadHash; previously the head was computed
// internally and discarded, so pinning across calls was impossible
// through this entry.
export function decideRequestAndConsume(input, rawCtx = {}, rawConsumeOpts = {}) {
  let ctx; let consumeOpts;
  try {
    ctx = {
      now: rawCtx.now, verifiedApprovals: rawCtx.verifiedApprovals,
      resolveApproval: rawCtx.resolveApproval,
      describeOperation: rawCtx.describeOperation,
      expectedOperationType: rawCtx.expectedOperationType,
      expectedTargetHash: rawCtx.expectedTargetHash,
      stepApprovals: rawCtx.stepApprovals, capability: rawCtx.capability,
      originSystem: rawCtx.originSystem, audience: rawCtx.audience,
    };
    consumeOpts = {
      storeDir: rawConsumeOpts.storeDir,
      expectedHeadHash: rawConsumeOpts.expectedHeadHash,
      lockTimeoutMs: rawConsumeOpts.lockTimeoutMs,
      lockStaleMs: rawConsumeOpts.lockStaleMs,
      signedApprovals: rawConsumeOpts.signedApprovals,
      publicKey: rawConsumeOpts.publicKey,
      revokedApprovalIds: rawConsumeOpts.revokedApprovalIds,
      expectedPublicKeyFingerprint: rawConsumeOpts.expectedPublicKeyFingerprint,
      revokedPublicKeyFingerprints: rawConsumeOpts.revokedPublicKeyFingerprints,
      approverRegistry: rawConsumeOpts.approverRegistry,
    };
  } catch {
    const result = decideRequest(input, {});
    return deepFreeze({
      ...result, decision: 'deny',
      premiseErrors: [...result.premiseErrors, 'TRUSTED_OPTS_NOT_READABLE'],
      consumedApprovalIds: [], consumedHeadHash: null,
    });
  }
  const result = decideRequest(input, { ...ctx, requireTrustedDigest: true });
  const deny = (extra, consumedApprovalIds = [], consumedHeadHash = null) => deepFreeze({
    ...result, decision: 'deny',
    premiseErrors: [...result.premiseErrors, ...extra],
    consumedApprovalIds, consumedHeadHash,
  });
  if (result.decision !== 'allow') {
    return deepFreeze({ ...result, consumedApprovalIds: [], consumedHeadHash: null });
  }
  // M2 (Claude v8): the execution entry requires the trusted-side
  // operation descriptor. decideRequest's gate-derived fallback is a
  // pure-judgement convenience; executing on a self-declared op type
  // ('local-read' by assertion) is not an execution permission.
  if (typeof ctx.describeOperation !== 'function') {
    return deny(['TRUSTED_DESCRIPTION_REQUIRED']);
  }
  // H1 (Claude v8): store + head pin are required for EVERY execution
  // allow, approval-bearing or not (WIRING_REQUIREMENTS 1: pin absence
  // never allows). Previously an approval-free call ignored the pin
  // and returned the post-wipe genesis head, which the caller then
  // pinned -- resurrecting consumed approvals.
  if (typeof consumeOpts.storeDir !== 'string' || consumeOpts.storeDir.length === 0) {
    return deny(['CONSUMPTION_STORE_REQUIRED']);
  }
  if (!isHex64(consumeOpts.expectedHeadHash)) {
    return deny(['CONSUMED_HEAD_PIN_REQUIRED']);
  }
  let head;
  try { head = readConsumedHead(consumeOpts.storeDir); }
  catch { return deny(['CONSUMPTION_STORE_CORRUPT']); }
  if (head !== consumeOpts.expectedHeadHash) {
    return deny(['CONSUMED_HEAD_MISMATCH_VS_PIN']);
  }
  // Residual bypass (2027-01-02): this exported execution entry
  // previously needed NO approver registry, key-fingerprint pin or
  // revocation state, so calling it directly (old button / cron /
  // direct API) with a self-minted key bypassed every M-01 check
  // createExecutionGate enforces. The full trusted-side
  // configuration is therefore required here too, for approval-free
  // allows as well: a revoked approver key stops the gate, it does
  // not merely stop signed cards. Trusted inputs remain the wiring
  // layer's responsibility; what is closed is executing with none.
  const trustedErrors = [];
  const fingerprint = publicKeyFingerprint(consumeOpts.publicKey);
  if (!fingerprint) trustedErrors.push('PUBLIC_KEY_NOT_ED25519');
  if (!isHex64(consumeOpts.expectedPublicKeyFingerprint)) {
    trustedErrors.push('PUBLIC_KEY_FINGERPRINT_PIN_REQUIRED');
  } else if (fingerprint
      && fingerprint !== consumeOpts.expectedPublicKeyFingerprint) {
    trustedErrors.push('PUBLIC_KEY_FINGERPRINT_MISMATCH');
  }
  trustedErrors.push(...revocationListErrors(consumeOpts.revokedApprovalIds,
    consumeOpts.revokedPublicKeyFingerprints));
  if (Array.isArray(consumeOpts.revokedPublicKeyFingerprints)
      && fingerprint
      && consumeOpts.revokedPublicKeyFingerprints.includes(fingerprint)) {
    trustedErrors.push('PUBLIC_KEY_REVOKED');
  }
  const registry = validateApproverRegistry(
    consumeOpts.approverRegistry, fingerprint, ctx.audience);
  trustedErrors.push(...registry.errors);
  const nowForRegistry = typeof ctx.now === 'number'
    ? ctx.now : parseIsoInstant(ctx.now);
  if (registry.entry) {
    if (registry.entry.revoked === true) trustedErrors.push('APPROVER_REVOKED');
    if (!Number.isFinite(nowForRegistry)
        || parseIsoInstant(registry.entry.expiresAt) <= nowForRegistry) {
      trustedErrors.push('APPROVER_REGISTRATION_EXPIRED');
    }
    for (const op of result.gate.ops) {
      if (op.approvalId !== null
          && !registry.entry.operationTypes.includes(op.type)) {
        trustedErrors.push(
          `APPROVER_OPERATION_TYPE_NOT_REGISTERED:${reasonKey(op.type)}`);
      }
    }
  }
  if (trustedErrors.length > 0) return deny([...new Set(trustedErrors)]);
  const approvals = result.gate.ops.filter((o) => o.approvalId !== null);
  if (!approvals.length) {
    return deepFreeze({ ...result, consumedApprovalIds: [], consumedHeadHash: head });
  }
  // D4: signature proof for every approval-bearing op, verified
  // against the exact gate op (type + targetHash) at the verifier
  // clock, BEFORE anything is consumed.
  const signedById = new Map();
  try {
    const src = consumeOpts.signedApprovals;
    // F-01/F-02: capped, and read without caller iterators (Map via
    // prototype forEach, array by index).
    if (src instanceof Map) {
      const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size')
        .get.call(src);
      if (mapSize > MAX_OPERATIONS) {
        return deny(['TOO_MANY_OPERATIONS']);
      }
      Map.prototype.forEach.call(src, (rec, id) => {
        signedById.set(id, rec && typeof rec === 'object' ? snapshotFrozen(rec) : rec);
      });
    } else if (Array.isArray(src)) {
      if (src.length > MAX_OPERATIONS) return deny(['TOO_MANY_OPERATIONS']);
      for (let i = 0; i < src.length; i++) {
        const rec = src[i];
        const snap = rec && typeof rec === 'object' ? snapshotFrozen(rec) : rec;
        if (snap?.payload?.approvalId) {
          const prior = signedById.get(snap.payload.approvalId);
          // Ambiguous duplicate ids never resolve last-wins.
          if (prior && JSON.stringify(prior) !== JSON.stringify(snap)) {
            signedById.set(snap.payload.approvalId, null);
          } else if (!prior) {
            signedById.set(snap.payload.approvalId, snap);
          }
        }
      }
    }
  } catch { return deny(['SIGNED_APPROVALS_NOT_READABLE']); }
  if (!consumeOpts.publicKey || signedById.size === 0
      || [...signedById.values()].some((v) => v === null)) {
    return deny(['SIGNATURE_VERIFICATION_REQUIRED']);
  }
  for (const op of approvals) {
    const rec = signedById.get(op.approvalId);
    if (!rec) return deny([`SIGNATURE_VERIFICATION_REQUIRED:${op.approvalId}`]);
    // C1 (Claude v8): consumption is keyed by op.approvalId, so the
    // SIGNED payload must name that same id. verifyApproval binds
    // type+targetHash only; without this, one card under forged Map
    // keys consumed fresh ids forever.
    if (rec.payload?.approvalId !== op.approvalId) {
      return deny([`SIGNATURE_INVALID:${op.approvalId}:APPROVAL_ID_MISMATCH`]);
    }
    const verdict = verifyApproval(rec, {
      publicKey: consumeOpts.publicKey,
      expectedOperationType: op.type,
      expectedTargetHash: op.targetHash,
      expectedAudience: ctx.audience,
      revokedApprovalIds: consumeOpts.revokedApprovalIds,
      expectedPublicKeyFingerprint: consumeOpts.expectedPublicKeyFingerprint,
      revokedPublicKeyFingerprints: consumeOpts.revokedPublicKeyFingerprints,
      now: ctx.now,
    });
    if (!verdict.ok) {
      return deny(verdict.errors.map((e) => `SIGNATURE_INVALID:${op.approvalId}:${e}`));
    }
  }
  const nowMs = typeof ctx.now === 'number' ? ctx.now : parseIsoInstant(ctx.now);
  // F-07 (ChatGPT v9): ONE batch consumption under one lock. The
  // previous sequential loop burned earlier approvals when a later
  // one failed, leaving partial consumption on a denied decision.
  // Pre-check failure now burns nothing and the pin stays valid for
  // a corrected retry; consumedHeadHash reports the unchanged pin.
  let r;
  try {
    r = consumeApprovalIds(consumeOpts.storeDir,
      approvals.map((op) => ({
        approvalId: op.approvalId, targetHash: op.targetHash,
        audience: ctx.audience,
      })),
      {
        now: nowMs, expectedHeadHash: consumeOpts.expectedHeadHash,
        lockTimeoutMs: consumeOpts.lockTimeoutMs,
        lockStaleMs: consumeOpts.lockStaleMs,
      });
  } catch { r = { ok: false, errors: ['CONSUMPTION_STORE_CORRUPT'], consumedApprovalIds: [] }; }
  if (!r.ok) {
    return deny(r.errors ?? ['APPROVAL_CONSUMPTION_FAILED'],
      r.consumedApprovalIds ?? [], consumeOpts.expectedHeadHash);
  }
  const consumedApprovalIds = r.consumedApprovalIds;
  const consumedHeadHash = r.headHash;
  try {
    // ctx.verifiedApprovals is the caller's own Map (read once,
    // identity preserved), so deleting here also removes it from
    // the caller's view: in-process replay denies at the gate too.
    if (ctx.verifiedApprovals instanceof Map) {
      for (const id of consumedApprovalIds) {
        Map.prototype.delete.call(ctx.verifiedApprovals, id);
      }
    }
  } catch { /* consumption in the store is the authority */ }
  return deepFreeze({ ...result, consumedApprovalIds, consumedHeadHash });
}

// F-8 (Claude v9) + M-01 (2027-01-02, 8.78/10, major 1): wiring-layer
// factory. Every trusted input is fixed at construction and VALIDATED
// there: public key + its externally pinned fingerprint, approver
// registry entry binding that fingerprint to an approver identity,
// audiences and STRICT operation types, revocation lists (explicit,
// possibly empty -- absence is not "nothing revoked"), store, head
// pin, descriptor, originSystem, audience, trusted clock. A gate
// that cannot name its approver, prove which key may approve, and
// consult revocation state refuses to construct, instead of allowing
// approval-free work and signed cards under an unpinned key with no
// way to revoke either. The returned function accepts ONLY the
// request input (plus signed approvals for this request), so a
// requester cannot swap key, store, pin, descriptor, registry or
// revocation state per call. The pin advances internally from each
// allow's consumedHeadHash and is never taken from the request.
// Custody itself (private key unreadable by this process, human
// authentication before signing) remains a wiring acceptance item:
// this factory is the fail-closed socket it must plug into, not a
// claim that custody/authentication already exist (WIRING sec.31).
const REGISTRY_FIELDS = new Set(['approverId', 'publicKeyFingerprint',
  'audiences', 'operationTypes', 'expiresAt', 'revoked']);
function validateApproverRegistry(rawRegistry, fingerprint, audience) {
  const errors = [];
  let registry;
  try { registry = snapshotFrozen(rawRegistry); } catch { registry = null; }
  if (!Array.isArray(registry) || registry.length === 0
      || registry.length > MAX_OPERATIONS) {
    return { errors: ['APPROVER_REGISTRY_REQUIRED'], entry: null };
  }
  const matches = [];
  for (const entry of registry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some((k) => !REGISTRY_FIELDS.has(k))
        || !isBoundedId(entry.approverId)
        || !isHex64(entry.publicKeyFingerprint)
        || !Array.isArray(entry.audiences) || entry.audiences.length === 0
        || entry.audiences.some((a) => !['ORIGIN', 'SOLA'].includes(a))
        || !Array.isArray(entry.operationTypes)
        || entry.operationTypes.some(
          (t) => !CONTRACT.approval.operationTypes.includes(t))
        || !Number.isFinite(parseIsoInstant(entry.expiresAt))
        || (entry.revoked !== undefined && typeof entry.revoked !== 'boolean')) {
      errors.push('APPROVER_REGISTRY_ENTRY_INVALID');
      continue;
    }
    if (entry.publicKeyFingerprint === fingerprint) matches.push(entry);
  }
  if (matches.length === 0) errors.push('APPROVER_NOT_REGISTERED_FOR_KEY');
  if (matches.length > 1) errors.push('APPROVER_REGISTRY_AMBIGUOUS_FOR_KEY');
  const entry = matches.length === 1 ? matches[0] : null;
  if (entry && !entry.audiences.includes(audience)) {
    errors.push('APPROVER_AUDIENCE_NOT_REGISTERED');
  }
  return { errors, entry };
}

export function createExecutionGate(trusted = {}) {
  let fixed;
  try {
    fixed = {
      publicKey: trusted.publicKey,
      expectedPublicKeyFingerprint: trusted.expectedPublicKeyFingerprint,
      approverRegistry: trusted.approverRegistry,
      revokedApprovalIds: trusted.revokedApprovalIds,
      revokedPublicKeyFingerprints: trusted.revokedPublicKeyFingerprints,
      storeDir: trusted.storeDir,
      describeOperation: trusted.describeOperation,
      originSystem: trusted.originSystem,
      audience: trusted.audience,
      resolveApproval: trusted.resolveApproval,
      capability: trusted.capability,
      now: trusted.now,
      expectedHeadHash: trusted.expectedHeadHash,
    };
  } catch { fixed = {}; }
  if (fixed.now !== undefined && typeof fixed.now !== 'function') {
    throw new TypeError('TRUSTED_CLOCK_MUST_BE_FUNCTION');
  }
  const clock = fixed.now ?? Date.now;
  const errors = [];
  const fingerprint = publicKeyFingerprint(fixed.publicKey);
  if (!fingerprint) errors.push('PUBLIC_KEY_NOT_ED25519');
  if (!isHex64(fixed.expectedPublicKeyFingerprint)) {
    errors.push('PUBLIC_KEY_FINGERPRINT_PIN_REQUIRED');
  } else if (fingerprint
      && fingerprint !== fixed.expectedPublicKeyFingerprint) {
    errors.push('PUBLIC_KEY_FINGERPRINT_MISMATCH');
  }
  if (typeof fixed.storeDir !== 'string' || fixed.storeDir.length === 0) {
    errors.push('CONSUMPTION_STORE_REQUIRED');
  }
  if (!isHex64(fixed.expectedHeadHash)) errors.push('CONSUMED_HEAD_PIN_REQUIRED');
  if (typeof fixed.describeOperation !== 'function') {
    errors.push('TRUSTED_DESCRIPTION_REQUIRED');
  }
  if (!['ORIGIN', 'SOLA'].includes(fixed.originSystem)) {
    errors.push('ORIGIN_SYSTEM_REQUIRED');
  }
  if (!['ORIGIN', 'SOLA'].includes(fixed.audience)) {
    errors.push('EXPECTED_AUDIENCE_REQUIRED');
  }
  // Contents, not just presence: a malformed revocation list must
  // refuse construction, never ride along until an approval-free
  // op slips past it (2027-01-02 residual bypass).
  errors.push(...revocationListErrors(fixed.revokedApprovalIds,
    fixed.revokedPublicKeyFingerprints));
  const registry = validateApproverRegistry(
    fixed.approverRegistry, fingerprint, fixed.audience);
  errors.push(...registry.errors);
  if (errors.length > 0) {
    throw new TypeError(
      'EXECUTION_GATE_TRUSTED_CONFIG_INVALID:' + [...new Set(errors)].join(','));
  }
  const entry = registry.entry;
  let pin = fixed.expectedHeadHash;
  const execute = (rawInput, signedApprovals) => {
    const nowMs = clock();
    // Residual bypass (2027-01-02): requester input fields are read
    // exactly once into a plain object. Previously the registry
    // pre-check read input.ops and the gate then re-read it, so a
    // getter could present a registered operation type to the
    // pre-check and an unregistered STRICT type to judgement.
    // Registry / revocation / operation-type state is now judged
    // inside decideRequestAndConsume over the normalized gate ops,
    // against the LIVE trusted registry and revocation lists, so
    // an approver or card revoked after construction stops the
    // next call (the construction snapshot alone kept allowing).
    let input;
    try {
      input = {
        ops: rawInput?.ops,
        routingInput: rawInput?.routingInput,
        verifiedApprovals: rawInput?.verifiedApprovals,
      };
    } catch {
      const result = decideRequest(null, {});
      return deepFreeze({
        ...result, decision: 'deny',
        premiseErrors: [...result.premiseErrors, 'INPUT_NOT_READABLE'],
        consumedApprovalIds: [], consumedHeadHash: null,
      });
    }
    const ctx = {
      now: nowMs,
      verifiedApprovals: input.verifiedApprovals,
      resolveApproval: fixed.resolveApproval,
      describeOperation: fixed.describeOperation,
      originSystem: fixed.originSystem,
      audience: fixed.audience,
      capability: fixed.capability,
    };
    const r = decideRequestAndConsume(input, ctx, {
      storeDir: fixed.storeDir, publicKey: fixed.publicKey,
      expectedHeadHash: pin, signedApprovals,
      revokedApprovalIds: fixed.revokedApprovalIds,
      expectedPublicKeyFingerprint: fixed.expectedPublicKeyFingerprint,
      revokedPublicKeyFingerprints: fixed.revokedPublicKeyFingerprints,
      approverRegistry: fixed.approverRegistry,
    });
    if (r.decision === 'allow' && isHex64(r.consumedHeadHash)) {
      pin = r.consumedHeadHash;
    }
    return r;
  };
  return Object.freeze({
    execute, currentPin: () => pin, approverId: entry.approverId,
    publicKeyFingerprint: fingerprint,
  });
}

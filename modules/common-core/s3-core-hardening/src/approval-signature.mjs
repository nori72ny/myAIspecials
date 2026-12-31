// Signed STRICT approvals: Ed25519 (node:crypto) + operation-hash binding
// + verifier clock + single consumption via the unified store.
// Isolated prototype: no real keys are created or stored here. Callers
// supply keys; tests use ephemeral in-memory key pairs only. Key custody
// (private key unreadable by the executing process, separate ledger key)
// is a wiring concern, not solved by this module — see README.
//
// One approval format (H-3): the signed payload is a superset of the
// S1 approval card, so one card passes both S1 validateApproval and
// S3 verifyApproval:
//   {payloadType, approvalId, operationType, operationCount:1,
//    targetHash, issuedAt, expiresAt, consumedAt:null, costUsd:0,
//    status:'approved', nonce}
// payloadType is inside the signature (DSSE-style type binding), and
// operationType must be a STRICT type from the S1 contract.
import { sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { dirname } from 'node:path';
import { canonicalize, canonicalHash, parseIsoInstant, isHex64 } from './canonical.mjs';
import { CONTRACT, MAX_OPERATIONS, deepFreeze, snapshotFrozen, snapshotErrorCode } from '../../s1-core-contract/src/validator.mjs';
import {
  consumeApprovalId, readConsumedLog, consumedLogPath,
} from '../../s1-core-contract/src/consume.mjs';

export const MAX_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000; // aligned with s1
export const APPROVAL_PAYLOAD_TYPE = CONTRACT.approval.payloadType;
const PAYLOAD_FIELDS = new Set([
  'payloadType', 'approvalId', 'operationType', 'operationCount',
  'targetHash', 'issuedAt', 'expiresAt', 'consumedAt', 'costUsd',
  'status', 'nonce',
]);

export function operationHash(descriptor) {
  return canonicalHash(descriptor);
}

// Build a signable payload with the constant STRICT fields filled in.
export function approvalPayload(rawFields) {
  // Frozen at construction exit (RE4): the binding object handed to the
  // signer cannot be mutated afterwards. F-03: fields are read once;
  // a throwing Proxy/getter is a named TypeError, not the trap's.
  let f;
  try {
    f = {
      approvalId: rawFields.approvalId, operationType: rawFields.operationType,
      targetHash: rawFields.targetHash, issuedAt: rawFields.issuedAt,
      expiresAt: rawFields.expiresAt, nonce: rawFields.nonce,
    };
  } catch { throw new TypeError('INVALID_APPROVAL_PAYLOAD:INPUT_NOT_READABLE'); }
  return Object.freeze({
    payloadType: APPROVAL_PAYLOAD_TYPE,
    ...f, operationCount: 1, consumedAt: null, costUsd: 0,
    status: 'approved',
  });
}

// F-03: opts read exactly once into a plain object.
function readOpts(rawOpts, fields) {
  try {
    const out = {};
    for (const f of fields) out[f] = rawOpts?.[f];
    return out;
  } catch { return null; }
}
// F-01/F-02: record collections are true arrays read by index, capped
// at MAX_OPERATIONS; iterables/custom iterators present nothing.
function readRecords(records) {
  try {
    if (!Array.isArray(records) || records.length > MAX_OPERATIONS) return [];
    const out = [];
    for (let i = 0; i < records.length; i++) out.push(records[i]);
    return out;
  } catch { return []; }
}

export function signApproval(rawPayload, privateKey) {
  // F-7 (Claude v6): alg label must match the actual key type; an
  // RSA-512 key produces 64-byte signatures that previously verified
  // as 'Ed25519'.
  let keyType;
  try { keyType = privateKey?.asymmetricKeyType; } catch { keyType = null; }
  if (keyType !== 'ed25519') {
    throw new TypeError('PRIVATE_KEY_NOT_ED25519');
  }
  const payload = snapshotFrozen(rawPayload);
  const errors = validatePayload(payload);
  if (errors.length > 0) throw new TypeError('INVALID_APPROVAL_PAYLOAD:' + errors.join(','));
  const signature = cryptoSign(null, Buffer.from(canonicalize(payload), 'utf8'), privateKey);
  return deepFreeze({ alg: 'Ed25519', payload, signature: signature.toString('base64') });
}

function validatePayload(p) {
  const errors = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['PAYLOAD_NOT_OBJECT'];
  for (const k of Object.keys(p)) if (!PAYLOAD_FIELDS.has(k)) errors.push('UNKNOWN_FIELD:' + k);
  if (p.payloadType !== APPROVAL_PAYLOAD_TYPE) errors.push('PAYLOAD_TYPE_INVALID');
  if (typeof p.approvalId !== 'string' || p.approvalId.length === 0) errors.push('APPROVAL_ID_REQUIRED');
  if (!CONTRACT.approval.operationTypes.includes(p.operationType)) errors.push('UNKNOWN_OPERATION_TYPE');
  if (p.operationCount !== 1) errors.push('ONE_CARD_ONE_OPERATION_REQUIRED');
  if (p.costUsd !== 0) errors.push('COST_NONZERO_DENIED');
  if (p.status !== 'approved') errors.push('APPROVAL_NOT_APPROVED');
  if (p.consumedAt !== null) errors.push('CONSUMED_AT_MUST_BE_NULL');
  if (!isHex64(p.targetHash)) errors.push('TARGET_HASH_INVALID');
  if (typeof p.nonce !== 'string' || p.nonce.length < 16) errors.push('NONCE_TOO_SHORT');
  const issued = parseIsoInstant(p.issuedAt);
  const expires = parseIsoInstant(p.expiresAt);
  if (!Number.isFinite(issued)) errors.push('ISSUED_AT_INVALID');
  if (!Number.isFinite(expires)) errors.push('EXPIRES_AT_INVALID');
  if (Number.isFinite(issued) && Number.isFinite(expires)) {
    if (expires <= issued) errors.push('EXPIRY_NOT_AFTER_ISSUE');
    if (expires - issued > MAX_APPROVAL_TTL_MS) errors.push('TTL_EXCEEDS_24H');
  }
  return errors;
}

function signatureOk(record, publicKey) {
  try {
    if (publicKey?.asymmetricKeyType !== 'ed25519') return 'PUBLIC_KEY_NOT_ED25519';
    const sig = Buffer.from(String(record.signature ?? ''), 'base64');
    if (sig.length !== 64 || sig.toString('base64') !== record.signature) return 'SIGNATURE_MALFORMED';
    return cryptoVerify(null, Buffer.from(canonicalize(record.payload), 'utf8'), publicKey, sig)
      ? null : 'SIGNATURE_INVALID';
  } catch {
    return 'SIGNATURE_INVALID';
  }
}

// now: verifier clock (epoch ms or strict ISO). Expiry is judged
// against `now`, never against a requester-supplied time.
export function verifyApproval(rawRecord, rawOpts = {}) {
  const opts = readOpts(rawOpts,
    ['publicKey', 'expectedOperationType', 'expectedTargetHash', 'now']);
  if (!opts) return { ok: false, errors: ['TRUSTED_OPTS_NOT_READABLE'] };
  const { publicKey, expectedOperationType, expectedTargetHash, now } = opts;
  let record;
  try {
    record = rawRecord && typeof rawRecord === 'object' && !Array.isArray(rawRecord)
      ? snapshotFrozen(rawRecord) : rawRecord;
  } catch (e) {
    return { ok: false, errors: [snapshotErrorCode(e)] };
  }
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, errors: ['RECORD_NOT_OBJECT'] };
  }
  for (const k of Object.keys(record)) {
    if (!['alg', 'payload', 'signature'].includes(k)) errors.push('UNKNOWN_FIELD:' + k);
  }
  if (record.alg !== 'Ed25519') errors.push('ALG_NOT_ED25519');
  errors.push(...validatePayload(record.payload));
  if (typeof expectedOperationType !== 'string' || expectedOperationType.length === 0) {
    errors.push('EXPECTED_OPERATION_TYPE_REQUIRED');
  } else if (record.payload?.operationType !== expectedOperationType) {
    errors.push('OPERATION_TYPE_MISMATCH');
  }
  if (!isHex64(expectedTargetHash)) errors.push('EXPECTED_TARGET_HASH_REQUIRED');
  else if (record.payload?.targetHash !== expectedTargetHash) errors.push('TARGET_HASH_MISMATCH');
  const nowMs = typeof now === 'number' ? now : parseIsoInstant(now);
  if (!Number.isFinite(nowMs)) errors.push('VERIFIER_NOW_REQUIRED');
  const issued = parseIsoInstant(record.payload?.issuedAt);
  const expires = parseIsoInstant(record.payload?.expiresAt);
  if (Number.isFinite(nowMs) && Number.isFinite(expires) && expires <= nowMs) errors.push('EXPIRED');
  if (Number.isFinite(nowMs) && Number.isFinite(issued) && issued > nowMs) errors.push('NOT_YET_VALID');
  if (record.alg === 'Ed25519') {
    const sigError = signatureOk(record, publicKey);
    if (sigError) errors.push(sigError);
  }
  return { ok: errors.length === 0, errors };
}

// Resolve a signed record to its payload ONLY if the signature is
// valid and it is unexpired at the verifier clock. Binding to the
// concrete operation is checked by the caller (S1 validateApproval /
// gate), which knows the executor-described operation.
export function resolveSignedApproval(rawRecord, rawOpts = {}) {
  const opts = readOpts(rawOpts, ['publicKey', 'now']);
  if (!opts) return null;
  const { publicKey, now } = opts;
  let record;
  try {
    record = rawRecord && typeof rawRecord === 'object' && !Array.isArray(rawRecord)
      ? snapshotFrozen(rawRecord) : rawRecord;
  } catch {
    return null;
  }
  if (!record || typeof record !== 'object' || record.alg !== 'Ed25519') return null;
  if (validatePayload(record.payload).length) return null;
  if (signatureOk(record, publicKey)) return null;
  const nowMs = typeof now === 'number' ? now : parseIsoInstant(now);
  if (!Number.isFinite(nowMs)) return null;
  const issued = parseIsoInstant(record.payload.issuedAt);
  const expires = parseIsoInstant(record.payload.expiresAt);
  if (expires <= nowMs || issued > nowMs) return null;
  return snapshotFrozen(record.payload); // frozen copy; closure-held originals never escape mutable
}

// Wiring helpers so verified approvals are registered mechanically,
// never hand-copied (A6): build the S1 resolveApproval function and
// the gate's verifiedApprovals map from signed records.
export function makeApprovalResolver(records, rawOpts = {}) {
  const { publicKey, now } = readOpts(rawOpts, ['publicKey', 'now']) ?? {};
  const byId = new Map();
  const list = readRecords(records);
  for (const record of list) {
    const payload = resolveSignedApproval(record, { publicKey, now });
    if (payload) byId.set(payload.approvalId, payload);
  }
  return (approvalId) => byId.get(approvalId) ?? null;
}
export function verifiedApprovalsFromRecords(records, rawOpts = {}) {
  const { publicKey, now } = readOpts(rawOpts, ['publicKey', 'now']) ?? {};
  const map = new Map();
  const list = readRecords(records);
  for (const record of list) {
    const payload = resolveSignedApproval(record, { publicKey, now });
    if (payload) {
      // Carry the FULL signed payload shape (D-08, Perplexity v8):
      // the S3 gate now re-checks the record with S1 validateApproval
      // (approvalId, operationCount, payloadType, nonce included), so
      // stripping fields here would make every legitimately signed
      // record fail the gate. The approvalId inside the record is
      // the identity the gate compares (C1, Claude v8); the Map key
      // alone is never trusted. Snapshot-frozen so later mutation
      // of the source record cannot rewrite a verified approval.
      map.set(payload.approvalId, Object.freeze({ ...payload }));
    }
  }
  return map;
}

export { readConsumedLog };

// Verify + consume exactly once through the unified consumption store
// (H-4/D8). opts.storeDir is the store; opts.logPath is accepted for
// compatibility but normalized to its directory + fixed log name, so
// switching log filenames cannot reset consumption.
export function consumeSignedApproval(rawRecord, rawOpts = {}) {
  // D2 (Claude v7): snapshot the record ONCE and consume the
  // snapshot's identity. Previously verifyApproval judged a frozen
  // snapshot while consumption re-read the caller's original object,
  // so a payload getter could present the signed payload to
  // verification and a fresh approvalId to consumption on every
  // call — the same signed card consumed repeatedly. Opts fields
  // are likewise read exactly once.
  let opts;
  try {
    opts = {
      storeDir: rawOpts.storeDir, logPath: rawOpts.logPath,
      publicKey: rawOpts.publicKey,
      expectedOperationType: rawOpts.expectedOperationType,
      expectedTargetHash: rawOpts.expectedTargetHash,
      now: rawOpts.now, expectedHeadHash: rawOpts.expectedHeadHash,
      lockTimeoutMs: rawOpts.lockTimeoutMs, lockStaleMs: rawOpts.lockStaleMs,
    };
  } catch { return { ok: false, errors: ['TRUSTED_OPTS_NOT_READABLE'] }; }
  const storeDir = typeof opts.storeDir === 'string' && opts.storeDir.length > 0
    ? opts.storeDir
    : (typeof opts.logPath === 'string' && opts.logPath.length > 0 ? dirname(opts.logPath) : null);
  if (!storeDir) return { ok: false, errors: ['STORE_DIR_REQUIRED'] };
  let record;
  try {
    record = rawRecord && typeof rawRecord === 'object' && !Array.isArray(rawRecord)
      ? snapshotFrozen(rawRecord) : rawRecord;
  } catch (e) {
    return { ok: false, errors: [snapshotErrorCode(e)] };
  }
  const verdict = verifyApproval(record, opts);
  if (!verdict.ok) return verdict;
  const nowMs = typeof opts.now === 'number' ? opts.now : parseIsoInstant(opts.now);
  return consumeApprovalId(storeDir, record.payload.approvalId, {
    targetHash: record.payload.targetHash,
    now: nowMs,
    expectedHeadHash: opts.expectedHeadHash,
    lockTimeoutMs: opts.lockTimeoutMs,
    lockStaleMs: opts.lockStaleMs,
  });
}
export { consumedLogPath };

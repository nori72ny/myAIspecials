// Signed STRICT approvals: Ed25519 (node:crypto) + operation-hash binding
// + verifier clock + single consumption via an append-only log.
// Isolated prototype: no real keys are created or stored here. Callers
// supply keys; tests use ephemeral in-memory key pairs only. Key custody
// (private key unreadable by the executing process, separate ledger key)
// is a wiring concern, not solved by this module — see README.
import {
  sign as cryptoSign, verify as cryptoVerify,
} from 'node:crypto';
import {
  appendFileSync, existsSync, fsyncSync, mkdirSync, openSync, closeSync,
  readFileSync, rmdirSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalize, canonicalHash, parseIsoInstant, isHex64 } from './canonical.mjs';

export const MAX_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000; // aligned with s1
const PAYLOAD_FIELDS = new Set([
  'approvalId', 'operationType', 'targetHash', 'issuedAt', 'expiresAt', 'nonce',
]);

// Hash binding an approval to one concrete operation descriptor. The
// descriptor is caller-defined (e.g. normalized op + payload digest); any
// change to it changes the hash, so an approval cannot be reused for a
// different operation.
export function operationHash(descriptor) {
  return canonicalHash(descriptor);
}

export function signApproval(payload, privateKey) {
  const errors = validatePayload(payload);
  if (errors.length > 0) throw new TypeError('INVALID_APPROVAL_PAYLOAD:' + errors.join(','));
  const signature = cryptoSign(null, Buffer.from(canonicalize(payload), 'utf8'), privateKey);
  return { alg: 'Ed25519', payload: { ...payload }, signature: signature.toString('base64') };
}

function validatePayload(p) {
  const errors = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['PAYLOAD_NOT_OBJECT'];
  for (const k of Object.keys(p)) if (!PAYLOAD_FIELDS.has(k)) errors.push('UNKNOWN_FIELD:' + k);
  if (typeof p.approvalId !== 'string' || p.approvalId.length === 0) errors.push('APPROVAL_ID_REQUIRED');
  if (typeof p.operationType !== 'string' || p.operationType.length === 0) errors.push('OPERATION_TYPE_REQUIRED');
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

// now: verifier clock (epoch ms or strict ISO). Payload times are claims
// inside the signed record; expiry is judged against `now`, never against
// a time supplied by the requester outside the signature.
export function verifyApproval(record, { publicKey, expectedOperationType, expectedTargetHash, now } = {}) {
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
  if (errors.length === 0 || record.alg === 'Ed25519') {
    try {
      const sig = Buffer.from(String(record.signature ?? ''), 'base64');
      // Reject non-canonical base64 (Buffer.from silently ignores junk).
      if (sig.length !== 64 || sig.toString('base64') !== record.signature) {
        errors.push('SIGNATURE_MALFORMED');
      } else if (!cryptoVerify(null, Buffer.from(canonicalize(record.payload), 'utf8'), publicKey, sig)) {
        errors.push('SIGNATURE_INVALID');
      }
    } catch {
      errors.push('SIGNATURE_INVALID');
    }
  }
  return { ok: errors.length === 0, errors };
}

export function readConsumedLog(logPath) {
  if (!existsSync(logPath)) return [];
  const text = readFileSync(logPath, 'utf8');
  if (text.length === 0) return [];
  if (!text.endsWith('\n')) throw new Error('CONSUMED_LOG_TRUNCATED_LINE');
  return text.slice(0, -1).split('\n').map((line) => {
    const entry = JSON.parse(line); // corrupt log = hard failure, fail closed
    if (!entry || typeof entry.approvalId !== 'string') throw new Error('CONSUMED_LOG_CORRUPT');
    return entry;
  });
}

// Verify + consume exactly once. The check-and-append is serialized with an
// exclusive lock directory so two processes on the same filesystem cannot
// both consume; the log itself is append-only (never rewritten/truncated).
// Multi-host durability is out of scope for this prototype (README).
export function consumeSignedApproval(record, opts = {}) {
  const { logPath, now } = opts;
  if (typeof logPath !== 'string' || logPath.length === 0) {
    return { ok: false, errors: ['LOG_PATH_REQUIRED'] };
  }
  const verdict = verifyApproval(record, opts);
  if (!verdict.ok) return verdict;
  mkdirSync(dirname(logPath), { recursive: true });
  const lockDir = join(dirname(logPath), '.consumed.lock');
  let locked = false;
  for (let i = 0; i < 200 && !locked; i += 1) {
    try { mkdirSync(lockDir); locked = true; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // brief spin; prototype-scale contention only
      const until = Date.now() + 5;
      while (Date.now() < until) { /* spin */ }
    }
  }
  if (!locked) return { ok: false, errors: ['CONSUMED_LOG_LOCK_TIMEOUT'] };
  try {
    const consumed = readConsumedLog(logPath);
    if (consumed.some((e) => e.approvalId === record.payload.approvalId)) {
      return { ok: false, errors: ['ALREADY_CONSUMED'] };
    }
    const nowMs = typeof now === 'number' ? now : parseIsoInstant(now);
    const line = JSON.stringify({
      approvalId: record.payload.approvalId,
      targetHash: record.payload.targetHash,
      consumedAt: new Date(nowMs).toISOString(),
    }) + '\n';
    const fd = openSync(logPath, 'a');
    try {
      appendFileSync(fd, line);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    return { ok: true, errors: [] };
  } finally {
    rmdirSync(lockDir);
  }
}

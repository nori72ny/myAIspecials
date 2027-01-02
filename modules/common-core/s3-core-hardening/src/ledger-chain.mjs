// Append-only capability-ledger hash chain (prototype verifier).
// Each entry: seq + prevHash + entryHash + source{ref,sha256} + validUntil
// + supersedes. Corrections are new entries that supersede earlier ones;
// nothing is edited or deleted. Expired entries are detected and reported
// as inactive (auto-demotion), never silently treated as current.
//
// Honest limit (same shape as s2 finding N-08): rewriting the LAST entry
// and recomputing its hash, or truncating the tail, is only detectable
// against a pinned head hash held elsewhere. The pin is therefore
// REQUIRED (M-2, hardened F-04 ChatGPT v9): verifyChain fails without
// pinnedHeadHash, with no allowUnpinned escape hatch. Wiring must pin
// the head in a reviewed commit / signed manifest, never derive it
// from the chain itself.
import { canonicalHash, sha256Hex, parseIsoInstant, isHex64 } from './canonical.mjs';
import {
  snapshotFrozen, MAX_UNKNOWN_FIELD_ENUM, isBoundedId, reasonKey,
} from '../../s1-core-contract/src/validator.mjs';

export const GENESIS_PREV_HASH = '0'.repeat(64);
const ENTRY_FIELDS = new Set([
  'seq', 'prevHash', 'entryHash', 'recordId', 'recordedAt', 'validUntil',
  'supersedes', 'source', 'record',
]);

export function computeEntryHash(entry) {
  // F-03: snapshot first; a Proxy entry refuses by name.
  let snap;
  try { snap = snapshotFrozen(entry); } catch {
    throw new TypeError('ENTRY_NOT_CANONICALIZABLE');
  }
  const { entryHash, ...rest } = snap;
  return canonicalHash(rest);
}

// Build the next entry on top of `prev` (null for genesis). Prototype
// helper for tests/shadow; real ledger data is not touched by this module.
export function buildEntry(prev, rawFields) {
  let fields;
  try { fields = snapshotFrozen(rawFields); } catch {
    throw new TypeError('ENTRY_NOT_CANONICALIZABLE');
  }
  const entry = {
    seq: prev ? prev.seq + 1 : 0,
    prevHash: prev ? prev.entryHash : GENESIS_PREV_HASH,
    recordId: fields.recordId,
    recordedAt: fields.recordedAt,
    validUntil: fields.validUntil,
    supersedes: fields.supersedes ?? null,
    source: fields.source,
    record: fields.record,
  };
  entry.entryHash = computeEntryHash(entry);
  return entry;
}

export function sourceHash(content) {
  return sha256Hex(content);
}

// entries: array in chain order. opts: {now, sourceContents?: Map ref ->
// string|Buffer, pinnedHeadHash?: hex64}
export function verifyChain(rawEntries, rawOpts = {}) {
  const errors = [];
  const expired = [];
  const superseded = [];
  let rawLength = 0;
  try { rawLength = Array.isArray(rawEntries) ? rawEntries.length : 0; }
  catch { rawLength = 0; } // F-03: revoked Proxy is an empty chain, not a throw
  if (!rawLength) {
    return { ok: false, integrityOk: false, errors: ['EMPTY_CHAIN'], expired, superseded, active: [] };
  }
  // D2/D6: judge a frozen snapshot read once; a getter entry cannot
  // answer seq/recordId/entryHash differently across checks, and a
  // throwing getter refuses instead of escaping as an exception.
  let entries; let opts;
  try {
    entries = snapshotFrozen(rawEntries);
    opts = {
      now: rawOpts.now, sourceContents: rawOpts.sourceContents,
      requireSourceContents: rawOpts.requireSourceContents,
      pinnedHeadHash: rawOpts.pinnedHeadHash,
    };
  } catch {
    return { ok: false, integrityOk: false, errors: ['INPUT_NOT_SNAPSHOTABLE'], expired, superseded, active: [] };
  }
  const nowMs = typeof opts.now === 'number' ? opts.now : parseIsoInstant(opts.now);
  if (!Number.isFinite(nowMs)) errors.push('VERIFIER_NOW_REQUIRED');
  const bySeq = new Map();
  let prev = null;
  entries.forEach((entry, i) => {
    const tag = `seq=${entry?.seq ?? i}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${tag}:ENTRY_NOT_OBJECT`);
      return;
    }
    const entryUnk = Object.keys(entry).filter((k) => !ENTRY_FIELDS.has(k)).sort();
    if (entryUnk.length > MAX_UNKNOWN_FIELD_ENUM) errors.push(`${tag}:TOO_MANY_UNKNOWN_FIELDS`);
    for (const k of entryUnk.slice(0, MAX_UNKNOWN_FIELD_ENUM)) {
      errors.push(`${tag}:UNKNOWN_FIELD:${reasonKey(k)}`);
    }
    if (entry.seq !== i) errors.push(`${tag}:SEQ_NOT_CONSECUTIVE`);
    if (bySeq.has(entry.seq)) errors.push(`${tag}:DUPLICATE_SEQ`);
    bySeq.set(entry.seq, entry);
    const expectedPrev = prev ? prev.entryHash : GENESIS_PREV_HASH;
    if (entry.prevHash !== expectedPrev) errors.push(`${tag}:PREV_HASH_BREAK`);
    if (!isHex64(entry.entryHash)) errors.push(`${tag}:ENTRY_HASH_INVALID`);
    else {
      try {
        if (computeEntryHash(entry) !== entry.entryHash) errors.push(`${tag}:ENTRY_HASH_MISMATCH`);
      } catch { errors.push(`${tag}:ENTRY_NOT_CANONICALIZABLE`); }
    }
    if (!isBoundedId(entry.recordId)) {
      errors.push(`${tag}:RECORD_ID_REQUIRED`);
    }
    const recordedAt = parseIsoInstant(entry.recordedAt);
    if (!Number.isFinite(recordedAt)) errors.push(`${tag}:RECORDED_AT_INVALID`);
    else if (Number.isFinite(nowMs) && recordedAt > nowMs) errors.push(`${tag}:RECORDED_AT_IN_FUTURE`);
    const validUntil = parseIsoInstant(entry.validUntil);
    if (!Number.isFinite(validUntil)) errors.push(`${tag}:VALID_UNTIL_INVALID`);
    else {
      if (Number.isFinite(recordedAt) && validUntil <= recordedAt) {
        errors.push(`${tag}:VALID_UNTIL_MUST_FOLLOW_RECORDED_AT`);
      }
      // Freshness cap aligned with the contract override window (M-2):
      // a year-9999 validUntil must not make an entry immortal.
      if (Number.isFinite(recordedAt) && validUntil - recordedAt > 30 * 24 * 60 * 60 * 1000) {
        errors.push(`${tag}:VALID_UNTIL_EXCEEDS_30D`);
      }
      if (Number.isFinite(nowMs) && validUntil <= nowMs) expired.push(entry.seq);
    }
    if (!entry.source || typeof entry.source !== 'object'
      || typeof entry.source.ref !== 'string' || entry.source.ref.length === 0
      || entry.source.ref.length > 2048
      || !isHex64(entry.source.sha256)) {
      errors.push(`${tag}:SOURCE_INVALID`);
    } else if (opts.sourceContents instanceof Map
        && Map.prototype.has.call(opts.sourceContents, entry.source.ref)) {
      // F-02: prototype call; a replaced has/get must not answer for
      // the real map contents.
      if (sourceHash(Map.prototype.get.call(opts.sourceContents, entry.source.ref)) !== entry.source.sha256) {
        errors.push(`${tag}:SOURCE_HASH_MISMATCH`);
      }
    } else if (opts.requireSourceContents === true) {
      errors.push(`${tag}:SOURCE_CONTENT_UNAVAILABLE`);
    }
    if (!entry.record || typeof entry.record !== 'object' || Array.isArray(entry.record)) {
      errors.push(`${tag}:RECORD_REQUIRED`);
    } else if (entry.record.recordId !== undefined && entry.record.recordId !== entry.recordId) {
      errors.push(`${tag}:RECORD_ID_MISMATCH`);
    }
    if (entry.source && typeof entry.source === 'object'
        && Object.keys(entry.source).some((k) => !['ref', 'sha256'].includes(k))) {
      errors.push(`${tag}:SOURCE_UNKNOWN_FIELD`);
    }
    if (entry.supersedes !== null) {
      const target = bySeq.get(entry.supersedes);
      if (!Number.isInteger(entry.supersedes) || entry.supersedes >= entry.seq || !target) {
        errors.push(`${tag}:SUPERSEDES_INVALID`);
      } else {
        if (target.recordId !== entry.recordId) errors.push(`${tag}:SUPERSEDES_RECORD_MISMATCH`);
        superseded.push(entry.supersedes);
      }
    }
    prev = entry;
  });
  // Two live entries for the same recordId with neither superseding the
  // other is ambiguous: refuse rather than pick one.
  const liveByRecord = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (superseded.includes(entry.seq) || expired.includes(entry.seq)) continue;
    if (liveByRecord.has(entry.recordId)) {
      errors.push(`recordId=${isBoundedId(entry.recordId) ? entry.recordId : '(invalid recordId)'}:MULTIPLE_ACTIVE_ENTRIES`);
    }
    liveByRecord.set(entry.recordId, entry.seq);
  }
  if (opts.pinnedHeadHash === undefined) {
    errors.push('PINNED_HEAD_HASH_REQUIRED'); // F-04: no unpinned mode
  } else if (!isHex64(opts.pinnedHeadHash)) errors.push('PINNED_HEAD_HASH_INVALID');
  else if (entries[entries.length - 1]?.entryHash !== opts.pinnedHeadHash) {
    errors.push('HEAD_HASH_MISMATCH_VS_PIN');
  }
  const integrityOk = errors.length === 0;
  const active = entries
    .filter((e) => e && !superseded.includes(e.seq) && !expired.includes(e.seq))
    .map((e) => e.seq);
  // ok requires integrity AND no expired-but-not-superseded entry still
  // being presented as part of the chain head state: expiry is a detected
  // condition the caller must act on (append a fresh entry), not a pass.
  const expiredActive = expired.filter((seq) => !superseded.includes(seq));
  return {
    ok: integrityOk && expiredActive.length === 0,
    integrityOk,
    errors,
    expired,
    superseded,
    active,
    headHash: entries[entries.length - 1]?.entryHash ?? null,
  };
}

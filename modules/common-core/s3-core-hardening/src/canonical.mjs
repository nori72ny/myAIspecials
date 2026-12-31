// Deterministic canonical JSON (strict subset, dependency-free).
// Intent: stable bytes for hashing/signing. This is NOT a full RFC 8785
// implementation: it rejects values whose canonical form is ambiguous here
// (non-finite numbers, unsafe integers, undefined, bigint, functions,
// symbols, class instances, circular refs) instead of guessing.
// Object keys are sorted by UTF-16 code unit; strings use JSON escaping.
export function canonicalize(value) {
  const seen = new Set();
  // Work/output budget (Claude v10 D-3/D-6 class): a shared-subobject
  // DAG expands exponentially under naive canonicalization, and a
  // huge string/array hashes at attacker-chosen size. Bound nodes,
  // string length and total output; refusal is named, never partial.
  let nodes = 0; let chars = 0;
  const enc = (v, depth = 0) => {
    nodes += 1;
    if (nodes > 200000) throw new TypeError('INPUT_TOO_LARGE');
    if (typeof v === 'string') {
      chars += v.length;
      if (v.length > 16384 || chars > 1000000) throw new TypeError('INPUT_TOO_LARGE');
    }
    // F-8: same depth ceiling as S1 snapshotFrozen; a RangeError
    // must never escape a judgement entry point.
    if (depth > 64) throw new TypeError('INPUT_TOO_DEEP');
    if (v === null) return 'null';
    if (v === true) return 'true';
    if (v === false) return 'false';
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new TypeError('NON_FINITE_NUMBER');
      if (Number.isInteger(v) && !Number.isSafeInteger(v)) throw new TypeError('UNSAFE_INTEGER');
      if (Object.is(v, -0)) return '0';
      return JSON.stringify(v);
    }
    if (typeof v === 'string') return JSON.stringify(v);
    if (Array.isArray(v)) {
      nodes += v.length; // holes count (D-6)
      if (nodes > 200000) throw new TypeError('INPUT_TOO_LARGE');
      if (seen.has(v)) throw new TypeError('CIRCULAR');
      seen.add(v);
      // F-02 (ChatGPT v9): index-read; a replaced map/iterator on the
      // array must not present different elements to the hash.
      const parts = [];
      for (let i = 0; i < v.length; i++) parts.push(enc(v[i], depth + 1));
      const out = '[' + parts.join(',') + ']';
      seen.delete(v);
      return out;
    }
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError('NON_PLAIN_OBJECT');
      if (seen.has(v)) throw new TypeError('CIRCULAR');
      seen.add(v);
      const keys = Object.keys(v).sort();
      if (keys.length > 10000 || keys.some((k) => k.length > 256)) {
        throw new TypeError('INPUT_TOO_LARGE');
      }
      const out = '{' + keys.map((k) => JSON.stringify(k) + ':' + enc(v[k], depth + 1)).join(',') + '}';
      seen.delete(v);
      return out;
    }
    throw new TypeError('UNSUPPORTED_TYPE:' + typeof v);
  };
  // F-03: Proxy traps surface as one named refusal, never the trap's
  // own exception.
  try { return enc(value); } catch (e) {
    const named = ['INPUT_TOO_DEEP', 'INPUT_TOO_LARGE', 'NON_FINITE_NUMBER',
      'UNSAFE_INTEGER', 'CIRCULAR', 'NON_PLAIN_OBJECT'];
    if (e instanceof TypeError
        && (named.includes(e.message) || e.message.startsWith('UNSUPPORTED_TYPE:'))) throw e;
    throw new TypeError('INPUT_NOT_CANONICALIZABLE');
  }
}

import { createHash } from 'node:crypto';
export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}
export function canonicalHash(value) {
  return sha256Hex(canonicalize(value));
}

// Strict ISO-8601 instant: single implementation in S1, re-exported
// here so S1/S3 can never diverge on seconds/fractional/offset rules
// again (D6). Seconds required, fractional 1-3 digits, TZ required.
export { parseIsoInstant } from '../../s1-core-contract/src/validator.mjs';
export const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

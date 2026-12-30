// Deterministic canonical JSON (strict subset, dependency-free).
// Intent: stable bytes for hashing/signing. This is NOT a full RFC 8785
// implementation: it rejects values whose canonical form is ambiguous here
// (non-finite numbers, unsafe integers, undefined, bigint, functions,
// symbols, class instances, circular refs) instead of guessing.
// Object keys are sorted by UTF-16 code unit; strings use JSON escaping.
export function canonicalize(value) {
  const seen = new Set();
  const enc = (v) => {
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
      if (seen.has(v)) throw new TypeError('CIRCULAR');
      seen.add(v);
      const out = '[' + v.map(enc).join(',') + ']';
      seen.delete(v);
      return out;
    }
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError('NON_PLAIN_OBJECT');
      if (seen.has(v)) throw new TypeError('CIRCULAR');
      seen.add(v);
      const keys = Object.keys(v).sort();
      const out = '{' + keys.map((k) => JSON.stringify(k) + ':' + enc(v[k])).join(',') + '}';
      seen.delete(v);
      return out;
    }
    throw new TypeError('UNSUPPORTED_TYPE:' + typeof v);
  };
  return enc(value);
}

import { createHash } from 'node:crypto';
export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}
export function canonicalHash(value) {
  return sha256Hex(canonicalize(value));
}

// Strict ISO-8601 instant with timezone; rejects rollover dates (2026-02-30),
// TZ-less strings and non-ISO strings. Returns epoch ms or NaN.
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;
export function parseIsoInstant(value) {
  if (typeof value !== 'string') return NaN;
  const m = ISO_RE.exec(value);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s] = m;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return NaN;
  // Round-trip the calendar fields in UTC after applying the offset, to
  // catch dates Date.parse would silently roll over.
  const offsetMin = m[8] === 'Z' ? 0
    : (m[8][0] === '-' ? -1 : 1) * (Number(m[8].slice(1, 3)) * 60 + Number(m[8].slice(4, 6)));
  if (Math.abs(offsetMin) > 14 * 60) return NaN;
  const local = new Date(ms + offsetMin * 60000);
  if (local.getUTCFullYear() !== Number(y) || local.getUTCMonth() + 1 !== Number(mo)
    || local.getUTCDate() !== Number(d) || local.getUTCHours() !== Number(h)
    || local.getUTCMinutes() !== Number(mi) || local.getUTCSeconds() !== Number(s)) return NaN;
  return ms;
}
export const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

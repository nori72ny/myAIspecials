// D-06 (Perplexity v29): structural form detection, shared by
// check-form-parity and check-test-output-logs. The v29 form was
// judged by a substring scan (text.includes('expiresAtRedacted')):
// a real-form ledger merely mentioning that word in notes read as
// "masked", a mixed ledger (expiresAt AND expiresAtRedacted) read
// as masked with exit 0, and a missing ledger read as
// form=unknown with exit 0. Form is now decided from parsed
// structure only: masked requires the -masked-public version
// suffix, at least one expiresAtRedacted===true and zero
// expiresAt; real requires no masked suffix and zero redacted
// markers. Anything else is not ok and callers must fail closed.
// D-03 (Perplexity v29): also returns a canonical sourceRefsDigest
// (sha256 over recordId/file/locator tuples, sorted) so a
// sourceRef change is detectable from the parity output alone;
// the ledger data itself stays excluded from the shared digest.
import { createHash } from 'node:crypto';

export const detectForm = (ledgerText) => {
  let ledger;
  try { ledger = JSON.parse(ledgerText); } catch {
    return { ok: false, form: 'unknown', reason: 'ledger-unparseable' };
  }
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)
      || !Array.isArray(ledger.records) || ledger.records.length === 0
      || typeof ledger.ledgerVersion !== 'string') {
    return { ok: false, form: 'unknown', reason: 'ledger-shape' };
  }
  let redacted = 0; let expires = 0;
  const tuples = [];
  const seenIds = new Set();
  for (const r of ledger.records) {
    if (!r || typeof r !== 'object' || Array.isArray(r)
        || typeof r.recordId !== 'string' || !r.recordId
        || seenIds.has(r.recordId)) {
      return { ok: false, form: 'unknown', reason: 'record-shape' };
    }
    seenIds.add(r.recordId);
    if (r.expiresAtRedacted !== undefined) {
      if (r.expiresAtRedacted !== true) {
        return { ok: false, form: 'unknown', reason: 'redacted-not-true' };
      }
      redacted += 1;
    }
    if (r.expiresAt !== undefined) expires += 1;
    if (!Array.isArray(r.sourceRefs) || r.sourceRefs.length === 0) {
      return { ok: false, form: 'unknown', reason: 'sourceRefs-missing' };
    }
    for (const s of r.sourceRefs) {
      if (!s || typeof s.file !== 'string' || !s.file
          || typeof s.locator !== 'string' || !s.locator) {
        return { ok: false, form: 'unknown', reason: 'sourceRefs-shape' };
      }
      tuples.push(`${r.recordId}\0${s.file}\0${s.locator}`);
    }
  }
  if (new Set(tuples).size !== tuples.length) {
    return { ok: false, form: 'unknown', reason: 'sourceRefs-duplicate' };
  }
  const h = createHash('sha256');
  for (const t of [...tuples].sort()) { h.update(t); h.update('\0'); }
  const sourceRefsDigest = h.digest('hex');
  const maskedSuffix = ledger.ledgerVersion.endsWith('-masked-public');
  // Single load-bearing guard: a mixed ledger (redacted markers
  // AND expiresAt values) matches neither form below and falls
  // through to the unknown/mixed refusal. (An earlier redundant
  // mixed early-return made the mutation guard unkillable.)
  if (maskedSuffix && redacted > 0 && expires === 0) {
    return { ok: true, form: 'masked', redacted, expires,
      sourceRefsDigest, sourceRefCount: tuples.length };
  }
  if (!maskedSuffix && redacted === 0) {
    return { ok: true, form: 'real', redacted, expires,
      sourceRefsDigest, sourceRefCount: tuples.length };
  }
  return { ok: false, form: redacted > 0 && expires > 0 ? 'mixed' : 'unknown',
    reason: redacted > 0 && expires > 0 ? 'expiresAt-and-redacted'
      : maskedSuffix ? 'masked-suffix-without-redacted'
      : 'redacted-without-masked-suffix',
    redacted, expires, sourceRefsDigest, sourceRefCount: tuples.length };
};

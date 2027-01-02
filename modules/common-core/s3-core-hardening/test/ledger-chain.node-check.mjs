// Ledger hash-chain prototype tests. Synthetic entries only; the real
// capability ledger data is not read or modified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEntry, verifyChain, computeEntryHash, sourceHash, GENESIS_PREV_HASH,
} from '../src/ledger-chain.mjs';

const NOW = '2026-12-30T12:00:00+09:00';
const srcA = 'source document A contents';
const srcB = 'source document B contents';
function chain() {
  const e0 = buildEntry(null, {
    recordId: 'origin.agent', recordedAt: '2026-12-29T10:00:00+09:00',
    validUntil: '2027-01-28T10:00:00+09:00',
    source: { ref: 'doc-a', sha256: sourceHash(srcA) },
    record: { measuredValue: 0, evidenceStage: 'UNVERIFIED' },
  });
  const e1 = buildEntry(e0, {
    recordId: 'sola.search', recordedAt: '2026-12-29T11:00:00+09:00',
    validUntil: '2027-01-28T11:00:00+09:00',
    source: { ref: 'doc-b', sha256: sourceHash(srcB) },
    record: { measuredValue: 3, evidenceStage: 'TEST-COVERED' },
  });
  const e2 = buildEntry(e1, {
    recordId: 'origin.agent', recordedAt: '2026-12-30T10:00:00+09:00',
    validUntil: '2027-01-29T10:00:00+09:00', supersedes: 0,
    source: { ref: 'doc-a', sha256: sourceHash(srcA) },
    record: { measuredValue: 1, evidenceStage: 'TEST-COVERED' },
  });
  return [e0, e1, e2];
}
const sources = new Map([['doc-a', srcA], ['doc-b', srcB]]);

test('valid chain verifies; superseded entry is inactive, head is pinnable', () => {
  const entries = chain();
  assert.equal(entries[0].prevHash, GENESIS_PREV_HASH);
  const v = verifyChain(entries, { now: NOW, sourceContents: sources, pinnedHeadHash: entries[2].entryHash });
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.deepEqual(v.superseded, [0]);
  assert.deepEqual(v.active, [1, 2]);
});

test('rewriting a non-last entry is detected (hash mismatch)', () => {
  const entries = chain();
  entries[0] = { ...entries[0], record: { measuredValue: 99, evidenceStage: 'INDEPENDENTLY-PASSED' } };
  const v = verifyChain(entries, { now: NOW, sourceContents: sources });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('ENTRY_HASH_MISMATCH')));
});

test('rewriting + recomputing hash breaks the next prevHash link', () => {
  const entries = chain();
  const forged = { ...entries[0], record: { measuredValue: 99, evidenceStage: 'UNVERIFIED' } };
  forged.entryHash = computeEntryHash(forged);
  entries[0] = forged;
  const v = verifyChain(entries, { now: NOW, sourceContents: sources });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('PREV_HASH_BREAK')));
});

test('rewriting the LAST entry is detected only against a pinned head (honest limit)', () => {
  const entries = chain();
  const pinned = entries[2].entryHash;
  const forged = { ...entries[2], record: { measuredValue: 99, evidenceStage: 'UNVERIFIED' } };
  forged.entryHash = computeEntryHash(forged);
  entries[2] = forged;
  // Without a pin this is undetectable from the chain alone — asserted so
  // the limitation is explicit, not hidden.
  // F-04 (ChatGPT v9): no unpinned mode; allowUnpinned is not an escape.
  assert.equal(verifyChain(entries, { now: NOW, sourceContents: sources, allowUnpinned: true }).ok, false);
  assert.ok(verifyChain(entries, { now: NOW, sourceContents: sources }).errors.includes('PINNED_HEAD_HASH_REQUIRED'));
  const v = verifyChain(entries, { now: NOW, sourceContents: sources, pinnedHeadHash: pinned });
  assert.equal(v.ok, false);
  assert.ok(v.errors.includes('HEAD_HASH_MISMATCH_VS_PIN'));
});

test('source content mismatch and missing source (when required) are detected', () => {
  const entries = chain();
  const bad = new Map([['doc-a', 'tampered source'], ['doc-b', srcB]]);
  const v = verifyChain(entries, { now: NOW, sourceContents: bad });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('SOURCE_HASH_MISMATCH')));
  const missing = verifyChain(entries, { now: NOW, requireSourceContents: true });
  assert.ok(missing.errors.some((e) => e.includes('SOURCE_CONTENT_UNAVAILABLE')));
});

test('expired entries are detected and inactive; superseding fresh entry restores ok', () => {
  const entries = chain();
  // At 2027-01-28T10:30 the seq0 entry is expired but superseded by seq2;
  // seq1 is still valid. Chain remains ok.
  let v = verifyChain(entries, { now: '2027-01-28T10:30:00+09:00', sourceContents: sources, pinnedHeadHash: entries[2].entryHash });
  assert.deepEqual(v.expired, [0]);
  assert.equal(v.ok, true);
  // Later, seq1 also expires with no successor: detected, not ok, inactive.
  v = verifyChain(entries, { now: '2027-01-28T12:00:00+09:00', sourceContents: sources, pinnedHeadHash: entries[2].entryHash });
  assert.deepEqual(v.expired, [0, 1]);
  assert.equal(v.ok, false);
  assert.equal(v.integrityOk, true); // expiry is freshness, not tampering
  assert.deepEqual(v.active, [2]);
});

test('structural attacks: seq gaps, deletion, bad supersedes, duplicate active', () => {
  const entries = chain();
  // Deleting the middle entry breaks seq + prevHash.
  let v = verifyChain([entries[0], entries[2]], { now: NOW, sourceContents: sources });
  assert.equal(v.ok, false);
  // Superseding a future/nonexistent or different-record entry.
  const badSup = buildEntry(entries[2], {
    recordId: 'sola.search', recordedAt: NOW, validUntil: '2027-01-29T00:00:00+09:00',
    supersedes: 2, source: { ref: 'doc-b', sha256: sourceHash(srcB) }, record: {},
  });
  v = verifyChain([...entries, badSup], { now: NOW, sourceContents: sources });
  assert.ok(v.errors.some((e) => e.includes('SUPERSEDES_RECORD_MISMATCH')));
  // Two active entries for one record without supersedes: ambiguous, refuse.
  const dup = buildEntry(entries[2], {
    recordId: 'sola.search', recordedAt: NOW, validUntil: '2027-01-29T00:00:00+09:00',
    source: { ref: 'doc-b', sha256: sourceHash(srcB) }, record: { measuredValue: 4 },
  });
  v = verifyChain([...entries, dup], { now: NOW, sourceContents: sources });
  assert.ok(v.errors.some((e) => e.includes('MULTIPLE_ACTIVE_ENTRIES')));
  assert.equal(verifyChain([], { now: NOW }).ok, false);
  assert.equal(verifyChain(entries, {}).ok, false); // verifier clock required
});

test('regression M-2: pin required, truncation/inner-id/immortal expiry rejected', () => {
  const entries = chain();
  const pinned = entries[2].entryHash;
  // Tail truncation is detected against the pin.
  const truncated = verifyChain(entries.slice(0, 2), { now: NOW, sourceContents: sources, pinnedHeadHash: pinned });
  assert.equal(truncated.ok, false);
  assert.ok(truncated.errors.includes('HEAD_HASH_MISMATCH_VS_PIN'));
  // Inner recordId must match the entry recordId.
  const mismatch = buildEntry(entries[2], {
    recordId: 'sola.search', recordedAt: NOW, validUntil: '2027-01-29T00:00:00+09:00',
    supersedes: 1, source: { ref: 'doc-b', sha256: sourceHash(srcB) },
    record: { recordId: 'origin.agent', measuredValue: 4 },
  });
  const v1 = verifyChain([...entries, mismatch], { now: NOW, sourceContents: sources, pinnedHeadHash: mismatch.entryHash });
  assert.ok(v1.errors.some((e) => e.includes('RECORD_ID_MISMATCH')));
  // validUntil in year 9999 is not immortal evidence.
  const immortal = buildEntry(entries[2], {
    recordId: 'sola.search', recordedAt: NOW, validUntil: '9999-01-01T00:00:00Z',
    supersedes: 1, source: { ref: 'doc-b', sha256: sourceHash(srcB) }, record: { measuredValue: 4 },
  });
  const v2 = verifyChain([...entries, immortal], { now: NOW, sourceContents: sources, pinnedHeadHash: immortal.entryHash });
  assert.ok(v2.errors.some((e) => e.includes('VALID_UNTIL_EXCEEDS_30D')));
});

test('regression H-5: seq gap with recomputed hash is rejected by seq rule', () => {
  const entries = chain();
  const gap = buildEntry(entries[0], {
    recordId: 'sola.search', recordedAt: NOW, validUntil: '2027-01-29T00:00:00+09:00',
    supersedes: 1, source: { ref: 'doc-b', sha256: sourceHash(srcB) }, record: { measuredValue: 4 },
  });
  gap.seq = 5;
  gap.entryHash = computeEntryHash(gap);
  const v = verifyChain([entries[0], gap], { now: NOW, sourceContents: sources, pinnedHeadHash: gap.entryHash });
  assert.ok(v.errors.some((e) => e.includes('SEQ_NOT_CONSECUTIVE')));
});

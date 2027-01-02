// Perplexity v9 (PR #17) regressions, INTEGRATED with ChatGPT v9
// (F-01..F-04/F-07) and Claude v9 (F-1..F-11) on 2026-12-31:
// H-1 unbounded operation array, M-1 composite-step secret-flag
// omission, M-2 payloadDigest-absent mismatch, M-3 runner minimum
// counts, plus L-1..L-3 (comment/count consistency, payloadType+
// nonce required, test-count provenance). Reason codes are the
// unified integrated names (TOO_MANY_OPERATIONS / TOO_MANY_STEPS,
// single-source MAX_OPERATIONS=64 in the S1 validator); the
// isolated Perplexity names TOO_MANY_OPERATIONS /
// TOO_MANY_STEPS do not exist in this tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideRouting, validateApproval } from '../../s1-core-contract/src/validator.mjs';
import {
  decideNormalizedOps, decideOps, decideRequest, normalizeOps, operationDigest,
  MAX_OPERATIONS, MAX_OP_STRING_LENGTH,
} from '../src/normalize-decide.mjs';

const NOW = Date.parse('2026-12-31T00:00:00Z');
const HASH = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);
const localOp = (id) => ({
  id, type: 'local-read', destination: 'local', dataClass: 'L0',
  containsSecretValue: false, costUsd: 0, irreversible: false,
});
const localRouting = (over = {}) => ({
  requestId: 'r1', artifactKind: 'execution', dataClass: 'L0', costUsd: 0,
  irreversible: false, containsSecretValue: false, destination: 'local', ...over,
});

test('H-1: over-limit operation arrays deny by name without echoing ops', () => {
  const huge = new Array(1_000_000); // length only; elements never touched
  for (const input of [huge, { ops: huge }, { steps: huge }]) {
    const d = decideOps(input, { now: NOW });
    assert.equal(d.decision, 'deny');
    // Integrated echo: one UNKNOWN marker op, never the caller's ops.
    assert.equal(d.ops.length, 1);
    assert.deepEqual(d.ops[0].unknownFields, ['<too-many-operations>']);
    assert.ok(d.reasons.some((r) => r.rule === 'TOO_MANY_OPERATIONS'));
  }
  const dn = decideNormalizedOps(huge, { now: NOW });
  assert.equal(dn.decision, 'deny');
  assert.ok(dn.reasons.some((r) => r.rule === 'TOO_MANY_OPERATIONS'));
  const joint = decideRequest(
    { ops: huge, routingInput: localRouting() }, { now: NOW });
  assert.equal(joint.decision, 'deny');
  assert.equal(joint.gate.decision, 'deny');
});

test('H-1: exactly MAX_OPERATIONS valid ops still allow; MAX+1 denies', () => {
  const atLimit = Array.from({ length: MAX_OPERATIONS }, (_, i) => localOp(`op-${i}`));
  assert.equal(decideOps(atLimit, { now: NOW }).decision, 'allow');
  const over = [...atLimit, localOp('op-over')];
  const d = decideOps(over, { now: NOW });
  assert.equal(d.decision, 'deny');
  assert.ok(d.reasons.some((r) => r.rule === 'TOO_MANY_OPERATIONS'));
});

test('H-1: normalizeOps marks over-limit; overlong id/endpoint deny', () => {
  const n = normalizeOps(new Array(MAX_OPERATIONS + 1));
  assert.equal(n.length, 1);
  assert.deepEqual(n[0].unknownFields, ['<too-many-operations>']);
  const longId = { ...localOp('x'.repeat(MAX_OP_STRING_LENGTH + 1)) };
  assert.equal(decideOps([longId], { now: NOW }).decision, 'deny');
  const longEndpoint = {
    id: 'e', type: 'external-send', destination: 'external', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true,
    payloadDigest: HASH, endpoint: `https://endpoint.example.com/${'x'.repeat(MAX_OP_STRING_LENGTH)}`,
  };
  const d = decideOps([longEndpoint], { now: NOW });
  assert.equal(d.decision, 'deny');
  assert.ok(d.reasons.some((r) => r.rule === 'ENDPOINT_REQUIRED'));
});

test('H-1: composite step count over the routing limit blocks by name', () => {
  const steps = Array.from({ length: 1001 }, (_, i) => ({
    stepId: `s${i}`, artifactKind: 'execution', irreversible: false,
    costUsd: 0, containsSecretValue: false,
  }));
  const d = decideRouting({
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L0', costUsd: 0, irreversible: false, containsSecretValue: false, steps,
  }, { now: NOW, describeOperation: () => ({ operationType: 'local-read', targetHash: HASH }) });
  assert.equal(d.status, 'blocked');
  assert.ok(d.shareErrors.includes('TOO_MANY_STEPS'));
});

test('M-1: every composite step must declare containsSecretValue', () => {
  const opts = {
    now: NOW,
    describeOperation: () => ({ operationType: 'local-read', targetHash: HASH }),
  };
  const comp = (step, topOver = {}) => decideRouting({
    requestId: 'r', artifactKind: 'composite', finalArtifactKind: 'execution',
    dataClass: 'L0', costUsd: 0, irreversible: false, containsSecretValue: false,
    steps: [step], ...topOver,
  }, opts);
  const bare = { stepId: 's1', artifactKind: 'execution', irreversible: false, costUsd: 0 };
  // No destination, local destination, and L1: all blocked by name.
  for (const step of [bare, { ...bare, destination: 'local' }, { ...bare, dataClass: 'L1' }]) {
    const d = comp(step);
    assert.equal(d.status, 'blocked', JSON.stringify(step));
    assert.ok(d.shareErrors.includes('s1:SECRET_FLAG_REQUIRED'), JSON.stringify(d.shareErrors));
  }
  // Top-level omission on a composite coordinator blocks too.
  const top = comp({ ...bare, containsSecretValue: false }, { containsSecretValue: undefined });
  assert.equal(top.status, 'blocked');
  assert.ok(top.shareErrors.includes('SECRET_FLAG_REQUIRED'));
  // Declared false routes; declared true blocks.
  assert.equal(comp({ ...bare, containsSecretValue: false }).status, 'routed');
  assert.equal(comp({ ...bare, containsSecretValue: true }).status, 'blocked');
});

test('M-2: local payloadHash without gate payloadDigest is a mismatch, not an allow', () => {
  const absent = decideRequest(
    { ops: [localOp('r1')], routingInput: localRouting({ payloadHash: HASH }) }, { now: NOW });
  assert.equal(absent.decision, 'deny');
  assert.ok(absent.premiseErrors.includes('GATE_ROUTING_PAYLOAD_HASH_MISMATCH'));
  // Both present but naming different content: mismatch.
  const differing = decideRequest(
    { ops: [{ ...localOp('r1'), payloadDigest: HASH }],
      routingInput: localRouting({ payloadHash: HASH2 }) }, { now: NOW });
  assert.equal(differing.decision, 'deny');
  assert.ok(differing.premiseErrors.includes('GATE_ROUTING_PAYLOAD_HASH_MISMATCH'));
  // Hash naming the digest, or the targetHash computed over it: allow.
  const byDigest = decideRequest(
    { ops: [{ ...localOp('r1'), payloadDigest: HASH }],
      routingInput: localRouting({ payloadHash: HASH }) }, { now: NOW });
  assert.equal(byDigest.decision, 'allow', JSON.stringify(byDigest.premiseErrors));
  const targetOp = { ...localOp('r1'), payloadDigest: HASH };
  targetOp.targetHash = operationDigest(targetOp);
  const byTarget = decideRequest(
    { ops: [targetOp],
      routingInput: localRouting({ payloadHash: targetOp.targetHash }) }, { now: NOW });
  assert.equal(byTarget.decision, 'allow', JSON.stringify(byTarget.premiseErrors));
  // Neither side declares a digest/hash: prior local semantics stand.
  const neither = decideRequest(
    { ops: [localOp('r1')], routingInput: localRouting() }, { now: NOW });
  assert.equal(neither.decision, 'allow');
});

test('M-2: peer payload binding applies when destination is omitted', () => {
  const peerOp = {
    id: 'r1', type: 'peer-share', destination: 'peer', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false, payloadDigest: HASH,
  };
  const routing = (over = {}) => ({
    requestId: 'r1', artifactKind: 'execution', dataClass: 'L0', costUsd: 0,
    irreversible: false, containsSecretValue: false, ...over,
  });
  const omittedNoHash = decideRequest({ ops: [peerOp], routingInput: routing() }, { now: NOW });
  assert.equal(omittedNoHash.decision, 'deny');
  assert.ok(omittedNoHash.premiseErrors.includes('GATE_ROUTING_PAYLOAD_HASH_MISMATCH'));
  const omittedWithHash = decideRequest(
    { ops: [peerOp], routingInput: routing({ payloadHash: HASH }) }, { now: NOW });
  assert.equal(omittedWithHash.decision, 'allow', JSON.stringify(omittedWithHash.premiseErrors));
  // Gate digest absent, routing hash present: deny by name on both sides.
  const noDigest = decideRequest(
    { ops: [{ ...peerOp, payloadDigest: undefined }],
      routingInput: routing({ destination: 'peer', payloadHash: HASH }) }, { now: NOW });
  assert.equal(noDigest.decision, 'deny');
  assert.ok(noDigest.premiseErrors.includes('GATE_ROUTING_PAYLOAD_HASH_MISMATCH'));
  assert.ok(noDigest.gate.reasons.some((r) => r.rule === 'PAYLOAD_DIGEST_REQUIRED'));
});

test('M-2: external send with absent payloadDigest is named in premise errors', () => {
  const op = {
    id: 'r1', type: 'external-send', destination: 'external', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true,
    endpoint: 'https://endpoint.example.com/send', targetHash: HASH,
  };
  const d = decideRequest({
    ops: [op],
    routingInput: localRouting({
      destination: 'external', sanitized: true, payloadHash: HASH,
      endpoint: 'https://endpoint.example.com/send',
    }),
  }, { now: NOW });
  assert.equal(d.decision, 'deny');
  assert.ok(d.premiseErrors.includes('GATE_ROUTING_PAYLOAD_DIGEST_REQUIRED'),
    JSON.stringify(d.premiseErrors));
});

test('M-3: runner minimum counts equal the v9 actual counts', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const runner = readFileSync(join(here, '..', '..', '..', '..', 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = Object.fromEntries(
    [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)]
      .map((m) => [m[1], Number(m[2])]));
  // Actual counts measured 2026-12-31 on the integrated tree (257 total
  // after v12 +4, v13 +6, v14 +7, v15 +8 and v16 +8; runner table, L-3).
  // Raise a minimum in the same change that adds tests; never lower one.
  assert.deepEqual(mins, {
    's1-core-contract/test/core-contract.node-check.mjs': 68,
    's2-capability-ledger/test/capability-ledger.node-check.mjs': 24,
    's3-core-hardening/test/approval-signature.node-check.mjs': 21,
    's3-core-hardening/test/chatgpt-v9-regression.node-check.mjs': 12,
    's3-core-hardening/test/claude-v8-regression.node-check.mjs': 12,
    's3-core-hardening/test/claude-v9-regression.node-check.mjs': 8,
    's3-core-hardening/test/claude-v10-regression.node-check.mjs': 14,
    's3-core-hardening/test/cross-product-differential.node-check.mjs': 7,
    's3-core-hardening/test/inspection-gaps.node-check.mjs': 6,
    's3-core-hardening/test/ledger-chain.node-check.mjs': 9,
    's3-core-hardening/test/perplexity-v8-regressions.node-check.mjs': 7,
    's3-core-hardening/test/perplexity-v9-regressions.node-check.mjs': 12,
    's3-core-hardening/test/property.node-check.mjs': 13,
    's3-core-hardening/test/gate-v11.node-check.mjs': 4,
    's3-core-hardening/test/v11-regressions.node-check.mjs': 7,
    's3-core-hardening/test/perplexity-v12-regressions.node-check.mjs': 4,
    's3-core-hardening/test/perplexity-v13-regressions.node-check.mjs': 6,
    's3-core-hardening/test/perplexity-v14-regressions.node-check.mjs': 7,
    's3-core-hardening/test/perplexity-v15-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v16-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v17-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v18-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v19-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v20-regressions.node-check.mjs': 10,
    's3-core-hardening/test/perplexity-v21-regressions.node-check.mjs': 10,
    's3-core-hardening/test/perplexity-v23-regressions.node-check.mjs': 10,
    's3-core-hardening/test/holdout-20270101-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v24-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v25-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v26-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v27-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v28-regressions.node-check.mjs': 8,
    's3-core-hardening/test/perplexity-v29-regressions.node-check.mjs': 8,
  });
});

test('L-2: payloadType and nonce are required approval fields in S1', () => {
  const card = {
    approvalId: 'appr-1', operationType: 'data-delete', operationCount: 1,
    payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
    targetHash: HASH, issuedAt: '2026-12-30T23:00:00Z',
    expiresAt: '2026-12-31T10:00:00Z', consumedAt: null,
    costUsd: 0, status: 'approved',
  };
  const opts = { now: NOW, expectedOperationType: 'data-delete', expectedTargetHash: HASH, expectedAudience: 'ORIGIN' };
  assert.equal(validateApproval(card, opts).ok, true);
  const noType = { ...card }; delete noType.payloadType;
  const v1 = validateApproval(noType, opts);
  assert.equal(v1.ok, false);
  assert.ok(v1.errors.includes('UNKNOWN_PAYLOAD_TYPE'));
  const noNonce = { ...card }; delete noNonce.nonce;
  const v2 = validateApproval(noNonce, opts);
  assert.equal(v2.ok, false);
  assert.ok(v2.errors.includes('NONCE_TOO_SHORT'));
});

test('L-1/L-3: README test count and runner provenance agree with actuals', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const readme = readFileSync(join(here, '..', '..', 'README.md'), 'utf8');
  assert.ok(readme.includes('367件'), 'common-core README must state the integrated count');
  assert.ok(readme.includes('期待ファイル33件'), 'common-core README must state the file count');
  const runner = readFileSync(join(here, '..', '..', '..', '..', 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  // Provenance: 167+12+8+12+14+4+7=224, +v12 4=228, +v13 6=234, +v14 7=241, +v15 8=249, +v16 8=257.
  for (const frag of ['167', 'ChatGPT v9 +12', 'Claude v9 +8', 'Perplexity v9 + L-1..L-3 +12', 'Claude v10 +14', 'Claude v11 patch +4', 'v11 regressions +7', '= 224', 'Perplexity v13 F-1..F-7 +6', '= 234', 'Perplexity v14 D-1..D-7 +7', '= 241', 'Perplexity v15 D-1..D-10 +8', '= 249', 'Perplexity v16 C-1/D-A..D-E +8', '= 257', 'Perplexity v17 D-1..D-7 +8', '= 265', 'Perplexity v18 E-1..E-8 +8', '= 273', 'Perplexity v19 D-1..D-4 +8', '= 281', 'Perplexity v20 D-1..D-6 +10', '= 291', 'Perplexity v21 D-1..D-6 +10', '= 301', 'holdout 2027-01-01 H-1..H-8 +8', '= 309', 'Perplexity v23 D-1..D-5 +10', '= 319', 'Perplexity v24 major-1 +8', '= 327', 'Perplexity v25 major-1 +8', '= 335', 'Perplexity v26 D-1..D-7 +8', '= 343', 'Perplexity v27 D-1..D-7 +8', '= 351', 'Perplexity v28 D1..D4 +8', '= 359', 'Perplexity v29 D-01..D-07 +8', '= 367']) {
    assert.ok(runner.includes(frag), `runner provenance missing: ${frag}`);
  }
});

test('L-1: no stale isolated reason-code names in integrated sources', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of [
    join(here, '..', 'src', 'normalize-decide.mjs'),
    join(here, '..', '..', 's1-core-contract', 'src', 'validator.mjs'),
  ]) {
    const srcText = readFileSync(rel, 'utf8');
    assert.ok(!srcText.includes('OPERATION_LIMIT_EXCEEDED'), rel);
    assert.ok(!srcText.includes('STEP_LIMIT_EXCEEDED'), rel);
    assert.ok(!srcText.includes('allowUnpinned: true') && !/allowUnpinned.*exception/.test(srcText), rel);
  }
});

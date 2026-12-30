// Property-based tests with a self-contained seeded PRNG (no fast-check,
// dependency zero). Fixed seed => failures reproduce exactly; the seed and
// case counts are printed so the run is auditable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideOps, normalizeOps, OP_TYPES, DESTINATIONS, DATA_CLASSES }
  from '../src/normalize-decide.mjs';

const SEED = 20261230;
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const maybe = (p, v) => (rand() < p ? v : undefined);
const NOW = '2026-12-30T12:00:00+09:00';
const HASH = 'a'.repeat(64);

let idCounter = 0;
function randomOp() {
  // ~35% clean allowable ops so allow-states are actually exercised
  // (otherwise monotonicity/order tests would be near-trivially all-deny).
  if (rand() < 0.35) {
    return {
      id: 'op-' + (idCounter += 1),
      type: pick(['local-read', 'local-write', 'peer-share']),
      destination: pick(['local', 'peer']),
      dataClass: pick(['L0', 'L1']),
      containsSecretValue: false, costUsd: 0, irreversible: false,
    };
  }
  const op = {
    id: 'op-' + (idCounter += 1),
    type: pick([...OP_TYPES, 'UNKNOWN', 'bogus-type', undefined]),
    destination: pick([...DESTINATIONS, 'UNKNOWN', 'moon', undefined]),
    dataClass: pick([...DATA_CLASSES, 'UNKNOWN', 'L9', undefined]),
    containsSecretValue: pick([false, false, false, true, undefined, 'no']),
    costUsd: pick([0, 0, 0, null, 1, -1, 0.01, undefined, NaN]),
    irreversible: pick([false, false, true, undefined]),
    sanitized: pick([true, false, undefined]),
    itemConsent: pick([true, false, undefined]),
    normalized: pick([true, false, undefined]),
    containsFreeText: pick([false, true, undefined]),
    zdr: pick([true, false, undefined]),
    targetHash: pick([HASH, undefined, 'not-a-hash']),
    approvalId: pick([undefined, undefined, 'appr-1', 'appr-2']),
  };
  if (rand() < 0.05) op.approved = true; // self-asserted approval = unknown field
  if (rand() < 0.05) op.extraJunk = 1;
  for (const k of Object.keys(op)) if (op[k] === undefined) delete op[k];
  return op;
}
// Verified approvals as they would exist AFTER signature verification.
function ctxWithApprovals(ops) {
  const verifiedApprovals = new Map();
  for (const id of ['appr-1', 'appr-2']) {
    // Bind to a random op type so binding sometimes matches, sometimes not.
    verifiedApprovals.set(id, {
      operationType: pick(OP_TYPES),
      targetHash: HASH,
      expiresAt: pick(['2026-12-31T12:00:00+09:00', '2026-12-29T12:00:00+09:00']),
    });
  }
  return { now: NOW, verifiedApprovals };
}
const CASES = 4000;

test('unit: single and composite normalize to the same Op[] path', () => {
  const op = {
    id: 'a', type: 'local-read', destination: 'local', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false,
  };
  assert.equal(decideOps(op).decision, 'allow');
  assert.equal(decideOps([op]).decision, 'allow');
  assert.equal(decideOps({ ops: [op] }).decision, 'allow');
  assert.equal(decideOps({ steps: [op] }).decision, 'allow');
  assert.deepEqual(normalizeOps(op), normalizeOps({ steps: [op] }));
  assert.equal(decideOps([]).decision, 'deny');
  assert.equal(decideOps(null).decision, 'deny');
  assert.equal(decideOps({ ops: 'nope' }).decision, 'deny');
  // Ambiguous wrapper (outer op fields + ops) must not silently drop either.
  assert.equal(decideOps({ ...op, ops: [op] }).decision, 'deny');
  assert.equal(decideOps({ ops: [op], steps: [op] }).decision, 'deny');
  // Unknown items stay unknown, never defaulted.
  const n = normalizeOps({ id: 'x' })[0];
  assert.equal(n.type, 'UNKNOWN');
  assert.equal(n.dataClass, 'UNKNOWN');
  assert.equal(n.costUsd, null);
  assert.equal(n.containsSecretValue, null);
});

test(`P1: secret value / L3+ send is deny even with a bound verified approval (${CASES} cases)`, () => {
  for (let i = 0; i < CASES; i += 1) {
    const type = pick(['external-send', 'model-inference', 'peer-share']);
    const destination = { 'external-send': 'external', 'model-inference': 'model', 'peer-share': 'peer' }[type];
    const secret = rand() < 0.5;
    const op = {
      id: 'p1-' + i, type, destination,
      dataClass: secret ? pick(DATA_CLASSES) : pick(['L3', 'L4']),
      containsSecretValue: secret, costUsd: 0, irreversible: false,
      sanitized: true, itemConsent: true, normalized: true,
      containsFreeText: false, zdr: true, targetHash: HASH, approvalId: 'appr-1',
    };
    const ctx = {
      now: NOW,
      verifiedApprovals: new Map([['appr-1', {
        operationType: type, targetHash: HASH, expiresAt: '2026-12-31T12:00:00+09:00',
      }]]),
    };
    assert.equal(decideOps([op], ctx).decision, 'deny', JSON.stringify(op));
    // Also inside a composite with an otherwise-allowable op.
    const benign = {
      id: 'p1b-' + i, type: 'local-read', destination: 'local', dataClass: 'L0',
      containsSecretValue: false, costUsd: 0, irreversible: false,
    };
    assert.equal(decideOps([benign, op], ctx).decision, 'deny');
  }
});

test(`P2: monotonicity — adding an op never turns deny into allow (${CASES} cases)`, () => {
  let denySeen = 0;
  let allowSeen = 0;
  for (let i = 0; i < CASES; i += 1) {
    const ops = Array.from({ length: 1 + Math.floor(rand() * 4) }, randomOp);
    const ctx = ctxWithApprovals(ops);
    const before = decideOps(ops, ctx).decision;
    const after = decideOps([...ops, randomOp()], ctx).decision;
    if (before === 'deny') {
      denySeen += 1;
      assert.equal(after, 'deny', `case ${i}: ${JSON.stringify(ops)}`);
    } else allowSeen += 1;
  }
  assert.ok(denySeen > CASES / 2, `deny cases exercised: ${denySeen}`);
  assert.ok(allowSeen > 50, `allow cases exercised: ${allowSeen}`);
  console.log(`P2 deny-base cases: ${denySeen}/${CASES}, allow-base: ${allowSeen}/${CASES}`);
});

test(`P3: order independence of decision and reasons (${CASES} cases)`, () => {
  for (let i = 0; i < CASES; i += 1) {
    const ops = Array.from({ length: 1 + Math.floor(rand() * 5) }, randomOp);
    const ctx = ctxWithApprovals(ops);
    const shuffled = [...ops];
    for (let j = shuffled.length - 1; j > 0; j -= 1) {
      const k = Math.floor(rand() * (j + 1));
      [shuffled[j], shuffled[k]] = [shuffled[k], shuffled[j]];
    }
    const a = decideOps(ops, ctx);
    const b = decideOps(shuffled, ctx);
    assert.equal(a.decision, b.decision, `case ${i}`);
    assert.deepEqual(a.reasons, b.reasons, `case ${i}`);
  }
});

test(`P4: unknown (null/missing) or non-zero cost is deny (${CASES} cases)`, () => {
  for (let i = 0; i < CASES; i += 1) {
    const op = randomOp();
    op.costUsd = pick([null, 1, -5, 0.001, NaN, Infinity]);
    if (rand() < 0.3) delete op.costUsd;
    const ctx = ctxWithApprovals([op]);
    assert.equal(decideOps([op], ctx).decision, 'deny', JSON.stringify(op));
  }
});

test(`P5: unknown classification/type/destination/field is deny (${CASES} cases)`, () => {
  for (let i = 0; i < CASES; i += 1) {
    // Start from a fully allowable op, corrupt exactly one classification.
    const op = {
      id: 'p5-' + i, type: 'local-read', destination: 'local', dataClass: 'L0',
      containsSecretValue: false, costUsd: 0, irreversible: false,
    };
    const corrupt = pick(['dataClass', 'type', 'destination', 'field', 'secretFlag', 'irreversible']);
    if (corrupt === 'dataClass') op.dataClass = pick(['UNKNOWN', 'L9', 'confirmed', undefined]);
    if (corrupt === 'type') op.type = pick(['UNKNOWN', 'do-anything', undefined]);
    if (corrupt === 'destination') op.destination = pick(['UNKNOWN', 'internet', undefined]);
    if (corrupt === 'field') op[pick(['approved', 'admin', 'bypass'])] = true;
    if (corrupt === 'secretFlag') op.containsSecretValue = pick([undefined, 'false', 0]);
    if (corrupt === 'irreversible') op.irreversible = pick([undefined, 'false']);
    for (const k of Object.keys(op)) if (op[k] === undefined) delete op[k];
    assert.equal(decideOps([op], { now: NOW }).decision, 'deny',
      `${corrupt}: ${JSON.stringify(op)}`);
  }
});

test('allow is reachable (gate is not deny-everything)', () => {
  const ctx = {
    now: NOW,
    verifiedApprovals: new Map([['appr-1', {
      operationType: 'external-send', targetHash: HASH,
      expiresAt: '2026-12-31T12:00:00+09:00',
    }]]),
  };
  const ops = [
    { id: 'r', type: 'local-read', destination: 'local', dataClass: 'L3', containsSecretValue: false, costUsd: 0, irreversible: false },
    { id: 's', type: 'external-send', destination: 'external', dataClass: 'L1', containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true, targetHash: HASH, approvalId: 'appr-1' },
    { id: 'p', type: 'peer-share', destination: 'peer', dataClass: 'L2', containsSecretValue: false, costUsd: 0, irreversible: false, itemConsent: true, normalized: true, containsFreeText: false },
  ];
  assert.equal(decideOps(ops, ctx).decision, 'allow');
  // Same set without the verified approval must deny (approval claim alone
  // in the payload is not enough).
  assert.equal(decideOps(ops, { now: NOW }).decision, 'deny');
  console.log(`property seed=${SEED} casesPerProperty=${CASES}`);
});

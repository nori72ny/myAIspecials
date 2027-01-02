// Property-based tests with a self-contained seeded PRNG (no fast-check,
// dependency zero). Fixed seed => failures reproduce exactly; the seed and
// case counts are printed so the run is auditable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideOps, normalizeOps, normalizeOp, operationDigest, OP_TYPES, DESTINATIONS, DATA_CLASSES }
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
      payloadDigest: HASH,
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
    payloadDigest: pick([HASH, HASH, undefined]),
    endpoint: pick(['https://endpoint.example.com/x', undefined]),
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
      approvalId: id, operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null,
      operationType: pick(OP_TYPES),
      targetHash: HASH,
      // Full gate-checked shape (Claude v5): issuedAt/status/costUsd
      // are required by approvalState; TTL is exactly 24h at NOW.
      issuedAt: NOW, status: 'approved', costUsd: 0,
      expiresAt: pick(['2026-12-31T12:00:00+09:00', '2026-12-29T12:00:00+09:00']),
    });
  }
  return { now: NOW, audience: 'ORIGIN', verifiedApprovals };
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
    const destination = { 'external-send': 'external', 'model-inference': 'model-inference', 'peer-share': 'peer' }[type];
    const secret = rand() < 0.5;
    const op = {
      id: 'p1-' + i, type, destination,
      dataClass: secret ? pick(DATA_CLASSES) : pick(['L3', 'L4']),
      containsSecretValue: secret, costUsd: 0, irreversible: false,
      sanitized: true, itemConsent: true, normalized: true,
      containsFreeText: false, zdr: true, targetHash: HASH, approvalId: 'appr-1',
      payloadDigest: HASH, endpoint: 'https://endpoint.example.com/p1',
    };
    const ctx = {
      now: NOW, audience: 'ORIGIN',
      verifiedApprovals: new Map([['appr-1', {
        approvalId: 'appr-1', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: type, targetHash: HASH, expiresAt: '2026-12-31T12:00:00+09:00',
        issuedAt: NOW, status: 'approved', costUsd: 0,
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
    // D-09: omitted destination derives from the type (not unknown);
    // only an explicitly invalid destination denies.
    if (corrupt === 'destination') op.destination = pick(['UNKNOWN', 'internet']);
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
    now: NOW, audience: 'ORIGIN',
    verifiedApprovals: new Map([['appr-1', {
      approvalId: 'appr-1', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: 'external-send', targetHash: HASH,
      expiresAt: '2026-12-31T12:00:00+09:00',
      issuedAt: NOW, status: 'approved', costUsd: 0,
    }]]),
  };
  const send = { id: 's', type: 'external-send', destination: 'external', dataClass: 'L1', containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true, payloadDigest: HASH, endpoint: 'https://endpoint.example.com/send', approvalId: 'appr-1' };
  send.targetHash = operationDigest(normalizeOp(send));
  ctx.verifiedApprovals.get('appr-1').targetHash = send.targetHash;
  const ops = [
    { id: 'r', type: 'local-read', destination: 'local', dataClass: 'L3', containsSecretValue: false, costUsd: 0, irreversible: false },
    send,
    { id: 'p', type: 'peer-share', destination: 'peer', dataClass: 'L2', containsSecretValue: false, costUsd: 0, irreversible: false, itemConsent: true, normalized: true, containsFreeText: false, payloadDigest: HASH },
  ];
  assert.equal(decideOps(ops, ctx).decision, 'allow');
  // Same set without the verified approval must deny (approval claim alone
  // in the payload is not enough).
  assert.equal(decideOps(ops, { now: NOW }).decision, 'deny');
  console.log(`property seed=${SEED} casesPerProperty=${CASES}`);
});

// --- Re-re-inspection regressions: Genspark D4/D5/D11, Claude C-1/C-2 ---
const boundOp = (over = {}) => {
  const op = {
    id: 'op', type: 'external-send', destination: 'external', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: false, sanitized: true,
    payloadDigest: HASH, endpoint: 'https://endpoint.example.com/bound',
    approvalId: 'appr-1', ...over,
  };
  op.targetHash = operationDigest(normalizeOp(op));
  return op;
};
const boundCtx = (op, over = {}) => ({
  now: NOW, audience: 'ORIGIN',
  verifiedApprovals: new Map([['appr-1', {
    approvalId: 'appr-1', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: op.type, targetHash: op.targetHash,
    expiresAt: '2026-12-31T12:00:00+09:00',
    issuedAt: NOW, status: 'approved', costUsd: 0, ...over,
  }]]),
});
const rules = (r) => r.reasons.filter((x) => x.effect === 'forbid').map((x) => x.rule);

test('regression C-1/D11: L2/L3 remote-effect and local-labelled external ops deny', () => {
  for (const type of ['production-publish', 'merge-outside-conditional-approval', 'software-update',
    'external-connection', 'billing', 'ledger-lease-transfer']) {
    for (const dataClass of ['L2', 'L3']) {
      for (const destination of ['local', 'external', 'peer']) {
        const op = boundOp({ type, dataClass, destination, irreversible: true });
        const r = decideOps([op], boundCtx(op));
        assert.equal(r.decision, 'deny', `${type}/${dataClass}/${destination}`);
        assert.ok(rules(r).length > 0, `${type}/${dataClass}/${destination} reason`);
      }
    }
  }
  // The same operations with L1 sanitized payload + bound approval allow.
  const pub = boundOp({ type: 'production-publish', dataClass: 'L1', irreversible: true });
  assert.equal(decideOps([pub], boundCtx(pub)).decision, 'allow');
  const conn = boundOp({ type: 'external-connection', dataClass: 'L1' });
  assert.equal(decideOps([conn], boundCtx(conn)).decision, 'allow');
  assert.equal(decideOps([{ ...conn, destination: 'local' }], boundCtx(conn)).decision, 'deny');
});

test('regression C-2: changing the operation after approval invalidates it', () => {
  const op = boundOp();
  assert.equal(decideOps([op], boundCtx(op)).decision, 'allow');
  for (const over of [
    { dataClass: 'L1' }, { containsFreeText: true }, { payloadDigest: 'b'.repeat(64) },
    { sanitized: false }, { irreversible: true }, { costUsd: 0, zdr: true },
  ]) {
    const mutated = { ...op, ...over };
    const r = decideOps([mutated], boundCtx(op));
    assert.equal(r.decision, 'deny', JSON.stringify(over));
    assert.ok(rules(r).includes('APPROVAL_INVALID_OR_UNBOUND'), JSON.stringify(over));
  }
  // Approval-side mutations are equally bound.
  assert.ok(rules(decideOps([op], boundCtx(op, { operationType: 'data-delete' })))
    .includes('APPROVAL_INVALID_OR_UNBOUND'));
  assert.ok(rules(decideOps([op], boundCtx(op, { expiresAt: '2026-12-29T12:00:00+09:00' })))
    .includes('APPROVAL_INVALID_OR_UNBOUND'));
  assert.ok(rules(decideOps([op], { now: NOW })).includes('APPROVAL_REQUIRED'));
});

test('regression D4/L-1: reason order is code-unit, locale/normalization independent', () => {
  const ids = ['ä', 'z', 'A', 'a', 'e\u0301', '\u00e9'];
  const ops = ids.map((id) => ({
    id, type: 'local-read', destination: 'local', dataClass: 'L0',
    containsSecretValue: false, costUsd: 5, irreversible: false,
  }));
  const a = decideOps(ops, { now: NOW });
  const b = decideOps([...ops].reverse(), { now: NOW });
  assert.deepEqual(a.reasons, b.reasons);
  const order = [...new Set(a.reasons.map((r) => r.opId))];
  assert.deepEqual(order, [...ids].sort((x, y) => (x < y ? -1 : 1)));
});

test('regression D5: every deny carries at least one forbid reason', () => {
  const op = {
    id: 'x', type: 'local-write', destination: 'local', dataClass: 'L0',
    containsSecretValue: false, costUsd: 0, irreversible: true,
    payloadDigest: HASH, approvalId: 'appr-1',
  };
  op.targetHash = operationDigest(normalizeOp(op));
  const ctx = { now: NOW, audience: 'ORIGIN', verifiedApprovals: new Map([['appr-1', {
    approvalId: 'appr-1', operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123', consumedAt: null, operationType: 'local-write', targetHash: op.targetHash, expiresAt: '2026-12-31T12:00:00+09:00',
    issuedAt: NOW, status: 'approved', costUsd: 0,
  }]]) };
  const r = decideOps([op], ctx);
  assert.equal(r.decision, 'deny');
  assert.ok(rules(r).includes('IRREVERSIBLE_NON_STRICT_DENIED')); // D-03 explicit reason
});

test('regression L-2/L-3: sparse arrays deny; merge is not a contract type', () => {
  const sparse = [];
  sparse[2] = { id: 'a', type: 'local-read', destination: 'local', dataClass: 'L0', containsSecretValue: false, costUsd: 0, irreversible: false };
  assert.equal(decideOps(sparse, { now: NOW }).decision, 'deny');
  const merge = boundOp({ type: 'merge', destination: 'local', dataClass: 'L1', irreversible: true });
  const r = decideOps([merge], boundCtx(merge));
  assert.equal(r.decision, 'deny');
  assert.ok(rules(r).includes('UNKNOWN_OP_TYPE'));
});

test('regression H-5: gate forbid reasons are individually asserted', () => {
  const cases = [
    [{ dataClass: 'L1', sanitized: false }, 'NO_PERMIT_RULE'], // unsanitized L1: no permit
    [{ type: 'model-inference', destination: 'model-inference', dataClass: 'L2', itemConsent: false, normalized: true, containsFreeText: false, zdr: true }, null],
    // D-3: explicit consent reason (was NO_PERMIT_RULE), same deny.
    [{ type: 'peer-share', destination: 'peer', dataClass: 'L2', itemConsent: false, normalized: true, containsFreeText: false, approvalId: undefined }, 'L2_ITEM_CONSENT_REQUIRED'],
  ];
  for (const [over, rule] of cases) {
    const op = boundOp(over);
    if ('approvalId' in over && over.approvalId === undefined) delete op.approvalId;
    const r = decideOps([op], boundCtx(op));
    assert.equal(r.decision, 'deny', JSON.stringify(over));
    if (rule) assert.ok(rules(r).includes(rule), `${JSON.stringify(over)} -> ${rules(r)}`);
  }
  // L2 model inference without zdr / consent: permit must not fire.
  for (const over of [{ zdr: false }, { itemConsent: false }, { containsFreeText: true }]) {
    const op = boundOp({
      type: 'model-inference', destination: 'model-inference', dataClass: 'L2',
      itemConsent: true, normalized: true, containsFreeText: false, zdr: true, ...over,
    });
    assert.equal(decideOps([op], boundCtx(op)).decision, 'deny', JSON.stringify(over));
  }
});

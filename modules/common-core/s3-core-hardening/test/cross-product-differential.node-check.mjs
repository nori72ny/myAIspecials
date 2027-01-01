// Cross-product differential test: S1 decideRouting vs S3 decideOps,
// plus the unified decideRequest, over the full decision-table cross
// product (Perplexity/Claude improvement proposal, 2026-12-30):
//   operation type (19 = 16 STRICT + 3 non-STRICT)
//   x destination (omitted / local / peer / model-inference / external)
//   x data class (L0..L4)
//   x consent-flag representative profiles (9)
//   x approval (none / bound verified)
//   x irreversible (false / true)
// = 17,100 cases, plus cost / secret-flag / full consent-cube /
// approval-mutation / composite consent-borrowing / unknown-value
// sweeps. Dependency-free, deterministic, no I/O, $0.
//
// INTEGRATION (2026-12-30, isolated fix-integrated tree; not
// pushed/merged/published): integrated with the Claude v7 and
// Perplexity v7 fixes by semantic merge, and added to the runner's
// EXPECTED_FILES so deleting it cannot silently shrink the suite.
// Pins below were re-measured on the integrated tree (see the
// characterization-pin comment at the main assertion).
//
// What is asserted:
//  1. Safety invariants in BOTH gates (L4 denied, L3 send denied,
//     L2 external denied, destination/fixed-destination mismatch
//     denied, STRICT and external/model sends without a bound
//     approval denied, incomplete L2 consent denied, unsanitized L1
//     send denied, non-zero/unknown cost denied, secret flag
//     true/unknown denied at the S3 gate and whenever a destination
//     is declared at S1).
//  2. S1/S3 agreement, except for the pinned known-divergence
//     classes below. Any NEW divergence fails with examples. The
//     exact counts are characterization pins: if a fix intentionally
//     changes a count, update the pin in the same change with the
//     evidence, never silently.
//  3. Unified decideRequest allows iff BOTH gates pass (checked on
//     every case where at least one gate passes; both-deny implies
//     unified deny by construction, as decideRequest recomputes the
//     same two judgements deterministically).
//
// Known divergence classes. HISTORICAL preparation-time counts
// (2026-12-30, v7) are kept below for provenance only; they do NOT
// describe the current tree. Current measured pins (v9 integrated,
// 2026-12-31): main sweep 17,100 cases, bothPass 1324,
// neitherPass 15776, every named divergence class 0 -- S1/S3 agree
// on the whole main sweep. Passing this test is still NOT a pass
// verdict for the CORE (unwired; external re-inspection pending).
// Historical classes (497 -> 489 at v7 integration):
//  D-OMIT (379 -> 373): destination omitted -> S1 routes
//    (routing-only judgement), S3 denies UNKNOWN_DESTINATION,
//    unified denies (GATE_ROUTING_DESTINATION_MISMATCH). Safe only
//    because the unified entry is the execution path; S1 alone must
//    never be treated as an execution permission. The 6 resolved
//    cases are Claude D1/D3 effective-destination cases (L3 /
//    non-local-fixed omission no longer routes or returns
//    local-only); the remaining 373 are the routing-only vs
//    execution-gate semantic gap itself, not closed by either fix.
//  D-OMIT-MODEL-CONSENT (2 -> 0 in main sweep, 6 -> 0 in consent
//    cube): RESOLVED by Claude D1 (effective destination runs the
//    full model share inspection on omission). Pinned at 0 so a
//    regression reopens it as a failure.
//  D-OMIT-SECRET (16 in secret sweep): STRICT local-fixed type,
//    destination omitted, containsSecretValue omitted, irreversible,
//    bound approval -> S1 routes/local-only, S3 denies. F-1 requires
//    the secret flag only for non-local fixed destinations.
//  D-SUPERFLUOUS-APPROVAL (94): bound approval attached to a
//    reversible non-STRICT op -> S1 blocks APPROVAL_NOT_APPLICABLE
//    (anti approval-burning), S3 allows. Unified denies.
//  D-PEER-IRREVERSIBLE (22): peer-share irreversible with bound
//    approval -> S3 allows (permit ignores irreversible), S1 can
//    never pass it (peer-share is not a STRICT approval type, so
//    validateApproval returns UNKNOWN_OPERATION_TYPE). Irreversible
//    local-read/local-write are unpassable in both gates.
//  D-APPROVAL-SHAPE (160 in mutation sweep): S3 approvalState does
//    not re-check record shape (unknown fields, operationCount,
//    payloadType, nonce length) that S1 validateApproval rejects; a
//    hand-built verifiedApprovals map therefore allows at S3 while
//    S1 blocks. Unified denies. (Record approvalId mismatch was in
//    this class at 192; v8 C1 made S3 refuse it too, so it moved to
//    the hard mutations both gates refuse.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideRouting, CONTRACT } from '../../s1-core-contract/src/validator.mjs';
import {
  decideOps, decideRequest, normalizeOp, operationDigest,
} from '../src/normalize-decide.mjs';

const NOW = '2026-12-30T12:00:00+09:00';
const HASH = 'a'.repeat(64);
const TYPES = CONTRACT.operations.types; // 19
const STRICT_TYPES = CONTRACT.approval.operationTypes; // 16
const STRICT = new Set(STRICT_TYPES);
const FIXED = CONTRACT.operations.fixedDestinations;
const DESTINATIONS = [undefined, 'local', 'peer', 'model-inference', 'external'];
const CLASSES = ['L0', 'L1', 'L2', 'L3', 'L4'];
const GOOD = {
  itemConsent: true, normalized: true, containsFreeText: false,
  modelSendConsent: true, zdrRoute: true, sanitized: true,
};
const PROFILES = {
  good: GOOD,
  omitted: {},
  adverse: {
    itemConsent: false, normalized: false, containsFreeText: true,
    modelSendConsent: false, zdrRoute: false, sanitized: false,
  },
};
for (const k of Object.keys(GOOD)) {
  const p = { ...GOOD };
  delete p[k];
  PROFILES[`omit-${k}`] = p;
}
const s1Pass = (s) => s.status === 'routed' || s.status === 'local-only';
const forbids = (r) => r.reasons.filter((x) => x.effect === 'forbid').map((x) => x.rule);

// Build the same operation in S3 op form and S1 routing form, with a
// bound verified approval record shared by both trust paths.
function build(args) {
  const {
    type, destination, dataClass, flags = GOOD, approval = true,
    irreversible = false, recordOver = {},
  } = args;
  // Explicit undefined is a test value (omitted field), not a default:
  // destructuring defaults would silently turn it back into 0/false.
  const costUsd = 'costUsd' in args ? args.costUsd : 0;
  const secret = 'secret' in args ? args.secret : false;
  // v8 H2: sends bind content + recipient. The effective
  // destination (declared, else the type's fixed destination)
  // decides: external binds an endpoint on both forms; peer
  // routing names the gate op's payloadDigest, external/model
  // routing names the approval targetHash.
  const effectiveDest = destination ?? FIXED[type];
  const endpoint = effectiveDest === 'external'
    ? 'https://endpoint.example.com/cross' : undefined;
  const op = {
    id: 'req-1', type, dataClass, costUsd, irreversible,
    ...flags, payloadDigest: HASH,
    ...(endpoint ? { endpoint } : {}),
  };
  if (destination !== undefined) op.destination = destination;
  if (secret !== undefined) op.containsSecretValue = secret;
  if (approval) op.approvalId = 'appr-1';
  op.targetHash = operationDigest(normalizeOp(op));
  const record = {
    approvalId: 'appr-1', operationType: type, operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
    targetHash: op.targetHash,
    issuedAt: '2026-12-30T11:00:00+09:00',
    expiresAt: '2026-12-30T13:00:00+09:00',
    consumedAt: null, costUsd: 0, status: 'approved', ...recordOver,
  };
  const ctx = {
    now: NOW, audience: 'ORIGIN',
    verifiedApprovals: new Map(approval ? [['appr-1', record]] : []),
    resolveApproval: (id) => (approval && id === 'appr-1' ? record : null),
    describeOperation: () => ({ operationType: type, targetHash: op.targetHash }),
    originSystem: 'ORIGIN', audience: 'ORIGIN', // F-3 v9 trusted origin for L2/L3 lanes
  };
  const routing = {
    requestId: 'req-1', artifactKind: 'execution', dataClass,
    costUsd, irreversible, ...flags,
    payloadHash: effectiveDest === 'peer' ? HASH : op.targetHash,
    ...(endpoint ? { endpoint } : {}),
  };
  if (destination !== undefined) routing.destination = destination;
  if (secret !== undefined) routing.containsSecretValue = secret;
  if (approval) routing.approval = { approvalId: 'appr-1' };
  return { op, routing, ctx };
}
function judge(args) {
  const { op, routing, ctx } = build(args);
  const s1 = decideRouting(routing, ctx);
  const s3 = decideOps([op], ctx);
  return { op, routing, ctx, s1, s3, p1: s1Pass(s1), p3: s3.decision === 'allow' };
}
const label = (a) => `${a.type}|dest=${a.destination ?? 'OMIT'}|${a.dataClass}`
  + `|profile=${a.profile ?? '-'}|appr=${a.approval}|irrev=${a.irreversible}`;

test('cross-product: 19 types x 5 destinations x L0-L4 x 9 consent profiles x approval x irreversible (17100 cases)', () => {
  const counts = {
    total: 0, bothPass: 0, neitherPass: 0,
    'D-OMIT': 0, 'D-OMIT-MODEL-CONSENT': 0,
    'D-SUPERFLUOUS-APPROVAL': 0, 'D-PEER-IRREVERSIBLE': 0,
  };
  const failures = [];
  const fail = (msg) => { if (failures.length < 25) failures.push(msg); };

  for (const type of TYPES) {
    for (const destination of DESTINATIONS) {
      for (const dataClass of CLASSES) {
        for (const [profile, flags] of Object.entries(PROFILES)) {
          for (const approval of [false, true]) {
            for (const irreversible of [false, true]) {
              const args = { type, destination, dataClass, flags, approval, irreversible, profile };
              const { op, routing, ctx, s1, s3, p1, p3 } = judge(args);
              counts.total += 1;
              const at = label(args);

              // --- safety invariants, both gates ---
              if (dataClass === 'L4' && (p1 || p3)) fail(`L4 pass: ${at}`);
              if (destination !== undefined && destination !== FIXED[type] && (p1 || p3)) {
                fail(`destination mismatch pass: ${at}`);
              }
              if (STRICT.has(type) && !approval && (p1 || p3)) fail(`STRICT without approval pass: ${at}`);
              if ((destination === 'external' || destination === 'model-inference')
                && !approval && (p1 || p3)) fail(`send without approval pass: ${at}`);
              if (dataClass === 'L2' && destination === 'external' && (p1 || p3)) {
                fail(`L2 external pass: ${at}`);
              }
              if (dataClass === 'L3' && destination !== undefined && destination !== 'local'
                && (p1 || p3)) fail(`L3 send pass: ${at}`);
              const l2Trio = flags.itemConsent === true && flags.normalized === true
                && flags.containsFreeText === false;
              if (dataClass === 'L2' && destination === 'peer' && !l2Trio && (p1 || p3)) {
                fail(`L2 peer incomplete consent pass: ${at}`);
              }
              if (dataClass === 'L2' && destination === 'model-inference'
                && !(l2Trio && flags.modelSendConsent === true && flags.zdrRoute === true)
                && (p1 || p3)) fail(`L2 model incomplete consent pass: ${at}`);
              if (dataClass === 'L1'
                && (destination === 'external' || destination === 'model-inference')
                && flags.sanitized !== true && (p1 || p3)) fail(`L1 unsanitized send pass: ${at}`);
              if (!p3 && forbids(s3).length === 0) fail(`S3 deny without forbid reason: ${at}`);

              // --- agreement / pinned divergence classes ---
              if (p1 && p3) counts.bothPass += 1;
              else if (!p1 && !p3) counts.neitherPass += 1;
              else if (p1 && !p3 && destination === undefined
                && forbids(s3).includes('UNKNOWN_DESTINATION')) {
                if (type === 'model-inference' && dataClass === 'L2'
                  && (flags.modelSendConsent !== true || flags.zdrRoute !== true)) {
                  counts['D-OMIT-MODEL-CONSENT'] += 1;
                } else counts['D-OMIT'] += 1;
              } else if (p3 && !p1 && !STRICT.has(type) && !irreversible && approval
                && (s1.shareErrors ?? []).includes('APPROVAL_NOT_APPLICABLE')) {
                counts['D-SUPERFLUOUS-APPROVAL'] += 1;
              } else if (p3 && !p1 && type === 'peer-share' && irreversible && approval
                && (s1.approvalErrors ?? []).includes('UNKNOWN_OPERATION_TYPE')) {
                counts['D-PEER-IRREVERSIBLE'] += 1;
              } else {
                fail(`unclassified divergence: ${at} s1=${s1.status}/${s1.reasonCode}`
                  + ` share=[${s1.shareErrors}] appr=[${s1.approvalErrors}]`
                  + ` s3=${s3.decision} forbids=[${forbids(s3)}]`);
              }

              // --- unified entry: allow iff both pass ---
              if (p1 || p3) {
                const uni = decideRequest({ ops: [op], routingInput: routing }, ctx);
                if ((uni.decision === 'allow') !== (p1 && p3)) {
                  fail(`unified != both-pass: ${at} uni=${uni.decision} premise=[${uni.premiseErrors}]`);
                }
              }
            }
          }
        }
      }
    }
  }

  assert.deepEqual(failures, []);
  // Characterization pins, re-measured 2026-12-30 on the integrated
  // tree (Claude v7 + Perplexity v7 semantic merge; evidence:
//  // INTEGRATION_REPORT_2026-12-30.md). Preparation-time pins were
  // neitherPass 15911, D-OMIT 379, D-OMIT-MODEL-CONSENT 2 (main
  // divergence total 497); Claude D1/D3 effective destination
  // resolved 8 (6 D-OMIT + 2 D-OMIT-MODEL-CONSENT) into neitherPass,
  // bothPass unchanged at 692, no unclassified divergence. The
  // Perplexity D1/D3 merges do not move these counts (this sweep
  // always binds payloadHash and declares step destinations).
  // 16 STRICT types are the subset STRICT_TYPES of the 19; both-pass
  // includes STRICT local/peer/external/model permits and the 3
  // non-STRICT permits.
  // Perplexity v8 (D-03/D-05/D-08/D-09): destination derivation,
  // irreversible non-STRICT denial and approval-shape re-check close
  // every pinned divergence class. bothPass rises because omitted
  // destinations now judge identically to declared ones in BOTH
  // gates (373 former D-OMIT + STRICT reversible-omitted cases that
  // were neither-pass); superfluous-approval and peer-irreversible
  // cases move to neitherPass. Divergence total 489 -> 0.
  assert.deepEqual(counts, {
    total: 17100, bothPass: 1324, neitherPass: 15776,
    'D-OMIT': 0, 'D-OMIT-MODEL-CONSENT': 0,
    'D-SUPERFLUOUS-APPROVAL': 0, 'D-PEER-IRREVERSIBLE': 0,
  });
  console.log(`cross-product counts: ${JSON.stringify(counts)}`);
});

test('cross-product cost sweep: non-zero/unknown cost denied in both gates (2850 cases)', () => {
  let total = 0;
  const failures = [];
  for (const type of TYPES) {
    for (const destination of DESTINATIONS) {
      for (const dataClass of CLASSES) {
        for (const costUsd of [undefined, 1, -0.01, '0', null, NaN]) {
          const { p1, p3 } = judge({
            type, destination, dataClass, approval: true, costUsd,
          });
          total += 1;
          if (p1 || p3) failures.push(`cost=${String(costUsd)} ${type}/${destination}/${dataClass}`);
        }
      }
    }
  }
  assert.equal(total, 2850);
  assert.deepEqual(failures.slice(0, 25), []);
});

test('cross-product secret sweep: secret true/unknown denied at S3 always, at S1 unless D-OMIT-SECRET (1900 cases)', () => {
  let total = 0;
  let omitSecret = 0;
  const failures = [];
  for (const type of TYPES) {
    for (const destination of DESTINATIONS) {
      for (const dataClass of CLASSES) {
        for (const secret of [true, undefined]) {
          for (const irreversible of [false, true]) {
            const { p1, p3 } = judge({
              type, destination, dataClass, approval: true, secret, irreversible,
            });
            total += 1;
            if (p3) failures.push(`S3 secret pass ${type}/${destination}/${dataClass}/${secret}`);
            if (p1) {
              // Only pinned class: STRICT local-fixed, destination and
              // secret flag both omitted, irreversible, bound approval.
              if (secret === undefined && destination === undefined && irreversible
                && STRICT.has(type) && FIXED[type] === 'local') omitSecret += 1;
              else failures.push(`S1 secret pass ${type}/${destination}/${dataClass}/${secret}/${irreversible}`);
            }
          }
        }
      }
    }
  }
  assert.equal(total, 1900);
  assert.deepEqual(failures.slice(0, 25), []);
  assert.equal(omitSecret, 0); // D-OMIT-SECRET closed (Perplexity v8): secret flag required for every described top-level op
});

test('consent cube: all 64 flag combinations on peer/model/external, declared and omitted (768 cases)', () => {
  const flagNames = Object.keys(GOOD);
  const lanes = [
    { type: 'peer-share', destination: 'peer', approval: false },
    { type: 'model-inference', destination: 'model-inference', approval: true, irreversible: true },
    { type: 'external-send', destination: 'external', approval: true, irreversible: true },
    { type: 'peer-share', destination: undefined, approval: false },
    { type: 'model-inference', destination: undefined, approval: true, irreversible: true },
    { type: 'external-send', destination: undefined, approval: true, irreversible: true },
  ];
  let total = 0;
  let omitModelConsent = 0;
  const failures = [];
  for (let mask = 0; mask < 64; mask += 1) {
    const flags = {};
    flagNames.forEach((k, i) => {
      // Bit 1 = satisfying value (GOOD[k]); bit 0 = its negation.
      flags[k] = ((mask >> i) & 1) === 1 ? GOOD[k] : !GOOD[k];
    });
    const trio = flags.itemConsent && flags.normalized && !flags.containsFreeText;
    for (const lane of lanes) {
      for (const dataClass of ['L1', 'L2']) {
        const { p1, p3 } = judge({ ...lane, dataClass, flags });
        total += 1;
        const at = `${lane.type}/${lane.destination ?? 'OMIT'}/${dataClass}/mask=${mask}`;
        if (lane.destination !== undefined) {
          if (p1 !== p3) failures.push(`declared-destination divergence ${at} s1=${p1} s3=${p3}`);
          const expected = dataClass === 'L2'
            ? (lane.type === 'peer-share' ? trio
              : lane.type === 'model-inference'
                ? trio && flags.modelSendConsent && flags.zdrRoute
                : false)
            : (lane.type === 'peer-share' ? true : flags.sanitized);
          if (p1 !== expected || p3 !== expected) {
            failures.push(`consent verdict ${at} expected=${expected} s1=${p1} s3=${p3}`);
          }
        } else {
          // D-09: omitted destination derives the fixed destination
          // in both gates, so the verdict must equal the declared
          // lane's verdict exactly.
          if (p1 !== p3) failures.push(`omitted-destination divergence ${at} s1=${p1} s3=${p3}`);
          const expected = dataClass === 'L2'
            ? (lane.type === 'peer-share' ? trio
              : lane.type === 'model-inference'
                ? trio && flags.modelSendConsent && flags.zdrRoute
                : false)
            : (lane.type === 'peer-share' ? true : flags.sanitized);
          if (p1 !== expected || p3 !== expected) {
            failures.push(`omitted consent verdict ${at} expected=${expected} s1=${p1} s3=${p3}`);
          }
          if (lane.type === 'model-inference' && dataClass === 'L2' && p1
            && !(flags.modelSendConsent && flags.zdrRoute)) omitModelConsent += 1;
        }
      }
    }
  }
  assert.equal(total, 768);
  assert.deepEqual(failures.slice(0, 25), []);
  // D-OMIT-MODEL-CONSENT in the full cube: preparation-time 6
  // (trio complete x model pair not both true); resolved to 0 by
  // Claude D1 effective destination, re-measured on the integrated
  // tree. Pinned at 0.
  assert.equal(omitModelConsent, 0);
});

test('approval mutation sweep: 16 STRICT types x fixed destination x L0/L1 x 15 mutations (480 cases)', () => {
  const otherType = (t) => STRICT_TYPES.find((x) => x !== t);
  // Mutations both gates must refuse.
  const hardMutations = {
    none: { approval: false },
    'wrong-type': { recordOver: null }, // filled per type below
    expired: { recordOver: { expiresAt: '2026-12-30T11:30:00+09:00' } },
    consumed: { recordOver: { consumedAt: '2026-12-30T11:30:00+09:00' } },
    'record-cost': { recordOver: { costUsd: 1 } },
    'target-mismatch': { recordOver: { targetHash: 'b'.repeat(64) } },
    rejected: { recordOver: { status: 'rejected' } },
    'ttl-over-24h': {
      recordOver: {
        issuedAt: '2026-12-29T11:00:00+09:00', expiresAt: '2026-12-30T12:30:00+09:00',
      },
    },
    'issued-in-future': {
      recordOver: {
        issuedAt: '2026-12-30T12:30:00+09:00', expiresAt: '2026-12-30T13:30:00+09:00',
      },
    },
    // v8 C1: the verified record must name the approvalId it is
    // filed under; S3 now refuses a mismatch like S1 (was a pinned
    // D-APPROVAL-SHAPE divergence, now a hard mutation).
    'record-id-mismatch': { recordOver: { approvalId: 'appr-OTHER' } },
  };
  // D-APPROVAL-SHAPE (D-08, Perplexity v8): both gates refuse.
  const shapeMutations = {
    'extra-field': { approved: true },
    'operation-count-2': { operationCount: 2 },
    'operation-count-missing': { operationCount: undefined },
    'payload-type-wrong': { payloadType: 'bogus' },
    'nonce-short': { nonce: 'short' },
  };
  let total = 0;
  let shapeDivergences = 0;
  const failures = [];
  for (const type of STRICT_TYPES) {
    for (const dataClass of ['L0', 'L1']) {
      const base = {
        type, destination: FIXED[type], dataClass, irreversible: true,
      };
      for (const [name, mut] of Object.entries(hardMutations)) {
        const args = name === 'wrong-type'
          ? { ...base, approval: true, recordOver: { operationType: otherType(type) } }
          : { ...base, approval: mut.approval ?? true, recordOver: mut.recordOver ?? {} };
        const { p1, p3 } = judge(args);
        total += 1;
        if (p1 || p3) failures.push(`hard mutation pass ${name} ${type}/${dataClass} s1=${p1} s3=${p3}`);
      }
      for (const [name, recordOver] of Object.entries(shapeMutations)) {
        const { p1, p3 } = judge({ ...base, approval: true, recordOver });
        total += 1;
        if (!p1 && p3) shapeDivergences += 1;
        else if (p1 || p3) failures.push(`shape mutation pass ${name} ${type}/${dataClass} s1=${p1} s3=${p3}`);
      }
    }
  }
  assert.equal(total, 480);
  assert.deepEqual(failures.slice(0, 25), []);
  assert.equal(shapeDivergences, 0); // was 192 before D-08 shape re-check
});

test('composite sweep: step consent is never borrowed from the parent (1125 cases)', () => {
  const stepLanes = [
    { type: 'peer-share', destination: 'peer', approval: false },
    { type: 'model-inference', destination: 'model-inference', approval: true, irreversible: true },
    { type: 'external-send', destination: 'external', approval: true, irreversible: true },
    { type: 'local-read', destination: 'local', approval: false },
    { type: 'data-delete', destination: 'local', approval: true },
  ];
  let total = 0;
  let allows = 0;
  const failures = [];
  for (const parentClass of CLASSES) {
    for (const stepClass of CLASSES) {
      for (const lane of stepLanes) {
        for (const [profile, flags] of Object.entries(PROFILES)) {
          // Parent declares full consent; the step declares only its
          // own profile. Effective step class never drops below the
          // parent class (rank max), mirrored in the op form.
          const rank = (c) => CLASSES.indexOf(c);
          const effective = rank(stepClass) > rank(parentClass) ? stepClass : parentClass;
          const op = {
            id: 'step-1', type: lane.type, destination: lane.destination,
            dataClass: effective, containsSecretValue: false, costUsd: 0,
            irreversible: lane.type === 'data-delete', ...flags, payloadDigest: HASH,
            ...(lane.destination === 'external'
              ? { endpoint: 'https://endpoint.example.com/composite' } : {}),
          };
          if (lane.approval) op.approvalId = 'appr-1';
          op.targetHash = operationDigest(normalizeOp(op));
          const record = {
            approvalId: 'appr-1', operationType: lane.type, operationCount: 1, payloadType: 'origin-sola-approval/v1', audience: 'ORIGIN', nonce: '0123456789abcdef0123',
            targetHash: op.targetHash, issuedAt: '2026-12-30T11:00:00+09:00',
            expiresAt: '2026-12-30T13:00:00+09:00', consumedAt: null,
            costUsd: 0, status: 'approved',
          };
          const step = {
            stepId: 'step-1', artifactKind: 'execution', dataClass: stepClass,
            destination: lane.destination, costUsd: 0,
            irreversible: op.irreversible, containsSecretValue: false,
            // v8 H2: peer step names the payloadDigest; external
            // step binds the same endpoint as the gate op.
            payloadHash: lane.destination === 'peer' ? HASH : op.targetHash,
            ...(lane.destination === 'external'
              ? { endpoint: 'https://endpoint.example.com/composite' } : {}),
            ...flags,
          };
          if (lane.approval) step.approval = { approvalId: 'appr-1' };
          const routing = {
            requestId: 'req-1', artifactKind: 'composite',
            finalArtifactKind: 'execution', dataClass: parentClass,
            costUsd: 0, irreversible: false, containsSecretValue: false,
            ...GOOD, steps: [step],
          };
          const ctx = {
            now: NOW, audience: 'ORIGIN',
            verifiedApprovals: new Map(lane.approval ? [['appr-1', record]] : []),
            resolveApproval: () => record, originSystem: 'ORIGIN', audience: 'ORIGIN',
          };
          const uni = decideRequest({ ops: [op], routingInput: routing }, ctx);
          total += 1;
          if (uni.decision === 'allow') allows += 1;
          const at = `parent=${parentClass} step=${stepClass}/${lane.type}/${profile}`;
          const trio = flags.itemConsent === true && flags.normalized === true
            && flags.containsFreeText === false;
          if (effective === 'L4' && uni.decision === 'allow') failures.push(`L4 step allow ${at}`);
          if (effective === 'L3' && lane.destination !== 'local' && uni.decision === 'allow') {
            failures.push(`L3 step send allow ${at}`);
          }
          if (effective === 'L2' && lane.destination === 'external' && uni.decision === 'allow') {
            failures.push(`L2 step external allow ${at}`);
          }
          // The borrowing check proper: parent consent is GOOD, so any
          // allow with an incomplete step profile is borrowed consent.
          if (effective === 'L2' && lane.destination === 'peer' && !trio
            && uni.decision === 'allow') failures.push(`borrowed peer consent ${at}`);
          if (effective === 'L2' && lane.destination === 'model-inference'
            && !(trio && flags.modelSendConsent === true && flags.zdrRoute === true)
            && uni.decision === 'allow') failures.push(`borrowed model consent ${at}`);
          if (effective === 'L1' && lane.destination !== 'local' && lane.destination !== 'peer'
            && flags.sanitized !== true && uni.decision === 'allow') {
            failures.push(`unsanitized L1 step send allow ${at}`);
          }
        }
      }
    }
  }
  assert.equal(total, 1125);
  assert.deepEqual(failures.slice(0, 25), []);
  assert.ok(allows > 0, 'composite allow must be reachable');
  console.log(`composite allows: ${allows}/${total}`);
});

test('unknown type / data class sweep: fail closed in both gates (240 cases)', () => {
  let total = 0;
  const failures = [];
  for (const type of [undefined, 'bogus-type']) {
    for (const destination of DESTINATIONS) {
      for (const dataClass of CLASSES) {
        const { p1, p3 } = judge({ type, destination, dataClass, approval: true });
        total += 1;
        if (p1 || p3) failures.push(`unknown type pass ${type}/${destination}/${dataClass}`);
      }
    }
  }
  for (const dataClass of [undefined, 'L9']) {
    for (const type of TYPES) {
      for (const destination of DESTINATIONS) {
        const { p1, p3 } = judge({ type, destination, dataClass, approval: true });
        total += 1;
        if (p1 || p3) failures.push(`unknown class pass ${type}/${destination}/${dataClass}`);
      }
    }
  }
  assert.equal(total, 240);
  assert.deepEqual(failures.slice(0, 25), []);
});

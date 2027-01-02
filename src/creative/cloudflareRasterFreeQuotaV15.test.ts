import { describe, expect, it, vi } from 'vitest';
import {
  assertCloudflareRasterPricingEvidenceCurrentV15,
  CLOUDFLARE_RASTER_PRICING_EVIDENCE_V15,
  decideCloudflareUsageReconciliationV15,
  estimateCloudflareRasterGenerationNeuronsV15,
  fetchCloudflareDailyNeuronsSnapshotV15,
  fetchCloudflareDailyNeuronsUsedV15,
  reconcileCloudflareRasterUsageV15,
  type CloudflareUsageReconciliationV15,
} from './cloudflareRasterFreeQuotaV15';

const AUTH = { accountId: '0123456789abcdef0123456789abcdef', apiToken: `test-${'x'.repeat(40)}` };
const NOW_IN_WINDOW = Date.parse('2026-11-27T12:00:00.000Z');
// The pricing-evidence window is renewed on its own cycle; derive the
// test timestamps from the evidence object itself so a renewal
// (verifiedAt/reviewAfter advancing) does not strand fixed dates
// outside the new window.
const EVIDENCE_NOW_IN_WINDOW =
  Date.parse(CLOUDFLARE_RASTER_PRICING_EVIDENCE_V15.verifiedAt) + 1;
const EVIDENCE_STALE_AFTER =
  Date.parse(CLOUDFLARE_RASTER_PRICING_EVIDENCE_V15.reviewAfter) + 1;
const EVIDENCE_STALE_BEFORE =
  Date.parse(CLOUDFLARE_RASTER_PRICING_EVIDENCE_V15.verifiedAt) - 1;

function graphqlBody(groups: unknown, extra: Record<string, unknown> = {}) {
  return {
    data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: groups }] } },
    ...extra,
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('cloudflareRasterFreeQuotaV15 pricing evidence', () => {
  it('accepts timestamps inside the verified window', () => {
    expect(() => assertCloudflareRasterPricingEvidenceCurrentV15(EVIDENCE_NOW_IN_WINDOW)).not.toThrow();
  });

  it('fails closed when the pricing evidence is stale', () => {
    expect(() => assertCloudflareRasterPricingEvidenceCurrentV15(EVIDENCE_STALE_AFTER))
      .toThrow('RASTER_PRICING_EVIDENCE_STALE');
    expect(() => assertCloudflareRasterPricingEvidenceCurrentV15(EVIDENCE_STALE_BEFORE))
      .toThrow('RASTER_PRICING_EVIDENCE_STALE');
  });
});

describe('cloudflareRasterFreeQuotaV15 estimate', () => {
  it('reserves above the published 104.20 Neurons for a 1024x1024 generation', () => {
    // First output megapixel is a flat 104.20 Neurons -> ceil 105.
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 1024, height: 1024 })).toBe(105);
  });

  it('charges the flat first megapixel even for small images', () => {
    // Regression: the retired per-tile rates reserved only 32 Neurons for
    // 256x256/512x512, below the flat 104.20 first-megapixel charge.
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 512, height: 512 })).toBe(105);
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 768, height: 1024 })).toBe(105);
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 256, height: 256 })).toBe(105);
    // 2048x2048 = 4 MP (1 MP = 1024x1024) -> 4 x 104.20 = 416.80 -> 417.
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 2048, height: 2048 })).toBe(417);
  });

  it('adds reference-image megapixels for edits', () => {
    expect(estimateCloudflareRasterGenerationNeuronsV15({
      width: 1024,
      height: 1024,
      referenceImages: [{ width: 320, height: 240 }],
    })).toBe(126); // 104.20 output + 21.48 input (rounded up to 1 MP) = 125.68 -> 126
  });

  it('prices the 9B model with the flat first-megapixel charge', () => {
    const model = '@cf/black-forest-labs/flux-2-klein-9b' as const;
    // 1024x1024 = 1.048576 MP: 1363.64 + 0.048576 x 181.82 = 1372.47 -> 1373.
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 1024, height: 1024, model })).toBe(1373);
    // The first megapixel is flat: a small image costs the same first-MP charge.
    expect(estimateCloudflareRasterGenerationNeuronsV15({ width: 512, height: 512, model })).toBe(1364);
    // Reference images add per-megapixel input charges: +0.25 MP x 181.82 = 45.46.
    expect(estimateCloudflareRasterGenerationNeuronsV15({
      width: 512, height: 512, model, referenceImages: [{ width: 500, height: 500 }],
    })).toBe(1410);
  });
});

describe('cloudflareRasterFreeQuotaV15 daily usage reader', () => {
  it('sums neuron usage across adaptive groups for today (UTC)', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(graphqlBody([
      { count: 3, sum: { totalNeurons: 120.5 } },
      { count: 1, sum: { totalNeurons: 30 } },
    ]))) as unknown as typeof fetch;

    await expect(fetchCloudflareDailyNeuronsUsedV15(AUTH, fetchMock, NOW_IN_WINDOW))
      .resolves.toEqual({ date: '2026-11-27', usedNeurons: 150.5, requests: 4 });
  });

  it('treats an empty group list as zero measured usage', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(graphqlBody([]))) as unknown as typeof fetch;
    await expect(fetchCloudflareDailyNeuronsUsedV15(AUTH, fetchMock, NOW_IN_WINDOW))
      .resolves.toEqual({ date: '2026-11-27', usedNeurons: 0, requests: 0 });
  });

  it('reads an empty group list as unmeasured in the snapshot reader', async () => {
    // The legacy numeric reader above keeps mapping an empty
    // aggregation to zero for its existing consumers, but the snapshot
    // reader keeps the distinction the reconciliation path depends on:
    // no groups means the analytics have not measured anything yet —
    // the absence of a measurement, not a measured zero.
    const fetchMock = vi.fn(async () => jsonResponse(graphqlBody([]))) as unknown as typeof fetch;
    await expect(fetchCloudflareDailyNeuronsSnapshotV15(AUTH, fetchMock, NOW_IN_WINDOW))
      .resolves.toEqual({ date: '2026-11-27', usedNeurons: null, requests: null });

    // A group that is present with a zero total is a measured zero and
    // stays the number 0 in the snapshot as well.
    const zeroGroup = vi.fn(async () => jsonResponse(graphqlBody([
      { count: 0, sum: { totalNeurons: 0 } },
    ]))) as unknown as typeof fetch;
    await expect(fetchCloudflareDailyNeuronsSnapshotV15(AUTH, zeroGroup, NOW_IN_WINDOW))
      .resolves.toEqual({ date: '2026-11-27', usedNeurons: 0, requests: 0 });
  });

  it('queries the live-verified aiInferenceAdaptiveGroups dataset and aggregates the real response shape', async () => {
    // Regression for the production 503 CLOUDFLARE_DAILY_USAGE_UNVERIFIED:
    // the reader previously queried `workersAiRequestsAdaptiveGroups` with
    // `sum { neurons requestCount }`, none of which exist in the live schema
    // (confirmed by GraphQL introspection on 2026-11-07). The real shape is
    // groups of { count, sum { totalNeurons } } under aiInferenceAdaptiveGroups.
    let sentBody: { query?: string; variables?: Record<string, unknown> } = {};
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as typeof sentBody;
      return jsonResponse(graphqlBody([
        { count: 2, sum: { totalNeurons: 220.25 } },
        { count: 5, sum: { totalNeurons: 40 } },
      ]));
    }) as unknown as typeof fetch;

    await expect(fetchCloudflareDailyNeuronsUsedV15(AUTH, fetchMock, NOW_IN_WINDOW))
      .resolves.toEqual({ date: '2026-11-27', usedNeurons: 260.25, requests: 7 });
    expect(sentBody.query).toContain('aiInferenceAdaptiveGroups');
    expect(sentBody.query).toContain('date_geq: $date');
    expect(sentBody.query).toContain('date_leq: $date');
    expect(sentBody.query).not.toContain('workersAiRequestsAdaptiveGroups');
    expect(sentBody.variables).toEqual({ accountTag: AUTH.accountId, date: '2026-11-27' });
  });

  it.each([
    ['graphql errors', graphqlBody([], { errors: [{ message: 'bad field' }] })],
    ['missing accounts', { data: { viewer: { accounts: [] } } }],
    ['missing groups', { data: { viewer: { accounts: [{}] } } }],
    ['legacy field name only', {
      data: {
        viewer: {
          accounts: [{
            workersAiRequestsAdaptiveGroups: [{ sum: { totalNeurons: 10, requestCount: 1 } }],
          }],
        },
      },
    }],
    ['non-numeric neurons', graphqlBody([{ sum: { totalNeurons: 'many' } }])],
    ['negative neurons', graphqlBody([{ sum: { totalNeurons: -1 } }])],
    ['conflicting neuron fields', graphqlBody([{ sum: { totalNeurons: 10, neurons: 11 } }])],
  ])('fails closed on %s', async (_label, body) => {
    const fetchMock = vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch;
    await expect(fetchCloudflareDailyNeuronsUsedV15(AUTH, fetchMock, NOW_IN_WINDOW))
      .rejects.toThrow('CLOUDFLARE_DAILY_USAGE_UNVERIFIED');
  });

  it('fails closed on HTTP errors and transport failures', async () => {
    const httpFailure = vi.fn(async () => jsonResponse({}, 403)) as unknown as typeof fetch;
    await expect(fetchCloudflareDailyNeuronsUsedV15(AUTH, httpFailure, NOW_IN_WINDOW))
      .rejects.toThrow('CLOUDFLARE_DAILY_USAGE_UNVERIFIED');

    const transportFailure = vi.fn(async () => { throw new Error('socket reset'); }) as unknown as typeof fetch;
    await expect(fetchCloudflareDailyNeuronsUsedV15(AUTH, transportFailure, NOW_IN_WINDOW))
      .rejects.toThrow('CLOUDFLARE_DAILY_USAGE_UNVERIFIED');
  });
});

describe('cloudflareRasterFreeQuotaV15 reconciliation', () => {
  function usageFetch(values: number[]) {
    let index = 0;
    return vi.fn(async () => {
      const used = values[Math.min(index, values.length - 1)];
      index += 1;
      return jsonResponse(graphqlBody([{ count: 1, sum: { totalNeurons: used } }]));
    }) as unknown as typeof fetch;
  }

  it('reconciles when the measured delta is positive and within the reserve', async () => {
    const fetchMock = usageFetch([240]);
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 3, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: true, observedDeltaNeurons: 140, finalUsedNeurons: 240, requests: 1 });
  });

  it('keeps polling through analytics lag until the delta appears', async () => {
    const fetchMock = usageFetch([100, 100, 260]);
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 4, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: true, observedDeltaNeurons: 160, requests: 3 });
  });

  it('does not reconcile when usage never moves', async () => {
    const fetchMock = usageFetch([100]);
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 2, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: false, observedDeltaNeurons: 0, requests: 2 });
  });

  it('fails immediately when the delta exceeds the reserved bound', async () => {
    const fetchMock = usageFetch([5_100]);
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 5, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: false, observedDeltaNeurons: 5_000, requests: 1 });
  });

  it('survives transport failures during polling without throwing', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 2, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: false, observedDeltaNeurons: null, requests: 2 });
  });

  it('does not manufacture a delta from empty aggregation reads', async () => {
    // Production R18 retry shape (2026-11-26): the baseline read was a
    // real 3,719.6, and every polling read then returned an aggregation
    // with no groups. Read as zero, those empty reads recorded a
    // -3,719.6 observed delta; as unmeasured reads they are no
    // observation at all, and the aggregate simply stays unobserved.
    const fetchMock = vi.fn(async () => jsonResponse(graphqlBody([]))) as unknown as typeof fetch;
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 3719.6, 1146, fetchMock, { attempts: 3, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: false, observedDeltaNeurons: null, finalUsedNeurons: null, requests: 3 });
  });

  it('keeps polling through empty aggregation reads until a measured delta appears', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return calls < 3
        ? jsonResponse(graphqlBody([]))
        : jsonResponse(graphqlBody([{ count: 1, sum: { totalNeurons: 260 } }]));
    }) as unknown as typeof fetch;
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 4, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: true, observedDeltaNeurons: 160, finalUsedNeurons: 260, requests: 3 });
  });

  it('keeps a measured reading when later reads come back empty', async () => {
    // The measured zero-delta reading is an observation; the empty
    // reads after it must not erase it back to "never observed".
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? jsonResponse(graphqlBody([{ count: 1, sum: { totalNeurons: 100 } }]))
        : jsonResponse(graphqlBody([]));
    }) as unknown as typeof fetch;
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 100, 382, fetchMock, { attempts: 3, delayMs: 0 }))
      .resolves.toMatchObject({ reconciled: false, observedDeltaNeurons: 0, finalUsedNeurons: 100, requests: 3 });
  });
});

describe('cloudflareRasterFreeQuotaV15 reconciliation decision', () => {
  const RESERVE = 576;
  const reconciled = (delta: number): CloudflareUsageReconciliationV15 => ({
    reconciled: true, observedDeltaNeurons: delta, finalUsedNeurons: 100 + delta, requests: 1,
  });
  const unreconciled = (delta: number | null): CloudflareUsageReconciliationV15 => ({
    reconciled: false,
    observedDeltaNeurons: delta,
    finalUsedNeurons: delta === null ? null : 100 + delta,
    requests: 2,
  });

  it('delivers on the per-request reports as primary evidence, even when the aggregate also reconciled', () => {
    expect(decideCloudflareUsageReconciliationV15(reconciled(140), RESERVE, [140, 35]))
      .toMatchObject({ deliver: true, method: 'per-request-reported', totalReportedNeurons: 175, reason: 'per-request-reported-within-reserve' });
  });

  it('delivers on the aggregate path as secondary evidence when per-request reports are absent', () => {
    expect(decideCloudflareUsageReconciliationV15(reconciled(140), RESERVE, [null, null]))
      .toMatchObject({ deliver: true, method: 'aggregate-delta', totalReportedNeurons: null, reason: 'aggregate-reconciled' });
  });

  it('delivers on the aggregate path as secondary evidence when the reported total exceeds the reserve', () => {
    expect(decideCloudflareUsageReconciliationV15(reconciled(140), RESERVE, [400, 300]))
      .toMatchObject({ deliver: true, method: 'aggregate-delta', totalReportedNeurons: 700, reason: 'aggregate-reconciled' });
  });

  it('delivers on the aggregate path as secondary evidence when the reported total is implausibly zero', () => {
    expect(decideCloudflareUsageReconciliationV15(reconciled(140), RESERVE, [0, 0]))
      .toMatchObject({ deliver: true, method: 'aggregate-delta', totalReportedNeurons: 0, reason: 'aggregate-reconciled' });
  });

  it('delivers on per-request reports when the aggregate delta has not appeared yet', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(0), RESERVE, [126.5, 34.34]))
      .toMatchObject({ deliver: true, method: 'per-request-reported', totalReportedNeurons: 160.84, reason: 'per-request-reported-within-reserve' });
  });

  it('delivers on complete per-request reports even when the aggregate delta lands far over the reserve', () => {
    // Production batch shape (2026-11-07): the delta that lands inside one
    // request's window is the accumulated backlog of earlier requests, so
    // it exceeds a single request's reserve without anything being wrong.
    // The aggregate cannot attribute consumption, so it cannot veto the
    // request's own complete, in-bounds reports.
    expect(decideCloudflareUsageReconciliationV15(unreconciled(5_000), RESERVE, [140, 35]))
      .toMatchObject({ deliver: true, method: 'per-request-reported', totalReportedNeurons: 175, reason: 'per-request-reported-within-reserve' });
  });

  it('delivers on complete per-request reports even when the aggregate moved backwards', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(-100), RESERVE, [140, 35]))
      .toMatchObject({ deliver: true, method: 'per-request-reported', totalReportedNeurons: 175 });
  });

  it('delivers on complete per-request reports even when no aggregate read succeeded', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(null), RESERVE, [140, 35]))
      .toMatchObject({ deliver: true, method: 'per-request-reported', totalReportedNeurons: 175 });
  });

  it('delivers on complete per-request reports even on a positive unreconciled delta', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(50), RESERVE, [140, 35]))
      .toMatchObject({ deliver: true, method: 'per-request-reported', totalReportedNeurons: 175 });
  });

  it('fails closed when any call of the request did not report usage and the aggregate cannot carry it', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(0), RESERVE, [140, null]))
      .toMatchObject({ deliver: false, method: null, totalReportedNeurons: null, reason: 'per-request-usage-incomplete' });
    expect(decideCloudflareUsageReconciliationV15(unreconciled(0), RESERVE, []))
      .toMatchObject({ deliver: false, method: null, reason: 'per-request-usage-incomplete' });
    expect(decideCloudflareUsageReconciliationV15(unreconciled(5_000), RESERVE, [140, null]))
      .toMatchObject({ deliver: false, method: null, reason: 'per-request-usage-incomplete' });
    expect(decideCloudflareUsageReconciliationV15(unreconciled(null), RESERVE, [140, null]))
      .toMatchObject({ deliver: false, method: null, reason: 'per-request-usage-incomplete' });
    expect(decideCloudflareUsageReconciliationV15(unreconciled(50), RESERVE, [140, null]))
      .toMatchObject({ deliver: false, method: null, reason: 'per-request-usage-incomplete' });
  });

  it('fails closed when the reported total exceeds the reserve and the aggregate cannot carry it', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(0), RESERVE, [400, 300]))
      .toMatchObject({ deliver: false, method: null, totalReportedNeurons: 700, reason: 'per-request-usage-over-reserve' });
  });

  it('fails closed without an injected fetch (B4a: no default sender)', async () => {
    await expect(fetchCloudflareDailyNeuronsSnapshotV15(AUTH, undefined as unknown as typeof fetch))
      .rejects.toThrow('IMAGE_FETCH_NOT_INJECTED');
    await expect(reconcileCloudflareRasterUsageV15(AUTH, 0, 100, undefined as unknown as typeof fetch))
      .rejects.toThrow('IMAGE_FETCH_NOT_INJECTED');
  });

  it('fails closed when the reported total is implausibly zero and the aggregate cannot carry it', () => {
    expect(decideCloudflareUsageReconciliationV15(unreconciled(0), RESERVE, [0, 0]))
      .toMatchObject({ deliver: false, method: null, reason: 'per-request-usage-implausible' });
  });
});

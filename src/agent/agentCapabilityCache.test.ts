import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_CAPABILITY_CACHE_TTL_MS,
  clearAgentCapabilityCache,
  fetchAgentCapability,
  getCachedAgentCapability,
  prefetchAgentCapability,
} from './agentCapabilityCache';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

function readyStatus() {
  return {
    ready: true,
    approvalSigningConfigured: true,
    replayProtectionConfigured: true,
    browserApprovalEnabled: false,
    attachmentsEnabled: true,
    freeOnly: true,
    costUsd: 0,
    paidFallbackEnabled: false,
  };
}

beforeEach(() => {
  clearAgentCapabilityCache();
});

afterEach(() => {
  clearAgentCapabilityCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('agentCapabilityCache (lane C)', () => {
  it('returns null before any check and after the TTL (fail closed)', async () => {
    expect(getCachedAgentCapability()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => json(readyStatus())));
    const capability = await fetchAgentCapability();
    expect(capability.ready).toBe(true);
    const now = Date.now();
    expect(getCachedAgentCapability(now)).toEqual(capability);
    expect(getCachedAgentCapability(now + AGENT_CAPABILITY_CACHE_TTL_MS + 1)).toBeNull();
  });

  it('deduplicates concurrent checks into one request', async () => {
    let resolveFetch: ((response: Response) => void) | null = null;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const first = fetchAgentCapability();
    const second = fetchAgentCapability();
    prefetchAgentCapability();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveFetch!(json(readyStatus()));
    await expect(first).resolves.toMatchObject({ ready: true });
    await expect(second).resolves.toMatchObject({ ready: true });
  });

  it('prefetch is a no-op while the cache is fresh', async () => {
    const fetchMock = vi.fn(async () => json(readyStatus()));
    vi.stubGlobal('fetch', fetchMock);
    await fetchAgentCapability();
    prefetchAgentCapability();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('clears the cache when a recheck fails (fail closed)', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      if (calls === 1) return json(readyStatus());
      throw new Error('network unavailable');
    }));
    await fetchAgentCapability();
    expect(getCachedAgentCapability()).not.toBeNull();
    await expect(fetchAgentCapability()).rejects.toThrow('network unavailable');
    expect(getCachedAgentCapability()).toBeNull();
  });

  it('parses missing fields to the unavailable side', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({})));
    const capability = await fetchAgentCapability();
    expect(capability.ready).toBe(false);
    expect(capability.freeOnly).toBe(false);
    expect(capability.costUsd).toBe(-1);
    expect(capability.paidFallbackEnabled).toBe(false);
  });

  it('treats a non-ok status response as unavailable and caches nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ready: true }, 503)));
    await expect(fetchAgentCapability()).rejects.toThrow('AGENT_STATUS_UNAVAILABLE');
    expect(getCachedAgentCapability()).toBeNull();
  });
});

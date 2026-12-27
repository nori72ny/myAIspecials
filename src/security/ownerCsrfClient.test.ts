import { describe, expect, it, vi } from 'vitest';
import { fetchOwnerCsrfToken, ownerCsrfHeaders, requestInteropSession } from './ownerCsrfClient';

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
}) as Response;

describe('ownerCsrfClient', () => {
  it('returns the token only when authenticated', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ authenticated: true, csrfToken: 'tok-1' }));
    await expect(fetchOwnerCsrfToken(fetchImpl as typeof fetch)).resolves.toBe('tok-1');
    expect(fetchImpl).toHaveBeenCalledWith('/api/owner/session/status', expect.objectContaining({ credentials: 'same-origin' }));
  });

  it('returns undefined when auth is disabled (503), unauthenticated, or malformed', async () => {
    await expect(fetchOwnerCsrfToken((async () => jsonResponse({ code: 'OWNER_AUTH_DISABLED' }, 503)) as typeof fetch)).resolves.toBeUndefined();
    await expect(fetchOwnerCsrfToken((async () => jsonResponse({ authenticated: false })) as typeof fetch)).resolves.toBeUndefined();
    await expect(fetchOwnerCsrfToken((async () => jsonResponse({ authenticated: true, csrfToken: 42 })) as typeof fetch)).resolves.toBeUndefined();
    await expect(fetchOwnerCsrfToken((async () => { throw new Error('network'); }) as typeof fetch)).resolves.toBeUndefined();
  });

  it('sends the CSRF header on interop session issuance when authenticated', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (url === '/api/owner/session/status') return jsonResponse({ authenticated: true, csrfToken: 'tok-interop' });
      return jsonResponse({ ok: true }, 201);
    });
    const response = await requestInteropSession(['agent.run'], fetchImpl as typeof fetch);
    expect(response.status).toBe(201);
    const issuance = calls.find(([url]) => url === '/api/interop/v1/session');
    expect(issuance).toBeTruthy();
    expect(new Headers(issuance?.[1]?.headers).get('x-origin-csrf')).toBe('tok-interop');
    expect(issuance?.[1]?.credentials).toBe('same-origin');
    expect(JSON.parse(String(issuance?.[1]?.body))).toEqual({ scopes: ['agent.run'] });
  });

  it('sends no CSRF header on interop issuance when auth is disabled (server fail-closed decides)', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (url === '/api/owner/session/status') return jsonResponse({ code: 'OWNER_AUTH_DISABLED' }, 503);
      return jsonResponse({ ok: false, code: 'INTEROP_SESSION_DISABLED' }, 503);
    });
    const response = await requestInteropSession(undefined, fetchImpl as typeof fetch);
    expect(response.status).toBe(503);
    const issuance = calls.find(([url]) => url === '/api/interop/v1/session');
    expect(new Headers(issuance?.[1]?.headers).get('x-origin-csrf')).toBeNull();
  });

  it('builds the header only when a token exists', () => {
    expect(ownerCsrfHeaders('tok-1')).toEqual({ 'x-origin-csrf': 'tok-1' });
    expect(ownerCsrfHeaders(undefined)).toEqual({});
  });
});

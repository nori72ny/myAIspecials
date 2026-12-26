import { describe, expect, it, vi } from 'vitest';
import { fetchOwnerCsrfToken, ownerCsrfHeaders } from './ownerCsrfClient';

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

  it('builds the header only when a token exists', () => {
    expect(ownerCsrfHeaders('tok-1')).toEqual({ 'x-origin-csrf': 'tok-1' });
    expect(ownerCsrfHeaders(undefined)).toEqual({});
  });
});

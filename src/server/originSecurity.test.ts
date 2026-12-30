import { describe, expect, it, vi } from 'vitest';
import { applyOriginSecurityHeaders, requireSafeOriginChatRequest } from './originSecurity';

function runMiddleware(path = '/') {
  const headers = new Map<string, string>();
  const req = { path } as never;
  const res = {
    setHeader: (name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
    },
  } as never;
  const next = vi.fn();
  applyOriginSecurityHeaders({})(req, res, next);
  return { headers, next };
}

describe('applyOriginSecurityHeaders Permissions-Policy', () => {
  it('allows the microphone for this origin only (PR-V3 voice input) and keeps everything else off', () => {
    const { headers, next } = runMiddleware();
    const policy = headers.get('permissions-policy');
    expect(policy).toBe('camera=(self), microphone=(self), geolocation=(), payment=(), usb=()');
    // The microphone grant is scoped to the app's own origin: no wildcard
    // and no cross-origin allowlist entry.
    expect(policy).not.toContain('*');
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('requireSafeOriginChatRequest Sec-Fetch-Site (共通ガード 2026-12-30)', () => {
  function runChat(method: string, headers: Record<string, string> = {}) {
    const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const req = {
      method,
      get: (name: string) => lower.get(name.toLowerCase()),
      is: (types: string[]) => types.includes('application/json'),
    } as never;
    const res = {
      statusCode: 0,
      body: undefined as unknown,
      setHeader: vi.fn(),
      status(code: number) { this.statusCode = code; return this; },
      json(payload: unknown) { this.body = payload; return this; },
    };
    const next = vi.fn();
    requireSafeOriginChatRequest({ APP_URL: 'https://origin-personal.vercel.app' })(req, res as never, next);
    return { next, res };
  }
  const HOST = { host: 'origin-personal.vercel.app' };

  it.each(['cross-site', ' Cross-Site '])(
    'POST Origin欠落＋Sec-Fetch-Site %s は403（ORIGIN_CSRF_ALL_METHODS OFFでも）',
    (value) => {
      const { next, res } = runChat('POST', { ...HOST, 'sec-fetch-site': value });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect((res.body as { code: string }).code).toBe('CROSS_ORIGIN_REQUEST_BLOCKED');
    },
  );

  it.each(['same-origin', 'same-site', 'none'])(
    'POST Origin欠落＋Sec-Fetch-Site %s は従来どおり通過する',
    (value) => {
      const { next, res } = runChat('POST', { ...HOST, 'sec-fetch-site': value });
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBe(0);
    },
  );

  it('POST Origin欠落＋ヘッダ無し（非ブラウザ経路）は通過する', () => {
    const { next } = runChat('POST', { ...HOST });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('POST 同Origin明示ありは cross-site 表示でも既存判定どおり通過する（Origin有り経路は不変）', () => {
    const { next } = runChat('POST', {
      ...HOST,
      origin: 'https://origin-personal.vercel.app',
      'sec-fetch-site': 'cross-site',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('GET は対象外で通過する', () => {
    const { next } = runChat('GET', { ...HOST, 'sec-fetch-site': 'cross-site' });
    expect(next).toHaveBeenCalledTimes(1);
  });
});

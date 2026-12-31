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
  function runChat(method: string, headers: Record<string, string> = {}, env: Record<string, string> = { APP_URL: 'https://origin-personal.vercel.app' }) {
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
    requireSafeOriginChatRequest(env)(req, res as never, next);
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

  it('POST Origin欠落＋Sec-Fetch-Site same-origin は通過する', () => {
    const { next, res } = runChat('POST', { ...HOST, 'sec-fetch-site': 'same-origin' });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(0);
  });

  // M-02: 自アプリのPOSTは same-origin のみ。same-site（サブドメイン）/
  // none（直接入力由来）で Origin が無い要求はブラウザ発として不整合。
  it.each(['same-site', 'none'])(
    'POST Origin欠落＋Sec-Fetch-Site %s は403',
    (value) => {
      const { next, res } = runChat('POST', { ...HOST, 'sec-fetch-site': value });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
    },
  );

  // M-01: 未知値・重複連結値・空値は完全一致でないため fail closed。
  it.each(['cross-site, same-origin', 'same-origin; x=1', '', 'crosssite'])(
    'POST Sec-Fetch-Site 不正値 %j は403',
    (value) => {
      const { next, res } = runChat('POST', { ...HOST, 'sec-fetch-site': value });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
    },
  );

  it('POST Origin欠落＋ヘッダ無し（非ブラウザ経路）は通過する', () => {
    const { next } = runChat('POST', { ...HOST });
    expect(next).toHaveBeenCalledTimes(1);
  });

  // M-01: 同Host Origin と cross-site/same-site/none は矛盾するため403。
  it.each(['cross-site', 'same-site', 'none'])(
    'POST 同Origin明示＋Sec-Fetch-Site %s（矛盾）は403',
    (value) => {
      const { next, res } = runChat('POST', {
        ...HOST,
        origin: 'https://origin-personal.vercel.app',
        'sec-fetch-site': value,
      });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
    },
  );

  it('POST APP_URL設定Origin（別Host）＋cross-site は設定済み越境経路として通過する', () => {
    const { next } = runChat('POST', {
      host: 'api.example',
      origin: 'https://origin-personal.vercel.app',
      'sec-fetch-site': 'cross-site',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  // M-03: DELETE等の変更系も共通ガード対象（JSON必須は課さない）。
  it.each(['PUT', 'PATCH', 'DELETE'])(
    '%s Origin欠落＋cross-site は403',
    (method) => {
      const { next, res } = runChat(method, { ...HOST, 'sec-fetch-site': 'cross-site' });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
    },
  );

  it('DELETE 越境Originは403、同Origin／Origin欠落単独は通過する', () => {
    expect(runChat('DELETE', { ...HOST, origin: 'https://evil.example' }).res.statusCode).toBe(403);
    expect(runChat('DELETE', { ...HOST, origin: 'https://origin-personal.vercel.app', 'sec-fetch-site': 'same-origin' }).next).toHaveBeenCalledTimes(1);
    expect(runChat('DELETE', { ...HOST }).next).toHaveBeenCalledTimes(1);
  });

  // N-04（外部8.55/10後）: 安全メソッドも対象。status/runs等のGETは
  // 枠消費・情報面のため、越境ブラウザ発（img/navigation）は403。
  // ヘッダ無し非ブラウザ・same-origin fetchは従来どおり通過。
  it.each(['GET', 'HEAD', 'OPTIONS'])(
    '%s Origin欠落＋Sec-Fetch-Site cross-site は403',
    (method) => {
      const { next, res } = runChat(method, { ...HOST, 'sec-fetch-site': 'cross-site' });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
    },
  );

  it('GET same-origin fetch／ヘッダ無しは通過、越境Origin明示は403', () => {
    expect(runChat('GET', { ...HOST, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }).next).toHaveBeenCalledTimes(1);
    expect(runChat('GET', { ...HOST }).next).toHaveBeenCalledTimes(1);
    expect(runChat('GET', { ...HOST, origin: 'https://evil.example' }).res.statusCode).toBe(403);
  });

  // N-01: Sec-Fetch-Site 以外の fetch metadata 矛盾も塞ぐ。
  // フォーム（navigate）・img等（no-cors/非empty dest）・User付きは
  // API fetch ではない。Site欠落でも Mode/Dest が示せば403。
  it.each([
    { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' },
    { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'image' },
    { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'websocket', 'sec-fetch-dest': 'empty' },
    { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'sec-fetch-user': '?1' },
    { 'sec-fetch-mode': 'bogus' },
  ])('POST fetch metadata 矛盾 %j は403', (headers) => {
    const { next, res } = runChat('POST', { ...HOST, ...headers });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('POST Site欠落でも Mode cors＋Dest empty（部分対応ブラウザ）はOrigin判定で通過する', () => {
    const { next } = runChat('POST', {
      ...HOST,
      origin: 'https://origin-personal.vercel.app',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  // N-02: Origin は直列化形式のみ。http同Host（非localhost）・
  // path/query/userinfo付き・制御文字混入は403。http localhostは可。
  it.each([
    'http://origin-personal.vercel.app',
    'https://origin-personal.vercel.app/path',
    'https://origin-personal.vercel.app/?x=1',
    'https://user@origin-personal.vercel.app',
    'https://origin-personal.vercel.app, https://evil.example',
    'ftp://origin-personal.vercel.app',
  ])('POST 非正規Origin %s は403', (origin) => {
    const { next, res } = runChat('POST', { ...HOST, origin, 'sec-fetch-site': 'same-origin' });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('POST http localhost Origin（開発経路）は通過する', () => {
    const { next } = runChat('POST', {
      host: 'localhost:5173',
      origin: 'http://localhost:5173',
      'sec-fetch-site': 'same-origin',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  // 外部8.42/10是正: APP_URL例外の実Host境界とFetch Metadata矛盾の
  // 攻撃テスト行列。same-origin申告＋別Host Origin（APP_URL含む）は
  // 矛盾として403。none＋APP_URLも例外対象外で403。same-site＋
  // APP_URL（https）は設定済み越境経路として通過を固定する。
  it('POST same-origin申告＋APP_URL別Host Origin（矛盾）は403', () => {
    const { next, res } = runChat('POST', {
      host: 'api.example',
      origin: 'https://origin-personal.vercel.app',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
    });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('POST APP_URL別Host Origin＋same-siteは通過、noneは403', () => {
    const base = { host: 'api.example', origin: 'https://origin-personal.vercel.app' };
    expect(runChat('POST', { ...base, 'sec-fetch-site': 'same-site' }).next).toHaveBeenCalledTimes(1);
    expect(runChat('POST', { ...base, 'sec-fetch-site': 'none' }).res.statusCode).toBe(403);
  });

  // http降格: APP_URLがhttp非localhostでも越境例外にならない。
  // cross-site申告でもヘッダ無しでも403（設定ミスで例外が広がらない）。
  it('POST APP_URL http降格（非localhost）は例外にならず403', () => {
    const env = { APP_URL: 'http://app.example' };
    const base = { host: 'api.example', origin: 'http://app.example' };
    expect(runChat('POST', { ...base, 'sec-fetch-site': 'cross-site' }, env).res.statusCode).toBe(403);
    expect(runChat('POST', base, env).res.statusCode).toBe(403);
  });

  // ヘッダ無し非ブラウザ境界の固定: APP_URL https Origin明示は
  // ガードを通過する（認証・トークン等の本体判定は後段の責務。
  // ブラウザはOriginを偽装できず、越境はSec-Fetchで塞ぐ）。
  it('POST ヘッダ無し＋APP_URL https Originは通過する（非ブラウザ境界）', () => {
    const { next } = runChat('POST', {
      host: 'api.example',
      origin: 'https://origin-personal.vercel.app',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it.each(['null', 'https://origin-personal.vercel.app:443/path', ' https://origin-personal.vercel.app'])(
    'POST 不正Origin %j は403',
    (origin) => {
      expect(runChat('POST', { ...HOST, origin }).res.statusCode).toBe(403);
    },
  );

  it('POST 既定ポート明示・Host大文字の同Originは通過する', () => {
    const { next } = runChat('POST', {
      host: 'ORIGIN-PERSONAL.VERCEL.APP',
      origin: 'https://origin-personal.vercel.app:443',
      'sec-fetch-site': 'same-origin',
    });
    expect(next).toHaveBeenCalledTimes(1);
  });
});

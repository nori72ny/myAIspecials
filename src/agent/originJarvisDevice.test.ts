import { describe, expect, it } from 'vitest';
import { resolveJarvisDevice } from './originJarvisDevice';

const UA = {
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  pixel: 'Mozilla/5.0 (Linux; Android 14; Pixel 9a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  chromeos: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
};

describe('jarvis device resolution', () => {
  it('iPad明示UAはipad（移動のみ表示）', () => {
    const r = resolveJarvisDevice({ userAgent: UA.ipad, platform: 'iPad', maxTouchPoints: 5 });
    expect(r.device).toBe('ipad');
    expect(r.capabilityLabel).toContain('移動と読み取りのみ');
  });

  it('iPadOSデスクトップUA（Macintosh+タッチ>1）はipadに落としPC能力を与えない', () => {
    const r = resolveJarvisDevice({ userAgent: UA.ipadDesktop, platform: 'MacIntel', maxTouchPoints: 5 });
    expect(r.device).toBe('ipad');
    expect(r.reason).toBe('ipad_desktop_ua_touch');
  });

  it('Pixel（Android）はandroid', () => {
    const r = resolveJarvisDevice({ userAgent: UA.pixel, platform: 'Linux armv8l', maxTouchPoints: 5 });
    expect(r.device).toBe('android');
    expect(r.capabilityLabel).toContain('コード実行はできません');
  });

  it('Windows / Mac（タッチなし）/ Linux / ChromeOS はpc', () => {
    expect(resolveJarvisDevice({ userAgent: UA.windows, platform: 'Win32', maxTouchPoints: 0 }).device).toBe('pc');
    expect(resolveJarvisDevice({ userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 0 }).device).toBe('pc');
    expect(resolveJarvisDevice({ userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 1 }).device).toBe('pc');
    expect(resolveJarvisDevice({ userAgent: UA.linux, platform: 'Linux x86_64', maxTouchPoints: 0 }).device).toBe('pc');
    expect(resolveJarvisDevice({ userAgent: UA.chromeos, platform: 'Linux x86_64', maxTouchPoints: 0 }).device).toBe('pc');
  });

  it('iPhoneはPCへ落とさず開始しない（fail-closed）', () => {
    const r = resolveJarvisDevice({ userAgent: UA.iphone, platform: 'iPhone', maxTouchPoints: 5 });
    expect(r.device).toBeNull();
    expect(r.reason).toBe('device_unsupported_iphone');
  });

  it('信号なし・未知UAは開始しない', () => {
    expect(resolveJarvisDevice({}).device).toBeNull();
    expect(resolveJarvisDevice({ userAgent: '', platform: '', maxTouchPoints: 0 }).reason).toBe('device_signals_missing');
    expect(resolveJarvisDevice({ userAgent: 'SomeBot/1.0', platform: '', maxTouchPoints: 0 }).reason).toBe('device_unknown');
    expect(resolveJarvisDevice({ userAgent: null, platform: null, maxTouchPoints: null }).device).toBeNull();
  });

  it('矛盾する信号（iPad+Android）は開始しない', () => {
    const r = resolveJarvisDevice({ userAgent: `${UA.ipad} Android`, platform: 'iPad', maxTouchPoints: 5 });
    expect(r.device).toBeNull();
    expect(r.reason).toBe('device_signals_conflicting');
  });

  it('Androidタブレット（Mobileなし）もandroid', () => {
    const ua = 'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
    expect(resolveJarvisDevice({ userAgent: ua, platform: 'Linux armv8l', maxTouchPoints: 10 }).device).toBe('android');
  });

  it('タッチ付きWindowsノートはpcのまま（タッチだけで降格しない）', () => {
    expect(resolveJarvisDevice({ userAgent: UA.windows, platform: 'Win32', maxTouchPoints: 10 }).device).toBe('pc');
  });

  it('platform単独のLinux armv8lはPCにしない（Android系platform）', () => {
    expect(resolveJarvisDevice({ userAgent: '', platform: 'Linux armv8l', maxTouchPoints: 5 }).device).toBeNull();
  });

  it('ファズ: どんなUAでもpcになるのはPC信号があるときだけ', () => {
    const tokens = ['iPad', 'Android', 'iPhone', 'Windows NT', 'Macintosh', 'CrOS', 'Linux', 'X11', 'Mobile', 'Safari', ''];
    let seed = 123456789;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let pcCount = 0;
    for (let i = 0; i < 20000; i += 1) {
      const ua = Array.from({ length: 4 }, () => tokens[Math.floor(rand() * tokens.length)]).join(' ');
      const touch = Math.floor(rand() * 11);
      const r = resolveJarvisDevice({ userAgent: ua, platform: '', maxTouchPoints: touch });
      if (r.device === 'pc') {
        pcCount += 1;
        expect(/\biPad\b|\bAndroid\b|\biPhone\b/.test(ua)).toBe(false);
        expect(/\bMacintosh\b/.test(ua) && touch > 1).toBe(false);
      }
      if (/\biPad\b/.test(ua) && !/\bAndroid\b|\biPhone\b/.test(ua)) expect(r.device).toBe('ipad');
    }
    expect(pcCount).toBeGreaterThan(0);
  });
});

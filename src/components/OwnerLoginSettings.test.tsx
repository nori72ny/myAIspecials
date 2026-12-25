// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OwnerLoginSettings from './OwnerLoginSettings';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function jsonResponse(status: number, body: Record<string, unknown>) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('OwnerLoginSettings (S5)', () => {
  it('shows the reason while owner sign-in is disabled (503), never silent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(503, { ok: false, code: 'OWNER_AUTH_DISABLED', authenticated: false })));
    render(<OwnerLoginSettings language="ja" />);
    expect(await screen.findByText(/本人ログインは現在有効になっていません/)).toBeTruthy();
    expect(screen.queryByLabelText('パスフレーズ')).toBeNull();
  });

  it('logs in with the passphrase field, clears it, then logs out', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/status')) return jsonResponse(200, { ok: true, authenticated: false });
      if (url.endsWith('/login')) return jsonResponse(200, { ok: true, authenticated: true, expiresAt: Date.now() + 1000 });
      if (url.endsWith('/logout')) return jsonResponse(200, { ok: true, authenticated: false });
      throw new Error(url);
    }));
    render(<OwnerLoginSettings language="ja" />);
    const input = await screen.findByLabelText('パスフレーズ') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'test-passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'ログインする' }));
    expect(await screen.findByText(/ログイン中です/)).toBeTruthy();
    const loginCall = calls.find((c) => c.url.endsWith('/login'));
    expect(JSON.parse(String(loginCall?.init?.body))).toEqual({ passphrase: 'test-passphrase' });
    fireEvent.click(screen.getByRole('button', { name: 'ログアウトする' }));
    expect(await screen.findByText(/現在ログインしていません/)).toBeTruthy();
    expect((screen.getByLabelText('パスフレーズ') as HTMLInputElement).value).toBe('');
  });

  it('shows recovery guidance and shadow-phase note while signed out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { ok: true, authenticated: false })));
    render(<OwnerLoginSettings language="ja" />);
    expect(await screen.findByText(/この画面からは復旧できません/)).toBeTruthy();
    expect(screen.getByText(/通常の利用に影響はありません/)).toBeTruthy();
  });

  it('shows a plain rate-limit notice on 429', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/status')
      ? jsonResponse(200, { ok: true, authenticated: false })
      : jsonResponse(429, { ok: false, code: 'OWNER_AUTH_RATE_LIMITED' })));
    render(<OwnerLoginSettings language="ja" />);
    const input = await screen.findByLabelText('パスフレーズ');
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'ログインする' }));
    await waitFor(() => expect(screen.getByText(/試行が多すぎます/)).toBeTruthy());
  });

  it('shows a plain error on a wrong passphrase (401) and stays signed out', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/status')
      ? jsonResponse(200, { ok: true, authenticated: false })
      : jsonResponse(401, { ok: false, code: 'OWNER_AUTH_FAILED' })));
    render(<OwnerLoginSettings language="ja" />);
    const input = await screen.findByLabelText('パスフレーズ');
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'ログインする' }));
    await waitFor(() => expect(screen.getByText('パスフレーズが違います。')).toBeTruthy());
    expect(screen.getByText(/現在ログインしていません/)).toBeTruthy();
  });
});

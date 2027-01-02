// @vitest-environment jsdom
// 準備用（PR #1853レーン、未push）: 即時失敗でも描画中表示を捕捉できることの実証。
// Preview実画面では同じ考え方を「応答を遅らせる経路遮断」か
// 「送信前にMutationObserverを仕掛けて表示履歴を記録する」で行う（REPORT参照）。
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';

function requestPath(input: RequestInfo | URL): string {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(rawUrl, 'http://localhost').pathname;
}

describe('image wait capture under instant failure (prep)', () => {
  afterEach(cleanup);

  it('records the drawing pill via MutationObserver even when generation fails instantly', async () => {
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      const pill = document.querySelector('[data-testid="origin-orin-presence-status"]');
      const text = pill?.textContent ?? '';
      if (text && seen[seen.length - 1] !== text) seen.push(text);
      const body = document.body.textContent ?? '';
      if (body.includes('絵を描いています') && !seen.some((s) => s.includes('絵を描いています'))) {
        seen.push('BODY:絵を描いています');
      }
    });
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (requestPath(input) === '/api/generate-image') {
        attempts += 1;
        // 即時失敗: 遅延なしで503を返す
        return new Response(JSON.stringify({ code: 'RASTER_GENERATION_FAILED', retryable: true }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<App language="ja" />);
      observer.observe(document.body, { childList: true, characterData: true, subtree: true });
      fireEvent.change(screen.getByTestId('origin-home-request'), {
        target: { value: '赤いりんごのイラストを描いてください' },
      });
      fireEvent.click(screen.getByTestId('start-request-button'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('生成の途中で止まってしまいました');
      }, { timeout: 8_000 });
      observer.disconnect();
      expect(attempts).toBe(1);
      // 即時失敗でも、失敗表示の前に描画中表示が一度はDOMに出ていたことを記録で示す
      expect(seen.some((s) => s.includes('絵を描いています'))).toBe(true);
    } finally {
      observer.disconnect();
      vi.unstubAllGlobals();
    }
  });
});

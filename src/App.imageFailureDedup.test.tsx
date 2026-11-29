// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';

function requestPath(input: RequestInfo | URL): string {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(rawUrl, 'http://localhost').pathname;
}

const PROMPT = '青い空と白い雲とひまわり畑のイラストを描いてください';

// DR-P12 (Q16-03): a failed image send restored the draft into the
// composer while the user turn stayed in the history, so re-sending
// the draft posted the same utterance twice (production d43273a1,
// post-deploy inspection). An unchanged re-send of the restored
// draft now reuses the failed turn instead of adding a second one.
describe('failed image send keeps one copy of the user turn (DR-P12)', () => {
  afterEach(cleanup);

  it('restores the draft over the kept failed turn, and a re-send reuses that turn', async () => {
    let generationAttempts = 0;
    let resolveSecondAttempt: ((response: Response) => void) | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (requestPath(input) === '/api/generate-image') {
        generationAttempts += 1;
        if (generationAttempts === 1) {
          return new Response(JSON.stringify({ code: 'PROVIDER_UNAVAILABLE', message: '画像生成Providerが未構成です。' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        // Second attempt stays in flight so the in-flight history can
        // be inspected.
        return new Promise<Response>((resolve) => { resolveSecondAttempt = resolve; });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<App language="ja" />);
      const composer = screen.getByTestId('origin-home-request') as HTMLTextAreaElement;
      fireEvent.change(composer, { target: { value: PROMPT } });
      fireEvent.click(screen.getByTestId('start-request-button'));

      // The failure settles: the draft is back in the (conversation)
      // composer, and the history holds exactly one copy of the turn.
      await waitFor(() => {
        expect((screen.getByTestId('origin-chat-request') as HTMLTextAreaElement).value).toBe(PROMPT);
      });
      expect(document.querySelectorAll('.origin-chat-user')).toHaveLength(1);

      // Re-send the restored draft: while the second attempt is in
      // flight, exactly one user turn with the prompt exists.
      fireEvent.click(screen.getByTestId('send-request-button'));
      await waitFor(() => {
        expect(document.querySelectorAll('.origin-chat-user')).toHaveLength(1);
      });
      expect(generationAttempts).toBe(2);

      resolveSecondAttempt?.(new Response(JSON.stringify({ code: 'PROVIDER_UNAVAILABLE', message: '画像生成Providerが未構成です。' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }));
      // The second failure restores the same single-copy shape again.
      await waitFor(() => {
        expect((screen.getByTestId('origin-chat-request') as HTMLTextAreaElement).value).toBe(PROMPT);
      });
      expect(document.querySelectorAll('.origin-chat-user')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App, rasterGenerationFailureMessage } from './App';
import {
  buildImageWaitText,
  getImageAttemptLedgerSnapshot,
  planImageRetry,
  simplifyImagePrompt,
} from './creative/originImageWaitRetry';

function requestPath(input: RequestInfo | URL): string {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(rawUrl, 'http://localhost').pathname;
}

const PROMPT = '赤いりんごのイラストを描いてください';
const CTX = { context: { userStopped: false, questionFlow: false } };
const ATTESTED = {
  context: {
    userStopped: false,
    questionFlow: false,
    genericCauseAttestedTransient: true,
    freeProofVerified: true,
    priceEvidenceFresh: true,
  },
};

describe('image wait text (silent-wait fix, B案 2026-12-22)', () => {
  it('shows the plain phase text for the first seconds', () => {
    expect(buildImageWaitText('drawing', 'ja', 0)).toBe('絵を描いています');
    expect(buildImageWaitText('drawing', 'en', 2)).toBe('Drawing the image');
  });

  it('adds elapsed seconds and the usual range while drawing', () => {
    expect(buildImageWaitText('drawing', 'ja', 12)).toBe('絵を描いています（12秒・目安10〜40秒）');
    expect(buildImageWaitText('drawing', 'en', 12)).toContain('12s');
  });

  it('says it is taking long and can be stopped after 40s', () => {
    expect(buildImageWaitText('drawing', 'ja', 45)).toContain('時間がかかっています（45秒）');
    expect(buildImageWaitText('drawing', 'ja', 45)).toContain('止めることもできます');
  });

  it('discloses the second attempt and the simplification', () => {
    expect(buildImageWaitText('drawing', 'ja', 36, { retrying: true }))
      .toContain('もう一度描いています（2回目');
    expect(buildImageWaitText('drawing', 'ja', 36, { retrying: true, simplified: true }))
      .toContain('内容を少し簡略化しました');
    expect(buildImageWaitText('drawing', 'en', 36, { retrying: true })).toContain('attempt 2');
  });
});

describe('image retry plan (B案: allowlist, generic needs attestation)', () => {
  it('does not retry the generic code without server attestation', () => {
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 0, CTX))
      .toEqual({ retry: false, reason: 'generic-unattested' });
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 0, ATTESTED))
      .toEqual({ retry: true, delayMs: 1_500, simplify: false });
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 1, ATTESTED).retry).toBe(false);
  });

  it('retries allowlisted transient failures once', () => {
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_CAPACITY_UNAVAILABLE', true, 0, CTX).retry)
      .toBe(true);
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_HTTP_503', true, 0, CTX).retry).toBe(true);
  });

  it('regenerates once with a simplified prompt after a critic rejection', () => {
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0, {
      prompt: PROMPT, hasReferenceImage: false, ...CTX,
    })).toEqual({ retry: true, delayMs: 500, simplify: true });
  });

  it('does not simplify-regenerate an edit (intent would change)', () => {
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0, {
      prompt: PROMPT, hasReferenceImage: true, ...CTX,
    }).retry).toBe(false);
  });

  it('never retries free-proof, quota, or sensitive-input failures', () => {
    for (const code of [
      'SENSITIVE_INPUT_BLOCKED',
      'CLOUDFLARE_FREE_ALLOCATION_EXHAUSTED',
      'RASTER_GENERATION_DISABLED_ZERO_COST_POLICY',
      'RASTER_PRICING_EVIDENCE_STALE',
      'IMAGE_REQUIREMENTS_INCOMPLETE',
    ]) {
      expect(planImageRetry(code, true, 0, CTX).retry, code).toBe(false);
    }
  });

  it('does not retry unknown codes even when marked retryable', () => {
    expect(planImageRetry('PROVIDER_UNAVAILABLE', true, 0, CTX))
      .toEqual({ retry: false, reason: 'not-allowlisted' });
  });

  it('simplifies the prompt while protecting specified intent', () => {
    expect(simplifyImagePrompt('ひまわり')).toContain('被写体は一つだけ');
    expect(simplifyImagePrompt('家族で海辺にいる絵')).not.toContain('被写体は一つだけ');
    expect(simplifyImagePrompt('家族で海辺にいる絵')).not.toContain('背景は無地');
  });

  it('has a plain message for RASTER_GENERATION_FAILED', () => {
    expect(rasterGenerationFailureMessage('RASTER_GENERATION_FAILED', 'ja')).toContain('生成の途中で止まってしまいました');
    expect(rasterGenerationFailureMessage('RASTER_GENERATION_FAILED', 'en')).toContain('stopped partway');
  });
});

describe('image auto-retry wiring (B案)', () => {
  afterEach(cleanup);

  it('does not retry the unattested generic code and counts it by code', async () => {
    const before = getImageAttemptLedgerSnapshot();
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (requestPath(input) === '/api/generate-image') {
        attempts += 1;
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
      fireEvent.change(screen.getByTestId('origin-home-request'), { target: { value: PROMPT } });
      fireEvent.click(screen.getByTestId('start-request-button'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('生成の途中で止まってしまいました');
      }, { timeout: 8_000 });
      expect(attempts).toBe(1);
      expect(document.body.textContent).not.toContain('自動でもう一度試しましたが');
      const after = getImageAttemptLedgerSnapshot();
      expect(after.requests - before.requests).toBe(1);
      expect(after.attemptsTotal - before.attemptsTotal).toBe(1);
      expect(after.outcomes.final_failure - before.outcomes.final_failure).toBe(1);
      expect(
        (after.genericUnattestedByCode.RASTER_GENERATION_FAILED ?? 0)
        - (before.genericUnattestedByCode.RASTER_GENERATION_FAILED ?? 0),
      ).toBe(1);
      expect(after.invalidRecords).toBe(before.invalidRecords);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries an allowlisted capacity failure once and reports that it retried', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (requestPath(input) === '/api/generate-image') {
        attempts += 1;
        return new Response(JSON.stringify({
          code: 'CLOUDFLARE_WORKERS_AI_CAPACITY_UNAVAILABLE',
          retryable: true,
        }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<App language="ja" />);
      fireEvent.change(screen.getByTestId('origin-home-request'), { target: { value: PROMPT } });
      fireEvent.click(screen.getByTestId('start-request-button'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('自動でもう一度試しましたが');
      }, { timeout: 8_000 });
      expect(attempts).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('regenerates with a simplified prompt after a critic rejection', async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestPath(input) === '/api/generate-image') {
        bodies.push(String(init?.body ?? ''));
        if (bodies.length === 1) {
          return new Response(JSON.stringify({ code: 'RASTER_SEMANTIC_CRITIC_REJECTED', retryable: false }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ code: 'PROVIDER_UNAVAILABLE', message: '未構成です。' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<App language="ja" />);
      fireEvent.change(screen.getByTestId('origin-home-request'), { target: { value: PROMPT } });
      fireEvent.click(screen.getByTestId('start-request-button'));
      await waitFor(() => {
        expect(bodies).toHaveLength(2);
      }, { timeout: 8_000 });
      expect(bodies[0]).not.toContain('被写体は一つだけ');
      expect(bodies[1]).toContain('被写体は一つだけ');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not retry a sensitive-input block even if marked retryable', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (requestPath(input) === '/api/generate-image') {
        attempts += 1;
        return new Response(JSON.stringify({ code: 'SENSITIVE_INPUT_BLOCKED', retryable: true }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<App language="ja" />);
      fireEvent.change(screen.getByTestId('origin-home-request'), { target: { value: PROMPT } });
      fireEvent.click(screen.getByTestId('start-request-button'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('外部へ送りませんでした');
      }, { timeout: 8_000 });
      expect(attempts).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

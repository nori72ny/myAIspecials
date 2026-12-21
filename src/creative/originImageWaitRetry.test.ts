import { describe, expect, it } from 'vitest';
import { buildImageWaitText, planImageRetry, simplifyImagePrompt } from './originImageWaitRetry';

describe('originImageWaitRetry', () => {
  it('shows preparing then elapsed seconds with estimate', () => {
    expect(buildImageWaitText('drawing', 'ja', 0)).toBe('画像の準備中です…');
    expect(buildImageWaitText('drawing', 'ja', 10)).toMatch(/10秒・目安10〜40秒/);
    expect(buildImageWaitText('drawing', 'ja', 45)).toMatch(/止めることもできます/);
    expect(buildImageWaitText('checking', 'ja', 20)).toMatch(/確認しています（20秒）/);
    expect(buildImageWaitText('drawing', 'en', 0)).toMatch(/Preparing/);
  });

  it('retries retryable failures once and simplifies after critic rejection', () => {
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 0)).toEqual({ retry: true, delayMs: 1500, simplify: false });
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0)).toEqual({ retry: true, delayMs: 500, simplify: true });
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 1).retry).toBe(false);
  });

  it('never retries free-allocation or sensitive blocks', () => {
    expect(planImageRetry('CLOUDFLARE_FREE_ALLOCATION_EXHAUSTED', false, 0).retry).toBe(false);
    expect(planImageRetry('SENSITIVE_INPUT_BLOCKED', true, 0).retry).toBe(false);
  });

  it('simplifies the prompt to one subject on a plain background', () => {
    expect(simplifyImagePrompt('ひまわり')).toMatch(/被写体は一つだけ/);
  });
});

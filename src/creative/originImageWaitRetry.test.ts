// PR #1853 A1.5 B案（2026-12-22配置）。
// critic却下は依頼文＋参照画像なし明示＋文脈が揃ったときだけ簡略化
// 再生成する（fail-closed）。文脈必須・汎用コードは証明付きのみ・
// HTTP完全一致・禁止カテゴリ二重防御・再試行ゲート。
// B案追加: generic_unattestedコード別件数・簡略化の意図保護・
// 再試行表示（2回目・簡略化事実）。
import { describe, expect, it } from 'vitest';
import {
  buildImageWaitText,
  createImageAttemptLedger,
  createImageRetryGate,
  getImageAttemptLedgerSnapshot,
  planImageRetry,
  shouldMarkGenericUnattested,
  simplifyImagePrompt,
} from './originImageWaitRetry';

const CTX = { context: { userStopped: false, questionFlow: false } };
const ATTESTED = { context: { userStopped: false, questionFlow: false,
  genericCauseAttestedTransient: true, freeProofVerified: true, priceEvidenceFresh: true } };

describe('originImageWaitRetry', () => {
  it('shows preparing then elapsed seconds with estimate', () => {
    expect(buildImageWaitText('drawing', 'ja', 0)).toBe('絵を描いています');
    expect(buildImageWaitText('drawing', 'ja', 10)).toMatch(/10秒・目安10〜40秒/);
    expect(buildImageWaitText('drawing', 'ja', 45)).toMatch(/止めることもできます/);
    expect(buildImageWaitText('checking', 'ja', 20)).toMatch(/確認しています（20秒）/);
    expect(buildImageWaitText('drawing', 'en', 0)).toBe('Drawing the image');
  });

  it('shows stop guidance after 40s in every phase and marks retries', () => {
    expect(buildImageWaitText('designing', 'ja', 60)).toMatch(/止めることもできます/);
    expect(buildImageWaitText('checking', 'ja', 90)).toMatch(/止めることもできます/);
    expect(buildImageWaitText('designing', 'ja', 45, { retrying: true }))
      .toMatch(/もう一度描いています/);
    expect(buildImageWaitText('drawing', 'ja', Number.NaN)).not.toMatch(/NaN/);
  });

  it('retries allowlisted transient failures once', () => {
    // B案: 汎用コードはサーバー証明3点が揃ったときだけ再試行する
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 0, ATTESTED))
      .toEqual({ retry: true, delayMs: 1500, simplify: false });
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 0, CTX))
      .toEqual({ retry: false, reason: 'generic-unattested' });
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_CAPACITY_UNAVAILABLE', true, 0, CTX).retry).toBe(true);
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_HTTP_503', true, 0, CTX).retry).toBe(true);
    expect(planImageRetry('RASTER_GENERATION_FAILED', false, 0, ATTESTED).retry).toBe(false);
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 1, ATTESTED).retry).toBe(false);
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, Number.NaN, ATTESTED).retry).toBe(false);
  });

  it('never retries safety, quota, billing, auth, rights, or unknown codes', () => {
    const neverRetry = [
      'CLOUDFLARE_WORKERS_AI_AUTH_REQUIRED',
      'CLOUDFLARE_WORKERS_AI_ACCESS_DENIED',
      'CLOUDFLARE_PAID_PATH_BLOCKED',
      'CLOUDFLARE_FREE_OR_CAPACITY_UNAVAILABLE',
      'CLOUDFLARE_FREE_ALLOCATION_EXHAUSTED',
      'RASTER_PROVIDER_SAFETY_OR_REQUEST_BLOCKED',
      'PAID_OR_EXHAUSTED_PROVIDER_PATH_BLOCKED',
      'IMAGE_REQUIREMENTS_INCOMPLETE',
      'SENSITIVE_INPUT_BLOCKED',
      'RASTER_IP_IMITATION_BLOCKED',
      'SAFETY_REJECTED', 'QUOTA_EXCEEDED', 'BILLING_REQUIRED',
      'UNKNOWN_FUTURE_CODE',
    ];
    for (const code of neverRetry) {
      expect(planImageRetry(code, true, 0).retry, code).toBe(false);
    }
    expect(planImageRetry(undefined, true, 0).retry).toBe(false);
  });

  it('simplifies after critic rejection only when the guard passes', () => {
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0,
      { prompt: 'ひまわり畑の絵', hasReferenceImage: false, ...CTX }))
      .toEqual({ retry: true, delayMs: 500, simplify: true });
    // 依頼文なし・空・参照画像付き・長文は再生成しない
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0).retry).toBe(false);
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0, { prompt: '  ' }).retry).toBe(false);
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0,
      { prompt: 'ひまわり畑の絵', hasReferenceImage: true, ...CTX }).retry).toBe(false);
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0,
      { prompt: 'あ'.repeat(1200), hasReferenceImage: false, ...CTX }).retry).toBe(false);
    // 参照画像の有無が不明（未指定）でも再生成しない
    expect(planImageRetry('RASTER_SEMANTIC_CRITIC_REJECTED', false, 0,
      { prompt: 'ひまわり畑の絵', ...CTX }).retry).toBe(false);
  });

  it('simplifies the prompt to one subject on a plain background', () => {
    expect(simplifyImagePrompt('ひまわり')).toMatch(/被写体は一つだけ/);
    expect(simplifyImagePrompt('ひまわり')).toMatch(/背景は無地に近く/);
    // 場面指定（beach）がある依頼では無地背景の節を外す（意図保護）
    expect(simplifyImagePrompt('a cat on a beach')).toMatch(/One subject only/);
    expect(simplifyImagePrompt('a cat on a beach')).not.toMatch(/plain background/);
    expect(simplifyImagePrompt('   ')).toBe('');
    const long = 'あ'.repeat(1199) + '末尾の重要制約XYZ';
    expect(simplifyImagePrompt(long)).toBe(long);
  });

  it('counts denominators and hides rates until n>=30', () => {
    const ledger = createImageAttemptLedger();
    ledger.recordRequest();
    ledger.recordAttempt({ code: 'RASTER_GENERATION_FAILED', durationSec: 35.6 });
    ledger.recordAttempt({ durationSec: 10 });
    ledger.recordOutcome('retry_success', 2);
    const snap = ledger.snapshot();
    expect(snap.requests).toBe(1);
    expect(snap.attemptsTotal).toBe(2);
    expect(snap.measured).toBe(false);
    expect(snap.retryRate).toBeNull();
    expect(snap.quotaMultiplier).toBeNull();
  });
  it('hides rates when the denominator is inconsistent (double outcome)', () => {
    const ledger = createImageAttemptLedger();
    for (let i = 0; i < 30; i += 1) {
      ledger.recordRequest();
      ledger.recordAttempt({ code: 'RASTER_GENERATION_FAILED', durationSec: 10 });
      ledger.recordAttempt({ durationSec: 10 });
      ledger.recordOutcome('retry_success', 2);
      ledger.recordOutcome('retry_success', 2);
    }
    const snap = ledger.snapshot();
    expect(snap.completedRequests).toBe(60);
    expect(snap.consistent).toBe(false);
    expect(snap.measured).toBe(false);
    expect(snap.retryRate).toBeNull();
    expect(snap.quotaMultiplier).toBeNull();
  });

  it('never retries generic 5xx, unattested generic, stopped, or question flow', () => {
    for (const code of ['CLOUDFLARE_WORKERS_AI_HTTP_511', 'CLOUDFLARE_WORKERS_AI_HTTP_509',
      'CLOUDFLARE_WORKERS_AI_HTTP_599']) {
      expect(planImageRetry(code, true, 0, CTX).retry, code).toBe(false);
    }
    // 汎用コードは証明なし・文脈なしでは再試行しない
    expect(planImageRetry('RASTER_GENERATION_FAILED', true, 0, CTX).retry).toBe(false);
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_HTTP_503', true, 0).retry).toBe(false);
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_HTTP_503', true, 0,
      { context: { userStopped: true, questionFlow: false } }).retry).toBe(false);
    expect(planImageRetry('CLOUDFLARE_WORKERS_AI_HTTP_503', true, 0,
      { context: { userStopped: false, questionFlow: true } }).retry).toBe(false);
    for (const status of [401, 402, 403, 409, 429]) {
      expect(planImageRetry('CLOUDFLARE_WORKERS_AI_HTTP_503', true, 0,
        { context: { userStopped: false, questionFlow: false, httpStatus: status } }).retry)
        .toBe(false);
    }
  });

  it('retry gate consumes once and stop blocks consumption', () => {
    const gate = createImageRetryGate();
    expect(gate.tryConsume()).toBe(true);
    expect(gate.tryConsume()).toBe(false);
    const stopped = createImageRetryGate();
    stopped.stop();
    expect(stopped.tryConsume()).toBe(false);
  });

  it('ledger never throws and hides rates when invalid records exist', () => {
    const ledger = createImageAttemptLedger();
    expect(() => ledger.recordAttempt(null as never)).not.toThrow();
    for (let i = 0; i < 30; i += 1) {
      ledger.recordRequest();
      ledger.recordAttempt({ durationSec: 10 });
      ledger.recordOutcome('first_success', 1);
    }
    const snap = ledger.snapshot();
    expect(snap.invalidRecords).toBe(1);
    expect(snap.measured).toBe(false);
    expect(snap.retryRate).toBeNull();
  });

  it('marks the second attempt and the simplification in wait text', () => {
    expect(buildImageWaitText('drawing', 'ja', 12, { retrying: true }))
      .toMatch(/もう一度描いています（2回目・12秒/);
    expect(buildImageWaitText('drawing', 'ja', 12, { retrying: true, simplified: true }))
      .toMatch(/確認で直して、もう一度描いています（2回目・内容を少し簡略化しました/);
    expect(buildImageWaitText('drawing', 'ja', 50, { retrying: true, simplified: true }))
      .toMatch(/止めることもできます/);
    expect(buildImageWaitText('drawing', 'en', 12, { retrying: true }))
      .toMatch(/attempt 2/);
    expect(buildImageWaitText('drawing', 'en', 12, { retrying: true, simplified: true }))
      .toMatch(/slightly simplified/);
    // 簡略化フラグだけでは再試行表示にしない
    expect(buildImageWaitText('drawing', 'ja', 12, { simplified: true }))
      .not.toMatch(/2回目/);
  });

  it('protects intent when simplifying multi-subject, scene, and text requests', () => {
    const family = simplifyImagePrompt('家族みんなで海辺にいる絵');
    expect(family).not.toMatch(/被写体は一つだけ/);
    expect(family).not.toMatch(/背景は無地/);
    const pair = simplifyImagePrompt('二人で公園を歩くイラスト');
    expect(pair).not.toMatch(/被写体は一つだけ/);
    expect(pair).not.toMatch(/背景は無地/);
    const logo = simplifyImagePrompt('「ORIGIN」という文字入りのロゴ');
    expect(logo).toMatch(/指定した文字はそのまま正確に/);
    const en = simplifyImagePrompt('a family at the beach with the text "HELLO"');
    expect(en).not.toMatch(/subject only/i);
    expect(en).not.toMatch(/plain background/);
    expect(en).toMatch(/keep the specified text exactly/i);
  });

  it('marks generic-unattested only for reasons the old deny-list would retry', () => {
    expect(shouldMarkGenericUnattested(
      planImageRetry('RASTER_GENERATION_FAILED', true, 0, CTX), true)).toBe(true);
    expect(shouldMarkGenericUnattested(
      planImageRetry('UNKNOWN_FUTURE_CODE', true, 0, CTX), true)).toBe(true);
    expect(shouldMarkGenericUnattested(
      planImageRetry(undefined, true, 0, CTX), true)).toBe(true);
    // retryableでない・禁止カテゴリ・文脈遮断・再試行する場合は印なし
    expect(shouldMarkGenericUnattested(
      planImageRetry('RASTER_GENERATION_FAILED', false, 0, CTX), false)).toBe(false);
    expect(shouldMarkGenericUnattested(
      planImageRetry('SENSITIVE_INPUT_BLOCKED', true, 0, CTX), true)).toBe(false);
    expect(shouldMarkGenericUnattested(
      planImageRetry('RASTER_GENERATION_FAILED', true, 0), true)).toBe(false);
    expect(shouldMarkGenericUnattested(
      planImageRetry('RASTER_GENERATION_FAILED', true, 0, ATTESTED), true)).toBe(false);
  });

  it('counts generic-unattested by verified code only', () => {
    const ledger = createImageAttemptLedger();
    ledger.recordRequest();
    ledger.recordAttempt({ code: 'RASTER_GENERATION_FAILED', genericUnattested: true });
    ledger.recordAttempt({ code: 'RASTER_GENERATION_FAILED', genericUnattested: true });
    ledger.recordAttempt({ code: 'SOME_NEW_CODE_9', genericUnattested: true });
    ledger.recordAttempt({ genericUnattested: true });
    ledger.recordAttempt({ code: 'lower-case-code!', genericUnattested: true });
    ledger.recordAttempt({ code: 'RASTER_GENERATION_FAILED', genericUnattested: false });
    ledger.recordAttempt({ code: 'RASTER_GENERATION_FAILED' });
    const snap = ledger.snapshot();
    expect(snap.genericUnattestedByCode).toEqual({
      RASTER_GENERATION_FAILED: 2,
      SOME_NEW_CODE_9: 1,
      INVALID_OR_MISSING_CODE: 2,
    });
    expect(snap.invalidRecords).toBe(0);
    // 型崩れの印は無効記録として数え、例外は投げない
    expect(() => ledger.recordAttempt(
      { code: 'RASTER_GENERATION_FAILED', genericUnattested: 'yes' as never })).not.toThrow();
    expect(ledger.snapshot().invalidRecords).toBe(1);
  });

  it('exposes a session ledger snapshot without window exposure', () => {
    const snap = getImageAttemptLedgerSnapshot();
    expect(typeof snap.requests).toBe('number');
    expect(snap.genericUnattestedByCode).toBeTypeOf('object');
    expect(snap.measured).toBe(false);
  });
});

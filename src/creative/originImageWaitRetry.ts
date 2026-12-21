// 画像生成の待ち表示・自動再試行（2026-12-21 実測に基づく改善）
// 実測: 成功12.6秒、失敗22.4秒（品質ゲート却下）/35.6秒（生成失敗・retryable）。
// 配置先: src/creative/originImageWaitRetry.ts
export type OriginImageWaitPhase = 'designing' | 'drawing' | 'checking';

export function buildImageWaitText(
  phase: OriginImageWaitPhase,
  language: 'ja' | 'en',
  elapsedSec: number,
): string {
  const s = Math.max(0, Math.floor(elapsedSec));
  if (language === 'en') {
    if (s < 3) return 'Preparing your image…';
    if (phase === 'checking') return `Checking the finished image (${s}s)`;
    if (s < 15) return `Drawing the image (${s}s, usually 10–40s)`;
    if (s < 40) return `Still drawing (${s}s)`;
    return `This is taking a while (${s}s). You can stop it anytime`;
  }
  if (s < 3) return '画像の準備中です…';
  if (phase === 'checking') return `できた画像を確認しています（${s}秒）`;
  if (phase === 'designing') return `絵の設計をしています（${s}秒・目安10〜40秒）`;
  if (s < 15) return `絵を描いています（${s}秒・目安10〜40秒）`;
  if (s < 40) return `もう少しお待ちください。絵を描いています（${s}秒）`;
  return `時間がかかっています（${s}秒）。止めることもできます`;
}

export type OriginImageRetryPlan =
  | { retry: true; delayMs: number; simplify: boolean }
  | { retry: false; reason: string };

const CRITIC_REJECTED_CODES = new Set([
  'RASTER_SEMANTIC_CRITIC_REJECTED',
  'RASTER_STRUCTURAL_CRITIC_REJECTED',
]);

/**
 * retryable:true は1回だけ自動再試行。品質ゲート却下は簡略化プロンプトで
 * 1回だけ再生成。それ以外（無料証明・枠・機密）は再試行しない。
 */
export function planImageRetry(
  code: string | undefined,
  retryable: unknown,
  attempt: number,
): OriginImageRetryPlan {
  if (attempt >= 1) return { retry: false, reason: 'retry-limit' };
  if (code && /SENSITIVE|FREE_ALLOCATION|ZERO_COST|PRICING_EVIDENCE|NOT_CONFIGURED|PAID_PLAN|PERMISSION/.test(code)) {
    return { retry: false, reason: 'never-retry' };
  }
  if (code && CRITIC_REJECTED_CODES.has(code)) {
    return { retry: true, delayMs: 500, simplify: true };
  }
  if (retryable === true) return { retry: true, delayMs: 1500, simplify: false };
  return { retry: false, reason: 'not-retryable' };
}

export function simplifyImagePrompt(prompt: string): string {
  const base = prompt.normalize('NFKC').trim().slice(0, 1_200);
  return `${base}。被写体は一つだけ、背景は無地に近く、シンプルな構図`;
}

export const RASTER_GENERATION_FAILED_MESSAGE = {
  ja: '生成の途中で止まってしまいました。もう一度お試しください。',
  en: 'Generation stopped partway through. Please try again.',
} as const;

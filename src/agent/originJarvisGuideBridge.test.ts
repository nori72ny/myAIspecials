import { describe, expect, it } from 'vitest';
import { isJarvisGuideRequest } from './originJarvisGuideBridge';

describe('isJarvisGuideRequest', () => {
  it('場所案内と押す依頼を受ける', () => {
    expect(isJarvisGuideRequest('設定はどこ？')).toBe(true);
    expect(isJarvisGuideRequest('履歴はどこ？')).toBe(true);
    expect(isJarvisGuideRequest('設定を押して')).toBe(true);
    expect(isJarvisGuideRequest('下にスクロールして')).toBe(true);
  });
  it('通常の質問は横取りしない', () => {
    expect(isJarvisGuideRequest('設定の意味を詳しく説明して')).toBe(false);
    expect(isJarvisGuideRequest('今日の天気は？')).toBe(false);
    expect(isJarvisGuideRequest('')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  JARVIS_GUIDE_DELAY_MAX_MS, JARVIS_GUIDE_DELAY_MIN_MS,
  resolveJarvisGuideDelayMs,
} from './originJarvisGuideDelay';

// J13検証用遅延注入の入口判定。限定公開URL配下・範囲内整数のみ有効で、
// それ以外はすべて0（既定無効・通常利用へ影響なし）を固定する。
describe('resolveJarvisGuideDelayMs', () => {
  it('限定公開URL＋範囲内の整数だけ有効', () => {
    expect(resolveJarvisGuideDelayMs('?jarvis=preview&jarvisUnified=1&jarvisDelayMs=6000')).toBe(6000);
    expect(resolveJarvisGuideDelayMs(
      `?jarvis=preview&jarvisUnified=1&jarvisDelayMs=${JARVIS_GUIDE_DELAY_MIN_MS}`,
    )).toBe(JARVIS_GUIDE_DELAY_MIN_MS);
    expect(resolveJarvisGuideDelayMs(
      `?jarvis=preview&jarvisUnified=1&jarvisDelayMs=${JARVIS_GUIDE_DELAY_MAX_MS}`,
    )).toBe(JARVIS_GUIDE_DELAY_MAX_MS);
  });

  it('クエリなし・限定公開でない場合は無効', () => {
    expect(resolveJarvisGuideDelayMs('')).toBe(0);
    expect(resolveJarvisGuideDelayMs('?jarvisDelayMs=6000')).toBe(0);
    expect(resolveJarvisGuideDelayMs('?jarvis=preview&jarvisDelayMs=6000')).toBe(0);
    expect(resolveJarvisGuideDelayMs('?jarvisUnified=1&jarvisDelayMs=6000')).toBe(0);
    expect(resolveJarvisGuideDelayMs('?jarvis=preview&jarvisUnified=1')).toBe(0);
  });

  it('範囲外・小数・非数値・符号付きは無効（上限で際限ない遅延を作らない）', () => {
    const base = '?jarvis=preview&jarvisUnified=1&jarvisDelayMs=';
    expect(resolveJarvisGuideDelayMs(`${base}5000`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}5499`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}10001`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}999999999`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}6000.5`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}-6000`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}abc`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}`)).toBe(0);
    expect(resolveJarvisGuideDelayMs(`${base}%206000`)).toBe(0);
  });
});

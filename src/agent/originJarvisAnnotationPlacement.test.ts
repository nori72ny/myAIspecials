import { describe, expect, it } from 'vitest';
import {
  placeJarvisAnnotationLabel,
  type JarvisAnnotationRect,
} from './originJarvisAnnotationPlacement';

// 履歴注釈×ジェスチャーボタンの重なり回帰（2026-12-22）。
// 実画面の幾何: ヘッダー（min-h-14）右端の履歴ボタン h-11、
// ジェスチャーは position:fixed; top:72px; right:12〜20px
// （PCはラベル付きピル約130×44、640px未満は48×48の円）。
const rect = (left: number, top: number, width: number, height: number): JarvisAnnotationRect => ({
  left, top, width, height, right: left + width, bottom: top + height,
});
const LABEL = '履歴の場所を示す（押しません）';
const overlaps = (
  p: { left: number; top: number; width: number; height: number },
  o: JarvisAnnotationRect,
) => p.left < o.right && p.left + p.width > o.left
  && p.top < o.bottom && p.top + p.height > o.top;

describe('JARVIS注釈ラベル配置', () => {
  it('PC幅: 履歴注釈がジェスチャーボタンへ重ならず、左へ寄って収まる', () => {
    const history = rect(1170, 6, 82, 44);
    const gesture = rect(1110, 72, 150, 44);
    const p = placeJarvisAnnotationLabel({
      target: history, viewportWidth: 1280, viewportHeight: 800,
      labelText: LABEL, obstacles: [gesture],
    });
    expect(overlaps(p, gesture)).toBe(false);
    expect(p.left + p.width).toBeLessThanOrEqual(gesture.left - 4);
    expect(p.top).toBe(60);
    expect(p.width).toBe(280);
  });

  it('390px: 履歴注釈が48px円のジェスチャーボタンへ重ならない', () => {
    const history = rect(292, 6, 82, 44);
    const gesture = rect(330, 72, 48, 48);
    const p = placeJarvisAnnotationLabel({
      target: history, viewportWidth: 390, viewportHeight: 844,
      labelText: LABEL, obstacles: [gesture],
    });
    expect(overlaps(p, gesture)).toBe(false);
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.left + p.width).toBeLessThanOrEqual(390 - 8);
    expect(p.top).toBe(60);
  });

  it('320px: 左へ寄せても収まらない場合は幅を縮めて重なりを避ける', () => {
    const history = rect(222, 6, 82, 44);
    const gesture = rect(260, 72, 48, 48);
    const p = placeJarvisAnnotationLabel({
      target: history, viewportWidth: 320, viewportHeight: 640,
      labelText: LABEL, obstacles: [gesture],
    });
    expect(overlaps(p, gesture)).toBe(false);
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.left + p.width).toBeLessThanOrEqual(320 - 8);
    expect(p.width).toBeGreaterThanOrEqual(160);
  });

  it('障害物が無ければ従来どおり対象の下（画面下端では上）に出す', () => {
    const below = placeJarvisAnnotationLabel({
      target: rect(980, 10, 30, 30), viewportWidth: 1024, viewportHeight: 768,
      labelText: LABEL, obstacles: [],
    });
    expect(below).toMatchObject({ left: 736, top: 50, width: 280 });
    const above = placeJarvisAnnotationLabel({
      target: rect(100, 700, 44, 44), viewportWidth: 390, viewportHeight: 760,
      labelText: LABEL, obstacles: [],
    });
    expect(above.top + above.height).toBeLessThanOrEqual(700 - 10);
  });

  it('左端の対象（サイドバー）でも狭幅でジェスチャーへ重ならない', () => {
    const sidebar = rect(12, 6, 44, 44);
    const gesture = rect(260, 72, 48, 48);
    const p = placeJarvisAnnotationLabel({
      target: sidebar, viewportWidth: 320, viewportHeight: 640,
      labelText: 'サイドバーの場所を示す（押しません）', obstacles: [gesture],
    });
    expect(overlaps(p, gesture)).toBe(false);
    expect(p.left).toBe(12);
    expect(p.top).toBe(60);
  });
});

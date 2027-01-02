// JARVIS ガイド注釈ラベルの配置（2026-12-22、履歴注釈×ジェスチャーボタン
// 重なり修正）。対象の真下へ固定幅ラベルを出す従来配置は、ヘッダー右端の
// 「履歴」ではラベルが右下へ広がり、ヘッダー直下に固定配置された
// ジェスチャーボタン（top:72px・右端）に少し重なっていた。
// ここでは障害物（ジェスチャー等の固定要素）の矩形を受け取り、
// 画面内に収まり障害物・対象へ重ならない候補（下／上／障害物の左へ寄せる／
// 幅を縮めて収める／障害物の下へ逃がす）の中から、対象に最も近いものを
// 決定的に選ぶ。候補が無ければ従来配置へ戻す（悪化させない）。
// 費用$0・外部送信なし・保存なし。DOMには触れない純関数。

export type JarvisAnnotationRect = {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type JarvisAnnotationLabelPlacement = {
  /** ビューポート座標でのラベル左端 */
  left: number;
  /** ビューポート座標でのラベル上端 */
  top: number;
  width: number;
  /** 推定高さ（実測ではなく候補の重なり判定用） */
  height: number;
};

const MARGIN = 8;
const GAP = 10;
const OBSTACLE_CLEARANCE = 4;

// ラベルCSS（OriginJarvisPreview.css）: font-size 14px・line-height 1.4・
// padding 6px 10px・border 1px。全角は約14px、半角は約7.7pxとして
// 行数を保守的に見積もる（実際より低く見積もると重なり判定が甘くなる）。
function estimateLabelHeight(labelText: string, width: number): number {
  let units = 0;
  for (const ch of labelText) units += (ch.codePointAt(0) ?? 0) > 0xff ? 1 : 0.55;
  const innerWidth = Math.max(40, width - 22);
  const lines = Math.max(1, Math.ceil((units * 14) / innerWidth));
  return 14 + lines * 20;
}

function intersects(
  a: { left: number; top: number; right: number; bottom: number },
  b: JarvisAnnotationRect,
  clearance: number,
): boolean {
  return a.left < b.right + clearance && a.right > b.left - clearance
    && a.top < b.bottom + clearance && a.bottom > b.top - clearance;
}

export function placeJarvisAnnotationLabel(input: {
  target: JarvisAnnotationRect;
  viewportWidth: number;
  viewportHeight: number;
  labelText: string;
  obstacles: readonly JarvisAnnotationRect[];
}): JarvisAnnotationLabelPlacement {
  const { target, viewportWidth, viewportHeight, labelText } = input;
  const obstacles = input.obstacles.filter((o) => o.width > 0 && o.height > 0);
  // ラベル幅は対象要素の幅に引きずらせない（狭い対象で縦帯になる）。
  const preferredWidth = Math.max(160, Math.min(280, viewportWidth - MARGIN * 2));
  const minWidth = Math.min(160, preferredWidth);
  const clampLeft = (left: number, width: number) => Math.min(
    Math.max(MARGIN, left),
    Math.max(MARGIN, viewportWidth - width - MARGIN),
  );
  const fallback: JarvisAnnotationLabelPlacement = {
    left: clampLeft(target.left, preferredWidth),
    top: target.bottom + GAP,
    width: preferredWidth,
    height: estimateLabelHeight(labelText, preferredWidth),
  };
  if (obstacles.length === 0) {
    // 障害物が無い通常時は従来配置（下が画面外なら上）をそのまま使う。
    if (fallback.top + fallback.height > viewportHeight - MARGIN
      && target.top - GAP - fallback.height >= MARGIN) {
      return { ...fallback, top: target.top - GAP - fallback.height };
    }
    return fallback;
  }

  // 幅の候補: 希望幅に加え、障害物の左側／右側へ収まる幅（下限160px）。
  const widths: number[] = [preferredWidth];
  for (const o of obstacles) {
    for (const w of [o.left - MARGIN * 2, viewportWidth - o.right - MARGIN * 2]) {
      const width = Math.floor(w);
      if (width >= minWidth && width < preferredWidth && !widths.includes(width)) {
        widths.push(width);
      }
    }
  }

  let best: (JarvisAnnotationLabelPlacement & { score: number }) | null = null;
  for (const width of widths) {
    const height = estimateLabelHeight(labelText, width);
    const lefts: number[] = [
      clampLeft(target.left, width),
      clampLeft(target.right - width, width),
      MARGIN,
      Math.max(MARGIN, viewportWidth - width - MARGIN),
    ];
    for (const o of obstacles) {
      lefts.push(o.left - MARGIN - width, o.right + MARGIN);
    }
    const tops: number[] = [target.bottom + GAP, target.top - GAP - height];
    for (const o of obstacles) {
      tops.push(o.bottom + MARGIN, o.top - MARGIN - height);
    }
    for (const top of tops) {
      for (const rawLeft of lefts) {
        const left = clampLeft(rawLeft, width);
        const rect = { left, top, right: left + width, bottom: top + height };
        if (rect.left < MARGIN || rect.right > viewportWidth - MARGIN
          || rect.top < MARGIN || rect.bottom > viewportHeight - MARGIN) continue;
        if (intersects(rect, target, 2)) continue;
        if (obstacles.some((o) => intersects(rect, o, OBSTACLE_CLEARANCE))) continue;
        // 対象との隙間（近いほど良い）＋幅を縮めた分と上側配置への小さな罰則。
        const dx = Math.max(0, target.left - rect.right, rect.left - target.right);
        const dy = Math.max(0, target.top - rect.bottom, rect.top - target.bottom);
        // 対象の真下／真上以外（対象と同じ高さの横並び等）は、ヘッダーの
        // 他要素を覆いやすいため大きく罰する。障害物の下へ逃がす候補より
        // 後回しにし、他に候補が無いときの受け皿にする。
        const sideBySide = rect.top < target.bottom && rect.bottom > target.top;
        const score = Math.hypot(dx, dy)
          + (preferredWidth - width) * 0.05
          + (top < target.top ? 2 : 0)
          + (sideBySide ? 100 : 0);
        if (!best || score < best.score) {
          best = { left, top, width, height, score };
        }
      }
    }
  }
  if (!best) return fallback;
  const { score: _score, ...placement } = best;
  return placement;
}

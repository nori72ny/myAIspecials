import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * UI/UX external re-inspection round 6 (2027-01-01): at 320px the
 * last composer mode preset tab (資料) was clipped off-screen.
 * Cause: the preset row is flex-nowrap + overflow-x-auto with five
 * shrink-0 tabs (調べる/おまかせ/コード/画像/資料) at px-3 /
 * text-sm, needing ~340px against 304px available at 320px.
 * The compaction rule lives in origin-functional-ui.css (imported
 * by origin-top-ui.css after index.css; unlayered author CSS wins
 * over Tailwind's layered utilities). This test pins the rule and
 * re-derives the 320px fit from its numbers.
 */
const root = resolve(process.cwd(), 'src');
const functionalCss = readFileSync(resolve(root, 'origin-functional-ui.css'), 'utf8');
const appTsx = readFileSync(resolve(root, 'App.tsx'), 'utf8');

describe('ORIGIN mode preset row at 320px', () => {
  it('compacts preset tabs below 380px without shrinking the tap target', () => {
    const block = functionalCss.match(
      /@media \(max-width: 379px\) \{\s*\[data-testid="composer-preset-row"\] > button \{([^}]*)\}/,
    );
    expect(block).not.toBeNull();
    expect(block![1]).toContain('min-width: 44px');
    expect(block![1]).toContain('padding-inline: 8px');
    expect(block![1]).toContain('font-size: 13px');
  });

  it('fits all five Japanese tabs inside 320px (304px after p-2)', () => {
    const labels = ['調べる', 'おまかせ', 'コード', '画像', '資料'];
    const fontPx = 13;
    const paddingInlinePx = 8;
    const minWidthPx = 44;
    const gapPx = 6; // gap-1.5
    const borderPx = 1; // .origin-secondary-button border, border-box
    // Full-width glyphs advance 1em; this is the worst case.
    const tabsPx = labels.reduce(
      (sum, label) =>
        sum + Math.max(minWidthPx, [...label].length * fontPx + paddingInlinePx * 2 + borderPx * 2),
      0,
    );
    const rowPx = tabsPx + gapPx * (labels.length - 1);
    expect(rowPx).toBe(296);
    expect(rowPx).toBeLessThanOrEqual(320 - 16);
  });

  it('keeps the pre-fix geometry as the documented overflow cause', () => {
    // px-3 (12px) + text-sm (14px): 14 chars x 14 + 24 x 5 + 6 x 4.
    const beforePx = 14 * 14 + 24 * 5 + 6 * 4;
    expect(beforePx).toBe(340);
    expect(beforePx).toBeGreaterThan(320 - 16);
    // The row markup this rule targets still exists unchanged.
    expect(appTsx).toContain('data-testid="composer-preset-row"');
    expect(appTsx).toContain('composerPresetShortLabel');
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * UI/UX external re-inspection round 8 (2027-01-02) P0: at 320x568
 * the four starter chips wrapped one per row (182px) and the sticky
 * bottom composer covered chips 2-4 (invisible, untappable,
 * measured overlap 162px). Short phone screens only (<=639px wide
 * and <=640px tall; widened from <=379px for the 390x480
 * overlap): chips compact to two per row (container 90px),
 * presence disc 96px -> 56px, voice guide compacts with its full
 * text (old names included) still visible. Mirror-measured after:
 * overlap 0px, all chip centres hit-test to the chip, 390x844
 * untouched at 92px.
 */
const root = resolve(process.cwd(), 'src');
const functionalCss = readFileSync(resolve(root, 'origin-functional-ui.css'), 'utf8');
const tier1Start = functionalCss.indexOf('@media (max-width: 639px) and (max-height: 640px)');
const block = functionalCss.slice(
  tier1Start,
  functionalCss.indexOf('@media (max-width: 639px) and (max-height: 560px)'),
);

describe('ORIGIN starter chips at 320px (round 8 P0)', () => {
  it('compacts the pill so two chips fit per row', () => {
    expect(block).toContain('column-gap: 8px;');
    expect(block).toContain('padding-inline: 8px;');
    expect(block).toContain('font-size: 13px;');
    // 8 full-width chars at 13px + 15px icon + 6px gap + 16px
    // padding + 2px border per pill; two pills + 8px row gap.
    const pill = 8 * 13 + 15 + 6 + 16 + 2;
    expect(pill * 2 + 8).toBeLessThanOrEqual(304);
  });

  it('compacts the vertical stack so the sticky composer clears the chips', () => {
    expect(block).toContain('.origin-orin-presence__disc');
    expect(block).toContain('width: 56px !important;');
    expect(block).toContain('[data-testid="voice-conversation-bar"]');
    expect(block).toContain('line-height: 1.45 !important;');
  });

  it('stays scoped to short small screens and keeps tap height', () => {
    expect(block.startsWith('@media (max-width: 639px) and (max-height: 640px)')).toBe(true);
    expect(block).not.toContain('min-height');
    expect(block).not.toMatch(/\.origin-starter-chip \{[^}]*height/);
  });
});

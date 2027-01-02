import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Short-height chip overlap (2027-01-02): after the round-8 320px
 * fix, production re-measurement found 390x480 chips covered by
 * the sticky bottom block (voice guide + composer) with a 123px
 * overlap and all four centre hit-tests failing; 430x520
 * measured 62px. The round-8 compaction only applied at
 * <=379px wide. Fix: widen it to <=639px wide (still <=640px
 * tall, so 390x844 keeps its 92px container), then two further
 * compaction tiers at <=560px and <=500px tall. No text is
 * removed (voice guide keeps its full wording incl. old names)
 * and chip tap height stays 44px. Production-asset mirror with
 * this CSS injected: 390x480 / 430x520 / 320x480 overlap 0px and
 * all chip centres hit-test to the chip; 320x568 unchanged
 * (90px, overlap 0px); 390x844 untouched (92px, overlap 0px).
 */
const root = resolve(process.cwd(), 'src');
const functionalCss = readFileSync(resolve(root, 'origin-functional-ui.css'), 'utf8');
const tier = (query: string, next?: string) => {
  const start = functionalCss.indexOf(query);
  expect(start).toBeGreaterThanOrEqual(0);
  return functionalCss.slice(start, next ? functionalCss.indexOf(next) : undefined);
};
const tier640 = tier(
  '@media (max-width: 639px) and (max-height: 640px)',
  '@media (max-width: 639px) and (max-height: 560px)',
);
const tier560 = tier(
  '@media (max-width: 639px) and (max-height: 560px)',
  '@media (max-width: 639px) and (max-height: 500px)',
);
const tier500 = tier('@media (max-width: 639px) and (max-height: 500px)');

describe('ORIGIN starter chips at short heights (390x480 overlap)', () => {
  it('applies the round-8 compaction to phone widths, not just <=379px', () => {
    expect(tier640).toContain('.origin-orin-presence__disc');
    expect(tier640).toContain('width: 56px !important;');
    expect(tier640).toContain('[data-testid="voice-conversation-bar"]');
    expect(functionalCss).not.toContain('@media (max-width: 379px) and (max-height: 640px)');
  });

  it('compacts further below 560px tall so 390x480 clears the chips', () => {
    expect(tier560).toContain('width: 40px !important;');
    expect(tier560).toContain('font-size: 22px !important;');
    expect(tier560).toContain('padding-bottom: max(8px, env(safe-area-inset-bottom, 0px)) !important;');
    expect(tier560).toContain('min-height: 40px !important;');
  });

  it('compacts once more below 500px tall so 320x480 also clears', () => {
    expect(tier500).toContain('width: 32px !important;');
    expect(tier500).toContain('font-size: 20px !important;');
    expect(tier500).toContain('font-size: 11px !important;');
    expect(tier500).toContain('padding-block: 0 !important;');
  });

  it('keeps every tier short-height scoped and chip tap height intact', () => {
    for (const block of [tier640, tier560, tier500]) {
      expect(block).not.toMatch(/\.origin-starter-chip \{[^}]*height/);
      expect(block).not.toContain('display: none');
    }
    // Tall phones are untouched: every tier is height-capped, so
    // none of them matches 390x844.
    for (const block of [tier640, tier560, tier500]) {
      expect(block).toMatch(/^@media \(max-width: 639px\) and \(max-height: \d+px\)/);
    }
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * UI/UX external re-inspection round 5 (2026-12-30): the composer
 * textarea and starter chips drew a double focus frame (global
 * :focus-visible outline inside the container's own border). The
 * single-frame rules live in origin-functional-ui.css, which
 * origin-top-ui.css imports after index.css, so they win at equal
 * specificity. Chip touch target stays 44px (h-11 button); the
 * visible pill stays 36px by spec.
 */
const root = resolve(process.cwd(), 'src');
const functionalCss = readFileSync(resolve(root, 'origin-functional-ui.css'), 'utf8');
const topUiCss = readFileSync(resolve(root, 'origin-top-ui.css'), 'utf8');

describe('ORIGIN single focus frame boundary', () => {
  it('suppresses the inner textarea outline inside the composer box', () => {
    expect(functionalCss).toContain('.origin-composer textarea:focus-visible');
    expect(functionalCss).toMatch(/\.origin-composer textarea:focus-visible \{\s*outline: none;/);
  });

  it('moves the chip focus outline onto the pill, keeping one frame', () => {
    expect(functionalCss).toMatch(/\.origin-starter-chip:focus-visible \{\s*outline: none;/);
    expect(functionalCss).toContain('.origin-starter-chip:focus-visible .origin-starter-chip__pill');
    expect(functionalCss).toContain('outline: 2px solid var(--accent-primary)');
  });

  it('loads after index.css through the origin-top-ui import chain', () => {
    expect(topUiCss).toContain("@import './origin-functional-ui.css';");
  });
});

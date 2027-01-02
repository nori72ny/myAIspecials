import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * UI/UX external re-inspection round 7 (2027-01-01): the starter
 * chips' mint fill out-shouted the composer. The quiet outline
 * override lives in origin-functional-ui.css with higher
 * specificity than the base rule in origin-top-ui.css (which
 * imports functional first), so PR #1976's files stay untouched.
 */
const root = resolve(process.cwd(), 'src');
const functionalCss = readFileSync(resolve(root, 'origin-functional-ui.css'), 'utf8');
const topUiCss = readFileSync(resolve(root, 'origin-top-ui.css'), 'utf8');

describe('ORIGIN starter chip color (round 7)', () => {
  it('rests as a quiet outline pill on tokens, not the mint fill', () => {
    const block = functionalCss.match(
      /\.origin-app main \.origin-starter-chip__pill \{([^}]*)\}/,
    );
    expect(block).not.toBeNull();
    expect(block![1]).toContain('background: var(--bg-surface);');
    expect(block![1]).toContain('border-color: var(--border-strong);');
    expect(block![1]).toContain('color: var(--text-primary);');
    expect(block![1]).not.toContain('--accent-soft');
  });

  it('keeps the accent wash for hover only', () => {
    const hover = functionalCss.match(
      /\.origin-app main \.origin-starter-chip:hover \.origin-starter-chip__pill \{([^}]*)\}/,
    );
    expect(hover).not.toBeNull();
    expect(hover![1]).toContain('background: var(--accent-soft);');
  });

  it('outranks the base pill rule by specificity, base untouched', () => {
    // Base rule still in origin-top-ui.css; functional is imported
    // first there, so source order alone would lose.
    expect(topUiCss).toMatch(/^@import '\.\/origin-functional-ui\.css';/);
    expect(topUiCss).toContain('.origin-starter-chip__pill {');
    const specificity = (selector: string) =>
      (selector.match(/\.[a-z-]+/g) ?? []).length +
      (selector.match(/:(hover|focus-visible)/g) ?? []).length;
    expect(specificity('.origin-app main .origin-starter-chip__pill')).toBeGreaterThan(
      specificity('.origin-starter-chip__pill'),
    );
    expect(
      specificity('.origin-app main .origin-starter-chip:hover .origin-starter-chip__pill'),
    ).toBeGreaterThan(specificity('.origin-starter-chip:hover .origin-starter-chip__pill'));
  });
});

import { describe, expect, it } from 'vitest';
import { applyOriginImageStyle, detectOriginImageStyle } from './originImageStyle';

describe('originImageStyle', () => {
  it('detects styles from Japanese and English requests', () => {
    expect(detectOriginImageStyle('マンガ風に猫を描いて')).toBe('manga');
    expect(detectOriginImageStyle('水彩画で海を描いて')).toBe('watercolor');
    expect(detectOriginImageStyle('イラストで鳥を描いて')).toBe('illustration');
    expect(detectOriginImageStyle('写真風に山を描いて')).toBe('photo');
    expect(detectOriginImageStyle('夕焼けの海を描いて')).toBeNull();
  });
  it('manga wins over generic illustration wording', () => {
    expect(detectOriginImageStyle('マンガのようなイラストを描いて')).toBe('manga');
  });
  it('applies deterministic directives and keeps original-character guard', () => {
    const out = applyOriginImageStyle('少女の絵を描いて', 'manga');
    expect(out).toContain('original manga-style illustration');
    expect(out).toContain('no existing franchise characters');
    expect(applyOriginImageStyle(out, 'manga')).toBe(out);
  });
  it('auto leaves unstyled requests unchanged', () => {
    expect(applyOriginImageStyle('夕焼けの海を描いて')).toBe('夕焼けの海を描いて');
    expect(applyOriginImageStyle('イラストで海を描いて')).toContain('digital illustration');
  });
});

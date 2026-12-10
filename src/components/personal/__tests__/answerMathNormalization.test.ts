import { describe, expect, it } from 'vitest';
import { normalizeAnswerMath } from '../answerMathNormalization';

describe('normalizeAnswerMath (3-A)', () => {
  it('converts the measured defect: inline math with \\times and \\frac', () => {
    expect(normalizeAnswerMath('$40 \\times \\frac{3}{4} = 30$'))
      .toBe('40 × 3/4 = 30');
  });

  it('converts \\times with a decimal operand', () => {
    expect(normalizeAnswerMath('$40 \\times 0.75 = 30$')).toBe('40 × 0.75 = 30');
  });

  it('keeps spaces around converted operators readable', () => {
    expect(normalizeAnswerMath('計算式は $40 \\times \\frac{3}{4} = 30$ です。'))
      .toBe('計算式は 40 × 3/4 = 30 です。');
  });

  it('parenthesizes complex fraction parts', () => {
    expect(normalizeAnswerMath('$\\frac{a + b}{2}$')).toBe('(a + b)/2');
  });

  it('converts square roots, comparisons and superscripts', () => {
    expect(normalizeAnswerMath('$\\sqrt{9} = 3$')).toBe('√9 = 3');
    expect(normalizeAnswerMath('$x \\le 5$')).toBe('x ≤ 5');
    expect(normalizeAnswerMath('$2^{10}$')).toBe('2¹⁰');
    expect(normalizeAnswerMath('$x^2$')).toBe('x²');
  });

  it('converts \\( \\) delimited math', () => {
    expect(normalizeAnswerMath('\\(40 \\times \\frac{1}{2} = 20\\)')).toBe('40 × 1/2 = 20');
  });

  it('converts bare \\frac and \\times outside math delimiters', () => {
    expect(normalizeAnswerMath('答えは \\frac{3}{4} で、40 \\times 0.75 = 30 です。'))
      .toBe('答えは 3/4 で、40 × 0.75 = 30 です。');
  });

  it('leaves dollar amounts without LaTeX commands untouched', () => {
    const text = '価格は $40 から $50 の間です。';
    expect(normalizeAnswerMath(text)).toBe(text);
  });

  it('does not touch fenced code blocks or inline code spans', () => {
    const fenced = '```\n$40 \\times \\frac{3}{4}$\n```';
    expect(normalizeAnswerMath(fenced)).toBe(fenced);
    const inline = 'コマンドは `$x \\times y$` と書きます。';
    expect(normalizeAnswerMath(inline)).toBe(inline);
  });

  it('returns text without math markers unchanged', () => {
    const text = '30人です。計算式：40人 × 0.75 = 30人';
    expect(normalizeAnswerMath(text)).toBe(text);
  });
});

// External audit 2026-12-11: the parenthesis check did not
// include "/", so a fraction whose part itself contains a
// slash lost its grouping and changed meaning
// (\frac{1}{a/b} → 1/a/b). The conversion must preserve
// meaning for nested fractions, roots, exponents and
// subscripts — parenthesize rather than flatten.
describe('normalizeAnswerMath meaning preservation (external audit 2026-12-11)', () => {
  it('parenthesizes a denominator that contains a slash', () => {
    expect(normalizeAnswerMath('$\\frac{1}{a/b}$')).toBe('1/(a/b)');
    expect(normalizeAnswerMath('$\\frac{a/b}{c/d}$')).toBe('(a/b)/(c/d)');
  });

  it('parenthesizes nested fractions', () => {
    expect(normalizeAnswerMath('$\\frac{1}{\\frac{2}{3}}$')).toBe('1/(2/3)');
    expect(normalizeAnswerMath('$\\frac{\\frac{1}{2}}{3}$')).toBe('(1/2)/3');
  });

  it('parenthesizes a root whose radicand contains a slash or fraction', () => {
    expect(normalizeAnswerMath('$\\sqrt{a/b}$')).toBe('√(a/b)');
    expect(normalizeAnswerMath('$\\sqrt{\\frac{1}{2}}$')).toBe('√(1/2)');
  });

  it('parenthesizes a fraction raised to a power', () => {
    expect(normalizeAnswerMath('$\\frac{2}{3}^2$')).toBe('(2/3)²');
    expect(normalizeAnswerMath('$\\sqrt{2}^2$')).toBe('(√2)²');
  });

  it('parenthesizes a fraction used as an exponent or subscript', () => {
    expect(normalizeAnswerMath('$x^\\frac{1}{2}$')).toBe('x^(1/2)');
    expect(normalizeAnswerMath('$x^{\\frac{1}{2}}$')).toBe('x^(1/2)');
    expect(normalizeAnswerMath('$a_{\\frac{1}{2}}$')).toBe('a_(1/2)');
  });

  it('still leaves simple fractions unparenthesized', () => {
    expect(normalizeAnswerMath('$\\frac{3}{4}$')).toBe('3/4');
    expect(normalizeAnswerMath('$\\sqrt{9}$')).toBe('√9');
  });
});

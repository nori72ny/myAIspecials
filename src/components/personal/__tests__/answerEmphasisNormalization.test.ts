import { describe, expect, it } from 'vitest';
import { normalizeAnswerEmphasis } from '../answerEmphasisNormalization';

const ZWSP = '\u200B';

describe('normalizeAnswerEmphasis', () => {
  it('separates a closing delimiter from inner punctuation when plain text follows', () => {
    expect(normalizeAnswerEmphasis('**子どもの興味を引く要素…**が大切です'))
      .toBe(`**子どもの興味を引く要素…${ZWSP}**が大切です`);
  });

  it('separates an opening delimiter from inner punctuation when plain text precedes', () => {
    expect(normalizeAnswerEmphasis('あ**「体験」**を重視'))
      .toBe(`あ**${ZWSP}「体験」${ZWSP}**を重視`);
  });

  it('leaves ordinary bold untouched', () => {
    expect(normalizeAnswerEmphasis('頻度は **月3回** です')).toBe('頻度は **月3回** です');
    expect(normalizeAnswerEmphasis('**月3回**、開催します')).toBe('**月3回**、開催します');
    expect(normalizeAnswerEmphasis('（**月3回**）')).toBe('（**月3回**）');
    expect(normalizeAnswerEmphasis('ポイントは **月3回。** です')).toBe('ポイントは **月3回。** です');
  });

  it('leaves arithmetic and code untouched', () => {
    expect(normalizeAnswerEmphasis('2 ** 3 を計算する')).toBe('2 ** 3 を計算する');
    expect(normalizeAnswerEmphasis('`**そのまま…**あ`')).toBe('`**そのまま…**あ`');
    expect(normalizeAnswerEmphasis('```\n**そのまま…**あ\n```')).toBe('```\n**そのまま…**あ\n```');
  });

  it('handles single-asterisk emphasis the same way', () => {
    expect(normalizeAnswerEmphasis('*要素…*が大切')).toBe(`*要素…${ZWSP}*が大切`);
  });
});

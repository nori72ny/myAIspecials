/**
 * 回答の太字（`**`）が日本語の句読点に隣接すると文字通り表示される
 * 問題への表示正規化（週次品質検査 第2回 欠陥#1、2026-11-30 実測）。
 *
 * CommonMark の強調規則（flanking）では、閉じ側の `**` が句読点の
 * 直後にあり、その後ろに通常の文字が続くと「閉じ」として認められ
 * ない。例：`**子どもの興味を引く要素…**が大切です` は、中の末尾が
 * `…`（句読点）で、閉じの直後が `が` のため、太字にならず `**` が
 * そのまま利用者の目に触れた。開き側も対称に、`あ**「体験」**い`
 * のように句読点で始まる太字が日本語に挟まると開けない。
 * ChatGPT／Claude 等はこの形でも太字にするため、利用者には
 * 描画漏れに見える。
 *
 * 対策：区切りの内側に隣接する文字が句読点のとき、区切りと
 * 句読点の間にゼロ幅スペース（U+200B）を挟む。ゼロ幅スペースは
 * 句読点でも空白でもないため flanking の判定が通り、表示上は
 * 見えない。開きか閉じかは、行内での区切りの出現順（強調の
 * 中か外か）で決める。地の文の `**太字**、` のような、もともと
 * 規則に通る形には触らない。
 *
 * 対象外（文字列として見せるのが正しい場所）：
 * - フェンスコードとコードスパンの中（K-15／3-A と同じ保護方針）
 * コピー操作は従来どおり原文を使う（表示だけを整える）。
 */

const ZERO_WIDTH_SPACE = '\u200B';

// 句読点の判定：Unicode の句読点カテゴリ全般＋波線（記号類だが
// 日本語の文章では句読点として振る舞う）。
const PUNCTUATION = /[\p{P}〜]/u;
const WHITESPACE = /\s/u;

function isPunctuation(char: string | undefined): boolean {
  return char !== undefined && PUNCTUATION.test(char);
}

function isPlainChar(char: string | undefined): boolean {
  return char !== undefined && !WHITESPACE.test(char) && !PUNCTUATION.test(char);
}

type EmphasisState = { strong: boolean; em: boolean };

/**
 * コードスパンの外側の断片について、` * ` の並びを開き／閉じの
 * 順序でたどり、flanking で落ちる隣接形だけゼロ幅スペースを
 * 挟む。状態は行の中で断片をまたいで引き継ぐ。
 */
function normalizeSegment(segment: string, state: EmphasisState, precedingChar: string | undefined): string {
  let result = '';
  let lastIndex = 0;
  let prevChar = precedingChar;
  for (const match of segment.matchAll(/\*+/g)) {
    const run = match[0];
    const index = match.index;
    const before = segment.slice(lastIndex, index);
    result += before;
    if (before) prevChar = before[before.length - 1];
    const nextChar = segment[index + run.length];
    const useStrong = run.length >= 2;
    const inside = useStrong ? state.strong : state.em;
    if (inside) {
      // 閉じ側が落ちる形：直前が句読点、直後が通常文字。
      if (isPunctuation(prevChar) && isPlainChar(nextChar)) result += ZERO_WIDTH_SPACE;
      result += run;
      if (useStrong) state.strong = false; else state.em = false;
      if (run.length >= 3) state.em = false;
    } else {
      result += run;
      // 開き側が落ちる形：直後が句読点、直前が通常文字。
      if (isPlainChar(prevChar) && isPunctuation(nextChar)) result += ZERO_WIDTH_SPACE;
      if (useStrong) state.strong = true; else state.em = true;
      if (run.length >= 3) state.em = true;
    }
    prevChar = '*';
    lastIndex = index + run.length;
  }
  result += segment.slice(lastIndex);
  return result;
}

function normalizeEmphasisOnLine(line: string): string {
  const state: EmphasisState = { strong: false, em: false };
  let result = '';
  let rest = line;
  let openTicks = 0;
  let prevChar: string | undefined;
  while (rest) {
    const tickMatch = rest.match(/`+/);
    if (!tickMatch || tickMatch.index === undefined) {
      result += openTicks ? rest : normalizeSegment(rest, state, prevChar);
      break;
    }
    const before = rest.slice(0, tickMatch.index);
    if (openTicks) {
      result += before;
    } else {
      result += normalizeSegment(before, state, prevChar);
    }
    if (before) prevChar = before[before.length - 1];
    const ticks = tickMatch[0];
    result += ticks;
    prevChar = '`';
    rest = rest.slice(tickMatch.index + ticks.length);
    if (!openTicks) openTicks = ticks.length;
    else if (ticks.length === openTicks) openTicks = 0;
  }
  return result;
}

export function normalizeAnswerEmphasis(text: string): string {
  let inFence = false;
  return text.split('\n').map((line) => {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    return normalizeEmphasisOnLine(line);
  }).join('\n');
}

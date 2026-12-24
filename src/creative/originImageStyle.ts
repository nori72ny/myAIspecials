export type OriginImageStyle = 'photo' | 'illustration' | 'manga' | 'watercolor';
export type OriginImageStyleChoice = 'auto' | OriginImageStyle;

const STYLE_DIRECTIVES: Record<OriginImageStyle, string> = {
  photo: 'Style: photorealistic photograph, natural light, realistic materials and proportions, no illustration or cartoon rendering.',
  illustration: 'Style: polished original digital illustration, clean shapes, deliberate linework and flat-to-soft shading, not a photograph.',
  manga: 'Style: original manga-style illustration, expressive ink linework, cel shading, dynamic composition, original characters only, no existing franchise characters, logos, or trademarked designs, not a photograph.',
  watercolor: 'Style: original watercolor painting on textured paper, translucent pigment washes, soft bleeding edges, visible brushwork, not a photograph.',
};
const ALL_STYLE_DIRECTIVES = Object.values(STYLE_DIRECTIVES);

// Priority order is deliberate: manga wording wins over generic
// illustration wording ("マンガのようなイラスト"). Antigravity
// inspection 2026-12-24 found partial-match false positives
// (がまんが, manganese, unrealistic photo), subject-word false
// positives (まんが喫茶, コミックマーケット, イラストレーター,
// 水彩絵の具セット), wide negation misses, and auto idempotency
// breakage ("no illustration" inside the photo directive).
const STYLE_PATTERNS: readonly { style: OriginImageStyle; pattern: RegExp }[] = [
  {
    style: 'manga',
    pattern: /(?:(?:マンガ|漫画)(?!の?(?:喫茶|カフェ|家|肉|本棚|棚|雑誌|コーナー|売場))|(?<!が|じ|ふ|ろ)まんが(?!の?(?:喫茶|カフェ|家|肉|本棚|棚|雑誌|コーナー|売場)|ある|ない|でき|すごい|あふれる|限界)|コミック(?!マーケット|ス)|\bmanga\b|\bcomic(?:[-\s]?book)?[-\s]?style\b)/giu,
  },
  {
    style: 'watercolor',
    pattern: /(?:水彩(?!絵の具|セット|パレット|筆)|\bwatercolou?r\b)/giu,
  },
  {
    style: 'illustration',
    pattern: /(?:イラスト(?!レーター)|アニメ風|絵画風|\billustration\b|\billustrated\b|\banime[-\s]?style\b)/giu,
  },
  {
    style: 'photo',
    pattern: /(?:写真風|写真のよう|写真みたい|写真っぽい|リアルな写真|実写|フォトリアル|\bphotorealistic\b|\bphoto[-\s]?style\b|\brealistic photo\b)/giu,
  },
];

const JP_NEGATED_AFTER =
  /^(?:風|調|系|タッチ|画|絵|スタイル|っぽくない|っぽい|っぽく|みたい(?:な)?|のよう(?:な)?|チック|の絵|のイラスト|の画|のスタイル)?(?:(?:の|もの|こと|感じ))?(?:(?:や|と|とか|または|もしくは|・)[^、。,.!?！？\s]{1,14})?(?:(?:では|じゃ|で)(?:なく|なくて|ない|ありません|ございません)|でもなく|でもなくて|ではない|じゃない|っぽくない|っぽくなく|にしないで|にせず|にはしないで|は(?:やめて|避けて|不要|NG|なし|無し)|を避けて|以外|抜き|なし|無し|NG|じゃなしに)/u;
const EN_NEGATED_BEFORE =
  /(?:\b(?:not|no|without|avoid|avoiding|skip|never|don'?t(?:\s+use|\s+make|\s+draw)?|instead\s+of|rather\s+than)\s+(?:(?:a|an|the|in|like|very|any|some|too)\s+){0,2}|\bnon-)$/iu;
const EN_NEGATED_COORD_BEFORE =
  /\b(?:not|no|without|instead\s+of|rather\s+than|avoid)\s+(?:(?:a|an|the|in|like|any)\s+)?[a-z][a-z -]{0,24}\b(?:or|nor)\s+(?:(?:a|an|the|in|like|any)\s+)?$/iu;

function hasNonNegatedMention(text: string, pattern: RegExp): boolean {
  pattern.lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const after = text.slice(end, end + 32);
    const before = text.slice(Math.max(0, start - 36), start);
    const negated =
      JP_NEGATED_AFTER.test(after) ||
      EN_NEGATED_BEFORE.test(before) ||
      EN_NEGATED_COORD_BEFORE.test(before);
    if (!negated) return true;
  }
  return false;
}

export function detectOriginImageStyle(input: string): OriginImageStyle | null {
  const text = input.normalize('NFKC');
  for (const { style, pattern } of STYLE_PATTERNS) {
    if (hasNonNegatedMention(text, pattern)) return style;
  }
  return null;
}

export function applyOriginImageStyle(prompt: string, choice: OriginImageStyleChoice = 'auto'): string {
  // Idempotency: a prompt already carrying any style directive is
  // left untouched in auto mode, so directive wording itself
  // ("no illustration") is never re-detected as a new style.
  if (choice === 'auto' && ALL_STYLE_DIRECTIVES.some((d) => prompt.includes(d))) {
    return prompt;
  }
  const style = choice === 'auto' ? detectOriginImageStyle(prompt) : choice;
  if (!style) return prompt;
  const directive = STYLE_DIRECTIVES[style];
  if (prompt.includes(directive)) return prompt;
  return `${prompt.trim()}\n\n${directive}`;
}

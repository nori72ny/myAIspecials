export type OriginImageStyle = 'photo' | 'illustration' | 'manga' | 'watercolor';
export type OriginImageStyleChoice = 'auto' | OriginImageStyle;

const STYLE_DIRECTIVES: Record<OriginImageStyle, string> = {
  photo: 'Style: photorealistic photograph, natural light, realistic materials and proportions, no illustration or cartoon rendering.',
  illustration: 'Style: polished original digital illustration, clean shapes, deliberate linework and flat-to-soft shading, not a photograph.',
  manga: 'Style: original manga-style illustration, expressive ink linework, cel shading, dynamic composition, original characters only, no existing franchise characters, logos, or trademarked designs, not a photograph.',
  watercolor: 'Style: original watercolor painting on textured paper, translucent pigment washes, soft bleeding edges, visible brushwork, not a photograph.',
};

export function detectOriginImageStyle(input: string): OriginImageStyle | null {
  const text = input.normalize('NFKC');
  if (/(?:マンガ|漫画|コミック|manga|comic[-\s]?style)/iu.test(text)) return 'manga';
  if (/(?:水彩|watercolou?r)/iu.test(text)) return 'watercolor';
  if (/(?:イラスト|アニメ風|絵画風|illustration|illustrated|anime[-\s]?style)/iu.test(text)) return 'illustration';
  if (/(?:写真風|写真のよう|実写|フォトリアル|photorealistic|photo[-\s]?style|realistic photo)/iu.test(text)) return 'photo';
  return null;
}

export function applyOriginImageStyle(prompt: string, choice: OriginImageStyleChoice = 'auto'): string {
  const style = choice === 'auto' ? detectOriginImageStyle(prompt) : choice;
  if (!style) return prompt;
  const directive = STYLE_DIRECTIVES[style];
  if (prompt.includes(directive)) return prompt;
  return `${prompt.trim()}\n\n${directive}`;
}

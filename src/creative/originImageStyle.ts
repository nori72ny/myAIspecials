export type OriginImageStyle =
  | 'photo' | 'illustration' | 'manga' | 'watercolor'
  | 'anime' | 'chibi' | 'ukiyoe' | 'pixel' | 'oil' | 'render3d'
  | 'flat' | 'lineart' | 'cinematic' | 'fantasy' | 'retro' | 'minimal';
export type OriginImageStyleChoice = 'auto' | OriginImageStyle;

const STYLE_DIRECTIVES: Record<OriginImageStyle, string> = {
  photo: 'Style: photorealistic photograph, natural light, realistic materials and proportions, no illustration or cartoon rendering.',
  illustration: 'Style: polished original digital illustration, clean shapes, deliberate linework and flat-to-soft shading, not a photograph.',
  manga: 'Style: original manga-style illustration, expressive ink linework, cel shading, dynamic composition, original characters only, no existing franchise characters, logos, or trademarked designs, not a photograph.',
  watercolor: 'Style: original watercolor painting on textured paper, translucent pigment washes, soft bleeding edges, visible brushwork, not a photograph.',
  anime: 'Style: original anime-style illustration, clean cel shading, expressive eyes, vivid color, original characters only, no existing franchise characters, logos, or trademarked designs, not a photograph.',
  chibi: 'Style: original chibi character illustration, super-deformed proportions, large head, small body, cute rounded shapes, original characters only, no existing franchise characters or logos, not a photograph.',
  ukiyoe: 'Style: original ukiyo-e woodblock print, flat color planes, bold contour lines, visible wood grain texture, traditional Japanese composition, not a photograph.',
  pixel: 'Style: pixel art, crisp visible square pixels, limited retro game palette, no anti-aliasing blur, not a photograph.',
  oil: 'Style: original oil painting on canvas, visible impasto brushstrokes, rich layered pigment, canvas texture, not a photograph.',
  render3d: 'Style: polished 3D render, soft studio lighting, smooth shaded surfaces, subtle reflections, clean background, not a photograph.',
  flat: 'Style: flat design illustration, simple geometric shapes, solid colors, no gradients, minimal shading, not a photograph.',
  lineart: 'Style: clean line art, confident ink contours, minimal or no fill color, generous white space, not a photograph.',
  cinematic: 'Style: cinematic scene, dramatic lighting, shallow depth of field, film color grading, wide composition.',
  fantasy: 'Style: dreamlike fantasy artwork, ethereal glow, magical atmosphere, rich imaginative detail, original designs only, not a photograph.',
  retro: 'Style: retro vintage poster artwork, muted nostalgic palette, grain texture, period typography-free composition, not a photograph.',
  minimal: 'Style: minimalist artwork, few elements, generous negative space, restrained palette, simple shapes, not a photograph.',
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
    style: 'chibi',
    pattern: /(?:ちびキャラ|デフォルメ(?:キャラ|風)?|\bchibi\b|\bsuper[-\s]?deformed\b)/giu,
  },
  {
    style: 'ukiyoe',
    pattern: /(?:浮世絵(?!展|の展覧|美術館)|\bukiyo[-\s]?e\b|\bwoodblock(?:[-\s]?print)?[-\s]?style\b)/giu,
  },
  {
    style: 'pixel',
    pattern: /(?:ピクセルアート|ドット絵|\bpixel[-\s]?art\b|\b(?:8|16)[-\s]?bit[-\s]?style\b)/giu,
  },
  {
    style: 'anime',
    pattern: /(?:アニメ風|アニメ調|アニメ絵|\banime[-\s]?style\b)/giu,
  },
  {
    style: 'oil',
    pattern: /(?:油彩|油絵(?!の具|セット)|\boil[-\s]?painting\b)/giu,
  },
  {
    style: 'watercolor',
    pattern: /(?:水彩(?!絵の具|セット|パレット|筆)|\bwatercolou?r\b)/giu,
  },
  {
    style: 'render3d',
    pattern: /(?:3Dレンダー|3DCG|立体CG|\b3d[-\s]?render(?:ing)?\b|\boctane[-\s]?render\b)/giu,
  },
  {
    style: 'flat',
    pattern: /(?:フラット(?:デザイン|イラスト|風)|\bflat[-\s]?(?:design|illustration)\b)/giu,
  },
  {
    style: 'lineart',
    pattern: /(?:線画(?:風)?(?!展)|ラインアート|\bline[-\s]?art\b)/giu,
  },
  {
    style: 'cinematic',
    pattern: /(?:シネマティック|映画風|映画のワンシーン|\bcinematic\b)/giu,
  },
  {
    style: 'fantasy',
    pattern: /(?:幻想的|ファンタジー風|夢幻的|\bfantasy[-\s]?style\b|\bdreamlike\b)/giu,
  },
  {
    style: 'retro',
    pattern: /(?:レトロ(?:風|調|デザイン|ポスター)|ヴィンテージ(?:風|ポスター)|\bretro[-\s]?style\b|\bvintage[-\s]?poster\b)/giu,
  },
  {
    style: 'minimal',
    pattern: /(?:ミニマル(?:風|デザイン|アート)|\bminimalist\b|\bminimal[-\s]?(?:design|art)\b)/giu,
  },
  {
    style: 'illustration',
    pattern: /(?:イラスト(?!レーター)|絵画風|\billustration\b|\billustrated\b|\banime[-\s]?style\b)/giu,
  },
  {
    style: 'photo',
    pattern: /(?:写真風|写真のよう|写真みたい|写真っぽい|リアルな写真|実写|フォトリアル|写実的|写実|リアルな|(?<!un)(?<!non-)\brealistic\b|\bphotorealistic\b|\bphoto[-\s]?style\b|\brealistic photo\b)/giu,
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

// Genre guidance: composition / light / texture hints per subject
// genre, appended only when a style directive is applied so plain
// unstyled requests stay unchanged. Original designs only; no
// existing characters, logos, or trademarked designs.
export type OriginImageGenre =
  | 'person' | 'animal' | 'landscape' | 'city' | 'interior' | 'food'
  | 'vehicle' | 'fantasy' | 'scifi' | 'history' | 'sport' | 'abstract'
  | 'diagram' | 'logo' | 'poster' | 'character' | 'still' | 'night' | 'season'
  | 'business' | 'sns' | 'ecommerce' | 'icon' | 'pattern' | 'fashion';
const GENRE_GUIDANCE: Record<OriginImageGenre, string> = {
  person: 'Composition: clear focal subject, natural pose and hands, expressive face, balanced framing.',
  animal: 'Composition: accurate anatomy and fur or feather texture, lively pose, clear silhouette.',
  landscape: 'Composition: layered foreground, middle ground and sky, atmospheric depth, balanced horizon.',
  city: 'Composition: coherent perspective, readable buildings and streets, lively but uncluttered detail.',
  interior: 'Composition: coherent room perspective, consistent furniture scale, warm believable light.',
  food: 'Composition: appetizing close framing, fresh texture and steam or gloss where fitting, clean table setting.',
  vehicle: 'Composition: accurate vehicle proportions and wheels, dynamic angle, clean reflections.',
  fantasy: 'Composition: original magical world, clear focal point, sense of wonder and scale.',
  scifi: 'Composition: original futuristic design, coherent technology details, dramatic scale.',
  history: 'Composition: period-accurate clothing and architecture, no modern objects unless requested.',
  sport: 'Composition: dynamic action pose, clear motion, accurate equipment and anatomy.',
  abstract: 'Composition: balanced shapes and color harmony, intentional negative space.',
  diagram: 'Composition: clean infographic layout, simple shapes, clear hierarchy, no readable text or letters; leave blank label space for text added later.',
  logo: 'Composition: simple memorable original mark, flat shapes, centered on plain background, no text or letters by default (at most one short invented word only if explicitly requested), no existing logos, brand names, or trademarked designs.',
  poster: 'Composition: bold focal image, strong contrast, space for title, minimal text.',
  character: 'Composition: original character design, full readable silhouette, expressive pose, plain or simple background.',
  still: 'Composition: carefully arranged objects, soft directional light, rich surface texture.',
  night: 'Composition: believable night lighting, glowing highlights, deep but readable shadows.',
  season: 'Composition: clear seasonal cues in colors and details, festive but uncluttered.',
  business: 'Composition: professional business scene, confident natural people, clean modern setting, no readable text, logos, or brand names.',
  sns: 'Composition: bold thumbnail framing readable at small size, one clear focal subject, strong contrast, no readable text.',
  ecommerce: 'Composition: clean product hero shot on plain background, accurate shape and material, soft shadow, no brand logos or readable labels.',
  icon: 'Composition: single simple icon symbol, bold silhouette readable at small size, plain background, no text.',
  pattern: 'Composition: seamless repeating pattern, even spacing, limited palette, no text or logos.',
  fashion: 'Composition: full outfit clearly visible, natural pose and hands, fabric drape and texture, no brand logos or readable text.',
};
const GENRE_PATTERNS: readonly { genre: OriginImageGenre; pattern: RegExp }[] = [
  { genre: 'sns', pattern: /SNS|サムネイル|thumbnail/iu },
  { genre: 'ecommerce', pattern: /EC|商品写真|商品画像|広告写真|product photo|e-?commerce/iu },
  { genre: 'icon', pattern: /アイコン|UI素材|icon/iu },
  { genre: 'pattern', pattern: /パターン|模様|壁紙柄|seamless pattern|pattern/iu },
  { genre: 'business', pattern: /ビジネス|会議|オフィス|商談|プレゼン|business|office meeting/iu },
  { genre: 'fashion', pattern: /ファッション|コートを着た|衣装|fashion|outfit/iu },
  { genre: 'diagram', pattern: /図解|インフォグラフィック|diagram|infographic/iu },
  { genre: 'logo', pattern: /ロゴ|logo/iu },
  { genre: 'poster', pattern: /ポスター|poster/iu },
  { genre: 'character', pattern: /キャラクター|キャラ|character/iu },
  { genre: 'food', pattern: /食べ物|料理|ラーメン|寿司|ケーキ|food|ramen|sushi|cake/iu },
  { genre: 'vehicle', pattern: /車|電車|飛行機|船|バイク|car|train|airplane|ship/iu },
  { genre: 'animal', pattern: /猫|犬|鳥|馬|魚|動物|cat|dog|bird|animal/iu },
  { genre: 'person', pattern: /人物|少女|少年|女性|男性|portrait|girl|boy|woman|man/iu },
  { genre: 'city', pattern: /都市|街並み|city|street/iu },
  { genre: 'interior', pattern: /室内|部屋|カフェの店内|interior|room/iu },
  { genre: 'night', pattern: /夜景|星空|night|starry/iu },
  { genre: 'season', pattern: /桜|紅葉|クリスマス|正月|夏祭り|cherry blossom|christmas/iu },
  { genre: 'sport', pattern: /スポーツ|サッカー|野球|sport|soccer|baseball/iu },
  { genre: 'scifi', pattern: /SF|宇宙船|ロボット|未来都市|sci-fi|spaceship|robot/iu },
  { genre: 'fantasy', pattern: /ファンタジー|魔法|ドラゴン|fantasy|dragon|magic/iu },
  { genre: 'history', pattern: /歴史|戦国|江戸|古代|historical|samurai/iu },
  { genre: 'abstract', pattern: /抽象|abstract/iu },
  { genre: 'still', pattern: /静物|still life/iu },
  { genre: 'landscape', pattern: /風景|海|山|森|夕焼け|landscape|sea|mountain|forest/iu },
];
export function detectOriginImageGenre(input: string): OriginImageGenre | null {
  const text = input.normalize('NFKC');
  for (const { genre, pattern } of GENRE_PATTERNS) {
    if (pattern.test(text)) return genre;
  }
  return null;
}
export function applyOriginImageGenreGuidance(prompt: string): string {
  if (prompt.includes('Composition:')) return prompt;
  const genre = detectOriginImageGenre(prompt);
  if (!genre) return prompt;
  return `${prompt.trim()}\n\n${GENRE_GUIDANCE[genre]}`;
}

// Layered conflict resolution (Antigravity 2026-12-24): realism /
// main medium wins as the primary style; chibi (proportion) and
// cinematic / fantasy / retro / minimal (mood) are modifiers that
// coexist instead of silently replacing the main style. Example:
// "シネマティックな写真" -> photo directive + cinematic modifier.
const MODIFIER_STYLES: readonly OriginImageStyle[] = ['chibi', 'cinematic', 'fantasy', 'retro', 'minimal'];
export function detectOriginImageStyles(input: string): OriginImageStyle[] {
  const text = input.normalize('NFKC');
  const found: OriginImageStyle[] = [];
  for (const { style, pattern } of STYLE_PATTERNS) {
    if (hasNonNegatedMention(text, pattern)) found.push(style);
  }
  return found;
}

export function applyOriginImageStyle(prompt: string, choice: OriginImageStyleChoice = 'auto'): string {
  // Idempotency: a prompt already carrying any style directive is
  // left untouched in auto mode, so directive wording itself
  // ("no illustration") is never re-detected as a new style.
  if (choice === 'auto' && ALL_STYLE_DIRECTIVES.some((d) => prompt.includes(d))) {
    return prompt;
  }
  const detected = choice === 'auto' ? detectOriginImageStyles(prompt) : [choice];
  const primary = detected.find((s) => !MODIFIER_STYLES.includes(s)) ?? detected[0];
  if (!primary) return prompt;
  const directives = [primary, ...detected.filter((s) => s !== primary && MODIFIER_STYLES.includes(s))]
    .map((s) => STYLE_DIRECTIVES[s])
    .filter((d) => !prompt.includes(d));
  if (directives.length === 0) return prompt;
  return applyOriginImageGenreGuidance(`${prompt.trim()}\n\n${directives.join('\n')}`);
}

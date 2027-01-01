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
  // External inspection 2026-12-31 (3/12 pass): every failure was
  // pseudo-text left on small signs, tags, labels and markings.
  // "Blank signboards" still invites signboards; remove the objects
  // themselves and name the small-item traps explicitly.
  retro: 'Style: retro vintage poster artwork, muted nostalgic palette, grain texture, period composition, not a photograph. No shop signs, no signboards, no banners, no hanging plaques: facades are plain weathered wood and plaster with awnings, noren curtains and blank lanterns instead of signs. No text, no lettering, no kanji, no kana, no calligraphy anywhere, and no small written items either: no paper tags, no price cards, no labels, no stickers, no crate stencils, no markings on vehicles, post boxes or walls, no license plates, no engravings or carvings on stone, wood or metal, no letter-like patterns on mats, rugs, fabrics or curtains, and no wooden boards above stalls or doorways.',
  minimal: 'Style: minimalist artwork, few elements, generous negative space, restrained palette, simple shapes, not a photograph.',
};
const ALL_STYLE_DIRECTIVES = Object.values(STYLE_DIRECTIVES);

// Classification must never read the generation prompt assembled from
// the user's request plus style directives and composition guidance:
// directive wording such as "no logos", "shading" or "poster artwork"
// otherwise flips genre/purpose classification. The selected style is
// therefore carried as a small metadata marker, and classifiers read
// only the request text recovered by
// extractOriginImageClassificationInput. The marker is stripped before
// the prompt reaches generation (see rasterVisualPlannerV15).
const STYLE_MARKER_PATTERN = /\[\[origin-image-style:(photo|illustration|manga|watercolor|anime|chibi|ukiyoe|pixel|oil|render3d|flat|lineart|cinematic|fantasy|retro|minimal)\]\]/g;

export type OriginImageClassificationInput = {
  /** The user's own request, with generated directive/guidance
   *  sections and the style marker removed. */
  requestText: string;
  /** The explicitly selected (or legacy directive-implied) style. */
  style: OriginImageStyle | null;
};

export function extractOriginImageClassificationInput(prompt: string): OriginImageClassificationInput {
  let style: OriginImageStyle | null = null;
  let text = prompt.replace(STYLE_MARKER_PATTERN, (_match, value: OriginImageStyle) => {
    style = value;
    return ' ';
  });
  // Legacy styled prompts (no marker): infer the style from the exact
  // directive that is present, then remove every known directive and
  // guidance string so its wording cannot classify the request.
  for (const [name, directive] of Object.entries(STYLE_DIRECTIVES) as [OriginImageStyle, string][]) {
    if (text.includes(directive)) {
      if (!style) style = name;
      text = text.split(directive).join(' ');
    }
  }
  for (const guidance of Object.values(GENRE_GUIDANCE)) {
    if (text.includes(guidance)) text = text.split(guidance).join(' ');
  }
  // Generated sections are appended as their own paragraphs headed by
  // "Style:" / "Composition:". Drop those paragraphs wholesale so a
  // future wording change in a directive or guidance cannot change
  // classification either.
  const requestText = text
    .split(/\n{2,}/)
    .filter((paragraph) => !/^\s*(?:Style|Composition)\s*:/i.test(paragraph))
    .join('\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  return { requestText, style };
}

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
// English alternatives carry word boundaries so ordinary words that
// merely contain a genre keyword (reflections, shading, cartoon,
// restrained) never classify a request. Priority order is deliberate:
// utility genres (sns/ecommerce/icon/diagram/logo/poster) win over
// subject genres, and a concrete animal subject wins over the generic
// character wording ("ちびキャラのパンダ" is an animal subject).
const GENRE_PATTERNS: readonly { genre: OriginImageGenre; pattern: RegExp }[] = [
  { genre: 'sns', pattern: /\bSNS\b|サムネイル|\bthumbnail\b/iu },
  { genre: 'ecommerce', pattern: /\bEC(?![A-Za-z])|商品写真|商品画像|広告写真|\bproduct photo\b|\be-?commerce\b/iu },
  { genre: 'icon', pattern: /アイコン|UI素材|\bicons?\b/iu },
  { genre: 'pattern', pattern: /パターン|模様|壁紙柄|\bseamless pattern\b|\bpattern\b/iu },
  { genre: 'business', pattern: /ビジネス|会議|オフィス|商談|プレゼン|\bbusiness\b|\boffice meeting\b/iu },
  { genre: 'fashion', pattern: /ファッション|コートを着た|衣装|\bfashion\b|\boutfit\b/iu },
  { genre: 'diagram', pattern: /図解|インフォグラフィック|\bdiagram\b|\binfographic\b/iu },
  { genre: 'logo', pattern: /ロゴ|\blogos?\b/iu },
  { genre: 'poster', pattern: /ポスター|\bposter\b/iu },
  { genre: 'food', pattern: /食べ物|料理|ラーメン|寿司|ケーキ|\bfood\b|\bramen\b|\bsushi\b|\bcake\b/iu },
  { genre: 'vehicle', pattern: /自転車|自動車|車(?!輪)|電車|飛行機|船|バイク|\bcars?\b|\btrains?\b|\bairplane\b|\bship\b/iu },
  { genre: 'animal', pattern: /猫|犬|鳥|馬|魚|鹿|パンダ|動物|\bcats?\b|\bdogs?\b|\bbirds?\b|\banimals?\b|\bpanda\b/iu },
  { genre: 'character', pattern: /キャラクター|キャラ|\bcharacter\b/iu },
  { genre: 'person', pattern: /人物|少女|少年|女性|男性|\bportrait\b|\bgirl\b|\bboy\b|\bwoman\b|\bman\b/iu },
  { genre: 'city', pattern: /都市|街並み|温泉街|商店街|\bcity\b|\bstreet\b/iu },
  { genre: 'interior', pattern: /室内|部屋|リビング|居間|寝室|カフェの店内|\binterior\b|\broom\b/iu },
  { genre: 'night', pattern: /夜景|星空|\bnight\b|\bstarry\b/iu },
  { genre: 'season', pattern: /桜|紅葉|クリスマス|正月|夏祭り|\bcherry blossom\b|\bchristmas\b/iu },
  { genre: 'sport', pattern: /スポーツ|サッカー|野球|\bsport\b|\bsoccer\b|\bbaseball\b/iu },
  { genre: 'scifi', pattern: /\bSF\b|宇宙船|ロボット|未来都市|\bsci-fi\b|\bspaceship\b|\brobot\b/iu },
  { genre: 'fantasy', pattern: /ファンタジー|魔法|ドラゴン|\bfantasy\b|\bdragon\b|\bmagic\b/iu },
  { genre: 'history', pattern: /歴史|戦国|江戸|古代|\bhistorical\b|\bsamurai\b/iu },
  { genre: 'abstract', pattern: /抽象|\babstract\b/iu },
  { genre: 'still', pattern: /静物|\bstill life\b/iu },
  { genre: 'landscape', pattern: /風景|海|山|森|夕焼け|ひまわり|畑|\blandscape\b|\bsea\b|\bmountain\b|\bforest\b/iu },
];
const UTILITY_GENRES: readonly OriginImageGenre[] = ['sns', 'ecommerce', 'icon', 'diagram', 'logo', 'poster'];

const GENRE_NEGATED_AFTER =
  /^(?:風|調|っぽい|っぽく)?(?:なし|無し|不要|ではなく|じゃなく|じゃない|ではない|っぽくなく|っぽくない|を避けて|は避けて|以外|抜き)/u;
const GENRE_NEGATED_BEFORE =
  /\b(?:no|not|without|avoid|avoiding|never|instead\s+of|rather\s+than)\s+(?:(?:a|an|the|any)\s+)?$/iu;

function hasNonNegatedGenreMention(text: string, pattern: RegExp): boolean {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  for (const match of text.matchAll(global)) {
    const start = match.index;
    const end = start + match[0].length;
    const after = text.slice(end, end + 16);
    const before = text.slice(Math.max(0, start - 28), start);
    if (!GENRE_NEGATED_AFTER.test(after) && !GENRE_NEGATED_BEFORE.test(before)) return true;
  }
  return false;
}

/**
 * Genre is classified from the user's request text only. Callers that
 * hold a styled (generation) prompt must pass it through
 * extractOriginImageClassificationInput first; `style` is the selected
 * style metadata, used only where the style itself defines the genre
 * (fantasy mood over an ordinary subject).
 */
export function detectOriginImageGenre(
  input: string,
  style?: OriginImageStyle | null,
): OriginImageGenre | null {
  const text = input.normalize('NFKC');
  for (const { genre, pattern } of GENRE_PATTERNS) {
    if (!UTILITY_GENRES.includes(genre)) continue;
    if (hasNonNegatedGenreMention(text, pattern)) return genre;
  }
  if (style === 'fantasy') return 'fantasy';
  for (const { genre, pattern } of GENRE_PATTERNS) {
    if (UTILITY_GENRES.includes(genre)) continue;
    if (hasNonNegatedGenreMention(text, pattern)) return genre;
  }
  return null;
}
export function applyOriginImageGenreGuidance(prompt: string): string {
  if (prompt.includes('Composition:')) return prompt;
  const { requestText, style } = extractOriginImageClassificationInput(prompt);
  const genre = detectOriginImageGenre(requestText, style);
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
  // Genre guidance is chosen from the user's request plus the selected
  // style metadata only — never from the directive wording appended
  // below. The marker carries the style selection to downstream
  // classifiers without letting directive text classify the request.
  const { requestText } = extractOriginImageClassificationInput(prompt);
  const genre = prompt.includes('Composition:')
    ? null
    : detectOriginImageGenre(requestText, primary);
  const sections = [`${prompt.trim()}\n\n${directives.join('\n')}`];
  if (genre) sections.push(GENRE_GUIDANCE[genre]);
  sections.push(`[[origin-image-style:${primary}]]`);
  return sections.join('\n\n');
}

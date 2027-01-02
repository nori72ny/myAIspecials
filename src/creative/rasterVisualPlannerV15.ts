import {
  extractOriginImageClassificationInput,
  type OriginImageStyle,
} from './originImageStyle.js';
import { resolveRasterVisualTemplateV15 } from './rasterVisualTemplatesV15.js';
import { WORLD_CLASS_ORIGINALITY_CONSTRAINT_V16 } from './worldClassImagePromptCompilerV16.js';
import {
  extractClockHandSpecV15,
  extractRequestedPlainBandV15,
  type RasterClockHandSpecV15,
  type RasterRequestedPlainBandV15,
} from './rasterDeterministicVisualChecksV15.js';
export type RasterVisualPurposeV15 =
  | 'photograph'
  | 'illustration'
  | 'advertisement'
  | 'social'
  | 'poster'
  | 'thumbnail'
  | 'product'
  | 'portrait'
  | 'infographic'
  | 'ui-visual'
  | 'logo'
  | 'icon';

export type RasterVisualPlanV15 = {
  version: 'raster-visual-plan-v1';
  originalRequest: string;
  ready: boolean;
  questions: readonly string[];
  purpose: RasterVisualPurposeV15;
  platform: string;
  templateId: string;
  safeMarginPct: number;
  typographyZone: string;
  width: number;
  height: number;
  style: readonly string[];
  composition: readonly string[];
  lighting: readonly string[];
  camera: readonly string[];
  exactText: readonly string[];
  requiresDeterministicTypography: boolean;
  /** Plain-band share the request itself states, if any (measured
   *  deterministically against the delivered pixels). Always set by
   *  the planner; optional in the type so existing plan literals in
   *  tests and tools stay valid. */
  requestedPlainBand?: RasterRequestedPlainBandV15 | null;
  /** Clock-hand positions the request states, if any (measured
   *  deterministically against the delivered pixels). */
  clockHandSpec?: RasterClockHandSpecV15 | null;
  compiledPrompt: string;
  negativePrompt: string;
};

const STYLE_RULES: readonly [RegExp, string][] = [
  [/(?:高級|luxur|premium|上質|洗練)/i, 'premium restrained visual language, generous negative space, controlled contrast'],
  [/(?:ミニマル|minimal|シンプル|simple)/i, 'minimal composition, reduced visual noise, intentional spacing'],
  [/(?:未来|futur|先進|advanced)/i, 'refined futuristic design without generic sci-fi clichés'],
  [/(?:かわいい|cute|kawaii)/i, 'warm approachable playful styling with clean shapes'],
  [/(?:リアル|写実|photoreal|realistic|写真)/i, 'photorealistic materials, natural texture, physically plausible detail'],
  [/(?:映画|cinematic|シネマ)/i, 'cinematic visual storytelling with controlled depth and atmosphere'],
  [/(?:editorial|雑誌)/i, 'editorial art direction, disciplined hierarchy, sophisticated spacing'],
  [/(?:anime|アニメ|セル画)/i, 'high-quality anime illustration with coherent anatomy and clean linework'],
  [/(?:manga|漫画|マンガ|comic)/i, 'refined manga illustration with confident linework, controlled screentones and expressive composition'],
  [/(?:watercolor|水彩)/i, 'watercolor illustration with organic pigments and subtle paper texture'],
  [/(?:oil painting|oil-paint|油彩|油絵)/i, 'traditional oil-painting treatment with layered pigments, visible brushwork and tonal depth'],
  [/(?:3d|CG|render|レンダー)/i, 'high-end physically based 3D rendering with polished geometry and realistic global illumination'],
  [/(?:vector|ベクター|フラットイラスト)/i, 'clean vector-like forms, crisp geometry, flat controlled surfaces'],
];

// Purpose is classified from the user's request text only (see
// extractOriginImageClassificationInput): generated style directives
// and composition guidance are stripped before this runs, English
// alternatives carry word boundaries, and negated mentions
// ("ロゴなし", "no logos", "広告っぽくなく") never select a purpose.
const PURPOSE_NEGATED_AFTER =
  /^(?:風|調|っぽい|っぽく)?(?:なし|無し|不要|ではなく|じゃなく|じゃない|ではない|っぽくなく|っぽくない|を避けて|は避けて|以外|抜き)/u;
const PURPOSE_NEGATED_BEFORE =
  /\b(?:no|not|without|avoid|avoiding|never|instead\s+of|rather\s+than)\s+(?:(?:a|an|the|any)\s+)?$/iu;

function hasPurposeMention(input: string, pattern: RegExp): boolean {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  for (const match of input.matchAll(global)) {
    const start = match.index;
    const end = start + match[0].length;
    const after = input.slice(end, end + 16);
    const before = input.slice(Math.max(0, start - 28), start);
    if (!PURPOSE_NEGATED_AFTER.test(after) && !PURPOSE_NEGATED_BEFORE.test(before)) return true;
  }
  return false;
}

function purposeFor(input: string, style: OriginImageStyle | null): RasterVisualPurposeV15 {
  if (hasPurposeMention(input, /(?:ロゴ|\blogos?\b)/i)) return 'logo';
  if (hasPurposeMention(input, /(?:アイコン|\bapp icon\b|\bfavicon\b|\bicons?\b)/i)) return 'icon';
  // Preserve product-specific art direction when a product is also being advertised.
  if (hasPurposeMention(input, /(?:商品広告|商品写真|商品画像|\bproduct\s+ad\b|\bproduct\s+photography\b|物撮り|\bEC(?![A-Za-z])|パッケージ|ボトル|化粧品|料理|ジュエリー|時計|バッグ)/i)) return 'product';
  if (hasPurposeMention(input, /(?:広告|\badvertisements?\b|\bads?\b|\bcampaign\b|キャンペーン|訴求)/i)) return 'advertisement';
  if (hasPurposeMention(input, /(?:商品|\bproducts?\b)/i)) return 'product';
  if (hasPurposeMention(input, /(?:\bInstagram\b|インスタ|\bSNS\b|\bsocial\b|X投稿|\bLinkedIn\b)/i)) return 'social';
  if (hasPurposeMention(input, /(?:ポスター|\bposter\b)/i)) return 'poster';
  if (hasPurposeMention(input, /(?:サムネ|\bthumbnail\b|\bYouTube\b)/i)) return 'thumbnail';
  if (hasPurposeMention(input, /(?:人物|\bportrait\b|ポートレート|顔写真)/i)) return 'portrait';
  if (hasPurposeMention(input, /(?:インフォグラフィック|\binfographic\b|図解)/i)) return 'infographic';
  if (hasPurposeMention(input, /(?:\bUI\b|画面|\bdashboard\b|\bapp screen\b|\bmockup\b)/i)) return 'ui-visual';
  // An explicitly selected style decides the medium when the request
  // itself names no purpose: photo selection is a photograph even
  // though the request says 「描いて」, every other selected style is
  // an illustration. Cinematic is a mood modifier over a photographic
  // scene unless the request says otherwise.
  if (style === 'photo' || style === 'cinematic') return 'photograph';
  if (style) return 'illustration';
  if (hasPurposeMention(input, /(?:イラスト|\billustration\b|\bdraw\b|描いて|\banime\b|アニメ|漫画|\bmanga\b|水彩|油絵|\bvector\b)/i)) return 'illustration';
  return 'photograph';
}


function quotedText(input: string): string[] {
  const values: string[] = [];
  const patterns = [
    /「([^」]{1,120})」/g,
    /『([^』]{1,120})』/g,
    /"([^"\n]{1,120})"/g,
    /'([^'\n]{1,120})'/g,
  ];
  for (const pattern of patterns) {
    for (const match of input.matchAll(pattern)) {
      const value = match[1]?.trim();
      if (value && !values.includes(value)) values.push(value);
    }
  }
  if (values.length === 0) {
    const explicit = input.match(/(?:文字|テキスト|コピー|見出し|title|headline|caption|text)\s*(?:は|:|：)\s*([^。\n]{1,120})/i)?.[1];
    const normalizedExplicit = explicit ? explicit.trim().replace(/[。,.，]+$/g, '') : '';
    // A negation directive ("文字は入れないで", "文字は不要です") is an
    // instruction to keep text OUT, never a required string. Capturing
    // it as exactText made every no-text scene fail closed as
    // TEXT_UNVERIFIED (retro style 0/12, 2026-12-27..30: textHandling
    // defect count 1, all other axes clean, score 93, below floor).
    const isNegationDirective = /^(?:入れない|表示しない|載せない|なし|無し|不要|いらない|要らない)/.test(normalizedExplicit);
    if (normalizedExplicit && !isNegationDirective && !values.includes(normalizedExplicit)) values.push(normalizedExplicit);
  }
  if (values.length === 0) {
    // Clarification continuation (2026-11-29 repair): the app resumes a
    // pending image request by appending the user's answer after a
    // "\n\n追加条件:" marker. Users answering the exact-text question
    // naturally reply WITHOUT quote marks ("星空コンサート" or
    // "タイトルは星空コンサート"), so the question fired again and the
    // loop never converged. Read the answer segment as the answer it
    // is: labeled forms first (タイトルは… / 日時は…), otherwise the
    // whole segment when it is short and carries no size/platform
    // markers (those answer the ratio question, not this one).
    const marker = '\n\n追加条件:';
    const markerIndex = input.lastIndexOf(marker);
    const head = markerIndex >= 0 ? input.slice(0, markerIndex) : '';
    // Guard: only when the original request actually asks for text.
    // Without this, an answer to a DIFFERENT question (ratio, style)
    // would be misread as text to render on the image.
    if (markerIndex >= 0
      && /(?:文字|テキスト|コピー|ロゴ|タイトル|題名|見出し|title|headline|caption)/i.test(head)
      && !explicitlyRequestsNoText(head)) {
      const segment = input.slice(markerIndex + marker.length).trim();
      const labeled = [...segment.matchAll(/(?:タイトル|題名|見出し|文字|テキスト|コピー|日時|日付|著者名|名前)\s*(?:は|:|：)\s*([^、。\n]{1,60})/g)]
        .map((match) => (match[1] ?? '').trim().replace(/(?:です|でした)$/, '').replace(/(?:で|を|に|が|は)$/, '').trim())
        .filter(Boolean);
      if (labeled.length > 0) {
        for (const value of labeled) if (!values.includes(value)) values.push(value);
      } else if (segment.length > 0 && segment.length <= 60
        && !/(?:\d\s*[:：/]\s*\d|縦長|横長|正方形|instagram|インスタ|youtube|story|ストーリー)/i.test(segment)) {
        const whole = segment.replace(/[。.]+$/g, '').trim();
        if (whole && !values.includes(whole)) values.push(whole);
      }
    }
  }
  if (values.length === 0 && /(?:ロゴ|logo)/i.test(input) && /\bORIGIN\b/i.test(input)) values.push('ORIGIN');
  return values.slice(0, 8);
}

function explicitlyRequestsNoText(input: string): boolean {
  return /(?:文字|テキスト|コピー|ロゴ)\s*(?:は|を)?\s*(?:なし|無し|不要|入れない|表示しない|載せない)/i.test(input)
    || /(?:文字|テキスト|コピー|ロゴ)[^。\n]{0,12}(?:不要|なし|無し)/i.test(input)
    || /\b(?:no\s+text|without\s+text|text[-\s]?free|no\s+words|no\s+lettering|no\s+logo)\b/i.test(input);
}

// 主役の有無は題材の「具体性」で判定する（文字数ではない）。画像語・作成
// 動詞を取り除いた後に、助詞や言いよどみ（フィラー）だけしか残らなければ
// 主役なし。内容のある語が1つでも残れば主役ありとするため、「青い鳥」
// 「富士山」「猫」のような短くても具体的な題材は確認なしで生成に進む。
// 以前の「除去後の残りが4文字以上」という長さ判定は、具体的な短い題材
// まで未充足にして確認質問を返していた（2026-11-13 本番で再現）。
const SUBJECT_FILLER_TOKEN = /^(?:これ|それ|あれ|この|その|あの|どの|何か|なにか|なんか|えっと|うーん|あのー|something|anything|it|this|that|a|an|the)$/i;
// 文末側に連なる助詞・丁寧語だけを取り除くための後置パターン。内容語の
// 末尾がたまたま同じ文字でも、語そのものが残る限り主役判定は変わらない
// （ここでは「空になったかどうか」だけを見るため）。
const SUBJECT_TRAILING_PARTICLES = /(?:の|を|に|が|は|へ|と|も|で|だけ|から|まで|より|だ|です)+$/;

function meaningfulSubject(input: string): boolean {
  const residue = input
    .replace(/(?:画像|イラスト|写真|絵|ポスター|バナー|サムネ(?:イル)?|ロゴ|アイコン|壁紙|アート|キービジュアル)/gi, ' ')
    .replace(/(?:作って|作成して|生成して|描いて|お願い(?:します)?|ほしい|欲しい|ください)/g, ' ')
    .replace(/\b(?:generate|create|make|draw|render|design|please|image|picture|illustration|poster|banner|thumbnail|logo|icon|wallpaper|artwork|key visual)\b/gi, ' ');
  return residue
    .split(/[\s。、,.!?！？・:：/]+/)
    .map((token) => token.replace(SUBJECT_TRAILING_PARTICLES, ''))
    .some((token) => token.length > 0 && !SUBJECT_FILLER_TOKEN.test(token));
}

function questionsFor(input: string, requestedSize?: { width?: number; height?: number }): string[] {
  const questions: string[] = [];
  if (!meaningfulSubject(input)) {
    questions.push('何を主役にした画像にしますか？ 例：人物、商品、風景、ORIGINの広告ビジュアル');
  }
  const hasExplicitRequestedSize = Number.isInteger(requestedSize?.width)
    && Number.isInteger(requestedSize?.height)
    && Number(requestedSize?.width) >= 256
    && Number(requestedSize?.width) <= 1536
    && Number(requestedSize?.height) >= 256
    && Number(requestedSize?.height) <= 1536;
  const hasKnownYoutubeThumbnailRatio = /YouTube[^。\n]{0,24}サムネ/i.test(input);
  if (/(?:SNS|ポスター|バナー|サムネ|Instagram|インスタ|YouTube)/i.test(input)
    && !hasKnownYoutubeThumbnailRatio
    && !hasExplicitRequestedSize
    && !/(?:9\s*[:：/]\s*16|16\s*[:：/]\s*9|4\s*[:：/]\s*5|1\s*[:：/]\s*1|2\s*[:：/]\s*3|縦長|横長|正方形|story|portrait|landscape|square|A4)/i.test(input)) {
    questions.push('主な使用先と比率はどれですか？ 例：Instagram 4:5、Story 9:16、YouTube 16:9');
  }
  if (/(?:文字|テキスト|コピー|ロゴ|title|headline|caption)/i.test(input)
    && !explicitlyRequestsNoText(input)
    && quotedText(input).length === 0) {
    questions.push('画像に必ず入れる文字を、そのまま正確に教えてください。');
  }
  return questions.slice(0, 3);
}

function styleFor(input: string): string[] {
  const styles = STYLE_RULES.filter(([pattern]) => pattern.test(input)).map(([, value]) => value);
  if (!styles.length) styles.push('clean professional visual direction with coherent subject detail');
  return styles.slice(0, 5);
}

function compositionFor(purpose: RasterVisualPurposeV15): string[] {
  if (purpose === 'advertisement' || purpose === 'poster') {
    return ['clear single hero subject', 'strong visual hierarchy', 'intentional negative space for copy', 'safe margins around critical content'];
  }
  if (purpose === 'thumbnail') {
    return ['immediate focal point', 'high subject-background separation', 'readable at small size', 'avoid edge crowding'];
  }
  if (purpose === 'product') {
    return ['hero product remains unmistakable', 'accurate product geometry', 'controlled reflections', 'clean supporting environment'];
  }
  if (purpose === 'portrait') {
    return ['natural face and anatomy', 'clean silhouette', 'eyes as primary focus', 'balanced headroom'];
  }
  if (purpose === 'infographic' || purpose === 'ui-visual') {
    return ['structured information hierarchy', 'clean grid', 'ample whitespace', 'precise alignment'];
  }
  if (purpose === 'logo' || purpose === 'icon') {
    return ['single memorable mark', 'strong silhouette', 'balanced negative space', 'works at small size', 'avoid unnecessary mockups'];
  }
  return ['clear primary subject', 'balanced depth', 'intentional framing', 'natural visual hierarchy'];
}

function lightingFor(purpose: RasterVisualPurposeV15, input: string): string[] {
  if (/(?:夜|night|暗|dark)/i.test(input)) return ['controlled low-key lighting', 'preserve readable subject separation', 'avoid crushed blacks'];
  if (purpose === 'product' || purpose === 'advertisement') return ['controlled commercial key light', 'subtle fill', 'precise highlights and reflections'];
  if (purpose === 'portrait') return ['soft directional key light', 'natural skin tones', 'subtle eye catchlights'];
  if (purpose === 'logo' || purpose === 'icon' || purpose === 'infographic' || purpose === 'ui-visual') return ['flat controlled presentation unless depth is explicitly requested'];
  return ['coherent physically plausible lighting', 'consistent shadows and reflections'];
}

function cameraFor(purpose: RasterVisualPurposeV15): string[] {
  if (purpose === 'portrait') return ['85mm-equivalent portrait perspective', 'eye-level camera unless requested otherwise', 'natural depth of field'];
  if (purpose === 'product') return ['commercial product photography perspective', 'minimal lens distortion', 'precise focus on product details'];
  if (purpose === 'photograph' || purpose === 'advertisement') return ['natural photographic perspective', 'controlled depth of field', 'avoid extreme lens distortion'];
  if (purpose === 'logo' || purpose === 'icon' || purpose === 'infographic' || purpose === 'ui-visual') return ['orthographic or flat presentation where appropriate'];
  return ['camera treatment appropriate to the requested visual style'];
}

// Copyright policy (owner policy, adopted 2026-11-16): the compiled
// prompt carries the originality constraint from the prompt compiler's
// profile-constraint set, plus a purpose-specific line where the
// imitation risk concentrates — marks and logos must be original
// designs, and commercial work must keep branding generic.
function originalityConstraintsFor(purpose: RasterVisualPurposeV15): string[] {
  const constraints = [WORLD_CLASS_ORIGINALITY_CONSTRAINT_V16];
  if (purpose === 'logo' || purpose === 'icon') {
    constraints.push('The mark must be an original design created for this request: never reproduce, redraw, or approximate an existing logo, emblem, mascot, or trademarked symbol.');
  }
  if (purpose === 'product' || purpose === 'advertisement') {
    constraints.push('Keep all product branding generic and original: do not reproduce real brand logos, labels, or trademarked packaging designs.');
  }
  return constraints;
}

function compiledPrompt(input: string, plan: Omit<RasterVisualPlanV15, 'compiledPrompt' | 'negativePrompt'>): string {
  const exactTextInstruction = plan.exactText.length
    ? `Critical text will be rendered later by ORIGIN deterministic typography: ${plan.exactText.map((value) => `"${value}"`).join(', ')}. Reserve a clean high-contrast typography-safe region, but do not render this critical text yourself. Do not invent additional words or logos and avoid drawing conflicting copy.`
    : 'Do not render any text, letters, numbers, labels, logos, watermarks, or signatures anywhere in the image. Any signboards, banners, curtains, posters, or panels that belong to the scene must be completely blank and unlettered.';
  return [
    'Create a polished production-quality image from the following user request.',
    `User request: ${input.trim()}`,
    `Purpose: ${plan.purpose}. Platform: ${plan.platform}. Template: ${plan.templateId}. Output: ${plan.width}x${plan.height}.`,
    `Safe area: keep critical content at least ${plan.safeMarginPct}% away from the canvas edge. Typography zone: ${plan.typographyZone}.`,
    `Art direction: ${plan.style.join('; ')}.`,
    `Composition: ${plan.composition.join('; ')}.`,
    `Lighting: ${plan.lighting.join('; ')}.`,
    `Camera/rendering: ${plan.camera.join('; ')}.`,
    exactTextInstruction,
    `Originality: ${originalityConstraintsFor(plan.purpose).join(' ')}`,
    'Prioritize instruction following, coherent geometry, natural anatomy where applicable, realistic contact and shadows, clean edges, and a deliberate professional finish.',
  ].join('\n');
}

export function planRasterVisualRequestV15(
  input: string,
  requestedSize?: { width?: number; height?: number },
): RasterVisualPlanV15 {
  const normalized = input.normalize('NFKC').trim();
  // Classification (purpose, template, exact text, questions, measured
  // specs) reads only the user's request plus the selected-style
  // metadata. The assembled generation prompt — style directives and
  // composition guidance included — is kept for art direction and the
  // compiled prompt, with the style marker removed.
  const classification = extractOriginImageClassificationInput(normalized);
  const classificationText = classification.requestText;
  const originalRequest = normalized
    .replace(/\[\[origin-image-style:[a-z0-9]+\]\]/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const purpose = purposeFor(classificationText, classification.style);
  const template = resolveRasterVisualTemplateV15(classificationText, requestedSize);
  const noText = explicitlyRequestsNoText(classificationText);
  // An explicit no-text request wins over any quoted string in the
  // same request: nothing is required text, so nothing can fail the
  // deterministic text verification (see quotedText note above).
  const exactText = noText ? [] : quotedText(classificationText);
  const questions = questionsFor(classificationText, requestedSize);
  const base = {
    version: 'raster-visual-plan-v1' as const,
    originalRequest,
    ready: questions.length === 0,
    questions,
    purpose,
    platform: template.platform,
    templateId: template.id,
    safeMarginPct: template.safeMarginPct,
    typographyZone: template.typographyZone,
    width: template.width,
    height: template.height,
    style: styleFor(originalRequest),
    composition: [...compositionFor(purpose), ...template.compositionGuidance],
    lighting: lightingFor(purpose, originalRequest),
    camera: cameraFor(purpose),
    exactText,
    requiresDeterministicTypography: !noText && (exactText.length > 0 || purpose === 'infographic' || purpose === 'ui-visual' || purpose === 'poster' || purpose === 'thumbnail'),
    requestedPlainBand: extractRequestedPlainBandV15(classificationText),
    clockHandSpec: extractClockHandSpecV15(classificationText),
  };
  const negatives = [
    'low quality',
    'blurry',
    'jpeg artifacts',
    'deformed anatomy',
    'extra limbs',
    'extra fingers',
    'fused fingers',
    'duplicate subjects',
    'distorted face',
    'broken perspective',
    'inconsistent lighting',
    'watermark',
    'signature',
    'copyrighted characters',
    'existing brand logos',
    'trademarked mascots',
    'generic AI robot imagery unless explicitly requested',
    'excessive neon unless explicitly requested',
    'busy composition',
  ];
  if (noText || (!exactText.length && purpose !== 'infographic' && purpose !== 'ui-visual')) negatives.push('unwanted text', 'unwanted logo');
  else negatives.push('garbled lettering', 'misspelled lettering', 'distorted typography');
  const negativePrompt = negatives.join(', ');
  return {
    ...base,
    compiledPrompt: compiledPrompt(originalRequest, base),
    negativePrompt,
  };
}

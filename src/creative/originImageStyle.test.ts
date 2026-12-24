import { describe, expect, it } from 'vitest';
import { applyOriginImageGenreGuidance, applyOriginImageStyle, detectOriginImageGenre, detectOriginImageStyle } from './originImageStyle';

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

describe('originImageStyle night measurement 2026-12-23', () => {
  it('detects hiragana, comic-book and realistic-photo wording', () => {
    expect(detectOriginImageStyle('まんが風に猫を描いて')).toBe('manga');
    expect(detectOriginImageStyle('comic book style cat')).toBe('manga');
    expect(detectOriginImageStyle('リアルな写真で山を描いて')).toBe('photo');
    expect(detectOriginImageStyle('写真みたいに海を描いて')).toBe('photo');
  });
  it('honours negations instead of priority order', () => {
    expect(detectOriginImageStyle('マンガ風ではなく写真風に山を描いて')).toBe('photo');
    expect(detectOriginImageStyle('写真風ではなくマンガ風に猫を描いて')).toBe('manga');
    expect(detectOriginImageStyle('イラストではなく水彩で海を描いて')).toBe('watercolor');
    expect(detectOriginImageStyle('水彩画ではなくイラストで鳥を描いて')).toBe('illustration');
    expect(detectOriginImageStyle('not manga style, a realistic photo of a cat')).toBe('photo');
  });
  it('keeps manga priority for non-negated mixed wording', () => {
    expect(detectOriginImageStyle('マンガのようなイラストを描いて')).toBe('manga');
  });
});

describe('originImageStyle Antigravity boundary 2026-12-24', () => {
  it('auto application is idempotent for every style', () => {
    for (const req of ['写真風の猫を描いて', 'マンガ風の猫を描いて', 'イラストの猫を描いて', '水彩画の猫を描いて']) {
      const once = applyOriginImageStyle(req, 'auto');
      expect(applyOriginImageStyle(once, 'auto')).toBe(once);
    }
  });
  it('honours Japanese negations', () => {
    for (const req of [
      'マンガじゃない、写真風で描いて', 'マンガではない写真風の猫', 'マンガ調ではなく写真風に描いて',
      'マンガ系ではなく写真風に描いて', 'マンガタッチではなく写真風に描いて', 'マンガっぽいのではなく写真風に描いて',
      'マンガの絵ではなく写真風に描いて', 'マンガやイラストではなく写真風に描いて', 'マンガにしないで写真風に描いて',
      'マンガ風にせず写真風に描いて', 'マンガ風はやめて写真風に描いて', 'マンガ以外で写真風に描いて',
      'マンガでもなく写真風に描いて', 'イラストっぽくない写真風に描いて',
    ]) expect(detectOriginImageStyle(req)).toBe('photo');
    expect(detectOriginImageStyle('マンガ風ではなく描いて')).toBeNull();
  });
  it('honours English negations', () => {
    expect(detectOriginImageStyle('not an illustration, a realistic photo of a cat')).toBe('photo');
    expect(detectOriginImageStyle('no manga, realistic photo')).toBe('photo');
    expect(detectOriginImageStyle('without manga, realistic photo')).toBe('photo');
    expect(detectOriginImageStyle('not in manga style, photo style')).toBe('photo');
    expect(detectOriginImageStyle('instead of manga, draw a realistic photo')).toBe('photo');
    expect(detectOriginImageStyle('rather than watercolor, draw an illustration')).toBe('illustration');
    expect(detectOriginImageStyle('non-manga illustration')).toBe('illustration');
    expect(detectOriginImageStyle('not like manga, realistic photo')).toBe('photo');
    expect(detectOriginImageStyle('avoid manga, realistic photo')).toBe('photo');
    expect(detectOriginImageStyle('not very photorealistic')).toBeNull();
    expect(detectOriginImageStyle('not manga or watercolor, photo style')).toBe('photo');
  });
  it('does not misread subjects or partial matches as styles', () => {
    expect(detectOriginImageStyle('がまんが限界の猫を描いて')).toBeNull();
    expect(detectOriginImageStyle('ふまんがある表情の猫を描いて')).toBeNull();
    expect(detectOriginImageStyle('じまんがすごい猫を描いて')).toBeNull();
    expect(detectOriginImageStyle('ろまんがあふれる夜景を描いて')).toBeNull();
    expect(detectOriginImageStyle('draw manganese ore on a table')).toBeNull();
    expect(detectOriginImageStyle('realistic photo of a manganese mine')).toBe('photo');
    expect(detectOriginImageStyle('an unrealistic photo of a castle')).toBeNull();
    expect(detectOriginImageStyle('a non-photorealistic rendering of a tree')).toBeNull();
    expect(detectOriginImageStyle('まんが喫茶の店内を写真風に描いて')).toBe('photo');
    expect(detectOriginImageStyle('漫画の本棚をリアルな写真で描いて')).toBe('photo');
    expect(detectOriginImageStyle('コミックマーケットの風景を描いて')).toBeNull();
    expect(detectOriginImageStyle('イラストレーターの作業部屋を描いて')).toBeNull();
    expect(detectOriginImageStyle('水彩絵の具セットの写真を描いて')).toBeNull();
  });
  it('keeps regression wording', () => {
    expect(detectOriginImageStyle('猫をまんが風に描いて')).toBe('manga');
    expect(detectOriginImageStyle('マンガのようなイラストを描いて')).toBe('manga');
  });
});

describe('originImageStyle genre/taste expansion 2026-12-24', () => {
  it('detects expanded tastes', () => {
    expect(detectOriginImageStyle('アニメ風に少女を描いて')).toBe('anime');
    expect(detectOriginImageStyle('ちびキャラの猫を描いて')).toBe('chibi');
    expect(detectOriginImageStyle('浮世絵風の海を描いて')).toBe('ukiyoe');
    expect(detectOriginImageStyle('ドット絵の城を描いて')).toBe('pixel');
    expect(detectOriginImageStyle('油彩で花瓶を描いて')).toBe('oil');
    expect(detectOriginImageStyle('3Dレンダーでロボットを描いて')).toBe('render3d');
    expect(detectOriginImageStyle('フラットデザインで街を描いて')).toBe('flat');
    expect(detectOriginImageStyle('線画で馬を描いて')).toBe('lineart');
    expect(detectOriginImageStyle('シネマティックな夜景を描いて')).toBe('cinematic');
    expect(detectOriginImageStyle('幻想的な森を描いて')).toBe('fantasy');
    expect(detectOriginImageStyle('レトロ風ポスターを描いて')).toBe('retro');
    expect(detectOriginImageStyle('ミニマルデザインで山を描いて')).toBe('minimal');
  });
  it('keeps subject guards and negations for new tastes', () => {
    expect(detectOriginImageStyle('油絵の具セットの写真を描いて')).toBeNull();
    expect(detectOriginImageStyle('浮世絵展覧会の会場を写真風に描いて')).toBe('photo');
    expect(detectOriginImageStyle('レトロな喫茶店を写真風に描いて')).toBe('photo');
    expect(detectOriginImageStyle('アニメ風ではなくマンガ風に猫を描いて')).toBe('manga');
    expect(detectOriginImageStyle('not pixel art, a realistic photo of a castle')).toBe('photo');
  });
  it('auto idempotent for expanded tastes and keeps original guard', () => {
    for (const req of ['アニメ風の少女を描いて','浮世絵風の海を描いて','ドット絵の城を描いて','油彩の花を描いて']) {
      const once = applyOriginImageStyle(req, 'auto');
      expect(applyOriginImageStyle(once, 'auto')).toBe(once);
    }
    expect(applyOriginImageStyle('少女を描いて', 'anime')).toContain('no existing franchise characters');
    expect(applyOriginImageStyle('猫を描いて', 'chibi')).toContain('original characters only');
  });
  it('detects genres and appends composition guidance once', () => {
    expect(detectOriginImageGenre('マンガ風に猫を描いて')).toBe('animal');
    expect(detectOriginImageGenre('夕焼けの海を描いて')).toBe('landscape');
    expect(detectOriginImageGenre('ラーメンのポスターを描いて')).toBe('poster');
    const out = applyOriginImageStyle('マンガ風に猫を描いて');
    expect(out).toContain('Composition:');
    expect(applyOriginImageGenreGuidance(out)).toBe(out);
    expect(applyOriginImageStyle('夕焼けの海を描いて')).toBe('夕焼けの海を描いて');
  });
});

describe('Antigravity genre/taste advice 2026-12-24', () => {
  it('detects realism wording as photo, not partial matches', () => {
    expect(detectOriginImageStyle('写実的な人物ポートレートを描いて')).toBe('photo');
    expect(detectOriginImageStyle('リアルなビジネスシーンを描いて')).toBe('photo');
    expect(detectOriginImageStyle('an unrealistic scene')).toBeNull();
  });
  it('layers mood modifiers over the main medium instead of replacing it', () => {
    const out = applyOriginImageStyle('シネマティックな写真風の都市を描いて');
    expect(out).toContain('photograph');
    expect(out).toContain('cinematic scene');
    const chibiManga = applyOriginImageStyle('ちびキャラのマンガ風猫を描いて');
    expect(chibiManga).toContain('manga-style');
    expect(chibiManga).toContain('chibi character');
    expect(applyOriginImageStyle(out, 'auto')).toBe(out);
  });
  it('detects main-battlefield genres with text/logo guards', () => {
    expect(detectOriginImageGenre('会議室で商談するビジネスシーン')).toBe('business');
    expect(detectOriginImageGenre('SNSサムネイル用の猫')).toBe('sns');
    expect(detectOriginImageGenre('商品写真として革バッグ')).toBe('ecommerce');
    expect(detectOriginImageGenre('設定のアイコン')).toBe('icon');
    expect(detectOriginImageGenre('花のパターン')).toBe('pattern');
    expect(applyOriginImageStyle('フラットデザインでコーヒーのロゴを描いて')).toContain('no text or letters by default');
    expect(applyOriginImageStyle('フラットデザインでリサイクルの図解を描いて')).toContain('no readable text');
  });
});

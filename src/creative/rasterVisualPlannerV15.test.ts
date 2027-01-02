import { describe, expect, it } from 'vitest';

import { applyOriginImageStyle, type OriginImageStyle } from './originImageStyle';
import { planRasterVisualRequestV15 } from './rasterVisualPlannerV15';

describe('rasterVisualPlannerV15', () => {
  // Clarification continuation (2026-11-29 repair): the app resumes a
  // pending request as "<original>\n\n追加条件: <answer>". An unquoted
  // answer to the exact-text question must converge instead of
  // re-asking the same question forever.
  it('accepts an unquoted continuation answer as the exact text', () => {
    const original = '音楽コンサートのポスターを作って。タイトル文字を大きく入れて';
    const first = planRasterVisualRequestV15(original, { width: 1024, height: 1024 });
    expect(first.ready).toBe(false);
    expect(first.questions.some((q) => q.includes('必ず入れる文字'))).toBe(true);
    const resumed = planRasterVisualRequestV15(`${original}\n\n追加条件: 星空コンサート`, { width: 1024, height: 1024 });
    expect(resumed.ready).toBe(true);
    expect(resumed.exactText).toEqual(['星空コンサート']);
  });

  it('extracts labeled continuation answers (タイトルは…、日時…) as separate exact texts', () => {
    const original = '音楽コンサートのポスターを作って。タイトル文字と日時を入れて';
    const resumed = planRasterVisualRequestV15(`${original}\n\n追加条件: タイトルは星空コンサート、日時は12月24日です`, { width: 1024, height: 1024 });
    expect(resumed.ready).toBe(true);
    expect(resumed.exactText).toEqual(['星空コンサート', '12月24日']);
  });

  it('does not mistake a ratio-only continuation answer for exact text', () => {
    const original = '音楽コンサートのポスターを作って。タイトル文字を大きく入れて';
    const resumed = planRasterVisualRequestV15(`${original}\n\n追加条件: Instagram 4:5でお願いします`, { width: 1024, height: 1024 });
    expect(resumed.exactText).toEqual([]);
    expect(resumed.ready).toBe(false);
  });

  it('does not treat a continuation answer as text when the original never requested text', () => {
    const plan = planRasterVisualRequestV15('夕焼けの海の写真\n\n追加条件: 明るい雰囲気で', { width: 1024, height: 1024 });
    expect(plan.exactText).toEqual([]);
  });

  it('asks focused questions for an underspecified image request instead of generating a generic image', () => {
    const plan = planRasterVisualRequestV15('画像を作ってください');
    expect(plan.ready).toBe(false);
    expect(plan.questions).toHaveLength(1);
    expect(plan.questions[0]).toContain('何を主役');
  });

  // 主役判定は具体性（内容語が残るか）で決まる。短い題材でも内容があれば
  // 確認質問なしで生成に進む（旧ルールは除去後の文字数 >= 4 で判定し、
  // 「青い鳥」のような具体的な3文字題材を未充足にしていた）。
  it.each([
    '青い鳥',
    '富士山',
    '猫',
    'リンゴの画像',
  ])('treats a short but concrete subject as specified, with no subject question: %s', (request) => {
    const plan = planRasterVisualRequestV15(request);
    expect(plan.ready).toBe(true);
    expect(plan.questions).toEqual([]);
  });

  // 逆に、画像語・作成動詞を取り除いた後に内容語が何も残らなければ、
  // これまでどおり主役の確認質問を出す。
  it.each([
    '画像を作ってください',
    '作って',
  ])('still asks for a subject when no content word remains after stripping: %s', (request) => {
    const plan = planRasterVisualRequestV15(request);
    expect(plan.ready).toBe(false);
    expect(plan.questions).toHaveLength(1);
    expect(plan.questions[0]).toContain('何を主役');
  });

  it('turns a mobile premium ad request into a production-oriented visual spec', () => {
    const plan = planRasterVisualRequestV15(
      'スマホ広告用に、高級感のある黒背景で未来的なORIGIN Personalの広告画像を9:16で作ってください',
    );
    expect(plan.ready).toBe(true);
    expect(plan.purpose).toBe('advertisement');
    expect(plan.platform).toBe('vertical-mobile-story');
    expect(plan).toMatchObject({
      templateId: 'instagram-story',
      safeMarginPct: 9,
      typographyZone: 'bottom',
      width: 864,
      height: 1536,
    });
    expect(plan.style.join(' ')).toContain('premium restrained');
    expect(plan.style.join(' ')).toContain('futuristic');
    expect(plan.composition).toContain('clear single hero subject');
    expect(plan.compiledPrompt).toContain('controlled commercial key light');
    expect(plan.compiledPrompt).toContain('Template: instagram-story');
    expect(plan.compiledPrompt).toContain('Safe area: keep critical content at least 9% away from the canvas edge');
    expect(plan.negativePrompt).toContain('extra fingers');
  });

  it('extracts exact quoted copy and marks typography-sensitive requests', () => {
    const plan = planRasterVisualRequestV15(
      'Instagram 4:5の広告画像。文字は「ORIGIN Personal」を必ず入れて、高級でミニマルに。',
    );
    expect(plan.exactText).toEqual(['ORIGIN Personal']);
    expect(plan.requiresDeterministicTypography).toBe(true);
    expect(plan.width).toBe(1024);
    expect(plan.height).toBe(1280);
    expect(plan.compiledPrompt).toContain('"ORIGIN Personal"');
    expect(plan.compiledPrompt).toContain('rendered later by ORIGIN deterministic typography');
    expect(plan.compiledPrompt).toContain('do not render this critical text yourself');
  });

  it('selects an LP hero template with crop-resilient negative space guidance', () => {
    const plan = planRasterVisualRequestV15('ORIGINのLPヒーロー用キービジュアルを、洗練された未来的な雰囲気で作ってください');
    expect(plan).toMatchObject({
      templateId: 'lp-hero',
      platform: 'web-hero',
      width: 1536,
      height: 864,
      typographyZone: 'left',
    });
    expect(plan.composition).toContain('hero subject offset away from copy zone');
    expect(plan.composition).toContain('desktop and mobile crop resilience');
  });

  it('compiles exact requested dimensions into the visual plan and provenance', () => {
    const plan = planRasterVisualRequestV15('広告画像を作ってください', { width: 1200, height: 628 });
    expect(plan).toMatchObject({
      templateId: 'custom-size',
      platform: 'custom-size',
      width: 1200,
      height: 628,
      safeMarginPct: 7,
    });
    expect(plan.compiledPrompt).toContain('Template: custom-size');
    expect(plan.compiledPrompt).toContain('Output: 1200x628');
  });

  it('does not ask an aspect-ratio question for ordinary unconstrained photographs', () => {
    const plan = planRasterVisualRequestV15('朝焼けの富士山をリアルな写真として生成してください');
    expect(plan.ready).toBe(true);
    expect(plan.purpose).toBe('photograph');
    expect(plan.questions).toEqual([]);
  });

  it.each([
    '青空の下で走る柴犬の写真風画像を1枚生成してください。文字なし、正方形です。',
    '青空の下で走る柴犬を正方形で。テキスト不要です。',
    'Create a square photorealistic image of a Shiba Inu running under a blue sky, no text.',
  ])('keeps explicit no-text requests without asking for copy: %s', (request) => {
    const plan = planRasterVisualRequestV15(request);
    expect(plan.ready).toBe(true);
    expect(plan.questions).toEqual([]);
    expect(plan.exactText).toEqual([]);
    expect(plan.requiresDeterministicTypography).toBe(false);
    expect(plan.width).toBe(plan.height);
    expect(plan.negativePrompt).toContain('unwanted text');
  });

  // 著作権ポリシー（2026-11-16 採用）: compiledPrompt は全用途で
  // 独自性制約を運び、ロゴ／アイコンと商品／広告には用途別の
  // 制約文が加わる。ネガティブプロンプトにも既存キャラ・ロゴの
  // 抑止が常時入る。
  it('carries the originality constraint in every compiled prompt and negative prompt', () => {
    const plan = planRasterVisualRequestV15('朝の湖と山の風景写真');
    expect(plan.compiledPrompt).toContain('Create only original imagery');
    expect(plan.compiledPrompt).toContain('existing copyrighted character');
    expect(plan.negativePrompt).toContain('copyrighted characters');
    expect(plan.negativePrompt).toContain('existing brand logos');
    expect(plan.negativePrompt).toContain('trademarked mascots');
  });

  it('adds the original-mark constraint for logo and icon purposes', () => {
    const plan = planRasterVisualRequestV15('猫とリボンのロゴを作って');
    expect(plan.purpose).toBe('logo');
    expect(plan.compiledPrompt).toContain('The mark must be an original design created for this request');
  });

  it('adds the generic-branding constraint for product purposes', () => {
    const plan = planRasterVisualRequestV15('香水ボトルの商品写真');
    expect(plan.purpose).toBe('product');
    expect(plan.compiledPrompt).toContain('Keep all product branding generic and original');
  });

});

describe('purpose classification input separation 2026-12-24 (G0)', () => {
  // Fixed 12 samples from IMAGE_G0_PURPOSE_TRIAGE.md §4: purpose and
  // typography are decided by the request plus the selected style,
  // never by directive/guidance wording.
  const fixed12: readonly { style: OriginImageStyle; request: string; purpose: string }[] = [
    { style: 'photo', request: '夕焼けの海と灯台を描いて', purpose: 'photograph' },
    { style: 'illustration', request: '森の中の小さな家を描いて', purpose: 'illustration' },
    { style: 'watercolor', request: '桜並木の川沿いの道を描いて', purpose: 'illustration' },
    { style: 'anime', request: '星空を見上げる少女を描いて', purpose: 'illustration' },
    { style: 'chibi', request: 'ちびキャラのパンダを描いて', purpose: 'illustration' },
    { style: 'oil', request: 'ひまわり畑を描いて', purpose: 'illustration' },
    { style: 'render3d', request: '丸いロボットキャラクターを描いて', purpose: 'illustration' },
    { style: 'flat', request: '明るいリビングルームを描いて', purpose: 'illustration' },
    { style: 'lineart', request: '自転車を描いて', purpose: 'illustration' },
    { style: 'fantasy', request: '光る森と鹿を描いて', purpose: 'illustration' },
    { style: 'retro', request: '温泉街の夕景を描いて', purpose: 'illustration' },
    { style: 'minimal', request: '山と太陽だけの風景を描いて', purpose: 'illustration' },
  ];

  it('classifies the fixed 12 styled samples to the expected purpose without typography', () => {
    for (const { style, request, purpose } of fixed12) {
      const plan = planRasterVisualRequestV15(applyOriginImageStyle(request, style), { width: 1024, height: 1024 });
      expect(plan.purpose).toBe(purpose);
      expect(plan.requiresDeterministicTypography).toBe(false);
      expect(plan.compiledPrompt).not.toContain('origin-image-style');
      expect(plan.originalRequest).not.toContain('origin-image-style');
    }
  });

  it('keeps purpose unchanged when directive/guidance wording is replaced', () => {
    for (const { style, request, purpose } of fixed12) {
      const replaced = applyOriginImageStyle(request, style)
        .split(/\n{2,}/)
        .map((paragraph) => {
          if (/^Style:/.test(paragraph)) {
            return 'Style: reflections shading cartoon restrained logos poster artwork advertisement product';
          }
          if (/^Composition:/.test(paragraph)) {
            return 'Composition: clean product hero shot, no brand logos, poster typography';
          }
          return paragraph;
        })
        .join('\n\n');
      const plan = planRasterVisualRequestV15(replaced, { width: 1024, height: 1024 });
      expect(plan.purpose).toBe(purpose);
      expect(plan.requiresDeterministicTypography).toBe(false);
    }
  });

  it('does not let negated mentions select a purpose', () => {
    expect(planRasterVisualRequestV15('ロゴなしで風景を描いて').purpose).toBe('illustration');
    expect(planRasterVisualRequestV15('no logos, draw a mountain landscape').purpose).toBe('illustration');
    expect(planRasterVisualRequestV15('広告っぽくなく風景を描いて').purpose).toBe('illustration');
    expect(planRasterVisualRequestV15('ポスターではなく風景を描いて').purpose).toBe('illustration');
  });

  it('does not let partial-word traps select a purpose', () => {
    const plan = planRasterVisualRequestV15(
      '山と太陽だけの風景を描いて\n\nStyle: reflections shading cartoon restrained logos poster artwork',
    );
    expect(plan.purpose).toBe('illustration');
    expect(plan.requiresDeterministicTypography).toBe(false);
  });

  it('never treats a no-text directive as required exact text', () => {
    // Retro-style scenes all failed closed as TEXT_UNVERIFIED because
    // "文字は入れないで" was captured as the required string
    // "入れないで" (2026-12-27..30, 0/12, textHandling count 1).
    for (const request of [
      '温泉街の夕景を描いて。看板や文字は入れないで',
      '駅前の商店街を描いて。看板や文字は入れないで',
      '夜の繁華街の通りを描いて。ネオン看板や文字は入れないで',
      '港町の風景を描いて。文字は不要です',
      '「春の感謝祭」という文字は入れないで、桜のイラストを描いて',
    ]) {
      const plan = planRasterVisualRequestV15(request);
      expect(plan.exactText).toEqual([]);
      expect(plan.requiresDeterministicTypography).toBe(false);
    }
  });

  it('still extracts genuinely required text', () => {
    const plan = planRasterVisualRequestV15('「春の感謝祭」という文字入りのポスター、桜のイラスト付き');
    expect(plan.exactText).toEqual(['春の感謝祭']);
    expect(plan.requiresDeterministicTypography).toBe(true);
  });

  it('still honours explicit purpose requests', () => {
    expect(planRasterVisualRequestV15('猫とリボンのロゴを作って').purpose).toBe('logo');
    expect(planRasterVisualRequestV15('logo design for a coffee shop').purpose).toBe('logo');
    expect(planRasterVisualRequestV15('香水ボトルの商品写真').purpose).toBe('product');
    expect(planRasterVisualRequestV15('EC用の商品画像を作って').purpose).toBe('product');
    expect(planRasterVisualRequestV15('革バッグの物撮り').purpose).toBe('product');
    expect(planRasterVisualRequestV15('音楽コンサートのポスターを作って').purpose).toBe('poster');
    expect(planRasterVisualRequestV15('夏セールの広告バナーを作って').purpose).toBe('advertisement');
    expect(planRasterVisualRequestV15('advertisement for a summer sale').purpose).toBe('advertisement');
    expect(planRasterVisualRequestV15('設定画面のアイコンを作って').purpose).toBe('icon');
    expect(planRasterVisualRequestV15('UI画面のモックを作って').purpose).toBe('ui-visual');
    expect(planRasterVisualRequestV15('リサイクルの図解を作って').purpose).toBe('infographic');
  });
});

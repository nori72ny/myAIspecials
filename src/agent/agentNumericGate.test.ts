import { describe, expect, it } from 'vitest';
import {
  applyNumericGateToComposedBody,
  extractNumericClaims,
  verifyNumericClaims,
} from './agentNumericGate.js';

const verdicts = (answer: string, evidence: string[], derived: { value: number; unit: string; label: string }[] = []) =>
  verifyNumericClaims(answer, evidence, derived).map((r) => `${r.claim.raw}:${r.verdict}`);

describe('numeric gate core (SOLA cooperation material 2026-12-11, 9 cases)', () => {
  it('stops the fabricated lake area', () => {
    expect(verdicts('面積は約4,898 km²です', ['滋賀県にある日本最大の面積と貯水量を持つ湖']))
      .toEqual(['約4,898 km²:unsupported']);
  });

  it('passes an honest rounding', () => {
    expect(verdicts('面積は約670 km²です', ['面積は669.8 km²である']))
      .toEqual(['約670 km²:supported']);
  });

  it('passes unit conversions', () => {
    expect(verdicts('面積は約670 km²で、人口は約14万人です', ['面積66,980 ha、人口141,000人']))
      .toEqual(['約670 km²:supported', '約14万人:supported']);
  });

  it('passes notation variants (full-width, kanji numerals)', () => {
    const results = verifyNumericClaims('６７０平方キロメートル、十四万人', ['670 km²、140,000人']);
    expect(results.map((r) => r.verdict)).toEqual(['supported', 'supported']);
  });

  it('passes a range containing the evidence value', () => {
    expect(verdicts('およそ600〜700 km²', ['669.8 km²']))
      .toEqual(['およそ600〜700 km²:supported']);
  });

  it('exempts dates, ranks and section numbers', () => {
    const results = verifyNumericClaims('2026年12月11日時点で第3位、第5節を参照', []);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.verdict === 'exempt')).toBe(true);
  });

  it('passes a machine-derived value from the ledger', () => {
    expect(verdicts('合計3,500円です', ['1,200円と2,300円'], [{ value: 3500, unit: '円', label: '合計（計算）' }]))
      .toEqual(['3,500円:derived']);
  });

  it('stops a correct-from-memory figure absent from the excerpts', () => {
    expect(verdicts('人口は約1,400万人です', ['国勢調査では外国人も含めた人口が把握されている']))
      .toEqual(['約1,400万人:unsupported']);
  });

  it('does not match across dimensions', () => {
    expect(verdicts('670 km²', ['670人'])).toEqual(['670 km²:unsupported']);
  });

  it('parses compound section notation on both sides', () => {
    // 1億2304万9524人 (evidence) vs 約1億2,304万人 (answer) and vs
    // the plain-digit form: the same figure in three notations.
    expect(verdicts('総人口は約1億2,304万人です', ['総人口は1億2304万9524人で、前年同月に比べ51万人減少した']))
      .toEqual(['約1億2,304万人:supported']);
    expect(verdicts('総人口は123,049,524人です', ['総人口は1億2304万9524人である']))
      .toEqual(['123,049,524人:supported']);
    // Thousand-unit official summary （確定値の千人丸め) supports
    // the exact figure within rounding (production 2026-12-14).
    expect(verdicts('総人口は1億2297万2528人です', ['我が国の人口は1億2297万3千人である']))
      .toEqual(['1億2297万2528人:supported']);
    const claims = extractNumericClaims('1兆1,940億円');
    expect(claims).toHaveLength(1);
    expect(claims[0]?.value).toBe(1_194_000_000_000);
    expect(claims[0]?.dimension).toBe('money');
  });
});

describe('applyNumericGateToComposedBody disposition', () => {
  const lakeEvidence = [
    '琵琶湖\n琵琶湖(びわこ)は、滋賀県にある日本最大の面積と貯水量を持つ湖。一級水系「淀川水系」に属する一級河川である。',
    'サロマ湖\nサロマ湖は日本最大の汽水湖。面積は約152平方キロメートルで、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。',
  ];

  it('drops the supplementary sentence carrying the fabricated lake area (partial display)', () => {
    const body = [
      '日本で一番大きい湖は琵琶湖です[1]。',
      '',
      '- 滋賀県にあり、日本最大の面積と貯水量を持つ湖です[1]。',
      '- 面積は約4,898 km²です[1]。',
      '',
      '出典',
      '- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    ].join('\n');
    const gate = applyNumericGateToComposedBody(body, lakeEvidence);
    expect(gate.outcome).toBe('partial');
    expect(gate.body).not.toContain('4,898');
    expect(gate.body).toContain('日本で一番大きい湖は琵琶湖です');
    expect(gate.body).toContain('日本最大の面積と貯水量を持つ湖です');
    expect(gate.body).toContain('出典で確認できなかった数値を含む文は、表示していません');
    expect(gate.body).toContain('出典');
    expect(gate.summary).toMatchObject({ outcome: 'partial', unsupported: 1, droppedSentences: 1 });
    expect(gate.summary.unsupportedRaws).toEqual(['約4,898 km²']);
  });

  it('drops the full-width citation marker left by a dropped sentence (2026-12-17)', () => {
    const body = [
      '日本で一番大きい湖は琵琶湖です。【1】',
      '',
      '- 滋賀県にあり、日本最大の面積と貯水量を持つ湖です。【1】',
      '- 面積は約4,898 km²です。【1】',
      '',
      '出典',
      '- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    ].join('\n');
    const gate = applyNumericGateToComposedBody(body, lakeEvidence);
    expect(gate.outcome).toBe('partial');
    expect(gate.body).not.toContain('4,898');
    // No line may consist of the marker alone; attached markers stay.
    expect(gate.body.split('\n').some((line) => line.trim() === '【1】' || line.trim() === '- 【1】')).toBe(false);
    expect(gate.body).toContain('日本で一番大きい湖は琵琶湖です。【1】');
  });

  it('replaces an unsupported conclusion numeral with the honest marker (population shape)', () => {
    const body = [
      '日本の人口は約1億2,304万人です（2025年国勢調査速報）[1]。',
      '',
      '- 国勢調査では外国人も含めた人口が把握されています[1]。',
      '',
      '出典',
      '- 人口 (https://ja.wikipedia.org/wiki/人口)',
    ].join('\n');
    const evidence = ['人口\n日本の人口として最も一般的に用いられているのは、国勢調査によるものである。国勢調査では外国人も含めた人口が把握されている。'];
    const gate = applyNumericGateToComposedBody(body, evidence);
    expect(gate.outcome).toBe('partial');
    expect(gate.body).not.toContain('1億2,304万');
    expect(gate.body).toContain('日本の人口は（出典で確認できませんでした）です');
    expect(gate.summary.replacedInConclusion).toBe(1);
  });

  it('passes grounded figures untouched (Fuji shape: both heights are in the excerpt)', () => {
    const body = [
      '富士山の標高は3775.56 mで、山体の最高地点は3776.12 mです[1]。',
      '',
      '- 日本最高峰の独立峰です[1]。',
      '',
      '出典',
      '- 富士山 (https://ja.wikipedia.org/wiki/富士山)',
    ].join('\n');
    const evidence = ['富士山\n富士山は、日本の活火山である。標高は3775.56 m、山体の最高地点は3776.12 mで、日本最高峰の独立峰である。'];
    const gate = applyNumericGateToComposedBody(body, evidence);
    expect(gate.outcome).toBe('pass');
    expect(gate.body).toBe(body);
    expect(gate.summary).toMatchObject({ factClaims: 2, supported: 2, unsupported: 0 });
  });

  it('withholds the whole answer when unsupported numerals are the majority of three or more', () => {
    const body = [
      '高さは634 mで、2012年に開業しました[1]。',
      '',
      '- 展望台は350 mと450 mの2か所にあります[1]。',
      '',
      '出典',
      '- 東京スカイツリー (https://ja.wikipedia.org/wiki/東京スカイツリー)',
    ].join('\n');
    const evidence = ['東京スカイツリー\n東京都墨田区押上にある電波塔。2012年2月29日に完成し、同年5月22日に電波塔・観光施設として開業した。'];
    const gate = applyNumericGateToComposedBody(body, evidence);
    expect(gate.outcome).toBe('abstain');
    expect(gate.summary).toMatchObject({ outcome: 'abstain', factClaims: 3, unsupported: 3 });
  });

  it('does not gate numerals in the sources list', () => {
    const body = [
      '日本の首都は東京です[1]。',
      '',
      '出典',
      '- 首都 (https://ja.wikipedia.org/wiki/首都) 2026年12月11日閲覧、面積2,194 km²の記事',
    ].join('\n');
    const gate = applyNumericGateToComposedBody(body, ['首都\n日本の首都は東京である。']);
    expect(gate.outcome).toBe('pass');
    expect(gate.body).toBe(body);
  });

  it('passes a body with no fact numerals', () => {
    const body = '日本の首都は東京です[1]。\n\n出典\n- 首都 (https://ja.wikipedia.org/wiki/首都)';
    const gate = applyNumericGateToComposedBody(body, ['首都\n日本の首都は東京である。']);
    expect(gate.outcome).toBe('pass');
    expect(gate.summary.factClaims).toBe(0);
  });
});

describe('thin-space thousands separator (2026-12-12)', () => {
  it('parses 3 776 m as one numeral', () => {
    const claims = extractNumericClaims('富士山の標高は約3\u202f776\u202fmです。');
    expect(claims.map((claim) => claim.value)).toContain(3776);
  });
});

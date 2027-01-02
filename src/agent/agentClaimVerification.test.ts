import { describe, expect, it } from 'vitest';
import {
  applyClaimGateToComposedBody,
  buildEscalationQuery,
  stripGoalInstructionWording,
  conclusionClaimsNeedingEscalation,
  verifyAtomicClaims,
  type ClaimEvidenceSource,
} from './agentClaimVerification.js';

// Evidence shapes from the production re-measure (2026-12-11):
// correct lake ranking is 1位琵琶湖669.26km²、2位霞ヶ浦168.20km²、
// 3位サロマ湖151.63km²、4位猪苗代湖103.24km² (国土地理院).
const lakeSources: ClaimEvidenceSource[] = [
  {
    title: '琵琶湖',
    excerpt: '琵琶湖(びわこ)は、滋賀県にある日本最大の面積と貯水量を持つ湖。面積は669.26km²である。',
  },
  {
    title: 'サロマ湖',
    excerpt: 'サロマ湖は日本最大の汽水湖。面積は151.63km²で、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。',
  },
  {
    title: '霞ヶ浦',
    excerpt: '霞ヶ浦の面積は168.20km²である。流域面積は1,040.0km²である。',
  },
];

const verdictOf = (body: string, sources: ClaimEvidenceSource[], raw: string) =>
  verifyAtomicClaims(body, sources).claims.find((claim) => claim.raw.includes(raw))?.verdict;

describe('atomic claim verification (P0, external audit 2026-12-11)', () => {
  it('detects value misattribution to a different named entity （球磨川湖 shape)', () => {
    // 1,040.0km² exists in the evidence — as 霞ヶ浦's basin area.
    // The numeric gate passed it; attribution must not.
    const body = '日本で一番大きい湖は琵琶湖です[1]。\n\n- 球磨川湖の面積は1,040.0km²です[3]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    expect(verdictOf(body, lakeSources, '1,040.0')).toBe('contradicted');
  });

  it('supports the same value tied to its true subject', () => {
    const body = '琵琶湖の面積は669.26km²です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    expect(verdictOf(body, lakeSources, '669.26')).toBe('supported');
  });

  it('contradicts a rank held by another subject （琵琶湖3位 / 3位は猪苗代湖）', () => {
    const wrong1 = '琵琶湖は日本で3位の湖です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const wrong2 = '3位は猪苗代湖です[2]。\n\n出典\n- サロマ湖 (https://ja.wikipedia.org/wiki/サロマ湖)';
    const right = 'サロマ湖は日本で3位の湖です[2]。\n\n出典\n- サロマ湖 (https://ja.wikipedia.org/wiki/サロマ湖)';
    expect(verdictOf(wrong1, lakeSources, '3位')).toBe('contradicted');
    expect(verdictOf(wrong2, lakeSources, '3位')).toBe('contradicted');
    expect(verdictOf(right, lakeSources, '3位')).toBe('supported');
  });

  it('classifies absent numerals as not_found and untied numerals as insufficient', () => {
    const absent = '琵琶湖の面積は4,898km²です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    // Evidence states 琵琶湖's own area differently: contradicted,
    // not merely not found.
    expect(verdictOf(absent, lakeSources, '4,898')).toBe('contradicted');
    const noEvidence = '日本の人口は約1億2,304万人です[1]。\n\n出典\n- 人口 (https://ja.wikipedia.org/wiki/人口)';
    const populationSources: ClaimEvidenceSource[] = [{
      title: '人口',
      excerpt: '日本の人口として最も一般的に用いられているのは、国勢調査によるものである。',
    }];
    expect(verdictOf(noEvidence, populationSources, '1億2,304万')).toBe('not_found');
  });

  it('supports a generic-subject figure through the predicate tie (population)', () => {
    const body = '日本の人口は約1億2,243万人です（2026年11月1日現在）[1]。\n\n出典\n- 人口推計 (https://www.stat.go.jp/data/jinsui/)';
    const sources: ClaimEvidenceSource[] = [{
      title: '人口推計',
      excerpt: '総務省統計局の人口推計によると、2026年11月1日現在の総人口は1億2,243万人である。',
    }];
    expect(verdictOf(body, sources, '1億2,243万')).toBe('supported');
  });

  it('contradicts an as-of year that does not match the supporting sentence', () => {
    const body = '日本の人口は約1億2,243万人です（2025年国勢調査速報）[1]。\n\n出典\n- 人口推計 (https://www.stat.go.jp/data/jinsui/)';
    const sources: ClaimEvidenceSource[] = [{
      title: '日本の人口',
      excerpt: '2026年11月1日現在の日本の総人口は1億2,243万人である。',
    }];
    expect(verdictOf(body, sources, '1億2,243万')).toBe('contradicted');
  });

  it('verifies a superlative conclusion against the evidence', () => {
    const body = '日本で一番大きい湖は琵琶湖です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const result = verifyAtomicClaims(body, lakeSources);
    const superlative = result.claims.find((claim) => claim.kind === 'superlative');
    expect(superlative?.subject).toBe('琵琶湖');
    expect(superlative?.verdict).toBe('supported');
  });
});

describe('internal contradiction detection (P3, mechanical subset)', () => {
  it('detects one rank assigned to two subjects inside the answer', () => {
    const body = [
      '日本で一番大きい湖は琵琶湖です[1]。',
      '',
      '- 琵琶湖は日本で3位の湖です[1]。',
      '- 3位は猪苗代湖です[2]。',
      '',
      '出典',
      '- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    ].join('\n');
    const result = verifyAtomicClaims(body, lakeSources);
    expect(result.contradictions.some((c) => c.kind === 'rank-duplication')).toBe(true);
    const gate = applyClaimGateToComposedBody(body, lakeSources);
    expect(gate.body).not.toContain('3位は猪苗代湖');
    expect(gate.body).not.toContain('琵琶湖は日本で3位');
    expect(gate.body).toContain('日本で一番大きい湖は琵琶湖です');
    expect(gate.summary.contradictions).toBeGreaterThanOrEqual(1);
    expect(gate.summary.contradicted).toBe(2);
  });

  it('detects the same subject carrying two different values', () => {
    const body = [
      '日本で一番大きい湖は琵琶湖です[1]。',
      '',
      '- 琵琶湖の面積は669.26km²です[1]。',
      '- 琵琶湖の面積は700km²です[1]。',
      '',
      '出典',
      '- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    ].join('\n');
    const result = verifyAtomicClaims(body, lakeSources);
    expect(result.contradictions.some((c) => c.kind === 'same-subject-values')).toBe(true);
    const gate = applyClaimGateToComposedBody(body, lakeSources);
    expect(gate.body).toContain('669.26');
    expect(gate.body).not.toContain('700km²');
  });

  it('drops the misattributed supplementary sentence and keeps the conclusion', () => {
    const body = [
      '日本で一番大きい湖は琵琶湖です[1]。',
      '',
      '- 滋賀県にあり、日本最大の面積と貯水量を持つ湖です[1]。',
      '- 球磨川湖の面積は1,040.0km²です[3]。',
      '',
      '出典',
      '- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    ].join('\n');
    const gate = applyClaimGateToComposedBody(body, lakeSources);
    expect(gate.outcome).toBe('partial');
    expect(gate.body).not.toContain('球磨川湖');
    expect(gate.body).toContain('日本で一番大きい湖は琵琶湖です');
    expect(gate.summary).toMatchObject({ contradicted: 1, droppedSentences: 1 });
  });
});

describe('escalation triggers and queries (P1)', () => {
  const populationSources: ClaimEvidenceSource[] = [{
    title: '人口',
    excerpt: '日本の人口として最も一般的に用いられているのは、国勢調査によるものである。',
  }];

  it('flags an unverified conclusion figure for escalation, not a contradicted one', () => {
    const body = '日本の人口は約1億2,304万人です[1]。\n\n出典\n- 人口 (https://ja.wikipedia.org/wiki/人口)';
    const needing = conclusionClaimsNeedingEscalation(verifyAtomicClaims(body, populationSources));
    expect(needing).toHaveLength(1);
    expect(buildEscalationQuery(needing[0] as (typeof needing)[number], '日本の人口はどのくらいですか', 2))
      .toBe('日本 人口 確定値');
    expect(stripGoalInstructionWording('日本の人口を調べて、出典付きで答えてください')).toBe('日本の人口');
    expect(buildEscalationQuery(needing[0] as (typeof needing)[number], '日本の人口はどのくらいですか', 3))
      .toBe('日本 人口 統計');
  });

  it('does not escalate contradicted claims', () => {
    const body = '琵琶湖は日本で3位の湖です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    expect(conclusionClaimsNeedingEscalation(verifyAtomicClaims(body, lakeSources))).toHaveLength(0);
  });
});

describe('presentation basis checks (AUD-04/05/06, re-audit 2026-12-11)', () => {
  const preliminarySources: ClaimEvidenceSource[] = [{
    title: '国勢調査速報',
    excerpt: '2025年国勢調査の速報値によると、日本の総人口は約1億2,304万人である。',
  }];

  it('downgrades a preliminary figure stated without its status label (AUD-05)', () => {
    const body = '日本の人口は約1億2,304万人です（2025年国勢調査）[1]。\n\n出典\n- 国勢調査速報 (https://example.jp)';
    const result = verifyAtomicClaims(body, preliminarySources, { goal: '日本の人口はどのくらいですか' });
    expect(result.claims[0]?.verdict).toBe('insufficient');
    expect(result.claims[0]?.reason).toContain('速報');
  });

  it('downgrades a stale preliminary figure answering a right-now question (AUD-04)', () => {
    const body = '日本の人口は約1億2,304万人です（2025年国勢調査速報）[1]。\n\n出典\n- 国勢調査速報 (https://example.jp)';
    const result = verifyAtomicClaims(body, preliminarySources, {
      goal: '日本の人口は今どのくらいですか',
      now: new Date('2026-12-11T00:00:00+09:00'),
    });
    expect(result.claims[0]?.verdict).toBe('insufficient');
    expect(result.claims[0]?.reason).toContain('時点が古い');
  });

  it('downgrades precision the evidence does not carry (AUD-06)', () => {
    const body = '日本の人口は1億2,304万9,524人です（2025年国勢調査速報）[1]。\n\n出典\n- 国勢調査速報 (https://example.jp)';
    const result = verifyAtomicClaims(body, preliminarySources, { goal: '日本の人口はどのくらいですか' });
    expect(result.claims[0]?.verdict).toBe('insufficient');
    expect(result.claims[0]?.reason).toContain('精度');
  });
});

describe('goal coverage and reformulation (AUD-02/03)', () => {
  it('detects an abstention body that covers neither rank nor value', async () => {
    const { answerCoverage, buildGoalReformulationQuery } = await import('./agentClaimVerification.js');
    const body = '出典からは確認できませんでした[1]。\n\n出典\n- 日本の市の人口順位 (https://ja.wikipedia.org/wiki/日本の市の人口順位)';
    const sources: ClaimEvidenceSource[] = [{
      title: '日本の市の人口順位',
      excerpt: '日本の市の人口順位は、国勢調査に基づく。',
    }];
    const coverage = answerCoverage(verifyAtomicClaims(body, sources), '日本の大きい湖の順位を教えてください');
    expect(coverage.missing).toContain('rank');
    // Question-shaped superlative: the bare phrase returns
    // garbage from the search layer (measured 2026-12-12).
    expect(buildGoalReformulationQuery('日本の大きい湖の順位を教えてください', 2))
      .toBe('日本で一番大きい湖はどこですか');
    expect(buildGoalReformulationQuery('日本の大きい湖の順位を教えてください', 3))
      .toBe('日本で最も大きい湖はどこですか');
  });
});

describe('Gemini P1-P4 alignment (2026-12-11)', () => {
  it('treats a basis date over 180 days old as old data for a right-now question (P3)', () => {
    const sources: ClaimEvidenceSource[] = [{
      title: '人口推計',
      excerpt: '総務省統計局の人口推計によると、2026年3月1日現在の総人口は約1億2,250万人である。',
    }];
    const body = '日本の人口は約1億2,250万人です（2026年3月1日現在）[1]。\n\n出典\n- 人口推計 (https://www.stat.go.jp/)';
    const stale = verifyAtomicClaims(body, sources, {
      goal: '日本の人口は今どのくらいですか',
      now: new Date('2026-12-11T00:00:00+09:00'),
    });
    expect(stale.claims[0]?.verdict).toBe('insufficient');
    const fresh = verifyAtomicClaims(body, sources, {
      goal: '日本の人口は今どのくらいですか',
      now: new Date('2026-06-01T00:00:00+09:00'),
    });
    expect(fresh.claims[0]?.verdict).toBe('supported');
  });

  it('downgrades an approximate figure stated without 約 (P4 precision inheritance)', () => {
    const sources: ClaimEvidenceSource[] = [{
      title: '人口推計',
      excerpt: '総務省統計局の人口推計によると、2026年11月1日現在の総人口は約1億2,243万人である。',
    }];
    const body = '日本の人口は1億2,243万人です（2026年11月1日現在）[1]。\n\n出典\n- 人口推計 (https://www.stat.go.jp/)';
    const result = verifyAtomicClaims(body, sources, {
      goal: '日本の人口は今どのくらいですか',
      now: new Date('2026-12-11T00:00:00+09:00'),
    });
    expect(result.claims[0]?.verdict).toBe('insufficient');
    expect(result.claims[0]?.reason).toContain('約の脱落');
  });

  it('injects current year and estimate class into right-now escalation queries (P1)', async () => {
    const { buildEscalationQuery } = await import('./agentClaimVerification.js');
    const claim = {
      section: 'conclusion', sentence: '', subject: '日本', predicate: '人口',
      kind: 'numeral', raw: '1億2,304万人', dimension: 'people',
      index: 0, spanLength: 0, verdict: 'insufficient', reason: '',
    } as const;
    expect(buildEscalationQuery(claim, '日本の人口は今どのくらいですか', 2, new Date('2026-12-11T00:00:00+09:00')))
      .toBe('日本 人口 2026年 推計');
    expect(buildEscalationQuery(claim, '日本の人口はどのくらいですか', 2, new Date('2026-12-11T00:00:00+09:00')))
      .toBe('日本 人口 確定値');
  });

  it('flags core-word, count, and domain-trust gaps over the evidence set (P2)', async () => {
    const { evidenceSufficiency } = await import('./agentClaimVerification.js');
    expect(evidenceSufficiency('日本の大きい湖の順位を教えてください', [
      { title: '日本の市の人口順位', url: 'https://ja.wikipedia.org/wiki/日本の市の人口順位', excerpt: '市の人口順位。' },
    ])).toEqual(expect.arrayContaining(['core-word', 'count']));
    expect(evidenceSufficiency('日本の人口は今どのくらいですか', [
      { title: '人口', url: 'https://ja.wikipedia.org/wiki/人口', excerpt: '日本の人口。' },
      { title: '日本の人口', url: 'https://example.jp/jinkou', excerpt: '日本の人口。' },
    ])).toContain('domain-trust');
    expect(evidenceSufficiency('日本の人口は今どのくらいですか', [
      { title: '人口推計', url: 'https://www.stat.go.jp/data/jinsui/', excerpt: '日本の総人口。' },
      { title: '人口', url: 'https://ja.wikipedia.org/wiki/人口', excerpt: '日本の人口。' },
    ])).toEqual([]);
  });

  it('keeps the passing shapes supported: Fuji height and Skytree height (regression)', () => {
    const fuji = verifyAtomicClaims(
      '富士山の標高は3,776mです[1]。\n\n出典\n- 富士山 (https://ja.wikipedia.org/wiki/富士山)',
      [{ title: '富士山', excerpt: '富士山は標高3,776mの活火山である。' }],
      { goal: '富士山の高さを調べてください' },
    );
    expect(fuji.claims[0]?.verdict).toBe('supported');
    const skytree = verifyAtomicClaims(
      '東京スカイツリーの高さは634mです[1]。\n\n出典\n- 東京スカイツリー (https://ja.wikipedia.org/wiki/東京スカイツリー)',
      [{ title: '東京スカイツリー', excerpt: '東京スカイツリーは高さ634mの電波塔である。' }],
      { goal: '東京スカイツリーの高さを調べてください' },
    );
    expect(skytree.claims[0]?.verdict).toBe('supported');
  });
});

describe('rank contradiction category scoping (2026-12-12)', () => {
  it('city-population rank evidence does not contradict a lake ranking', () => {
    const sources: ClaimEvidenceSource[] = [{
      title: '日本の市の人口順位',
      excerpt: '日本の市の人口順位では、横浜市が1位である。法定人口の多い順に並べている。',
    }];
    const body = '日本で一番大きい湖は琵琶湖で、面積は約669km²です[1]。\n\n出典\n- 日本の市の人口順位 (https://ja.wikipedia.org/wiki/日本の市の人口順位)';
    const result = verifyAtomicClaims(body, sources, { goal: '日本の大きい湖の順位を教えてください' });
    // Escalatable (insufficient/not_found), never contradicted:
    // contradicted claims do not trigger search escalation, so
    // poisoning here abstained the whole answer in production.
    expect(result.claims.every((claim) => claim.verdict !== 'contradicted')).toBe(true);
  });
});

describe('list rank claims and entity escalation (2026-12-12)', () => {
  const lakeSources: ClaimEvidenceSource[] = [
    { title: '琵琶湖', excerpt: '琵琶湖は、滋賀県にある日本最大の面積と貯水量を持つ湖。面積は669.26km²である。' },
    { title: 'サロマ湖', excerpt: 'サロマ湖は日本最大の汽水湖。面積は151.63km²で、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。' },
  ];

  it('extracts numbered-list items as rank claims', () => {
    const body = '日本の湖で面積が大きい順は次のとおりです。\n\n1. 琵琶湖\n2. サロマ湖\n3. 桧原湖\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const result = verifyAtomicClaims(body, lakeSources, { goal: '日本の大きい湖の順位を教えてください' });
    const rankClaims = result.claims.filter((claim) => claim.kind === 'rank');
    expect(rankClaims.map((claim) => claim.rank)).toEqual([1, 2, 3]);
    // 2nd place for Saroma contradicts the evidence (3rd).
    expect(rankClaims[1]?.verdict).not.toBe('supported');
  });

  it('rank coverage needs two distinct supported subjects', async () => {
    const { answerCoverage } = await import('./agentClaimVerification.js');
    const body = '日本で一番大きい湖は琵琶湖です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const coverage = answerCoverage(
      verifyAtomicClaims(body, lakeSources),
      '日本の大きい湖の順位を教えてください',
    );
    expect(coverage.missing).toContain('rank');
  });

  it('targets the evidence-named missing entity', async () => {
    const { buildEntityEscalationQuery } = await import('./agentClaimVerification.js');
    expect(buildEntityEscalationQuery('日本の大きい湖の順位を教えてください', lakeSources))
      .toBe('霞ヶ浦 面積');
  });
});

describe('rank continuity and claim dedupe (2026-12-12)', () => {
  const lakeSources: ClaimEvidenceSource[] = [
    { title: '琵琶湖', excerpt: '琵琶湖は、滋賀県にある日本最大の面積と貯水量を持つ湖。面積は669.26km²である。' },
    { title: 'サロマ湖', excerpt: 'サロマ湖は日本最大の汽水湖。面積は151.63km²で、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。' },
  ];

  it('supported ranks {1,3} still miss rank coverage (2nd gap)', async () => {
    const { answerCoverage } = await import('./agentClaimVerification.js');
    const body = '日本で一番大きい湖は琵琶湖です[1]。サロマ湖は日本で3番目に大きい湖です[2]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const coverage = answerCoverage(
      verifyAtomicClaims(body, lakeSources),
      '日本の大きい湖の順位を教えてください',
    );
    expect(coverage.missing).toContain('rank');
  });

  it('restated claims count once', () => {
    const body = '日本で一番大きい湖は琵琶湖です[1]。\n\n1. 琵琶湖\n2. サロマ湖\n\nサロマ湖は日本で3番目に大きい湖です[2]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const result = verifyAtomicClaims(body, lakeSources, { goal: '日本の大きい湖の順位を教えてください' });
    const saromaRanks = result.claims.filter((claim) => claim.subject === 'サロマ湖' && claim.kind === 'rank');
    expect(saromaRanks.map((claim) => claim.rank).sort()).toEqual([2, 3]);
  });
});

describe('entity escalation generic exclusion and conclusion rescue (2026-12-12)', () => {
  it('does not target 湖沼 as an entity', async () => {
    const { buildEntityEscalationQuery } = await import('./agentClaimVerification.js');
    const query = buildEntityEscalationQuery('日本の大きい湖の順位を教えてください', [
      { title: '日本の湖沼一覧', excerpt: '日本の湖沼は面積順に並ぶ。琵琶湖、霞ヶ浦に次いでサロマ湖は日本で3番目に大きい。' },
      { title: '琵琶湖', excerpt: '琵琶湖は日本最大の湖。面積は669.26km²である。' },
    ]);
    expect(query).toBe('霞ヶ浦 面積');
  });

  it('supported conclusion survives supplementary noise as partial', () => {
    const body = '東京スカイツリーの高さは634mです[1]。\n\n- 世界第1位のタワーです。\n- 湿度は82%です。\n- 降水確率は9%です。\n\n出典\n- 東京スカイツリー (https://ja.wikipedia.org/wiki/東京スカイツリー)';
    const gate = applyClaimGateToComposedBody(body, [
      { title: '東京スカイツリー', excerpt: '東京スカイツリーの高さは634mである。' },
    ], { goal: '東京スカイツリーの高さはどのくらいですか' });
    expect(gate.outcome).not.toBe('abstain');
    expect(gate.body).toContain('634m');
  });
});

describe('rank evidence naming subject in sentence (2026-12-12)', () => {
  it('supports 霞ヶ浦 2nd from another article sentence', () => {
    const body = '霞ヶ浦は日本第2位の面積を持つ湖です。サロマ湖は日本第3位です。\n\n出典\n- サロマ湖 (https://ja.wikipedia.org/wiki/サロマ湖)';
    const result = verifyAtomicClaims(body, [
      { title: 'サロマ湖', excerpt: '霞ヶ浦は湖沼全体で日本第2位の面積を持つ。サロマ湖は琵琶湖、霞ヶ浦に次いで日本第3位である。' },
    ]);
    const ranks = result.claims.filter((claim) => claim.kind === 'rank');
    expect(ranks.every((claim) => claim.verdict === 'supported')).toBe(true);
  });
});

describe('definition qualifier inheritance (2026-12-12 audit)', () => {
  it('downgrades 広義 figure stated without the qualifier', () => {
    const body = '霞ヶ浦は湖面積約220km²で二番目に大きい。\n\n出典\n- 霞ヶ浦 (https://ja.wikipedia.org/wiki/霞ヶ浦)';
    const result = verifyAtomicClaims(body, [
      { title: '霞ヶ浦', excerpt: '霞ヶ浦は広義で約220km²、湖沼全体で日本第2位の面積を持つ。' },
    ]);
    const numeral = result.claims.find((claim) => claim.kind === 'numeral');
    expect(numeral?.verdict).toBe('insufficient');
  });
});

describe('list rank 1 over superlative evidence (2026-12-12 audit)', () => {
  it('supports 1. 琵琶湖 when evidence says 日本最大', () => {
    const body = '日本の湖で面積が大きい順は、\n1. 琵琶湖\n2. 霞ヶ浦\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    const result = verifyAtomicClaims(body, [
      { title: '琵琶湖', excerpt: '琵琶湖は日本最大の湖である。霞ヶ浦は日本第2位の面積を持つ。' },
    ]);
    const ranks = result.claims.filter((claim) => claim.kind === 'rank');
    expect(ranks.every((claim) => claim.verdict === 'supported')).toBe(true);
  });
});

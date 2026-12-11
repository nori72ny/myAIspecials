import { describe, expect, it } from 'vitest';
import {
  applyClaimGateToComposedBody,
  buildEscalationQuery,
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
      .toBe('日本 人口 最新');
    expect(buildEscalationQuery(needing[0] as (typeof needing)[number], '日本の人口はどのくらいですか', 3))
      .toBe('日本 人口 統計');
  });

  it('does not escalate contradicted claims', () => {
    const body = '琵琶湖は日本で3位の湖です[1]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)';
    expect(conclusionClaimsNeedingEscalation(verifyAtomicClaims(body, lakeSources))).toHaveLength(0);
  });
});

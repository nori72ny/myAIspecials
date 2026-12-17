/**
 * Atomic claim verification for composed research answers
 * (external audit 2026-12-11, P0): the numeric gate proved a
 * numeral exists somewhere in the excerpts, but production still
 * shipped misattributed claims — a rank assigned to the wrong
 * lake, a value attached to a subject it never belonged to
 * （球磨川湖1,040.0km²), and an answer contradicting itself on
 * who holds rank 3. Existence is not attribution.
 *
 * Each atomic claim in the composed body — subject, predicate,
 * value — is verified independently against the evidence
 * sentences:
 *
 * - SUPPORTED: an evidence sentence ties the same value/rank to
 *   the same subject (title subject, topic/possessive position,
 *   or predicate tie for generic subjects like 日本）.
 * - CONTRADICTED: the evidence positively says otherwise — the
 *   value belongs to a different named entity, the rank is held
 *   by another subject, the subject's own value differs, or the
 *   as-of year does not match the supporting sentence.
 * - INSUFFICIENT: the numeral exists but the subject tie cannot
 *   be determined deterministically.
 * - NOT_FOUND: no matching numeral/rank in the evidence at all.
 *
 * INSUFFICIENT / NOT_FOUND are search failures, not proof of
 * nonexistence: the caller escalates the search (P1) before any
 * abstention disposition. CONTRADICTED claims are disposed of
 * like unsupported numerals (replace in the conclusion, drop the
 * supplementary sentence), and internal contradictions inside the
 * answer (same subject with two values, one rank held by two
 * subjects, one subject with two ranks) are detected
 * mechanically — all deterministic code, no model call, $0.
 *
 * Limits, stated plainly: subject extraction is token proximity,
 * not parsing; predicate nuance inside one evidence sentence
 * （標高 vs 最高地点） is not separated; etymology/cause claims
 * （むさし vs むさよ) carry no numeral or rank and are invisible
 * here — that is the semantic-verification layer (P2), not this
 * one. The gate proves attribution to the evidence, never truth.
 */

import {
  COMPOSED_BODY_BULLET_RE,
  DROPPED_SENTENCES_NOTE,
  UNCONFIRMED_NUMERAL_TEXT,
  extractNumericClaims,
  normalizeNumericText,
  numericClaimMatches,
  segmentComposedBody,
  type AgentNumericGateSummary,
  type NumericClaim,
} from './agentNumericGate.js';
import { isCitationMarkerOnly } from './agentCitationMarkers.js';

export type AtomicClaimVerdict = 'supported' | 'contradicted' | 'insufficient' | 'not_found';
export type AtomicClaimKind = 'numeral' | 'rank' | 'superlative';

export interface AtomicClaim {
  section: 'conclusion' | 'supplementary';
  sentence: string;
  subject?: string;
  predicate?: string;
  kind: AtomicClaimKind;
  raw: string;
  value?: number;
  dimension?: string;
  rank?: number;
  asOfYear?: number;
  asOfMonth?: number;
  /** Span in the normalized conclusion text (conclusion claims). */
  index: number;
  spanLength: number;
  /** Supplementary line index (supplementary claims). */
  lineIndex?: number;
  verdict: AtomicClaimVerdict;
  reason: string;
  matchedEvidence?: string;
}

export interface ClaimContradiction {
  kind: 'same-subject-values' | 'rank-duplication' | 'subject-ranks';
  /** Indexes into the claims array. */
  claims: [number, number];
  detail: string;
}

export interface ClaimVerificationResult {
  claims: AtomicClaim[];
  contradictions: ClaimContradiction[];
}

export interface ClaimEvidenceSource {
  title: string;
  excerpt: string;
}

// ---------------------------------------------------------------------------
// Subject / predicate token extraction (deterministic, no parser)
// ---------------------------------------------------------------------------

// Kanji and katakana form one token class: entity names mix them
// （サロマ湖、霞ヶ浦、東京スカイツリー) and splitting at the script
// boundary loses the entity entirely.
const SUBJECT_TOKEN_RE = /[一-龯々ァ-ヶー]{2,}/g;

/** Superlative fragments （一番大、最大級、最高峰…) are never subjects. */
const SUPERLATIVE_FRAGMENT_RE = /一番|最も|最大|最高|最長|最深|最速|最小|最低|最短/;

/** Attribute nouns: predicates, never subjects. */
const PREDICATE_WORDS = [
  '面積', '人口', '高さ', '標高', '長さ', '全長', '距離', '深さ', '水深',
  '重さ', '質量', '料金', '価格', '金額', '割合', '比率', '貯水量', '流量',
  '世帯数', '事業所数', '店舗数', '売上', '予算', '件数', '総人口',
] as const;

const GENERIC_TOKENS = new Set<string>([
  ...PREDICATE_WORDS,
  '最大', '最小', '最高', '最低', '最長', '最深', '最速', '一番', '出典', '結論',
  '要点', '調査', '結果', '現在', '時点', '前年', '同月', '同年', '今年', '昨年',
  '国勢調査', '総務省', '統計局', '次いで', '国内', '世界', '全国', '全体',
  '一部', '以上', '以下', '未満', '程度', '前後', '数値', '確認', '表示',
  '日本最大', '日本最高', '日本一', '電波塔', '観光施設', '活火山', '独立峰',
  '汽水湖', '堰止湖', '一級河川', '一級水系', '番目', '順位', '理由', '由来',
  // Unit fragments must never become the subject (production
  // population escalation queried '万人 総人口 最新', 2026-12-12).
  '万人', '千人', '億人', '世帯', '平方', 'キロ', 'メートル', 'センチ',
  // Generic category compounds are not entities (stage-3 query
  // became '湖沼 面積' in production, 2026-12-12).
  '湖沼', '河川', '山岳', '山地', '島嶼', '海域', '水域',
]);

/** Entity suffixes marking a specific named subject. */
const ENTITY_SUFFIX_RE = /(?:湖|川|河|山|岳|県|市|町|村|島|海|湾|岬|浦|潟|沼|池|塔|寺|城|橋|駅|空港|大学|銀行|会社|半島|平野|盆地|高原|滝|港)$/;

interface SubjectToken {
  text: string;
  index: number;
}

function subjectTokens(text: string): SubjectToken[] {
  const tokens: SubjectToken[] = [];
  for (const m of text.matchAll(SUBJECT_TOKEN_RE)) {
    const token = m[0];
    if (GENERIC_TOKENS.has(token) || SUPERLATIVE_FRAGMENT_RE.test(token)) continue;
    tokens.push({ text: token, index: m.index ?? 0 });
  }
  return tokens;
}

function isSpecificEntity(token: string | undefined, titleSubjects: ReadonlySet<string>): boolean {
  if (!token) return false;
  return ENTITY_SUFFIX_RE.test(token) || titleSubjects.has(token);
}

function predicateOf(sentence: string): string | undefined {
  let best: { word: string; index: number } | undefined;
  for (const word of PREDICATE_WORDS) {
    const index = sentence.indexOf(word);
    if (index >= 0 && (!best || index < best.index)) best = { word, index };
  }
  return best?.word;
}

/**
 * The subject a claim in `sentence` is about, for a claim span at
 * `spanIndex`: the topic token （Xは/Xが) when present, else the
 * nearest subject token before the span, else the nearest after.
 * Tokens that name an evidence source (title subjects) win ties —
 * they are known entities, not stray nouns.
 */
function claimSubject(
  sentence: string,
  spanIndex: number,
  titleSubjects: ReadonlySet<string>,
): string | undefined {
  const tokens = subjectTokens(sentence);
  if (tokens.length === 0) return undefined;
  const topic = tokens.find((token) => {
    const after = sentence.slice(token.index + token.text.length, token.index + token.text.length + 1);
    return after === 'は' || after === 'が';
  });
  // A known entity (evidence title subject) anywhere in the
  // sentence beats stray nouns: 「日本で一番大きい湖は琵琶湖」 is
  // about 琵琶湖, not 日本. A topic that is itself a known entity
  // or a specific named subject still wins over a titled token
  // mentioned in passing.
  const titled = tokens
    .filter((token) => titleSubjects.has(token.text))
    .sort((a, b) => Math.abs(a.index - spanIndex) - Math.abs(b.index - spanIndex));
  if (topic && (titleSubjects.has(topic.text) || ENTITY_SUFFIX_RE.test(topic.text))) {
    return topic.text;
  }
  if (titled.length > 0) return (titled[0] as SubjectToken).text;
  if (topic) return topic.text;
  const before = tokens.filter((token) => token.index < spanIndex);
  if (before.length > 0) return (before[before.length - 1] as SubjectToken).text;
  return tokens.find((token) => token.index >= spanIndex)?.text;
}

function yearsOf(text: string): number[] {
  const years: number[] = [];
  for (const m of text.matchAll(/(\d{4})年/g)) years.push(Number(m[1]));
  const eraBase: Record<string, number> = { 令和: 2018, 平成: 1988, 昭和: 1925, 大正: 1911, 明治: 1867 };
  for (const m of text.matchAll(/(令和|平成|昭和|大正|明治)(\d{1,2})年/g)) {
    years.push((eraBase[m[1] as string] as number) + Number(m[2]));
  }
  return years;
}

function monthOf(text: string): number | undefined {
  const m = /\d{4}年(\d{1,2})月/.exec(text);
  if (!m) return undefined;
  const month = Number(m[1]);
  return month >= 1 && month <= 12 ? month : undefined;
}

// ---------------------------------------------------------------------------
// Evidence model
// ---------------------------------------------------------------------------

const RANK_RE = /第?\s*(\d{1,3}|[一二三四五六七八九十]{1,3})\s*(?:位|番目)/g;
const SUPERLATIVE_RE = /(一番|最も|最大|最高|最長|最深|最速|最小|最低|最短)/;
const KANJI_RANK: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function rankValue(text: string): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '十') return 10;
  if (text.length === 2 && text[0] === '十') return 10 + (KANJI_RANK[text[1] as string] ?? 0);
  if (text.length === 2 && text[1] === '十') return (KANJI_RANK[text[0] as string] ?? 0) * 10;
  return KANJI_RANK[text];
}

interface EvidenceSentence {
  sourceTitle: string;
  titleSubjects: string[];
  text: string;
  numerals: NumericClaim[];
  ranks: number[];
  superlative: boolean;
  subjects: string[];
  primarySubject?: string;
  years: number[];
}

function evidenceSentences(sources: readonly ClaimEvidenceSource[]): EvidenceSentence[] {
  const out: EvidenceSentence[] = [];
  for (const source of sources) {
    const titleSubjects = subjectTokens(source.title).map((t) => t.text);
    const sentences = source.excerpt.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean);
    for (const text of sentences) {
      const subjects = subjectTokens(text).map((t) => t.text);
      const ranks: number[] = [];
      for (const m of text.matchAll(RANK_RE)) {
        const rank = rankValue(m[1] as string);
        if (rank !== undefined) ranks.push(rank);
      }
      out.push({
        sourceTitle: source.title,
        titleSubjects,
        text,
        numerals: extractNumericClaims(text).filter((c) => c.kind === 'fact'),
        ranks,
        superlative: SUPERLATIVE_RE.test(text),
        subjects,
        primarySubject: titleSubjects[0] ?? subjects[0],
        years: yearsOf(text),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Claim extraction from the answer body
// ---------------------------------------------------------------------------

interface ExtractedClaim extends Omit<AtomicClaim, 'verdict' | 'reason' | 'matchedEvidence'> {
  numeral?: NumericClaim;
}

function extractClaimsFromText(
  text: string,
  section: 'conclusion' | 'supplementary',
  lineIndex: number | undefined,
  titleSubjects: ReadonlySet<string>,
  listRank?: number,
): ExtractedClaim[] {
  // Citation links carry entity names in their URLs
  // ([S2](https://ja.wikipedia.org/wiki/サロマ湖)); subject
  // extraction must read the sentence, not the link target,
  // or a fabricated 津軽湖 inherits サロマ湖 as its subject.
  const normalized = normalizeNumericText(
    text.replace(/\[([^\]]*)\]\(https?:\/\/[^)]*\)/g, '$1'));
  const sentences = normalized.split(/(?<=[。！？])/).filter((s) => s.trim() !== '');
  // Sentence offsets in the normalized text, for subject context.
  const sentenceAt = (index: number): string => {
    let offset = 0;
    for (const sentence of sentences) {
      if (index < offset + sentence.length) return sentence;
      offset += sentence.length;
    }
    return sentences[sentences.length - 1] ?? normalized;
  };
  const claims: ExtractedClaim[] = [];
  for (const numeral of extractNumericClaims(normalized)) {
    if (numeral.kind !== 'fact') continue;
    const sentence = sentenceAt(numeral.index);
    const sentenceOffset = normalized.indexOf(sentence);
    claims.push({
      section,
      sentence,
      subject: claimSubject(sentence, numeral.index - Math.max(0, sentenceOffset), titleSubjects),
      predicate: predicateOf(sentence),
      kind: 'numeral',
      raw: numeral.raw,
      value: numeral.value,
      dimension: numeral.dimension,
      asOfYear: yearsOf(sentence)[0],
      asOfMonth: monthOf(sentence),
      index: numeral.index,
      spanLength: numeral.spanLength,
      lineIndex,
      numeral,
    });
  }
  for (const m of normalized.matchAll(RANK_RE)) {
    const rank = rankValue(m[1] as string);
    if (rank === undefined) continue;
    const index = m.index ?? 0;
    const sentence = sentenceAt(index);
    const sentenceOffset = normalized.indexOf(sentence);
    claims.push({
      section,
      sentence,
      subject: claimSubject(sentence, index - Math.max(0, sentenceOffset), titleSubjects),
      predicate: predicateOf(sentence),
      kind: 'rank',
      raw: m[0].trim(),
      rank,
      asOfYear: yearsOf(sentence)[0],
      asOfMonth: monthOf(sentence),
      index,
      spanLength: m[0].length,
      lineIndex,
    });
  }
  // Numbered-list rank assertion: the bullet number itself is
  // the rank claim, the first entity token its subject.
  if (listRank !== undefined && !claims.some((c) => c.kind === 'rank' && c.rank === listRank)) {
    const sentence = sentences[0] ?? normalized;
    const listSubject = claimSubject(sentence, 0, titleSubjects);
    // A numbered list is a ranking only when its subject is a
    // specific entity; procedure/source lists are not ranks.
    if (listSubject !== undefined
      && (ENTITY_SUFFIX_RE.test(listSubject) || titleSubjects.has(listSubject))) {
    claims.push({
      section,
      sentence,
      subject: listSubject,
      predicate: predicateOf(sentence),
      kind: 'rank',
      raw: `${listRank}.`,
      rank: listRank,
      index: 0,
      spanLength: String(listRank).length + 1,
      lineIndex,
    });
    }
  }
  // Superlative claims, one per sentence at most: 「一番大きい湖は
  // 琵琶湖」 asserts rank 1 without a numeral.
  let offset = 0;
  for (const sentence of sentences) {
    const m = SUPERLATIVE_RE.exec(sentence);
    if (m && !claims.some((c) => c.sentence === sentence && c.kind === 'rank' && c.rank === 1)) {
      claims.push({
        section,
        sentence,
        subject: claimSubject(sentence, m.index, titleSubjects),
        predicate: predicateOf(sentence),
        kind: 'superlative',
        raw: m[0],
        rank: 1,
        asOfYear: yearsOf(sentence)[0],
        asOfMonth: monthOf(sentence),
        index: offset + m.index,
        spanLength: m[0].length,
        lineIndex,
      });
    }
    offset += sentence.length;
  }
  return claims.sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

function subjectTiedToEvidence(subject: string, ev: EvidenceSentence): boolean {
  if (ev.sourceTitle.includes(subject)) return true;
  if (ev.primarySubject === subject) return true;
  return ev.text.includes(`${subject}の`) || ev.text.includes(`${subject}は`) || ev.text.includes(`${subject}が`);
}

export interface ClaimVerificationOptions {
  /** The run goal: drives time-basis checks (AUD-04). */
  goal?: string;
  /** Current date for recency checks; defaults to the real clock. */
  now?: Date;
}

const STATUS_LABEL_RE = /(速報|概算|推計|確定)/;
const ASKS_CURRENT_RE = /今|現在|最新|直近|現時点/;

/**
 * Downgrades an otherwise-supported numeral claim when its
 * presentation outruns the evidence (external re-audit
 * 2026-12-11, AUD-04/05/06): a preliminary/approximate figure
 * stated without its status label, precision the evidence does
 * not carry, or a stale preliminary figure answering a
 * "right now" question. Downgrading to insufficient routes the
 * claim into search escalation for a better basis instead of
 * presenting the weak one as settled.
 */
function supportedPresentationCheck(
  claim: ExtractedClaim,
  tied: EvidenceSentence,
  options?: ClaimVerificationOptions,
): { verdict: AtomicClaimVerdict; reason: string; matchedEvidence?: string } | undefined {
  const numeral = claim.numeral as NumericClaim;
  const evidenceNumeral = tied.numerals.find((n) => numericClaimMatches(numeral, n));
  if (evidenceNumeral && numeral.sigDigits > evidenceNumeral.sigDigits) {
    return {
      verdict: 'insufficient',
      reason: `精度が根拠を超えている（主張${numeral.sigDigits}桁、出典${evidenceNumeral.sigDigits}桁）`,
      matchedEvidence: tied.text,
    };
  }
  // Precision inheritance (Gemini P4): an approximate source
  // figure stated without its approximation marker reads as
  // exact. The marker is part of the evidence, not decoration.
  if (evidenceNumeral?.approx && !numeral.approx) {
    return {
      verdict: 'insufficient',
      reason: '概数であることが明示されていない（約の脱落）',
      matchedEvidence: tied.text,
    };
  }
  // Definition qualifier inheritance: a figure stated for a
  // broad/narrow definition （霞ヶ浦 広義約220km² vs 公式168.20km²)
  // reads as the official figure when the qualifier drops
  // (external audit 2026-12-12).
  for (const qualifier of ['広義', '狭義']) {
    if (tied.text.includes(qualifier) && !claim.sentence.includes(qualifier)) {
      return {
        verdict: 'insufficient',
        reason: `${qualifier}の定義であることが明示されていない`,
        matchedEvidence: tied.text,
      };
    }
  }
  const evidenceStatus = STATUS_LABEL_RE.exec(tied.text)?.[1]
    ?? STATUS_LABEL_RE.exec(tied.sourceTitle)?.[1];
  const claimStatus = STATUS_LABEL_RE.exec(claim.sentence)?.[1];
  if (
    (evidenceStatus === '速報' || evidenceStatus === '概算')
    && claimStatus !== evidenceStatus
  ) {
    return {
      verdict: 'insufficient',
      reason: `${evidenceStatus}値であることが明示されていない`,
      matchedEvidence: tied.text,
    };
  }
  if (options?.goal && ASKS_CURRENT_RE.test(options.goal)) {
    const now = options.now ?? new Date();
    const nowYear = now.getFullYear();
    // Freshness (Gemini P3): for a right-now question, a basis
    // date more than 180 days old is old data, and a newer
    // estimate outranks a past census. Month precision when the
    // claim carries it; year precision otherwise.
    const basisMs = claim.asOfYear !== undefined && claim.asOfMonth !== undefined
      ? Date.UTC(claim.asOfYear, claim.asOfMonth - 1, 1)
      : undefined;
    const olderThan180Days = basisMs !== undefined
      && now.getTime() - basisMs > 180 * 24 * 60 * 60 * 1000;
    // Year-only basis: a previous-year figure answering "now"
    // is old data (a current-year figure is left alone).
    const previousYearBasis = claim.asOfYear !== undefined
      && claim.asOfMonth === undefined
      && claim.asOfYear < nowYear;
    // A census final figure is the latest official basis even
    // when its reference date is over 180 days old; freshness
    // downgrade would replace the conclusion with a preliminary
    // or estimate figure (production 2026-12-14).
    const censusFinal = /国勢調査/.test(tied.text)
      && (/人口等基本集計|確定/.test(tied.text) || /確定/.test(claim.sentence));
    if (!censusFinal && (olderThan180Days || previousYearBasis)) {
      return {
        verdict: 'insufficient',
        reason: `「今」への回答として時点が古い（${claim.asOfYear}年${claim.asOfMonth ? `${claim.asOfMonth}月` : ''}${evidenceStatus ?? ''}）`,
        matchedEvidence: tied.text,
      };
    }
  }
  return undefined;
}

function verifyNumeralClaim(
  claim: ExtractedClaim,
  evidence: readonly EvidenceSentence[],
  titleSubjects: ReadonlySet<string>,
  options?: ClaimVerificationOptions,
): { verdict: AtomicClaimVerdict; reason: string; matchedEvidence?: string } {
  const numeral = claim.numeral as NumericClaim;
  const matching = evidence.filter((ev) => ev.numerals.some((n) => numericClaimMatches(numeral, n)));
  const subject = claim.subject;
  if (matching.length === 0) {
    // Positive contradiction: the evidence states the subject's
    // own value for the same predicate/dimension, and it differs.
    if (subject && claim.predicate) {
      const own = evidence.find((ev) =>
        ev.primarySubject === subject
        && ev.text.includes(claim.predicate as string)
        && ev.numerals.some((n) => n.dimension === numeral.dimension && !numericClaimMatches(numeral, n)));
      if (own) {
        return { verdict: 'contradicted', reason: `出典は${subject}の${claim.predicate}を別の値で示している`, matchedEvidence: own.text };
      }
      // Generic subject （日本など): a predicate-tied evidence
      // sentence stating a different value contradicts the claim
      // the same way — and ends search escalation, because the
      // evidence is now in hand and recomposition can state the
      // sourced figure instead of searching for the remembered one.
      if (!isSpecificEntity(subject, titleSubjects)) {
        const predicateOwn = evidence.find((ev) =>
          (ev.text.includes(claim.predicate as string) || ev.text.includes('総人口'))
          && ev.numerals.some((n) => n.dimension === numeral.dimension && !numericClaimMatches(numeral, n)));
        if (predicateOwn) {
          return { verdict: 'contradicted', reason: `出典は${claim.predicate}を別の値で示している`, matchedEvidence: predicateOwn.text };
        }
      }
    }
    return { verdict: 'not_found', reason: '抜粋に一致する数値がない' };
  }
  if (!subject) {
    return { verdict: 'insufficient', reason: '数値は抜粋にあるが、対象を特定できない', matchedEvidence: matching[0]?.text };
  }
  const tied = matching.find((ev) => subjectTiedToEvidence(subject, ev));
  if (tied) {
    if (claim.asOfYear !== undefined && tied.years.length > 0 && !tied.years.includes(claim.asOfYear)) {
      return { verdict: 'contradicted', reason: `時点不一致（主張${claim.asOfYear}年、出典${tied.years.join('/')}年）`, matchedEvidence: tied.text };
    }
    return supportedPresentationCheck(claim, tied, options)
      ?? { verdict: 'supported', reason: '対象と数値の組み合わせが出典にある', matchedEvidence: tied.text };
  }
  if (!isSpecificEntity(subject, titleSubjects)) {
    // Generic subject （日本など): a predicate tie is the
    // attribution evidence available.
    const predicateTied = claim.predicate
      ? matching.find((ev) => ev.text.includes(claim.predicate as string)
          || ev.text.includes('総人口')
          // Official summary excerpt states 「我が国の人口は…」
          // without the 総人口 wording (production 2026-12-14).
          || ((claim.predicate as string).includes('人口') && ev.text.includes('人口')))
      : undefined;
    if (predicateTied) {
      return supportedPresentationCheck(claim, predicateTied, options)
        ?? { verdict: 'supported', reason: '述語と数値の組み合わせが出典にある', matchedEvidence: predicateTied.text };
    }
    return { verdict: 'insufficient', reason: '数値は抜粋にあるが、対象との結びつきを確認できない', matchedEvidence: matching[0]?.text };
  }
  const claimCategory = CATEGORY_TOKENS.find((token) =>
    subject.endsWith(token) || claim.sentence.includes(token));
  const misattributed = matching.find((ev) =>
    ev.primarySubject !== undefined
    && ev.primarySubject !== subject
    && isSpecificEntity(ev.primarySubject, titleSubjects)
    && (claimCategory === undefined
      || ev.text.includes(claimCategory)
      || ev.sourceTitle.includes(claimCategory)
      // Same-predicate tie is the domain signal when the other
      // entity's name carries no category kanji （霞ヶ浦の流域面積
      // vs 球磨川湖の面積）.
      || (claim.predicate !== undefined && ev.text.includes(claim.predicate))));
  if (misattributed) {
    return {
      verdict: 'contradicted',
      reason: `数値は${misattributed.primarySubject}のものとして出典にある（誤帰属）`,
      matchedEvidence: misattributed.text,
    };
  }
  return { verdict: 'insufficient', reason: '数値は抜粋にあるが、対象との結びつきを確認できない', matchedEvidence: matching[0]?.text };
}

const CATEGORY_TOKENS = ['湖', '川', '山', '島', '海', '湾', '県', '市', '塔', '橋'];

function verifyRankClaim(
  claim: ExtractedClaim,
  evidence: readonly EvidenceSentence[],
): { verdict: AtomicClaimVerdict; reason: string; matchedEvidence?: string } {
  const rank = claim.rank as number;
  const subject = claim.subject;
  const rankEvidence = evidence.filter((ev) => ev.ranks.includes(rank));
  // Rank 1 is also stated as a superlative （日本最大の湖）; a
  // list item "1. 琵琶湖" over superlative evidence is supported,
  // not dropped (external audit 2026-12-12: list started at 2).
  if (rank === 1 && subject && evidence.some((ev) =>
    ev.superlative
    && (ev.primarySubject === subject || ev.sourceTitle.includes(subject)
      || ev.text.includes(`${subject}は`) || ev.text.includes(`${subject}が`)))) {
    return { verdict: 'supported', reason: '最上級の証拠が1位を裏付ける' };
  }
  if (subject && rankEvidence.some((ev) =>
    ev.primarySubject === subject
    || ev.sourceTitle.includes(subject)
    // The rank sentence itself names the subject as its topic
    // （霞ヶ浦は日本第2位 inside another article, 2026-12-12).
    // Enumeration before 次いで （琵琶湖、霞ヶ浦に次いで3番目）
    // names the predecessors, not the holder.
    || (ev.text.includes(`${subject}は`) || ev.text.includes(`${subject}が`)))) {
    return { verdict: 'supported', reason: '順位と対象の組み合わせが出典にある', matchedEvidence: rankEvidence[0]?.text };
  }
  // Category scoping, mirroring the superlative check: rank
  // evidence from an unrelated domain （日本の市の人口順位）
  // must not contradict a lake ranking claim. Without scoping,
  // irrelevant initial sources converted escalatable claims into
  // contradicted ones and the gate abstained over garbage
  // (production lake ranking, 2026-12-12: contradicted 17).
  const category = CATEGORY_TOKENS.find((token) =>
    (subject?.endsWith(token) ?? false) || claim.sentence.includes(token));
  const holder = rankEvidence.find((ev) =>
    ev.primarySubject !== undefined
    && ev.primarySubject !== subject
    && (category === undefined || ev.text.includes(category) || ev.sourceTitle.includes(category)));
  if (holder) {
    return { verdict: 'contradicted', reason: `${rank}位は出典では${holder.primarySubject}`, matchedEvidence: holder.text };
  }
  if (subject) {
    const ownRank = evidence.find((ev) =>
      (ev.primarySubject === subject || ev.sourceTitle.includes(subject))
      && ev.ranks.length > 0
      && !ev.ranks.includes(rank));
    if (ownRank) {
      return { verdict: 'contradicted', reason: `${subject}の順位は出典では${ownRank.ranks.join('/')}位`, matchedEvidence: ownRank.text };
    }
  }
  if (rankEvidence.length > 0 && !subject) {
    return { verdict: 'insufficient', reason: '順位は抜粋にあるが、対象を特定できない', matchedEvidence: rankEvidence[0]?.text };
  }
  return { verdict: 'not_found', reason: '抜粋に順位の裏付けがない' };
}

function verifySuperlativeClaim(
  claim: ExtractedClaim,
  evidence: readonly EvidenceSentence[],
): { verdict: AtomicClaimVerdict; reason: string; matchedEvidence?: string } {
  const subject = claim.subject;
  const superlativeEvidence = evidence.filter((ev) => ev.superlative);
  if (subject && superlativeEvidence.some((ev) => subjectTiedToEvidence(subject, ev))) {
    return { verdict: 'supported', reason: '最上級と対象の組み合わせが出典にある' };
  }
  if (subject) {
    const category = CATEGORY_TOKENS.find((token) => claim.sentence.includes(token));
    const rival = superlativeEvidence.find((ev) =>
      ev.primarySubject !== undefined
      && ev.primarySubject !== subject
      && (category === undefined || ev.text.includes(category) || ev.sourceTitle.includes(category)));
    if (rival) {
      return { verdict: 'contradicted', reason: `最上級は出典では${rival.primarySubject}`, matchedEvidence: rival.text };
    }
  }
  return { verdict: 'insufficient', reason: '最上級の裏付けを出典で確認できない' };
}

// ---------------------------------------------------------------------------
// Internal contradictions (the answer against itself)
// ---------------------------------------------------------------------------

function detectContradictions(claims: readonly AtomicClaim[]): ClaimContradiction[] {
  const contradictions: ClaimContradiction[] = [];
  for (let i = 0; i < claims.length; i += 1) {
    for (let j = i + 1; j < claims.length; j += 1) {
      const a = claims[i] as AtomicClaim;
      const b = claims[j] as AtomicClaim;
      if (
        a.kind === 'numeral' && b.kind === 'numeral'
        && a.subject && a.subject === b.subject
        && a.dimension && a.dimension === b.dimension
        && a.value !== undefined && b.value !== undefined
      ) {
        const scale = Math.max(Math.abs(a.value), Math.abs(b.value), 1);
        if (Math.abs(a.value - b.value) / scale > 0.02) {
          contradictions.push({
            kind: 'same-subject-values',
            claims: [i, j],
            detail: `${a.subject}の${a.dimension}に複数の値（${a.raw} / ${b.raw}）`,
          });
        }
      }
      if (
        (a.kind === 'rank' || a.kind === 'superlative')
        && (b.kind === 'rank' || b.kind === 'superlative')
        && a.rank !== undefined && b.rank !== undefined
        && a.subject && b.subject
      ) {
        if (a.rank === b.rank && a.subject !== b.subject) {
          contradictions.push({
            kind: 'rank-duplication',
            claims: [i, j],
            detail: `${a.rank}位が${a.subject}と${b.subject}の両方に割り当てられている`,
          });
        } else if (a.subject === b.subject && a.rank !== b.rank) {
          contradictions.push({
            kind: 'subject-ranks',
            claims: [i, j],
            detail: `${a.subject}に複数の順位（${a.rank}位 / ${b.rank}位）`,
          });
        }
      }
    }
  }
  return contradictions;
}

/**
 * Verifies every atomic claim in a composed body against the
 * evidence sources. The sources list section is a bibliography
 * and is never verified.
 */
export function verifyAtomicClaims(
  body: string,
  sources: readonly ClaimEvidenceSource[],
  options?: ClaimVerificationOptions,
): ClaimVerificationResult {
  const evidence = evidenceSentences(sources);
  const titleSubjects = new Set(evidence.flatMap((ev) => ev.titleSubjects));
  const { conclusionText, supplementaryLines } = segmentComposedBody(body);
  const extracted: ExtractedClaim[] = [
    ...extractClaimsFromText(conclusionText, 'conclusion', undefined, titleSubjects),
    // Bullet markers are stripped before extraction so a claim's
    // sentence matches the disposition's sentence split exactly.
    ...supplementaryLines.flatMap((line, lineIndex) => {
      if (line.trim() === '') return [];
      const listMatch = /^\s*(\d{1,2})[.)]\s+/.exec(line);
      return extractClaimsFromText(
        line.replace(COMPOSED_BODY_BULLET_RE, ''),
        'supplementary',
        lineIndex,
        titleSubjects,
        listMatch ? Number(listMatch[1]) : undefined,
      );
    }),
  ];
  const seenClaims = new Set<string>();
  const deduped = extracted.filter((claim) => {
    const key = claim.kind === 'numeral'
      ? `n:${claim.subject ?? ''}:${claim.value}:${claim.dimension}`
      : `r:${claim.subject ?? ''}:${claim.rank}`;
    if (seenClaims.has(key)) return false;
    seenClaims.add(key);
    return true;
  });
  const claims: AtomicClaim[] = deduped.map((claim) => {
    const result = claim.kind === 'numeral'
      ? verifyNumeralClaim(claim, evidence, titleSubjects, options)
      : claim.kind === 'rank'
        ? verifyRankClaim(claim, evidence)
        : verifySuperlativeClaim(claim, evidence);
    const { numeral: _numeral, ...rest } = claim;
    return { ...rest, ...result };
  });
  return { claims, contradictions: detectContradictions(claims) };
}

/**
 * Conclusion numeral/rank claims whose verdict is a search
 * failure (insufficient / not_found): the escalation triggers.
 * Contradicted claims are not escalated — the evidence already
 * speaks; superlative claims are not escalated either (their
 * verification is deliberately conservative).
 */
export function conclusionClaimsNeedingEscalation(
  verification: ClaimVerificationResult,
): AtomicClaim[] {
  return verification.claims.filter((claim) =>
    claim.section === 'conclusion'
    && (claim.kind === 'numeral' || claim.kind === 'rank')
    && (claim.verdict === 'insufficient' || claim.verdict === 'not_found'));
}

const DIMENSION_ATTRIBUTE: Record<string, string> = {
  area: '面積', length: '高さ', mass: '重さ', money: '金額',
  people: '人口', percent: '割合', count: '数', time: '期間',
};
const TIME_SENSITIVE_DIMENSIONS = new Set(['people', 'money', 'percent', 'count']);

/**
 * The escalation query for one unverified conclusion claim.
 * Stage 2 targets the claim itself (subject + attribute, with a
 * freshness marker for time-sensitive quantities so the search
 * routes to current sources instead of the stable encyclopedia
 * rung); stage 3 goes primary-source oriented （統計/公式）.
 * Deterministic; the caller caps stages and dedupes queries.
 */
// Instruction wording is not search content: a goal like
// 「日本の人口を調べて、出典付きで答えてください」sent verbatim
// as the escalation query returned population-migration and
// city pages instead of the census figure (production
// re-measure 2026-12-13). Strip instruction clauses wherever
// they sit, not only at the end.
export function stripGoalInstructionWording(goal: string): string {
  return goal
    .replace(/[、,]?\s*(?:出典|引用|根拠)(?:付き|つき)?で(?:答えて|回答して|教えて)(?:ください)?/gu, '')
    .replace(/[、,]?\s*(?:を)?(?:調べて|教えて|答えて|回答して|知りたい)(?:ください)?/gu, '')
    .replace(/(?:について)?[。.？?]*$/u, '')
    .trim();
}

export function buildEscalationQuery(
  claim: AtomicClaim,
  goal: string,
  stage: 2 | 3,
  now: Date = new Date(),
): string {
  const subject = claim.subject ?? stripGoalInstructionWording(goal);
  const attribute = claim.predicate
    ?? (claim.dimension ? DIMENSION_ATTRIBUTE[claim.dimension] : undefined)
    ?? (claim.kind === 'rank' ? '順位' : '');
  const base = [subject, attribute].filter(Boolean).join(' ');
  const timeSensitive = claim.dimension !== undefined && TIME_SENSITIVE_DIMENSIONS.has(claim.dimension);
  if (stage === 2) {
    if (!timeSensitive) return base;
    // Query normalization (Gemini P1): a right-now question
    // injects the current year and the estimate class, which
    // routes to the newest official estimate instead of a past
    // census preliminary.
    return ASKS_CURRENT_RE.test(goal)
      ? `${base} ${now.getFullYear()}年 推計`
      : claim.dimension === 'people' ? `${base} 確定値` : `${base} 最新`;
  }
  return timeSensitive ? `${base} 統計` : `${base} 公式`;
}

// ---------------------------------------------------------------------------
// Goal requirements and answer coverage (AUD-02/03)
// ---------------------------------------------------------------------------

export interface GoalRequirements {
  asksRank: boolean;
  asksValue: boolean;
  asksCurrent: boolean;
}

const ASKS_RANK_RE = /順位|何位|ランキング|大きい順|小さい順|高い順|低い順|順に|ベスト|トップ/;
const ASKS_VALUE_RE = /どのくらい|どれくらい|いくら|何人|何円|何メートル|何キロ|面積|人口|高さ|標高|長さ|距離|重さ|料金|価格|割合|何歳|何年/;

/** What the goal deterministically asks the answer to contain. */
export function goalRequirements(goal: string): GoalRequirements {
  return {
    asksRank: ASKS_RANK_RE.test(goal),
    asksValue: ASKS_VALUE_RE.test(goal),
    asksCurrent: ASKS_CURRENT_RE.test(goal),
  };
}

export interface AnswerCoverage {
  requirements: GoalRequirements;
  hasSupportedRank: boolean;
  hasSupportedValue: boolean;
  /** Requirement kinds the answer does not cover with supported claims. */
  missing: ('rank' | 'value')[];
}

/**
 * Whether the composed answer actually covers what the goal
 * asked for, with supported claims. An abstention-shaped body
 * over irrelevant sources carries no claims at all — under the
 * claim-only escalation trigger that looked like a pass and the
 * search never retried (production lake ranking, 2026-12-11:
 * one irrelevant source, honest-sounding abstention, no
 * escalation). Coverage is the missing trigger (AUD-02/03).
 */
export function answerCoverage(
  verification: ClaimVerificationResult,
  goal: string,
): AnswerCoverage {
  const requirements = goalRequirements(goal);
  const supportedRankSubjects = new Set(verification.claims
    .filter((claim) =>
      (claim.kind === 'rank' || claim.kind === 'superlative')
      && claim.verdict === 'supported'
      && claim.subject !== undefined)
    .map((claim) => claim.subject as string));
  const supportedRanks = new Set(verification.claims
    .filter((claim) =>
      (claim.kind === 'rank' || claim.kind === 'superlative')
      && claim.verdict === 'supported'
      && claim.rank !== undefined)
    .map((claim) => claim.rank as number));
  // Continuity: supported ranks {1, 3} still leave 2nd place to
  // model memory (production lake ranking, 2026-12-12).
  const maxSupportedRank = supportedRanks.size > 0 ? Math.max(...supportedRanks) : 0;
  const rankContinuous = maxSupportedRank >= 2
    && Array.from({ length: maxSupportedRank }, (_, i) => i + 1)
      .every((rank) => supportedRanks.has(rank));
  const hasSupportedRank = supportedRankSubjects.size >= 2 && rankContinuous;
  const hasSupportedValue = verification.claims.some((claim) =>
    claim.kind === 'numeral' && claim.verdict === 'supported');
  const missing: ('rank' | 'value')[] = [];
  if (requirements.asksRank && !hasSupportedRank) missing.push('rank');
  if (requirements.asksValue && !hasSupportedValue) missing.push('value');
  return { requirements, hasSupportedRank, hasSupportedValue, missing };
}

export interface SufficiencySource {
  title: string;
  url?: string;
  excerpt?: string;
}

export type SufficiencyGap = 'core-word' | 'count' | 'domain-trust';

const OFFICIAL_DOMAIN_RE = /(?:^|\.)(?:go\.jp|e-stat\.go\.jp|gsi\.go\.jp|stat\.go\.jp)$/;
const OFFICIAL_GOAL_RE = /人口|統計|国勢調査|制度|年金|税|料金|手続き|申請|法律|条例/;

/**
 * The semantic consistency gate over the evidence set itself
 * (Gemini P2 / AUD-01): core-word match, source count, and
 * domain trustworthiness. (The fourth condition, time basis,
 * is checked per claim in supportedPresentationCheck.) Any
 * gap means the evidence cannot carry the answer yet, and the
 * caller re-searches instead of abstaining. Deterministic.
 */
export function evidenceSufficiency(
  goal: string,
  sources: readonly SufficiencySource[],
): SufficiencyGap[] {
  const gaps: SufficiencyGap[] = [];
  const requirements = goalRequirements(goal);
  const coreTokens = subjectTokens(goal)
    .map((token) => token.text)
    .filter((token) => !/順位|教えて|調べて|ください/.test(token));
  // Single-kanji category nouns （湖・川・山…) never tokenize,
  // yet they are the core word a ranking goal turns on: the
  // lake-ranking artifact （日本の市の人口順位） shares 日本 and
  // 順位 with the goal and still says nothing about lakes.
  const categoryTokens = ['湖', '川', '山', '島', '海', '湾', '県', '市']
    .filter((token) => goal.includes(token));
  const evidenceText = sources.map((source) => `${source.title} ${source.excerpt ?? ''}`).join('\n');
  const coreMissing = (coreTokens.length > 0
    && !coreTokens.some((token) => evidenceText.includes(token)))
    || categoryTokens.some((token) => !evidenceText.includes(token));
  if (coreMissing) gaps.push('core-word');
  const neededCount = requirements.asksRank ? 3 : 2;
  if (sources.length < neededCount) gaps.push('count');
  if (OFFICIAL_GOAL_RE.test(goal)) {
    const hasOfficial = sources.some((source) => {
      if (!source.url) return false;
      try {
        return OFFICIAL_DOMAIN_RE.test(new URL(source.url).hostname);
      } catch {
        return false;
      }
    });
    if (!hasOfficial) gaps.push('domain-trust');
    // Preliminary-only evidence (external re-audit 2026-12-13):
    // the census preliminary figure was exact, but the final
    // figure had been published months earlier and the answer
    // never looked for it. 速報 in the evidence without a
    // statistics-bureau source is a trust gap that escalates.
    const hasStatisticsBureau = sources.some((source) => {
      if (!source.url) return false;
      try {
        const host = new URL(source.url).hostname;
        return host === 'stat.go.jp' || host.endsWith('.stat.go.jp') || host === 'e-stat.go.jp';
      } catch {
        return false;
      }
    });
    if (!hasStatisticsBureau && /速報/.test(evidenceText) && !gaps.includes('domain-trust')) {
      gaps.push('domain-trust');
    }
  }
  return gaps;
}

const CATEGORY_ATTRIBUTE: Record<string, string> = {
  湖: '面積', 川: '長さ', 山: '高さ', 島: '面積', 海: '面積', 県: '面積', 市: '人口',
};

/**
 * The escalation query when no single claim can be targeted —
 * the evidence itself was irrelevant or the composition
 * abstained. Ranking goals are reformulated into the
 * superlative shape the search layer actually routes well
 * （一番大きい湖）, then into a list shape; other goals fall
 * back to their content keywords. Deterministic.
 */
export function buildGoalReformulationQuery(goal: string, stage: 2 | 3): string {
  const requirements = goalRequirements(goal);
  const category = Object.keys(CATEGORY_ATTRIBUTE).find((token) => goal.includes(token));
  const attribute = PREDICATE_WORDS.find((word) => goal.includes(word))
    ?? (category ? CATEGORY_ATTRIBUTE[category] : undefined);
  if (requirements.asksRank && category) {
    const superlativeWord = category === '川' ? '長い' : category === '山' ? '高い' : '大きい';
    return stage === 2
      ? `日本で一番${superlativeWord}${category}はどこですか`
      : `日本で最も${superlativeWord}${category}はどこですか`;
  }
  const keywords = stripGoalInstructionWording(goal)
    .replace(/順位|ランキング/g, '')
    .trim();
  return stage === 2 ? keywords : `${keywords} ${attribute ?? '一覧'}`.trim();
}

/**
 * Evidence-driven entity escalation: ranking evidence often names
 * the missing entity without carrying its value （サロマ湖 excerpt:
 * 「琵琶湖、霞ヶ浦に次いで日本で3番目」— 霞ヶ浦 is 2nd but no
 * source states its area). Ordinal queries return garbage from
 * the search layer (measured 2026-12-12), so the follow-up query
 * targets the named entity directly. Deterministic: first
 * category entity mentioned in a rank/superlative evidence
 * sentence that no source title already covers.
 */
export function buildEntityEscalationQuery(
  goal: string,
  sources: readonly SufficiencySource[],
): string | undefined {
  const category = ['湖', '川', '山', '島', '海', '湾', '県', '市']
    .find((token) => goal.includes(token));
  if (!category) return undefined;
  const attribute = PREDICATE_WORDS.find((word) => goal.includes(word))
    ?? CATEGORY_ATTRIBUTE[category];
  const covered = new Set(sources.flatMap((source) =>
    subjectTokens(source.title).map((token) => token.text)));
  for (const source of sources) {
    const sentences = (source.excerpt ?? '').split(/(?<=[。！？])/);
    for (const sentence of sentences) {
      if (!RANK_RE.test(sentence) && !SUPERLATIVE_RE.test(sentence)) continue;
      RANK_RE.lastIndex = 0;
      const suffixes = category === '湖'
        ? ['湖', '浦', '潟', '沼', '池']
        : [category];
      for (const token of subjectTokens(sentence)) {
        // 霞ヶ浦 ends in 浦, not 湖: category-compatible entity
        // suffixes are the signal, not the exact kanji — and not
        // any specific entity （滋賀県 must not win).
        if (suffixes.some((suffix) => token.text.endsWith(suffix))
          && !covered.has(token.text)) {
          return attribute ? `${token.text} ${attribute}` : token.text;
        }
      }
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Disposition
// ---------------------------------------------------------------------------

export interface ClaimGateApplication {
  outcome: 'pass' | 'partial' | 'abstain';
  body: string;
  summary: AgentNumericGateSummary;
  verification: ClaimVerificationResult;
}

const VERDICT_RANK: Record<AtomicClaimVerdict, number> = {
  supported: 0, insufficient: 1, not_found: 2, contradicted: 3,
};

/**
 * Applies claim verdicts to the composed body with the numeric
 * gate's disposition discipline, extended to attribution:
 * contradicted / insufficient / not-found numeral and rank
 * claims are replaced in the conclusion and dropped (sentence
 * level) in the supplementary part; contradiction losers are
 * treated the same even when their own verdict was supported;
 * a majority-bad composition (≥3 numeral/rank claims, at least
 * half bad) is withheld whole. Superlative claims never mangle
 * the conclusion text: a contradicted supplementary sentence is
 * dropped, a contradicted conclusion superlative is recorded
 * and noted, not rewritten.
 */
export function applyClaimGateToComposedBody(
  body: string,
  sources: readonly ClaimEvidenceSource[],
  options?: ClaimVerificationOptions,
): ClaimGateApplication {
  const verification = verifyAtomicClaims(body, sources, options);
  const { claims, contradictions } = verification;
  const titleSubjects = new Set(
    sources.flatMap((source) => subjectTokens(source.title).map((t) => t.text)),
  );
  const bad = new Set<number>();
  claims.forEach((claim, index) => {
    if (claim.kind !== 'superlative' && claim.verdict !== 'supported') bad.add(index);
    // A contradicted supplementary superlative is dropped only
    // when its subject is a known entity (evidence title):
    // qualitative restatements whose subject extraction lands on
    // a stray noun （滋賀県にあり、日本最大の…) must not be
    // false-dropped — a gate that eats true sentences gets
    // switched off.
    if (
      claim.kind === 'superlative'
      && claim.verdict === 'contradicted'
      && claim.section === 'supplementary'
      && claim.subject !== undefined
      && titleSubjects.has(claim.subject)
    ) {
      bad.add(index);
    }
  });
  for (const contradiction of contradictions) {
    const [i, j] = contradiction.claims;
    const a = claims[i] as AtomicClaim;
    const b = claims[j] as AtomicClaim;
    // The worse verdict loses; on a tie the later claim loses
    // (the opening statement stands over a later restatement).
    const loser = VERDICT_RANK[a.verdict] > VERDICT_RANK[b.verdict] ? i : j;
    if ((claims[loser] as AtomicClaim).kind !== 'superlative') bad.add(loser);
  }
  const counted = claims.filter((claim) => claim.kind !== 'superlative');
  const countedBad = counted.filter((claim) => bad.has(claims.indexOf(claim)));
  const summary: AgentNumericGateSummary = {
    outcome: 'pass',
    factClaims: counted.length,
    supported: counted.filter((claim) => claim.verdict === 'supported').length,
    unsupported: countedBad.length,
    replacedInConclusion: 0,
    droppedSentences: 0,
    unsupportedRaws: countedBad.map((claim) => claim.raw),
    contradicted: counted.filter((claim) => claim.verdict === 'contradicted').length,
    insufficient: counted.filter((claim) => claim.verdict === 'insufficient').length,
    notFound: counted.filter((claim) => claim.verdict === 'not_found').length,
    contradictions: contradictions.length,
  };
  const conclusionSuperlativeContradicted = claims.some((claim) =>
    claim.kind === 'superlative' && claim.section === 'conclusion' && claim.verdict === 'contradicted');
  const coverageMissing = options?.goal
    ? answerCoverage(verification, options.goal).missing
    : [];
  if (bad.size === 0 && !conclusionSuperlativeContradicted && coverageMissing.length === 0) {
    return { outcome: 'pass', body, summary, verification };
  }
  if (counted.length >= 3 && countedBad.length * 2 >= counted.length) {
    // A fully supported conclusion is delivered as partial
    // (bad supplementary sentences dropped below) instead of
    // withholding the whole answer for supplementary noise.
    const conclusionCounted = counted.filter((claim) => claim.section === 'conclusion');
    const conclusionAllSupported = conclusionCounted.length > 0
      && conclusionCounted.every((claim) => !bad.has(claims.indexOf(claim)));
    if (!conclusionAllSupported) {
      summary.outcome = 'abstain';
      return { outcome: 'abstain', body, summary, verification };
    }
  }

  const { conclusionText, supplementaryLines, sourcesLines } = segmentComposedBody(body);
  let gatedConclusion = conclusionText;
  const conclusionBad = claims
    .map((claim, index) => ({ claim, index }))
    .filter(({ claim, index }) => claim.section === 'conclusion' && bad.has(index))
    .sort((a, b) => b.claim.index - a.claim.index);
  if (conclusionBad.length > 0) {
    gatedConclusion = normalizeNumericText(conclusionText);
    for (const { claim } of conclusionBad) {
      gatedConclusion = gatedConclusion.slice(0, claim.index)
        + UNCONFIRMED_NUMERAL_TEXT
        + gatedConclusion.slice(claim.index + claim.spanLength);
      summary.replacedInConclusion += 1;
    }
  }

  const badSentencesByLine = new Map<number, Set<string>>();
  claims.forEach((claim, index) => {
    if (claim.section !== 'supplementary' || claim.lineIndex === undefined || !bad.has(index)) return;
    const set = badSentencesByLine.get(claim.lineIndex) ?? new Set<string>();
    set.add(claim.sentence);
    badSentencesByLine.set(claim.lineIndex, set);
  });
  const keptLines: string[] = [];
  supplementaryLines.forEach((line, lineIndex) => {
    const badSentences = badSentencesByLine.get(lineIndex);
    if (!badSentences || line.trim() === '') {
      keptLines.push(line);
      return;
    }
    const bullet = COMPOSED_BODY_BULLET_RE.exec(line);
    const marker = bullet ? bullet[0] : '';
    const content = normalizeNumericText(line.slice(marker.length));
    const sentences = content.split(/(?<=[。！？])/).filter((s) => s.trim() !== '');
    const keptSentences = sentences.filter((sentence) => {
      const isBad = badSentences.has(sentence);
      if (isBad) summary.droppedSentences += 1;
      return !isBad;
    });
    const keptContent = keptSentences.join('').trim();
    // Marker-only remainder (either marker shape) carries no claim.
    if (isCitationMarkerOnly(keptContent)) return;
    keptLines.push(marker + keptContent);
  });

  const gatedParts = [gatedConclusion, ...keptLines];
  if (summary.droppedSentences > 0) gatedParts.push('', DROPPED_SENTENCES_NOTE);
  if (conclusionSuperlativeContradicted) {
    gatedParts.push('', '※結論の最上級の表現は、出典で確認できませんでした。');
  }
  if (coverageMissing.length > 0) {
    const labels = coverageMissing.map((kind) => (kind === 'rank' ? '順位' : '数値')).join('・');
    gatedParts.push('', `※依頼された${labels}の裏付けは、出典で確認できませんでした。`);
  }
  const gatedBody = [...gatedParts, ...sourcesLines]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  summary.outcome = 'partial';
  return { outcome: 'partial', body: gatedBody, summary, verification };
}

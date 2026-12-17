/**
 * Claim ledger + numeric gate for composed research answers
 * (SOLA cooperation material 2026-12-11, implemented after the
 * 2026-12-10 production re-measure in which the synthesis model
 * invented a lake area — 約4,898 km² — that no excerpt contained,
 * while the population figure it produced from memory happened to
 * be right: the composition step was systematically ungrounded for
 * numerals, and correctness depended on the model's memory).
 *
 * The gate proves only that a numeral EXISTS in the evidence
 * excerpts — never that it is correct, correctly attributed, or
 * current. Attribution errors, definition swaps, polarity
 * inversions (the capital "defined as Tokyo" case) and stale
 * figures pass it; those remain the business of external audit and
 * production re-measurement. A correct numeral that is absent from
 * the excerpts (a memory answer) is stopped too — that is the
 * specification, not a defect: numerals the evidence cannot vouch
 * for are not presented as facts.
 *
 * The extractor is shared between the answer side and the evidence
 * side, so notation variants (full-width digits, commas, kanji
 * numerals, 万・億・兆 sections, unit conversions) are handled
 * identically on both sides. Tolerance comes from the claim's own
 * significant digits (half of the last place, relaxed one digit
 * for approximations), never a fixed relative error: a fixed band
 * would pass near-miss fabrications and mishandle honest rounding.
 *
 * This module is a standalone part so the document synthesis path
 * (audit-3 stage 3) and the model-path exit check (§110) can reuse
 * the same extractor and verifier.
 */

import { isCitationMarkerOnly } from './agentCitationMarkers.js';

export type NumericClaimKind = 'fact' | 'date' | 'rank' | 'structural';

export interface NumericClaim {
  /** The numeral as written, including approximation markers. */
  raw: string;
  /** Value converted to the dimension's base unit (range: lower). */
  value: number;
  /** Upper bound for range expressions. */
  valueHigh?: number;
  /** Normalized unit ('' when unitless). */
  unit: string;
  /** area/length/mass/money/people/percent/time/count/'' */
  dimension: string;
  /** 約・およそ・ほど and friends. */
  approx: boolean;
  /** Significant digits, for the rounding tolerance. */
  sigDigits: number;
  kind: NumericClaimKind;
  /** Offset in the normalized text the claim was extracted from. */
  index: number;
  /** Length of the full regex match in the normalized text. */
  spanLength: number;
}

export type NumericClaimVerdict = 'supported' | 'derived' | 'exempt' | 'unsupported';

export interface NumericClaimResult {
  claim: NumericClaim;
  verdict: NumericClaimVerdict;
  /** The evidence (or derived-value) raw text that matched. */
  matchedRaw?: string;
  reason: string;
}

// Unit -> [dimension, multiplier to the base unit]. Closed per
// dimension: a new unit always carries its dimension and factor.
// Currency conversion is deliberately absent (it needs an external
// rate); 年率⇔月率 and similar are calculations, not conversions,
// and belong to derived values.
const UNITS: Record<string, [string, number]> = {
  'km²': ['area', 1], 'km2': ['area', 1], '平方キロメートル': ['area', 1], '㎢': ['area', 1],
  'ha': ['area', 0.01], 'ヘクタール': ['area', 0.01], 'm²': ['area', 1e-6], '㎡': ['area', 1e-6], '平方メートル': ['area', 1e-6],
  'km': ['length', 1000], 'キロメートル': ['length', 1000], 'm': ['length', 1], 'メートル': ['length', 1],
  'cm': ['length', 0.01], 'センチメートル': ['length', 0.01], 'mm': ['length', 0.001],
  't': ['mass', 1000], 'トン': ['mass', 1000], 'kg': ['mass', 1], 'キログラム': ['mass', 1], 'g': ['mass', 0.001], 'グラム': ['mass', 0.001],
  '円': ['money', 1], '万円': ['money', 1e4], '億円': ['money', 1e8], '兆円': ['money', 1e12],
  '人': ['people', 1], '万人': ['people', 1e4], '名': ['people', 1],
  '%': ['percent', 1], 'パーセント': ['percent', 1], '割': ['percent', 10],
  '年': ['time', 365.25], 'か月': ['time', 30.44], 'ヶ月': ['time', 30.44], '月': ['time', 30.44],
  '日': ['time', 1], '時間': ['time', 1 / 24], '分': ['time', 1 / 1440], '秒': ['time', 1 / 86400],
  '件': ['count', 1], '個': ['count', 1], '頭': ['count', 1], '台': ['count', 1], '社': ['count', 1],
  '事業所': ['count', 1], '店舗': ['count', 1], '世帯': ['count', 1], '戸': ['count', 1],
};
const UNIT_RE = Object.keys(UNITS).sort((a, b) => b.length - a.length)
  .map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

const KANJI_DIGIT: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function parseKanji(s: string): number | null {
  // Positional kanji numerals (六百七十 / 一万二千三百 / 三億),
  // including 万・億・兆 sections.
  let total = 0;
  let section = 0;
  let num = 0;
  let seen = false;
  const small: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  const big: Record<string, number> = { 万: 1e4, 億: 1e8, 兆: 1e12 };
  for (const ch of s) {
    if (ch in KANJI_DIGIT) { num = KANJI_DIGIT[ch] as number; seen = true; }
    else if (ch in small) { section += (num || 1) * (small[ch] as number); num = 0; seen = true; }
    else if (ch in big) { total += (section + num || 1) * (big[ch] as number); section = 0; num = 0; seen = true; }
    else return null;
  }
  return seen ? total + section + num : null;
}

/**
 * The text normalization the extractor applies before matching
 * (full-width digits, commas, percent, area-unit spellings).
 * Claim offsets are into this normalized form; exported so the
 * claim verification layer replaces spans in the same text the
 * offsets were measured on.
 */
export function normalizeNumericText(t: string): string {
  return t
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/，/g, ',').replace(/．/g, '.').replace(/％/g, '%')
    // Thin-space thousands separators (3 776 m, model output
    // 2026-12-12) fragment the numeral; join digit groups.
    .replace(/(\d)[\u2009\u202f\u00a0](\d)/g, '$1$2')
    .replace(/(\d)[\u2009\u202f\u00a0](\d)/g, '$1$2')
    .replace(/平方キロメートル/g, 'km²').replace(/平方メートル/g, 'm²');
}

const NUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const KANJI = String.raw`[〇零一二三四五六七八九十百千万億兆]+`;
// Compound section notation (1億2304万9524人 / 1兆1,940億円): Arabic
// groups joined by strictly descending 兆>億>万 sections, with an
// optional trailing bare group. Japanese statistics are written
// this way; a single-group extractor fragments the value into
// pieces that then fail to match the same figure written
// differently on the other side.
const COMPOUND = String.raw`(?:${NUM}\s*兆\s*(?:${NUM}\s*億\s*)?(?:${NUM}\s*万\s*)?(?:${NUM}\s*千\s*)?(?:${NUM})?|${NUM}\s*億\s*(?:${NUM}\s*万\s*)?(?:${NUM}\s*千\s*)?(?:${NUM})?|${NUM}\s*万\s*(?:${NUM}\s*千\s*)?(?:${NUM})?|${NUM}\s*千\s*(?:${NUM})?)`;
const CLAIM_RE = new RegExp(
  String.raw`(約|およそ|ほぼ)?\s*(${COMPOUND}|${NUM}|${KANJI})\s*(${UNIT_RE})?` +
  String.raw`(?:\s*[〜~～\-–—]\s*(${COMPOUND}|${NUM}|${KANJI})\s*(${UNIT_RE})?)?` +
  String.raw`\s*(ほど|程度|くらい|ぐらい|前後|以上|以下|未満|超)?`,
  'g',
);

const SCALE_MUL: Record<string, number> = { 千: 1e3, 万: 1e4, 億: 1e8, 兆: 1e12 };

function toValue(token: string): { value: number; sig: number; scaled: boolean } | null {
  const trimmed = token.replace(/\s+/g, '');
  if (/^[〇零一二三四五六七八九十百千万億兆]+$/.test(trimmed)) {
    const v = parseKanji(trimmed);
    if (v === null) return null;
    return {
      value: v,
      sig: Math.max(1, String(Math.round(v)).replace(/0+$/, '').length),
      scaled: /[万億兆]/.test(trimmed),
    };
  }
  // Arabic, possibly compound: sum each (number × section) group.
  let value = 0;
  let digits = '';
  let scaled = false;
  let rest = trimmed;
  const groupRe = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?([千万億兆])?/;
  while (rest.length > 0) {
    const m = groupRe.exec(rest);
    if (!m) return null;
    const numText = (m[0] as string).replace(/[千万億兆]$/, '');
    const n = Number(numText.replace(/,/g, ''));
    if (!Number.isFinite(n)) return null;
    const scale = m[2];
    value += n * (scale ? (SCALE_MUL[scale] as number) : 1);
    if (scale) scaled = true;
    digits += numText.replace(/[,.]/g, '');
    rest = rest.slice((m[0] as string).length);
  }
  const sig = digits.replace(/^0+/, '').replace(/0+$/, '').length || 1;
  return { value, sig, scaled };
}

export function extractNumericClaims(text: string): NumericClaim[] {
  const t = normalizeNumericText(text);
  const claims: NumericClaim[] = [];
  for (const m of t.matchAll(CLAIM_RE)) {
    const [raw, approxPre, numStr, unit, num2, unit2, approxPost] = m as unknown as [
      string, string | undefined, string, string | undefined,
      string | undefined, string | undefined, string | undefined,
    ];
    const idx = m.index ?? 0;
    const before = t.slice(Math.max(0, idx - 6), idx);
    const parsed = toValue(numStr);
    if (!parsed) continue;
    const u = unit ?? unit2 ?? '';
    // Rank / section / enumeration numerals are structural, not
    // factual claims; they are recorded as exempt, never stopped.
    let kind: NumericClaimKind = 'fact';
    if (/第$/.test(before.trimEnd()) || /^(節|章|条|項|号|位|番|回|つ|人目)/.test(t.slice(idx + raw.length, idx + raw.length + 3))) kind = 'structural';
    if (u === '位' || /第\s*$/.test(before)) kind = 'rank';
    // Dates: a year alone (western or era) and month/day inside a
    // date context are recorded separately from fact numerals.
    const isYear = u === '年' && parsed.value >= 1000 && parsed.value <= 2100 && !parsed.scaled;
    const isEraYear = /(令和|平成|昭和|大正|明治)\s*$/.test(before) && u === '年';
    if (isYear || isEraYear) kind = 'date';
    if ((u === '月' || u === '日') && /\d{4}年|年\d{1,2}月/.test(t.slice(Math.max(0, idx - 10), idx + raw.length))) kind = 'date';
    if (!u && !parsed.scaled && !num2 && Number.isInteger(parsed.value) && parsed.value <= 31 && kind === 'fact') {
      // A small unitless integer is enumeration/ordering wording,
      // not a claim (this also keeps citation markers like [1]
      // out of the ledger).
      continue;
    }
    if (!u && !parsed.scaled && kind === 'fact' && !approxPre) continue; // bare unitless numbers are not gated
    const [dimension, mul] = u ? (UNITS[u] as [string, number]) : ['', 1];
    const claim: NumericClaim = {
      raw: raw.trim(),
      value: parsed.value * mul,
      unit: u,
      dimension,
      approx: Boolean(approxPre || approxPost),
      sigDigits: parsed.sig,
      kind,
      index: idx,
      spanLength: raw.length,
    };
    if (num2) {
      const p2 = toValue(num2);
      if (p2) claim.valueHigh = p2.value * (unit2 ? (UNITS[unit2] as [string, number])[1] : mul);
    }
    claims.push(claim);
  }
  return claims;
}

// Rounding tolerance: half of the claim's last significant place;
// approximations relax one digit.
function tolerance(c: NumericClaim): number {
  const v = Math.abs(c.value);
  if (v === 0) return 0;
  const lastPlace = Math.pow(10, Math.floor(Math.log10(v)) - c.sigDigits + 1);
  return (c.approx ? lastPlace : lastPlace / 2) + v * 1e-9;
}

/**
 * Whether two extracted numerals denote the same quantity: same
 * dimension, values within the combined rounding tolerance
 * (range-aware). Exported for the atomic claim verification layer,
 * which matches numerals inside their evidence sentences.
 */
export function numericClaimMatches(claim: NumericClaim, ev: NumericClaim): boolean {
  if (claim.dimension !== ev.dimension) return false;
  const tol = tolerance(claim) + tolerance(ev);
  if (claim.valueHigh !== undefined) {
    const lo = Math.min(claim.value, claim.valueHigh) - tol;
    const hi = Math.max(claim.value, claim.valueHigh) + tol;
    return ev.value >= lo && ev.value <= hi;
  }
  if (ev.valueHigh !== undefined) {
    const lo = Math.min(ev.value, ev.valueHigh) - tol;
    const hi = Math.max(ev.value, ev.valueHigh) + tol;
    return claim.value >= lo && claim.value <= hi;
  }
  return Math.abs(claim.value - ev.value) <= tol;
}

export interface DerivedNumericValue {
  value: number;
  unit: string;
  label: string;
}

/**
 * Verifies every numeral in `answer` against the evidence texts
 * (and any machine-derived values). Derived values are accepted
 * only from the caller's calculation ledger — a numeral the model
 * merely claims to have calculated is unsupported, because
 * exempting self-declared calculations would reopen the
 * fabrication path ("計算すると約4,898 km²").
 */
export function verifyNumericClaims(
  answer: string,
  evidenceTexts: readonly string[],
  derivedValues: readonly DerivedNumericValue[] = [],
): NumericClaimResult[] {
  const evidence = evidenceTexts.flatMap((text) => extractNumericClaims(text)).filter((c) => c.kind === 'fact');
  const derived: NumericClaim[] = derivedValues.map((d, i) => {
    const [dimension, mul] = UNITS[d.unit] ?? ['', 1];
    return {
      raw: d.label,
      value: d.value * mul,
      unit: d.unit,
      dimension,
      approx: false,
      sigDigits: 15,
      kind: 'fact' as NumericClaimKind,
      index: -1 - i,
      spanLength: 0,
    };
  });
  return extractNumericClaims(answer).map((claim) => {
    if (claim.kind !== 'fact') {
      return { claim, verdict: 'exempt' as NumericClaimVerdict, reason: `${claim.kind}（照合対象外）` };
    }
    const hit = evidence.find((ev) => numericClaimMatches(claim, ev));
    if (hit) {
      return { claim, verdict: 'supported' as NumericClaimVerdict, matchedRaw: hit.raw, reason: '抜粋中の数値と一致（換算・丸め許容内）' };
    }
    const dHit = derived.find((ev) => numericClaimMatches(claim, ev));
    if (dHit) {
      return { claim, verdict: 'derived' as NumericClaimVerdict, matchedRaw: dHit.raw, reason: '計算で導出した値と一致' };
    }
    return { claim, verdict: 'unsupported' as NumericClaimVerdict, reason: '抜粋・導出値のいずれにも一致する数値がない' };
  });
}

/**
 * Compact, persistable summary of one gate application. The
 * claim-verification fields (atomic claim verification +
 * search escalation, 2026-12-11) are optional so summaries
 * recorded before they existed still normalize; `unsupported`
 * remains the total of contradicted + insufficient + notFound
 * for continuity with the numeric-gate-only records.
 */
export interface AgentNumericGateSummary {
  outcome: 'pass' | 'partial' | 'abstain';
  factClaims: number;
  supported: number;
  unsupported: number;
  replacedInConclusion: number;
  droppedSentences: number;
  /** Raw texts of the unsupported numerals (capped by the caller). */
  unsupportedRaws: string[];
  /** Claims the evidence positively contradicts (misattribution, rank, as-of). */
  contradicted?: number;
  /** Claims whose numeral exists but whose subject tie is undeterminable. */
  insufficient?: number;
  /** Claims with no matching numeral/rank in the evidence at all. */
  notFound?: number;
  /** Internal contradictions detected inside the answer itself. */
  contradictions?: number;
  /** Search stages used, including the original research step (1–3). */
  escalationStages?: number;
  /** Model calls the composition consumed (initial + recomposition). */
  modelCalls?: number;
  /** Escalation queries actually sent (observability: which
   * generated_search_queries the production path used). */
  escalationQueries?: string[];
  /** Semantic-gate gaps over the final evidence set
   * (core-word / count / domain-trust); empty when sufficient. */
  sufficiencyGaps?: string[];
}

export interface NumericGateApplication {
  outcome: 'pass' | 'partial' | 'abstain';
  /** The body to present; on abstain this is the untouched input. */
  body: string;
  summary: AgentNumericGateSummary;
  /** The full claim ledger (conclusion and supplementary). */
  ledger: NumericClaimResult[];
}

const SOURCES_HEADING_RE = /^\s*(?:#{1,6}\s*)?(?:\*\*)?出典(?:\*\*)?\s*[:：]?\s*$/;
export const COMPOSED_BODY_BULLET_RE = /^\s*(?:[-・*]|\d+[.)])\s+/;
export const UNCONFIRMED_NUMERAL_TEXT = '（出典で確認できませんでした）';
export const DROPPED_SENTENCES_NOTE = '※出典で確認できなかった数値を含む文は、表示していません。';

export interface ComposedBodySegments {
  /** The leading paragraph: the direct answer. */
  conclusionText: string;
  /** Lines after the conclusion, before the sources list. */
  supplementaryLines: string[];
  /** The sources list lines (bibliography, never gated). */
  sourcesLines: string[];
}

/**
 * Splits a composed answer body into conclusion / supplementary /
 * sources list (the composition instruction's shape: conclusion
 * first, key-point bullets, then 出典）. Shared by the numeric
 * gate and the atomic claim verification layer so both dispose of
 * the same segments.
 */
export function segmentComposedBody(body: string): ComposedBodySegments {
  const lines = body.split('\n');
  const sourcesStart = lines.findIndex((line) => SOURCES_HEADING_RE.test(line));
  const gatedLines = sourcesStart >= 0 ? lines.slice(0, sourcesStart) : lines;
  const sourcesLines = sourcesStart >= 0 ? lines.slice(sourcesStart) : [];
  let conclusionEnd = 0;
  while (conclusionEnd < gatedLines.length) {
    const line = gatedLines[conclusionEnd] as string;
    if (line.trim() === '' || COMPOSED_BODY_BULLET_RE.test(line)) break;
    conclusionEnd += 1;
  }
  if (conclusionEnd === 0) {
    // No leading paragraph (the body opens with bullets): treat the
    // first non-empty line as the conclusion so its numerals are
    // replaced rather than dropped with the whole answer.
    const first = gatedLines.findIndex((line) => line.trim() !== '');
    conclusionEnd = first >= 0 ? first + 1 : 0;
  }
  return {
    conclusionText: gatedLines.slice(0, conclusionEnd).join('\n'),
    supplementaryLines: gatedLines.slice(conclusionEnd),
    sourcesLines,
  };
}

/**
 * Applies the gate to a composed answer body (conclusion first,
 * then key-point bullets, then a sources list — the composition
 * instruction's shape):
 *
 * - Conclusion numerals without evidence are replaced in place
 *   with an honest "could not confirm from the sources" marker;
 *   the rest of the conclusion stands. The number itself is never
 *   shown and never replaced from memory.
 * - Supplementary sentences carrying unsupported numerals are
 *   dropped whole, and an honest note says so — silently deleting
 *   a numeral would change the sentence's meaning into a different
 *   error.
 * - When unsupported numerals are the majority of at least three
 *   fact numerals, the composition has drifted from the sources:
 *   the whole answer is withheld (abstain) for the caller to fall
 *   back to extractive/evidence-only completion. A single
 *   supplementary numeral never triggers this — dropping it leaves
 *   a grounded conclusion, which is the better display.
 * - The sources list itself is a bibliography, not claims, and is
 *   not gated.
 */
export function applyNumericGateToComposedBody(
  body: string,
  evidenceTexts: readonly string[],
  derivedValues: readonly DerivedNumericValue[] = [],
): NumericGateApplication {
  const { conclusionText, supplementaryLines, sourcesLines } = segmentComposedBody(body);

  const conclusionResults = verifyNumericClaims(conclusionText, evidenceTexts, derivedValues);
  const supplementaryResults = supplementaryLines.map((line) =>
    verifyNumericClaims(line, evidenceTexts, derivedValues),
  );
  const ledger = [...conclusionResults, ...supplementaryResults.flat()];
  const factResults = ledger.filter((r) => r.claim.kind === 'fact');
  const unsupported = factResults.filter((r) => r.verdict === 'unsupported');
  const summary: AgentNumericGateSummary = {
    outcome: 'pass',
    factClaims: factResults.length,
    supported: factResults.length - unsupported.length,
    unsupported: unsupported.length,
    replacedInConclusion: 0,
    droppedSentences: 0,
    unsupportedRaws: unsupported.map((r) => r.claim.raw),
  };
  if (unsupported.length === 0) {
    return { outcome: 'pass', body, summary, ledger };
  }
  if (factResults.length >= 3 && unsupported.length * 2 >= factResults.length) {
    summary.outcome = 'abstain';
    return { outcome: 'abstain', body, summary, ledger };
  }

  // Conclusion: replace each unsupported numeral's span with the
  // honest marker. Claim offsets are into the normalized text
  // (full-width digits and 平方キロメートル rewritten), so when a
  // replacement is needed the presented conclusion is the
  // normalized text with spans replaced back-to-front; a
  // conclusion with nothing to replace keeps the model's exact
  // text.
  let gatedConclusion = conclusionText;
  const conclusionUnsupported = conclusionResults
    .filter((r) => r.verdict === 'unsupported')
    .sort((a, b) => b.claim.index - a.claim.index);
  if (conclusionUnsupported.length > 0) {
    gatedConclusion = normalizeNumericText(conclusionText);
    for (const result of conclusionUnsupported) {
      const { index, spanLength } = result.claim;
      gatedConclusion = gatedConclusion.slice(0, index)
        + UNCONFIRMED_NUMERAL_TEXT
        + gatedConclusion.slice(index + spanLength);
      summary.replacedInConclusion += 1;
    }
  }

  // Supplementary: drop sentences that carry unsupported numerals.
  const keptLines: string[] = [];
  supplementaryLines.forEach((line, lineIndex) => {
    const results = supplementaryResults[lineIndex] as NumericClaimResult[];
    if (!results.some((r) => r.verdict === 'unsupported')) {
      keptLines.push(line);
      return;
    }
    if (line.trim() === '') {
      keptLines.push(line);
      return;
    }
    const bullet = COMPOSED_BODY_BULLET_RE.exec(line);
    const marker = bullet ? bullet[0] : '';
    const content = line.slice(marker.length);
    const sentences = content.split(/(?<=[。！？])/).filter((s) => s.trim() !== '');
    const keptSentences = sentences.filter((sentence) => {
      const sentenceResults = verifyNumericClaims(sentence, evidenceTexts, derivedValues);
      const bad = sentenceResults.some((r) => r.verdict === 'unsupported');
      if (bad) summary.droppedSentences += 1;
      return !bad;
    });
    const keptContent = keptSentences.join('').trim();
    // A remainder that is only a citation marker carries no claim;
    // drop the line with the sentence it cited. Both marker shapes
    // count ([1] and the full-width bracket form the model also
    // emits — production defect 2026-12-17: the latter survived as
    // a lone marker at the end of the saved body).
    if (isCitationMarkerOnly(keptContent)) return;
    keptLines.push(marker + keptContent);
  });

  const gatedParts = [gatedConclusion, ...keptLines];
  if (summary.droppedSentences > 0) {
    gatedParts.push('', DROPPED_SENTENCES_NOTE);
  }
  const gatedBody = [...gatedParts, ...sourcesLines]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  summary.outcome = 'partial';
  return { outcome: 'partial', body: gatedBody, summary, ledger };
}

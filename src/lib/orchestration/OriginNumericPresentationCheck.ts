/**
 * Numeric presentation rules — deterministic checks, SHADOW ONLY
 * (NUMERIC_PHASE1_DETAIL_DESIGN_2026-11-29 §7.1(b); coordinator
 * ruling 1, 2026-11-29: audit-family extensions start in shadow,
 * enforcement is decided per detector from shadow data).
 *
 * Three detectors over a finished answer text:
 *  1. NATURAL_FREQUENCY_MISSING — a probability statement carrying
 *     a % value but no natural-frequency co-presentation
 *     (「1000件中10件」). Rates without a base cannot be converted
 *     deterministically, so this detector only RECORDS the shape;
 *     it never rewrites.
 *  2. PERCENT_POINT_CONFUSION — a rate change A%→B% later stated
 *     as "(B−A)% 上がった/下がった": the point difference dressed
 *     as a relative percent.
 *  3. POINT_ESTIMATE_WITHOUT_INTERVAL — a forecast sentence
 *     (予測・見込み・見通し) carrying a single numeric value with
 *     no interval marker. The canonical form is an interval
 *     (ruling 3); a point assertion is recorded, not rewritten.
 *
 * Shadow discipline, mirroring the premise-records shadow at the
 * same connection point: the outcome is counts and codes only —
 * never the answer text — and delivery is never altered.
 */

export type OriginNumericPresentationFindingCode =
  | "NATURAL_FREQUENCY_MISSING"
  | "PERCENT_POINT_CONFUSION"
  | "POINT_ESTIMATE_WITHOUT_INTERVAL";

export interface OriginNumericPresentationFinding {
  code: OriginNumericPresentationFindingCode;
  sentenceIndex: number;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。．！？!?\n])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const PERCENT_VALUE = /(\d+(?:\.\d+)?)\s*%/;
const PROBABILITY_CONTEXT = /(?:確率|陽性|的中|当選|罹患|発生率|死亡率)/;
const FREQUENCY_FORM = /\d[\d,]*\s*(?:件|人|回|例|名)\s*中\s*\d[\d,]*\s*(?:件|人|回|例|名)/;
const FORECAST_CONTEXT = /(?:予測|見込み|見通し)/;
const NUMERIC_VALUE = /\d[\d,]*(?:\.\d+)?\s*(?:億|万)?\s*(?:円|%|件|人|個|台|倍)/;
const INTERVAL_MARKER = /(?:〜|~|から|範囲|区間|前後|幅)/;

function checkNaturalFrequency(sentences: string[]): OriginNumericPresentationFinding[] {
  const findings: OriginNumericPresentationFinding[] = [];
  sentences.forEach((sentence, i) => {
    if (!PROBABILITY_CONTEXT.test(sentence)) return;
    if (!PERCENT_VALUE.test(sentence)) return;
    if (FREQUENCY_FORM.test(sentence)) return;
    findings.push({ code: "NATURAL_FREQUENCY_MISSING", sentenceIndex: i });
  });
  return findings;
}

function checkPercentPointConfusion(text: string): OriginNumericPresentationFinding[] {
  const findings: OriginNumericPresentationFinding[] = [];
  const changePattern = /(\d+(?:\.\d+)?)\s*%から(\d+(?:\.\d+)?)\s*%/g;
  for (const change of text.matchAll(changePattern)) {
    const from = Number(change[1]);
    const to = Number(change[2]);
    if (from === 0 || from === to) continue;
    const points = Math.abs(to - from);
    const relative = Math.abs((to - from) / from) * 100;
    const rest = text.slice((change.index ?? 0) + change[0].length);
    const stated = rest.match(/(\d+(?:\.\d+)?)\s*%\s*(?:上が|下が|増え|減)/);
    if (!stated) continue;
    const statedValue = Number(stated[1]);
    // The stated figure equals the POINT difference while the true
    // relative change is materially different: the classic mix-up.
    if (Math.abs(statedValue - points) < 0.05 && Math.abs(statedValue - relative) > 0.5) {
      findings.push({ code: "PERCENT_POINT_CONFUSION", sentenceIndex: 0 });
    }
  }
  return findings;
}

function checkPointEstimate(sentences: string[]): OriginNumericPresentationFinding[] {
  const findings: OriginNumericPresentationFinding[] = [];
  sentences.forEach((sentence, i) => {
    if (!FORECAST_CONTEXT.test(sentence)) return;
    if (!NUMERIC_VALUE.test(sentence)) return;
    if (INTERVAL_MARKER.test(sentence)) return;
    findings.push({ code: "POINT_ESTIMATE_WITHOUT_INTERVAL", sentenceIndex: i });
  });
  return findings;
}

/** Run the three presentation detectors over a finished answer text. */
export function checkOriginNumericPresentation(
  answerText: string,
): OriginNumericPresentationFinding[] {
  const text = answerText ?? "";
  if (!text) return [];
  const sentences = splitSentences(text);
  return [
    ...checkNaturalFrequency(sentences),
    ...checkPercentPointConfusion(text),
    ...checkPointEstimate(sentences),
  ];
}

/**
 * Shadow connection: log counts and codes only (never the text),
 * and never alter delivery — the same discipline as the
 * premise-records shadow sharing this connection point.
 */
export function logOriginNumericPresentationShadow(input: {
  requestId: string;
  answerText: string;
}): void {
  try {
    const findings = checkOriginNumericPresentation(input.answerText);
    if (findings.length === 0) return;
    const codes = [...new Set(findings.map((f) => f.code))];
    console.info("[origin-chat] numeric presentation check (shadow)", {
      requestId: input.requestId,
      findingCount: findings.length,
      codes,
    });
  } catch {
    // A detector failure skips detection; it never delays or
    // breaks the answer.
  }
}

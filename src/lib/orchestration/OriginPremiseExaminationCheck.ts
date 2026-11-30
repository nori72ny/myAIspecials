/**
 * Premise-examination form — Numeric Analysis Engine, formulation
 * layer, first step (Phase 1 Wave 2; design
 * NUMERIC_ANALYSIS_ENGINE_DESIGN_2026-11-29.md, philosophy layer).
 *
 * Deterministic shadow checks that an analysis-type answer follows
 * the premise-examination form:
 *
 * 1. Premises are stated (前提の全明示): the answer names the
 *    premises / assumptions / conditions it rests on.
 * 2. Sensitivity is noted (前提が崩れたらどうなるか): when premises
 *    are stated, the answer also notes what changes if a premise
 *    changes or collapses.
 * 3. Causation discipline (coordinator ruling 2026-11-30, item 2 —
 *    Pearl do-calculus engine NOT adopted): a sentence that asserts
 *    causation definitively, or recasts a correlation as a cause,
 *    without any hedge in the same sentence is flagged. The form is
 *    "do not confuse correlation with causation; state confounders"
 *    as a presentation discipline, not a causal engine.
 * 4. Confidence calibration (ruling item 4 — the term
 *    ダニング＝クルーガー is NOT used): absolute-certainty wording
 *    attached to an estimate or forecast is flagged, because the
 *    stated confidence must match the strength of the grounds.
 *
 * Shadow only: logs counts and codes, never the text, never alters
 * delivery. Heuristics are deliberately narrow — a flag means "worth
 * a look in the shadow log", not a verdict on the answer.
 */

export type OriginPremiseExaminationCode =
  | "PREMISE_NOT_STATED"
  | "SENSITIVITY_NOTE_MISSING"
  | "CAUSATION_OVERCLAIM"
  | "CONFIDENCE_UNCALIBRATED";

export interface OriginPremiseExaminationResult {
  applicable: boolean;
  findings: OriginPremiseExaminationCode[];
}

const ANALYSIS_MARKERS = /(分析|予測|推定|見込み|計画|売上|利益|戦略|判断|評価)/;
const PREMISE_MARKERS = /(前提として|前提は|前提に|仮定|仮置き|条件として|仮に|想定では|想定として)/;
const SENSITIVITY_MARKERS = /(前提が変|前提が崩|前提が異な|変わると|変われば|場合には|場合、|感度|次第で|崩れる|外れる|異なると|違えば)/;
const HEDGE_MARKERS = /(可能性|考えられ|示唆|疑い|かもしれません|でしょう|と思われ|見られ|傾向)/;
const CAUSAL_ASSERTION = /(が原因で|の原因は|原因である|を引き起こし|をもたらし)/;
const CORRELATION_WORD = /(相関|連動|関係が見られ|傾向が見られ)/;
const CERTAINTY_MARKERS = /(必ず|絶対に|100%|間違いなく|確実に|断言)/;
const ESTIMATE_MARKERS = /(予測|見込み|推定|想定|将来|見通し|恐れ|見込まれ)/;

function sentencesOf(text: string): string[] {
  return text.normalize("NFKC").split(/(?<=[。！？\n])/).map((s) => s.trim()).filter((s) => s.length > 0);
}

export function checkOriginPremiseExamination(answerText: string): OriginPremiseExaminationResult {
  const normalized = answerText.normalize("NFKC");
  const applicable = normalized.length >= 80 && ANALYSIS_MARKERS.test(normalized);
  if (!applicable) return { applicable: false, findings: [] };
  const findings: OriginPremiseExaminationCode[] = [];
  const hasPremise = PREMISE_MARKERS.test(normalized);
  if (!hasPremise) findings.push("PREMISE_NOT_STATED");
  else if (!SENSITIVITY_MARKERS.test(normalized)) findings.push("SENSITIVITY_NOTE_MISSING");
  const sentences = sentencesOf(answerText);
  if (sentences.some((s) => CAUSAL_ASSERTION.test(s) && !HEDGE_MARKERS.test(s))) {
    findings.push("CAUSATION_OVERCLAIM");
  } else if (sentences.some((s) => CORRELATION_WORD.test(s) && /(原因|引き起こし|もたらし)/.test(s))) {
    findings.push("CAUSATION_OVERCLAIM");
  }
  if (sentences.some((s) => CERTAINTY_MARKERS.test(s) && ESTIMATE_MARKERS.test(s))) {
    findings.push("CONFIDENCE_UNCALIBRATED");
  }
  return { applicable: true, findings };
}

export function logOriginPremiseExaminationShadow(input: {
  requestId: string;
  answerText: string;
}): OriginPremiseExaminationResult {
  const result = checkOriginPremiseExamination(input.answerText);
  console.info("[origin-premise-examination-shadow]", JSON.stringify({
    requestId: input.requestId,
    applicable: result.applicable,
    findingCount: result.findings.length,
    codes: result.findings,
  }));
  return result;
}

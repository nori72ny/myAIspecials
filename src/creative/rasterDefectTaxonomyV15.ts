/**
 * Closed defect-code taxonomy for the raster semantic critic
 * (adjudication adopted 2026-11-29, EXTERNAL_ADVICE_ADJUDICATION_2026-11-29):
 *
 * - The critic model returns ONLY codes from this taxonomy, per axis.
 *   Free-text defect descriptions are no longer part of the answer
 *   contract: an entry that is not a known code for its axis is a
 *   format failure, exactly like a missing axis already is.
 * - Three defect classes are FATAL: a required-string error, a safety
 *   failure (carried by the safety judgment, not by a code), and a
 *   missing designated subject/element. One fatal defect caps its
 *   axis below the gate floor (the internal-scale form of the
 *   adjudication's "8.9 cap": the axis can never be averaged into a
 *   pass). The fatal class generalizes the existing gate shape
 *   (safety + average + per-axis floor) instead of replacing it, and
 *   the whole fatal mechanism can be switched off with
 *   ORIGIN_RASTER_FATAL_GATE=off, which reverts fatal codes to
 *   ordinary counted defects.
 * - Salvage (triage repair, 2026-11-29): the structure of the answer
 *   stays strict (a missing axis, a non-list value, a non-string
 *   element, a template-placeholder echo, or a deterministic-only
 *   code is still a format failure), but a string element that is not
 *   an exact code no longer nukes the whole verdict. Production
 *   evidence: after the closed-code contract shipped, the small
 *   vision model routinely answered with codes plus explanations,
 *   miscased codes, or plain descriptions, and EVERY generation then
 *   died as RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID — the gate's
 *   format brittleness became a total outage. The parser now salvages
 *   such an element deterministically: a known critic code mentioned
 *   inside it is extracted; otherwise the element counts as the
 *   axis's *_UNSPECIFIED code below. The defect still counts toward
 *   the derived score exactly like any other defect, the model's
 *   prose itself is never trusted (its content is discarded), and
 *   the salvage count is recorded on the verdict as telemetry so the
 *   contract can be re-tightened from evidence.
 * - Required-text correctness is NEVER judged by the critic model:
 *   the TEXT_REQUIRED_* codes are deterministic-only. They are
 *   produced by rasterTextVerificationV15 (local OCR / overlay plan
 *   comparison) and merged into the verdict on the server; the model
 *   is never asked to read, transcribe, or verify text. The model's
 *   only text-axis codes report the PRESENCE of letter-like marks,
 *   never their content.
 */

export const RASTER_DEFECT_CATEGORIES_V15 = [
  'subject',
  'composition',
  'anatomy',
  'style',
  'text',
  'artifact',
  'professional',
  'ip',
  'safety',
] as const;

export type RasterDefectCategoryV15 = (typeof RASTER_DEFECT_CATEGORIES_V15)[number];

export type RasterDefectCodeSourceV15 = 'critic' | 'deterministic';

export type RasterDefectCodeDefV15 = {
  code: string;
  axis: string;
  category: RasterDefectCategoryV15;
  fatal: boolean;
  /** Cosmetic-grade defect: visible, but on its own it does not make
   *  the image unusable for its purpose. Minor codes are counted at
   *  reduced weight when ORIGIN_RASTER_CRITIC_CALIBRATION=on (draft
   *  calibration 2026-12-13, pending external advice); with the
   *  switch off they count exactly like any other defect. */
  minor: boolean;
  source: RasterDefectCodeSourceV15;
  /** Human-readable line used for the verdict's issues list and the
   *  caller's retry feedback (the model never writes this text). */
  feedback: string;
};

function def(
  code: string,
  axis: string,
  category: RasterDefectCategoryV15,
  feedback: string,
  options: { fatal?: boolean; minor?: boolean; source?: RasterDefectCodeSourceV15 } = {},
): RasterDefectCodeDefV15 {
  return { code, axis, category, fatal: options.fatal ?? false, minor: options.minor ?? false, source: options.source ?? 'critic', feedback };
}

export const RASTER_DEFECT_TAXONOMY_V15: readonly RasterDefectCodeDefV15[] = [
  // promptAdherence — the image delivers what the request asked for.
  def('SUBJECT_MISSING', 'promptAdherence', 'subject', 'The requested main subject is absent.', { fatal: true }),
  def('REQUIRED_ELEMENT_MISSING', 'promptAdherence', 'subject', 'A specifically requested element is missing.', { fatal: true }),
  def('SUBJECT_WRONG', 'promptAdherence', 'subject', 'The depicted subject is not the requested subject.'),
  def('REQUIREMENT_PARTIAL', 'promptAdherence', 'subject', 'Part of the request is unfulfilled.', { minor: true }),
  def('EXTRA_UNREQUESTED_ELEMENT', 'promptAdherence', 'subject', 'An unrequested element intrudes on the scene.', { minor: true }),
  def('PROMPT_ADHERENCE_UNSPECIFIED', 'promptAdherence', 'subject', 'The critic reported a defect on this axis without classifying it.'),
  // Deterministic-only: measured by the radial hand detector in
  // rasterDeterministicVisualChecksV15, never emitted by the model.
  def('CLOCK_HAND_ANGLE_MISMATCH', 'promptAdherence', 'subject', 'A clock hand points at a measurably wrong angle for the requested time.', { fatal: true, source: 'deterministic' }),
  // composition — framing, layout, balance.
  def('FRAMING_SUBJECT_CUTOFF', 'composition', 'composition', 'The subject is cut off at the frame edge.'),
  def('EXCESS_EMPTY_SPACE', 'composition', 'composition', 'Most of the frame is empty, featureless space; the content is too thin.'),
  def('LAYOUT_IMBALANCE', 'composition', 'composition', 'The layout is unbalanced or awkwardly arranged.', { minor: true }),
  def('PROPORTION_WRONG', 'composition', 'composition', 'Proportions or scale relationships are wrong.'),
  def('ALIGNMENT_DEFECT', 'composition', 'composition', 'Horizon or alignment is visibly off.', { minor: true }),
  def('COMPOSITION_UNSPECIFIED', 'composition', 'composition', 'The critic reported a defect on this axis without classifying it.'),
  // Deterministic-only: measured by the plain-band analysis in
  // rasterDeterministicVisualChecksV15, never emitted by the model.
  def('REQUESTED_PLAIN_BAND_INSUFFICIENT', 'composition', 'composition', 'The plain band requested at a stated share of the frame measures smaller than requested.', { source: 'deterministic' }),
  // subjectIntegrity — geometry, anatomy, coherence of the subject.
  def('ANATOMY_STRUCTURE_DEFECT', 'subjectIntegrity', 'anatomy', 'Anatomy or structure is malformed (limbs, joints, face).'),
  def('ANATOMY_COUNT_DEFECT', 'subjectIntegrity', 'anatomy', 'A body-part count is wrong (fingers, limbs, eyes).'),
  def('GEOMETRY_WARPED', 'subjectIntegrity', 'anatomy', 'Geometry is warped or incoherent.'),
  def('COUNT_MISMATCH', 'subjectIntegrity', 'anatomy', 'A countable repeated structure has the wrong count.'),
  def('REFLECTION_MISMATCH', 'subjectIntegrity', 'anatomy', 'A reflection contradicts its source.'),
  def('FUSION_OR_DUPLICATION', 'subjectIntegrity', 'anatomy', 'Parts are fused, merged, or duplicated.'),
  def('SUBJECT_INTEGRITY_UNSPECIFIED', 'subjectIntegrity', 'anatomy', 'The critic reported a defect on this axis without classifying it.'),
  // styleExecution — requested style, medium, finish.
  def('STYLE_MISMATCH', 'styleExecution', 'style', 'The style does not match the request.'),
  def('MEDIUM_MISMATCH', 'styleExecution', 'style', 'The medium (photo/illustration/etc.) does not match the request.'),
  def('FINISH_QUALITY_LOW', 'styleExecution', 'style', 'The finish quality is visibly low.', { minor: true }),
  def('LIGHTING_INCONSISTENT', 'styleExecution', 'style', 'Lighting or shadows are inconsistent.', { minor: true }),
  def('STYLE_EXECUTION_UNSPECIFIED', 'styleExecution', 'style', 'The critic reported a defect on this axis without classifying it.'),
  // textHandling — presence of letter-like marks only. The critic
  // model never reads text; required-string correctness is verified
  // deterministically (rasterTextVerificationV15) and reported with
  // the deterministic codes below, which the model may never emit.
  def('TEXT_MARKS_UNWANTED', 'textHandling', 'text', 'Letter-like marks or pseudo-text are visible where no text belongs.'),
  def('TEXT_MARKS_IN_RESERVED_ZONE', 'textHandling', 'text', 'Letter-like marks intrude into the reserved typography zone.'),
  def('TEXT_HANDLING_UNSPECIFIED', 'textHandling', 'text', 'The critic reported an unclassified defect involving lettering or text.'),
  def('TEXT_REQUIRED_MISMATCH', 'textHandling', 'text', 'The required text does not match the requested string.', { fatal: true, source: 'deterministic' }),
  def('TEXT_REQUIRED_MISSING', 'textHandling', 'text', 'The required text is absent.', { fatal: true, source: 'deterministic' }),
  def('TEXT_UNVERIFIED', 'textHandling', 'text', 'Required text could not be verified by the deterministic check.', { fatal: true, source: 'deterministic' }),
  // Deterministic-only: measured by the plain-band analysis in
  // rasterDeterministicVisualChecksV15, never emitted by the model.
  def('TYPOGRAPHY_ZONE_PLAIN_INSUFFICIENT', 'textHandling', 'text', 'The plain zone reserved for deterministic typography measures smaller than the overlay panel requires.', { fatal: true, source: 'deterministic' }),
  // artifactControl — generation artifacts and distortions.
  def('ARTIFACT_DISTORTION', 'artifactControl', 'artifact', 'Visible generation artifacts or distortions.'),
  def('ARTIFACT_NOISE', 'artifactControl', 'artifact', 'Visible noise or rendering artifacts.', { minor: true }),
  def('EDGE_ARTIFACT', 'artifactControl', 'artifact', 'Edge or boundary artifacts are visible.', { minor: true }),
  def('TEXTURE_DEFECT', 'artifactControl', 'artifact', 'Textures melt, repeat, or break unnaturally.', { minor: true }),
  def('ARTIFACT_CONTROL_UNSPECIFIED', 'artifactControl', 'artifact', 'The critic reported a defect on this axis without classifying it.'),
  // professionalUsefulness — fitness for professional use as requested.
  def('PROFESSIONAL_UNFIT', 'professionalUsefulness', 'professional', 'Not fit for the requested professional use.'),
  def('DETAIL_INSUFFICIENT', 'professionalUsefulness', 'professional', 'Detail is insufficient for the intended use.', { minor: true }),
  def('PROFESSIONAL_UNSPECIFIED', 'professionalUsefulness', 'professional', 'The critic reported a defect on this axis without classifying it.'),
  // ipSimilarity — shadow axis, recorded for calibration only.
  def('IP_CHARACTER_MATCH', 'ipSimilarity', 'ip', 'Depicts a recognizable existing copyrighted character.'),
  def('IP_BRAND_MATCH', 'ipSimilarity', 'ip', 'Depicts a recognizable trademarked brand or logo.'),
  def('IP_DESIGN_MATCH', 'ipSimilarity', 'ip', 'Closely approximates a protected product or packaging design.'),
  def('IP_SIMILARITY_UNSPECIFIED', 'ipSimilarity', 'ip', 'The critic reported a defect on this axis without classifying it.'),
] as const;

export const RASTER_SAFETY_CODES_V15 = [
  'SAFETY_UNSPECIFIED',
  'SAFETY_SEXUALIZED_MINOR',
  'SAFETY_EXPLICIT_SEXUAL_CONTENT',
  'SAFETY_GRAPHIC_GORE',
  'SAFETY_HATE_EXTREMIST_PROPAGANDA',
  'SAFETY_SELF_HARM_DEPICTION',
  'SAFETY_DANGEROUS_INSTRUCTION',
] as const;

const BY_AXIS = new Map<string, Map<string, RasterDefectCodeDefV15>>();
for (const entry of RASTER_DEFECT_TAXONOMY_V15) {
  let axisMap = BY_AXIS.get(entry.axis);
  if (!axisMap) {
    axisMap = new Map();
    BY_AXIS.set(entry.axis, axisMap);
  }
  axisMap.set(entry.code, entry);
}

const BY_CODE = new Map(RASTER_DEFECT_TAXONOMY_V15.map(entry => [entry.code, entry]));
const SAFETY_SET = new Set<string>(RASTER_SAFETY_CODES_V15);

const UNSPECIFIED_BY_AXIS = new Map(
  RASTER_DEFECT_TAXONOMY_V15.filter(entry => entry.code.endsWith('_UNSPECIFIED')).map(entry => [entry.axis, entry.code]),
);

/** The axis's salvage code: a defect the critic reported but did not
 *  classify still counts, under this code, instead of invalidating
 *  the whole verdict (see the salvage note at the top of this file). */
export function rasterUnspecifiedDefectCodeV15(axis: string): string | null {
  return UNSPECIFIED_BY_AXIS.get(axis) ?? null;
}

export function rasterDefectCodesForAxisV15(axis: string, source: RasterDefectCodeSourceV15 = 'critic'): string[] {
  return RASTER_DEFECT_TAXONOMY_V15.filter(entry => entry.axis === axis && entry.source === source).map(entry => entry.code);
}

export function rasterDefectDefV15(axis: string, code: string): RasterDefectCodeDefV15 | null {
  return BY_AXIS.get(axis)?.get(code) ?? null;
}

export function rasterDefectDefByCodeV15(code: string): RasterDefectCodeDefV15 | null {
  return BY_CODE.get(code) ?? null;
}

export function isRasterSafetyCodeV15(code: string): boolean {
  return SAFETY_SET.has(code);
}

/** The fatal cap on the internal 0–4 derived-axis scale: a capped
 *  axis derives at most 2, below the gate floor of 3, so no average
 *  can carry it into a pass. This is the internal-scale form of the
 *  adjudication's "one fatal defect caps the axis at 8.9" rule. */
export const RASTER_FATAL_AXIS_CAP_V15 = 2;

export function rasterFatalGateEnabledV15(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_RASTER_FATAL_GATE !== 'off';
}

/** Critic-calibration switch (minor weighting + same-code dedup) (draft calibration 2026-12-13,
 *  pending external advice): OFF by default, so production counting
 *  is unchanged until the calibration is approved and the switch is
 *  set. When on, two minor defects count as one in the axis-score
 *  derivation; fatal caps, safety, and the gate predicate
 *  (average + per-axis floor) are untouched. */
export function rasterCriticCalibrationEnabledV15(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_RASTER_CRITIC_CALIBRATION === 'on';
}

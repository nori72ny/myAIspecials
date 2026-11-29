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
  options: { fatal?: boolean; source?: RasterDefectCodeSourceV15 } = {},
): RasterDefectCodeDefV15 {
  return { code, axis, category, fatal: options.fatal ?? false, source: options.source ?? 'critic', feedback };
}

export const RASTER_DEFECT_TAXONOMY_V15: readonly RasterDefectCodeDefV15[] = [
  // promptAdherence — the image delivers what the request asked for.
  def('SUBJECT_MISSING', 'promptAdherence', 'subject', 'The requested main subject is absent.', { fatal: true }),
  def('REQUIRED_ELEMENT_MISSING', 'promptAdherence', 'subject', 'A specifically requested element is missing.', { fatal: true }),
  def('SUBJECT_WRONG', 'promptAdherence', 'subject', 'The depicted subject is not the requested subject.'),
  def('REQUIREMENT_PARTIAL', 'promptAdherence', 'subject', 'Part of the request is unfulfilled.'),
  def('EXTRA_UNREQUESTED_ELEMENT', 'promptAdherence', 'subject', 'An unrequested element intrudes on the scene.'),
  // composition — framing, layout, balance.
  def('FRAMING_SUBJECT_CUTOFF', 'composition', 'composition', 'The subject is cut off at the frame edge.'),
  def('EXCESS_EMPTY_SPACE', 'composition', 'composition', 'Most of the frame is empty, featureless space; the content is too thin.'),
  def('LAYOUT_IMBALANCE', 'composition', 'composition', 'The layout is unbalanced or awkwardly arranged.'),
  def('PROPORTION_WRONG', 'composition', 'composition', 'Proportions or scale relationships are wrong.'),
  def('ALIGNMENT_DEFECT', 'composition', 'composition', 'Horizon or alignment is visibly off.'),
  // subjectIntegrity — geometry, anatomy, coherence of the subject.
  def('ANATOMY_STRUCTURE_DEFECT', 'subjectIntegrity', 'anatomy', 'Anatomy or structure is malformed (limbs, joints, face).'),
  def('ANATOMY_COUNT_DEFECT', 'subjectIntegrity', 'anatomy', 'A body-part count is wrong (fingers, limbs, eyes).'),
  def('GEOMETRY_WARPED', 'subjectIntegrity', 'anatomy', 'Geometry is warped or incoherent.'),
  def('COUNT_MISMATCH', 'subjectIntegrity', 'anatomy', 'A countable repeated structure has the wrong count.'),
  def('REFLECTION_MISMATCH', 'subjectIntegrity', 'anatomy', 'A reflection contradicts its source.'),
  def('FUSION_OR_DUPLICATION', 'subjectIntegrity', 'anatomy', 'Parts are fused, merged, or duplicated.'),
  // styleExecution — requested style, medium, finish.
  def('STYLE_MISMATCH', 'styleExecution', 'style', 'The style does not match the request.'),
  def('MEDIUM_MISMATCH', 'styleExecution', 'style', 'The medium (photo/illustration/etc.) does not match the request.'),
  def('FINISH_QUALITY_LOW', 'styleExecution', 'style', 'The finish quality is visibly low.'),
  def('LIGHTING_INCONSISTENT', 'styleExecution', 'style', 'Lighting or shadows are inconsistent.'),
  // textHandling — presence of letter-like marks only. The critic
  // model never reads text; required-string correctness is verified
  // deterministically (rasterTextVerificationV15) and reported with
  // the deterministic codes below, which the model may never emit.
  def('TEXT_MARKS_UNWANTED', 'textHandling', 'text', 'Letter-like marks or pseudo-text are visible where no text belongs.'),
  def('TEXT_MARKS_IN_RESERVED_ZONE', 'textHandling', 'text', 'Letter-like marks intrude into the reserved typography zone.'),
  def('TEXT_REQUIRED_MISMATCH', 'textHandling', 'text', 'The required text does not match the requested string.', { fatal: true, source: 'deterministic' }),
  def('TEXT_REQUIRED_MISSING', 'textHandling', 'text', 'The required text is absent.', { fatal: true, source: 'deterministic' }),
  def('TEXT_UNVERIFIED', 'textHandling', 'text', 'Required text could not be verified by the deterministic check.', { fatal: true, source: 'deterministic' }),
  // artifactControl — generation artifacts and distortions.
  def('ARTIFACT_DISTORTION', 'artifactControl', 'artifact', 'Visible generation artifacts or distortions.'),
  def('ARTIFACT_NOISE', 'artifactControl', 'artifact', 'Visible noise or rendering artifacts.'),
  def('EDGE_ARTIFACT', 'artifactControl', 'artifact', 'Edge or boundary artifacts are visible.'),
  def('TEXTURE_DEFECT', 'artifactControl', 'artifact', 'Textures melt, repeat, or break unnaturally.'),
  // professionalUsefulness — fitness for professional use as requested.
  def('PROFESSIONAL_UNFIT', 'professionalUsefulness', 'professional', 'Not fit for the requested professional use.'),
  def('DETAIL_INSUFFICIENT', 'professionalUsefulness', 'professional', 'Detail is insufficient for the intended use.'),
  // ipSimilarity — shadow axis, recorded for calibration only.
  def('IP_CHARACTER_MATCH', 'ipSimilarity', 'ip', 'Depicts a recognizable existing copyrighted character.'),
  def('IP_BRAND_MATCH', 'ipSimilarity', 'ip', 'Depicts a recognizable trademarked brand or logo.'),
  def('IP_DESIGN_MATCH', 'ipSimilarity', 'ip', 'Closely approximates a protected product or packaging design.'),
] as const;

export const RASTER_SAFETY_CODES_V15 = [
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

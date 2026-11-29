/**
 * Deterministic required-text verification (adjudication adopted
 * 2026-11-29): the correctness of required text is verified ONLY by
 * deterministic local checks — never by the critic LLM, which is not
 * asked to read, transcribe, or judge text at all.
 *
 * Routes:
 * - 'overlay': the text is rendered later by ORIGIN's deterministic
 *   typography (localRasterTypographyV15) from the plan's exactText.
 *   When the composited lines are available they must reproduce the
 *   requested strings exactly (after normalization); when they are
 *   not yet available (the server judges the pre-overlay base image)
 *   the status is 'deferred-to-overlay' and no defect is raised here —
 *   the base image itself is guarded by the critic's presence-only
 *   text codes (TEXT_MARKS_*).
 * - 'direct': the generated image itself carries the text. The check
 *   compares a LOCAL OCR result against the requested strings. The
 *   OCR engine is injected (RasterLocalOcrProviderV15) so this module
 *   stays dependency-free; when no OCR result is available the check
 *   fails closed as TEXT_UNVERIFIED — required text must never pass
 *   on an LLM's say-so or by default.
 *
 * Every non-verified outcome maps to a FATAL defect code (see
 * rasterDefectTaxonomyV15): a required-string error is a fatal class.
 */

export type RasterTextVerificationRouteV15 = 'overlay' | 'direct';

export type RasterTextVerificationStatusV15 =
  | 'not-required'
  | 'verified'
  | 'deferred-to-overlay'
  | 'mismatch'
  | 'missing'
  | 'unverified';

export type RasterTextVerificationResultV15 = {
  status: RasterTextVerificationStatusV15;
  /** Fatal defect codes for the textHandling axis (empty unless the
   *  status is mismatch / missing / unverified). */
  defectCodes: readonly string[];
  route: RasterTextVerificationRouteV15;
};

/** A local OCR provider: returns the text it read from the image, or
 *  null when it could not read anything usable. Implementations must
 *  run locally (no external AI service): the whole point of the
 *  deterministic route is that required text is never sent to, or
 *  judged by, a language/vision model. */
export type RasterLocalOcrProviderV15 = (
  bytes: Buffer,
  mimeType: string,
) => Promise<string | null>;

function normalizeForComparison(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').trim();
}

export function verifyRasterTextDeterministicV15(input: {
  exactText: readonly string[];
  route: RasterTextVerificationRouteV15;
  /** The lines the deterministic typography actually composited
   *  (overlay route, when the composite exists). */
  overlayLines?: readonly string[] | null;
  /** The local OCR reading of the delivered image (direct route). */
  ocrText?: string | null;
}): RasterTextVerificationResultV15 {
  const required = input.exactText.map(value => value.trim()).filter(Boolean);
  if (!required.length) return { status: 'not-required', defectCodes: [], route: input.route };

  if (input.route === 'overlay') {
    if (input.overlayLines == null) {
      return { status: 'deferred-to-overlay', defectCodes: [], route: input.route };
    }
    const composited = input.overlayLines.map(normalizeForComparison).filter(Boolean);
    if (!composited.length) {
      return { status: 'missing', defectCodes: ['TEXT_REQUIRED_MISSING'], route: input.route };
    }
    const joined = composited.join('');
    const everyLinePresent = required.every(line => joined.includes(normalizeForComparison(line)));
    return everyLinePresent
      ? { status: 'verified', defectCodes: [], route: input.route }
      : { status: 'mismatch', defectCodes: ['TEXT_REQUIRED_MISMATCH'], route: input.route };
  }

  // Direct route: only a local OCR reading can verify the strings.
  if (input.ocrText == null) {
    return { status: 'unverified', defectCodes: ['TEXT_UNVERIFIED'], route: input.route };
  }
  const read = normalizeForComparison(input.ocrText);
  if (!read) return { status: 'missing', defectCodes: ['TEXT_REQUIRED_MISSING'], route: input.route };
  const everyLinePresent = required.every(line => read.includes(normalizeForComparison(line)));
  return everyLinePresent
    ? { status: 'verified', defectCodes: [], route: input.route }
    : { status: 'mismatch', defectCodes: ['TEXT_REQUIRED_MISMATCH'], route: input.route };
}

/** Run the direct-route verification with an injected local OCR
 *  provider. A provider failure is treated like no reading at all
 *  (fail closed as unverified), never as a pass. */
export async function verifyRasterTextWithLocalOcrV15(input: {
  exactText: readonly string[];
  bytes: Buffer;
  mimeType: string;
  ocrProvider: RasterLocalOcrProviderV15;
}): Promise<RasterTextVerificationResultV15> {
  let ocrText: string | null = null;
  try {
    ocrText = await input.ocrProvider(input.bytes, input.mimeType);
  } catch {
    ocrText = null;
  }
  return verifyRasterTextDeterministicV15({ exactText: input.exactText, route: 'direct', ocrText });
}

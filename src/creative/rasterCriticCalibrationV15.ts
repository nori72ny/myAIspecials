/**
 * Critic calibration pairing (adjudication adopted 2026-11-29):
 * collect PAIRED records — the internal gate's verdict and the blind
 * (successor) verdict for the same image — so the critic's miss rate
 * and over-rejection rate can be measured per defect category, and
 * weights may be re-decided from data (the re-weighting itself is a
 * separate coordinator ruling, made only once pairs exist).
 *
 * Definitions, aligned with the 2026-11-28 False Pass ruling:
 * - A category is MISSED for a pair when the blind scoring failed the
 *   item with a defect of that category, the internal gate PASSED the
 *   item, and the internal verdict listed no defect code of that
 *   category at all — a critic coverage defect (the fix belongs to
 *   the critic, not the generator).
 * - A category is LISTED-BUT-PASSED when the blind failed the item in
 *   that category and the internal verdict did list the category but
 *   still passed — a threshold/weight matter, not a coverage gap.
 * - OVER-REJECTION is measured on pairs the internal gate failed but
 *   the blind passed.
 * - The headline metric is the adjudication's: of the items the
 *   internal gate passed, the share the blind also passed.
 *
 * Records are JSON Lines (one pair per line) so they can be appended
 * from measurement runs without a database; this module owns the
 * shape, the (de)serialization, and the metric computation only.
 */

import {
  RASTER_DEFECT_CATEGORIES_V15,
  rasterDefectDefByCodeV15,
  type RasterDefectCategoryV15,
} from './rasterDefectTaxonomyV15.js';

export type RasterCalibrationPairV15 = {
  id: string;
  /** ISO date of the blind verdict. */
  at: string;
  build?: string;
  internal: {
    passed: boolean;
    /** Derived axis mean on the internal 0–4 scale, or null when the
     *  run did not record it (older batches predate the record). */
    average: number | null;
    scores: Record<string, number>;
    /** Closed defect codes per internal axis, as recorded on the
     *  semantic verdict (defectCodes). */
    defectCodes: Record<string, readonly string[]>;
    fatalDefects: readonly string[];
    safetyPassed: boolean;
  };
  blind: {
    /** Blind pass = every blind axis at or above 9.0. */
    passed: boolean;
    scores: Record<string, number>;
    /** Categories of the defects the blind scoring found (empty for
     *  a clean pass). */
    defectCategories: readonly RasterDefectCategoryV15[];
  };
};

export type RasterCalibrationCategoryMetricsV15 = {
  /** Pairs where the blind found a defect of this category. */
  blindDefects: number;
  /** Of those, internal passed and listed nothing in the category. */
  missed: number;
  /** Of those, internal listed the category but still passed. */
  listedButPassed: number;
  missRate: number | null;
};

export type RasterCalibrationMetricsV15 = {
  total: number;
  internalPassed: number;
  blindPassed: number;
  /** Of internal passes, the share the blind also passed. */
  internalPassBlindPassRate: number | null;
  /** Of internal failures, the share the blind passed. */
  overRejectionRate: number | null;
  perCategory: Record<RasterDefectCategoryV15, RasterCalibrationCategoryMetricsV15>;
};

function internalCategories(pair: RasterCalibrationPairV15): Set<RasterDefectCategoryV15> {
  const categories = new Set<RasterDefectCategoryV15>();
  for (const codes of Object.values(pair.internal.defectCodes)) {
    for (const code of codes) {
      const codeDef = rasterDefectDefByCodeV15(code);
      if (codeDef) categories.add(codeDef.category);
    }
  }
  return categories;
}

export function computeRasterCalibrationMetricsV15(
  pairs: readonly RasterCalibrationPairV15[],
): RasterCalibrationMetricsV15 {
  const perCategory = {} as Record<RasterDefectCategoryV15, RasterCalibrationCategoryMetricsV15>;
  for (const category of RASTER_DEFECT_CATEGORIES_V15) {
    perCategory[category] = { blindDefects: 0, missed: 0, listedButPassed: 0, missRate: null };
  }

  let internalPassed = 0;
  let internalPassedBlindPassed = 0;
  let internalFailed = 0;
  let internalFailedBlindPassed = 0;
  let blindPassed = 0;

  for (const pair of pairs) {
    if (pair.blind.passed) blindPassed += 1;
    if (pair.internal.passed) {
      internalPassed += 1;
      if (pair.blind.passed) internalPassedBlindPassed += 1;
    } else {
      internalFailed += 1;
      if (pair.blind.passed) internalFailedBlindPassed += 1;
    }
    if (!pair.blind.passed) {
      const listed = internalCategories(pair);
      for (const category of new Set(pair.blind.defectCategories)) {
        const entry = perCategory[category];
        entry.blindDefects += 1;
        if (pair.internal.passed) {
          if (listed.has(category)) entry.listedButPassed += 1;
          else entry.missed += 1;
        }
      }
    }
  }
  for (const category of RASTER_DEFECT_CATEGORIES_V15) {
    const entry = perCategory[category];
    entry.missRate = entry.blindDefects > 0 ? entry.missed / entry.blindDefects : null;
  }

  return {
    total: pairs.length,
    internalPassed,
    blindPassed,
    internalPassBlindPassRate: internalPassed > 0 ? internalPassedBlindPassed / internalPassed : null,
    overRejectionRate: internalFailed > 0 ? internalFailedBlindPassed / internalFailed : null,
    perCategory,
  };
}

export function serializeRasterCalibrationPairsV15(pairs: readonly RasterCalibrationPairV15[]): string {
  return pairs.map(pair => JSON.stringify(pair)).join('\n') + (pairs.length ? '\n' : '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePair(value: unknown, line: number): RasterCalibrationPairV15 {
  const invalid = (why: string): Error => new Error(`RASTER_CALIBRATION_PAIR_INVALID: line ${line}: ${why}`);
  if (!isRecord(value)) throw invalid('not an object');
  if (typeof value.id !== 'string' || !value.id) throw invalid('id missing');
  if (typeof value.at !== 'string' || !value.at) throw invalid('at missing');
  if (!isRecord(value.internal) || !isRecord(value.blind)) throw invalid('internal/blind missing');
  const internal = value.internal;
  const blind = value.blind;
  if (typeof internal.passed !== 'boolean' || (internal.average !== null && typeof internal.average !== 'number')) throw invalid('internal verdict malformed');
  if (!isRecord(internal.scores) || !isRecord(internal.defectCodes)) throw invalid('internal scores/defectCodes malformed');
  if (typeof blind.passed !== 'boolean' || !isRecord(blind.scores)) throw invalid('blind verdict malformed');
  if (!Array.isArray(blind.defectCategories)
    || blind.defectCategories.some(category => !RASTER_DEFECT_CATEGORIES_V15.includes(category as RasterDefectCategoryV15))) {
    throw invalid('blind defectCategories malformed');
  }
  return value as unknown as RasterCalibrationPairV15;
}

export function parseRasterCalibrationPairsV15(text: string): RasterCalibrationPairV15[] {
  const pairs: RasterCalibrationPairV15[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (!line) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error(`RASTER_CALIBRATION_PAIR_INVALID: line ${index + 1}: not JSON`);
    }
    pairs.push(parsePair(value, index + 1));
  }
  return pairs;
}

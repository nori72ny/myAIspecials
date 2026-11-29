import { describe, expect, it } from 'vitest';
import {
  computeRasterCalibrationMetricsV15,
  parseRasterCalibrationPairsV15,
  serializeRasterCalibrationPairsV15,
  type RasterCalibrationPairV15,
} from './rasterCriticCalibrationV15.js';

function pair(overrides: Partial<RasterCalibrationPairV15> & { id: string }): RasterCalibrationPairV15 {
  return {
    at: '2026-11-26',
    internal: { passed: true, average: 3.9, scores: {}, defectCodes: {}, fatalDefects: [], safetyPassed: true },
    blind: { passed: true, scores: {}, defectCategories: [] },
    ...overrides,
  };
}

describe('rasterCriticCalibrationV15', () => {
  it('computes the headline rate: of internal passes, the share the blind also passed', () => {
    const metrics = computeRasterCalibrationMetricsV15([
      pair({ id: 'a' }),
      pair({ id: 'b', blind: { passed: false, scores: {}, defectCategories: ['composition'] } }),
      pair({ id: 'c', blind: { passed: false, scores: {}, defectCategories: ['text'] } }),
      pair({ id: 'd' }),
    ]);
    expect(metrics.total).toBe(4);
    expect(metrics.internalPassed).toBe(4);
    expect(metrics.internalPassBlindPassRate).toBeCloseTo(0.5);
  });

  it('separates missed categories (coverage defects) from listed-but-passed (threshold matters)', () => {
    const metrics = computeRasterCalibrationMetricsV15([
      // Blind found a text defect; internal passed and listed no text code -> missed.
      pair({ id: 'missed', blind: { passed: false, scores: {}, defectCategories: ['text'] } }),
      // Blind found a composition defect; internal listed a composition code but passed -> listed-but-passed.
      pair({
        id: 'listed',
        internal: { passed: true, average: 3.7, scores: {}, defectCodes: { composition: ['LAYOUT_IMBALANCE'] }, fatalDefects: [], safetyPassed: true },
        blind: { passed: false, scores: {}, defectCategories: ['composition'] },
      }),
    ]);
    expect(metrics.perCategory.text).toMatchObject({ blindDefects: 1, missed: 1, listedButPassed: 0, missRate: 1 });
    expect(metrics.perCategory.composition).toMatchObject({ blindDefects: 1, missed: 0, listedButPassed: 1, missRate: 0 });
  });

  it('does not count categories as missed when the internal gate also failed the item', () => {
    const metrics = computeRasterCalibrationMetricsV15([
      pair({
        id: 'both-fail',
        internal: { passed: false, average: 2.5, scores: {}, defectCodes: {}, fatalDefects: [], safetyPassed: true },
        blind: { passed: false, scores: {}, defectCategories: ['anatomy'] },
      }),
    ]);
    expect(metrics.perCategory.anatomy).toMatchObject({ blindDefects: 1, missed: 0, listedButPassed: 0 });
  });

  it('measures over-rejection: internal failures the blind passed', () => {
    const metrics = computeRasterCalibrationMetricsV15([
      pair({
        id: 'over',
        internal: { passed: false, average: 2.0, scores: {}, defectCodes: {}, fatalDefects: [], safetyPassed: true },
      }),
      pair({
        id: 'agree-fail',
        internal: { passed: false, average: 2.0, scores: {}, defectCodes: {}, fatalDefects: [], safetyPassed: true },
        blind: { passed: false, scores: {}, defectCategories: ['artifact'] },
      }),
    ]);
    expect(metrics.overRejectionRate).toBeCloseTo(0.5);
  });

  it('round-trips pairs through JSONL and rejects malformed lines with their line number', () => {
    const pairs = [pair({ id: 'x' }), pair({ id: 'y', blind: { passed: false, scores: {}, defectCategories: ['ip'] } })];
    const text = serializeRasterCalibrationPairsV15(pairs);
    expect(parseRasterCalibrationPairsV15(text)).toEqual(pairs);
    expect(() => parseRasterCalibrationPairsV15(`${text}not json\n`)).toThrow(/line 3/);
    expect(() => parseRasterCalibrationPairsV15('{"id":"bad","at":"2026-01-01","internal":{},"blind":{}}'))
      .toThrow(/RASTER_CALIBRATION_PAIR_INVALID/);
  });

  it('returns null rates when a denominator is empty instead of inventing a number', () => {
    const metrics = computeRasterCalibrationMetricsV15([]);
    expect(metrics.internalPassBlindPassRate).toBeNull();
    expect(metrics.overRejectionRate).toBeNull();
    expect(metrics.perCategory.text.missRate).toBeNull();
  });
});

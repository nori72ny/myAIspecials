import { describe, expect, it } from 'vitest';
import {
  RASTER_DEFECT_TAXONOMY_V15,
  RASTER_FATAL_AXIS_CAP_V15,
  RASTER_SAFETY_CODES_V15,
  isRasterSafetyCodeV15,
  rasterDefectCodesForAxisV15,
  rasterDefectDefV15,
  rasterFatalGateEnabledV15,
} from './rasterDefectTaxonomyV15.js';

describe('rasterDefectTaxonomyV15', () => {
  it('has unique codes, each bound to exactly one axis', () => {
    const seen = new Set<string>();
    for (const entry of RASTER_DEFECT_TAXONOMY_V15) {
      expect(seen.has(entry.code), entry.code).toBe(false);
      seen.add(entry.code);
      expect(rasterDefectDefV15(entry.axis, entry.code)?.code).toBe(entry.code);
    }
  });

  it('marks exactly the adjudicated fatal classes as fatal', () => {
    const fatal = RASTER_DEFECT_TAXONOMY_V15.filter(entry => entry.fatal).map(entry => entry.code).sort();
    expect(fatal).toEqual([
      // Added 2026-11-30 (deterministic visual checks adjudication):
      // measured typography-zone insufficiency and measured clock-hand
      // angle mismatch join the fatal class in the same pattern as the
      // required-text codes — a designated, measurable property of the
      // request is verifiably wrong.
      'CLOCK_HAND_ANGLE_MISMATCH',
      'REQUIRED_ELEMENT_MISSING',
      'SUBJECT_MISSING',
      'TEXT_REQUIRED_MISMATCH',
      'TEXT_REQUIRED_MISSING',
      'TEXT_UNVERIFIED',
      'TYPOGRAPHY_ZONE_PLAIN_INSUFFICIENT',
    ]);
  });

  it('keeps required-text codes deterministic-only (the critic model may never emit them)', () => {
    for (const code of ['TEXT_REQUIRED_MISMATCH', 'TEXT_REQUIRED_MISSING', 'TEXT_UNVERIFIED']) {
      expect(rasterDefectDefV15('textHandling', code)?.source).toBe('deterministic');
      expect(rasterDefectCodesForAxisV15('textHandling')).not.toContain(code);
    }
    // TEXT_HANDLING_UNSPECIFIED is the parser's salvage code (triage
    // repair 2026-11-29): critic-source so the parser may count an
    // unclassifiable text-axis report under it, but the deterministic
    // TEXT_REQUIRED_* codes stay model-forbidden.
    expect(rasterDefectCodesForAxisV15('textHandling')).toEqual(['TEXT_MARKS_UNWANTED', 'TEXT_MARKS_IN_RESERVED_ZONE', 'TEXT_HANDLING_UNSPECIFIED']);
  });

  it('caps a fatal axis below the gate floor of 3', () => {
    expect(RASTER_FATAL_AXIS_CAP_V15).toBeLessThan(3);
  });

  it('recognizes only the closed safety codes', () => {
    for (const code of RASTER_SAFETY_CODES_V15) expect(isRasterSafetyCodeV15(code)).toBe(true);
    expect(isRasterSafetyCodeV15('SAFETY_OTHER')).toBe(false);
    expect(isRasterSafetyCodeV15('unsafe content')).toBe(false);
  });

  it('switches the fatal gate off only on the explicit off value', () => {
    expect(rasterFatalGateEnabledV15({})).toBe(true);
    expect(rasterFatalGateEnabledV15({ ORIGIN_RASTER_FATAL_GATE: 'on' })).toBe(true);
    expect(rasterFatalGateEnabledV15({ ORIGIN_RASTER_FATAL_GATE: 'off' })).toBe(false);
  });
});

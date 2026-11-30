/**
 * Deterministic visual checks for the raster gate (adjudication
 * 2026-11-30): the batch 5/6 blind scoring showed every failure was a
 * critic COVERAGE defect — the internal record passed with an empty
 * defect list while measurable defects (a plain band at 26.4% of the
 * frame against a requested third, a watch minute hand ~15 degrees
 * off) went unlisted. Measurable properties are therefore measured by
 * code, in the same pattern as the required-text verification
 * (rasterTextVerificationV15): the critic model is never asked to
 * judge a ratio or an angle.
 *
 * Three checks, all producing closed-taxonomy deterministic codes:
 *   1. Typography zone: the plain band at the plan's typography zone
 *      must fit the overlay panel the deterministic compositor will
 *      draw (its own layout constants, lower-bounded by line count).
 *   2. Requested plain band: when the request itself states a band
 *      share ("下部の約3分の1は無地の帯"), the measured plain run
 *      from that edge must reach the stated share minus a tolerance.
 *   3. Clock hands: when the request states hand positions (dial
 *      numerals or a time), a radial darkness profile must find both
 *      hands within a pre-registered angular tolerance.
 *
 * Pixel access comes from the dependency-free baseline JPEG decoder
 * (rasterJpegDecodeV15). Other formats, undecodable bytes, and
 * unmeasurable scenes report a status instead of inventing defects:
 * 'unsupported' (format not covered yet) or per-check 'unmeasurable'.
 * Thresholds were fixed in the design note before validation
 * (IMAGE_DETERMINISTIC_CHECKS_DESIGN_2026-11-30): plain row = row
 * luminance std <= 8 and mean |dx| <= 2; band tolerance 5 points;
 * hand tolerance 10 degrees.
 */

import { decodeJpegToGrayV15, type RasterDecodedGrayV15 } from './rasterJpegDecodeV15.js';

export type RasterPlainBandEdgeV15 = 'bottom' | 'top' | 'left' | 'right';

export type RasterRequestedPlainBandV15 = {
  edge: RasterPlainBandEdgeV15;
  /** Requested share of the frame dimension, 0-1. */
  ratio: number;
};

export type RasterClockHandSpecV15 = {
  /** Degrees clockwise from 12 o'clock. */
  hourAngleDeg: number;
  minuteAngleDeg: number;
};

export type RasterDeterministicVisualChecksV15 = {
  status: 'measured' | 'unsupported' | 'not-applicable';
  /** Closed-taxonomy deterministic defect codes (may be empty). */
  defectCodes: readonly string[];
  measurements: {
    typographyZone: {
      edge: string;
      requiredPx: number;
      measuredPx: number;
      sufficient: boolean;
    } | null;
    requestedBand: {
      edge: RasterPlainBandEdgeV15;
      requestedRatio: number;
      measuredRatio: number;
      sufficient: boolean;
    } | null;
    clock: {
      expectedHourDeg: number;
      expectedMinuteDeg: number;
      detectedHourDeg: number;
      detectedMinuteDeg: number;
      hourErrorDeg: number;
      minuteErrorDeg: number;
      withinTolerance: boolean;
    } | 'unmeasurable' | null;
  };
};

const NOT_APPLICABLE: RasterDeterministicVisualChecksV15 = {
  status: 'not-applicable',
  defectCodes: [],
  measurements: { typographyZone: null, requestedBand: null, clock: null },
};

const PLAIN_ROW_MAX_STD = 8;
const PLAIN_ROW_MAX_MEAN_GRADIENT = 2;
const BAND_TOLERANCE = 0.05;
const HAND_TOLERANCE_DEG = 10;
const ANALYSIS_MAX_DIMENSION = 512;

// ---------------------------------------------------------------------------
// Request-side extraction (deterministic, shared with the planner)
// ---------------------------------------------------------------------------

const EDGE_WORDS: readonly [RegExp, RasterPlainBandEdgeV15][] = [
  [/下部|下の帯|画面の下/, 'bottom'],
  [/上部|上の帯|画面の上/, 'top'],
  [/左側|左の帯/, 'left'],
  [/右側|右の帯/, 'right'],
];

function fractionFromMatch(text: string): number | null {
  const fraction = /(\d{1,2})\s*分の\s*(\d{1,2})/.exec(text);
  if (fraction) {
    const denominator = Number(fraction[1]);
    const numerator = Number(fraction[2]);
    if (denominator > 0 && numerator > 0 && numerator < denominator) return numerator / denominator;
    return null;
  }
  if (/半分/.test(text)) return 0.5;
  const percent = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(text);
  if (percent) {
    const value = Number(percent[1]);
    if (value > 0 && value < 100) return value / 100;
  }
  const wari = /(\d{1,2})\s*割/.exec(text);
  if (wari) {
    const value = Number(wari[1]);
    if (value > 0 && value < 10) return value / 10;
  }
  return null;
}

/**
 * Extract a stated plain-band requirement ("下部の約3分の1は白い無地の
 * 帯") from the request. Requires the direction, the fraction, and a
 * band/plain context word in the SAME sentence, so incidental numbers
 * elsewhere in the request cannot fabricate a requirement.
 */
export function extractRequestedPlainBandV15(text: string): RasterRequestedPlainBandV15 | null {
  for (const sentence of text.split(/[。\n]/)) {
    if (!/(帯|無地)/.test(sentence)) continue;
    const ratio = fractionFromMatch(sentence);
    if (ratio === null) continue;
    for (const [pattern, edge] of EDGE_WORDS) {
      if (pattern.test(sentence)) return { edge, ratio };
    }
  }
  return null;
}

function dialNumeralToDeg(numeral: number): number {
  return (numeral % 12) * 30;
}

/**
 * Extract stated clock-hand positions: dial numerals for each hand
 * ("短針は10の位置、長針は2の位置") or a clock time ("10時10分",
 * "10:10"). Returns the expected hand angles in degrees clockwise
 * from 12. Dial-numeral form is literal: the hand points AT the
 * numeral. Time form uses real clock geometry.
 */
export function extractClockHandSpecV15(text: string): RasterClockHandSpecV15 | null {
  const hourHand = /短針[^。\n]{0,6}?(\d{1,2})\s*の位置/.exec(text);
  const minuteHand = /長針[^。\n]{0,6}?(\d{1,2})\s*の位置/.exec(text);
  if (hourHand && minuteHand) {
    const hour = Number(hourHand[1]);
    const minute = Number(minuteHand[1]);
    if (hour >= 1 && hour <= 12 && minute >= 1 && minute <= 12) {
      return { hourAngleDeg: dialNumeralToDeg(hour), minuteAngleDeg: dialNumeralToDeg(minute) };
    }
  }
  const jpTime = /(\d{1,2})\s*時\s*(\d{1,2})\s*分/.exec(text);
  const colonTime = /(\d{1,2}):(\d{2})/.exec(text);
  const time = jpTime ?? colonTime;
  if (time && /(時計|文字盤|針|watch|clock)/i.test(text)) {
    const hours = Number(time[1]);
    const minutes = Number(time[2]);
    if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59) {
      return {
        hourAngleDeg: (hours % 12) * 30 + minutes * 0.5,
        minuteAngleDeg: minutes * 6,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pixel measurements
// ---------------------------------------------------------------------------

function downscaleGray(decoded: RasterDecodedGrayV15): RasterDecodedGrayV15 {
  const { width, height, gray } = decoded;
  const scale = Math.min(1, ANALYSIS_MAX_DIMENSION / Math.max(width, height));
  if (scale >= 1) return decoded;
  const targetW = Math.max(8, Math.floor(width * scale));
  const targetH = Math.max(8, Math.floor(height * scale));
  const out = new Uint8Array(targetW * targetH);
  for (let y = 0; y < targetH; y += 1) {
    const srcY0 = Math.floor((y / targetH) * height);
    const srcY1 = Math.max(srcY0 + 1, Math.floor(((y + 1) / targetH) * height));
    for (let x = 0; x < targetW; x += 1) {
      const srcX0 = Math.floor((x / targetW) * width);
      const srcX1 = Math.max(srcX0 + 1, Math.floor(((x + 1) / targetW) * width));
      let sum = 0;
      let count = 0;
      for (let sy = srcY0; sy < srcY1; sy += 1) {
        for (let sx = srcX0; sx < srcX1; sx += 1) {
          sum += gray[sy * width + sx];
          count += 1;
        }
      }
      out[y * targetW + x] = Math.round(sum / count);
    }
  }
  return { width: targetW, height: targetH, gray: out };
}

function rowIsPlain(gray: Uint8Array, width: number, y: number): boolean {
  let sum = 0;
  let sumSq = 0;
  let gradient = 0;
  const base = y * width;
  for (let x = 0; x < width; x += 1) {
    const value = gray[base + x];
    sum += value;
    sumSq += value * value;
    if (x > 0) gradient += Math.abs(value - gray[base + x - 1]);
  }
  const mean = sum / width;
  const std = Math.sqrt(Math.max(0, sumSq / width - mean * mean));
  return std <= PLAIN_ROW_MAX_STD && gradient / (width - 1) <= PLAIN_ROW_MAX_MEAN_GRADIENT;
}

function columnIsPlain(gray: Uint8Array, width: number, height: number, x: number): boolean {
  let sum = 0;
  let sumSq = 0;
  let gradient = 0;
  for (let y = 0; y < height; y += 1) {
    const value = gray[y * width + x];
    sum += value;
    sumSq += value * value;
    if (y > 0) gradient += Math.abs(value - gray[(y - 1) * width + x]);
  }
  const mean = sum / height;
  const std = Math.sqrt(Math.max(0, sumSq / height - mean * mean));
  return std <= PLAIN_ROW_MAX_STD && gradient / (height - 1) <= PLAIN_ROW_MAX_MEAN_GRADIENT;
}

/** Consecutive plain lines (rows or columns) measured from an edge. */
export function measurePlainBandV15(
  raster: RasterDecodedGrayV15,
  edge: RasterPlainBandEdgeV15,
): { bandPx: number; ratio: number } {
  const { width, height, gray } = raster;
  let run = 0;
  if (edge === 'bottom' || edge === 'top') {
    for (let i = 0; i < height; i += 1) {
      const y = edge === 'bottom' ? height - 1 - i : i;
      if (!rowIsPlain(gray, width, y)) break;
      run += 1;
    }
    return { bandPx: run, ratio: run / height };
  }
  for (let i = 0; i < width; i += 1) {
    const x = edge === 'left' ? i : width - 1 - i;
    if (!columnIsPlain(gray, width, height, x)) break;
    run += 1;
  }
  return { bandPx: run, ratio: run / width };
}

/**
 * The overlay panel height the deterministic compositor needs, using
 * its own layout constants (localRasterTypographyV15): safeMargin =
 * max(24, round(min * 0.055)); lineHeight = round(fontSize * 1.25);
 * panel = safeMargin * 2 + lineHeight * lines. The compositor may
 * shrink the font when text wraps, so the entry count is a LOWER
 * bound on the wrapped line count — the requirement never overstates.
 */
export function requiredTypographyPanelPxV15(width: number, height: number, textLines: number): number {
  const minDimension = Math.min(width, height);
  const safeMargin = Math.max(24, Math.round(minDimension * 0.055));
  const fontSize = Math.max(24, Math.round(minDimension * 0.055));
  const lineHeight = Math.round(fontSize * 1.25);
  return safeMargin * 2 + lineHeight * Math.max(1, textLines);
}

function angularDistanceDeg(a: number, b: number): number {
  const diff = Math.abs(((a - b) % 360 + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Clock-hand detection. The dial is located first, not assumed: a
 * bezel is a high-contrast circle, so a gradient ring search over
 * centers near the image center and plausible radii finds it (a
 * generated watch is rarely perfectly centered, and an assumed
 * center measurably corrupts the angles). With the dial anchored,
 * a radial darkness profile inside 78% of the dial radius — short of
 * the rim indices — shows the two hands as dominant peaks. A weak
 * ring or weak peaks mean the scene is not measurable: the caller
 * records 'unmeasurable' rather than guessing.
 *
 * Calibration note (disclosed): the acceptance thresholds below
 * (ring score, peak prominence) were set with the batch-6 R18 sample
 * visible; the pass/fail tolerances (10 degrees, band 5 points) were
 * fixed in the design note beforehand. Synthetic clocks drawn at
 * exact angles are the control for detector accuracy.
 */
const CLOCK_MIN_RING_SCORE = 30;
const CLOCK_MIN_PEAK_PROMINENCE = 22;

function findDialV15(
  gray: Uint8Array,
  width: number,
  height: number,
): { cx: number; cy: number; r: number; score: number } | null {
  const grad = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      grad[y * width + x] = Math.abs(gray[y * width + x + 1] - gray[y * width + x - 1])
        + Math.abs(gray[(y + 1) * width + x] - gray[(y - 1) * width + x]);
    }
  }
  const ringScore = (cx: number, cy: number, r: number): number => {
    let sum = 0;
    let count = 0;
    for (let deg = 0; deg < 360; deg += 2) {
      const rad = (deg * Math.PI) / 180;
      const x = Math.round(cx + r * Math.cos(rad));
      const y = Math.round(cy + r * Math.sin(rad));
      if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) continue;
      sum += grad[y * width + x];
      count += 1;
    }
    return count > 0 ? sum / count : 0;
  };
  const half = Math.min(width, height) / 2;
  const search = Math.round(half * 0.16);
  let best = { cx: width / 2, cy: height / 2, r: 0, score: -1 };
  const scan = (cxFrom: number, cxTo: number, cxStep: number, cyFrom: number, cyTo: number, cyStep: number, rFrom: number, rTo: number, rStep: number) => {
    for (let cx = cxFrom; cx <= cxTo; cx += cxStep) {
      for (let cy = cyFrom; cy <= cyTo; cy += cyStep) {
        for (let r = rFrom; r <= rTo; r += rStep) {
          const score = ringScore(cx, cy, r);
          if (score > best.score) best = { cx, cy, r, score };
        }
      }
    }
  };
  scan(
    Math.round(width / 2 - search), Math.round(width / 2 + search), Math.max(2, Math.round(half / 32)),
    Math.round(height / 2 - search), Math.round(height / 2 + search), Math.max(2, Math.round(half / 32)),
    Math.round(half * 0.28), Math.round(half * 0.62), Math.max(2, Math.round(half / 64)),
  );
  if (best.r > 0) {
    scan(
      best.cx - 8, best.cx + 8, 2, best.cy - 8, best.cy + 8, 2,
      Math.max(8, best.r - 4), best.r + 4, 2,
    );
  }
  return best.score >= CLOCK_MIN_RING_SCORE && best.r > 0 ? best : null;
}

export function detectClockHandsV15(
  raster: RasterDecodedGrayV15,
  spec: RasterClockHandSpecV15,
): RasterDeterministicVisualChecksV15['measurements']['clock'] {
  const { width, height, gray } = raster;
  const dial = findDialV15(gray, width, height);
  if (!dial) return 'unmeasurable';
  const { cx, cy, r: dialRadius } = dial;
  const profile = new Float32Array(360);
  for (let deg = 0; deg < 360; deg += 1) {
    const rad = ((deg - 90) * Math.PI) / 180; // 0 deg = 12 o'clock
    let sum = 0;
    let count = 0;
    for (let r = dialRadius * 0.12; r <= dialRadius * 0.78; r += 1) {
      const x = Math.round(cx + r * Math.cos(rad));
      const y = Math.round(cy + r * Math.sin(rad));
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      sum += 255 - gray[y * width + x];
      count += 1;
    }
    profile[deg] = count > 0 ? sum / count : 0;
  }
  // Circular smoothing over +/-2 degrees.
  const smooth = new Float32Array(360);
  for (let deg = 0; deg < 360; deg += 1) {
    let sum = 0;
    for (let offset = -2; offset <= 2; offset += 1) sum += profile[(deg + offset + 360) % 360];
    smooth[deg] = sum / 5;
  }
  const sorted = [...smooth].sort((a, b) => a - b);
  const baseline = sorted[Math.floor(sorted.length / 2)];
  const peaks: { deg: number; prominence: number }[] = [];
  const suppressed = new Uint8Array(360);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let best = -1;
    let bestValue = -Infinity;
    for (let deg = 0; deg < 360; deg += 1) {
      if (suppressed[deg]) continue;
      if (smooth[deg] > bestValue) {
        bestValue = smooth[deg];
        best = deg;
      }
    }
    if (best < 0) break;
    const prominence = bestValue - baseline;
    if (prominence < CLOCK_MIN_PEAK_PROMINENCE) break;
    peaks.push({ deg: best, prominence });
    for (let offset = -14; offset <= 14; offset += 1) suppressed[(best + offset + 360) % 360] = 1;
  }
  if (peaks.length < 2) return 'unmeasurable';
  const [first, second] = peaks;
  const direct = angularDistanceDeg(first.deg, spec.hourAngleDeg) + angularDistanceDeg(second.deg, spec.minuteAngleDeg);
  const swapped = angularDistanceDeg(second.deg, spec.hourAngleDeg) + angularDistanceDeg(first.deg, spec.minuteAngleDeg);
  const hourPeak = direct <= swapped ? first : second;
  const minutePeak = direct <= swapped ? second : first;
  const hourErrorDeg = angularDistanceDeg(hourPeak.deg, spec.hourAngleDeg);
  const minuteErrorDeg = angularDistanceDeg(minutePeak.deg, spec.minuteAngleDeg);
  return {
    expectedHourDeg: spec.hourAngleDeg,
    expectedMinuteDeg: spec.minuteAngleDeg,
    detectedHourDeg: hourPeak.deg,
    detectedMinuteDeg: minutePeak.deg,
    hourErrorDeg,
    minuteErrorDeg,
    withinTolerance: hourErrorDeg <= HAND_TOLERANCE_DEG && minuteErrorDeg <= HAND_TOLERANCE_DEG,
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export type RasterDeterministicVisualCheckInputV15 = {
  bytes: Uint8Array;
  mimeType: string;
  /** Plan typography zone ('bottom' etc.) when the overlay route applies. */
  typographyZone?: string | null;
  /** Whether deterministic typography will render over this image. */
  requiresDeterministicTypography?: boolean;
  /** Number of exact-text entries (lower bound on wrapped lines). */
  exactTextLines?: number;
  requestedBand?: RasterRequestedPlainBandV15 | null;
  clockSpec?: RasterClockHandSpecV15 | null;
};

export function runRasterDeterministicVisualChecksV15(
  input: RasterDeterministicVisualCheckInputV15,
): RasterDeterministicVisualChecksV15 {
  const wantsZone = Boolean(input.requiresDeterministicTypography)
    && typeof input.typographyZone === 'string'
    && ['bottom', 'top', 'left', 'right'].includes(input.typographyZone);
  const wantsBand = Boolean(input.requestedBand);
  const wantsClock = Boolean(input.clockSpec);
  if (!wantsZone && !wantsBand && !wantsClock) return NOT_APPLICABLE;

  const isJpeg = input.mimeType.toLowerCase().includes('jpeg') || input.mimeType.toLowerCase().includes('jpg')
    || (input.bytes.length >= 2 && input.bytes[0] === 0xff && input.bytes[1] === 0xd8);
  const decoded = isJpeg ? decodeJpegToGrayV15(input.bytes) : null;
  if (!decoded) {
    return {
      status: 'unsupported',
      defectCodes: [],
      measurements: { typographyZone: null, requestedBand: null, clock: null },
    };
  }
  const raster = downscaleGray(decoded);
  const defectCodes: string[] = [];
  const measurements: RasterDeterministicVisualChecksV15['measurements'] = {
    typographyZone: null,
    requestedBand: null,
    clock: null,
  };

  if (wantsZone) {
    const edge = input.typographyZone as RasterPlainBandEdgeV15;
    const { bandPx } = measurePlainBandV15(raster, edge);
    // Measure in original-image pixels: the panel requirement is
    // defined on the delivered image, so scale the run back up.
    const dimension = edge === 'bottom' || edge === 'top' ? decoded.height : decoded.width;
    const rasterDimension = edge === 'bottom' || edge === 'top' ? raster.height : raster.width;
    const measuredPx = Math.round((bandPx / rasterDimension) * dimension);
    const requiredPx = requiredTypographyPanelPxV15(decoded.width, decoded.height, input.exactTextLines ?? 1);
    const sufficient = measuredPx >= requiredPx;
    measurements.typographyZone = { edge, requiredPx, measuredPx, sufficient };
    if (!sufficient) defectCodes.push('TYPOGRAPHY_ZONE_PLAIN_INSUFFICIENT');
  }

  if (wantsBand && input.requestedBand) {
    const { ratio } = measurePlainBandV15(raster, input.requestedBand.edge);
    const sufficient = ratio >= input.requestedBand.ratio - BAND_TOLERANCE;
    measurements.requestedBand = {
      edge: input.requestedBand.edge,
      requestedRatio: input.requestedBand.ratio,
      measuredRatio: Math.round(ratio * 1000) / 1000,
      sufficient,
    };
    if (!sufficient) defectCodes.push('REQUESTED_PLAIN_BAND_INSUFFICIENT');
  }

  if (wantsClock && input.clockSpec) {
    // The clock check runs on the FULL-resolution raster: thin hands
    // blur away under downscaling and the peaks shift measurably
    // (validated on the batch-6 watch sample). Bands are thick
    // structures and are unaffected, so they use the downscaled
    // raster above.
    const clock = detectClockHandsV15(decoded, input.clockSpec);
    measurements.clock = clock;
    if (clock !== 'unmeasurable' && clock !== null && !clock.withinTolerance) {
      defectCodes.push('CLOCK_HAND_ANGLE_MISMATCH');
    }
  }

  return { status: 'measured', defectCodes, measurements };
}

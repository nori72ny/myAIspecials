import { describe, expect, it } from 'vitest';
import { decodeJpegToGrayV15 } from './rasterJpegDecodeV15';
import {
  CLOCK_CORRECT_JPEG_B64,
  COLOR_HALVES_JPEG_B64,
  GRAY_GRADIENT_JPEG_B64,
  fixtureBytes,
} from './rasterDeterministicVisualChecksV15.fixtures';

describe('rasterJpegDecodeV15', () => {
  it('decodes a grayscale JPEG with exact gradient values', () => {
    const decoded = decodeJpegToGrayV15(fixtureBytes(GRAY_GRADIENT_JPEG_B64));
    expect(decoded).not.toBeNull();
    expect(decoded!.width).toBe(64);
    expect(decoded!.height).toBe(48);
    // Drawn as luminance = x * 4.
    expect(Math.abs(decoded!.gray[24 * 64 + 10] - 40)).toBeLessThanOrEqual(3);
    expect(Math.abs(decoded!.gray[24 * 64 + 60] - 240)).toBeLessThanOrEqual(3);
  });

  it('decodes a 4:2:0 color JPEG and keeps the luma halves', () => {
    const decoded = decodeJpegToGrayV15(fixtureBytes(COLOR_HALVES_JPEG_B64));
    expect(decoded).not.toBeNull();
    expect(decoded!.width).toBe(64);
    expect(decoded!.gray[24 * 64 + 8]).toBeLessThanOrEqual(3);
    expect(decoded!.gray[24 * 64 + 56]).toBeGreaterThanOrEqual(252);
  });

  it('decodes a full photo-size JPEG (the drawn clock fixture)', () => {
    const decoded = decodeJpegToGrayV15(fixtureBytes(CLOCK_CORRECT_JPEG_B64));
    expect(decoded).not.toBeNull();
    expect(decoded!.width).toBe(512);
    expect(decoded!.height).toBe(512);
    let sum = 0;
    for (const value of decoded!.gray) sum += value;
    const mean = sum / decoded!.gray.length;
    expect(mean).toBeGreaterThan(150);
    expect(mean).toBeLessThan(250);
  });

  it('returns null for non-JPEG bytes and truncated data instead of throwing', () => {
    expect(decodeJpegToGrayV15(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(decodeJpegToGrayV15(new Uint8Array(0))).toBeNull();
    const truncated = fixtureBytes(CLOCK_CORRECT_JPEG_B64).slice(0, 120);
    expect(decodeJpegToGrayV15(truncated)).toBeNull();
  });
});

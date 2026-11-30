import { describe, expect, it, vi } from 'vitest';
import {
  detectClockHandsV15,
  extractClockHandSpecV15,
  extractRequestedPlainBandV15,
  measurePlainBandV15,
  requiredTypographyPanelPxV15,
  runRasterDeterministicVisualChecksV15,
} from './rasterDeterministicVisualChecksV15';
import type { RasterDecodedGrayV15 } from './rasterJpegDecodeV15';
import { critiqueCloudflareRasterSemanticV15 } from './cloudflareRasterSemanticCriticV15';
import {
  BAND_30_JPEG_B64,
  CLOCK_CORRECT_JPEG_B64,
  CLOCK_OFF_JPEG_B64,
  fixtureBytes,
} from './rasterDeterministicVisualChecksV15.fixtures';

const R18_PROMPT = '白い文字盤の腕時計の商品写真。針は短針と長針の2本だけ。短針は10の位置、長針は2の位置を指す。文字盤は棒のインデックスだけ。ベルトは黒に近い濃い焦げ茶色の革。秒針なし。文字盤に数字なし・ロゴなし・文字なし。';
const C02_PROMPT = 'マスコット風の茶トラ猫が、カフェのテラス席の前で座っているイラスト。背景は植物と木のフェンスだけ。下部の約3分の1は白い無地の帯で、何も描かれていない。帯は画像の下端まで続き、帯の境界は水平でまっすぐ。場面の中は文字なし・記号なし。看板そのものがない。';

describe('request extraction', () => {
  it('extracts dial-numeral hand positions from the R18 request form', () => {
    expect(extractClockHandSpecV15(R18_PROMPT)).toEqual({ hourAngleDeg: 300, minuteAngleDeg: 60 });
  });

  it('extracts clock-time hand positions with real clock geometry', () => {
    expect(extractClockHandSpecV15('腕時計の文字盤は10時10分を指している。'))
      .toEqual({ hourAngleDeg: 305, minuteAngleDeg: 60 });
    expect(extractClockHandSpecV15('A watch showing 3:30 on its dial.'))
      .toEqual({ hourAngleDeg: 105, minuteAngleDeg: 180 });
  });

  it('does not extract a time without a clock context', () => {
    expect(extractClockHandSpecV15('会議は10:30から始まる。')).toBeNull();
    expect(extractClockHandSpecV15('猫のイラスト。')).toBeNull();
  });

  it('extracts a stated plain band only with direction, fraction, and band context together', () => {
    expect(extractRequestedPlainBandV15(C02_PROMPT)).toEqual({ edge: 'bottom', ratio: 1 / 3 });
    expect(extractRequestedPlainBandV15('画像の下部3分の1（高さの約33%）全体が暗い無地の帯で、何も描かれていない。'))
      .toEqual({ edge: 'bottom', ratio: 1 / 3 });
    // A fraction without a band context is not a band requirement.
    expect(extractRequestedPlainBandV15('猫のイラスト。3分の1くらい笑っている。')).toBeNull();
    // A band without a stated share is not measurable.
    expect(extractRequestedPlainBandV15('下部に白い無地の帯がある。')).toBeNull();
  });
});

describe('plain band measurement', () => {
  function rasterWithBand(size: number, bandRows: number): RasterDecodedGrayV15 {
    const gray = new Uint8Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        gray[y * size + x] = y >= size - bandRows ? 250 : (x % 2 === 0 ? 40 : 200);
      }
    }
    return { width: size, height: size, gray };
  }

  it('measures the plain run from the requested edge', () => {
    const raster = rasterWithBand(100, 30);
    expect(measurePlainBandV15(raster, 'bottom')).toEqual({ bandPx: 30, ratio: 0.3 });
    expect(measurePlainBandV15(raster, 'top').bandPx).toBe(0);
  });

  it('derives the overlay panel requirement from the compositor constants', () => {
    expect(requiredTypographyPanelPxV15(1024, 1024, 2)).toBe(252);
    expect(requiredTypographyPanelPxV15(1024, 1024, 1)).toBe(182);
    expect(requiredTypographyPanelPxV15(512, 512, 2)).toBe(126);
  });
});

describe('clock hand detection on drawn rasters', () => {
  function drawClock(size: number, hourDeg: number, minuteDeg: number): RasterDecodedGrayV15 {
    const gray = new Uint8Array(size * size).fill(235);
    const cx = size / 2;
    const cy = size / 2;
    const radius = size * 0.32;
    const plot = (x: number, y: number, value: number) => {
      if (x >= 0 && y >= 0 && x < size && y < size) gray[Math.round(y) * size + Math.round(x)] = value;
    };
    for (let deg = 0; deg < 360; deg += 0.25) {
      const rad = (deg * Math.PI) / 180;
      for (let t = -1.5; t <= 1.5; t += 1) plot(cx + (radius + t) * Math.cos(rad), cy + (radius + t) * Math.sin(rad), 110);
    }
    const hand = (degValue: number, length: number, widthPx: number) => {
      const rad = ((degValue - 90) * Math.PI) / 180;
      for (let r = 0; r <= length; r += 0.5) {
        for (let t = -widthPx / 2; t <= widthPx / 2; t += 1) {
          plot(cx + r * Math.cos(rad) - t * Math.sin(rad), cy + r * Math.sin(rad) + t * Math.cos(rad), 80);
        }
      }
    };
    hand(hourDeg, radius * 0.55, 5);
    hand(minuteDeg, radius * 0.82, 4);
    return { width: size, height: size, gray };
  }

  it('finds hands drawn at the requested angles', () => {
    const clock = detectClockHandsV15(drawClock(256, 300, 60), { hourAngleDeg: 300, minuteAngleDeg: 60 });
    expect(clock).not.toBe('unmeasurable');
    if (clock === 'unmeasurable' || clock === null) return;
    expect(clock.hourErrorDeg).toBeLessThanOrEqual(5);
    expect(clock.minuteErrorDeg).toBeLessThanOrEqual(5);
    expect(clock.withinTolerance).toBe(true);
  });

  it('flags a minute hand drawn 15 degrees off', () => {
    const clock = detectClockHandsV15(drawClock(256, 300, 75), { hourAngleDeg: 300, minuteAngleDeg: 60 });
    expect(clock).not.toBe('unmeasurable');
    if (clock === 'unmeasurable' || clock === null) return;
    expect(clock.minuteErrorDeg).toBeGreaterThan(10);
    expect(clock.withinTolerance).toBe(false);
  });

  it('reports unmeasurable for a scene without a dial', () => {
    const blank: RasterDecodedGrayV15 = { width: 64, height: 64, gray: new Uint8Array(64 * 64).fill(200) };
    expect(detectClockHandsV15(blank, { hourAngleDeg: 300, minuteAngleDeg: 60 })).toBe('unmeasurable');
  });
});

describe('runRasterDeterministicVisualChecksV15', () => {
  it('is not applicable when the request states nothing measurable', () => {
    const result = runRasterDeterministicVisualChecksV15({
      bytes: fixtureBytes(CLOCK_CORRECT_JPEG_B64),
      mimeType: 'image/jpeg',
    });
    expect(result.status).toBe('not-applicable');
    expect(result.defectCodes).toEqual([]);
  });

  it('reports unsupported for formats the decoder does not cover', () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const result = runRasterDeterministicVisualChecksV15({
      bytes: pngHeader,
      mimeType: 'image/png',
      clockSpec: { hourAngleDeg: 300, minuteAngleDeg: 60 },
    });
    expect(result.status).toBe('unsupported');
    expect(result.defectCodes).toEqual([]);
  });

  it('passes a correctly drawn clock and flags a 15-degree minute error', () => {
    const spec = { hourAngleDeg: 300, minuteAngleDeg: 60 };
    const correct = runRasterDeterministicVisualChecksV15({
      bytes: fixtureBytes(CLOCK_CORRECT_JPEG_B64),
      mimeType: 'image/jpeg',
      clockSpec: spec,
    });
    expect(correct.status).toBe('measured');
    expect(correct.defectCodes).toEqual([]);
    const off = runRasterDeterministicVisualChecksV15({
      bytes: fixtureBytes(CLOCK_OFF_JPEG_B64),
      mimeType: 'image/jpeg',
      clockSpec: spec,
    });
    expect(off.defectCodes).toEqual(['CLOCK_HAND_ANGLE_MISMATCH']);
    expect(off.measurements.clock).toMatchObject({ minuteErrorDeg: 15 });
  });

  it('measures the drawn 30% band against stated shares and the overlay panel', () => {
    const bytes = fixtureBytes(BAND_30_JPEG_B64);
    const third = runRasterDeterministicVisualChecksV15({
      bytes,
      mimeType: 'image/jpeg',
      requestedBand: { edge: 'bottom', ratio: 1 / 3 },
      requiresDeterministicTypography: true,
      typographyZone: 'bottom',
      exactTextLines: 2,
    });
    expect(third.measurements.requestedBand).toMatchObject({ sufficient: true });
    expect(Math.abs(third.measurements.requestedBand!.measuredRatio - 0.3)).toBeLessThanOrEqual(0.01);
    expect(third.measurements.typographyZone).toMatchObject({ requiredPx: 126, sufficient: true });
    const half = runRasterDeterministicVisualChecksV15({
      bytes,
      mimeType: 'image/jpeg',
      requestedBand: { edge: 'bottom', ratio: 0.5 },
    });
    expect(half.defectCodes).toEqual(['REQUESTED_PLAIN_BAND_INSUFFICIENT']);
  });
});

describe('critic merge of deterministic visual codes', () => {
  const ENV: NodeJS.ProcessEnv = {
    CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    CLOUDFLARE_API_TOKEN: 'x'.repeat(36),
  };

  function envelope(result: unknown) {
    return new Response(JSON.stringify({
      success: true,
      result,
      ...(Array.isArray(result) ? {
        result_info: { count: result.length, page: 1, per_page: 20, total_count: result.length },
      } : {}),
      errors: [],
      messages: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }

  function cleanFetch() {
    const answer = JSON.stringify({
      promptAdherence: [],
      composition: [],
      subjectIntegrity: [],
      styleExecution: [],
      textHandling: [],
      artifactControl: [],
      professionalUsefulness: [],
      safetyPassed: true,
      safetyIssues: [],
      summary: 'Clean.',
    });
    return vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(envelope({
        result: { answer, caption: null, finish_reason: 'stop', metrics: {}, objects: null, points: null, reasoning: null },
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, neurons: 12.5 },
      }));
  }

  const pngBytes = () => {
    const bytes = Buffer.alloc(96);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
    return bytes;
  };

  it('a fatal clock code rejects an otherwise clean verdict and is echoed for calibration', async () => {
    const visualChecks = {
      status: 'measured' as const,
      defectCodes: ['CLOCK_HAND_ANGLE_MISMATCH'],
      measurements: { typographyZone: null, requestedBand: null, clock: null },
    };
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: R18_PROMPT,
      bytes: pngBytes(),
      mimeType: 'image/png',
      visualChecks,
    }, ENV, cleanFetch() as unknown as typeof fetch);
    expect(result.passed).toBe(false);
    expect(result.fatalDefects).toContain('promptAdherence:CLOCK_HAND_ANGLE_MISMATCH');
    expect(result.defectCodes.promptAdherence).toContain('CLOCK_HAND_ANGLE_MISMATCH');
    expect(result.scores.promptAdherence).toBe(2);
    expect(result.visualChecks).toEqual(visualChecks);
  });

  it('a counted band code lowers composition without rejecting a clean verdict', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: C02_PROMPT,
      bytes: pngBytes(),
      mimeType: 'image/png',
      visualChecks: {
        status: 'measured',
        defectCodes: ['REQUESTED_PLAIN_BAND_INSUFFICIENT'],
        measurements: { typographyZone: null, requestedBand: null, clock: null },
      },
    }, ENV, cleanFetch() as unknown as typeof fetch);
    expect(result.passed).toBe(true);
    expect(result.scores.composition).toBe(3);
    expect(result.fatalDefects).toEqual([]);
  });
});

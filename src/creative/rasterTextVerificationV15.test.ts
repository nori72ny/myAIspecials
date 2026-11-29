import { describe, expect, it } from 'vitest';
import {
  verifyRasterTextDeterministicV15,
  verifyRasterTextWithLocalOcrV15,
} from './rasterTextVerificationV15.js';

describe('rasterTextVerificationV15', () => {
  it('requires nothing when no exact text is requested', () => {
    expect(verifyRasterTextDeterministicV15({ exactText: [], route: 'direct', ocrText: null }))
      .toMatchObject({ status: 'not-required', defectCodes: [] });
    expect(verifyRasterTextDeterministicV15({ exactText: ['  '], route: 'overlay', overlayLines: null }))
      .toMatchObject({ status: 'not-required', defectCodes: [] });
  });

  it('defers on the overlay route before the composite exists', () => {
    expect(verifyRasterTextDeterministicV15({ exactText: ['星空の図書館'], route: 'overlay', overlayLines: null }))
      .toMatchObject({ status: 'deferred-to-overlay', defectCodes: [] });
  });

  it('verifies composited overlay lines against the requested strings', () => {
    expect(verifyRasterTextDeterministicV15({
      exactText: ['星空の図書館', '山田花子'], route: 'overlay', overlayLines: ['星空の図書館', '山田花子'],
    })).toMatchObject({ status: 'verified', defectCodes: [] });
    // Wrapped lines still verify: the joined composite covers each string.
    expect(verifyRasterTextDeterministicV15({
      exactText: ['星空の図書館'], route: 'overlay', overlayLines: ['星空の', '図書館'],
    })).toMatchObject({ status: 'verified', defectCodes: [] });
  });

  it('fails overlay composites that dropped or altered a string (fatal)', () => {
    expect(verifyRasterTextDeterministicV15({
      exactText: ['星空の図書館'], route: 'overlay', overlayLines: [],
    })).toMatchObject({ status: 'missing', defectCodes: ['TEXT_REQUIRED_MISSING'] });
    expect(verifyRasterTextDeterministicV15({
      exactText: ['星空の図書館'], route: 'overlay', overlayLines: ['星空の図書室'],
    })).toMatchObject({ status: 'mismatch', defectCodes: ['TEXT_REQUIRED_MISMATCH'] });
  });

  it('fails closed on the direct route without an OCR reading (fatal)', () => {
    expect(verifyRasterTextDeterministicV15({ exactText: ['営業中'], route: 'direct', ocrText: null }))
      .toMatchObject({ status: 'unverified', defectCodes: ['TEXT_UNVERIFIED'] });
  });

  it('verifies direct-route text only from the local OCR reading', () => {
    expect(verifyRasterTextDeterministicV15({ exactText: ['営業中'], route: 'direct', ocrText: '営業中です' }))
      .toMatchObject({ status: 'verified', defectCodes: [] });
    expect(verifyRasterTextDeterministicV15({ exactText: ['営業中'], route: 'direct', ocrText: '営業日' }))
      .toMatchObject({ status: 'mismatch', defectCodes: ['TEXT_REQUIRED_MISMATCH'] });
    expect(verifyRasterTextDeterministicV15({ exactText: ['営業中'], route: 'direct', ocrText: '  ' }))
      .toMatchObject({ status: 'missing', defectCodes: ['TEXT_REQUIRED_MISSING'] });
  });

  it('treats an OCR provider failure as unverified, never as a pass', async () => {
    const result = await verifyRasterTextWithLocalOcrV15({
      exactText: ['営業中'],
      bytes: Buffer.from('x'),
      mimeType: 'image/png',
      ocrProvider: async () => { throw new Error('engine unavailable'); },
    });
    expect(result).toMatchObject({ status: 'unverified', defectCodes: ['TEXT_UNVERIFIED'] });
  });
});

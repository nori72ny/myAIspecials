import { describe, expect, it } from 'vitest';
import { isCitationMarkerOnly, stripOrphanCitationMarkerLines } from './agentCitationMarkers.js';

describe('agentCitationMarkers (production defect 2026-12-17)', () => {
  it('recognises both marker shapes, full-width digits included', () => {
    expect(isCitationMarkerOnly('[1]')).toBe(true);
    expect(isCitationMarkerOnly('【1】')).toBe(true);
    expect(isCitationMarkerOnly('【１】。')).toBe(true);
    expect(isCitationMarkerOnly('[1]【2】')).toBe(true);
    expect(isCitationMarkerOnly('本文です【1】')).toBe(false);
    expect(isCitationMarkerOnly('---')).toBe(false);
    expect(isCitationMarkerOnly('')).toBe(false);
  });

  it('removes marker-only lines but keeps attached citations', () => {
    const body = '結論です。【1】\n\n- 要点です。【1】\n- 【1】\n【1】';
    expect(stripOrphanCitationMarkerLines(body)).toBe('結論です。【1】\n\n- 要点です。【1】');
  });

  it('leaves a body without orphan markers untouched', () => {
    const body = '結論です。[1]\n\n出典\n- 記事 (https://example.com/a)';
    expect(stripOrphanCitationMarkerLines(body)).toBe(body);
  });
});

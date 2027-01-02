import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Home order unification (UI/UX round 9, 2027-01-02): desktop
 * showed heading -> composer -> starter chips while phones
 * reversed it to chips -> voice guide -> composer (composition
 * axis 6.8, rounds 7-9). Below 640px the composer now takes
 * order 2 with the auto top margin and the chips order 3, 12px
 * below it; the safe-area bottom space moves to a chips bottom
 * margin so the chip container height is unchanged (390x844
 * stays 92px). The same round shortened the placeholder to one
 * line at 320px, folded the tagline into the home description,
 * and made the voice guide a one-line summary with the full
 * old-name/English phrases in the fold.
 */
const root = resolve(process.cwd(), 'src');
const functionalCss = readFileSync(resolve(root, 'origin-functional-ui.css'), 'utf8');
const app = readFileSync(resolve(root, 'App.tsx'), 'utf8');
const i18n = readFileSync(resolve(root, 'i18n.ts'), 'utf8');
const voiceBar = readFileSync(resolve(root, 'components/VoiceConversationBar.tsx'), 'utf8');

describe('ORIGIN home order unification (round 9)', () => {
  it('orders composer before chips below 640px, matching desktop', () => {
    const start = functionalCss.indexOf('round 9 (2027-01-02) P0');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = functionalCss.slice(start);
    expect(block).toContain('@media (max-width: 639px)');
    expect(block).toMatch(/\[data-testid="origin-starter-chips"\] \{\s+order: 3;/);
    expect(block).toMatch(/origin-home-composer\.w-full:nth-of-type\(2\)[^}]*order: 2;/s);
    expect(block).toContain('margin-top: auto !important;');
    expect(block).toContain('margin-bottom: max(24px, env(safe-area-inset-bottom, 0px));');
  });

  it('keeps functional CSS within the design-token-lock !important budget', () => {
    // Unlayered author CSS beats Tailwind's layered utilities, so
    // !important is only needed against origin-top-ui.css rules
    // that pin the same property with !important (2027-01-02:
    // 75 -> 23, budget 45, never raise the budget).
    const count = (functionalCss.match(/!important/g) ?? []).length;
    expect(count).toBeLessThanOrEqual(45);
  });

  it('keeps the placeholder to one short line and folds the tagline in', () => {
    expect(i18n).toContain("homePlaceholder: '何を手伝いましょうか？'");
    expect(i18n).toContain("homeDescription: '頼むだけで、実行・作成・自動化まで進めます。'");
    expect(app).not.toContain('origin-role-line');
    expect(app).not.toContain('ORIGIN：実行・作成・自動化');
  });

  it('keeps the voice guide one-line with old names reachable in the fold', () => {
    expect(voiceBar).toContain('音声で始める：「ハイ、ピクセル」');
    expect(voiceBar).toContain('／終わる：「バイバイ、ピクセル」');
    expect(voiceBar).toContain('「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」');
    expect(voiceBar).toContain('voice-conversation-guide-detail');
    expect(voiceBar).not.toContain('終了できます（「ハイ、のりん」');
  });
});

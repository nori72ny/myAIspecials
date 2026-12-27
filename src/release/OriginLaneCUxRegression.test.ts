import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Lane C UX pass (2026-12-16, external 3-company inspection
 * 51-54): typography, the unified Orin speech bubble, layout /
 * contrast, and per-device behaviour (phone / tablet / PC,
 * 100dvh, software keyboard, landscape, tap targets). These
 * pins keep the measured fixes from regressing; the values
 * themselves are documented at each declaration site.
 */
const root = resolve(process.cwd(), 'src');
const indexCss = readFileSync(resolve(root, 'index.css'), 'utf8');
const topUi = readFileSync(resolve(root, 'origin-top-ui.css'), 'utf8');
const mainTsx = readFileSync(resolve(root, 'main.tsx'), 'utf8');
const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const sidebar = readFileSync(resolve(root, 'components/personal/OriginSidebar.tsx'), 'utf8');
const appTsx = readFileSync(resolve(root, 'App.tsx'), 'utf8');

describe('ORIGIN lane C UX regression boundary', () => {
  it('loads the Noto 600 weight so semibold does not collapse to bold', () => {
    // Boot-load diet (2026-12-27): font sheets moved to the async
    // ./bootFonts chunk so ~745KB of swap-display CSS leaves the
    // render-blocking path; the weight set itself is unchanged.
    const bootFonts = readFileSync(resolve(root, 'bootFonts.ts'), 'utf8');
    expect(bootFonts).toContain("import '@fontsource/noto-sans-jp/600.css';");
    expect(mainTsx).toContain("import('./bootFonts')");
    expect(mainTsx).not.toContain('@fontsource/');
    // M PLUS Rounded 1c has no 600 face in the family
    // (100/300/400/500/700/800/900), so brand semibold
    // resolving to 700 is a family limit, not a missing import.
    expect(bootFonts).not.toContain("m-plus-rounded-1c/600.css");
  });

  it('keeps secondary text at the 13px floor in the top UI sheet', () => {
    // index.css canon: 12px and below are outside the type
    // scale. The Orin panel and gesture captions carried
    // 11-12px text before this pass.
    expect(topUi).not.toContain('font-size: 11px;');
    expect(topUi).not.toContain('font-size: 12px;');
  });

  it('keeps placeholder and operable-border contrast at or above the floors', () => {
    // Placeholder 0.51: 5.27:1 on --bg-primary (was 4.45:1).
    expect(indexCss).toContain('--text-placeholder: oklch(0.51 0.010 258);');
    // Operable border 0.64: 3.08:1 on --bg-primary (was 1.83:1);
    // dark ground equivalent 0.51 (was 2.05:1).
    expect(indexCss).toContain('--border-strong: oklch(0.64 0.010 258);');
    expect(indexCss).toContain('--border-strong: oklch(0.51 0.012 260);');
    // Dividers keep the hairline canon.
    expect(indexCss).toContain('--border-default: oklch(0.88 0.010 85);');
  });

  it('shrinks the layout viewport for the software keyboard on Android Chrome', () => {
    expect(indexHtml).toContain('interactive-widget=resizes-content');
    expect(indexHtml).toContain('viewport-fit=cover');
  });

  it('gives every sidebar row a 44px tap target and lets the sidebar scroll', () => {
    expect(sidebar).not.toContain('flex h-10 w-full');
    // 7 rows after lane A added the artifacts destination (2026-12-16 integration).
    expect(sidebar.match(/flex h-11 min-h-11 w-full/g)?.length).toBe(7);
    expect(sidebar).toContain('overflow-y-auto');
  });

  it('fits short landscape viewports instead of applying desktop geometry', () => {
    const landscape = topUi.slice(topUi.indexOf('@media (orientation: landscape) and (max-height: 500px)'));
    expect(landscape).toContain('width: 56px !important;');
    expect(landscape).toContain('.origin-app main .origin-home-intro h1');
    expect(landscape).toContain('font-size: 24px !important;');
  });

  it('respects the side safe areas in landscape (header and presence row)', () => {
    expect(topUi).toContain('padding-left: max(12px, env(safe-area-inset-left, 0px)) !important;');
    expect(topUi).toContain('env(safe-area-inset-right, 0px)');
    expect(indexCss).toContain('padding-left: env(safe-area-inset-left, 0px);');
  });

  it('keeps brand-button labels cream on navy in every theme (preview residual 2026-12-16)', () => {
    // Dark --text-on-accent is near-black (tuned for the light-blue
    // dark accent); selected settings options wear the brand navy,
    // so the label colour is pinned to the cream.
    expect(indexCss).toContain('.origin-brand-button { background: var(--brand-navy); color: var(--brand-cream); }');
  });

  it('blurs Orin and the gesture button behind the open add menu (preview residual 2026-12-16)', () => {
    expect(topUi).toContain('body:has(.origin-add-menu[open]) .origin-orin-presence');
    expect(topUi).toContain('body:has(.origin-add-menu[open]) .origin-gesture');
    expect(topUi).toContain('filter: blur(3px);');
  });

  it('shares the tall-phone home void above the heading (preview residual 2026-12-16)', () => {
    expect(topUi).toContain('margin-top: clamp(16px, 10dvh, 96px) !important;');
  });

  it('retreats the gesture chrome behind panel, drawer and modal (Orin re-inspection P0)', () => {
    // Defects 1+3+5: the fixed gesture pill covered the Orin
    // panel art/intro/close, the history drawer, and showed
    // through modal scrims (pointer at z-9999).
    expect(topUi).toContain('body:has(.origin-orin-panel) .origin-gesture,');
    expect(topUi).toContain('body:has([data-testid="history-drawer"]) .origin-gesture,');
    expect(topUi).toContain('body:has([aria-modal="true"]) .origin-gesture {');
    expect(topUi).toContain('--z-gesture-pointer: 45;');
    expect(topUi).not.toContain('z-index: 9999;');
    expect(topUi).toContain('z-index: var(--z-panel);');
  });

  it('pins dark contrast for the conversation pill and Orin card (Orin re-inspection P0)', () => {
    // Defect 2: a generic dark first-child rule forced secondary
    // grey (1.06:1) onto the light-blue conversation pill.
    expect(indexCss).toContain(':not(.origin-conversation-entry):not(.origin-orin-presence__tap)');
    expect(topUi).toContain(':root[data-theme="dark"] .origin-conversation-entry__pill {');
    expect(topUi).toContain(':root[data-theme="dark"] .origin-orin-presence__name {');
    expect(topUi).toContain(':root[data-theme="dark"] .origin-orin-presence__status {');
  });

  it('anchors the history drawer to its toggle (Orin re-inspection P0)', () => {
    // Defect 3: header-anchored top-16 could cover the button.
    expect(appTsx).toContain('top-[calc(100%+8px)]');
    expect(appTsx).not.toContain('absolute right-3 top-16');
  });

  it('makes Orin art and name/status one card with no gap (Orin re-inspection P0)', () => {
    // Defect 4: art and pill floated apart with a 10px gap.
    const unitRule = topUi.match(/\.origin-orin-presence__unit \{[^}]*\}/)?.[0] ?? '';
    expect(unitRule).toContain('gap: 0;');
    expect(unitRule).toContain('background: var(--bg-surface);');
  });

  it('defines the presence pulse keyframes the panel dots already referenced', () => {
    expect(topUi).toContain('@keyframes origin-orin-presence-pulse');
    expect(topUi).toContain('animation: origin-orin-presence-pulse 1.6s ease-in-out infinite;');
  });
});

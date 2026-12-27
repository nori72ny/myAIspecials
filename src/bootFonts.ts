// Boot-load diet (2026-12-27): the @fontsource sheets are loaded as an
// async chunk (dynamic import from main.tsx, after first render)
// instead of static imports in the entry. Eight weights × ~125
// unicode-range faces made ~745KB raw / ~246KB gzip of CSS that the
// browser had to download and parse before first paint, even though
// every face is font-display: swap — i.e. text is explicitly allowed
// to paint in a fallback font and swap when the face arrives. Keeping
// the sheets render-blocking therefore bought nothing but a later
// FCP. The faces, weights and subsets are unchanged; only the
// delivery timing moves off the critical path. Glyph subset files
// still download on demand per unicode-range.
import '@fontsource/m-plus-rounded-1c/400.css';
import '@fontsource/m-plus-rounded-1c/500.css';
import '@fontsource/m-plus-rounded-1c/700.css';
import '@fontsource/m-plus-rounded-1c/800.css';
import '@fontsource/noto-sans-jp/400.css';
import '@fontsource/noto-sans-jp/500.css';
// 600 (font-semibold) must be loaded explicitly: without it the
// browser's font matching resolves 600 to the 700 face (body sets
// font-synthesis: none), so every semibold label rendered as bold
// and the 500/600/700 hierarchy collapsed (lane C, 2026-12-16).
import '@fontsource/noto-sans-jp/600.css';
import '@fontsource/noto-sans-jp/700.css';

export {};

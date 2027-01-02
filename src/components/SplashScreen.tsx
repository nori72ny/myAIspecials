import { useCallback, useEffect, useRef, useState } from 'react';
import OriginBrandLockup from './OriginBrandLockup';
import './splash-brand.css';

export interface SplashScreenProps {
  /** True once the main screen behind the splash is ready to be used. */
  ready?: boolean;
  oncePerSession?: boolean;
}

const SESSION_KEY = 'origin_personal_splash_seen_v1';
const STARTUP_BRAND_MARK_SRC = '/brand/origin-ribbon-o.webp?v=ribbon-20261122';
const STARTUP_BRAND_MARK_DARK_SRC = '/brand/origin-ribbon-o-dark.webp?v=ribbon-20261122';

/**
 * Minimum brand display, counted from navigation start — not from
 * React mount (boot-load diet, 2026-12-27). The pre-mount boot splash
 * in index.html already shows the same mark + 読み込んでいます from
 * the first paint, so on any launch where JS/CSS took longer than
 * this to arrive the brand moment has already happened and the React
 * splash must not restart a second 900ms wait that blocks input.
 * On a fast/cached launch the entrance sequence (~800ms, see
 * splash-brand.css) still gets its run before the handoff.
 */
export const SPLASH_MIN_DISPLAY_MS = 900;
/** Reduced motion shows the lockup statically, only briefly. */
export const SPLASH_REDUCED_MIN_DISPLAY_MS = 400;
/** Fail-safe: the splash always closes by this point, ready or not. */
export const SPLASH_FAILSAFE_MS = 2800;
/** Matches the fade-out transition in splash-brand.css. */
export const SPLASH_FADE_MS = 240;

function shouldShowSplash(oncePerSession: boolean): boolean {
  if (!oncePerSession) return true;
  try {
    if (window.sessionStorage.getItem(SESSION_KEY) === '1') return false;
    window.sessionStorage.setItem(SESSION_KEY, '1');
  } catch {
    // Storage can be unavailable in privacy-restricted environments; showing the splash is safe.
  }
  return true;
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

type SplashPhase = 'showing' | 'leaving' | 'hidden';

export default function SplashScreen({ ready = false, oncePerSession = true }: SplashScreenProps) {
  const [phase, setPhase] = useState<SplashPhase>(() => (shouldShowSplash(oncePerSession) ? 'showing' : 'hidden'));
  const startedAtRef = useRef(0);
  if (startedAtRef.current === 0) startedAtRef.current = Date.now();

  const beginLeaving = useCallback(() => {
    setPhase((current) => (current === 'showing' ? 'leaving' : current));
  }, []);

  useEffect(() => {
    if (phase !== 'showing') return;
    // Elapsed counts from navigation start so the boot splash in
    // index.html and this overlay share one brand-display budget.
    // performance.now() is ms since timeOrigin (navigation start);
    // fall back to mount-relative time where it is unavailable.
    const navElapsed = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now() - startedAtRef.current;
    const elapsed = Math.max(navElapsed, Date.now() - startedAtRef.current);
    const minDisplayMs = prefersReducedMotion() ? SPLASH_REDUCED_MIN_DISPLAY_MS : SPLASH_MIN_DISPLAY_MS;
    // The splash is a brand timer from navigation start, not a
    // readiness gate (boot-load diet, 2026-12-27): the top screen's
    // DOM commits in the same render as this overlay, and the 240ms
    // fade crossfades to it, so waiting for the double-rAF `ready`
    // signal only stretched the overlay by however long the main
    // thread was busy (measured +0.8-1.5s past the budget under CPU
    // contention) without changing what the user sees. `ready` is
    // kept in the API for callers, and SPLASH_FAILSAFE_MS remains
    // the documented hard cap the budget sits well inside.
    void ready;
    const delay = Math.max(0, minDisplayMs - elapsed);
    // Already past the budget: leave synchronously instead of via a
    // 0ms timer, which queues behind whatever long task (font CSS
    // parse, first render effects) is occupying the main thread and
    // measurably stretched the overlay past its budget.
    if (delay <= 0) {
      beginLeaving();
      return;
    }
    const timer = window.setTimeout(beginLeaving, delay);
    return () => window.clearTimeout(timer);
  }, [phase, ready, beginLeaving]);

  useEffect(() => {
    if (phase !== 'leaving') return;
    const timer = window.setTimeout(() => setPhase('hidden'), SPLASH_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === 'hidden') return null;

  return (
    <div
      className={`origin-ultra-splash${phase === 'leaving' ? ' is-leaving' : ''}`}
      role="status"
      aria-label="ORIGIN を起動しています"
      onPointerDown={beginLeaving}
    >
      <div className="origin-ultra-splash__aurora" aria-hidden="true" />
      <div className="origin-ultra-splash__content">
        <OriginBrandLockup variant="splash" markSrc={STARTUP_BRAND_MARK_SRC} markDarkSrc={STARTUP_BRAND_MARK_DARK_SRC} />
        {/* Identifiable loading state (external evaluation fix,
            2026-11-25): under a slow network the entrance sequence
            left only a faint mark on screen — no words, nothing
            recognisable as "loading". A navy spinner and the words
            読み込んでいます now sit under the lockup from the first
            frame, independent of the letter animation. The status
            is announced by the overlay's aria-label, so this row is
            decorative for assistive tech. */}
        <div className="origin-ultra-splash__status" aria-hidden="true">
          <span className="origin-ultra-splash__spinner" />
          <span className="origin-ultra-splash__status-text">読み込んでいます</span>
        </div>
      </div>
    </div>
  );
}

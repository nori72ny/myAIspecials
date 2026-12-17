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
 * Former minimum display for the entrance sequence. Kept exported for
 * compatibility, but no longer used to hold the overlay: the boot
 * splash in index.html already covers the pre-mount period, and once
 * the app behind this overlay has painted (ready), keeping a
 * full-screen 「読み込んでいます」 over already-displayed content
 * only adds perceived wait (lane C, 2026-12-17). Ready now leaves
 * immediately; the fail-safe below still bounds the not-ready case.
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
    const elapsed = Date.now() - startedAtRef.current;
    // Ready: the content behind the overlay is already painted, so
    // leave at once instead of hiding it for a fixed minimum.
    // Not ready: wait, but never past the fail-safe.
    const delay = ready
      ? 0
      : Math.max(0, SPLASH_FAILSAFE_MS - elapsed);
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

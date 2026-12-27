import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SplashScreen, {
  SPLASH_FAILSAFE_MS,
  SPLASH_FADE_MS,
  SPLASH_MIN_DISPLAY_MS,
  SPLASH_REDUCED_MIN_DISPLAY_MS,
} from './SplashScreen';

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  stubReducedMotion(false);
  // Brand-display budget counts from navigation start
  // (performance.now); pin it to 0 so fake-timer advances are the
  // only elapsed time, as on an instant cached launch.
  vi.spyOn(performance, 'now').mockReturnValue(0);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SplashScreen', () => {
  it('shows the startup status with the brand lockup', () => {
    render(<SplashScreen ready={false} />);
    const status = screen.getByRole('status', { name: 'ORIGIN を起動しています' });
    expect(status).toBeTruthy();
    expect(screen.getByRole('img', { name: 'ORIGIN' })).toBeTruthy();
  });

  it('stays for the entrance sequence once ready, then fades out', () => {
    render(<SplashScreen ready />);
    advance(SPLASH_MIN_DISPLAY_MS - 1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' })).toBeTruthy();
    advance(1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' }).classList.contains('is-leaving')).toBe(true);
    advance(SPLASH_FADE_MS);
    expect(screen.queryByRole('status', { name: 'ORIGIN を起動しています' })).toBeNull();
  });

  it('closes at the brand budget even if readiness never arrives', () => {
    // Boot-load diet (2026-12-27): the splash is a timer from
    // navigation start, not a readiness gate — the top DOM commits
    // with the overlay and the fade crossfades to it. It therefore
    // closes at SPLASH_MIN_DISPLAY_MS, well inside the fail-safe.
    expect(SPLASH_MIN_DISPLAY_MS).toBeLessThan(SPLASH_FAILSAFE_MS);
    render(<SplashScreen ready={false} />);
    advance(SPLASH_MIN_DISPLAY_MS - 1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' })).toBeTruthy();
    advance(1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' }).classList.contains('is-leaving')).toBe(true);
    advance(SPLASH_FADE_MS);
    expect(screen.queryByRole('status', { name: 'ORIGIN を起動しています' })).toBeNull();
  });

  it('closes once readiness arrives after the minimum display', () => {
    const { rerender } = render(<SplashScreen ready={false} />);
    advance(SPLASH_MIN_DISPLAY_MS + 200);
    rerender(<SplashScreen ready />);
    advance(1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' }).classList.contains('is-leaving')).toBe(true);
  });

  it('skips immediately on pointer down', () => {
    render(<SplashScreen ready={false} />);
    fireEvent.pointerDown(screen.getByRole('status', { name: 'ORIGIN を起動しています' }));
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' }).classList.contains('is-leaving')).toBe(true);
    advance(SPLASH_FADE_MS);
    expect(screen.queryByRole('status', { name: 'ORIGIN を起動しています' })).toBeNull();
  });

  it('shows only once per session by default', () => {
    const first = render(<SplashScreen ready={false} />);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' })).toBeTruthy();
    first.unmount();
    render(<SplashScreen ready={false} />);
    expect(screen.queryByRole('status', { name: 'ORIGIN を起動しています' })).toBeNull();
  });

  it('does not restart the brand wait when the boot splash already covered it (slow launch)', () => {
    // JS/CSS took 5s to arrive: index.html's boot splash has shown
    // the brand the whole time, so once ready the React splash
    // leaves immediately instead of blocking input for another
    // SPLASH_MIN_DISPLAY_MS.
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    render(<SplashScreen ready />);
    advance(1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' }).classList.contains('is-leaving')).toBe(true);
    advance(SPLASH_FADE_MS);
    expect(screen.queryByRole('status', { name: 'ORIGIN を起動しています' })).toBeNull();
  });

  it('uses the short static display under reduced motion', () => {
    stubReducedMotion(true);
    render(<SplashScreen ready />);
    advance(SPLASH_REDUCED_MIN_DISPLAY_MS - 1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' })).toBeTruthy();
    advance(1);
    expect(screen.getByRole('status', { name: 'ORIGIN を起動しています' }).classList.contains('is-leaving')).toBe(true);
    advance(SPLASH_FADE_MS);
    expect(screen.queryByRole('status', { name: 'ORIGIN を起動しています' })).toBeNull();
  });
});

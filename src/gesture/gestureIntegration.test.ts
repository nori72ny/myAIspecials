import { describe, expect, it } from 'vitest';
import { OneEuroFilter2D } from './gestureFilter';
import { createGesture, PROFILE } from './gestureStateMachine';
import { gestureTargetAllowed, isGestureSafetyTarget, resolveGestureTarget } from './gestureSafety';

const S = (t: number, d: number, x = 100, y = 100, o: Record<string, unknown> = {}) =>
  ({ t, d, x, y, tracked: true, targetId: 'A', ...o });

function el(matches: string[], attrs: Record<string, string> = {}, text = '') {
  const self: {
    textContent: string;
    getAttribute: (n: string) => string | null;
    closest: (sel: string) => unknown;
  } = {
    textContent: text,
    getAttribute: (n) => attrs[n] ?? null,
    closest: (sel) => (matches.some((m) => sel.includes(m)) ? self : null),
  };
  return self;
}

describe('gesture integration wiring', () => {
  it('tuned defaults are on', () => {
    expect(PROFILE.anchorMedian).toBe(true);
    expect(PROFILE.fastDragConfirmSamples).toBe(2);
    // Precision sweep 2026-12-15 tuned defaults.
    expect(PROFILE.onThreshold).toBe(0.32);
    expect(PROFILE.offThreshold).toBe(0.42);
    expect(PROFILE.degradedFpsBelow).toBeLessThan(15); // camera nominal ~15fps
  });

  it('One Euro reduces jitter RMS', () => {
    const f = new OneEuroFilter2D();
    let rawSq = 0; let filtSq = 0; let n = 0;
    for (let i = 0; i < 120; i++) {
      const jitter = ((i * 2654435761) % 37) - 18;
      const out = f.step({ t: i * 16.7, x: 100 + jitter, y: 100 - jitter });
      if (i > 20) { rawSq += jitter ** 2; filtSq += (out.x - 100) ** 2; n++; }
    }
    expect(Math.sqrt(filtSq / n)).toBeLessThan(Math.sqrt(rawSq / n) * 0.6);
  });

  it('short pinch clicks once at anchor; double pinch dblclicks', () => {
    const m = createGesture();
    const ev = [
      ...m.step(S(0, 0.30)), ...m.step(S(40, 0.28)),
      ...m.step(S(120, 0.70)), ...m.step(S(190, 0.72)),
      ...m.step(S(300, 0.30)), ...m.step(S(340, 0.28)),
      ...m.step(S(420, 0.70)), ...m.step(S(490, 0.72)),
    ];
    expect(ev.map((e) => e.type)).toEqual(['down', 'click', 'down', 'click', 'dblclick']);
  });

  it('hold grabs, move drags, open drops at frozen position', () => {
    const m = createGesture();
    const ev = [
      ...m.step(S(0, 0.30)), ...m.step(S(40, 0.28)),
      ...m.step(S(340, 0.28)), ...m.step(S(380, 0.28, 300, 100)),
      ...m.step(S(420, 0.70, 300, 100)), ...m.step(S(490, 0.72, 360, 100)),
    ];
    expect(ev.map((e) => e.type)).toContain('grab');
    expect(ev.map((e) => e.type)).toContain('dragstart');
    const drop = ev.find((e) => e.type === 'drop');
    expect(drop?.x).toBe(300);
  });

  it('safety target never downs; hand loss in drag cancels', () => {
    const m = createGesture();
    const ev = [...m.step(S(0, 0.30, 100, 100, { safety: true })), ...m.step(S(40, 0.28, 100, 100, { safety: true }))];
    expect(ev.map((e) => e.type)).toEqual([]);
    const m2 = createGesture();
    const ev2 = [
      ...m2.step(S(0, 0.30)), ...m2.step(S(40, 0.28)),
      ...m2.step(S(340, 0.28)), ...m2.step(S(380, 0.28, 300, 100)),
      ...m2.step({ t: 420, d: 1, x: 300, y: 100, tracked: false, targetId: 'none' }),
    ];
    expect(ev2.map((e) => e.type)).toContain('cancel');
    expect(ev2.map((e) => e.type)).not.toContain('drop');
  });

  it('allowlist: explicit attribute only, structural safety declaration decides (not display text)', () => {
    // Unmarked interactive elements are default-denied (audit fix).
    expect(gestureTargetAllowed(el(['button'], { type: 'button' }, '開く'))).toBe(false);
    expect(isGestureSafetyTarget(el(['button'], { type: 'button' }, '開く'))).toBe(true);
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'button' }, '開く'))).toBe(true);
    // Display text never decides (2026-12-22): caption wording
    // neither blocks a marked safe control nor saves a denied one.
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'button' }, '送信済みを表示'))).toBe(true);
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'button', 'data-gesture-action': 'pay' }, '進む'))).toBe(false);
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'button', 'data-gesture-safety': 'deny' }, '進む'))).toBe(false);
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'button', 'data-gesture-action': 'navigate' }, '削除済み一覧'))).toBe(true);
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'button', 'data-gesture-action': 'unknown-kind' }, '開く'))).toBe(false);
    expect(gestureTargetAllowed(el(['[data-gesture-allow]', 'button'], { type: 'submit' }, '開く'))).toBe(false);
    expect(gestureTargetAllowed(el([], {}, 'ただのdiv'))).toBe(false);
    expect(gestureTargetAllowed(el(['[data-gesture-target]'], {}, 'フォルダ'))).toBe(true);
    expect(isGestureSafetyTarget(el(['button'], { type: 'button' }, '削除'))).toBe(true);
    expect(resolveGestureTarget(el([], {}, 'x'))).toBeNull();
  });

  it('clutch: disarmed after window, open-palm re-arms; velocity gate blocks flying pinch', () => {
    const m = createGesture();
    // t=0 deliberate ON arms 5s; pinch at 6s without clutch = no down.
    const ev1 = [...m.step(S(0, 0.85)), ...m.step(S(6000, 0.28)), ...m.step(S(6100, 0.28))];
    expect(ev1.map((e) => e.type)).not.toContain('down');
    // Open-palm clutch 200ms re-arms, then pinch downs.
    const ev2 = [
      ...m.step(S(6200, 0.85, 100, 100, { clutch: true })),
      ...m.step(S(6450, 0.85, 100, 100, { clutch: true })),
      ...m.step(S(6600, 0.28)), ...m.step(S(6700, 0.28)),
    ];
    expect(ev2.map((e) => e.type)).toContain('armed');
    expect(ev2.map((e) => e.type)).toContain('down');
    // Flying pointer pinch is gated even while armed.
    const m2 = createGesture();
    const ev3 = [...m2.step(S(0, 0.85, 0, 100)), ...m2.step(S(50, 0.28, 200, 100)), ...m2.step(S(100, 0.28, 400, 100))];
    expect(ev3.map((e) => e.type)).not.toContain('down');
  });

  it('DOWN/UP target mismatch cancels instead of clicking', () => {
    const m = createGesture();
    const ev = [
      ...m.step(S(0, 0.30)), ...m.step(S(40, 0.28)),
      ...m.step(S(120, 0.70, 100, 100, { targetId: 'B' })),
      ...m.step(S(190, 0.72, 100, 100, { targetId: 'B' })),
    ];
    expect(ev.map((e) => e.type)).toContain('cancel');
    expect(ev.map((e) => e.type)).not.toContain('click');
  });
});

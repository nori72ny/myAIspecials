import { describe, expect, it } from 'vitest';
import { OneEuroFilter2D } from './gestureFilter';
import { classifyGesturePose, flexedFingers, GestureDebouncer, GesturePointerMapper, normalizedPinchRatio } from './gestureClassifier';
import { createGesture } from './gestureStateMachine';

const S = (t: number, d: number, x = 100, y = 100, o: Record<string, unknown> = {}) =>
  ({ t, d, x, y, tracked: true, targetId: 'A', ...o });
const nanLm = Array.from({ length: 21 }, () => ({ x: Number.NaN, y: Number.NaN }));

describe('night fixes 2026-12-22', () => {
  it('NaN landmark does not poison filter/mapper/classifier', () => {
    const f = new OneEuroFilter2D();
    f.step({ t: 0, x: 100, y: 100 });
    expect(f.step({ t: 16, x: Number.NaN, y: 100 })).toEqual({ x: 100, y: 100 });
    const after = f.step({ t: 32, x: 120, y: 100 });
    expect(Number.isFinite(after.x)).toBe(true);
    expect(classifyGesturePose(nanLm)).toBe('other'); // was closed-fist
    expect(flexedFingers(nanLm)).toEqual([false, false, false, false]);
    expect(normalizedPinchRatio(nanLm, 8)).toBe(Number.POSITIVE_INFINITY);
    expect(new GesturePointerMapper().push(nanLm, 0, { width: 1000, height: 800 })).toBeUndefined();
    expect(new GestureDebouncer().push(nanLm, 0)).toBeUndefined();
  });

  it('NaN sample in machine = tracking loss, then recovers (no permanent dFilter poison)', () => {
    const m = createGesture();
    m.step(S(0, 0.85));
    m.step(S(40, Number.NaN));
    // stable open hand resumes, then pinch downs again
    const ev = [
      ...m.step(S(100, 0.85)), ...m.step(S(300, 0.85)),
      // loss disarms clutch: deliberate open-palm re-arm, then pinch
      ...m.step(S(400, 0.85, 100, 100, { clutch: true })),
      ...m.step(S(650, 0.85, 100, 100, { clutch: true })),
      ...m.step(S(750, 0.28)), ...m.step(S(820, 0.28)),
    ];
    expect(ev.map((e) => e.type)).toContain('resume');
    expect(ev.map((e) => e.type)).toContain('down');
  });

  it('drop target revalidated through release-confirm window', () => {
    const m = createGesture();
    const ev = [
      ...m.step(S(0, 0.30)), ...m.step(S(40, 0.28)),
      ...m.step(S(340, 0.28)),
      ...m.step(S(380, 0.28, 300, 100, { targetId: 'B', candidate: { id: 'B', distance: 0 } })),
      ...m.step(S(420, 0.70, 300, 100, { targetId: 'B', candidate: { id: 'B', distance: 0 } })),
      // pointer moves onto safety target during confirm window
      ...m.step(S(490, 0.72, 500, 100, { targetId: 'C', safety: true, candidate: { id: 'C', distance: 0, safety: true } })),
    ];
    expect(ev.map((e) => e.type)).toContain('drop-rejected');
    expect(ev.map((e) => e.type)).not.toContain('drop');
  });

  it('leaving candidate during confirm drops on current target, not stale candidate', () => {
    const m = createGesture();
    const ev = [
      ...m.step(S(0, 0.30)), ...m.step(S(40, 0.28)),
      ...m.step(S(340, 0.28)),
      ...m.step(S(380, 0.28, 300, 100, { targetId: 'B', candidate: { id: 'B', distance: 0 } })),
      ...m.step(S(420, 0.70, 300, 100, { targetId: 'B', candidate: { id: 'B', distance: 0 } })),
      ...m.step(S(490, 0.72, 500, 100, { targetId: 'D' })),
    ];
    const drop = ev.find((e) => e.type === 'drop');
    expect(drop?.targetId).toBe('D');
    expect(drop?.x).toBe(300); // position freeze retained vs jitter
  });
});

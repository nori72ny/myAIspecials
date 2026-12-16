/**
 * P1 gesture wiring tests (2026-12-16 Lane A transplant draft).
 * Vitest port of the synthetic cases in
 * proactivity/gesture-actions-2026-12-16/impl (32/32 there, and
 * 32/32 against this TS port via node type-stripping).
 * NOT yet run inside the repo (UNVERIFIED there).
 */
import { describe, expect, it } from 'vitest';
import { createActionRecognizer, type ActionFrame, type ActionHand } from './gestureActions';
import { createP1Adapter } from './gestureP1Adapter';
import { decideP1Action } from './gestureP1Dispatch';
import { createPracticeSession, shouldShowPractice, markPracticeSeen } from './gesturePractice';
import { gestureZoomKind } from './gestureSafety';

const H = (over: Partial<ActionHand> = {}): ActionHand =>
  ({ id: 'R', x: 500, y: 500, pinch: false, pose: 'open', scale: 1, ...over });
const F = (t: number, hands: ActionHand[], over: Partial<ActionFrame> = {}): ActionFrame =>
  ({ t, armed: true, hands, ...over });
const run = (frames: ActionFrame[]) => {
  const r = createActionRecognizer();
  return frames.flatMap((f) => r.step(f));
};

describe('recognizer: expand / shrink / air-tap', () => {
  it('disarmed: nothing fires', () => {
    expect(run([F(0, [H({ x: 100 })], { armed: false }), F(100, [H({ x: 400 })], { armed: false })])).toEqual([]);
  });
  it('two-hand pinch expand -> scale, release -> scale-end(released)', () => {
    const ev = run([
      F(0, [H({ id: 'L', x: 400, pinch: true }), H({ x: 600, pinch: true })]),
      F(50, [H({ id: 'L', x: 350, pinch: true }), H({ x: 650, pinch: true })]),
      F(100, [H({ id: 'L', x: 300, pinch: true }), H({ x: 700, pinch: true })]),
      F(150, [H({ id: 'L', x: 300 }), H({ x: 700 })]),
    ]);
    expect(ev.map((e) => e.type)).toContain('scale-start');
    expect(ev.some((e) => e.type === 'scale' && (e.factor as number) > 1.2)).toBe(true);
    expect(ev.at(-1)).toMatchObject({ type: 'scale-end', reason: 'released' });
  });
  it('two-hand pinch shrink -> scale factor < 1', () => {
    const ev = run([
      F(0, [H({ id: 'L', x: 300, pinch: true }), H({ x: 700, pinch: true })]),
      F(50, [H({ id: 'L', x: 380, pinch: true }), H({ x: 620, pinch: true })]),
      F(100, [H({ id: 'L', x: 420, pinch: true }), H({ x: 580, pinch: true })]),
    ]);
    expect(ev.some((e) => e.type === 'scale' && (e.factor as number) < 0.8)).toBe(true);
  });
  it('hand loss mid-scale cancels (scale-end hand-lost)', () => {
    const ev = run([
      F(0, [H({ id: 'L', x: 400, pinch: true }), H({ x: 600, pinch: true })]),
      F(50, [H({ id: 'L', x: 300, pinch: true }), H({ x: 700, pinch: true })]),
      F(100, []),
    ]);
    expect(ev.at(-1)).toMatchObject({ type: 'scale-end', reason: 'hand-lost' });
  });
  it('air-tap fires on push-and-return, never on safety target', () => {
    const seq = (safetyTarget: boolean) => run([
      F(0, [H({ scale: 0.2 })], { safetyTarget }),
      F(100, [H({ scale: 0.26 })], { safetyTarget }),
      F(200, [H({ scale: 0.2 })], { safetyTarget }),
    ]);
    expect(seq(false).map((e) => e.type)).toContain('air-tap');
    expect(seq(true).map((e) => e.type)).not.toContain('air-tap');
  });
});

describe('dispatch safety floor', () => {
  const img = { allowed: true, safety: false, kind: 'image' };
  it('air-tap: allowed only, safety/unmarked rejected', () => {
    const e = { type: 'air-tap', t: 0, x: 10, y: 10 };
    expect(decideP1Action(e, { target: img }).kind).toBe('tap');
    expect(decideP1Action(e, { target: { ...img, safety: true } }).kind).toBe('reject');
    expect(decideP1Action(e, { target: null }).kind).toBe('reject');
    expect(decideP1Action(e, { target: { allowed: false, safety: false, kind: 'image' } }).kind).toBe('reject');
  });
  it('scale: zoomable kinds only, factor clamped 0.5..3', () => {
    const e = { type: 'scale', t: 0, factor: 10, center: { x: 0, y: 0 } };
    expect(decideP1Action(e, { target: img, baseScale: 1 }).factor).toBe(3);
    expect(decideP1Action(e, { target: { allowed: true, safety: false, kind: 'button' } }).kind).toBe('reject');
    expect(decideP1Action(e, { target: { ...img, safety: true } }).kind).toBe('reject');
  });
  it('scale-end: release commits, cancel restores', () => {
    expect(decideP1Action({ type: 'scale-end', t: 0, reason: 'released' }, {}).kind).toBe('scale-commit');
    expect(decideP1Action({ type: 'scale-end', t: 0, reason: 'hand-lost' }, {}).kind).toBe('scale-restore');
  });
  it('throw is inertia-only and needs allowed grabbed element', () => {
    const e = { type: 'throw', t: 0, vx: 99999, vy: 0 };
    const a = decideP1Action(e, { grabbed: { allowed: true, safety: false, kind: 'card', id: 'c1' } });
    expect(a).toMatchObject({ kind: 'throw-inertia', destructive: false, vx: 2400 });
    expect(decideP1Action(e, { grabbed: null }).kind).toBe('reject');
  });
  it('practice mode intercepts everything; P2 events rejected', () => {
    expect(decideP1Action({ type: 'air-tap', t: 0, x: 0, y: 0 }, { practice: true, target: img }).kind).toBe('practice');
    expect(decideP1Action({ type: 'rotate', t: 0, deg: 30 }, { target: img }).kind).toBe('reject');
    expect(decideP1Action({ type: 'push-away-proposed', t: 0 }, { target: img }).kind).toBe('reject');
  });
  it('swipe: card pages, elsewhere navigates, safety never paged', () => {
    const e = { type: 'swipe', t: 0, dir: 'left' };
    expect(decideP1Action(e, { target: { allowed: true, safety: false, kind: 'card' } }).kind).toBe('card-page');
    expect(decideP1Action(e, { target: { allowed: true, safety: true, kind: 'card' } }).kind).toBe('navigate');
    expect(decideP1Action({ type: 'swipe', t: 0, dir: 'up' }, {}).kind).toBe('page-scroll');
  });
});

describe('adapter + practice + zoom mark', () => {
  it('adapter: two hands keep distinct ids; empty hands -> empty frame', () => {
    const a = createP1Adapter();
    const lm = (cx: number) => Array.from({ length: 21 }, (_, i) =>
      i === 0 ? { x: cx, y: 0.8 } : i === 9 ? { x: cx, y: 0.6 } : { x: cx, y: 0.5 });
    const frame = a.toFrame({
      t: 0, armed: true, viewport: { w: 1000, h: 800 },
      hands: [{ landmarks: lm(0.3), handedness: 'Left' }, { landmarks: lm(0.7), handedness: 'Left' }],
    });
    expect(frame.hands).toHaveLength(2);
    expect(new Set(frame.hands.map((h) => h.id)).size).toBe(2);
    expect(a.toFrame({ t: 1, armed: true, hands: [] }).hands).toEqual([]);
  });
  it('practice: tap -> swipe -> scale completes; seen gate', () => {
    const s = createPracticeSession();
    expect(s.accept({ type: 'swipe', t: 0, dir: 'left' })).toBe(false);
    expect(s.accept({ type: 'air-tap', t: 0 })).toBe(true);
    expect(s.accept({ type: 'swipe', t: 0, dir: 'left' })).toBe(true);
    expect(s.accept({ type: 'scale', t: 0, factor: 1.3 })).toBe(true);
    expect(s.state.done).toBe(true);
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    expect(shouldShowPractice(storage, true)).toBe(true);
    markPracticeSeen(storage, 'completed');
    expect(shouldShowPractice(storage, true)).toBe(false);
  });
  it('gestureZoomKind: explicit zoom mark only, safety label denied', () => {
    const el = (attrs: Record<string, string>, text = '') => {
      const self = {
        textContent: text,
        getAttribute: (n: string) => attrs[n] ?? null,
        closest: (sel: string) => (sel.includes('data-gesture-zoom') && attrs['data-gesture-zoom'] ? self : null),
      };
      return self;
    };
    expect(gestureZoomKind(el({ 'data-gesture-zoom': 'image' }))).toBe('image');
    expect(gestureZoomKind(el({ 'data-gesture-zoom': 'button' }))).toBeNull();
    expect(gestureZoomKind(el({}))).toBeNull();
    expect(gestureZoomKind(el({ 'data-gesture-zoom': 'image' }, '削除'))).toBeNull();
    expect(gestureZoomKind(null)).toBeNull();
  });
});

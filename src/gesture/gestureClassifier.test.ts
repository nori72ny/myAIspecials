import { describe, expect, it } from 'vitest';
import {
  GestureDebouncer,
  GesturePointerMapper,
  classifyGesturePose,
  flexedFingers,
  type HandLandmark,
} from './gestureClassifier';

/** Builds a 21-landmark hand: wrist at (0.5, 0.9), fingers
 * pointing up. Extended fingers have tips far from the wrist;
 * folded fingers have tips close. */
function hand(options: {
  extended: [boolean, boolean, boolean, boolean];
  pinch?: boolean;
  middlePinch?: boolean;
  wristX?: number;
  tipY?: number;
}): HandLandmark[] {
  const wristX = options.wristX ?? 0.5;
  const landmarks: HandLandmark[] = Array.from({ length: 21 }, () => ({ x: wristX, y: 0.9 }));
  landmarks[0] = { x: wristX, y: 0.9 };
  landmarks[9] = { x: wristX, y: 0.55 }; // middle MCP: hand-size reference
  const fingerBaseX = [0.42, 0.5, 0.58, 0.66];
  const pipIndex = [6, 10, 14, 18];
  const tipIndex = [8, 12, 16, 20];
  options.extended.forEach((extended, i) => {
    const x = wristX + ((fingerBaseX[i] as number) - 0.5);
    landmarks[pipIndex[i] as number] = { x, y: 0.55 };
    landmarks[tipIndex[i] as number] = extended ? { x, y: options.tipY ?? 0.3 } : { x, y: 0.75 };
  });
  // Thumb tip: near the index tip for pinch, away otherwise.
  landmarks[4] = options.pinch
    ? { x: wristX - 0.08, y: 0.31 }
    : { x: wristX - 0.2, y: 0.6 };
  if (options.pinch) {
    landmarks[8] = { x: wristX - 0.08, y: 0.3 };
  }
  if (options.middlePinch) {
    landmarks[4] = { x: wristX, y: 0.31 };
    landmarks[12] = { x: wristX, y: 0.3 };
  }
  return landmarks;
}

const OPEN = hand({ extended: [true, true, true, true] });
const FIST = hand({ extended: [false, false, false, false] });
const PINCH = hand({ extended: [true, true, true, true], pinch: true });
const MIDDLE_PINCH = hand({ extended: [true, true, true, true], middlePinch: true });
const TWO_FINGER = hand({ extended: [true, true, false, false] });

describe('classifyGesturePose', () => {
  it('classifies open palm, closed fist, and pinch', () => {
    expect(classifyGesturePose(OPEN)).toBe('open-palm');
    expect(classifyGesturePose(FIST)).toBe('closed-fist');
    expect(classifyGesturePose(PINCH)).toBe('pinch');
    expect(classifyGesturePose(MIDDLE_PINCH)).toBe('middle-pinch');
    expect(classifyGesturePose(TWO_FINGER)).toBe('two-finger');
  });

  it('returns other for mixed poses and malformed input', () => {
    expect(classifyGesturePose(hand({ extended: [true, false, true, false] }))).toBe('other');
    expect(classifyGesturePose([])).toBe('other');
    expect(classifyGesturePose(OPEN.slice(0, 10))).toBe('other');
  });
});

describe('GestureDebouncer', () => {
  it('fires open only after the hold time, once, then cools down', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(OPEN, 0)).toBeUndefined();
    expect(debouncer.push(OPEN, 200)).toBeUndefined();
    expect(debouncer.push(OPEN, 400)).toEqual({ type: 'GESTURE_OPEN' });
    expect(debouncer.push(OPEN, 800)).toBeUndefined();
  });

  it('never fires pinch/fist (state machine territory)', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(PINCH, 0)).toBeUndefined();
    expect(debouncer.push(PINCH, 250)).toBeUndefined();
    expect(debouncer.push(PINCH, 900)).toBeUndefined();
    expect(debouncer.push(FIST, 1000)).toBeUndefined();
    expect(debouncer.push(FIST, 2000)).toBeUndefined();
  });

  it('suppression blocks scroll/swipe while machine is active', () => {
    const debouncer = new GestureDebouncer();
    debouncer.setSuppressed(true);
    expect(debouncer.isSuppressed).toBe(true);
    expect(debouncer.push(hand({ extended: [true, true, false, false], tipY: 0.3 }), 0)).toBeUndefined();
    expect(debouncer.push(hand({ extended: [true, true, false, false], tipY: 0.45 }), 100)).toBeUndefined();
    debouncer.setSuppressed(false);
    expect(debouncer.push(hand({ extended: [true, true, false, false], tipY: 0.3 }), 200)).toBeUndefined();
    expect(debouncer.push(hand({ extended: [true, true, false, false], tipY: 0.45 }), 300)?.type)
      .toBe('GESTURE_SCROLL');
  });

  it('detects swipe from wrist travel with an open palm', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(hand({ extended: [true, true, true, true], wristX: 0.7 }), 0)).toBeUndefined();
    expect(debouncer.push(hand({ extended: [true, true, true, true], wristX: 0.55 }), 150)).toBeUndefined();
    expect(debouncer.push(hand({ extended: [true, true, true, true], wristX: 0.4 }), 300))
      .toEqual({ type: 'GESTURE_SWIPE_RIGHT' });
  });

  it('never fires on missing hands', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push([], 0)).toBeUndefined();
    expect(debouncer.push([], 1000)).toBeUndefined();
  });
});

describe('owner reference gestures (2026-12-12)', () => {
  it('maps the index fingertip to screen px with center region and mirror', () => {
    const viewport = { width: 1000, height: 800 };
    const mapper = new GesturePointerMapper();
    const center = mapper.push(hand({ extended: [true, true, true, true], wristX: 0.58 }), 0, viewport);
    expect(center?.x).toBeCloseTo(500, 5);
    const moved = mapper.push(hand({ extended: [true, true, true, true], wristX: 0.28 }), 100, viewport);
    expect(moved?.x).toBeGreaterThan(500);
    expect(moved?.x).toBeLessThan(1000);
    const mapper2 = new GesturePointerMapper();
    const edge = mapper2.pushRaw(hand({ extended: [true, true, true, true], wristX: 0.08 }), viewport);
    expect(edge?.x).toBe(1000);
  });

  it('reports flexed fingers for fist detection', () => {
    expect(flexedFingers(FIST)).toEqual([true, true, true, true]);
    expect(flexedFingers(OPEN)).toEqual([false, false, false, false]);
    expect(flexedFingers([])).toEqual([false, false, false, false]);
  });

  it('held pinch produces no debouncer action (machine grabs/drags)', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(PINCH, 0)).toBeUndefined();
    expect(debouncer.push(PINCH, 600)).toBeUndefined();
    expect(debouncer.push(OPEN, 700)).toBeUndefined();
  });

  it('fires secondary action on middle pinch', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(MIDDLE_PINCH, 0)).toBeUndefined();
    expect(debouncer.push(MIDDLE_PINCH, 250)).toEqual({ type: 'GESTURE_SECONDARY' });
  });

  it('emits scroll steps from two-finger vertical travel', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(hand({ extended: [true, true, false, false], tipY: 0.3 }), 0)).toBeUndefined();
    const scroll = debouncer.push(hand({ extended: [true, true, false, false], tipY: 0.38 }), 100);
    expect(scroll?.type).toBe('GESTURE_SCROLL');
    if (scroll?.type === 'GESTURE_SCROLL') expect(scroll.deltaY).toBeCloseTo(0.08, 5);
  });

  it('fist produces no debouncer action (machine pauses)', () => {
    const debouncer = new GestureDebouncer();
    expect(debouncer.push(FIST, 0)).toBeUndefined();
    expect(debouncer.push(FIST, 1000)).toBeUndefined();
  });
});

/**
 * Gesture classification from hand landmarks (Jarvis program,
 * Gemini design 2026-12-12, integration review
 * JARVIS_INTEGRATION_REVIEW_2026-12-12).
 *
 * Pure geometry over the 21 normalized landmarks a hand
 * landmarker emits (0 wrist; fingertips 4/8/12/16/20; PIP joints
 * 6/10/14/18). No camera, no MediaPipe dependency, no DOM: the
 * camera/landmarker wiring is a separate step gated on the
 * dependency decision (@mediapipe/tasks-vision + model file),
 * and this module is testable without either.
 *
 * Actions are screen operations only — pointer, open, select,
 * secondary, drag, scroll, swipe, pause. Approval decisions
 * are deliberately not gesture actions: a misrecognized
 * gesture must never confirm a plan or a publish. The fist
 * toggles tracking pause (owner reference); stopping read-aloud
 * stays with swipe and voice.
 *
 * Privacy shape (design): frames stay on device, only landmark
 * coordinates leave the landmarker, nothing is stored or sent.
 * This module receives coordinates only.
 */

import { OneEuroFilter2D } from './gestureFilter';

export interface HandLandmark {
  x: number;
  y: number;
  z?: number;
}

// Pinch click/grab/drag/pause moved to gestureStateMachine
// (2026-12-15 integration); debouncer keeps open/secondary/
// scroll/swipe only.
export type GestureAction =
  | { type: 'GESTURE_OPEN' }
  | { type: 'GESTURE_SECONDARY' }
  | { type: 'GESTURE_SCROLL'; deltaY: number }
  | { type: 'GESTURE_SWIPE_LEFT' }
  | { type: 'GESTURE_SWIPE_RIGHT' };

export type GesturePose =
  | 'open-palm'
  | 'closed-fist'
  | 'pinch'
  | 'middle-pinch'
  | 'two-finger'
  | 'other';

const WRIST = 0;
const THUMB_TIP = 4;
const FINGERS = [
  { tip: 8, pip: 6 },
  { tip: 12, pip: 10 },
  { tip: 16, pip: 14 },
  { tip: 20, pip: 18 },
] as const;

export const PINCH_DISTANCE_THRESHOLD = 0.04;
// Gemini advice 2026-12-12: normalize pinch distance by hand
// size (wrist to middle-finger MCP) so camera distance does not
// change the threshold; hysteresis enter 0.25 / exit 0.38 of
// hand size, 100ms hold, 150ms lost-hand grace.
export const PINCH_ENTER_RATIO = 0.25;
export const PINCH_EXIT_RATIO = 0.38;
export const PINCH_HOLD_MS = 100;
export const HAND_LOST_GRACE_MS = 150;
export const HAND_CONFIDENCE_MIN = 0.7;

export function landmarksFinite(landmarks: readonly HandLandmark[]): boolean {
  return landmarks.length >= 21
    && landmarks.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
}

export function normalizedPinchRatio(
  landmarks: readonly HandLandmark[],
  fingertip: number,
): number {
  if (!landmarksFinite(landmarks)) return Number.POSITIVE_INFINITY;
  const handSize = distance(landmarks[WRIST] as HandLandmark, landmarks[9] as HandLandmark);
  if (handSize <= 0) return Number.POSITIVE_INFINITY;
  return distance(landmarks[THUMB_TIP] as HandLandmark, landmarks[fingertip] as HandLandmark) / handSize;
}

function distance(a: HandLandmark, b: HandLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** A finger counts as extended when its tip is farther from the
 * wrist than its PIP joint. */
function fingerExtended(landmarks: readonly HandLandmark[], tip: number, pip: number): boolean {
  const wrist = landmarks[WRIST] as HandLandmark;
  return distance(landmarks[tip] as HandLandmark, wrist)
    > distance(landmarks[pip] as HandLandmark, wrist);
}

/** Flexed (not extended) flags for index/middle/ring/pinky.
 * The state machine uses all-flexed for fist-pause detection. */
export function flexedFingers(landmarks: readonly HandLandmark[]): boolean[] {
  if (!landmarksFinite(landmarks)) return [false, false, false, false];
  return FINGERS.map((finger) => !fingerExtended(landmarks, finger.tip, finger.pip));
}

/**
 * Classifies one frame's pose. Returns 'other' for anything
 * that is not one of the static poses, including malformed
 * input — a partial landmark set must never fire an action.
 * Pose set follows the owner's gesture reference
 * (GESTURE_REFERENCE_PROMPT_2026-12-12) adapted to ORIGIN:
 * index pinch = select/drag, middle pinch = secondary action,
 * two fingers up = scroll, fist = pause/resume tracking.
 */
export function classifyGesturePose(landmarks: readonly HandLandmark[]): GesturePose {
  // NaN comparisons are all false, which used to read as
  // all-flexed = closed-fist (pause). Malformed = 'other'.
  if (!landmarksFinite(landmarks)) return 'other';
  const extended = FINGERS.map((finger) => fingerExtended(landmarks, finger.tip, finger.pip));
  const thumb = landmarks[THUMB_TIP] as HandLandmark;
  const indexPinch = normalizedPinchRatio(landmarks, 8) < PINCH_ENTER_RATIO;
  const middlePinch = normalizedPinchRatio(landmarks, 12) < PINCH_ENTER_RATIO;
  // Pinches first: contact poses also have most fingers extended.
  // Closest fingertip wins when both ratios are under threshold.
  if (indexPinch && middlePinch) {
    return normalizedPinchRatio(landmarks, 8) <= normalizedPinchRatio(landmarks, 12)
      ? 'pinch' : 'middle-pinch';
  }
  if (indexPinch && extended[1] && extended[2] && extended[3]) return 'pinch';
  if (middlePinch && extended[0] && extended[2] && extended[3]) return 'middle-pinch';
  if (extended[0] && extended[1] && !extended[2] && !extended[3]) return 'two-finger';
  if (extended.every(Boolean)) return 'open-palm';
  if (extended.every((value) => !value)) return 'closed-fist';
  return 'other';
}

export interface GesturePointerOptions {
  regionMin?: number;
  regionMax?: number;
  /** @deprecated EMA smoothing replaced by One Euro filter. */
  smoothing?: number;
  mincutoff?: number;
  beta?: number;
}

export interface GestureViewport { width: number; height: number }

/**
 * Maps index fingertip to screen px: mirror x, expand center
 * region, clamp, One Euro smoothing (mincutoff 1.0 / beta 0.01).
 */
export class GesturePointerMapper {
  private readonly regionMin: number;
  private readonly regionMax: number;
  private readonly filter: OneEuroFilter2D;

  constructor(options: GesturePointerOptions = {}) {
    this.regionMin = options.regionMin ?? 0.2;
    this.regionMax = options.regionMax ?? 0.8;
    this.filter = new OneEuroFilter2D({ mincutoff: options.mincutoff, beta: options.beta });
  }

  reset(): void { this.filter.reset(); }

  /** Center-region mapped screen px, unfiltered. */
  pushRaw(landmarks: readonly HandLandmark[], viewport: GestureViewport): { x: number; y: number } | undefined {
    if (!landmarksFinite(landmarks)) return undefined;
    if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) return undefined;
    const tip = landmarks[8] as HandLandmark;
    const span = this.regionMax - this.regionMin;
    const mapAxis = (value: number): number =>
      Math.min(1, Math.max(0, (value - this.regionMin) / span));
    return { x: mapAxis(1 - tip.x) * viewport.width, y: mapAxis(tip.y) * viewport.height };
  }

  /** Filtered screen px pointer. */
  push(
    landmarks: readonly HandLandmark[],
    nowMs = 0,
    viewport: GestureViewport = { width: 1, height: 1 },
  ): { x: number; y: number } | undefined {
    const raw = this.pushRaw(landmarks, viewport);
    if (!raw) return undefined;
    return this.filter.step({ t: nowMs, ...raw });
  }
}

export interface GestureDebounceOptions {
  holdMs?: number;
  pinchHoldMs?: number;
  cooldownMs?: number;
  swipeWindowMs?: number;
  swipeTravel?: number;
  scrollStep?: number;
}

interface PoseSample { pose: GesturePose; sinceMs: number; fired: boolean }

/**
 * Debouncer for non-pinch poses only (open / middle-pinch
 * secondary / two-finger scroll / swipe). Pinch click, grab,
 * drag and fist pause are decided by gestureStateMachine;
 * while that machine is pinch/grabbed/dragging/paused the
 * caller sets suppression so scroll/swipe cannot fire.
 */
export class GestureDebouncer {
  private readonly holdMs: number;
  private readonly pinchHoldMs: number;
  private readonly cooldownMs: number;
  private readonly swipeWindowMs: number;
  private readonly swipeTravel: number;
  private readonly scrollStep: number;
  private current: PoseSample | undefined;
  private lastFiredAtMs = Number.NEGATIVE_INFINITY;
  private wristTrail: { x: number; atMs: number }[] = [];
  private scrollAnchorY: number | undefined;
  private suppressed = false;

  constructor(options: GestureDebounceOptions = {}) {
    this.holdMs = options.holdMs ?? 400;
    this.pinchHoldMs = options.pinchHoldMs ?? PINCH_HOLD_MS;
    this.cooldownMs = options.cooldownMs ?? 1000;
    this.swipeWindowMs = options.swipeWindowMs ?? 300;
    this.swipeTravel = options.swipeTravel ?? 0.25;
    this.scrollStep = options.scrollStep ?? 0.05;
  }

  reset(): void {
    this.current = undefined;
    this.lastFiredAtMs = Number.NEGATIVE_INFINITY;
    this.wristTrail = [];
    this.scrollAnchorY = undefined;
    this.suppressed = false;
  }

  setSuppressed(value: boolean): void {
    this.suppressed = value;
    if (value) { this.wristTrail = []; this.scrollAnchorY = undefined; }
  }
  get isSuppressed(): boolean { return this.suppressed; }

  push(landmarks: readonly HandLandmark[], nowMs: number): GestureAction | undefined {
    if (this.suppressed) return undefined;
    if (!Number.isFinite(nowMs) || !landmarksFinite(landmarks)) {
      this.current = undefined; this.wristTrail = []; this.scrollAnchorY = undefined;
      return undefined;
    }
    const pose = landmarks.length >= 21 ? classifyGesturePose(landmarks) : 'other';
    const inCooldown = nowMs - this.lastFiredAtMs < this.cooldownMs;

    if (pose === 'open-palm' && landmarks.length >= 21) {
      const wristX = (landmarks[WRIST] as HandLandmark).x;
      this.wristTrail.push({ x: wristX, atMs: nowMs });
      this.wristTrail = this.wristTrail.filter((point) => nowMs - point.atMs <= this.swipeWindowMs);
      const oldest = this.wristTrail[0];
      if (oldest && !inCooldown) {
        const travel = wristX - oldest.x;
        if (Math.abs(travel) >= this.swipeTravel) {
          this.lastFiredAtMs = nowMs;
          this.wristTrail = [];
          this.current = undefined;
          return { type: travel < 0 ? 'GESTURE_SWIPE_RIGHT' : 'GESTURE_SWIPE_LEFT' };
        }
      }
    } else {
      this.wristTrail = [];
    }

    if (pose === 'two-finger' && landmarks.length >= 21) {
      const tipY = (landmarks[8] as HandLandmark).y;
      if (this.scrollAnchorY === undefined) {
        this.scrollAnchorY = tipY;
        return undefined;
      }
      const travel = tipY - this.scrollAnchorY;
      if (Math.abs(travel) >= this.scrollStep) {
        this.scrollAnchorY = tipY;
        return { type: 'GESTURE_SCROLL', deltaY: travel };
      }
      return undefined;
    }
    this.scrollAnchorY = undefined;

    // Pinch / fist are state-machine territory: never fire here.
    if (pose !== 'open-palm' && pose !== 'middle-pinch') {
      this.current = undefined;
      return undefined;
    }
    if (!this.current || this.current.pose !== pose) {
      this.current = { pose, sinceMs: nowMs, fired: false };
      return undefined;
    }
    const requiredHold = pose === 'middle-pinch' ? this.pinchHoldMs : this.holdMs;
    if (!this.current.fired && !inCooldown && nowMs - this.current.sinceMs >= requiredHold) {
      this.current.fired = true;
      this.lastFiredAtMs = nowMs;
      return pose === 'open-palm' ? { type: 'GESTURE_OPEN' } : { type: 'GESTURE_SECONDARY' };
    }
    return undefined;
  }
}

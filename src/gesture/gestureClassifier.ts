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

export interface HandLandmark {
  x: number;
  y: number;
  z?: number;
}

export type GestureAction =
  | { type: 'GESTURE_OPEN' }
  | { type: 'GESTURE_SELECT' }
  | { type: 'GESTURE_SECONDARY' }
  | { type: 'GESTURE_DRAG_START' }
  | { type: 'GESTURE_DRAG_END' }
  | { type: 'GESTURE_SCROLL'; deltaY: number }
  | { type: 'GESTURE_PAUSE_TOGGLE'; paused: boolean }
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
  if (landmarks.length < 21) return 'other';
  const extended = FINGERS.map((finger) => fingerExtended(landmarks, finger.tip, finger.pip));
  const thumb = landmarks[THUMB_TIP] as HandLandmark;
  const indexPinch = distance(thumb, landmarks[8] as HandLandmark) < PINCH_DISTANCE_THRESHOLD;
  const middlePinch = distance(thumb, landmarks[12] as HandLandmark) < PINCH_DISTANCE_THRESHOLD;
  // Pinches first: contact poses also have most fingers extended.
  if (indexPinch && extended[1] && extended[2] && extended[3]) return 'pinch';
  if (middlePinch && extended[0] && extended[2] && extended[3]) return 'middle-pinch';
  if (extended[0] && extended[1] && !extended[2] && !extended[3]) return 'two-finger';
  if (extended.every(Boolean)) return 'open-palm';
  if (extended.every((value) => !value)) return 'closed-fist';
  return 'other';
}

export interface GesturePointerOptions {
  /** Center region of the camera frame mapped to the full
   * screen, so the arm does not stretch to the edges
   * (owner reference). Fractions of frame width/height. */
  regionMin?: number;
  regionMax?: number;
  /** Exponential smoothing factor in (0, 1]; lower is smoother. */
  smoothing?: number;
}

/**
 * Maps the index fingertip to a screen pointer: mirror x (the
 * camera view is mirrored so movement feels natural), expand
 * the comfortable center region to the full screen, clamp, and
 * smooth with an exponential moving average so the pointer
 * does not jitter. Pure and deterministic.
 */
export class GesturePointerMapper {
  private readonly regionMin: number;
  private readonly regionMax: number;
  private readonly smoothing: number;
  private current: { x: number; y: number } | undefined;

  constructor(options: GesturePointerOptions = {}) {
    this.regionMin = options.regionMin ?? 0.2;
    this.regionMax = options.regionMax ?? 0.8;
    this.smoothing = options.smoothing ?? 0.35;
  }

  reset(): void {
    this.current = undefined;
  }

  /** Returns the smoothed pointer in [0,1]x[0,1] screen space,
   * or undefined when landmarks are unusable. */
  push(landmarks: readonly HandLandmark[]): { x: number; y: number } | undefined {
    if (landmarks.length < 21) return undefined;
    const tip = landmarks[8] as HandLandmark;
    const span = this.regionMax - this.regionMin;
    const mapAxis = (value: number): number =>
      Math.min(1, Math.max(0, (value - this.regionMin) / span));
    const target = { x: mapAxis(1 - tip.x), y: mapAxis(tip.y) };
    if (!this.current) {
      this.current = target;
    } else {
      this.current = {
        x: this.current.x + (target.x - this.current.x) * this.smoothing,
        y: this.current.y + (target.y - this.current.y) * this.smoothing,
      };
    }
    return { ...this.current };
  }
}

export interface GestureDebounceOptions {
  /** Hold time to confirm a static pose (design: 400ms, pinch 250ms). */
  holdMs?: number;
  pinchHoldMs?: number;
  /** Pinch held past this becomes a drag (owner reference:
   * quick pinch = click, pinch and hold = drag). */
  dragHoldMs?: number;
  /** Minimum gap between fired actions (design: 1.0-1.2s). */
  cooldownMs?: number;
  /** Swipe: wrist x travel within the window (design: 25% in 300ms). */
  swipeWindowMs?: number;
  swipeTravel?: number;
  /** Scroll: fingertip y travel that emits one scroll step. */
  scrollStep?: number;
}

interface PoseSample {
  pose: GesturePose;
  sinceMs: number;
  fired: boolean;
}

/**
 * Debounce state machine over pose samples: a static pose must
 * hold continuously before it fires once, then a cooldown
 * suppresses repeats. Swipe is detected from wrist travel while
 * the palm is open. Feed samples at the throttled inference
 * rate (design: 15fps); timestamps are injected for testability.
 */
export class GestureDebouncer {
  private readonly holdMs: number;
  private readonly pinchHoldMs: number;
  private readonly dragHoldMs: number;
  private readonly cooldownMs: number;
  private readonly swipeWindowMs: number;
  private readonly swipeTravel: number;
  private readonly scrollStep: number;
  private current: PoseSample | undefined;
  private lastFiredAtMs = Number.NEGATIVE_INFINITY;
  private wristTrail: { x: number; atMs: number }[] = [];
  private paused = false;
  private dragging = false;
  private scrollAnchorY: number | undefined;

  constructor(options: GestureDebounceOptions = {}) {
    this.holdMs = options.holdMs ?? 400;
    this.pinchHoldMs = options.pinchHoldMs ?? 250;
    this.dragHoldMs = options.dragHoldMs ?? 600;
    this.cooldownMs = options.cooldownMs ?? 1000;
    this.swipeWindowMs = options.swipeWindowMs ?? 300;
    this.swipeTravel = options.swipeTravel ?? 0.25;
    this.scrollStep = options.scrollStep ?? 0.05;
  }

  reset(): void {
    this.current = undefined;
    this.lastFiredAtMs = Number.NEGATIVE_INFINITY;
    this.wristTrail = [];
    this.paused = false;
    this.dragging = false;
    this.scrollAnchorY = undefined;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /**
   * Feeds one frame. Returns the action to fire, or undefined.
   * `landmarks` may be empty when no hand is visible.
   */
  push(landmarks: readonly HandLandmark[], nowMs: number): GestureAction | undefined {
    const pose = landmarks.length >= 21 ? classifyGesturePose(landmarks) : 'other';
    const inCooldown = nowMs - this.lastFiredAtMs < this.cooldownMs;

    // Swipe: open palm, wrist travels far enough within window.
    if (pose === 'open-palm' && landmarks.length >= 21 && !this.paused) {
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
          // Camera frames are mirrored for the user: wrist moving
          // toward smaller x reads as a rightward swipe on screen.
          return { type: travel < 0 ? 'GESTURE_SWIPE_RIGHT' : 'GESTURE_SWIPE_LEFT' };
        }
      }
    } else {
      this.wristTrail = [];
    }

    // Drag release: the pinch ended while dragging.
    if (this.dragging && pose !== 'pinch') {
      this.dragging = false;
      this.current = undefined;
      return { type: 'GESTURE_DRAG_END' };
    }

    // Two-finger scroll: vertical fingertip travel in steps.
    if (pose === 'two-finger' && landmarks.length >= 21 && !this.paused) {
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

    if (pose === 'other') {
      this.current = undefined;
      return undefined;
    }
    if (!this.current || this.current.pose !== pose) {
      this.current = { pose, sinceMs: nowMs, fired: false };
      return undefined;
    }
    // Pinch held past the drag threshold becomes a drag, even
    // though the quick-pinch select already fired.
    if (
      pose === 'pinch'
      && !this.dragging
      && !this.paused
      && nowMs - this.current.sinceMs >= this.dragHoldMs
    ) {
      this.dragging = true;
      return { type: 'GESTURE_DRAG_START' };
    }
    const requiredHold = pose === 'pinch' || pose === 'middle-pinch'
      ? this.pinchHoldMs
      : this.holdMs;
    if (!this.current.fired && !inCooldown && nowMs - this.current.sinceMs >= requiredHold) {
      // Fist toggles pause even while paused (it is the resume
      // gesture); every other action is suppressed while paused.
      if (pose === 'closed-fist') {
        this.current.fired = true;
        this.lastFiredAtMs = nowMs;
        this.paused = !this.paused;
        return { type: 'GESTURE_PAUSE_TOGGLE', paused: this.paused };
      }
      if (this.paused) return undefined;
      this.current.fired = true;
      this.lastFiredAtMs = nowMs;
      if (pose === 'open-palm') return { type: 'GESTURE_OPEN' };
      if (pose === 'middle-pinch') return { type: 'GESTURE_SECONDARY' };
      return { type: 'GESTURE_SELECT' };
    }
    return undefined;
  }
}

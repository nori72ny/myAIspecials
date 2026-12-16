// P1 wiring adapter — TS port (2026-12-16, Lane A). Logic unchanged from impl/gestureP1Adapter.mjs.
// MediaPipe-style landmarks for
// 1-2 hands -> action-recognizer frame (gestureActions.mjs).
//
// Mirrors production geometry (gestureClassifier.ts at 5c53d4f):
// index fingertip (8) pointer, mirror-x + center-region mapping,
// pinch = thumb(4)-index(8) distance / wrist(0)-middleMCP(9)
// hand size, enter ratio 0.25. Apparent hand size (wrist->9)
// doubles as the depth proxy for air-tap / pull / push.
//
// Pure function, no DOM/camera. Transplant target:
// src/gesture/gestureP1Adapter.ts (mechanical type port).
//
// Known gap this exposes: production gestureCamera.ts creates
// the landmarker with numHands:1 and onLandmarks delivers a
// single hand, so two-hand scale CANNOT fire until the camera
// layer passes both hands (+ handedness). See WIRING doc.


import type { ActionFrame, ActionHand } from './gestureActions';
import type { HandLandmark } from './gestureClassifier';
export interface P1HandInput { landmarks: HandLandmark[]; handedness?: string }
export interface P1AdapterInput {
  t: number; armed: boolean; safetyTarget?: boolean;
  viewport?: { w: number; h: number }; hands: P1HandInput[];
}

export const P1_PINCH_ENTER_RATIO = 0.25;
export const P1_PINCH_EXIT_RATIO = 0.38;

const dist = (a: HandLandmark, b: HandLandmark) => Math.hypot(a.x - b.x, a.y - b.y);

export function handSize(landmarks: HandLandmark[] | null | undefined): number {
  if (!landmarks || landmarks.length < 21) return 0;
  return dist(landmarks[0], landmarks[9]);
}

export function pinchRatio(landmarks: HandLandmark[]): number {
  const size = handSize(landmarks);
  if (size <= 0) return Number.POSITIVE_INFINITY;
  return dist(landmarks[4], landmarks[8]) / size;
}

function fingerExtended(landmarks: HandLandmark[], tip: number, pip: number): boolean {
  return dist(landmarks[tip], landmarks[0]) > dist(landmarks[pip], landmarks[0]);
}

/** Production pose names -> recognizer pose names. */
export function recognizerPose(landmarks: HandLandmark[], pinch: boolean): ActionHand['pose'] {
  if (!landmarks || landmarks.length < 21) return null;
  const ext = [
    fingerExtended(landmarks, 8, 6),
    fingerExtended(landmarks, 12, 10),
    fingerExtended(landmarks, 16, 14),
    fingerExtended(landmarks, 20, 18),
  ];
  if (pinch) return null; // pinch owns the hand; pose must not
  // also read as open/two or swipe/scroll would double-fire.
  if (ext.every(Boolean)) return 'open';
  if (ext[0] && ext[1] && !ext[2] && !ext[3]) return 'two';
  if (ext[0] && !ext[1] && !ext[2] && !ext[3]) return 'point';
  return null;
}

/**
 * Stateful only for pinch hysteresis per hand slot, so a pinch
 * hovering at the enter ratio does not flicker scale/throw.
 */
export function createP1Adapter(options: { regionMin?: number; regionMax?: number } = {}) {
  const regionMin = options.regionMin ?? 0.2;
  const regionMax = options.regionMax ?? 0.8;
  const pinchState = new Map<string, boolean>(); // slot -> boolean

  const mapAxis = (v: number) =>
    Math.min(1, Math.max(0, (v - regionMin) / (regionMax - regionMin)));

  /**
   * input: { t, armed, safetyTarget, viewport:{w,h},
   *          hands: [{ landmarks, handedness?: 'Left'|'Right' }] }
   * output: recognizer frame, or null when no usable hand.
   * Hand ids: handedness when present (note: selfie-mirrored
   * labels flip; ids only need stability within a grip, and
   * L/R swap does not change scale/rotate magnitude), else
   * screen-x order.
   */
  function toFrame(input: P1AdapterInput): ActionFrame {
    const usable = (input.hands ?? []).filter(
      (h) => h && h.landmarks && h.landmarks.length >= 21 && handSize(h.landmarks) > 0,
    );
    if (usable.length === 0) {
      pinchState.clear();
      return { t: input.t, armed: !!input.armed, safetyTarget: !!input.safetyTarget, viewport: input.viewport, hands: [] };
    }
    const sorted = [...usable].sort(
      (a, b) => (1 - a.landmarks[8].x) - (1 - b.landmarks[8].x),
    );
    const hands = sorted.map((h, i) => {
      const id = h.handedness === 'Left' ? 'L'
        : h.handedness === 'Right' ? 'R'
        : (sorted.length > 1 ? (i === 0 ? 'L' : 'R') : 'R');
      const ratio = pinchRatio(h.landmarks);
      const was = pinchState.get(id) ?? false;
      const pinch = was ? ratio < P1_PINCH_EXIT_RATIO : ratio < P1_PINCH_ENTER_RATIO;
      pinchState.set(id, pinch);
      const tip = h.landmarks[8];
      return {
        id,
        x: mapAxis(1 - tip.x) * (input.viewport?.w ?? 1),
        y: mapAxis(tip.y) * (input.viewport?.h ?? 1),
        pinch,
        pose: recognizerPose(h.landmarks, pinch),
        scale: handSize(h.landmarks),
        wristDeg: undefined, // P2 knob needs wrist-angle source; not P1
      };
    });
    // Two hands claiming the same id (handedness glitch): keep
    // screen order ids so two-hand grip still forms.
    if (hands.length === 2 && hands[0].id === hands[1].id) {
      hands[0].id = 'L'; hands[1].id = 'R';
    }
    return {
      t: input.t,
      armed: !!input.armed,
      safetyTarget: !!input.safetyTarget,
      viewport: input.viewport,
      hands,
    };
  }

  return { toFrame, reset: () => pinchState.clear() };
}

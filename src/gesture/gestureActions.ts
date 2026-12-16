// Gesture ACTION extension recognizer — TS port (2026-12-16, Lane A).
// Mechanical port of impl/gestureActions.mjs (synthetic tests 19/19);
// logic unchanged. NOT yet applied to the repo / NOT production.
//
// Extends the existing single-hand state machine (click / dblclick /
// grab / drag / drop / pause, gesture-spec-2026-12-15) with the action
// vocabulary the owner asked for: expand / shrink / rotate / tap in
// the air / swipe / throw / frame-select / lasso / wrist-knob /
// pull-push depth / fine-precision mode / two-finger scroll /
// edge-snap / shake-cancel / two-palm stop.
//
// Deterministic pure decision unit: frames in -> events out.
// No DOM, no camera, no network, no OS input injection. Dispatch
// (DOM Pointer Events in ORIGIN, AccessibilityService strokes on
// Android, mouse injection on PC) is the caller's job.
//
// Frame:
//   { t,                 // monotonic ms
//     armed,             // clutch: open-hand arming already satisfied
//     safetyTarget,      // pointer is over a dangerous element
//     viewport: {w,h},   // for edge-snap (optional)
//     hands: [ { id:'L'|'R', x, y,          // cursor px
//                pinch,                     // thumb-index closed
//                pose,                      // 'open'|'fist'|'point'|'two'|'frame'|null
//                wristDeg,                  // wrist rotation, degrees
//                scale } ] }                // apparent hand size (depth proxy)
//
// Safety invariants (same floor as production):
//   * Nothing fires while not armed.
//   * Click-family (air-tap, dwell) never fires on a safety target.
//   * Hand loss cancels any in-progress two-hand / frame action.
//   * Shake only REQUESTS undo/cancel; the caller decides.
//   * Push-away only proposes dismiss; closing needs confirmation.

export const ACTION_PROFILE = Object.freeze({
  scaleStartRatio: 1.12,     // two-pinch distance ratio to start scale
  rotateStartDeg: 10,        // two-pinch angle delta to start rotate
  swipeMinPx: 120,
  swipeMinVelPxPerSec: 900,
  swipeWindowMs: 400,
  swipeCooldownMs: 600,
  airTapScaleRatio: 1.18,    // apparent-size surge = push toward camera
  airTapWindowMs: 350,
  throwMinVelPxPerSec: 800,
  frameHoldMs: 400,
  lassoMinPathPx: 300,
  lassoClosePx: 60,
  knobStartDeg: 20,
  pullRatio: 1.35,           // sustained depth change
  pushRatio: 0.72,
  depthHoldMs: 250,
  scrollMinDeltaPx: 24,
  edgeSnapPx: 24,
  shakeReversals: 3,
  shakeWindowMs: 700,
  dwellMs: 900,              // opt-in only (profile.dwellEnabled)
  dwellEnabled: false,
  fineGain: 0.35,
});


export interface ActionHand {
  id: string; x: number; y: number; pinch?: boolean;
  pose?: 'open' | 'fist' | 'point' | 'two' | 'frame' | null;
  wristDeg?: number; scale?: number;
}
export interface ActionFrame {
  t: number; armed: boolean; safetyTarget?: boolean;
  viewport?: { w: number; h: number }; hands: ActionHand[];
}
export interface ActionEvent { type: string; t: number; [key: string]: unknown }
export type ActionProfile = typeof ACTION_PROFILE;

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const angleDeg = (a: { x: number; y: number }, b: { x: number; y: number }) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
function angleDelta(a: number, b: number): number {
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

export function createActionRecognizer(profile: Partial<ActionProfile> = {}) {
  const P = { ...ACTION_PROFILE, ...profile };
  const log: Record<string, unknown>[] = [];

  let twoHand: { mode: string; d0: number; a0: number; lastFactor: number; lastDeg: number } | null = null;   // {mode:'pending'|'scale'|'rotate', d0, a0, lastFactor, lastDeg}
  let swipeTrack: { id: string; samples: { t: number; x: number; y: number }[] } | null = null; // {id, samples:[{t,x,y}]}
  let lastSwipeT = -Infinity;
  let airTapBase: { id: string; scale: number; t: number; surged?: boolean } | null = null; // {id, scale, t}
  let lastPinchHand: { id: string; samples: { t: number; x: number; y: number }[] } | null = null; // {id, samples} for throw velocity
  let frameSince: number | null = null;
  let lassoPath: { x: number; y: number }[] = [];
  let knob: { id: string; deg0: number; last: number } | null = null;      // {id, deg0, last}
  let depth: { id: string; scale0: number; since: number; fired: boolean } | null = null;     // {id, scale0, since, fired}
  let scrollLast: { id: string; x: number; y: number } | null = null;
  let edgeFired: string | null = null;
  let shake: { t: number; dir: number }[] = [];       // {t, dir}
  let shakeLastX: number | null = null;
  let dwell: { x: number; y: number; since: number } | null = null;     // {x,y,since}
  let fine = false;
  let twoPalmSince: number | null = null;

  function resetTransient(reason: string, t: number, ev: ActionEvent[]): void {
    if (twoHand && twoHand.mode !== 'pending') {
      ev.push({ type: `${twoHand.mode}-end`, t, reason });
    }
    twoHand = null; frameSince = null; lassoPath = []; knob = null;
    depth = null; scrollLast = null; edgeFired = null; dwell = null;
    if (fine) { fine = false; ev.push({ type: 'fine-end', t, reason }); }
  }

  function step(frame: ActionFrame): ActionEvent[] {
    const ev: ActionEvent[] = [];
    const t = frame.t;
    const hands = frame.hands ?? [];

    if (!frame.armed) { resetTransient('disarmed', t, ev); return ev; }
    if (hands.length === 0) { resetTransient('hand-lost', t, ev); return ev; }

    const pinching = hands.filter((h) => h.pinch);
    const open = hands.filter((h) => h.pose === 'open' && !h.pinch);

    // --- two open palms held = stop everything (safety) ---
    if (open.length >= 2) {
      if (twoPalmSince === null) twoPalmSince = t;
      else if (t - twoPalmSince >= 300) {
        ev.push({ type: 'stop-all', t });
        log.push({ kind: 'stop-all', t });
        twoPalmSince = null;
        resetTransient('stop-all', t, ev);
        return ev;
      }
    } else twoPalmSince = null;

    // --- two-hand pinch: scale (expand/shrink) or rotate ---
    if (pinching.length >= 2) {
      const [a, b] = pinching;
      const d = dist(a, b);
      const ang = angleDeg(a, b);
      if (!twoHand) {
        twoHand = { mode: 'pending', d0: d, a0: ang, lastFactor: 1, lastDeg: 0 };
      } else {
        const factor = d / twoHand.d0;
        const deg = angleDelta(twoHand.a0, ang);
        if (twoHand.mode === 'pending') {
          // Whichever signal crosses first wins; the other is locked out
          // for this grip so expand never twists the object by accident.
          if (factor >= P.scaleStartRatio || factor <= 1 / P.scaleStartRatio) {
            twoHand.mode = 'scale';
            ev.push({ type: 'scale-start', t, center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
          } else if (Math.abs(deg) >= P.rotateStartDeg) {
            twoHand.mode = 'rotate';
            ev.push({ type: 'rotate-start', t, center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
          } else if (!fine) {
            // Both pinching but neither scaling nor rotating yet and one
            // hand is still: that still hand is the precision clutch.
            fine = true;
            ev.push({ type: 'fine-start', t, gain: P.fineGain });
          }
        }
        if (twoHand.mode === 'scale' && Math.abs(factor - twoHand.lastFactor) >= 0.02) {
          twoHand.lastFactor = factor;
          ev.push({ type: 'scale', t, factor, center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
        }
        if (twoHand.mode === 'rotate' && Math.abs(deg - twoHand.lastDeg) >= 2) {
          twoHand.lastDeg = deg;
          ev.push({ type: 'rotate', t, deg });
        }
        if ((twoHand.mode === 'scale' || twoHand.mode === 'rotate') && fine) {
          fine = false;
          ev.push({ type: 'fine-end', t, reason: twoHand.mode });
        }
      }
      return ev; // two-hand grip owns the frame
    }
    if (twoHand) {
      if (twoHand.mode !== 'pending') ev.push({ type: `${twoHand.mode}-end`, t, reason: 'released' });
      twoHand = null;
      if (fine) { fine = false; ev.push({ type: 'fine-end', t, reason: 'released' }); }
    }

    const hand = hands[0];

    // --- frame select: both hands in L pose, hold ---
    const framing = hands.filter((h) => h.pose === 'frame');
    if (framing.length >= 2) {
      if (frameSince === null) frameSince = t;
      else if (t - frameSince >= P.frameHoldMs) {
        const [a, b] = framing;
        ev.push({
          type: 'frame-select', t,
          rect: {
            x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
            w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y),
          },
        });
        frameSince = null;
      }
      return ev;
    }
    frameSince = null;

    // --- throw: pinch released while moving fast ---
    if (hand.pinch) {
      if (!lastPinchHand || lastPinchHand.id !== hand.id) {
        lastPinchHand = { id: hand.id, samples: [] };
      }
      lastPinchHand.samples.push({ t, x: hand.x, y: hand.y });
      lastPinchHand.samples = lastPinchHand.samples.filter((s) => t - s.t <= 150);
    } else if (lastPinchHand && lastPinchHand.samples.length >= 2) {
      const s = lastPinchHand.samples;
      const first = s[0], last = s[s.length - 1];
      const dt = (last.t - first.t) / 1000;
      if (dt > 0) {
        const vx = (last.x - first.x) / dt;
        const vy = (last.y - first.y) / dt;
        if (Math.hypot(vx, vy) >= P.throwMinVelPxPerSec && !frame.safetyTarget) {
          ev.push({ type: 'throw', t, vx: Math.round(vx), vy: Math.round(vy) });
        }
      }
      lastPinchHand = null;
    }

    // --- edge snap while dragging (pinch held near viewport edge) ---
    if (hand.pinch && frame.viewport) {
      const { w, h } = frame.viewport;
      const edge =
        hand.x <= P.edgeSnapPx ? 'left' :
        hand.x >= w - P.edgeSnapPx ? 'right' :
        hand.y <= P.edgeSnapPx ? 'top' :
        hand.y >= h - P.edgeSnapPx ? 'bottom' : null;
      if (edge && edge !== edgeFired) {
        edgeFired = edge;
        ev.push({ type: 'edge-snap', t, edge });
      } else if (!edge) edgeFired = null;
    }

    // --- wrist knob: pinch + twist (volume / zoom / scrub) ---
    if (hand.pinch && typeof hand.wristDeg === 'number') {
      if (!knob || knob.id !== hand.id) knob = { id: hand.id, deg0: hand.wristDeg, last: 0 };
      const deg = angleDelta(knob.deg0, hand.wristDeg);
      if (Math.abs(deg) >= P.knobStartDeg && Math.abs(deg - knob.last) >= 5) {
        knob.last = deg;
        ev.push({ type: 'knob', t, deg });
      }
    } else knob = null;

    // --- lasso: index-point trace that closes on itself ---
    if (hand.pose === 'point' && !hand.pinch) {
      lassoPath.push({ x: hand.x, y: hand.y });
      if (lassoPath.length > 240) lassoPath.shift();
      if (lassoPath.length >= 12) {
        let path = 0;
        for (let i = 1; i < lassoPath.length; i++) path += dist(lassoPath[i - 1], lassoPath[i]);
        const closure = dist(lassoPath[0], hand);
        if (path >= P.lassoMinPathPx && closure <= P.lassoClosePx) {
          const xs = lassoPath.map((p) => p.x), ys = lassoPath.map((p) => p.y);
          ev.push({
            type: 'lasso-select', t,
            rect: {
              x: Math.min(...xs), y: Math.min(...ys),
              w: Math.max(...xs) - Math.min(...xs),
              h: Math.max(...ys) - Math.min(...ys),
            },
          });
          lassoPath = [];
        }
      }
    } else lassoPath = [];

    // --- two-finger scroll ---
    if (hand.pose === 'two' && !hand.pinch) {
      if (scrollLast && scrollLast.id === hand.id) {
        const dy = hand.y - scrollLast.y;
        const dx = hand.x - scrollLast.x;
        if (Math.abs(dy) >= P.scrollMinDeltaPx || Math.abs(dx) >= P.scrollMinDeltaPx) {
          ev.push({ type: 'scroll', t, dx, dy });
          scrollLast = { id: hand.id, x: hand.x, y: hand.y };
        }
      } else scrollLast = { id: hand.id, x: hand.x, y: hand.y };
    } else scrollLast = null;

    // --- air tap (たたく): quick push toward camera and back ---
    if (hand.pose === 'open' && typeof hand.scale === 'number') {
      if (!airTapBase || airTapBase.id !== hand.id || t - airTapBase.t > P.airTapWindowMs) {
        airTapBase = { id: hand.id, scale: hand.scale, t, surged: false };
      } else {
        const ratio = hand.scale / airTapBase.scale;
        if (ratio >= P.airTapScaleRatio) airTapBase.surged = true;
        else if (airTapBase.surged && ratio <= 1.05) {
          if (!frame.safetyTarget) ev.push({ type: 'air-tap', t, x: hand.x, y: hand.y });
          else log.push({ kind: 'rejected', t, reason: 'safety-target', action: 'air-tap' });
          airTapBase = null;
        }
      }
    } else airTapBase = null;

    // --- pull toward / push away (sustained depth, palm) ---
    if (hand.pose === 'open' && typeof hand.scale === 'number') {
      if (!depth || depth.id !== hand.id) {
        depth = { id: hand.id, scale0: hand.scale, since: t, fired: false };
      } else if (!depth.fired && t - depth.since >= P.depthHoldMs) {
        const ratio = hand.scale / depth.scale0;
        if (ratio >= P.pullRatio) {
          ev.push({ type: 'pull-toward', t });
          depth.fired = true;
        } else if (ratio <= P.pushRatio) {
          // Proposal only: caller must confirm before closing anything.
          ev.push({ type: 'push-away-proposed', t, requiresConfirm: true });
          depth.fired = true;
        }
      }
    } else depth = null;

    // --- swipe: open palm, fast, dominant direction (nav / page) ---
    if (hand.pose === 'open' && !hand.pinch) {
      if (!swipeTrack || swipeTrack.id !== hand.id) {
        swipeTrack = { id: hand.id, samples: [] };
      }
      swipeTrack.samples.push({ t, x: hand.x, y: hand.y });
      swipeTrack.samples = swipeTrack.samples.filter((s) => t - s.t <= P.swipeWindowMs);
      const s = swipeTrack.samples;
      if (s.length >= 2 && t - lastSwipeT >= P.swipeCooldownMs) {
        const first = s[0];
        const dx = hand.x - first.x, dy = hand.y - first.y;
        const dt = (t - first.t) / 1000;
        const moved = Math.hypot(dx, dy);
        if (dt > 0 && moved >= P.swipeMinPx && moved / dt >= P.swipeMinVelPxPerSec) {
          const dir = Math.abs(dx) >= Math.abs(dy)
            ? (dx > 0 ? 'right' : 'left')
            : (dy > 0 ? 'down' : 'up');
          ev.push({ type: 'swipe', t, dir });
          lastSwipeT = t;
          swipeTrack = { id: hand.id, samples: [{ t, x: hand.x, y: hand.y }] };
        }
      }

      // --- shake: rapid left-right reversals = cancel/undo request ---
      if (shakeLastX !== null) {
        const dx = hand.x - shakeLastX;
        if (Math.abs(dx) >= 40) {
          const dir = dx > 0 ? 1 : -1;
          if (shake.length === 0 || shake[shake.length - 1].dir !== dir) {
            shake.push({ t, dir });
          }
          shake = shake.filter((s2) => t - s2.t <= P.shakeWindowMs);
          if (shake.length >= P.shakeReversals + 1) {
            ev.push({ type: 'cancel-request', t });
            shake = [];
          }
          shakeLastX = hand.x;
        }
      } else shakeLastX = hand.x;
    } else {
      swipeTrack = null; shake = []; shakeLastX = null;
    }

    // --- dwell click (accessibility, opt-in, default OFF) ---
    if (P.dwellEnabled && hand.pose === 'point' && !frame.safetyTarget) {
      if (!dwell || dist(dwell, hand) > 24) dwell = { x: hand.x, y: hand.y, since: t };
      else if (t - dwell.since >= P.dwellMs) {
        ev.push({ type: 'dwell-click', t, x: hand.x, y: hand.y });
        dwell = null;
      }
    } else dwell = null;

    return ev;
  }

  return { step, profile: P, log, get fine() { return fine; } };
}

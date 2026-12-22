/**
 * Gesture decision unit (integration candidate, 2026-12-15).
 * Pure deterministic state machine: samples -> events. No DOM/camera/network.
 * Tuned defaults: anchorMedian=true, fastDragConfirmSamples=2
 * (synthetic tuning REPORT_2026-12-15; real-hand optimality UNVERIFIED).
 */
export interface GestureSample {
  t: number; d: number; x: number; y: number;
  tracked?: boolean; targetId?: string; targetType?: string; safety?: boolean;
  fingers?: boolean[]; fist?: 'all' | 'partial' | 'none';
  clutch?: boolean; // deliberate re-arm pose (open palm) from classifier
  candidate?: { id: string; distance: number; safety?: boolean };
  anchorTargetGone?: boolean; permissionRevoked?: boolean;
  quality?: { fps?: number; lostRate?: number; jitterPx?: number };
}
export interface GestureEvent { type: string; t: number; [key: string]: unknown }
export type GestureProfile = Partial<typeof PROFILE>;
export const PROFILE = Object.freeze({
  onThreshold: 0.32, // precision sweep 2026-12-15 (was 0.35: non-op false downs)
  offThreshold: 0.42, // was 0.55: weak-open release failed
  onConfirmMs: 35, // nearmiss recovery 2026-12-15: 30->81.2%, 34/35->89.3% (30fps sample cliff), nonop false-down stays 0/60s; weak-pinch 65.9->54.7 tradeoff          // d < ON continuous, min 2 samples (§3.7)
  offConfirmMs: 30, // external-fix sweep: weak-open +0.5pt, less latency         // d > OFF continuous, min 2 samples (§3.7)
  minConfirmSamples: 2,
  grabHoldMs: 260, // external-fix: hold latency -40ms, rates unchanged in sweep          // hold -> GRABBED (§3.2, amendment §2.1/2.2)
  shortPinchMs: 250,        // duration < 250 = double-click component;
                            // 250..299 = single click only (§3.2)
  doubleClickIntervalMs: 350, // 1st release-confirm -> 2nd ON-confirm (§3.5)
  refractoryMs: 180,        // after RELEASE; same-target+radius exempt (§3.5)
  anchorRadiusPx: 50,       // judgement: spec names the radius, no value
  dragStartPx: 32,          // Fast-Drag / drag start distance (§3.3, §5.1)
  fistIdleMs: 150,          // IDLE fist -> pause (§3.8)
  fistDragMs: 400,          // GRABBED/DRAGGING fist (ALL fingers) -> pause+cancel
  fistPinchMs: 400,         // judgement: PINCH_DOWN treated like GRABBED
  snapHysteresisPx: 15,     // exit threshold = enter + 15px (§3.9)
  lostPinchCancelMs: 300,   // tracking loss in PINCH_DOWN (§3.8 table);
                            // GRABBED/DRAGGING/frozen loss = immediate cancel
  resumeStableMs: 150,      // stable open hand required after pause/loss
  longHoldWarnMs: 10000,    // warn, never force-drop (§3.8)
  degradedFpsBelow: 11, // camera nominal ~15fps; 20 meant always degraded     // judgement thresholds (§4.2 names indicators,
  degradedLostRateAbove: 0.10, // not values)
  degradedJitterPxAbove: 14, // raw-vs-filtered deviation; intentional moves inflate it
  degradedConfirmMultiplier: 1.5, // confirm times lengthen when degraded
  anchorMedian: true,      // tuning 2026-12-15: anchor = median of ON-window positions
  fastDragConfirmSamples: 2, // tuning: consecutive >=dragStartPx samples to Fast-Drag
  dFilterTauMs: 15,        // pinch-ratio EMA smoothing (precision sweep 2026-12-15)
  clutchRequired: true,    // external audit 2026-12-15: non-operation false downs
  clutchArmMs: 200,        // open-palm clutch held this long re-arms
  clutchOpenThreshold: 0.55, // arm hysteresis: arm >0.55, pinch on <0.32/off >0.42
  clutchArmWindowMs: 5000, // armed window; refreshed by down/release, then disarms
  velocityGatePxPerSec: 500, // pinch starting while pointer flies = conversation, not intent
});

const dist = (a: {x:number;y:number}, b: {x:number;y:number}): number => Math.hypot(a.x - b.x, a.y - b.y);

export function createGesture(profile: GestureProfile = {}) {
  const P = { ...PROFILE, ...profile };
  let state: string = 'idle'; // idle|pinch|grabbed|dragging|paused|ignore|reacquire
  const log: Record<string, unknown>[] = [{ kind: 'profile', profile: { ...P } }];

  let onSince: number | null = null, onSamples = 0;         // ON-confirm pending (idle)
  let onWindowPos: {x:number;y:number}[] = [];                      // positions during ON window (anchor median)
  let fastDragStreak = 0;
  let offSince: number | null = null, offSamples = 0;       // OFF-confirm pending (active)
  let frozen: any = null;                          // release freeze (§3.6)
  let anchor: any = null;                          // {x,y,targetId,targetType}
  let pinchDownT: number | null = null, grabT: number | null = null, warnedLongHold = false;
  let doubleCandidate = false;
  let lastDragPos: {x:number;y:number} | null = null;
  let fistSince: number | null = null;
  let lostSince: number | null = null;
  let stableOpenSince: number | null = null, stableOpenSamples = 0;
  let snapCandidateId: string | null = null;
  let degraded = false;
  let dFiltered: number | null = null; let dPrevT: number | null = null;
  // Last RELEASE (click or drop) for refractory; last short click for dbl.
  let lastRelease: any = null;      // {t, targetId, x, y}
  let armedUntil: number | null = null; // null until first sample (user just pressed ON = deliberate)
  let clutchSince: number | null = null;
  let posTrail: {x:number;y:number;t:number}[] = []; // ~100ms window for smoothed velocity
  let wasPinchIdle = false;
  let lastShortClick: any = null;   // {releaseT, targetId, x, y}

  const active = () => state === 'pinch' || state === 'grabbed' || state === 'dragging';

  function resetPinch() {
    anchor = null; pinchDownT = null; grabT = null; warnedLongHold = false;
    onSince = null; onSamples = 0; onWindowPos = []; fastDragStreak = 0;
    offSince = null; offSamples = 0; frozen = null;
    doubleCandidate = false; lastDragPos = null; snapCandidateId = null; wasPinchIdle = false;
  }
  function reject(t: number, reason: string, extra: Record<string, unknown> = {}): void {
    log.push({ kind: 'rejected-pinch', t, reason, ...extra });
  }

  function fistKind(s: GestureSample): string {
    if (Array.isArray(s.fingers)) {
      const n = s.fingers.filter(Boolean).length;
      if (n === s.fingers.length && n > 0) return 'all';
      if (n > 0) return 'partial';
      return 'none';
    }
    return s.fist === 'all' || s.fist === 'partial' ? s.fist : 'none';
  }

  let lastGoodT = 0;
  function step(raw: GestureSample): GestureEvent[] {
    // Non-finite sample = tracking loss (2026-12-22 fix: NaN d
    // poisoned dFiltered permanently; NaN x/y froze velocity and
    // anchor math). Never let it enter filter/trail state.
    if (!Number.isFinite(raw.t) || !Number.isFinite(raw.d)
      || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
      return step({ ...raw, t: Number.isFinite(raw.t) ? raw.t : lastGoodT,
        d: 1, x: lastDragPos?.x ?? anchor?.x ?? 0, y: lastDragPos?.y ?? anchor?.y ?? 0,
        tracked: false, targetId: 'none', candidate: undefined });
    }
    lastGoodT = raw.t;
    const s = {
      tracked: true, targetId: 'A', safety: false,
      anchorTargetGone: false, permissionRevoked: false, ...raw,
    };
    const ev: GestureEvent[] = [];
    const pos = { x: s.x, y: s.y };
    let dEff = s.d;
    if (s.tracked && P.dFilterTauMs > 0) {
      const dtMs = dPrevT === null ? 16.7 : Math.max(1, s.t - dPrevT);
      const a = 1 - Math.exp(-dtMs / P.dFilterTauMs);
      dFiltered = dFiltered === null ? s.d : dFiltered + a * (s.d - dFiltered);
      dEff = dFiltered;
    } else if (!s.tracked) { dFiltered = null; }
    dPrevT = s.t;
    const isPinch = dEff < P.onThreshold;
    const isOpen = dEff > P.offThreshold;
    const fist = fistKind(s);
    // Smoothed velocity: displacement over a ~100ms window, so a
    // single jitter spike at low fps is not read as flight.
    if (s.tracked) {
      posTrail.push({ ...pos, t: s.t });
      while (posTrail.length > 2 && s.t - (posTrail[0] as any).t > 100) posTrail.shift();
    } else posTrail = [];
    const trail0 = posTrail[0];
    const speedPxPerSec = trail0 && s.t - trail0.t >= 50
      ? (Math.hypot(pos.x - trail0.x, pos.y - trail0.y) * 1000) / (s.t - trail0.t) : 0;
    if (armedUntil === null) armedUntil = s.t + P.clutchArmWindowMs;

    // --- quality degradation (§4.2) ---
    if (s.quality) {
      const q = s.quality;
      const nowDegraded =
        (q.fps !== undefined && q.fps < P.degradedFpsBelow) ||
        (q.lostRate !== undefined && q.lostRate > P.degradedLostRateAbove) ||
        (q.jitterPx !== undefined && q.jitterPx > P.degradedJitterPxAbove);
      if (nowDegraded && !degraded) {
        degraded = true;
        ev.push({ type: 'degraded', t: s.t, quality: { ...q } });
        log.push({ kind: 'degraded', t: s.t, quality: { ...q }, profile: { ...P } });
      } else if (!nowDegraded && degraded) {
        degraded = false;
        ev.push({ type: 'recovered', t: s.t });
      }
    }
    const confirmScale = degraded ? P.degradedConfirmMultiplier : 1;

    // --- permission revoked: safety stop, no firing (§3.8) ---
    if (s.permissionRevoked) {
      if (active()) ev.push({ type: 'cancel', t: s.t, reason: 'permission', ...(lastDragPos ?? anchor ?? pos), targetId: anchor?.targetId });
      if (state !== 'paused') ev.push({ type: 'pause', t: s.t, reason: 'permission' });
      resetPinch(); state = 'paused'; stableOpenSince = null; stableOpenSamples = 0; armedUntil = 0;
      return ev;
    }

    // --- tracking loss (§3.8) ---
    if (!s.tracked) {
      armedUntil = 0; clutchSince = null;
      if (lostSince === null) lostSince = s.t;
      stableOpenSince = null; stableOpenSamples = 0;
      if (state === 'grabbed' || state === 'dragging') {
        // Immediate cancel, incl. while release-frozen. Never drop blind.
        ev.push({ type: 'cancel', t: s.t, reason: frozen ? 'lost-while-frozen' : 'lost-in-drag', ...(frozen ?? lastDragPos ?? anchor), targetId: anchor.targetId });
        log.push({ kind: 'cancel', t: s.t, reason: 'lost', state });
        resetPinch(); state = 'reacquire';
      } else if (state === 'pinch') {
        if (s.t - lostSince >= P.lostPinchCancelMs) {
          ev.push({ type: 'cancel', t: s.t, reason: 'lost-in-pinch', ...anchor, targetId: anchor.targetId });
          resetPinch(); state = 'reacquire';
        }
        // shorter loss: freeze the candidate, decide on return
      } else if (state === 'idle') {
        onSince = null; onSamples = 0; state = 'reacquire';
      }
      return ev;
    }
    lostSince = null;

    // --- anchor target disappeared (§3.2/§3.8, T28) ---
    if (active() && s.anchorTargetGone) {
      ev.push({ type: 'cancel', t: s.t, reason: 'anchor-target-gone', ...(lastDragPos ?? anchor), targetId: anchor.targetId });
      resetPinch(); state = 'ignore';
      return ev;
    }

    // --- fist / pause (§3.8, amendment §2.5) ---
    if (fist === 'all') {
      if (fistSince === null) fistSince = s.t;
      const held = s.t - fistSince;
      const threshold =
        state === 'idle' || state === 'reacquire' ? P.fistIdleMs :
        state === 'pinch' ? P.fistPinchMs :
        active() ? P.fistDragMs : null; // paused/ignore: already safe
      if (threshold !== null && held >= threshold && state !== 'paused') {
        if (active()) {
          ev.push({ type: 'cancel', t: s.t, reason: 'fist', ...(lastDragPos ?? anchor), targetId: anchor.targetId });
        }
        ev.push({ type: 'pause', t: s.t, reason: 'fist' });
        log.push({ kind: 'pause', t: s.t, reason: 'fist', fromState: state, fistHeldMs: held });
        resetPinch(); state = 'paused';
        stableOpenSince = null; stableOpenSamples = 0;
        return ev;
      }
      if (state === 'idle' || state === 'reacquire' || state === 'paused') {
        // A fist must not start a pinch while the pause timer runs.
        onSince = null; onSamples = 0;
        stableOpenSince = null; stableOpenSamples = 0;
        return ev;
      }
      // active + fist below threshold: hold. A fist's thumb-index
      // ratio exceeds the OFF threshold, so falling through would
      // take the normal release path and commit the drop before
      // the fist-cancel threshold (T19: 200ms all-fist in drag
      // must neither cancel nor drop).
      if (active() || state === 'pinch') return ev;
    } else {
      fistSince = null; // partial fist never pauses (T20)
    }

    // --- paused / reacquire: need stable open hand before accepting ---
    if (state === 'paused' || state === 'reacquire') {
      if (isOpen && fist !== 'all') {
        if (stableOpenSince === null) { stableOpenSince = s.t; stableOpenSamples = 1; }
        else stableOpenSamples++;
        if (s.t - stableOpenSince >= P.resumeStableMs && stableOpenSamples >= P.minConfirmSamples) {
          const was = state;
          state = 'idle'; stableOpenSince = null; stableOpenSamples = 0;
          ev.push({ type: 'resume', t: s.t, from: was });
        }
      } else {
        stableOpenSince = null; stableOpenSamples = 0;
        if (isPinch) reject(s.t, state === 'paused' ? 'paused' : 'reacquiring');
      }
      return ev;
    }

    // --- ignore: rejected pinch, wait for open hand ---
    if (state === 'ignore') {
      if (isOpen) state = 'idle';
      return ev;
    }

    // --- IDLE: ON confirmation (§3.7) ---
    if (state === 'idle') {
      // Clutch re-arm: deliberate open palm, well above OFF (hysteresis).
      if (s.clutch && dEff > P.clutchOpenThreshold && fist !== 'all') {
        if (clutchSince === null) clutchSince = s.t;
        if (s.t - clutchSince >= P.clutchArmMs && s.t > (armedUntil ?? 0)) {
          armedUntil = s.t + P.clutchArmWindowMs;
          ev.push({ type: 'armed', t: s.t, until: armedUntil });
          log.push({ kind: 'armed', t: s.t, until: armedUntil });
        } else if (s.t - clutchSince >= P.clutchArmMs) {
          armedUntil = Math.max(armedUntil ?? 0, s.t + P.clutchArmWindowMs);
        }
      } else clutchSince = null;
      if (!isPinch) { wasPinchIdle = false; onSince = null; onSamples = 0; onWindowPos = []; return ev; } // band/open breaks continuity
      if (P.clutchRequired && s.t > (armedUntil ?? 0)) {
        if (!wasPinchIdle) reject(s.t, 'not-armed', { targetId: s.targetId });
        wasPinchIdle = true; onSince = null; onSamples = 0; onWindowPos = [];
        return ev;
      }
      if (onSince === null && speedPxPerSec > P.velocityGatePxPerSec) {
        if (!wasPinchIdle) reject(s.t, 'velocity-gate', { targetId: s.targetId, speedPxPerSec: Math.round(speedPxPerSec) });
        wasPinchIdle = true; onSince = null; onSamples = 0; onWindowPos = [];
        return ev;
      }
      wasPinchIdle = true;
      if (onSince === null) { onSince = s.t; onSamples = 1; onWindowPos = [{ ...pos }]; }
      else { onSamples++; onWindowPos.push({ ...pos }); }
      if (s.t - onSince < P.onConfirmMs * confirmScale || onSamples < P.minConfirmSamples) return ev;

      // PINCH_DOWN would start here. Safety + refractory gates first.
      onSince = null; onSamples = 0;
      if (s.safety) {
        reject(s.t, 'safety-target', { targetId: s.targetId });
        state = 'ignore';
        return ev;
      }
      const sameAsRelease = lastRelease &&
        s.targetId === lastRelease.targetId &&
        dist(pos, lastRelease) <= P.anchorRadiusPx;
      if (lastRelease && s.t - lastRelease.t < P.refractoryMs && !sameAsRelease) {
        reject(s.t, 'refractory', { targetId: s.targetId, sinceReleaseMs: s.t - lastRelease.t });
        state = 'ignore';
        return ev;
      }
      state = 'pinch';
      armedUntil = s.t + P.clutchArmWindowMs;
      const med = (a: number[]): number => { const v=[...a].sort((p,q)=>p-q); return v[Math.floor(v.length/2)] as number; };
      const anchorPos = (P.anchorMedian && onWindowPos.length)
        ? { x: med(onWindowPos.map(p=>p.x)), y: med(onWindowPos.map(p=>p.y)) } : pos;
      onWindowPos = [];
      anchor = { x: anchorPos.x, y: anchorPos.y, targetId: s.targetId, targetType: s.targetType };
      pinchDownT = s.t;
      lastDragPos = { ...pos };
      doubleCandidate = Boolean(lastShortClick &&
        s.t - lastShortClick.releaseT <= P.doubleClickIntervalMs &&
        s.targetId === lastShortClick.targetId &&
        dist(pos, lastShortClick) <= P.anchorRadiusPx);
      ev.push({ type: 'down', t: s.t, ...pos, targetId: s.targetId, doubleCandidate });
      log.push({ kind: 'transition', t: s.t, to: 'pinch', targetId: s.targetId, doubleCandidate });
      return ev;
    }

    // --- active: PINCH_DOWN / GRABBED / DRAGGING ---
    // Snap candidate with hysteresis (§3.9, T27). Safety zones never enter.
    if ((state === 'grabbed' || state === 'dragging') && !s.candidate && snapCandidateId !== null) {
      // Pointer left every eligible target: clear the stale snap
      // candidate so releasing in blank area cannot drop onto it.
      snapCandidateId = null;
      ev.push({ type: 'candidate', t: s.t, candidateId: null });
    }
    if ((state === 'grabbed' || state === 'dragging') && s.candidate) {
      const c = s.candidate;
      if (c.safety) {
        if (snapCandidateId !== null) { snapCandidateId = null; ev.push({ type: 'candidate', t: s.t, candidateId: null }); }
      } else if (snapCandidateId === c.id) {
        if (c.distance > P.snapHysteresisPx) {
          snapCandidateId = null;
          ev.push({ type: 'candidate', t: s.t, candidateId: null });
        }
      } else if (c.distance <= 0) {
        snapCandidateId = c.id;
        ev.push({ type: 'candidate', t: s.t, candidateId: c.id });
      }
    }

    if (isOpen) {
      // Release pending. Freeze at first OFF-exceed sample (§3.6);
      // band return resets the timer and re-freezes on next exceed (T14).
      if (offSince === null) {
        offSince = s.t; offSamples = 1;
        frozen = {
          x: pos.x, y: pos.y, targetId: s.targetId, safety: s.safety,
          candidateId: snapCandidateId,
        };
      } else {
        offSamples++;
        // Drop-target revalidation (2026-12-22 fix): position
        // stays frozen against release jitter, but target /
        // safety / candidate track the pointer through the
        // confirm window, so moving onto a safety target (or
        // off the candidate) after first OFF-exceed cannot
        // commit a stale drop.
        frozen.targetId = s.targetId;
        frozen.safety = s.safety;
        frozen.candidateId = snapCandidateId;
      }
      if (s.t - offSince < P.offConfirmMs * confirmScale || offSamples < P.minConfirmSamples) return ev;

      // RELEASE confirmed.
      const durationMs = s.t - pinchDownT;
      if (state === 'pinch' && frozen.targetId !== anchor.targetId) {
        // DOWN/UP element mismatch: pointer drifted to another
        // element during the pinch; never click either one.
        ev.push({ type: 'cancel', t: s.t, reason: 'target-mismatch', x: anchor.x, y: anchor.y, targetId: anchor.targetId, upTargetId: frozen.targetId });
        log.push({ kind: 'cancel', t: s.t, reason: 'target-mismatch', downTargetId: anchor.targetId, upTargetId: frozen.targetId });
        lastShortClick = null;
        lastRelease = { t: s.t, targetId: anchor.targetId, x: anchor.x, y: anchor.y };
      } else if (state === 'pinch') {
        ev.push({ type: 'click', t: s.t, x: anchor.x, y: anchor.y, targetId: anchor.targetId, durationMs });
        const isShort = durationMs < P.shortPinchMs;
        if (doubleCandidate && isShort) {
          ev.push({ type: 'dblclick', t: s.t, x: anchor.x, y: anchor.y, targetId: anchor.targetId });
          lastShortClick = null;
        } else if (isShort) {
          lastShortClick = { releaseT: s.t, targetId: anchor.targetId, x: anchor.x, y: anchor.y };
        } else {
          lastShortClick = null; // 250..299ms: not a component (T03)
        }
        lastRelease = { t: s.t, targetId: anchor.targetId, x: anchor.x, y: anchor.y };
      } else {
        // GRABBED / DRAGGING release -> drop at frozen position/target.
        if (frozen.safety) {
          ev.push({ type: 'drop-rejected', t: s.t, x: frozen.x, y: frozen.y, targetId: frozen.targetId, reason: 'safety-target' });
          ev.push({ type: 'cancel', t: s.t, reason: 'drop-on-safety', x: anchor.x, y: anchor.y, targetId: anchor.targetId });
          log.push({ kind: 'drop-rejected', t: s.t, targetId: frozen.targetId });
        } else {
          ev.push({
            type: 'drop', t: s.t, x: frozen.x, y: frozen.y,
            targetId: frozen.candidateId ?? frozen.targetId,
            sourceTargetId: anchor.targetId,
          });
        }
        lastShortClick = null;
        lastRelease = { t: s.t, targetId: anchor.targetId, x: anchor.x, y: anchor.y };
      }
      armedUntil = s.t + P.clutchArmWindowMs;
      log.push({ kind: 'transition', t: s.t, to: 'idle', durationMs });
      resetPinch(); state = 'idle';
      return ev;
    }

    if (!isPinch) {
      // Hysteresis band: state maintained; release timer resets,
      // freeze retained until re-exceed or pinch return (§3.6, T14/T16).
      offSince = null; offSamples = 0;
    } else {
      // Pinch (re-)asserted: any pending release is cancelled (T13).
      offSince = null; offSamples = 0; frozen = null;
    }
    lastDragPos = { ...pos };
    const displacement = dist(pos, anchor);

    if (state === 'pinch') {
      const heldMs = s.t - pinchDownT;
      fastDragStreak = displacement >= P.dragStartPx ? fastDragStreak + 1 : 0;
      if (heldMs >= P.grabHoldMs || fastDragStreak >= P.fastDragConfirmSamples) {
        // Hold (300ms) OR Fast-Drag (>=28px before hold): grab wins over
        // click/dblclick; the two never double-fire (§3.3/§3.4).
        const fastDrag = heldMs < P.grabHoldMs;
        state = 'grabbed'; grabT = s.t;
        doubleCandidate = false; lastShortClick = null;
        ev.push({ type: 'grab', t: s.t, x: anchor.x, y: anchor.y, targetId: anchor.targetId, fastDrag, heldMs });
        log.push({ kind: 'transition', t: s.t, to: 'grabbed', fastDrag, heldMs, displacement });
        if (displacement >= P.dragStartPx) {
          state = 'dragging';
          ev.push({ type: 'dragstart', t: s.t, ...pos, targetId: anchor.targetId, scrollLock: true });
        }
      }
      return ev;
    }

    // grabbed / dragging
    if (!warnedLongHold && grabT !== null && s.t - grabT > P.longHoldWarnMs) {
      warnedLongHold = true;
      ev.push({ type: 'long-hold-warning', t: s.t, targetId: anchor.targetId });
    }
    if (state === 'grabbed' && displacement >= P.dragStartPx) {
      state = 'dragging';
      ev.push({ type: 'dragstart', t: s.t, ...pos, targetId: anchor.targetId, scrollLock: true });
    } else if (state === 'dragging') {
      ev.push({ type: 'dragmove', t: s.t, ...pos, targetId: anchor.targetId, candidateId: snapCandidateId });
    }
    return ev;
  }

  return {
    step,
    get state() { return state; },
    get degraded() { return degraded; },
    get armedUntil() { return armedUntil; },
    profile: P,
    log,
  };
}

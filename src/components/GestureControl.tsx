/**
 * Gesture mode UI (Jarvis): camera preview, screen pointer,
 * state-machine dispatch (2026-12-15 integration).
 * Frames never leave the device. Click/grab/drag/pause are
 * decided by gestureStateMachine; targets pass the default-deny
 * allowlist in gestureSafety (approval/payment/deletion etc.
 * can never fire from gesture). Mouse/touch paths untouched.
 */
import { useEffect, useRef, useState } from 'react';
import { Hand } from 'lucide-react';
import {
  GestureDebouncer,
  GesturePointerMapper,
  classifyGesturePose,
  flexedFingers,
  normalizedPinchRatio,
  type GestureAction,
  type HandLandmark,
} from '../gesture/gestureClassifier';
import { createGesture, type GestureEvent } from '../gesture/gestureStateMachine';
import {
  gestureTargetAllowed,
  gestureZoomKind,
  isGestureSafetyTarget,
  resolveGestureTarget,
  resolveGestureZoomTarget,
} from '../gesture/gestureSafety';
import { gestureLoadErrorDetail, startGestureCamera, type GestureCameraHandle, type GestureHandInput } from '../gesture/gestureCamera';
import { createActionRecognizer, type ActionEvent } from '../gesture/gestureActions';
import { createP1Adapter } from '../gesture/gestureP1Adapter';
import { decideP1Action } from '../gesture/gestureP1Dispatch';
import {
  createPracticeSession, markPracticeSeen, shouldShowPractice,
} from '../gesture/gesturePractice';
import GesturePractice from './GesturePractice';
import GestureGuide from './GestureGuide';
import { deriveGuideContext, type GestureGuideContext, type GestureGuideItemId } from '../gesture/gestureGuide';

/** Allowlist gate (replaces the old label denylist). */
export function gestureSelectAllowed(element: Element | null): boolean {
  return gestureTargetAllowed(element);
}

function synthesizeClick(element: HTMLElement, x: number, y: number, double: boolean): void {
  const init: PointerEventInit = {
    bubbles: true, cancelable: true, clientX: x, clientY: y,
    pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1,
  };
  if (double) {
    // The state machine already emitted click for each pinch;
    // dispatching another click here would run the handler a
    // third time. Only the dblclick event remains.
    element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    return;
  }
  element.dispatchEvent(new PointerEvent('pointerdown', init));
  element.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
}

export default function GestureControl() {
  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  // External UX audit (51-54): a failed start only left status
  // text, with no visible way to retry. Keep the failure as a
  // state so the retry action can be offered explicitly.
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('');
  const [pose, setPose] = useState('');
  const [paused, setPaused] = useState(false);
  const [guideContext, setGuideContext] = useState<GestureGuideContext>('no-hand');
  const guideContextRef = useRef<GestureGuideContext>('no-hand');
  const updateGuideContext = (next: GestureGuideContext) => {
    if (guideContextRef.current !== next) { guideContextRef.current = next; setGuideContext(next); }
  };
  const [guidePerforming, setGuidePerforming] = useState<GestureGuideItemId | undefined>();
  const guidePerformingRef = useRef<GestureGuideItemId | undefined>(undefined);
  const updateGuidePerforming = (next: GestureGuideItemId | undefined) => {
    if (guidePerformingRef.current !== next) { guidePerformingRef.current = next; setGuidePerforming(next); }
  };
  const [pointer, setPointer] = useState<{ x: number; y: number } | undefined>();
  const [undoDrop, setUndoDrop] = useState<{ sourceId: string; targetId: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<GestureCameraHandle | undefined>(undefined);
  const debouncerRef = useRef(new GestureDebouncer());
  const mapperRef = useRef(new GesturePointerMapper());
  const machineRef = useRef(createGesture());
  const pointerRef = useRef<{ x: number; y: number } | undefined>(undefined);
  const hoverRef = useRef<HTMLElement | null>(null);
  const grabbedRef = useRef<HTMLElement | null>(null);
  const downElementRef = useRef<HTMLElement | null>(null);
  const candidateElementRef = useRef<HTMLElement | null>(null);
  const candidateRef = useRef<HTMLElement | null>(null);
  const targetIdsRef = useRef(new WeakMap<Element, string>());
  const targetSeqRef = useRef(0);
  const frameTimesRef = useRef<number[]>([]);
  const qualityRef = useRef<{t:number;lost:boolean}[]>([]);
  const jitterEmaRef = useRef(0);
  const scrollLockedRef = useRef(false);
  const adapterRef = useRef(createP1Adapter());
  const recognizerRef = useRef(createActionRecognizer());
  const handsRef = useRef<GestureHandInput[]>([]);
  const twoHandActiveRef = useRef(false);
  const suppressDropUntilRef = useRef(0);
  const scaleRef = useRef<{ el: HTMLElement; base: number; prevTransform: string } | null>(null);
  const elementScaleRef = useRef(new WeakMap<Element, number>());
  const practiceSessionRef = useRef(createPracticeSession());
  const [practiceOpen, setPracticeOpenState] = useState(false);
  const practiceOpenRef = useRef(false); // camera closure is stale for state
  const setPracticeOpen = (v: boolean) => { practiceOpenRef.current = v; setPracticeOpenState(v); };
  const [, setPracticeTick] = useState(0);

  const targetId = (element: Element | null): string => {
    if (!element) return 'none';
    // Stable app id from markup (data-gesture-target="kind:key")
    // so the app-side drop handler can identify list items across
    // renders; unmarked elements fall back to an ephemeral id.
    const marked = element.getAttribute('data-gesture-target');
    if (marked) return marked;
    let id = targetIdsRef.current.get(element);
    if (!id) {
      targetSeqRef.current += 1;
      id = `gesture-target-${targetSeqRef.current}`;
      targetIdsRef.current.set(element, id);
    }
    return id;
  };

  const clearHighlight = (ref: React.MutableRefObject<HTMLElement | null>) => {
    if (ref.current) ref.current.style.outline = '';
    ref.current = null;
  };
  const unlockScroll = () => {
    if (scrollLockedRef.current) {
      document.body.style.overflow = '';
      scrollLockedRef.current = false;
    }
  };
  const clearDragVisuals = () => {
    clearHighlight(grabbedRef);
    clearHighlight(candidateRef);
    unlockScroll();
  };

  useEffect(() => () => {
    handleRef.current?.stop();
    clearDragVisuals();
    clearHighlight(hoverRef);
  }, []);

  const dispatchDebounced = (action: GestureAction) => {
    if (action.type === 'GESTURE_SWIPE_LEFT' || action.type === 'GESTURE_SWIPE_RIGHT') return;
    window.dispatchEvent(new CustomEvent('orin-gesture', { detail: action }));
    const point = pointerRef.current;
    if (action.type === 'GESTURE_SCROLL') {
      window.scrollBy({ top: action.deltaY * window.innerHeight, behavior: 'smooth' });
    } else if (action.type === 'GESTURE_SECONDARY' && point) {
      const target = resolveGestureTarget(document.elementFromPoint(point.x, point.y)) as HTMLElement | null;
      if (target) {
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, button: 2,
        }));
      } else if (isGestureSafetyTarget(document.elementFromPoint(point.x, point.y))) {
        setStatus('承認などの操作はジェスチャーでは実行できません');
      }
    }
  };

  const dispatchMachineEvents = (events: GestureEvent[]) => {
    for (const event of events) {
      window.dispatchEvent(new CustomEvent('orin-gesture-state', { detail: event }));
      const x = typeof event.x === 'number' ? event.x : pointerRef.current?.x ?? 0;
      const y = typeof event.y === 'number' ? event.y : pointerRef.current?.y ?? 0;
      switch (event.type) {
        case 'down': {
          const target = resolveGestureTarget(document.elementFromPoint(x, y)) as HTMLElement | null;
          if (target) target.style.outline = '2px solid #f59e0b';
          grabbedRef.current = target;
          downElementRef.current = target; // DOWN element identity for UP match
          break;
        }
        case 'armed': {
          setStatus('ジェスチャー受付中：ピンチでクリック、長押しでつかむ');
          break;
        }
        case 'click':
        case 'dblclick': {
          clearHighlight(grabbedRef);
          const target = resolveGestureTarget(document.elementFromPoint(x, y)) as HTMLElement | null;
          // Keep the click bound to the target confirmed at pinch
          // down: if the DOM under the anchor changed, cancel
          // instead of clicking a different control.
          const bound = Boolean(event.targetId) && event.targetId !== 'none' && target !== null && targetId(target) === event.targetId;
          // DOWN/UP element identity + re-validate immediately
          // before dispatch: same connected element, still
          // explicitly marked and allowed, still under anchor.
          const sameElement = target !== null && target === downElementRef.current && target.isConnected;
          if (target && bound && sameElement && gestureTargetAllowed(target)) {
            synthesizeClick(target, x, y, event.type === 'dblclick');
          } else if (isGestureSafetyTarget(document.elementFromPoint(x, y))) {
            setStatus('承認などの操作はジェスチャーでは実行できません');
          }
          downElementRef.current = null;
          break;
        }
        case 'grab': {
          const target = resolveGestureTarget(document.elementFromPoint(x, y)) as HTMLElement | null;
          if (target) target.style.outline = '3px solid #38bdf8';
          grabbedRef.current = target;
          setStatus('つかんでいます。移動して指を開くと離します');
          break;
        }
        case 'dragstart': {
          if (!scrollLockedRef.current) {
            document.body.style.overflow = 'hidden';
            scrollLockedRef.current = true;
          }
          break;
        }
        case 'candidate': {
          clearHighlight(candidateRef);
          if (event.candidateId) {
            const target = resolveGestureTarget(document.elementFromPoint(x, y)) as HTMLElement | null;
            if (target && target !== grabbedRef.current) {
              target.style.outline = '3px dashed #22c55e';
              candidateRef.current = target;
              candidateElementRef.current = target;
            }
          }
          break;
        }
        case 'drop': {
          if (performance.now() < suppressDropUntilRef.current) {
            // Throw fired on this release: inertia only, no list move.
            candidateElementRef.current = null;
            downElementRef.current = null;
            clearDragVisuals();
            break;
          }
          const rawDropTarget = resolveGestureTarget(document.elementFromPoint(x, y)) as HTMLElement | null;
          // Re-validate at drop: explicitly marked, allowed, and
          // (when a snap candidate was shown) the same element.
          const dropTarget = rawDropTarget && rawDropTarget.isConnected && gestureTargetAllowed(rawDropTarget)
            && (!candidateElementRef.current || rawDropTarget === candidateElementRef.current)
            ? rawDropTarget : null;
          candidateElementRef.current = null;
          downElementRef.current = null;
          const sourceId = String(event.sourceTargetId ?? 'none');
          const dropId = dropTarget ? targetId(dropTarget) : String(event.targetId ?? 'none');
          const detail: { sourceTargetId: string; targetId: string; x: number; y: number; handled?: boolean } =
            { sourceTargetId: sourceId, targetId: dropId, x, y };
          window.dispatchEvent(new CustomEvent('orin-gesture-drop', { detail }));
          // Only a drop a list actually handled gets an Undo;
          // ignored/no-op drops clear any stale undo context.
          if (detail.handled) {
            setUndoDrop({ sourceId, targetId: dropId });
            setStatus('ドロップしました');
          } else {
            setUndoDrop(null);
            setStatus('ドロップ先では移動できませんでした');
          }
          clearDragVisuals();
          break;
        }
        case 'drop-rejected':
        case 'cancel': {
          setStatus(event.type === 'drop-rejected'
            ? '承認などの操作はジェスチャーでは実行できません'
            : 'ジェスチャーを取り消しました');
          clearDragVisuals();
          break;
        }
        case 'pause': {
          setPaused(true);
          setPointer(undefined);
          clearHighlight(hoverRef);
          clearDragVisuals();
          setStatus('ジェスチャー追跡を一時停止中（開いた手で再開）');
          break;
        }
        case 'resume': {
          setPaused(false);
          setStatus('ジェスチャー追跡を再開しました');
          break;
        }
        case 'degraded':
          setStatus('認識精度が低下しています。明るさや距離を調整してください');
          break;
        case 'recovered':
          setStatus('認識精度が回復しました');
          break;
        case 'long-hold-warning':
          setStatus('長くつかんでいます。指を開くと離します');
          break;
        default:
          break;
      }
    }
  };

  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden || !handleRef.current) return;
      // Backgrounding stops frame callbacks; cancel any active
      // drag/pinch so hidden time cannot commit a stale drop and
      // the scroll lock is released.
      const last = pointerRef.current ?? { x: 0, y: 0 };
      dispatchMachineEvents(machineRef.current.step({
        t: performance.now(), d: 1, x: last.x, y: last.y,
        tracked: false, targetId: 'none', permissionRevoked: true,
      }));
      clearDragVisuals();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dispatchP1Events = (events: ActionEvent[], now: number) => {
    for (const event of events) {
      if (practiceOpenRef.current) {
        if (practiceSessionRef.current.accept(event)) setPracticeTick((n) => n + 1);
        continue; // practice: real elements are never touched
      }
      const point = pointerRef.current;
      const center = (event.center as { x: number; y: number } | undefined) ?? point;
      const zoomEl = center
        ? resolveGestureZoomTarget(document.elementFromPoint(center.x, center.y)) as HTMLElement | null
        : null;
      const clickTarget = point
        ? resolveGestureTarget(document.elementFromPoint(point.x, point.y)) as HTMLElement | null
        : null;
      const grabbed = grabbedRef.current;
      const action = decideP1Action(event, {
        practice: false,
        // Scale target: zoom mark only. Air-tap target: click allowlist.
        target: event.type.startsWith('scale')
          ? (zoomEl ? { allowed: true, safety: false, kind: gestureZoomKind(zoomEl) } : null)
          : (clickTarget
            ? { allowed: gestureTargetAllowed(clickTarget), safety: false, kind: null }
            : (point && isGestureSafetyTarget(document.elementFromPoint(point.x, point.y))
              ? { allowed: false, safety: true, kind: null } : null)),
        grabbed: grabbed
          ? { allowed: gestureTargetAllowed(grabbed), safety: false, kind: gestureZoomKind(grabbed), id: targetId(grabbed) }
          : null,
        dragging: machineRef.current.state === 'dragging',
        baseScale: scaleRef.current?.base ?? (zoomEl ? elementScaleRef.current.get(zoomEl) ?? 1 : 1),
      });
      switch (action.kind) {
        case 'tap': {
          // Re-validate immediately before dispatch (same as click).
          const x = action.x as number; const y = action.y as number;
          const target = resolveGestureTarget(document.elementFromPoint(x, y)) as HTMLElement | null;
          if (target && target.isConnected && gestureTargetAllowed(target)) {
            synthesizeClick(target, x, y, false);
          } else if (isGestureSafetyTarget(document.elementFromPoint(x, y))) {
            setStatus('承認などの操作はジェスチャーでは実行できません');
          }
          break;
        }
        case 'navigate':
          window.dispatchEvent(new CustomEvent('orin-gesture-navigate', { detail: { dir: action.dir } }));
          setStatus(action.dir === 'left' ? '戻る方向へ払いました' : '進む方向へ払いました');
          break;
        case 'page-scroll':
          window.scrollBy({ top: (action.dir === 'down' ? 1 : -1) * window.innerHeight * 0.8, behavior: 'smooth' });
          break;
        case 'card-page':
          window.dispatchEvent(new CustomEvent('orin-gesture-card-page', { detail: { dir: action.dir } }));
          break;
        case 'throw-inertia':
          suppressDropUntilRef.current = now + 400;
          window.dispatchEvent(new CustomEvent('orin-gesture-throw', { detail: action }));
          setStatus('投げました（削除や確定はされません）');
          break;
        case 'edge-layout-proposal':
          window.dispatchEvent(new CustomEvent('orin-gesture-edge-snap', { detail: action }));
          setStatus('端への配置候補です（確定は通常操作で）');
          break;
        case 'scale-begin':
          if (zoomEl) {
            scaleRef.current = {
              el: zoomEl,
              base: elementScaleRef.current.get(zoomEl) ?? 1,
              prevTransform: zoomEl.style.transform,
            };
            zoomEl.style.transformOrigin = 'center center';
          }
          break;
        case 'scale-apply': {
          const s = scaleRef.current;
          if (s && s.el.isConnected && gestureZoomKind(s.el)) {
            s.el.style.transform = `scale(${action.factor as number})`;
            setStatus(`大きさ ${Math.round((action.factor as number) * 100)}%`);
          }
          break;
        }
        case 'scale-commit': {
          const s = scaleRef.current;
          if (s) {
            const m = /scale\(([\d.]+)\)/.exec(s.el.style.transform);
            elementScaleRef.current.set(s.el, m ? Number(m[1]) : s.base);
            scaleRef.current = null;
          }
          break;
        }
        case 'scale-restore': {
          const s = scaleRef.current;
          if (s) { s.el.style.transform = s.prevTransform; scaleRef.current = null; }
          break;
        }
        case 'stop-all':
          handleRef.current?.stop();
          handleRef.current = undefined;
          setOn(false); setPointer(undefined); setPaused(false);
          clearDragVisuals(); clearHighlight(hoverRef);
          setStatus('両手のひらでジェスチャーを止めました');
          break;
        case 'cancel-request':
          setStatus('取り消しの合図を受け取りました（自動では実行しません）');
          break;
        default:
          break; // reject / not-p1: no action, by design
      }
    }
  };

  // Feed both hands to the P1 recognizer every camera frame.
  // armed comes from the existing state-machine getter (armedUntil);
  // no second clutch implementation.
  const onHands = (hands: GestureHandInput[]) => {
    handsRef.current = hands;
    const now = performance.now();
    const machine = machineRef.current;
    const armed = machine.armedUntil !== null && now <= machine.armedUntil
      && machine.state !== 'paused';
    const point = pointerRef.current;
    const frame = adapterRef.current.toFrame({
      t: now, armed,
      safetyTarget: point ? isGestureSafetyTarget(document.elementFromPoint(point.x, point.y)) : false,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      hands,
    });
    // Two-hand pinch owns the frame: single-hand click/grab must
    // not fire while expanding (WIRING_P1 hole 4).
    const twoPinch = frame.hands.filter((h) => h.pinch).length >= 2;
    if (twoPinch && !twoHandActiveRef.current
      && (machine.state === 'pinch' || machine.state === 'grabbed' || machine.state === 'dragging')) {
      const last = point ?? { x: 0, y: 0 };
      dispatchMachineEvents(machine.step({
        t: now, d: 1, x: last.x, y: last.y, tracked: false, targetId: 'none',
      }));
      clearDragVisuals();
    }
    twoHandActiveRef.current = twoPinch;
    dispatchP1Events(recognizerRef.current.step(frame), now);
  };
  const onLandmarks = (landmarks: HandLandmark[] | null) => {
    if (twoHandActiveRef.current) return; // recognizer owns the frame
    const now = performance.now();
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (landmarks) {
          ctx.fillStyle = '#7dd3fc';
          for (const point of landmarks) {
            ctx.beginPath();
            ctx.arc((1 - point.x) * canvas.width, point.y * canvas.height, 2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
    // fps estimate for quality/degraded input.
    const times = frameTimesRef.current;
    times.push(now);
    while (times.length > 2 && now - (times[0] as number) > 1000) times.shift();
    const fps = times.length > 1
      ? ((times.length - 1) * 1000) / Math.max(1, now - (times[0] as number))
      : undefined;

    qualityRef.current.push({ t: now, lost: !landmarks });
    while (qualityRef.current.length > 2 && now - (qualityRef.current[0] as {t:number}).t > 2000) qualityRef.current.shift();
    if (!landmarks) {
      setPose('');
      updateGuideContext(deriveGuideContext({ paused: machineRef.current.state === 'paused', handTracked: false, hoverZoom: false, hoverAction: false }));
      updateGuidePerforming(undefined);
      // Hand lost must reach the state machine (drag cancel etc.).
      const last = pointerRef.current ?? { x: 0, y: 0 };
      dispatchMachineEvents(machineRef.current.step({
        t: now, d: 1, x: last.x, y: last.y, tracked: false, targetId: 'none',
      }));
      debouncerRef.current.setSuppressed(machineRef.current.state !== 'idle');
      return;
    }

    const poseNow = classifyGesturePose(landmarks);
    setPose(poseNow);
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const rawPoint = mapperRef.current.pushRaw(landmarks, viewport);
    const point = mapperRef.current.push(landmarks, now, viewport);
    if (!point) return;
    if (rawPoint) {
      const dev = Math.hypot(rawPoint.x - point.x, rawPoint.y - point.y);
      jitterEmaRef.current = jitterEmaRef.current * 0.9 + dev * 0.1;
    }
    pointerRef.current = point;
    const machine = machineRef.current;
    if (machine.state !== 'paused') setPointer(point);

    const element = document.elementFromPoint(point.x, point.y);
    const target = resolveGestureTarget(element) as HTMLElement | null;
    if (hoverRef.current && hoverRef.current !== target) hoverRef.current.style.outline = '';
    if (target && machine.state === 'idle') target.style.outline = '2px solid #38bdf8';
    hoverRef.current = target;
    updateGuideContext(deriveGuideContext({
      paused: machine.state === 'paused',
      handTracked: true,
      hoverZoom: Boolean(resolveGestureZoomTarget(element)),
      hoverAction: Boolean(target && gestureTargetAllowed(target)),
    }));
    updateGuidePerforming(
      machine.state === 'grabbed' || machine.state === 'dragging'
        ? 'grab'
        : machine.state === 'pinch'
          ? 'press'
          : undefined,
    );

    const events = machine.step({
      t: now,
      d: normalizedPinchRatio(landmarks, 8),
      x: point.x,
      y: point.y,
      tracked: true,
      targetId: targetId(target),
      safety: isGestureSafetyTarget(element),
      fingers: flexedFingers(landmarks),
      clutch: poseNow === 'open-palm', // deliberate re-arm pose
      candidate: (machine.state === 'grabbed' || machine.state === 'dragging') && target
        ? { id: targetId(target), distance: 0, safety: isGestureSafetyTarget(element) }
        : undefined,
      quality: {
        fps,
        lostRate: qualityRef.current.length
          ? qualityRef.current.filter((q) => q.lost).length / qualityRef.current.length
          : 0,
        jitterPx: jitterEmaRef.current,
      },
    });
    dispatchMachineEvents(events);
    debouncerRef.current.setSuppressed(machine.state !== 'idle');
    const action = debouncerRef.current.push(landmarks, now);
    if (action) dispatchDebounced(action);
  };

  const toggle = async () => {
    if (starting) return;
    if (on) {
      handleRef.current?.stop();
      handleRef.current = undefined;
      setOn(false);
      setFailed(false);
      setPointer(undefined);
      setPaused(false);
      setStatus('');
      clearDragVisuals();
      clearHighlight(hoverRef);
      machineRef.current = createGesture();
      mapperRef.current.reset();
      debouncerRef.current.reset();
      return;
    }
    if (!videoRef.current) return;
    setFailed(false);
    setStarting(true);
    setStatus('カメラを起動しています…');
    const handle = await startGestureCamera({
      video: videoRef.current,
      onLandmarks,
      onHands,
      onError: (error) => {
        setStatus(
          error === 'permission-denied'
            ? 'カメラがブロックされています。アドレスバーの鍵アイコンからカメラを許可してください'
            : error === 'no-camera'
              ? 'カメラが見つかりませんでした'
              : `ジェスチャーの読み込みに失敗しました（${gestureLoadErrorDetail()}）`,
        );
        setOn(false);
        setFailed(true);
        setStarting(false);
      },
    });
    setStarting(false);
    if (handle) {
      handleRef.current = handle;
      machineRef.current = createGesture();
      debouncerRef.current.reset();
      mapperRef.current.reset();
      adapterRef.current.reset();
      recognizerRef.current = createActionRecognizer();
      frameTimesRef.current = [];
      setOn(true);
      setPaused(false);
      setStatus('ジェスチャーON：人差し指でカーソル、ピンチでクリック、長押しでつかむ、グーで一時停止');
      if (shouldShowPractice(window.localStorage, true)) {
        practiceSessionRef.current.restart();
        setPracticeOpen(true);
      }
    }
  };

  return (
    <div className="origin-gesture">
      <button
        type="button"
        disabled={starting}
        onClick={() => void toggle()}
        aria-pressed={on}
        aria-label={on ? 'ジェスチャーを止める' : 'ジェスチャーを始める'}
        title="カメラ映像は端末内だけで処理します"
        className="origin-gesture__button"
      >
        <Hand aria-hidden="true" size={17} strokeWidth={2} />
        {starting ? '起動中…' : 'ジェスチャー'}
        {/* Mobile visible label (external re-inspection 7.4/10,
            2026-12-16): the <=639px rule hides the full label
            (font-size: 0) because the wide pill covered Orin's
            name tag, which left an unlabelled icon. This short
            label stacks under the icon; the button grows only
            48->56px wide (right-anchored, so growth is toward
            Orin and must stay minimal). aria-hidden: the
            button's aria-label already names the action. */}
        <span aria-hidden="true" className="origin-gesture__label">
          {starting ? '起動中' : on ? '操作中' : '手で操作'}
        </span>
        <span aria-hidden="true" className="origin-gesture__dot" />
      </button>
      {!on && !status && <div className="origin-gesture__caption">カメラ映像は端末内だけで処理します</div>}
      <div className="origin-gesture__pip" style={{ display: on ? 'block' : 'none' }}>
        <div className="origin-gesture__preview">
          <video ref={videoRef} playsInline muted />
          <canvas ref={canvasRef} width={160} height={120} />
        </div>
        {pose ? <p className="origin-gesture__pose">検出中：{pose}</p> : null}
      </div>
      {status ? <p role={failed ? 'alert' : 'status'} className="origin-gesture__status">{status}</p> : null}
      {failed && !on && !starting ? (
        <button
          type="button"
          className="origin-gesture__status"
          data-testid="gesture-retry"
          onClick={() => void toggle()}
        >
          ジェスチャーを再試行
        </button>
      ) : null}
      {undoDrop ? (
        <button
          type="button"
          className="origin-gesture__status"
          data-gesture-allow="undo-drop"
          onClick={() => {
            window.dispatchEvent(new CustomEvent('orin-gesture-drop-undo', { detail: undoDrop }));
            setUndoDrop(null);
            setStatus('ドロップを取り消しました');
          }}
        >
          ドロップを元に戻す
        </button>
      ) : null}
      {on && !practiceOpen ? (
        <button
          type="button"
          className="origin-gesture__status"
          data-gesture-exclude="practice-reopen"
          onClick={() => { practiceSessionRef.current.restart(); setPracticeOpen(true); }}
        >
          ジェスチャーの練習
        </button>
      ) : null}
      {practiceOpen ? (
        <GesturePractice
          state={practiceSessionRef.current.state}
          onSkipStep={() => { practiceSessionRef.current.skipStep(); setPracticeTick((n) => n + 1); }}
          onSkipAll={() => {
            practiceSessionRef.current.skipAll();
            markPracticeSeen(window.localStorage, 'skipped');
            setPracticeOpen(false);
          }}
          onRestart={() => { practiceSessionRef.current.restart(); setPracticeTick((n) => n + 1); }}
          onClose={() => {
            markPracticeSeen(window.localStorage, 'completed');
            setPracticeOpen(false);
          }}
        />
      ) : null}
      {on && !practiceOpen ? <GestureGuide context={guideContext} performing={guidePerforming} /> : null}
      {on && pointer && !paused ? (
        <div
          aria-hidden
          className="origin-gesture__pointer"
          style={{ left: pointer.x - 10, top: pointer.y - 10 }}
        />
      ) : null}
    </div>
  );
}

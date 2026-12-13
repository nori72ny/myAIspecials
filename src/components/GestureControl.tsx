/**
 * Gesture mode UI (Jarvis, 2026-12-12): camera preview with
 * landmark overlay, screen pointer, and action dispatch.
 * Frames never leave the device. Approval actions are excluded:
 * pinch-select refuses elements marked data-gesture-exclude and
 * any element whose label reads as an approval/confirm action.
 */
import { useEffect, useRef, useState } from 'react';
import {
  GestureDebouncer,
  GesturePointerMapper,
  classifyGesturePose,
  type GestureAction,
  type HandLandmark,
} from '../gesture/gestureClassifier';
import { startGestureCamera, type GestureCameraHandle } from '../gesture/gestureCamera';

const APPROVAL_LABEL_RE = /承認|許可|確定|公開|送信|削除|approve|confirm|publish/i;

export function gestureSelectAllowed(element: Element | null): boolean {
  if (!element) return false;
  if (element.closest('[data-gesture-exclude]')) return false;
  const label = `${element.textContent ?? ''} ${element.getAttribute('aria-label') ?? ''}`;
  return !APPROVAL_LABEL_RE.test(label);
}

export default function GestureControl() {
  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [status, setStatus] = useState('');
  const [pose, setPose] = useState('');
  const [pointer, setPointer] = useState<{ x: number; y: number } | undefined>();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<GestureCameraHandle | undefined>(undefined);
  const debouncerRef = useRef(new GestureDebouncer());
  const mapperRef = useRef(new GesturePointerMapper());
  const pointerRef = useRef<{ x: number; y: number } | undefined>(undefined);

  useEffect(() => () => handleRef.current?.stop(), []);

  const dispatch = (action: GestureAction) => {
    window.dispatchEvent(new CustomEvent('orin-gesture', { detail: action }));
    const point = pointerRef.current;
    if (!point) return;
    const x = point.x * window.innerWidth;
    const y = point.y * window.innerHeight;
    if (action.type === 'GESTURE_SELECT') {
      const element = document.elementFromPoint(x, y);
      const clickable = element?.closest('button, a, [role="button"]') ?? element;
      if (gestureSelectAllowed(clickable)) {
        (clickable as HTMLElement | null)?.click();
      } else {
        setStatus('承認などの操作はジェスチャーでは実行できません');
      }
    } else if (action.type === 'GESTURE_SCROLL') {
      window.scrollBy({ top: action.deltaY, behavior: 'smooth' });
    } else if (action.type === 'GESTURE_PAUSE_TOGGLE') {
      setStatus(action.paused ? 'ジェスチャー追跡を一時停止中（グーで再開）' : 'ジェスチャー追跡を再開しました');
    }
  };

  const onLandmarks = (landmarks: HandLandmark[] | null) => {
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
    if (!landmarks) {
      setPose('');
      return;
    }
    setPose(classifyGesturePose(landmarks));
    const mapped = mapperRef.current.push(landmarks);
    if (mapped) {
      pointerRef.current = mapped;
      setPointer(mapped);
    }
    const action = debouncerRef.current.push(landmarks, performance.now());
    if (action) dispatch(action);
  };

  const toggle = async () => {
    if (starting) return;
    if (on) {
      handleRef.current?.stop();
      handleRef.current = undefined;
      setOn(false);
      setPointer(undefined);
      setStatus('');
      return;
    }
    if (!videoRef.current) return;
    setStarting(true);
    try {
      const permission = await navigator.permissions?.query({ name: 'camera' as PermissionName });
      if (permission?.state === 'denied') {
        setStatus('カメラがブロックされています。アドレスバーの鍵アイコンからカメラを許可してください');
        setStarting(false);
        return;
      }
    } catch { /* permissions API unavailable */ }
    setStatus('カメラを起動しています…');
    const handle = await startGestureCamera({
      video: videoRef.current,
      onLandmarks,
      onError: (error) => {
        setStatus(
          error === 'permission-denied'
            ? 'カメラがブロックされています。アドレスバーの鍵アイコンからカメラを許可してください'
            : error === 'no-camera'
              ? 'カメラが見つかりませんでした'
              : 'ジェスチャーの読み込みに失敗しました',
        );
        setOn(false);
        setStarting(false);
      },
    });
    setStarting(false);
    if (handle) {
      handleRef.current = handle;
      debouncerRef.current.reset();
      mapperRef.current.reset();
      setOn(true);
      setStatus('ジェスチャーON：人差し指でカーソル、ピンチで選択、グーで一時停止');
    }
  };

  return (
    <div style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', bottom: 170, zIndex: 40, textAlign: 'center', pointerEvents: 'none' }}>
      <button type="button" disabled={starting} onClick={() => void toggle()} aria-pressed={on} className="pointer-events-auto min-h-12 min-w-12 rounded-full border border-gray-300 bg-white px-4 shadow">
        {starting ? '起動中…' : on ? 'ジェスチャーを止める' : 'ジェスチャーを始める'}
      </button>
      {!on && !status && <div className="mt-1 text-xs text-gray-500">カメラ映像は端末内だけで処理します</div>}
      <video
        ref={videoRef}
        playsInline
        muted
        style={{
          display: on ? 'block' : 'none',
          width: 160,
          transform: 'scaleX(-1)',
          borderRadius: 12,
        }}
      />
      <canvas
        ref={canvasRef}
        width={160}
        height={120}
        style={{ display: on ? 'block' : 'none' }}
      />
      {on && pose ? <p>検出中：{pose}</p> : null}
      {status ? <p role="status">{status}</p> : null}
      {on && pointer ? (
        <div
          aria-hidden
          style={{
            position: 'fixed',
            left: pointer.x * window.innerWidth - 10,
            top: pointer.y * window.innerHeight - 10,
            width: 20,
            height: 20,
            borderRadius: '50%',
            border: '2px solid #38bdf8',
            pointerEvents: 'none',
            zIndex: 9999,
          }}
        />
      ) : null}
    </div>
  );
}

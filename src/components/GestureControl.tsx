/**
 * Gesture mode UI (Jarvis, 2026-12-12): camera preview with
 * landmark overlay, screen pointer, and action dispatch.
 * Frames never leave the device. Approval actions are excluded:
 * pinch-select refuses elements marked data-gesture-exclude and
 * any element whose label reads as an approval/confirm action.
 */
import { useEffect, useRef, useState } from 'react';
import { Hand } from 'lucide-react';
import {
  GestureDebouncer,
  GesturePointerMapper,
  classifyGesturePose,
  type GestureAction,
  type HandLandmark,
} from '../gesture/gestureClassifier';
import { gestureLoadErrorDetail, startGestureCamera, type GestureCameraHandle } from '../gesture/gestureCamera';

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
  const hoverRef = useRef<HTMLElement | null>(null);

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
    const mapped = debouncerRef.current.isPaused ? undefined : mapperRef.current.push(landmarks);
    if (mapped) {
      pointerRef.current = mapped;
      setPointer(mapped);
      const el = document.elementFromPoint(mapped.x * window.innerWidth, mapped.y * window.innerHeight);
      const target = (el?.closest('button, a, [role="button"]') ?? null) as HTMLElement | null;
      if (hoverRef.current && hoverRef.current !== target) hoverRef.current.style.outline = '';
      if (target && gestureSelectAllowed(target)) target.style.outline = '2px solid #38bdf8';
      hoverRef.current = target;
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
              : `ジェスチャーの読み込みに失敗しました（${gestureLoadErrorDetail()}）`,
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
      {status ? <p role="status" className="origin-gesture__status">{status}</p> : null}
      {on && pointer ? (
        <div
          aria-hidden
          className="origin-gesture__pointer"
          style={{
            left: pointer.x * window.innerWidth - 10,
            top: pointer.y * window.innerHeight - 10,
          }}
        />
      ) : null}
    </div>
  );
}

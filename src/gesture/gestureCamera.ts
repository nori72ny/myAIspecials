/**
 * Camera + MediaPipe Hand Landmarker wiring (Jarvis gesture,
 * 2026-12-12). Frames stay on device: the video stream feeds a
 * hidden element, only 21 landmark coordinates leave the
 * landmarker, nothing is stored or sent. The model file is
 * loaded from Google's official MediaPipe model host;
 * the WASM runtime loads from the jsDelivr CDN (free, no data
 * sent). Dynamic import keeps the dependency out of the main
 * bundle until gesture mode is switched on.
 */
import type { HandLandmark } from './gestureClassifier';

export const HAND_LANDMARKER_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
export const MEDIAPIPE_WASM_CDN =
  '/mediapipe-wasm';
export const GESTURE_FRAME_INTERVAL_MS = 66; // ~15fps

export interface GestureCameraHandle {
  stop(): void;
}

export interface GestureHandInput {
  landmarks: HandLandmark[];
  handedness?: string; // 'Left' | 'Right' (selfie-mirrored; id stability only)
}

export type GestureCameraError = 'permission-denied' | 'no-camera' | 'load-failed';
let lastLoadErrorDetail = '';
export function gestureLoadErrorDetail(): string { return lastLoadErrorDetail; }

export async function startGestureCamera(options: {
  video: HTMLVideoElement;
  onLandmarks: (landmarks: HandLandmark[] | null) => void;
  // P1: both hands for expand/shrink. onLandmarks keeps receiving
  // the primary hand so the single-hand path is unchanged.
  onHands?: (hands: GestureHandInput[]) => void;
  onError: (error: GestureCameraError) => void;
}): Promise<GestureCameraHandle | undefined> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: 640, height: 480 },
      audio: false,
    });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    options.onError(name === 'NotFoundError' ? 'no-camera' : 'permission-denied');
    return undefined;
  }
  options.video.srcObject = stream;
  await options.video.play().catch(() => undefined);

  let landmarker: { detectForVideo: (video: HTMLVideoElement, ts: number) => { landmarks?: HandLandmark[][]; handedness?: { categoryName?: string }[][] }; close?: () => void };
  try {
    const vision = await import('@mediapipe/tasks-vision');
    const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_CDN);
    try {
      landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_LANDMARKER_MODEL_PATH, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 2,
      });
    } catch {
      landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_LANDMARKER_MODEL_PATH, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 2,
      });
    }
  } catch (error) {
    lastLoadErrorDetail = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 160) : String(error).slice(0, 160);
    stream.getTracks().forEach((track) => track.stop());
    options.onError('load-failed');
    return undefined;
  }

  let stopped = false;
  let lastRun = 0;
  let raf = 0;
  const loop = (now: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (document.visibilityState !== 'visible') return;
    if (now - lastRun < GESTURE_FRAME_INTERVAL_MS) return;
    lastRun = now;
    if (options.video.readyState < 2) return;
    try {
      const result = landmarker.detectForVideo(options.video, now);
      // onHands first: two-hand suppression must apply this frame.
      options.onHands?.((result.landmarks ?? []).map((landmarks, i) => ({
        landmarks,
        handedness: result.handedness?.[i]?.[0]?.categoryName,
      })));
      options.onLandmarks(result.landmarks?.[0] ?? null);
    } catch {
      options.onLandmarks(null);
      options.onHands?.([]);
    }
  };
  raf = requestAnimationFrame(loop);

  return {
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((track) => track.stop());
      options.video.srcObject = null;
      landmarker.close?.();
    },
  };
}

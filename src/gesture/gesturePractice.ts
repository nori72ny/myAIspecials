// First-run practice session — TS port (2026-12-16, Lane A). Logic unchanged.
// (初回練習画面) logic, 2026-12-16.
// Design §2: 的を叩く・広げる・払うを1回ずつ. Pure state unit;
// the React screen (GesturePractice.tsx) renders this state and
// feeds recognizer events in. While practice is open, P1
// dispatch returns {kind:'practice'} so nothing real fires.
//
// Completion is remembered per device via injected storage
// (localStorage in the app; a Map-like fake in tests). Skipping
// also counts as seen: practice must never nag or block use,
// and can be reopened from settings/help.


import type { ActionEvent } from './gestureActions';
export interface PracticeStep { id: string; title: string; instruction: string; hint: string }
export interface PracticeState {
  index: number; total: number; step: PracticeStep | null;
  completed: string[]; done: boolean; skipped: boolean;
}
export interface PracticeStorage {
  getItem(k: string): string | null; setItem(k: string, v: string): void;
}

export const PRACTICE_STORAGE_KEY = 'origin-gesture-practice-v1';

export const PRACTICE_STEPS = Object.freeze([
  Object.freeze({
    id: 'air-tap',
    title: 'たたく',
    instruction: '開いた手を、カメラへ素早く押し出して戻してください',
    hint: '動画の再生・一時停止や、大きなボタンを叩く動きです',
  }),
  Object.freeze({
    id: 'swipe',
    title: '払う',
    instruction: '開いた手のひらで、横へさっと払ってください',
    hint: 'カードや写真を次へ送る動きです',
  }),
  Object.freeze({
    id: 'scale',
    title: '広げる・小さくする',
    instruction: '両手でつまんで、離すと広がり、近づけると小さくなります',
    hint: '画像やパネルの大きさを変える動きです',
  }),
]);

/** Does this recognizer event complete the given step? */
export function practiceEventMatches(stepId: string, event: ActionEvent | null | undefined): boolean {
  if (!event) return false;
  switch (stepId) {
    case 'air-tap': return event.type === 'air-tap';
    case 'swipe':
      return event.type === 'swipe' && (event.dir === 'left' || event.dir === 'right');
    case 'scale':
      // Require an actual size change, not just gripping:
      // expand past 1.2x or shrink below 1/1.2.
      return event.type === 'scale'
        && ((event.factor as number) >= 1.2 || (event.factor as number) <= 1 / 1.2);
    default: return false;
  }
}

export function createPracticeSession() {
  let index = 0;
  let done = false;
  let skipped = false;
  const completed: string[] = [];

  return {
    get state(): PracticeState {
      return {
        index,
        total: PRACTICE_STEPS.length,
        step: done ? null : (PRACTICE_STEPS[index] as PracticeStep),
        completed: [...completed],
        done,
        skipped,
      };
    },
    /** Feed a recognizer event; returns true if it advanced. */
    accept(event: ActionEvent): boolean {
      if (done) return false;
      const step = PRACTICE_STEPS[index];
      if (!practiceEventMatches(step.id, event)) return false;
      completed.push(step.id);
      index += 1;
      if (index >= PRACTICE_STEPS.length) done = true;
      return true;
    },
    /** Skip current step (e.g. two hands not possible now). */
    skipStep() {
      if (done) return;
      index += 1;
      if (index >= PRACTICE_STEPS.length) { done = true; skipped = true; }
    },
    /** Skip whole practice; still counts as seen. */
    skipAll() { done = true; skipped = true; },
    restart() { index = 0; done = false; skipped = false; completed.length = 0; },
  };
}

/** storage: { getItem(k), setItem(k,v) } (localStorage shape). */
export function practiceSeen(storage: PracticeStorage | null | undefined): boolean {
  try {
    return storage?.getItem(PRACTICE_STORAGE_KEY) != null;
  } catch {
    return false; // storage unavailable: show once per session
  }
}

export function markPracticeSeen(storage: PracticeStorage | null | undefined, outcome: string): void {
  try {
    storage?.setItem(
      PRACTICE_STORAGE_KEY,
      JSON.stringify({ outcome, at: new Date().toISOString() }),
    );
  } catch {
    // Private mode etc.: practice simply reappears next time.
  }
}

/** Show on first gesture-mode start only, never automatically again. */
export function shouldShowPractice(storage: PracticeStorage | null | undefined, gestureStarting: boolean): boolean {
  return !!gestureStarting && !practiceSeen(storage);
}

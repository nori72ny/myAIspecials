// JARVISガイド処理ガード（純粋モジュール、2026-12-24 残欠陥修正）。
//
// 欠陥: 旧実装は開始直後に「350msで完了表示を消す」タイマーを無条件に
// 張り、その完了処理が5000ms watchdogまで消去していた。処理が本当に
// 終わったかどうかと無関係に watchdog が死ぬため、タイムアウト文言は
// 到達不能な死にコードだった。
//
// 本ガードの不変条件:
//  - watchdog（5000ms）は「処理完了の申告（complete）」でのみ解除される。
//    最低表示時間（350ms）の経過では解除されない。
//  - complete 前に watchdog が発火したら timed_out になり、遅れて来た
//    complete は無効（世代照合）。二重に終了通知しない。
//  - complete 後は最低表示時間を満たすまで settling（処理中表示を維持し
//    連打デバウンスも維持）し、満たしたら idle へ戻って onSettle を1回呼ぶ。
//  - cancel（画面の停止ボタン）は processing / settling のどちらでも
//    全タイマーを止めて cancelled になり、以後の complete / watchdog は無効。
//  - begin の再入は旧世代を破棄する。旧世代の complete は新世代を消せない。
// タイマーと時計は注入可能で、境界（349/350ms・4999/5000ms）を
// フェイクタイマーなしでも決定的にテストできる。外部送信・保存なし。

export const JARVIS_GUIDE_MIN_DISPLAY_MS = 350;
export const JARVIS_GUIDE_WATCHDOG_MS = 5000;
export { JARVIS_GUIDE_TIMEOUT_MESSAGE } from './originJarvisMessages';

export type JarvisProcessingState =
  | 'idle' | 'processing' | 'settling' | 'timed_out' | 'cancelled';

export interface JarvisProcessingGuardOptions {
  minDisplayMs?: number;
  watchdogMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** 処理中表示を消してよい瞬間（最低表示を満たして完了）に1回だけ呼ばれる。 */
  onSettle?: () => void;
  /** complete 申告なしに watchdog が発火した瞬間に1回だけ呼ばれる。 */
  onTimeout?: () => void;
}

export interface JarvisProcessingGuard {
  /** 処理開始。世代番号を返し、complete へ渡すことで旧世代の誤消去を防ぐ。 */
  begin(): number;
  /**
   * 処理完了の申告。watchdog はここでのみ解除される。
   * 世代不一致・タイムアウト後・キャンセル後・二重申告は false で無効。
   */
  complete(generation?: number): boolean;
  /** 画面ボタンによる中止。processing / settling のときだけ true。 */
  cancel(): boolean;
  /** アンマウント時。全タイマーを止め、以後の通知を一切しない。 */
  dispose(): void;
  state(): JarvisProcessingState;
  /** 処理中表示と連打デバウンスを維持すべきか（processing または settling）。 */
  isBusy(): boolean;
}

export function createJarvisProcessingGuard(
  options: JarvisProcessingGuardOptions = {},
): JarvisProcessingGuard {
  const minDisplayMs = options.minDisplayMs ?? JARVIS_GUIDE_MIN_DISPLAY_MS;
  const watchdogMs = options.watchdogMs ?? JARVIS_GUIDE_WATCHDOG_MS;
  if (!Number.isFinite(minDisplayMs) || minDisplayMs < 0) {
    throw new Error('jarvis_processing_guard_invalid_min_display');
  }
  if (!Number.isFinite(watchdogMs) || watchdogMs <= 0) {
    throw new Error('jarvis_processing_guard_invalid_watchdog');
  }
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer
    ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer
    ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let state: JarvisProcessingState = 'idle';
  let generation = 0;
  let startedAt = 0;
  let watchdogTimer: unknown = null;
  let settleTimer: unknown = null;
  let disposed = false;

  const clearWatchdog = () => {
    if (watchdogTimer !== null) clearTimer(watchdogTimer);
    watchdogTimer = null;
  };
  const clearSettle = () => {
    if (settleTimer !== null) clearTimer(settleTimer);
    settleTimer = null;
  };

  return {
    begin() {
      // dispose後の再利用は設計バグとして拒否する（外部指摘）。
      // アンマウント後に同じガードで処理中表示を復活させない。
      if (disposed) throw new Error('jarvis_processing_guard_disposed');
      generation += 1;
      const gen = generation;
      clearWatchdog();
      clearSettle();
      state = 'processing';
      startedAt = now();
      watchdogTimer = setTimer(() => {
        watchdogTimer = null;
        // 完了申告済み（settling）・中止・旧世代では発火しても何もしない。
        // ここへ来るのは complete が来なかった場合だけであり、
        // 最低表示時間の経過ではこのタイマーは消えない。
        if (disposed || gen !== generation || state !== 'processing') return;
        state = 'timed_out';
        options.onTimeout?.();
      }, watchdogMs);
      return gen;
    },
    complete(gen?: number) {
      if (disposed || state !== 'processing') return false;
      if (gen !== undefined && gen !== generation) return false;
      // watchdog の解除は完了申告のこの瞬間だけ。
      clearWatchdog();
      const remaining = minDisplayMs - (now() - startedAt);
      if (remaining <= 0) {
        state = 'idle';
        options.onSettle?.();
        return true;
      }
      state = 'settling';
      const settleGen = generation;
      settleTimer = setTimer(() => {
        settleTimer = null;
        if (disposed || settleGen !== generation || state !== 'settling') return;
        state = 'idle';
        options.onSettle?.();
      }, remaining);
      return true;
    },
    cancel() {
      if (disposed || (state !== 'processing' && state !== 'settling')) return false;
      clearWatchdog();
      clearSettle();
      state = 'cancelled';
      return true;
    },
    dispose() {
      disposed = true;
      clearWatchdog();
      clearSettle();
      state = 'idle';
    },
    state() {
      return state;
    },
    isBusy() {
      return state === 'processing' || state === 'settling';
    },
  };
}

// 処理ガード境界テスト（2026-12-24 残欠陥①の回帰）。
// 旧欠陥: 350ms完了タイマーが5000ms watchdogを消去し、タイムアウト文言が
// 到達不能だった。本テストは注入タイマー＋注入時計で境界を決定的に測る。
import { describe, expect, test } from 'vitest';
import {
  createJarvisProcessingGuard,
  JARVIS_GUIDE_MIN_DISPLAY_MS,
  JARVIS_GUIDE_WATCHDOG_MS,
  JARVIS_GUIDE_TIMEOUT_MESSAGE,
} from './originJarvisProcessingGuard';

function harness() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const events: string[] = [];
  const guard = createJarvisProcessingGuard({
    now: () => now,
    setTimer: (fn, ms) => {
      seq += 1;
      timers.set(seq, { at: now + ms, fn });
      return seq;
    },
    clearTimer: (handle) => { timers.delete(handle as number); },
    onSettle: () => events.push('settle'),
    onTimeout: () => events.push('timeout'),
  });
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = target;
  };
  return { guard, advance, events, pending: () => timers.size };
}

describe('JARVIS処理ガード', () => {
  test('定数: 最低表示350ms・watchdog5000ms・タイムアウト文言は未実行と次の手を含む', () => {
    expect(JARVIS_GUIDE_MIN_DISPLAY_MS).toBe(350);
    expect(JARVIS_GUIDE_WATCHDOG_MS).toBe(5000);
    expect(JARVIS_GUIDE_TIMEOUT_MESSAGE).toContain('操作は実行されていません');
    expect(JARVIS_GUIDE_TIMEOUT_MESSAGE).toContain('次の手');
  });

  test('回帰: complete申告が無ければ350ms経過でもwatchdogは生き、5000msでタイムアウトする', () => {
    const h = harness();
    h.guard.begin();
    h.advance(350);
    // 旧実装はここで完了扱いになり watchdog が消えていた。
    expect(h.guard.state()).toBe('processing');
    expect(h.guard.isBusy()).toBe(true);
    expect(h.events).toEqual([]);
    h.advance(5000 - 350 - 1);
    expect(h.guard.state()).toBe('processing');
    expect(h.events).toEqual([]);
    h.advance(1);
    expect(h.guard.state()).toBe('timed_out');
    expect(h.guard.isBusy()).toBe(false);
    expect(h.events).toEqual(['timeout']);
    // 遅れて来た complete は無効で、二重通知しない。
    expect(h.guard.complete()).toBe(false);
    h.advance(10_000);
    expect(h.events).toEqual(['timeout']);
  });

  test('即時complete: 最低表示349msまではsettling、350msでsettleが1回だけ', () => {
    const h = harness();
    const gen = h.guard.begin();
    expect(h.guard.complete(gen)).toBe(true);
    expect(h.guard.state()).toBe('settling');
    expect(h.guard.isBusy()).toBe(true);
    h.advance(349);
    expect(h.events).toEqual([]);
    h.advance(1);
    expect(h.guard.state()).toBe('idle');
    expect(h.guard.isBusy()).toBe(false);
    expect(h.events).toEqual(['settle']);
    // watchdog は解除済みで、5000msを過ぎてもタイムアウトしない。
    h.advance(10_000);
    expect(h.events).toEqual(['settle']);
    expect(h.pending()).toBe(0);
  });

  test('最低表示を過ぎてからcomplete: 即settleし、watchdogは発火しない', () => {
    const h = harness();
    const gen = h.guard.begin();
    h.advance(1000);
    expect(h.guard.complete(gen)).toBe(true);
    expect(h.guard.state()).toBe('idle');
    expect(h.events).toEqual(['settle']);
    h.advance(10_000);
    expect(h.events).toEqual(['settle']);
  });

  test('complete直前（4999ms）の申告は有効でタイムアウトしない', () => {
    const h = harness();
    const gen = h.guard.begin();
    h.advance(4999);
    expect(h.guard.complete(gen)).toBe(true);
    h.advance(10_000);
    expect(h.events).toEqual(['settle']);
  });

  test('二重completeは2回目が無効', () => {
    const h = harness();
    const gen = h.guard.begin();
    expect(h.guard.complete(gen)).toBe(true);
    expect(h.guard.complete(gen)).toBe(false);
    h.advance(350);
    expect(h.events).toEqual(['settle']);
  });

  test('cancel: processing中の中止でwatchdogもcompleteも無効になる', () => {
    const h = harness();
    const gen = h.guard.begin();
    h.advance(100);
    expect(h.guard.cancel()).toBe(true);
    expect(h.guard.state()).toBe('cancelled');
    expect(h.guard.isBusy()).toBe(false);
    expect(h.guard.complete(gen)).toBe(false);
    expect(h.guard.cancel()).toBe(false);
    h.advance(10_000);
    expect(h.events).toEqual([]);
    expect(h.pending()).toBe(0);
  });

  test('cancel: settling中（完了申告後・最低表示前）の中止でsettleは来ない', () => {
    const h = harness();
    const gen = h.guard.begin();
    expect(h.guard.complete(gen)).toBe(true);
    h.advance(100);
    expect(h.guard.cancel()).toBe(true);
    h.advance(10_000);
    expect(h.events).toEqual([]);
  });

  test('世代: 再begin後に旧世代completeは新世代を消せず、新世代は自分のwatchdogで守られる', () => {
    const h = harness();
    const oldGen = h.guard.begin();
    h.advance(100);
    const newGen = h.guard.begin();
    expect(newGen).not.toBe(oldGen);
    expect(h.guard.complete(oldGen)).toBe(false);
    expect(h.guard.state()).toBe('processing');
    h.advance(5000);
    expect(h.guard.state()).toBe('timed_out');
    expect(h.events).toEqual(['timeout']);
  });

  test('dispose: 以後タイマーは一切通知しない', () => {
    const h = harness();
    const gen = h.guard.begin();
    h.guard.dispose();
    expect(h.guard.complete(gen)).toBe(false);
    h.advance(10_000);
    expect(h.events).toEqual([]);
    expect(h.pending()).toBe(0);
  });

  test('dispose後のbeginは拒否し、タイマーを張らない（外部指摘）', () => {
    const h = harness();
    h.guard.begin();
    h.guard.dispose();
    expect(() => h.guard.begin()).toThrow('jarvis_processing_guard_disposed');
    expect(h.pending()).toBe(0);
    h.advance(10_000);
    expect(h.events).toEqual([]);
  });

  test('不正な設定値は生成時に拒否する（fail-closed）', () => {
    expect(() => createJarvisProcessingGuard({ watchdogMs: 0 })).toThrow();
    expect(() => createJarvisProcessingGuard({ watchdogMs: Number.NaN })).toThrow();
    expect(() => createJarvisProcessingGuard({ minDisplayMs: -1 })).toThrow();
  });
});

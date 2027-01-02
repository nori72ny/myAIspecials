import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyGestureOrder,
  gestureOrderStorageKey,
  loadGestureOrder,
  parseGestureDropDetail,
  reorderByGestureDrop,
  saveGestureOrder,
  splitGestureTargetId,
} from './gestureDrop';
import { useGestureListOrder } from './useGestureListOrder';

describe('gesture drop detail parsing', () => {
  it('accepts drop and undo detail shapes', () => {
    expect(parseGestureDropDetail({ sourceTargetId: 'history:a', targetId: 'history:b' }))
      .toEqual({ sourceId: 'history:a', targetId: 'history:b' });
    expect(parseGestureDropDetail({ sourceId: 'history:a', targetId: 'history:b' }))
      .toEqual({ sourceId: 'history:a', targetId: 'history:b' });
  });

  it('rejects missing, none, and non-object details', () => {
    expect(parseGestureDropDetail(null)).toBeNull();
    expect(parseGestureDropDetail('history:a')).toBeNull();
    expect(parseGestureDropDetail({ sourceTargetId: 'none', targetId: 'history:b' })).toBeNull();
    expect(parseGestureDropDetail({ sourceTargetId: 'history:a' })).toBeNull();
  });

  it('splits kind:key, keeping colons inside the key (URLs)', () => {
    expect(splitGestureTargetId('history:abc')).toEqual({ kind: 'history', key: 'abc' });
    expect(splitGestureTargetId('news:https://example.com/x'))
      .toEqual({ kind: 'news', key: 'https://example.com/x' });
    expect(splitGestureTargetId('gesture-target-3')).toBeNull();
    expect(splitGestureTargetId(':abc')).toBeNull();
    expect(splitGestureTargetId('history:')).toBeNull();
  });
});

describe('gesture list reorder', () => {
  it('moves the source to just before the target, both directions', () => {
    expect(reorderByGestureDrop(['a', 'b', 'c', 'd'], 'd', 'b')).toEqual(['a', 'd', 'b', 'c']);
    expect(reorderByGestureDrop(['a', 'b', 'c', 'd'], 'a', 'c')).toEqual(['b', 'a', 'c', 'd']);
  });

  it('no-ops on same item, unknown id, and already-in-place', () => {
    expect(reorderByGestureDrop(['a', 'b'], 'a', 'a')).toBeNull();
    expect(reorderByGestureDrop(['a', 'b'], 'x', 'b')).toBeNull();
    expect(reorderByGestureDrop(['a', 'b'], 'a', 'x')).toBeNull();
    expect(reorderByGestureDrop(['a', 'b', 'c'], 'a', 'b')).toBeNull();
  });

  it('applies a saved order, dropping stale ids and appending new ones', () => {
    expect(applyGestureOrder(['a', 'b', 'c'], ['c', 'gone', 'a'])).toEqual(['c', 'a', 'b']);
    expect(applyGestureOrder(['a', 'b'], [])).toEqual(['a', 'b']);
  });

  it('persists and reloads order; empty order clears storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    saveGestureOrder('history', ['b', 'a'], storage);
    expect(loadGestureOrder('history', storage)).toEqual(['b', 'a']);
    saveGestureOrder('history', [], storage);
    expect(store.has(gestureOrderStorageKey('history'))).toBe(false);
    expect(loadGestureOrder('history', storage)).toEqual([]);
    store.set(gestureOrderStorageKey('history'), '{broken');
    expect(loadGestureOrder('history', storage)).toEqual([]);
  });
});

describe('useGestureListOrder', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const drop = (sourceTargetId: string, targetId: string) => {
    act(() => {
      window.dispatchEvent(new CustomEvent('orin-gesture-drop', {
        detail: { sourceTargetId, targetId },
      }));
    });
  };

  it('reorders on same-kind drop, persists, and undo restores', () => {
    const { result } = renderHook(() => useGestureListOrder('history', ['a', 'b', 'c']));
    expect(result.current).toEqual(['a', 'b', 'c']);
    drop('history:c', 'history:a');
    expect(result.current).toEqual(['c', 'a', 'b']);
    expect(loadGestureOrder('history')).toEqual(['c', 'a', 'b']);
    act(() => {
      window.dispatchEvent(new CustomEvent('orin-gesture-drop-undo', {
        detail: { sourceId: 'history:c', targetId: 'history:a' },
      }));
    });
    expect(result.current).toEqual(['a', 'b', 'c']);
    expect(loadGestureOrder('history')).toEqual([]);
  });

  it('ignores cross-kind and other-kind drops (e.g. onto sidebar nav)', () => {
    const { result } = renderHook(() => useGestureListOrder('history', ['a', 'b', 'c']));
    drop('history:c', 'nav:chat');
    drop('news:x', 'news:y');
    drop('gesture-target-1', 'gesture-target-2');
    expect(result.current).toEqual(['a', 'b', 'c']);
  });

  it('starts from the saved order and appends new ids', () => {
    saveGestureOrder('remaining', ['c', 'a']);
    const { result } = renderHook(() => useGestureListOrder('remaining', ['a', 'b', 'c', 'd']));
    expect(result.current).toEqual(['c', 'a', 'b', 'd']);
  });
});

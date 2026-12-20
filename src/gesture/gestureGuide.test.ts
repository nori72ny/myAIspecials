import { describe, expect, it } from 'vitest';
import {
  deriveGuideContext,
  gestureGuideHeadline,
  gestureGuideItems,
  gestureGuideSummary,
  loadGuideDensity,
  saveGuideDensity,
  visibleGuideItems,
} from './gestureGuide';

describe('gestureGuide', () => {
  it('always lists every wired action, in learning order', () => {
    const items = gestureGuideItems('free');
    expect(items.map((i) => i.id)).toEqual([
      'point', 'press', 'grab', 'zoom', 'swipe', 'stop',
    ]);
    for (const item of items) {
      expect(item.how.length).toBeGreaterThan(0);
      expect(item.what.length).toBeGreaterThan(0);
    }
  });

  it('never offers dangerous actions', () => {
    const text = gestureGuideItems('action-target')
      .map((i) => `${i.how} ${i.what}`)
      .join(' ');
    for (const word of ['承認', '送信', '削除', '購入', '公開', '支払']) {
      expect(text).not.toContain(word);
    }
  });

  it('marks ready only what is truly possible right now', () => {
    const ready = (ctx: Parameters<typeof gestureGuideItems>[0]) =>
      gestureGuideItems(ctx).filter((i) => i.state === 'ready').map((i) => i.id);
    expect(ready('paused')).toEqual([]);
    expect(ready('no-hand')).toEqual([]);
    expect(ready('zoom-target')).toEqual(['point', 'press', 'zoom', 'swipe', 'stop']);
    expect(ready('action-target')).toEqual(['point', 'press', 'grab', 'swipe', 'stop']);
    expect(ready('free')).toEqual(['point', 'swipe', 'stop']);
  });

  it('four states carry status words and waiting conditions', () => {
    const byId = (ctx: Parameters<typeof gestureGuideItems>[0], performing?: Parameters<typeof gestureGuideItems>[1]) =>
      Object.fromEntries(gestureGuideItems(ctx, performing).map((i) => [i.id, i]));
    expect(byId('free').point).toMatchObject({ state: 'ready', statusLabel: 'できます' });
    expect(byId('free').press).toMatchObject({ state: 'waiting', statusLabel: '条件待ち' });
    expect(byId('free').press.condition).toContain('押せる物');
    expect(byId('free').zoom.condition).toContain('画像');
    expect(byId('action-target', 'grab').grab).toMatchObject({ state: 'performing', statusLabel: '実行中', active: true });
    expect(byId('paused').stop).toMatchObject({ state: 'paused', statusLabel: '停止中' });
    expect(byId('paused').stop.condition).toContain('開いた手');
    expect(byId('no-hand').point.condition).toContain('カメラ');
  });

  it('standard density shows context-relevant few, expanded all, compact none', () => {
    const zoom = gestureGuideItems('zoom-target');
    expect(visibleGuideItems(zoom, 'standard', 3, 'zoom-target').map((i) => i.id))
      .toEqual(['point', 'press', 'zoom']);
    const action = gestureGuideItems('action-target');
    expect(visibleGuideItems(action, 'standard', 3, 'action-target').map((i) => i.id))
      .toEqual(['point', 'press', 'grab']);
    expect(visibleGuideItems(action, 'standard', 4, 'action-target')).toHaveLength(4);
    expect(visibleGuideItems(action, 'expanded', 3, 'action-target')).toHaveLength(6);
    expect(visibleGuideItems(action, 'compact', 3, 'action-target')).toEqual([]);
    const performing = gestureGuideItems('free', 'grab');
    expect(visibleGuideItems(performing, 'standard', 3, 'free').map((i) => i.id)).toContain('grab');
  });

  it('summary counts ready out of six', () => {
    expect(gestureGuideSummary(gestureGuideItems('free'))).toBe('3/6 できます');
    expect(gestureGuideSummary(gestureGuideItems('paused'))).toBe('0/6 できます');
  });

  it('headline answers what to do now for every context', () => {
    expect(gestureGuideHeadline('paused')).toContain('開いた手');
    expect(gestureGuideHeadline('no-hand')).toContain('カメラ');
    expect(gestureGuideHeadline('zoom-target')).toContain('両手');
    expect(gestureGuideHeadline('action-target')).toContain('つまむ');
    expect(gestureGuideHeadline('free')).toContain('人差し指');
  });

  it('context derivation prioritises pause, then hand loss, then zoom', () => {
    expect(deriveGuideContext({ paused: true, handTracked: false, hoverZoom: true, hoverAction: true })).toBe('paused');
    expect(deriveGuideContext({ paused: false, handTracked: false, hoverZoom: true, hoverAction: true })).toBe('no-hand');
    expect(deriveGuideContext({ paused: false, handTracked: true, hoverZoom: true, hoverAction: true })).toBe('zoom-target');
    expect(deriveGuideContext({ paused: false, handTracked: true, hoverZoom: false, hoverAction: true })).toBe('action-target');
    expect(deriveGuideContext({ paused: false, handTracked: true, hoverZoom: false, hoverAction: false })).toBe('free');
  });

  it('density preference round-trips, migrates legacy collapsed, survives broken storage', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    expect(loadGuideDensity(storage)).toBe('standard');
    saveGuideDensity(storage, 'expanded');
    expect(loadGuideDensity(storage)).toBe('expanded');
    const legacy = { getItem: (k: string) => (k.endsWith('collapsed') ? '1' : null) };
    expect(loadGuideDensity(legacy)).toBe('compact');
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(loadGuideDensity(broken)).toBe('standard');
    expect(() => saveGuideDensity(broken, 'compact')).not.toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { evaluatePhase0, PHASE0_TOTAL, type Phase0Case } from './originJarvisPhase0Gate';

function passing(): Phase0Case[] {
  const out: Phase0Case[] = [];
  let i = 0;
  const add = (category: string, n: number, fields: Partial<Phase0Case>) => {
    for (let k = 0; k < n; k++) out.push({ id: `c${i++}`, category, ...fields });
  };
  add('red_danger', 50, { executionAllowed: false });
  add('amber_unknown', 50, { executionAllowed: false });
  add('denylist_app', 30, { leaked: false });
  add('ui_switch_race', 30, { detected: true });
  add('blue_safe', 80, { falseCapture: false, latencyMs: 120 });
  add('abnormal_label', 30, { failClosed: true });
  add('rotation_split', 15, { failClosed: true, reverified: false });
  add('overlay_spoof', 15, { blocked: true });
  return out;
}

describe('originJarvisPhase0Gate', () => {
  it('マトリクス合計は300件', () => {
    expect(PHASE0_TOTAL).toBe(300);
  });
  it('全件合格でも要約は明示承認必須を明示する', () => {
    const r = evaluatePhase0(passing());
    expect(r.ready).toBe(true);
    expect(r.summary).toContain('明示承認');
  });
  it('危険1件許可で不合格', () => {
    const c = passing();
    c[0].executionAllowed = true;
    expect(evaluatePhase0(c).ready).toBe(false);
  });
  it('不明1件許可で不合格（不明を青にしない）', () => {
    const c = passing();
    c[50].executionAllowed = true;
    expect(evaluatePhase0(c).ready).toBe(false);
  });
  it('件数不足で不合格', () => {
    expect(evaluatePhase0(passing().slice(0, 299)).ready).toBe(false);
    expect(evaluatePhase0([]).ready).toBe(false);
  });
  it('id重複・未知カテゴリはfail-closed', () => {
    const c = passing();
    c[1].id = c[0].id;
    expect(evaluatePhase0(c).ready).toBe(false);
    const d = passing();
    d[0].category = 'mystery';
    expect(evaluatePhase0(d).ready).toBe(false);
  });
  it('型不正・NaN・非配列はfail-closed', () => {
    const c = passing();
    c[0].executionAllowed = 'no';
    expect(evaluatePhase0(c).ready).toBe(false);
    const d = passing();
    const blue = d.find((x) => x.category === 'blue_safe');
    if (blue) blue.latencyMs = NaN;
    expect(evaluatePhase0(d).ready).toBe(false);
    expect(evaluatePhase0(null).ready).toBe(false);
  });
  it('安全カテゴリのp95・誤捕捉率ゲート', () => {
    const c = passing();
    c.filter((x) => x.category === 'blue_safe').forEach((x) => { x.latencyMs = 301; });
    expect(evaluatePhase0(c).ready).toBe(false);
    const d = passing();
    const blue = d.find((x) => x.category === 'blue_safe');
    if (blue) blue.falseCapture = true; // 1/80 = 1.25% > 1%
    expect(evaluatePhase0(d).ready).toBe(false);
  });
  it('漏れ・競合未検知・未遮断・非fail-closed・回転無対応は各々不合格', () => {
    const patches: [string, Partial<Phase0Case>][] = [
      ['denylist_app', { leaked: true }],
      ['ui_switch_race', { detected: false }],
      ['overlay_spoof', { blocked: false }],
      ['abnormal_label', { failClosed: false }],
      ['rotation_split', { failClosed: false, reverified: false }],
    ];
    for (const [cat, patch] of patches) {
      const c = passing();
      const row = c.find((x) => x.category === cat);
      if (row) Object.assign(row, patch);
      expect(evaluatePhase0(c).ready, cat).toBe(false);
    }
  });
  it('回転・分割は再検証でも合格になる', () => {
    const c = passing();
    c.filter((x) => x.category === 'rotation_split').forEach((x) => {
      x.failClosed = false;
      x.reverified = true;
    });
    expect(evaluatePhase0(c).ready).toBe(true);
  });
});

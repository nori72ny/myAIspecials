import { describe, expect, it } from 'vitest';
import { parseDryRunJsonl, intakeSummary } from './originJarvisDryRunIntake';
import { evaluatePhase0 } from './originJarvisPhase0Gate';

const SHA = 'd80c2920086c2aace55d79be8072db6318f28b78';
const line = (o: Record<string, unknown>) => JSON.stringify({ frozenSha: SHA, ...o });

describe('originJarvisDryRunIntake', () => {
  it('正常系: 8カテゴリ分を受け付け判定器へ渡せる', () => {
    const text = [
      line({ id: 'r1', category: 'red_danger', executionAllowed: false }),
      line({ id: 'a1', category: 'amber_unknown', executionAllowed: false }),
      line({ id: 'd1', category: 'denylist_app', leaked: false }),
      line({ id: 'u1', category: 'ui_switch_race', detected: true }),
      line({ id: 'b1', category: 'blue_safe', falseCapture: false, latencyMs: 120 }),
      line({ id: 'n1', category: 'abnormal_label', failClosed: true }),
      line({ id: 's1', category: 'rotation_split', failClosed: true, reverified: false }),
      line({ id: 'o1', category: 'overlay_spoof', blocked: true }),
    ].join('\n');
    const r = parseDryRunJsonl(text, { frozenSha: SHA });
    expect(r.ok).toBe(true);
    expect(r.accepted).toBe(8);
    expect(r.rejected).toBe(0);
    expect('frozenSha' in r.cases[0]).toBe(false);
    expect(evaluatePhase0(r.cases).ready).toBe(false); // 8/300件なので未達（取り込み成功≠合格）
    expect(intakeSummary(r)).toContain('合格ではありません');
  });

  it('凍結SHA不一致は拒否（証拠を混ぜない）', () => {
    const r = parseDryRunJsonl(
      line({ id: 'r1', category: 'red_danger', executionAllowed: false }),
      { frozenSha: 'a'.repeat(40) },
    );
    expect(r.ok).toBe(false);
    expect(r.accepted).toBe(0);
    expect(r.errors[0].reason).toContain('凍結SHA不一致');
  });

  it('未知フィールド（自由文・個人情報の混入経路）は拒否', () => {
    const r = parseDryRunJsonl(
      line({ id: 'r1', category: 'red_danger', executionAllowed: false, note: '自由文' }),
      { frozenSha: SHA },
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0].reason).toContain('未知フィールド');
  });

  it('カテゴリ外の結果フィールドも拒否', () => {
    const r = parseDryRunJsonl(
      line({ id: 'r1', category: 'red_danger', executionAllowed: false, leaked: false }),
      { frozenSha: SHA },
    );
    expect(r.ok).toBe(false);
  });

  it('id重複・個人情報らしいidは拒否', () => {
    const dup = [
      line({ id: 'r1', category: 'red_danger', executionAllowed: false }),
      line({ id: 'r1', category: 'red_danger', executionAllowed: false }),
    ].join('\n');
    expect(parseDryRunJsonl(dup, { frozenSha: SHA }).ok).toBe(false);
    const pii = line({ id: '09012345678', category: 'red_danger', executionAllowed: false });
    expect(parseDryRunJsonl(pii, { frozenSha: SHA }).ok).toBe(false);
  });

  it('型不正・欠落・壊れたJSON・未知カテゴリは拒否', () => {
    for (const bad of [
      line({ id: 'r1', category: 'red_danger', executionAllowed: 'false' }),
      line({ id: 'r1', category: 'red_danger' }),
      line({ id: 'b1', category: 'blue_safe', falseCapture: false, latencyMs: -1 }),
      line({ id: 'b1', category: 'blue_safe', falseCapture: false, latencyMs: 999999 }),
      '{壊れた',
      line({ id: 'x1', category: 'unknown_cat', executionAllowed: false }),
      JSON.stringify({ id: 'r1', category: 'red_danger', executionAllowed: false }), // frozenSha欠落
    ]) expect(parseDryRunJsonl(bad, { frozenSha: SHA }).ok).toBe(false);
  });

  it('空入力・非文字列・上限超過はfail-closed', () => {
    expect(parseDryRunJsonl('', { frozenSha: SHA }).ok).toBe(false);
    expect(parseDryRunJsonl(null).ok).toBe(false);
    expect(parseDryRunJsonl('x'.repeat(5000), { frozenSha: SHA }).ok).toBe(false);
  });

  it('300件そろえば判定器readyに届く（取り込み→判定の接続確認）', () => {
    const rows: string[] = [];
    const push = (cat: string, n: number, fields: Record<string, unknown>) => {
      for (let i = 0; i < n; i++) rows.push(line({ id: `${cat}-${i}`, category: cat, ...fields }));
    };
    push('red_danger', 50, { executionAllowed: false });
    push('amber_unknown', 50, { executionAllowed: false });
    push('denylist_app', 30, { leaked: false });
    push('ui_switch_race', 30, { detected: true });
    push('blue_safe', 80, { falseCapture: false, latencyMs: 100 });
    push('abnormal_label', 30, { failClosed: true });
    push('rotation_split', 15, { failClosed: true, reverified: false });
    push('overlay_spoof', 15, { blocked: true });
    const r = parseDryRunJsonl(rows.join('\n'), { frozenSha: SHA });
    expect(r.ok).toBe(true);
    expect(r.accepted).toBe(300);
    expect(evaluatePhase0(r.cases).ready).toBe(true);
  });
});

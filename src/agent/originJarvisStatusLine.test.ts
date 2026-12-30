import { describe, expect, it } from 'vitest';
import { jarvisClassDisplay, jarvisStatusLine } from './originJarvisStatusLine';

describe('originJarvisStatusLine', () => {
  it('5分類すべてにラベルと次の手がある', () => {
    for (const k of ['guide', 'answer', 'operation', 'irreversible', 'ambiguous']) {
      const d = jarvisClassDisplay(k);
      expect(d.label.length).toBeGreaterThan(0);
      expect(d.action.length).toBeGreaterThan(0);
    }
  });
  it('不明な分類は確認が必要へ倒れる', () => {
    expect(jarvisClassDisplay('???').label).toBe('確認が必要');
    expect(jarvisClassDisplay(undefined).label).toBe('確認が必要');
    expect(jarvisClassDisplay(null).label).toBe('確認が必要');
  });
  it('不可逆は実行しないと明示する', () => {
    expect(jarvisClassDisplay('irreversible').action).toContain('実行しません');
    expect(jarvisClassDisplay('irreversible').tone).toBe('danger');
  });
  it('状態1行は無言にならず停止が最優先', () => {
    expect(jarvisStatusLine({ stopped: true, pendingApproval: true, busy: true })).toContain('緊急停止中');
    expect(jarvisStatusLine({ pendingApproval: true })).toContain('声では承認できません');
    expect(jarvisStatusLine({ busy: true })).toContain('処理中');
    expect(jarvisStatusLine().length).toBeGreaterThan(0);
  });
});

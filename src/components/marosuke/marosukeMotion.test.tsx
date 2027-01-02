import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import MarosukeCharacter from './MarosukeCharacter';
import { MAROSUKE_DEFAULT } from './marosukeCustomize';
import { MAROSUKE_MOTION, resolveMarosukeActivity } from './marosukeMotion';

describe('marosukeMotion', () => {
  it('10状態すべてに動きとラベルがある', () => {
    expect(Object.keys(MAROSUKE_MOTION)).toHaveLength(10);
    for (const p of Object.values(MAROSUKE_MOTION)) expect(p.label.length).toBeGreaterThan(0);
  });
  it('作業信号の優先順位は停止＞エラー＞作業＞聞き取り＞待機', () => {
    expect(resolveMarosukeActivity({ emergencyStopped: true, drawing: true })).toBe('emergency-stop');
    expect(resolveMarosukeActivity({ error: true, coding: true })).toBe('error');
    expect(resolveMarosukeActivity({ drawing: true, listening: true })).toBe('drawing');
    expect(resolveMarosukeActivity({ searching: true, thinking: true })).toBe('searching');
    expect(resolveMarosukeActivity({ listening: true })).toBe('listening');
    expect(resolveMarosukeActivity({})).toBe('idle');
  });
  it('緊急停止は凍結し、描画中は浮遊が大きい', () => {
    expect(MAROSUKE_MOTION['emergency-stop'].frozen).toBe(true);
    expect(MAROSUKE_MOTION.drawing.floatAmp).toBeGreaterThan(MAROSUKE_MOTION.idle.floatAmp);
    expect(MAROSUKE_MOTION.coding.breathMs).toBeLessThan(MAROSUKE_MOTION.idle.breathMs);
  });
  it('状態が画面と読み上げに反映される', () => {
    render(<MarosukeCharacter customize={MAROSUKE_DEFAULT} activity="drawing" />);
    const el = screen.getByTestId('marosuke-character');
    expect(el.getAttribute('data-activity')).toBe('drawing');
    expect(el.getAttribute('aria-label')).toContain('絵を描いています');
  });
});

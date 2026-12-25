import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import MarosukePresence, { MAROSUKE_ACTIVITY_BY_STATE } from './MarosukePresence';
import { MAROSUKE_DEFAULT, saveMarosukeCustomize } from './marosukeCustomize';

describe('MarosukePresence（まろすけ既定表示）', () => {
  beforeEach(() => window.localStorage.clear());

  it('旧猫の状態11種すべてをまろすけの動きへ写像する', () => {
    expect(Object.keys(MAROSUKE_ACTIVITY_BY_STATE)).toHaveLength(11);
    expect(MAROSUKE_ACTIVITY_BY_STATE.idle).toBe('idle');
    expect(MAROSUKE_ACTIVITY_BY_STATE.done).toBe('complete');
    expect(MAROSUKE_ACTIVITY_BY_STATE.sorry).toBe('error');
    expect(MAROSUKE_ACTIVITY_BY_STATE.listening).toBe('listening');
  });

  it('保存済みカスタマイズで描画し、設定変更に同一タブで追従する', () => {
    saveMarosukeCustomize(window.localStorage, { ...MAROSUKE_DEFAULT, body: 'mint' });
    render(<MarosukePresence state="thinking" size={64} />);
    const el = screen.getByTestId('marosuke-character');
    expect(el.getAttribute('data-body')).toBe('mint');
    expect(el.getAttribute('data-activity')).toBe('thinking');
    act(() => {
      saveMarosukeCustomize(window.localStorage, { ...MAROSUKE_DEFAULT, body: 'sakura' });
    });
    expect(screen.getByTestId('marosuke-character').getAttribute('data-body')).toBe('sakura');
  });
});

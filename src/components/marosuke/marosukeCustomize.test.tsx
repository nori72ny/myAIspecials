import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import MarosukeCustomizeSettings from './MarosukeCustomizeSettings';
import {
  MAROSUKE_DEFAULT,
  MAROSUKE_STORAGE_KEY,
  loadMarosukeCustomize,
  normalizeMarosukeCustomize,
  resetMarosukeCustomize,
  saveMarosukeCustomize,
} from './marosukeCustomize';

describe('marosukeCustomize', () => {
  beforeEach(() => window.localStorage.clear());

  it('既定は星雫A相当（パール／アイスブルー結晶／ゴールドコア）', () => {
    expect(loadMarosukeCustomize(window.localStorage)).toEqual(MAROSUKE_DEFAULT);
  });

  it('不正値・壊れたJSONは既定へ戻る', () => {
    expect(normalizeMarosukeCustomize({ body: 'rainbow', expression: 3 })).toEqual(MAROSUKE_DEFAULT);
    window.localStorage.setItem(MAROSUKE_STORAGE_KEY, '{broken');
    expect(loadMarosukeCustomize(window.localStorage)).toEqual(MAROSUKE_DEFAULT);
  });

  it('保存と初期化が端末内だけで完結する', () => {
    saveMarosukeCustomize(window.localStorage, { ...MAROSUKE_DEFAULT, body: 'mint', accessory: 'ring' });
    expect(loadMarosukeCustomize(window.localStorage).body).toBe('mint');
    expect(resetMarosukeCustomize(window.localStorage)).toEqual(MAROSUKE_DEFAULT);
    expect(window.localStorage.getItem(MAROSUKE_STORAGE_KEY)).toBeNull();
  });

  it('設定画面で色・表情・小物を選ぶと即時反映し保存される', () => {
    render(<MarosukeCustomizeSettings />);
    expect(screen.getByRole('heading', { name: 'まろすけの見た目' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ミントグリーン' }));
    fireEvent.click(screen.getByRole('button', { name: 'ウインク' }));
    fireEvent.click(screen.getByRole('button', { name: '光の輪' }));
    const character = screen.getByTestId('marosuke-character');
    expect(character.getAttribute('data-body')).toBe('mint');
    expect(character.getAttribute('data-expression')).toBe('wink');
    expect(character.getAttribute('data-accessory')).toBe('ring');
    expect(loadMarosukeCustomize(window.localStorage).body).toBe('mint');
    fireEvent.click(screen.getByRole('button', { name: '初期の見た目に戻す' }));
    expect(screen.getByTestId('marosuke-character').getAttribute('data-body')).toBe('pearl');
  });

  it('プレビューは通常配置クラスを持ち（選択肢を覆わない）、選択サマリーが小物変更と初期化に追従する', () => {
    render(<MarosukeCustomizeSettings />);
    const preview = screen.getByTestId('marosuke-preview');
    expect(preview.classList.contains('marosuke-preview')).toBe(true);
    expect(preview.textContent).toContain('小物：なし');
    fireEvent.click(screen.getByRole('button', { name: '光の輪' }));
    expect(screen.getByTestId('marosuke-character').getAttribute('data-accessory')).toBe('ring');
    expect(screen.getByTestId('marosuke-preview').textContent).toContain('小物：光の輪');
    fireEvent.click(screen.getByRole('button', { name: '初期の見た目に戻す' }));
    expect(screen.getByTestId('marosuke-character').getAttribute('data-accessory')).toBe('none');
    expect(screen.getByTestId('marosuke-preview').textContent).toContain('小物：なし');
  });
});

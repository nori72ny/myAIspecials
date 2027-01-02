import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OriginShellV66Nav, resolveOriginShellV66 } from '../OriginShellV66';

afterEach(() => cleanup());

describe('OriginShellV66 flag', () => {
  it('URL wins over stored value for enable and instant rollback', () => {
    expect(resolveOriginShellV66('?shell=v66', 'off')).toBe(true);
    expect(resolveOriginShellV66('?shell=legacy', 'on')).toBe(false);
    expect(resolveOriginShellV66('', 'on')).toBe(true);
    expect(resolveOriginShellV66('', null)).toBe(false);
  });

  it('nav wires home/history/settings to existing handlers and shows invariant badge', () => {
    const onHome = vi.fn();
    const onHistory = vi.fn();
    const onSettings = vi.fn();
    render(<OriginShellV66Nav isEn={false} onHome={onHome} onHistory={onHistory} onSettings={onSettings} />);
    fireEvent.click(screen.getByTestId('origin-shell-v66-home'));
    fireEvent.click(screen.getByTestId('origin-shell-v66-history'));
    fireEvent.click(screen.getByTestId('origin-shell-v66-settings'));
    expect(onHome).toHaveBeenCalledTimes(1);
    expect(onHistory).toHaveBeenCalledTimes(1);
    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('origin-shell-v66-badge').textContent).toContain('個人情報未送信・0円・学習なし');
  });

  it('settings is explicitly disabled without a handler (no silent failure)', () => {
    render(<OriginShellV66Nav isEn={false} onHome={() => undefined} onHistory={() => undefined} />);
    expect((screen.getByTestId('origin-shell-v66-settings') as HTMLButtonElement).disabled).toBe(true);
  });
});

import {
  ORIGIN_SHELL_V66_COPY_BUTTON_WIDTH,
  ORIGIN_SHELL_V66_SAFETY_SEGMENTS,
  originShellV66BlockedNotice,
  originShellV66CopyText,
  originShellV66DeleteLabel,
  originShellV66NavCurrent,
  originShellV66SourceSegments,
} from '../OriginShellV66Logic';

describe('OriginShellV66 maintenance v6', () => {
  it('every screen has exactly one current parent tab', () => {
    expect(originShellV66NavCurrent('compare')).toBe('home');
    expect(originShellV66NavCurrent('answer')).toBe('home');
    expect(originShellV66NavCurrent('blocked')).toBe('home');
    expect(originShellV66NavCurrent('history')).toBe('history');
    expect(originShellV66NavCurrent('settings')).toBe('settings');
    render(<OriginShellV66Nav isEn={false} screen="compare" onHome={() => undefined} onHistory={() => undefined} onSettings={() => undefined} />);
    expect(screen.getByTestId('origin-shell-v66-home').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('origin-shell-v66-history').getAttribute('aria-current')).toBeNull();
    expect(screen.getByTestId('origin-shell-v66-settings').getAttribute('aria-current')).toBeNull();
  });

  it('safety badge is three unbreakable segments', () => {
    expect(ORIGIN_SHELL_V66_SAFETY_SEGMENTS.ja).toEqual(['個人情報未送信', '0円', '学習なし']);
    render(<OriginShellV66Nav isEn={false} onHome={() => undefined} onHistory={() => undefined} />);
    expect(screen.getByTestId('origin-shell-v66-badge').querySelectorAll('.origin-shell-v66-badge-segment')).toHaveLength(3);
  });

  it('source segments never split words and copy keeps source', () => {
    expect(originShellV66SourceSegments('東京スカイツリー', '東京スカイツリー公式サイト『アウトライン』'))
      .toEqual(['東京スカイツリー：', '東京スカイツリー', '公式サイト', '『アウトライン』']);
    expect(originShellV66CopyText('高さは634mです。', '公式サイト')).toContain('出典：公式サイト');
    expect(() => originShellV66CopyText('x', '')).toThrow();
    expect(ORIGIN_SHELL_V66_COPY_BUTTON_WIDTH).toBe('12em');
  });

  it('blocked notice gives reason without echoing the value, delete label is single form', () => {
    const notice = originShellV66BlockedNotice('phone');
    expect(notice.reason).toContain('電話番号');
    expect(notice.note).toContain('表示も保存もしていません');
    expect(originShellV66DeleteLabel(2)).toBe('履歴をすべて消す（2件）');
    expect(originShellV66DeleteLabel(0)).toBe('履歴はありません');
  });
});

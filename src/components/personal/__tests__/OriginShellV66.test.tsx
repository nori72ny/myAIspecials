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

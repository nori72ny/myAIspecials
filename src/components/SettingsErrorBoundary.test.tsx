// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SettingsErrorBoundary from './SettingsErrorBoundary';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function ThrowingChild(): never {
  throw new Error('boom');
}

describe('SettingsErrorBoundary (external P0, settings white screen)', () => {
  it('offers a close exit from the fallback and notifies the owner', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onClose = vi.fn();
    render(
      <SettingsErrorBoundary onClose={onClose} resetKey={true}>
        <ThrowingChild />
      </SettingsErrorBoundary>,
    );

    expect(screen.getByText('設定を簡易表示しています')).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-fallback-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clears a latched error when resetKey changes so reopening retries', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(
      <SettingsErrorBoundary resetKey={true}>
        <ThrowingChild />
      </SettingsErrorBoundary>,
    );
    expect(screen.getByText('設定を簡易表示しています')).toBeTruthy();

    rerender(
      <SettingsErrorBoundary resetKey={false}>
        <p>設定の中身</p>
      </SettingsErrorBoundary>,
    );
    expect(screen.queryByText('設定を簡易表示しています')).toBeNull();
    expect(screen.getByText('設定の中身')).toBeTruthy();
  });
});

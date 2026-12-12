import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import FocusModeController from './FocusModeController';

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.originFocusMode;
});

describe('FocusModeController (external audit 2026-12-11: Alt+F conflict)', () => {
  it('toggles with Alt+Shift+F, not Alt+F alone', () => {
    render(<FocusModeController language="ja" />);
    expect(screen.getByText(/集中モード：オフ/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'f', altKey: true });
    expect(screen.getByText(/集中モード：オフ/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'F', altKey: true, shiftKey: true });
    expect(screen.getByText(/集中モード：オン/)).toBeTruthy();
    expect(document.documentElement.dataset.originFocusMode).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByText(/集中モード：オフ/)).toBeTruthy();
  });

  it('does not steal the keystroke while typing in an input', () => {
    render(
      <>
        <FocusModeController language="ja" />
        <input aria-label="入力欄" />
      </>,
    );
    const input = screen.getByLabelText('入力欄');
    fireEvent.keyDown(input, { key: 'F', altKey: true, shiftKey: true });
    expect(screen.getByText(/集中モード：オフ/)).toBeTruthy();
  });
});

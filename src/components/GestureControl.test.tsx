// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GestureControl from './GestureControl';
import { startGestureCamera } from '../gesture/gestureCamera';

vi.mock('../gesture/gestureCamera', () => ({
  gestureLoadErrorDetail: () => 'test-detail',
  startGestureCamera: vi.fn(),
}));

const startMock = vi.mocked(startGestureCamera);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('GestureControl failure retry (external UX audit 51-54, lane B)', () => {
  it('offers an explicit retry after a failed start and retries on tap', async () => {
    startMock.mockImplementation(async (options) => {
      options.onError('permission-denied');
      return undefined;
    });
    render(<GestureControl />);
    fireEvent.click(screen.getByRole('button', { name: 'ジェスチャーを始める' }));
    const retry = await screen.findByTestId('gesture-retry');
    expect(retry.textContent).toContain('再試行');
    expect(screen.getByRole('alert').textContent).toContain('カメラがブロックされています');
    expect(startMock).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    await waitFor(() => expect(startMock).toHaveBeenCalledTimes(2));
    // Still failing: the retry stays available instead of vanishing.
    expect(await screen.findByTestId('gesture-retry')).toBeTruthy();
  });

  it('labels the running state 操作中 and offers no retry while running', async () => {
    startMock.mockResolvedValue({ stop: vi.fn() });
    render(<GestureControl />);
    fireEvent.click(screen.getByRole('button', { name: 'ジェスチャーを始める' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'ジェスチャーを止める' }).textContent).toContain('操作中'));
    expect(screen.queryByTestId('gesture-retry')).toBeNull();
  });
});

// External re-inspection 7.4/10 (2026-12-16): the mobile gesture
// button was an unlabelled icon. The short visible label stacks
// under the icon on <=639px (CSS); the accessible name stays on
// the button itself, so the label span is aria-hidden.
describe('GestureControl visible label', () => {
  it('shows the short label 手で操作 while off, aria-label unchanged', () => {
    render(<GestureControl />);
    const button = screen.getByRole('button', { name: 'ジェスチャーを始める' });
    const label = button.querySelector('.origin-gesture__label');
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe('手で操作');
    expect(label?.getAttribute('aria-hidden')).toBe('true');
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('shows 起動中 (disabled) while starting, then 操作中 when on', async () => {
    window.localStorage.setItem('origin-gesture-practice-v1', '{"outcome":"completed"}');
    let resolveStart: ((handle: { stop: () => void }) => void) | undefined;
    startMock.mockImplementation(() => new Promise((resolve) => { resolveStart = resolve; }));
    render(<GestureControl />);
    const button = screen.getByRole('button', { name: 'ジェスチャーを始める' });
    fireEvent.click(button);
    expect(button.querySelector('.origin-gesture__label')?.textContent).toBe('起動中');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { resolveStart?.({ stop: () => undefined }); });
    expect(button.querySelector('.origin-gesture__label')?.textContent).toBe('操作中');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('ジェスチャーを止める');
  });
});

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('labels the running state ON and offers no retry while running', async () => {
    startMock.mockResolvedValue({ stop: vi.fn() });
    render(<GestureControl />);
    fireEvent.click(screen.getByRole('button', { name: 'ジェスチャーを始める' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'ジェスチャーを止める' }).textContent).toContain('ジェスチャーON'));
    expect(screen.queryByTestId('gesture-retry')).toBeNull();
  });
});

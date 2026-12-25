// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ONLINE_PROBE_URL, probeOnline, useIsOffline } from './useOnlineStatus';

const Probe = ({ probe }: { probe: () => Promise<boolean> }) => {
  const isOffline = useIsOffline(probe);
  return React.createElement('p', { 'data-testid': 'state' }, isOffline ? 'offline' : 'online');
};

const setNavigatorOnline = (online: boolean) => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: online });
};

afterEach(() => {
  cleanup();
  setNavigatorOnline(true);
  vi.useRealTimers();
});

describe('probeOnline', () => {
  it('treats any HTTP response as reachable, even an error status', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 503 }));
    await expect(probeOnline(fetchFn as unknown as typeof fetch)).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledWith(ONLINE_PROBE_URL, expect.objectContaining({ cache: 'no-store' }));
  });

  it('treats a network failure as unreachable', async () => {
    const fetchFn = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(probeOnline(fetchFn as unknown as typeof fetch)).resolves.toBe(false);
  });
});

describe('useIsOffline', () => {
  it('clears a false offline report when the probe reaches the server', async () => {
    setNavigatorOnline(false);
    render(React.createElement(Probe, { probe: async () => true }));
    expect(screen.getByTestId('state').textContent).toBe('offline');
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('online'));
  });

  it('keeps offline while the probe cannot reach the server, then clears on recovery', async () => {
    vi.useFakeTimers();
    setNavigatorOnline(false);
    let reachable = false;
    render(React.createElement(Probe, { probe: async () => reachable }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId('state').textContent).toBe('offline');
    reachable = true;
    await act(async () => { vi.advanceTimersByTime(15000); await Promise.resolve(); });
    expect(screen.getByTestId('state').textContent).toBe('online');
  });

  it('does not probe while navigator reports online, and trusts the online event', async () => {
    setNavigatorOnline(true);
    const probe = vi.fn(async () => false);
    render(React.createElement(Probe, { probe }));
    expect(screen.getByTestId('state').textContent).toBe('online');
    expect(probe).not.toHaveBeenCalled();
    setNavigatorOnline(false);
    fireEvent(window, new Event('offline'));
    expect(screen.getByTestId('state').textContent).toBe('offline');
    setNavigatorOnline(true);
    fireEvent(window, new Event('online'));
    expect(screen.getByTestId('state').textContent).toBe('online');
  });
});

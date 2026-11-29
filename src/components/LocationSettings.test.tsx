import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LocationSettings from './LocationSettings';

function mockGeolocationPermission(state: 'granted' | 'denied' | 'prompt') {
  const status = { state, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  Object.defineProperty(window.navigator, 'permissions', {
    value: { query: vi.fn(async () => status) },
    configurable: true,
  });
}

afterEach(() => {
  delete (window.navigator as { permissions?: unknown }).permissions;
});

describe('LocationSettings', () => {
  it('renders the toggle off by default with the privacy line', () => {
    render(<LocationSettings language="ja" enabled={false} onToggle={() => {}} />);
    const toggle = screen.getByRole('switch', { name: '現在地を使う' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('位置は使うときだけ取得し、保存しません。')).toBeTruthy();
    expect(screen.queryByText(/許可を求めることがあります/)).toBeNull();
  });

  it('shows the permission note only while on, and reports toggles', () => {
    const onToggle = vi.fn();
    render(<LocationSettings language="ja" enabled onToggle={onToggle} />);
    expect(screen.getByRole('switch', { name: '現在地を使う' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/許可を求めることがあります/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: '現在地を使う' }));
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it('renders in English', () => {
    render(<LocationSettings language="en" enabled={false} onToggle={() => {}} />);
    expect(screen.getByRole('switch', { name: 'Use my current location' })).toBeTruthy();
    expect(screen.getByText('Your location is fetched only when used, and is never saved.')).toBeTruthy();
  });

  it('shows the permission state while on: granted (Q13-01)', async () => {
    mockGeolocationPermission('granted');
    render(<LocationSettings language="ja" enabled onToggle={() => {}} />);
    expect(await screen.findByText('位置情報の許可：許可されています。')).toBeTruthy();
  });

  it('shows the permission state while on: denied, with the way to fix it (Q13-01)', async () => {
    mockGeolocationPermission('denied');
    render(<LocationSettings language="ja" enabled onToggle={() => {}} />);
    expect(await screen.findByText(/位置情報の許可：拒否されています/)).toBeTruthy();
  });

  it('shows the permission state while on: not asked yet (Q13-01)', async () => {
    mockGeolocationPermission('prompt');
    render(<LocationSettings language="en" enabled onToggle={() => {}} />);
    expect(await screen.findByText(/Location permission: not asked yet/)).toBeTruthy();
  });

  it('shows no permission state while off, even when a state exists', async () => {
    mockGeolocationPermission('denied');
    render(<LocationSettings language="ja" enabled={false} onToggle={() => {}} />);
    expect(screen.queryByTestId('location-permission-state')).toBeNull();
  });

  it('shows no permission state when the Permissions API is unavailable', () => {
    render(<LocationSettings language="ja" enabled onToggle={() => {}} />);
    expect(screen.queryByTestId('location-permission-state')).toBeNull();
  });
});

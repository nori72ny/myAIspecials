import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LocationSettings from './LocationSettings';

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
});

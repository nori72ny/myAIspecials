// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ImageGenerationPanel from './ImageGenerationPanel';

// Plan B contract: the panel never consults the raster status endpoint.
// Whether a generation may proceed is decided per request by the
// server-side free-proof pipeline, which fails closed and returns a
// reason code. These tests pin that the panel is usable on its own form
// conditions. Since 2026-11-11 the sheet itself is minimal (owner
// decision): prompt + generate button up front, aspect ratio and
// resolution behind a closed Advanced settings disclosure, and the
// $0.00 verification is no longer restated as visible copy — the
// server-side contract behind it is unchanged.
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockRejectedValue(new Error('network unavailable'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ImageGenerationPanel', () => {
  it('submits the normalized prompt with the selected ratio and resolution without any status pre-check', () => {
    const onGenerate = vi.fn();
    const onClose = vi.fn();
    render(<ImageGenerationPanel language="ja" onClose={onClose} onGenerate={onGenerate} />);

    expect(screen.queryByTestId('origin-image-free-proof-note')).toBeNull();
    expect(screen.queryByTestId('origin-image-provider-unavailable')).toBeNull();
    const submit = screen.getByTestId('origin-image-generate-submit');
    // Empty brief: generation cannot start (2026-12-17 defect fix).
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByTestId('origin-image-prompt'), {
      target: { value: '  夕焼けの海辺  ' },
    });
    const advanced = screen.getByTestId('origin-image-advanced-settings');
    expect(advanced.hasAttribute('open')).toBe(false);
    fireEvent.click(screen.getByText('詳細設定'));
    expect(advanced.hasAttribute('open')).toBe(true);
    fireEvent.change(screen.getByTestId('origin-image-ratio'), { target: { value: '9:16' } });
    fireEvent.change(screen.getByTestId('origin-image-resolution'), { target: { value: '1536' } });
    expect(screen.getByTestId('origin-image-dimensions').textContent).toContain('864 × 1536px');
    fireEvent.click(submit);

    expect(onGenerate).toHaveBeenCalledOnce();
    expect(onGenerate).toHaveBeenCalledWith('夕焼けの海辺', 864, 1536);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the English sheet minimal as well: no free-proof copy, settings closed', () => {
    render(<ImageGenerationPanel language="en" onClose={() => undefined} onGenerate={() => undefined} />);
    expect(screen.queryByTestId('origin-image-free-proof-note')).toBeNull();
    expect(screen.getByText('Advanced settings')).toBeTruthy();
    expect(screen.getByTestId('origin-image-advanced-settings').hasAttribute('open')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect((screen.getByTestId('origin-image-generate-submit') as HTMLButtonElement).disabled).toBe(true);
  });

  it('gives Advanced settings a disclosure chevron and locks the prompt resize (batch 2)', () => {
    render(<ImageGenerationPanel language="ja" onClose={() => undefined} onGenerate={() => undefined} />);
    const advanced = screen.getByTestId('origin-image-advanced-settings');
    // The flex summary suppresses the native disclosure marker, so
    // the chevron is the open/close affordance (rotated while open
    // by the [open] rule in index.css, same pattern as the settings
    // technical-information disclosure).
    expect(advanced.querySelector('summary')?.querySelector('svg.origin-image-advanced-settings__chevron')).toBeTruthy();
    // The prompt field's size is fixed by the sheet layout; the
    // native resize grip is disabled like on the other surfaces.
    const prompt = screen.getByTestId('origin-image-prompt');
    expect(prompt.className).toContain('resize-none');
    expect(prompt.className).not.toContain('resize-y');
  });

  it('submits the prompt with the default 1:1 / 1024px size without opening Advanced settings', () => {
    const onGenerate = vi.fn();
    render(<ImageGenerationPanel language="ja" onClose={() => undefined} onGenerate={onGenerate} />);

    expect(screen.getByTestId('origin-image-advanced-settings').hasAttribute('open')).toBe(false);
    expect(screen.getByTestId('origin-image-dimensions').textContent).toContain('1024 × 1024px · 1:1');
    fireEvent.change(screen.getByTestId('origin-image-prompt'), { target: { value: '青い鳥' } });
    fireEvent.click(screen.getByTestId('origin-image-generate-submit'));

    expect(onGenerate).toHaveBeenCalledOnce();
    expect(onGenerate).toHaveBeenCalledWith('青い鳥', 1024, 1024);
  });

  it('closes only via the × button (no duplicate Cancel button)', () => {
    const onClose = vi.fn();
    render(<ImageGenerationPanel language="ja" onClose={onClose} onGenerate={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'キャンセル' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps generate disabled for an empty or whitespace-only prompt and enables it once text is entered', () => {
    const onGenerate = vi.fn();
    render(<ImageGenerationPanel language="ja" onClose={() => undefined} onGenerate={onGenerate} />);
    const submit = screen.getByTestId('origin-image-generate-submit') as HTMLButtonElement;
    const prompt = screen.getByTestId('origin-image-prompt');

    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(onGenerate).not.toHaveBeenCalled();

    for (const blank of ['   ', '\t\n ', '　']) {
      fireEvent.change(prompt, { target: { value: blank } });
      expect(submit.disabled).toBe(true);
    }

    fireEvent.change(prompt, { target: { value: ' 青い鳥 ' } });
    expect(submit.disabled).toBe(false);

    fireEvent.change(prompt, { target: { value: '' } });
    expect(submit.disabled).toBe(true);
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<ImageGenerationPanel language="ja" onClose={onClose} onGenerate={() => undefined} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('traps keyboard focus inside the dialog and restores focus to its opener', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open image studio';
    document.body.appendChild(opener);
    opener.focus();

    const view = render(<ImageGenerationPanel language="ja" onClose={() => undefined} onGenerate={() => undefined} />);
    const prompt = screen.getByTestId('origin-image-prompt');
    // A non-empty brief keeps the submit button enabled and therefore
    // inside the focus cycle this test walks.
    fireEvent.change(prompt, { target: { value: '青い鳥' } });
    const close = screen.getByRole('button', { name: '閉じる' });
    const submit = screen.getByTestId('origin-image-generate-submit');

    expect(document.activeElement).toBe(prompt);
    submit.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(close);

    close.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(submit);

    view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

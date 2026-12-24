import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GeneratedImageFigure from './GeneratedImageFigure';

afterEach(() => cleanup());

const baseProps = {
  language: 'ja' as const,
  actionsDisabled: false,
  onExpand: vi.fn(),
  onEdit: vi.fn(),
  onVariation: vi.fn(),
  onAnimate: vi.fn(),
};

describe('GeneratedImageFigure size caption (UI/UX P0 2026-12-24)', () => {
  it('shows the decoded natural size, not a stale stored size', () => {
    render(
      <GeneratedImageFigure
        {...baseProps}
        image={{ url: 'blob:landscape', downloadName: 'origin-image.png', width: 1024, height: 1024 }}
      />,
    );
    const img = screen.getByAltText('ORIGINが生成した画像');
    Object.defineProperty(img, 'naturalWidth', { value: 1536, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 864, configurable: true });
    fireEvent.load(img);
    expect(screen.getByTestId('origin-generated-image-size').textContent).toContain('1536×864');
    expect(screen.getByTestId('origin-generated-image-size').textContent).not.toContain('1024×1024');
  });

  it('keeps the stored size while the image is still restoring', () => {
    render(
      <GeneratedImageFigure
        {...baseProps}
        image={{ downloadName: 'origin-image.png', width: 1024, height: 1280 }}
      />,
    );
    expect(screen.getByTestId('origin-generated-image-size').textContent).toContain('1024×1280');
    expect(screen.getByText('保存済み画像を端末から復元しています…')).toBeTruthy();
  });
});

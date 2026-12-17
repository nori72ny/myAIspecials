// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import FormattedMarkdown from './FormattedMarkdown';

afterEach(cleanup);

describe('FormattedMarkdown', () => {
  it('renders headings, bullets, numbered steps and bold instead of raw markdown', () => {
    const { container } = render(<FormattedMarkdown text={'# 調査サマリー\n\n## 要点\n- **重要**な結果です\n1. 最初の手順\n2. 次の手順\n\n通常の文です。'} />);

    expect(screen.getByRole('heading', { name: '調査サマリー' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '要点' })).toBeTruthy();
    expect(container.textContent).toContain('重要な結果です');
    expect(container.textContent).toContain('最初の手順');
    expect(container.textContent).toContain('通常の文です。');
    expect(container.textContent).not.toContain('# 調査サマリー');
    expect(container.textContent).not.toContain('**');
    expect(container.querySelector('pre')).toBeNull();
  });

  it('wraps long source URLs anywhere and drops a lone citation marker line (2026-12-17)', () => {
    const longUrl = `https://example.com/${'a'.repeat(200)}`;
    const { container } = render(<FormattedMarkdown text={`結論です。【1】\n- 出典: ${longUrl}\n【1】`} />);
    const root = container.firstElementChild;
    expect(root?.className).toContain('origin-agent-result-text');
    expect(container.textContent).toContain(longUrl);
    expect(container.textContent).toContain('結論です。【1】');
    // The trailing lone marker line is gone (only the attached one remains).
    expect(container.textContent?.match(/【1】/g)).toHaveLength(1);
  });

  it('keeps model output inert (no HTML injection)', () => {
    const { container } = render(<FormattedMarkdown text={'<script>alert(1)</script>'} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });
});

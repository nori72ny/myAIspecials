import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React, { createRef } from 'react';
import OriginComposer from './OriginComposer';

describe('OriginComposer (P1-7 第1段 共通入力部品)', () => {
  it('値・placeholder・aria・maxLength・disabledをそのまま描画する', () => {
    render(<OriginComposer aria-label="依頼" placeholder="書いてください" value="下書き" maxLength={4000} disabled onChange={() => {}} />);
    const el = screen.getByLabelText('依頼') as HTMLTextAreaElement;
    expect(el.value).toBe('下書き');
    expect(el.placeholder).toBe('書いてください');
    expect(el.maxLength).toBe(4000);
    expect(el.disabled).toBe(true);
    expect(el.dataset.originComposer).toBe('shared');
  });

  it('onChangeとIME変換コールバックを呼び出し側へ渡す', () => {
    const onChange = vi.fn();
    const onCompositionStart = vi.fn();
    const onCompositionEnd = vi.fn();
    render(<OriginComposer aria-label="依頼" value="" onChange={onChange} onCompositionStart={onCompositionStart} onCompositionEnd={onCompositionEnd} />);
    const el = screen.getByLabelText('依頼');
    fireEvent.change(el, { target: { value: 'あ' } });
    fireEvent.compositionStart(el);
    fireEvent.compositionEnd(el);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onCompositionStart).toHaveBeenCalledTimes(1);
    expect(onCompositionEnd).toHaveBeenCalledTimes(1);
  });

  it('refがtextarea実体を指す（フォーカス制御の互換）', () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(<OriginComposer ref={ref} aria-label="依頼" value="" onChange={() => {}} />);
    expect(ref.current).toBe(screen.getByLabelText('依頼'));
  });

  it('mobileEnterNewline: タッチ端末のEnterは送信へ渡さず、物理キーボードでは渡す', () => {
    const onKeyDown = vi.fn();
    const original = window.matchMedia;
    try {
      window.matchMedia = ((query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
      render(<OriginComposer mobileEnterNewline aria-label="依頼" value="下書き" onChange={() => {}} onKeyDown={onKeyDown} />);
      const el = screen.getByLabelText('依頼') as HTMLTextAreaElement;
      expect(el.getAttribute('enterkeyhint')).toBe('enter');
      fireEvent.keyDown(el, { key: 'Enter' });
      expect(onKeyDown).not.toHaveBeenCalled();
      fireEvent.keyDown(el, { key: 'Enter', ctrlKey: true });
      expect(onKeyDown).toHaveBeenCalledTimes(1);
      window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
      fireEvent.keyDown(el, { key: 'Enter' });
      expect(onKeyDown).toHaveBeenCalledTimes(2);
    } finally {
      window.matchMedia = original;
    }
  });

  it('mobileEnterNewline: 物理キーボード環境ではenterKeyHintがsend（Enter送信と意味一致）', () => {
    const original = window.matchMedia;
    try {
      window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
      render(<OriginComposer mobileEnterNewline aria-label="依頼" value="" onChange={() => {}} />);
      expect(screen.getByLabelText('依頼').getAttribute('enterkeyhint')).toBe('send');
    } finally {
      window.matchMedia = original;
    }
  });

  it('mobileEnterNewline未指定では従来どおりEnterを呼び出し側へ渡す', () => {
    const onKeyDown = vi.fn();
    render(<OriginComposer aria-label="依頼" value="" onChange={() => {}} onKeyDown={onKeyDown} />);
    fireEvent.keyDown(screen.getByLabelText('依頼'), { key: 'Enter' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('autoResize指定時は高さをmin〜maxへ収める', () => {
    const { rerender } = render(<OriginComposer aria-label="依頼" value="短い" onChange={() => {}} autoResize={{ min: 44, max: 176 }} />);
    const el = screen.getByLabelText('依頼') as HTMLTextAreaElement;
    expect(parseInt(el.style.height, 10)).toBeGreaterThanOrEqual(44);
    expect(parseInt(el.style.height, 10)).toBeLessThanOrEqual(176);
    rerender(<OriginComposer aria-label="依頼" value={'長'.repeat(500)} onChange={() => {}} autoResize={{ min: 44, max: 176 }} />);
    expect(parseInt(el.style.height, 10)).toBeLessThanOrEqual(176);
  });
});

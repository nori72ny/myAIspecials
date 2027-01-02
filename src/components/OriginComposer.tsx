import React, { forwardRef, useEffect, useRef, useState, type TextareaHTMLAttributes } from 'react';

/**
 * UI/UX P1-7 第1段：主入力4本（チャット／オリンにおまかせ／コード／
 * 画像パネル）の共通入力部品。状態と送信処理は各画面側に残し、
 * ここは描画・IME変換中の高さ固定・自動リサイズだけを担う。
 * 送信キー・引き継ぎ・上書き確認・取消の挙動は呼び出し側のまま変えない。
 */
export type OriginComposerProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  /** 指定すると値に応じて min〜max px で自動リサイズする（IME変換中は固定）。 */
  autoResize?: { min: number; max: number };
  /**
   * タッチ端末（pointer: coarse）ではEnterを送信に使わず改行にする。
   * Claude/ChatGPT等のモバイル入力と同じく、送信は送信ボタンのみ。
   * 物理キーボード（pointer: fine）では呼び出し側のEnter送信を維持する。
   */
  mobileEnterNewline?: boolean;
};

const OriginComposer = forwardRef<HTMLTextAreaElement, OriginComposerProps>(
  function OriginComposer({ autoResize, mobileEnterNewline, className, style, onCompositionStart, onCompositionEnd, onKeyDown, enterKeyHint, value, ...props }, ref) {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);
    const composingRef = useRef(false);
    // enterKeyHintは仮想キーボードのEnterキー表示向け。タッチ端末
    // （pointer: coarse）では改行なので'enter'、物理キーボード環境では
    // Enter送信が実挙動なので'send'と意味を一致させる（第6回外部指摘）。
    // 入力デバイスの変化にも追従する。
    const [isCoarsePointer, setIsCoarsePointer] = useState<boolean>(() => (
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(pointer: coarse)').matches
    ));
    useEffect(() => {
      if (!mobileEnterNewline || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const query = window.matchMedia('(pointer: coarse)');
      const update = () => setIsCoarsePointer(query.matches);
      update();
      query.addEventListener?.('change', update);
      return () => query.removeEventListener?.('change', update);
    }, [mobileEnterNewline]);

    useEffect(() => {
      if (!autoResize || composingRef.current || !innerRef.current) return;
      const el = innerRef.current;
      el.style.height = 'auto';
      el.style.height = `${Math.min(Math.max(el.scrollHeight, autoResize.min), autoResize.max)}px`;
    }, [value, autoResize]);

    return (
      <textarea
        {...props}
        value={value}
        ref={(el) => {
          innerRef.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) (ref as { current: HTMLTextAreaElement | null }).current = el;
        }}
        data-origin-composer="shared"
        onCompositionStart={(event) => { composingRef.current = true; onCompositionStart?.(event); }}
        onCompositionEnd={(event) => { composingRef.current = false; onCompositionEnd?.(event); }}
        enterKeyHint={enterKeyHint ?? (mobileEnterNewline ? (isCoarsePointer ? 'enter' : 'send') : undefined)}
        onKeyDown={(event) => {
          if (
            mobileEnterNewline
            && event.key === 'Enter'
            && !event.shiftKey
            && !event.ctrlKey
            && !event.metaKey
            && !event.nativeEvent.isComposing
            && typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(pointer: coarse)').matches
          ) {
            // タッチ端末のEnterは改行（既定動作）に任せ、送信へ渡さない。
            return;
          }
          onKeyDown?.(event);
        }}
        className={[className, 'resize-none outline-none focus:outline-none'].filter(Boolean).join(' ')}
        style={style}
      />
    );
  },
);

export default OriginComposer;

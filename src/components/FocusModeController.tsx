import { useEffect, useState } from 'react';

const FOCUS_MODE_EVENT = 'origin:focus-mode-change';

export default function FocusModeController({ language = 'ja' }: { language?: 'ja' | 'en' }) {
  const [active, setActive] = useState(false);

  useEffect(() => {
    const apply = (next: boolean) => {
      setActive(next);
      document.documentElement.dataset.originFocusMode = next ? 'true' : 'false';
      window.dispatchEvent(new CustomEvent(FOCUS_MODE_EVENT, { detail: { active: next } }));
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // Alt+F alone collides with the browser menu access key
      // (external audit 2026-12-11), and capturing it while the
      // user types steals the keystroke from the input. The
      // toggle is Alt+Shift+F outside editable fields; Escape
      // still exits from anywhere.
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target) && (
        target!.tagName === 'INPUT'
        || target!.tagName === 'TEXTAREA'
        || target!.isContentEditable
      );
      if (!typing && event.altKey && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        apply(!active);
      } else if (event.key === 'Escape' && active) {
        apply(false);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active]);

  useEffect(() => {
    document.documentElement.dataset.originFocusMode = active ? 'true' : 'false';
    return () => {
      delete document.documentElement.dataset.originFocusMode;
    };
  }, [active]);

  // The announcement follows the UI language (external audit,
  // 2026-12-11: it was English-only even in the Japanese UI).
  const ja = language !== 'en';
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {active
        ? (ja ? '集中モード：オン。Alt+Shift+F または Escape で終了します。' : 'Focus Mode: on. Press Alt+Shift+F or Escape to exit.')
        : (ja ? '集中モード：オフ。Alt+Shift+F で開始します。' : 'Focus Mode: off. Press Alt+Shift+F to enter.')}
    </div>
  );
}

/**
 * First-run gesture practice screen (初回練習画面), 2026-12-16 Lane A.
 * Transplant draft: NOT applied to the repo, NOT compiled/rendered,
 * NOT real-hand verified (UNVERIFIED). While open, the caller feeds
 * recognizer events to session.accept() and routes P1 dispatch with
 * practice:true so no real element fires. Leaving practice is a
 * normal tap (data-gesture-exclude).
 */
import { useEffect, useRef } from 'react';
import { Hand } from 'lucide-react';
import { PRACTICE_STEPS, type PracticeState } from '../gesture/gesturePractice';
import './GesturePractice.css';

interface Props {
  state: PracticeState;
  onSkipStep: () => void;
  onSkipAll: () => void;
  onRestart: () => void;
  onClose: () => void;
}

const STEP_GLYPH: Record<string, string> = {
  'air-tap': '→ ◎',
  swipe: '⟶',
  scale: '⟷',
};

export default function GesturePractice({
  state, onSkipStep, onSkipAll, onRestart, onClose,
}: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);

  return (
    <div
      className="origin-gesture-practice"
      role="dialog"
      aria-modal="true"
      aria-label="ジェスチャーの練習"
      data-gesture-exclude="practice"
    >
      <div className="origin-gesture-practice__card">
        <p className="origin-gesture-practice__eyebrow">オリンの手さき・練習</p>
        {state.done ? (
          <>
            <h2>練習おわりです</h2>
            <p>
              {state.completed.length > 0
                ? `${state.completed.length}つの動きができました。`
                : 'いつでも設定からもう一度練習できます。'}
              承認・送信・削除などの大事な操作は、ジェスチャーでは
              実行できないようにしてあります。
            </p>
            <div className="origin-gesture-practice__actions">
              <button type="button" onClick={onRestart}>もう一度</button>
              <button type="button" ref={closeRef} onClick={onClose}>
                はじめる
              </button>
            </div>
          </>
        ) : state.step ? (
          <>
            <p className="origin-gesture-practice__progress" aria-hidden="true">
              {PRACTICE_STEPS.map((s, i) => (
                <span
                  key={s.id}
                  className={
                    state.completed.includes(s.id)
                      ? 'is-done'
                      : i === state.index ? 'is-current' : ''
                  }
                />
              ))}
            </p>
            <div className="origin-gesture-practice__glyph" aria-hidden="true">
              <Hand size={40} strokeWidth={1.6} /> {STEP_GLYPH[state.step.id]}
            </div>
            <h2>{state.step.title}</h2>
            <p aria-live="polite">{state.step.instruction}</p>
            <p className="origin-gesture-practice__hint">{state.step.hint}</p>
            <p className="origin-gesture-practice__count">
              {state.index + 1} / {state.total}
            </p>
            <div className="origin-gesture-practice__actions">
              <button type="button" onClick={onSkipStep}>この動きを飛ばす</button>
              <button type="button" ref={closeRef} onClick={onSkipAll}>
                練習をやめる
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

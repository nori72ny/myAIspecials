import { useEffect, useRef, useState } from 'react';
import {
  JarvisRequestIntake,
  type IntakeRejectReason,
  type PendingRequest,
} from '../../agent/jarvisBoundary/intake/jarvisRequestIntake.js';
import {
  dispatchJarvisIntakeDraft,
  jarvisIntakeEnabled,
} from '../../agent/jarvisBoundary/intake/jarvisIntakeWiring.js';
import { ScreenPressIssuer } from '../../agent/jarvisBoundary/step2/gateStore.js';

/**
 * JARVIS会話接続の確認カード（2026-12-26 配線、既定OFF）。
 *
 * 相棒アプリで指承認済みの自由文依頼をURLフラグメントで受け取り、
 * 確認カード表示までで止める。本人が画面ボタン「入力欄へ入れる」を
 * 押したときだけ主入力の下書きへ入る。自動送信はしない。
 * 解析と同時にフラグメントを履歴から消す（サーバー・ログへ残さない）。
 * 有効化は ?jarvis=preview&jarvisUnified=1 の限定公開URL配下のみ。
 */

const REJECT_WORDING: Record<IntakeRejectReason, string> = {
  DISABLED: 'この画面では受け取りが有効になっていません。',
  NO_FRAGMENT: '',
  TOO_LARGE: '依頼文が長すぎるため受け取れませんでした。',
  MALFORMED: '依頼文を読み取れませんでした。',
  SCHEMA: '依頼文の形式が正しくないため受け取れませんでした。',
  EXPIRED: '依頼の期限（60秒）を過ぎたため受け取れませんでした。もう一度声で頼んでください。',
  REPLAY: 'この依頼はすでに使われています。',
  SECRET_LIKE: '秘密らしい内容が含まれるため受け取れませんでした。入力欄へ直接入れてください。',
  EMPTY: '依頼文が空のため受け取れませんでした。',
  PENDING_EXISTS: '確認待ちの依頼が残っています。先にそちらを確認してください。',
};

export function OriginJarvisIntakeCard({
  pressIssuer,
}: {
  /** テスト用の明示注入のみ。既定は実イベント判定（合成クリック拒否）。 */
  pressIssuer?: ScreenPressIssuer;
} = {}) {
  const intakeRef = useRef<JarvisRequestIntake | null>(null);
  if (!intakeRef.current) intakeRef.current = new JarvisRequestIntake(jarvisIntakeEnabled());
  const issuerRef = useRef<ScreenPressIssuer | null>(null);
  if (!issuerRef.current) issuerRef.current = pressIssuer ?? new ScreenPressIssuer();
  const processedRef = useRef(false);
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [notice, setNotice] = useState('');
  const [remainingSec, setRemainingSec] = useState(0);

  useEffect(() => {
    if (processedRef.current) return;
    processedRef.current = true;
    if (!window.location.hash.includes('jarvisReq=')) return;
    const result = intakeRef.current!.receiveFromUrl(window.location.href, Date.now());
    // 結果にかかわらずフラグメントをアドレスバー・履歴から即座に消す。
    try {
      window.history.replaceState(null, '', result.strippedUrl);
    } catch {
      /* 消去不可でも保留は期限で破棄される */
    }
    if (result.ok) {
      setPending(result.pending);
      setRemainingSec(Math.max(0, Math.ceil((result.pending.expiresAt - Date.now()) / 1000)));
    } else if (result.ok === false && result.reason !== 'NO_FRAGMENT' && result.reason !== 'DISABLED') {
      setNotice(REJECT_WORDING[result.reason]);
    }
  }, []);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => {
      const left = pending.expiresAt - Date.now();
      if (left <= 0) {
        intakeRef.current!.dismiss(Date.now());
        setPending(null);
        setNotice('確認待ちの依頼は期限（60秒）を過ぎたため破棄しました。');
        return;
      }
      setRemainingSec(Math.ceil(left / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [pending]);

  if (!pending && !notice) return null;

  const confirm = (event: React.MouseEvent<HTMLButtonElement>) => {
    // 承認は画面ボタンの実イベントのみ（声・合成クリックは承認にならない）。
    const press = issuerRef.current!.fromEvent(event.nativeEvent, 'intake-confirm');
    const confirmed = press !== null && issuerRef.current!.consume(press, 'intake-confirm');
    const text = intakeRef.current!.confirmToDraft(Date.now(), confirmed);
    if (text === null) {
      setNotice('確認できませんでした。もう一度ボタンを押してください。');
      return;
    }
    setPending(null);
    setNotice('');
    dispatchJarvisIntakeDraft(text);
  };

  const dismiss = () => {
    intakeRef.current!.dismiss(Date.now());
    setPending(null);
    setNotice('');
  };

  return (
    <section
      data-testid="origin-jarvis-intake-card"
      role="dialog"
      aria-label="声の依頼の確認"
      className="origin-surface mx-3 mb-2 rounded-2xl border p-4 shadow-lg"
    >
      {pending ? (
        <>
          <p className="m-0 text-sm font-bold">声の依頼を受け取りました（あと{remainingSec}秒）</p>
          <p data-testid="origin-jarvis-intake-text" className="m-0 mt-2 whitespace-pre-wrap text-base leading-7">
            {pending.text}
          </p>
          <p className="origin-muted m-0 mt-2 text-sm leading-6">
            「入力欄へ入れる」を押すと下書きに入ります。送信はされません。内容を確認・編集してから、ご自身で送信してください。
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              data-testid="origin-jarvis-intake-confirm"
              onClick={confirm}
              className="origin-primary-button min-h-12 flex-1 px-4 py-2 text-base font-bold"
            >
              入力欄へ入れる
            </button>
            <button
              type="button"
              data-testid="origin-jarvis-intake-dismiss"
              onClick={dismiss}
              className="origin-secondary-button min-h-12 flex-1 px-4 py-2 text-base"
            >
              やめる
            </button>
          </div>
        </>
      ) : (
        <div className="flex items-center gap-3">
          <p role="status" className="m-0 flex-1 text-sm leading-6">{notice}</p>
          <button
            type="button"
            data-testid="origin-jarvis-intake-notice-close"
            onClick={() => setNotice('')}
            className="origin-secondary-button min-h-12 px-4 py-2 text-sm"
          >
            閉じる
          </button>
        </div>
      )}
    </section>
  );
}

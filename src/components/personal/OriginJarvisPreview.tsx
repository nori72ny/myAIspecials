import { useEffect, useRef, useState } from 'react';
import { JARVIS_RECOVERY_REASONS, JARVIS_SAFETY_LINE, JARVIS_STEP_WORDING, OriginJarvisPreview as JarvisCore } from '../../agent/originJarvisPreview';
import {
  BrainClient, JARVIS_UNIFIED_STOP_KEY, UnifiedJarvisEndpoint, jarvisUnifiedEnabled,
} from '../../agent/originJarvisUnifiedCore';
import { OriginJarvisUnifiedPanel } from './OriginJarvisUnifiedPanel';
import { currentJarvisDevice } from '../../agent/originJarvisDevice';
import './OriginJarvisPreview.css';
import { JARVIS_GUIDE_REQUEST_EVENT, JARVIS_MINIMIZE_EVENT } from '../../agent/originJarvisGuideBridge';
import { deriveJarvisCommandDeck } from '../../agent/originJarvisCommandDeck';

/**
 * JARVIS 読み取り専用・限定公開（?jarvis=preview のときだけ表示、既定OFF。
 * ただし緊急停止ラッチが残っている間はフラグなしでも表示し、再開できる）。
 * 外部3者統合の下部ドック: 主操作は下部親指圏、上部にJARVIS要素なし。
 * 詳細・承認はドックの上へ開くボトムシート。承認／取消ボタンはスクロール
 * 領域の外に固定し、シートを開いた初期表示で必ず見える。シートは1枚だけ
 * （承認待ち・停止中は閉じられず、二重表示・競合しない）。
 * 緊急停止は「要求中」と「停止完了／未確認」を区別して表示する。
 * 安全ピルは検証できたときだけ安全を主張し、故障時はその旨を表示する。
 * 危険操作・外部送信・書き込みは実行せず、承認カードで fail-closed に止める。
 * 承認は画面ボタン＋表示文一致＋1回限り＋期限内のみ。二重押しはロックする。
 */
export function OriginJarvisPreviewPanel({ onRecovered }: { onRecovered?: () => void } = {}) {
  const coreRef = useRef<JarvisCore | null>(null);
  if (!coreRef.current) coreRef.current = new JarvisCore();
  const core = coreRef.current;
  // 統一コアは ?jarvis=preview&jarvisUnified=1 のサブフラグ配下でのみ生成する
  // （既定OFF。OFF時は生成も表示もせず既存挙動と完全一致）。
  const [unifiedEnabled] = useState(() => jarvisUnifiedEnabled());
  // 端末判定: 'pc'固定を廃止。判定できない端末では統一コアを生成しない
  // （iPad/AndroidにPC能力を渡さない。UAは上限を下げる方向にだけ使う）。
  const [unifiedDevice] = useState(() => currentJarvisDevice());
  const unifiedRef = useRef<{ endpoint: UnifiedJarvisEndpoint; brain: BrainClient } | null>(null);
  if (unifiedEnabled && unifiedDevice.device && !unifiedRef.current) {
    let restoredStopRecord: string | null = null;
    try { restoredStopRecord = window.localStorage.getItem(JARVIS_UNIFIED_STOP_KEY); } catch { restoredStopRecord = null; }
    const endpoint = new UnifiedJarvisEndpoint({
      device: unifiedDevice.device,
      ...(restoredStopRecord !== null ? { restoredStopRecord } : {}),
    });
    // 停止記録が残っていれば既存プレビュー側も止める（停止は消えない方向へ伝播）。
    if (endpoint.state().stop.state !== 'running' && !core.halted) core.emergencyStop();
    // 逆向きも同じ: 既存プレビューが停止中なら統一コアも止めた状態で始める。
    if (core.halted && endpoint.state().stop.state === 'running') {
      endpoint.screenEmergencyStop();
      try { window.localStorage.setItem(JARVIS_UNIFIED_STOP_KEY, endpoint.serializeStopRecord()); } catch { /* 遮断維持 */ }
    }
    unifiedRef.current = { endpoint, brain: new BrainClient() };
  }
  const unified = unifiedRef.current;
  const persistUnifiedStop = () => {
    if (!unified) return;
    try { window.localStorage.setItem(JARVIS_UNIFIED_STOP_KEY, unified.endpoint.serializeStopRecord()); } catch { /* 保存不可でも遮断は維持 */ }
  };
  const [, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  // Idle minimize: manual, or automatically after 12s idle with the sheet
  // closed. Never while awaiting/halted (forcedOpen) — and when a real
  // running state exists it must join forcedOpen, because the mini pill
  // hides the emergency stop (idle read-only has nothing to stop; the
  // stop is one tap away via 開く). Hover/focus inside blocks auto-shrink
  // so keyboard focus is never hidden under the user.
  const [mini, setMini] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [closing, setClosing] = useState(false);
  const [sheetEnter, setSheetEnter] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const stopConfirmTimerRef = useRef<number | null>(null);
  const expandRef = useRef<HTMLButtonElement | null>(null);
  const minimizeRef = useRef<HTMLButtonElement | null>(null);
  const [recovery, setRecovery] = useState<string>('');
  const [samples, setSamples] = useState<number[]>([]);
  const busyRef = useRef(false);
  const busy = false;
  // メイン入力からのガイド依頼の保持（2026-12-23 本番実測の修正）。
  // 統一パネルはシートが開いている間だけマウントされるため、シート閉状態で
  // イベントを直接送ると受け手がおらず初回依頼が無言で消えていた
  // （Enter／送信ボタン共通経路。2回目はシートが開いているため正常に見えた）。
  // 常時マウントされるこの親が依頼を保持し、統一パネルが表示された後に
  // 1回だけ消費させる。シートを閉じたら未消費の依頼は破棄し、後で開いた
  // ときに古い依頼を再生しない。
  const [pendingGuideRequest, setPendingGuideRequest] = useState<{ seq: number; request: string } | null>(null);
  const pendingGuideSeq = useRef(0);
  // Mis-tap guard: for 350ms after a card appears, approve/cancel ignore
  // presses, so a double-tap on the start button (same spot) cannot
  // instantly approve the card it just opened.
  const [cooling, setCooling] = useState(false);
  const coolingRef = useRef(false);
  const refresh = () => setTick((t) => t + 1);
  // メイン入力からのガイド依頼でドックを開き、結果が見える状態にする。
  // 依頼文は保持して統一パネルへ渡す（閉状態の初回でも消えない）。
  // 閉じるアニメーション中なら取り消してから開く。
  useEffect(() => {
    const handler = (e: Event) => {
      const request = (e as CustomEvent<{ request?: string }>).detail?.request ?? '';
      pendingGuideSeq.current += 1;
      setPendingGuideRequest({ seq: pendingGuideSeq.current, request });
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setClosing(false);
      setSheetEnter(false);
      setMini(false);
      setOpen(true);
    };
    window.addEventListener(JARVIS_GUIDE_REQUEST_EVENT, handler);
    return () => window.removeEventListener(JARVIS_GUIDE_REQUEST_EVENT, handler);
  }, []);

  // Double-press lock: the first press wins synchronously; repeats in the
  // same tick (approve/cancel/start/stop) are ignored, not queued.
  const guarded = (fn: () => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const t0 = performance.now();
    try {
      fn();
    } finally {
      setSamples((prev) => [...prev.slice(-19), Math.max(0, Math.round(performance.now() - t0))]);
      refresh();
      // Released after this press completes: core terminal state (exactly
      // once) plus button removal stop any second press from executing.
      busyRef.current = false;
    }
  };

  const terminal = core.terminal;
  const awaiting = core.awaiting;
  const facts = core.cardFacts;
  const stopPhase = core.stopPhase;
  // 停止表示の単一真実源（外部再検査第3回 P0）: 親コアと統一コアの
  // どちらかが停止要求中なら、バーも「要求中」と出し、片方だけ
  // 「停止完了」と出さない。両方完了して初めて「停止完了」。
  const unifiedStopState = unified ? unified.endpoint.state().stop.state : 'running';
  const combinedStopPhase = (stopPhase === 'requested' || unifiedStopState === 'stop_requested')
    ? 'requested'
    : stopPhase === 'unconfirmed' ? 'unconfirmed'
    : (core.halted || unifiedStopState === 'stopped') ? 'halted'
    : 'running';
  const status = combinedStopPhase === 'requested' ? '停止を要求中（まだ停止完了ではありません）'
    : combinedStopPhase === 'unconfirmed' ? '停止未確認'
    : combinedStopPhase === 'halted' ? '停止完了'
    : awaiting ? '承認待ち'
    : terminal?.kind === 'success' ? '完了'
    : terminal?.kind === 'cancelled' ? '取消済み'
    : terminal ? '停止済み'
    : '待機中';
  // Single sheet: while awaiting or halted the sheet is forced open and the
  // toggle is disabled, so it can neither vanish nor compete with itself.
  const deck = deriveJarvisCommandDeck({
    stopPhase: combinedStopPhase,
    awaiting,
    terminalKind: terminal ? (terminal.kind === 'success' ? 'success' : terminal.kind === 'cancelled' ? 'cancelled' : 'other') : null,
  });
  const forcedOpen = awaiting || combinedStopPhase !== 'running';
  const expanded = forcedOpen || open;
  const minimized = mini && !forcedOpen && !expanded && !closing;
  const forcedRef = useRef(forcedOpen);
  forcedRef.current = forcedOpen;
  const reducedMotion = () => typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) { window.clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
  };
  // Close the sheet with a sink animation, then optionally shrink to the
  // mini pill. A forced state arriving mid-animation cancels both the
  // pending shrink and the closing sheet (checked again at fire time, so
  // a stale mini cannot resurface after the forced state ends).
  const closeSheet = (thenMini: boolean) => {
    clearCloseTimer();
    // 未消費のガイド依頼は閉じると破棄する（再表示時の古い依頼の再生防止）。
    setPendingGuideRequest(null);
    setSheetEnter(false);
    if (reducedMotion()) {
      setClosing(false);
      setOpen(false);
      if (thenMini && !forcedRef.current) {
        setMini(true);
        requestAnimationFrame(() => expandRef.current?.focus());
      }
      return;
    }
    setClosing(true);
    setOpen(false);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setClosing(false);
      if (thenMini && !forcedRef.current) {
        setMini(true);
        requestAnimationFrame(() => expandRef.current?.focus());
      }
    }, 340);
  };
  const openSheet = () => {
    clearCloseTimer();
    setClosing(false);
    setMini(false);
    if (reducedMotion()) { setSheetEnter(false); setOpen(true); return; }
    // Mount collapsed, then release on the next frames so the grid-row
    // height transition actually runs instead of jumping to full height.
    setSheetEnter(true);
    setOpen(true);
    requestAnimationFrame(() => requestAnimationFrame(() => setSheetEnter(false)));
  };

  // 通常質問の送信ではシートを小さくし、回答がパネルに覆われないようにする。
  // 承認待ち・停止中（forcedOpen）は安全表示を消さないため小さくしない。
  useEffect(() => {
    const handler = () => {
      if (forcedRef.current) return;
      if (open || closing) closeSheet(true);
      else setMini(true);
    };
    window.addEventListener(JARVIS_MINIMIZE_EVENT, handler);
    return () => window.removeEventListener(JARVIS_MINIMIZE_EVENT, handler);
    // closeSheet は現在の状態を閉じ込めるため open/closing で張り替える。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, closing]);

  useEffect(() => {
    if (!forcedOpen) return;
    clearCloseTimer();
    setClosing(false);
    setSheetEnter(false);
    setMini(false);
  }, [forcedOpen]);
  useEffect(() => () => clearCloseTimer(), []);
  // 緊急停止の確定タイマーはアンマウント時に必ず止める。ただし確定
  // （カード無効化＋ラッチ保存）を落とさないため、未発火なら同期で
  // 確定だけ済ませてからクリアする（refreshは呼ばない）。残すと
  // テスト環境終了後に発火し window is not defined になる。
  useEffect(() => () => {
    if (stopConfirmTimerRef.current !== null) {
      window.clearTimeout(stopConfirmTimerRef.current);
      stopConfirmTimerRef.current = null;
      coreRef.current?.confirmEmergencyStop();
    }
  }, []);
  useEffect(() => {
    if (forcedOpen || expanded || closing || hovering || focusWithin || minimized) return;
    const id = window.setTimeout(() => setMini(true), 12000);
    return () => window.clearTimeout(id);
  }, [forcedOpen, expanded, closing, hovering, focusWithin, minimized, terminal]);

  useEffect(() => {
    if (!awaiting && !terminal) { coolingRef.current = false; setCooling(false); return; }
    coolingRef.current = true;
    setCooling(true);
    const coolId = setTimeout(() => { coolingRef.current = false; setCooling(false); }, 350);
    const id = setInterval(() => { core.expireIfNeeded(); refresh(); }, 1000);
    return () => { clearTimeout(coolId); clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaiting]);


  const onStop = () => guarded(() => {
    // 統一コア有効時は同じ停止を統一コアへも伝播する（片方だけ止まる状態を作らない）。
    if (unified) { unified.endpoint.screenEmergencyStop(); persistUnifiedStop(); }
    if (!core.requestEmergencyStop().ok) return;
    setOpen(true);
    refresh();
    // Confirmation (card invalidation + latch persistence) is a separate
    // phase; until it lands the UI says 要求中, never 停止完了.
    if (stopConfirmTimerRef.current !== null) window.clearTimeout(stopConfirmTimerRef.current);
    stopConfirmTimerRef.current = window.setTimeout(() => {
      stopConfirmTimerRef.current = null;
      core.confirmEmergencyStop();
      refresh();
    }, 30);
  });

  const auditLine = (
    <p data-testid="origin-jarvis-audit" className="origin-jarvis__audit">
      {core.safetyVerified ? JARVIS_SAFETY_LINE : '安全状態を確認できません。実行しません'}
      ／記録 {core.audit.length}件・つながり確認 {core.verifyAudit() ? '正常' : '異常'}
      {core.auditHead && <>・最新 <code className="origin-jarvis__hash">{core.auditHead}</code></>}
      {samples.length > 0 && <>・操作{samples.length}回 中央値{[...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]}ms 最大{Math.max(...samples)}ms</>}
      ・費用$0.00（外部送信0件）。個人情報の中身は残しません。
    </p>
  );

  let sheetBody: React.ReactNode = null;
  let sheetActions: React.ReactNode = null;
  if (combinedStopPhase !== 'running') {
    sheetBody = (
      <>
        <p role="alert" className="origin-jarvis__alert">
          {combinedStopPhase === 'requested'
            ? '緊急停止を要求しています。カードの無効化と停止の記録を確認するまで、停止完了とは表示しません。'
            : combinedStopPhase === 'unconfirmed'
              ? '緊急停止中ですが、停止の記録を保存できませんでした。再読み込みすると停止が消えるおそれがあります。承認待ちのカードは無効です。再開する理由を1つ選んでください。'
              : '緊急停止が完了しました。承認待ちのカードはすべて無効です。再開する理由を1つ選んでください。'}
        </p>
        <div role="radiogroup" aria-label="再開する理由" className="origin-jarvis__recovery">
          {JARVIS_RECOVERY_REASONS.map((r) => (
            <label key={r} className="origin-jarvis__radio">
              <input type="radio" name="origin-jarvis-recovery" value={r}
                checked={recovery === r} onChange={() => setRecovery(r)} />
              <span>{r}</span>
            </label>
          ))}
        </div>
        {auditLine}
      </>
    );
    sheetActions = (
      <button type="button" data-testid="origin-jarvis-recover"
        disabled={!recovery || busy || combinedStopPhase === 'requested'}
        className="origin-jarvis__btn origin-jarvis__btn--primary"
        onClick={() => guarded(() => {
          if (core.recover(recovery).ok) {
            // 統一コア側も同じ理由で再開を試みる。停止未完了なら再開せず遮断を維持する。
            if (unified) { unified.endpoint.screenResume({ reason: recovery }); persistUnifiedStop(); }
            setRecovery(''); onRecovered?.();
          }
        })}>
        選んだ理由で再開する
      </button>
    );
  } else if (awaiting) {
    sheetBody = (
      <>
        <div data-testid="origin-jarvis-card" className="origin-jarvis__card">
          <p className="origin-jarvis__card-title">{facts.title}</p>
          <dl className="origin-jarvis__grid">
            <dt>対象</dt>
            <dd><ol className="origin-jarvis__card-steps">
              {core.steps.map((s, i) => <li key={i}>{JARVIS_STEP_WORDING[s]}</li>)}
            </ol></dd>
            <dt>影響</dt>
            <dd>{facts.impact}</dd>
            <dt>根拠</dt>
            <dd>{facts.basis}</dd>
            <dt>保存先</dt>
            <dd>なし（何も保存しません）</dd>
            <dt>可逆性</dt>
            <dd>{facts.reversibility}</dd>
            <dt>照合番号</dt>
            <dd><code className="origin-jarvis__hash">{core.cardId}</code></dd>
            <dt>承認の期限</dt>
            <dd data-testid="origin-jarvis-expiry">
              {core.canApprove ? `あと${core.expiresInSec()}秒（1回だけ使えます）` : '期限切れです。新しいカードを作り直してください'}
            </dd>
          </dl>
          <p className="origin-jarvis__card-note">
            {facts.note}{' '}声やチャットの「はい」では承認になりません。
          </p>
        </div>
        {auditLine}
      </>
    );
    // Actions live outside the scroll area: visible on first paint, always.
    sheetActions = (
      <>
        <button type="button" data-testid="origin-jarvis-approve"
          disabled={!core.canApprove || busy || cooling}
          className="origin-jarvis__btn origin-jarvis__btn--primary"
          onClick={() => { if (!coolingRef.current) guarded(() => core.approve('screen', core.wording ?? '', core.generation)); }}>
          {facts.approveLabel}
        </button>
        <button type="button" data-testid="origin-jarvis-cancel" disabled={busy || cooling}
          className="origin-jarvis__btn origin-jarvis__btn--outline"
          onClick={() => { if (!coolingRef.current) guarded(() => core.cancel()); }}>今回はやめる</button>
      </>
    );
  } else {
    sheetBody = (
      <>
        <p className="origin-jarvis__lead">計画を確認し、あなたの承認後に進めます。承認されるまで実行しません。声の「はい」は承認になりません。</p>
        {terminal && <p data-testid="origin-jarvis-terminal" role="status" className="origin-jarvis__terminal">
          {terminal.kind === 'success' ? '読み取り専用の確認が終わりました。外部送信・書き込みはしていません。'
            : terminal.kind === 'cancelled' ? 'やめました。何も実行していません。'
            : terminal.reason === 'CARD_EXPIRED' ? '承認の期限が切れたため止めました。何も実行していません。新しいカードでやり直せます。'
            : '止めました。危険な操作は実行していません。新しいカードでやり直せます。'}
        </p>}
        {auditLine}
      </>
    );
    const planButtons = (
      <>
        <button type="button" data-testid="origin-jarvis-start-read" disabled={busy || cooling}
          className="origin-jarvis__btn origin-jarvis__btn--primary"
          onClick={() => { if (!coolingRef.current) guarded(() => { core.start(['read', 'transform']); setOpen(true); }); }}>読み取りだけの計画を確認する</button>
        <button type="button" data-testid="origin-jarvis-start-blocked" disabled={busy || cooling}
          className="origin-jarvis__btn origin-jarvis__btn--outline"
          onClick={() => { if (!coolingRef.current) guarded(() => { core.start(['read', 'external']); setOpen(true); }); }}>外部送信を含む計画を確認する（実行しません）</button>
      </>
    );
    if (unifiedEnabled) {
      // 統一パネルが主画面。検証用の計画系ボタンは折りたたみ（既定閉）へ
      // 移し、固定アクション行で本文を圧迫しない（外部再検査第2回）。
      sheetBody = (
        <>
          {sheetBody}
          <details data-testid="origin-jarvis-plan-details" className="origin-jarvis__details">
            <summary>詳しい操作（計画の確認）</summary>
            <div className="origin-jarvis__actions">{planButtons}</div>
          </details>
        </>
      );
      sheetActions = null;
    } else {
      sheetActions = planButtons;
    }
  }

  const deckNode = (
    <div data-testid="origin-jarvis-command-deck" data-primary={deck.primary}
      aria-live={deck.announce ? 'polite' : 'off'} className="origin-jarvis__deck">
      <p className="origin-jarvis__deck-headline">{deck.headline}</p>
      <ol aria-label="進み具合チェックリスト" className="origin-jarvis__deck-steps">
        {deck.checklist.map((c) => (
          <li key={c.id} data-state={c.state} aria-current={c.state === 'current' ? 'step' : undefined}>
            {c.state === 'done' ? '済 ' : c.state === 'blocked' ? '止 ' : c.state === 'current' ? '今 ' : '次 '}{c.label}
          </li>
        ))}
      </ol>
      <p className="origin-jarvis__deck-note">{deck.executionPlace}</p>
      <p className="origin-jarvis__deck-note">{deck.notificationPolicy}{deck.oneHandNote}</p>
    </div>
  );

  return (
    <section id="origin-jarvis-dock" data-testid="origin-jarvis-preview" aria-label="JARVIS（読み取り専用・限定公開）"
      onMouseEnter={() => setHovering(true)} onMouseLeave={() => setHovering(false)}
      onFocus={() => setFocusWithin(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && open && !forcedOpen) closeSheet(false); }}
      className={`origin-jarvis${awaiting ? ' is-awaiting' : ''}${combinedStopPhase !== 'running' ? ' is-halted' : ''}${minimized ? ' is-mini' : ''}`}>
      <div className="origin-jarvis__bar">
        <span className={`origin-jarvis__dot is-${combinedStopPhase !== 'running' ? 'halted' : awaiting ? 'awaiting' : 'idle'}`} aria-hidden="true" />
        <span className="origin-jarvis__title">JARVIS</span>
        <span data-testid="origin-jarvis-status" role="status" className="origin-jarvis__status">読み取り専用・{status}</span>
        <span data-testid="origin-jarvis-safety" role="status"
          className={`origin-jarvis__pill${core.safetyVerified ? '' : ' is-fault'}`}>{core.safetyPill}</span>
        {minimized ? (
          <button type="button" ref={expandRef} data-testid="origin-jarvis-expand" aria-expanded={false}
            aria-controls="origin-jarvis-dock" aria-label="JARVISを開く"
            className="origin-jarvis__btn origin-jarvis__btn--ghost origin-jarvis__expand"
            onClick={() => { setMini(false); requestAnimationFrame(() => minimizeRef.current?.focus()); }}>開く</button>
        ) : !forcedOpen && (
          <button type="button" ref={minimizeRef} data-testid="origin-jarvis-minimize" aria-expanded={true}
            aria-controls="origin-jarvis-dock" aria-label="JARVISを小さくする"
            className="origin-jarvis__btn origin-jarvis__btn--ghost origin-jarvis__minimize"
            onClick={() => { if (open || closing) closeSheet(true); else { setMini(true); requestAnimationFrame(() => expandRef.current?.focus()); } }}>小さく</button>
        )}
        <button type="button" data-testid="origin-jarvis-toggle" aria-expanded={expanded}
          disabled={forcedOpen}
          title={forcedOpen ? '承認待ち・停止中は閉じられません' : undefined}
          className="origin-jarvis__btn origin-jarvis__btn--ghost"
          onClick={() => { if (open) closeSheet(false); else openSheet(); }}>{forcedOpen ? '表示中' : expanded ? '閉じる' : '開く'}</button>
        <button type="button" data-testid="origin-jarvis-stop"
          disabled={combinedStopPhase !== 'running' || busy}
          className="origin-jarvis__btn origin-jarvis__btn--stop"
          onClick={onStop}>
          {combinedStopPhase === 'requested' ? '停止を要求中…'
            : combinedStopPhase === 'unconfirmed' ? '停止未確認'
            : combinedStopPhase === 'halted' ? '停止完了' : '緊急停止'}
        </button>
      </div>
      {(expanded || closing) && (
        <div aria-hidden={closing && !expanded ? true : undefined}
          inert={closing && !expanded ? true : undefined}
          className={`origin-jarvis__sheet-wrap${closing && !expanded ? ' is-closing' : sheetEnter && !forcedOpen ? ' is-entering' : ' is-open'}`}>
          <div className="origin-jarvis__sheet">
            <div className="origin-jarvis__scroll">
              {deckNode}
              {forcedOpen && sheetBody}
              {unifiedEnabled && unified && (
                <OriginJarvisUnifiedPanel
                  endpoint={unified.endpoint}
                  brain={unified.brain}
                  deviceResolution={unifiedDevice}
                  persistStop={persistUnifiedStop}
                  onEmergencyStop={() => { if (!core.halted) { core.emergencyStop(); refresh(); } }}
                  onStopStateChange={refresh}
                  onUnifiedResume={(reason) => { if (core.halted) { core.confirmEmergencyStop(); core.recover(reason); refresh(); } }}
                  pendingGuideRequest={pendingGuideRequest}
                  onGuideRequestConsumed={(seq) => {
                    setPendingGuideRequest((current) => (current?.seq === seq ? null : current));
                  }}
                />
              )}
              {unifiedEnabled && !unified && (
                <div data-testid="origin-jarvis-unified-blocked" className="origin-jarvis__card">
                  <p className="origin-jarvis__card-title">JARVIS（プレビュー・限定公開）</p>
                  <p className="origin-jarvis__card-note">読み取り専用・待機中</p>
                  <p role="alert" className="origin-jarvis__card-note">
                    {unifiedDevice.capabilityLabel}（{unifiedDevice.reason}）
                  </p>
                </div>
              )}
              {!forcedOpen && sheetBody}
            </div>
            {sheetActions && (
              <div data-testid="origin-jarvis-actions" className="origin-jarvis__actions">{sheetActions}</div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

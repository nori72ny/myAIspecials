import { useEffect, useRef, useState } from 'react';
import { JARVIS_RECOVERY_REASONS, JARVIS_SAFETY_LINE, JARVIS_STEP_WORDING, OriginJarvisPreview as JarvisCore } from '../../agent/originJarvisPreview';
import './OriginJarvisPreview.css';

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
  const [, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  const [recovery, setRecovery] = useState<string>('');
  const [samples, setSamples] = useState<number[]>([]);
  const busyRef = useRef(false);
  const busy = false;
  // Mis-tap guard: for 350ms after a card appears, approve/cancel ignore
  // presses, so a double-tap on the start button (same spot) cannot
  // instantly approve the card it just opened.
  const [cooling, setCooling] = useState(false);
  const coolingRef = useRef(false);
  const refresh = () => setTick((t) => t + 1);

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
  const status = stopPhase === 'requested' ? '停止を要求中'
    : stopPhase === 'unconfirmed' ? '停止未確認'
    : core.halted ? '停止完了'
    : awaiting ? '承認待ち'
    : terminal?.kind === 'success' ? '完了'
    : terminal?.kind === 'cancelled' ? '取消済み'
    : terminal ? '停止済み'
    : '待機中';
  // Single sheet: while awaiting or halted the sheet is forced open and the
  // toggle is disabled, so it can neither vanish nor compete with itself.
  const forcedOpen = awaiting || core.halted;
  const expanded = forcedOpen || open;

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
    if (!core.requestEmergencyStop().ok) return;
    setOpen(true);
    refresh();
    // Confirmation (card invalidation + latch persistence) is a separate
    // phase; until it lands the UI says 要求中, never 停止完了.
    setTimeout(() => { core.confirmEmergencyStop(); refresh(); }, 30);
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
  if (core.halted) {
    sheetBody = (
      <>
        <p role="alert" className="origin-jarvis__alert">
          {stopPhase === 'requested'
            ? '緊急停止を要求しています。カードの無効化と停止の記録を確認するまで、停止完了とは表示しません。'
            : stopPhase === 'unconfirmed'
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
        disabled={!recovery || busy || stopPhase === 'requested'}
        className="origin-jarvis__btn origin-jarvis__btn--primary"
        onClick={() => guarded(() => { if (core.recover(recovery).ok) { setRecovery(''); onRecovered?.(); } })}>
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
    sheetActions = (
      <>
        <button type="button" data-testid="origin-jarvis-start-read" disabled={busy || cooling}
          className="origin-jarvis__btn origin-jarvis__btn--primary"
          onClick={() => { if (!coolingRef.current) guarded(() => { core.start(['read', 'transform']); setOpen(true); }); }}>読み取りだけの計画を確認する</button>
        <button type="button" data-testid="origin-jarvis-start-blocked" disabled={busy || cooling}
          className="origin-jarvis__btn origin-jarvis__btn--outline"
          onClick={() => { if (!coolingRef.current) guarded(() => { core.start(['read', 'external']); setOpen(true); }); }}>外部送信を含む計画を確認する（実行しません）</button>
      </>
    );
  }

  return (
    <section data-testid="origin-jarvis-preview" aria-label="JARVIS（読み取り専用・限定公開）" className={`origin-jarvis${awaiting ? ' is-awaiting' : ''}${core.halted ? ' is-halted' : ''}`}>
      <div className="origin-jarvis__bar">
        <span className={`origin-jarvis__dot is-${core.halted ? 'halted' : awaiting ? 'awaiting' : 'idle'}`} aria-hidden="true" />
        <span className="origin-jarvis__title">JARVIS</span>
        <span data-testid="origin-jarvis-status" role="status" className="origin-jarvis__status">読み取り専用・{status}</span>
        <span data-testid="origin-jarvis-safety" role="status"
          className={`origin-jarvis__pill${core.safetyVerified ? '' : ' is-fault'}`}>{core.safetyPill}</span>
        <button type="button" data-testid="origin-jarvis-toggle" aria-expanded={expanded}
          disabled={forcedOpen}
          title={forcedOpen ? '承認待ち・停止中は閉じられません' : undefined}
          className="origin-jarvis__btn origin-jarvis__btn--ghost"
          onClick={() => setOpen((v) => !v)}>{forcedOpen ? '表示中' : expanded ? '閉じる' : '開く'}</button>
        <button type="button" data-testid="origin-jarvis-stop"
          disabled={core.halted || busy}
          className="origin-jarvis__btn origin-jarvis__btn--stop"
          onClick={onStop}>
          {stopPhase === 'requested' ? '停止を要求中…'
            : stopPhase === 'unconfirmed' ? '停止未確認'
            : core.halted ? '停止完了' : '緊急停止'}
        </button>
      </div>
      {expanded && (
        <div className="origin-jarvis__sheet">
          <div className="origin-jarvis__scroll">{sheetBody}</div>
          <div data-testid="origin-jarvis-actions" className="origin-jarvis__actions">{sheetActions}</div>
        </div>
      )}
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import { JARVIS_RECOVERY_REASONS, JARVIS_SAFETY_LINE, JARVIS_STEP_WORDING, OriginJarvisPreview as JarvisCore } from '../../agent/originJarvisPreview';
import './OriginJarvisPreview.css';

/**
 * JARVIS 読み取り専用・限定公開（?jarvis=preview のときだけ表示、既定OFF）。
 * 外部3者統合の下部ドック: 主操作は下部親指圏、上部にJARVIS要素なし。
 * 詳細・承認はドックの上へ開くボトムシート、緊急停止は常時表示で承認待ちに大型化。危険操作・外部送信・書き込みは実行せず、
 * 承認カードで fail-closed に止める。承認は画面ボタン＋表示文一致＋1回限り＋期限内のみ。
 */
export function OriginJarvisPreviewPanel() {
  const coreRef = useRef<JarvisCore | null>(null);
  if (!coreRef.current) coreRef.current = new JarvisCore();
  const core = coreRef.current;
  const [, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  const [recovery, setRecovery] = useState<string>('');
  const [samples, setSamples] = useState<number[]>([]);
  const refresh = () => setTick((t) => t + 1);
  const timed = (fn: () => void) => {
    const t0 = performance.now();
    fn();
    setSamples((prev) => [...prev.slice(-19), Math.max(0, Math.round(performance.now() - t0))]);
    refresh();
  };
  const terminal = core.terminal;
  const awaiting = !!core.wording && !terminal && !core.halted;
  const status = core.halted ? '停止中'
    : awaiting ? '承認待ち'
    : terminal?.kind === 'success' ? '完了'
    : terminal?.kind === 'cancelled' ? '取消済み'
    : terminal ? '停止済み'
    : '待機中';
  const expanded = open || awaiting || core.halted;

  useEffect(() => {
    if (!awaiting) return;
    const id = setInterval(refresh, 1000);
    return () => clearInterval(id);
  }, [awaiting]);

  return (
    <section data-testid="origin-jarvis-preview" aria-label="JARVIS（読み取り専用・限定公開）" className={`origin-jarvis${awaiting ? ' is-awaiting' : ''}${core.halted ? ' is-halted' : ''}`}>
      <div className="origin-jarvis__bar">
        <span className={`origin-jarvis__dot is-${core.halted ? 'halted' : awaiting ? 'awaiting' : 'idle'}`} aria-hidden="true" />
        <span className="origin-jarvis__title">JARVIS</span>
        <span data-testid="origin-jarvis-status" role="status" className="origin-jarvis__status">読み取り専用・{status}</span>
        <span data-testid="origin-jarvis-safety" className="origin-jarvis__pill">送信なし・0円・学習なし</span>
        <button type="button" data-testid="origin-jarvis-toggle" aria-expanded={expanded}
          className="origin-jarvis__btn origin-jarvis__btn--ghost"
          onClick={() => setOpen((v) => !v)}>{expanded ? '閉じる' : '開く'}</button>
        <button type="button" data-testid="origin-jarvis-stop" disabled={core.halted}
          className="origin-jarvis__btn origin-jarvis__btn--stop"
          onClick={() => timed(() => { core.emergencyStop(); setOpen(true); })}>
          {core.halted ? '停止中' : '緊急停止'}
        </button>
      </div>
      {expanded && (
        <div className="origin-jarvis__sheet">
          {core.halted ? (
            <>
              <p role="alert" className="origin-jarvis__alert">緊急停止中です。承認待ちのカードはすべて無効です。再開する理由を1つ選んでください。</p>
              <div role="radiogroup" aria-label="再開する理由" className="origin-jarvis__recovery">
                {JARVIS_RECOVERY_REASONS.map((r) => (
                  <label key={r} className="origin-jarvis__radio">
                    <input type="radio" name="origin-jarvis-recovery" value={r}
                      checked={recovery === r} onChange={() => setRecovery(r)} />
                    <span>{r}</span>
                  </label>
                ))}
              </div>
              <div className="origin-jarvis__row">
                <button type="button" data-testid="origin-jarvis-recover" disabled={!recovery}
                  className="origin-jarvis__btn origin-jarvis__btn--primary"
                  onClick={() => timed(() => { core.recover(recovery); setRecovery(''); })}>選んだ理由で再開する</button>
              </div>
            </>
          ) : awaiting ? (
            <>
              <div data-testid="origin-jarvis-card" className="origin-jarvis__card">
                <p className="origin-jarvis__card-title">この内容で進めますか？</p>
                <dl className="origin-jarvis__grid">
                  <dt>対象</dt>
                  <dd><ol className="origin-jarvis__card-steps">
                    {core.steps.map((s, i) => <li key={i}>{JARVIS_STEP_WORDING[s]}</li>)}
                  </ol></dd>
                  <dt>影響</dt>
                  <dd>この画面の表示だけ（外部送信なし）</dd>
                  <dt>根拠</dt>
                  <dd>読み取り専用の計画です。外部送信・書き込みは含みません</dd>
                  <dt>保存先</dt>
                  <dd>なし（何も保存しません）</dd>
                  <dt>可逆性</dt>
                  <dd>その場で止められます。変更は加えません</dd>
                  <dt>照合番号</dt>
                  <dd><code className="origin-jarvis__hash">{core.cardId}</code></dd>
                  <dt>承認の期限</dt>
                  <dd data-testid="origin-jarvis-expiry">
                    {core.canApprove ? `あと${core.expiresInSec()}秒（1回だけ使えます）` : '期限切れです。新しいカードを作り直してください'}
                  </dd>
                </dl>
                <p className="origin-jarvis__card-note">
                  {core.blockedSteps > 0
                    ? `確認が必要な操作が${core.blockedSteps}件あります。承認しても危険な操作は実行せず、ここで止まります。`
                    : '危険な操作は含まれていません。'}
                  {' '}声やチャットの「はい」では承認になりません。
                </p>
              </div>
              <div className="origin-jarvis__row">
                <button type="button" data-testid="origin-jarvis-approve" disabled={!core.canApprove}
                  className="origin-jarvis__btn origin-jarvis__btn--primary"
                  onClick={() => timed(() => core.approve('screen', core.wording ?? '', core.generation))}>
                  {core.blockedSteps > 0 ? '内容を確認した（実行せず止める）' : '承認して始める'}
                </button>
                <button type="button" data-testid="origin-jarvis-cancel"
                  className="origin-jarvis__btn origin-jarvis__btn--outline"
                  onClick={() => timed(() => core.cancel())}>今回はやめる</button>
              </div>
            </>
          ) : (
            <>
              <p className="origin-jarvis__lead">計画を確認し、あなたの承認後に進めます。承認されるまで実行しません。声の「はい」は承認になりません。</p>
              {terminal && <p data-testid="origin-jarvis-terminal" role="status" className="origin-jarvis__terminal">
                {terminal.kind === 'success' ? '読み取り専用の確認が終わりました。外部送信・書き込みはしていません。'
                  : terminal.kind === 'cancelled' ? 'やめました。何も実行していません。'
                  : '止めました。危険な操作は実行していません。新しいカードでやり直せます。'}
              </p>}
              <div className="origin-jarvis__row">
                <button type="button" data-testid="origin-jarvis-start-read"
                  className="origin-jarvis__btn origin-jarvis__btn--primary"
                  onClick={() => timed(() => { core.start(['read', 'transform']); setOpen(true); })}>読み取りだけの計画を確認する</button>
                <button type="button" data-testid="origin-jarvis-start-blocked"
                  className="origin-jarvis__btn origin-jarvis__btn--outline"
                  onClick={() => timed(() => { core.start(['read', 'external']); setOpen(true); })}>外部送信を含む計画を確認する（実行しません）</button>
              </div>
            </>
          )}
          <p data-testid="origin-jarvis-audit" className="origin-jarvis__audit">
            {JARVIS_SAFETY_LINE}／記録 {core.audit.length}件・つながり確認 {core.verifyAudit() ? '正常' : '異常'}
            {core.auditHead && <>・最新 <code className="origin-jarvis__hash">{core.auditHead}</code></>}
            {samples.length > 0 && <>・操作{samples.length}回 中央値{[...samples].sort((a,b)=>a-b)[Math.floor(samples.length/2)]}ms 最大{Math.max(...samples)}ms</>}・費用$0.00（外部送信0件）
            。個人情報の中身は残しません。
          </p>
        </div>
      )}
    </section>
  );
}

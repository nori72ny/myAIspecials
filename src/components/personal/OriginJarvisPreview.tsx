import { useRef, useState } from 'react';
import { JARVIS_RECOVERY_REASONS, JARVIS_SAFETY_LINE, OriginJarvisPreview as JarvisCore } from '../../agent/originJarvisPreview';
import './OriginJarvisPreview.css';

/**
 * JARVIS 読み取り専用・限定公開（?jarvis=preview のときだけ表示、既定OFF）。
 * 3者外部意見の共通結論: 大パネル常時表示を廃止し、トップは1行ステータスバー、
 * 詳細は展開シート、緊急停止はバーに常時表示。危険操作・外部送信・書き込みは
 * 実行せず、承認カードで fail-closed に止める。
 */
export function OriginJarvisPreviewPanel() {
  const coreRef = useRef<JarvisCore | null>(null);
  if (!coreRef.current) coreRef.current = new JarvisCore();
  const core = coreRef.current;
  const [, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  const refresh = () => setTick((t) => t + 1);
  const terminal = core.terminal;
  const awaiting = !!core.wording && !terminal && !core.halted;
  const status = core.halted ? '停止中'
    : awaiting ? '承認待ち'
    : terminal?.kind === 'success' ? '完了'
    : terminal?.kind === 'cancelled' ? '取消済み'
    : terminal ? '停止済み'
    : '待機中';
  const expanded = open || awaiting || core.halted;

  return (
    <section data-testid="origin-jarvis-preview" aria-label="JARVIS（読み取り専用・限定公開）" className="origin-jarvis">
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
          onClick={() => { core.emergencyStop(); setOpen(true); refresh(); }}>
          緊急停止
        </button>
      </div>
      {expanded && (
        <div className="origin-jarvis__sheet">
          {core.halted ? (
            <>
              <p role="alert" className="origin-jarvis__alert">緊急停止中です。承認待ちのカードはすべて無効です。</p>
              <div className="origin-jarvis__row">
                {JARVIS_RECOVERY_REASONS.map((r) => (
                  <button key={r} type="button" className="origin-jarvis__btn origin-jarvis__btn--outline"
                    onClick={() => { core.recover(r); refresh(); }}>{r} → 再開する</button>
                ))}
              </div>
            </>
          ) : awaiting ? (
            <>
              <pre data-testid="origin-jarvis-card" className="origin-jarvis__card">{core.wording}</pre>
              <div className="origin-jarvis__row">
                <button type="button" data-testid="origin-jarvis-approve" disabled={!core.canApprove}
                  className="origin-jarvis__btn origin-jarvis__btn--primary"
                  onClick={() => { core.approve('screen', core.wording ?? ''); refresh(); }}>承認して始める</button>
                <button type="button" data-testid="origin-jarvis-cancel"
                  className="origin-jarvis__btn origin-jarvis__btn--outline"
                  onClick={() => { core.cancel(); refresh(); }}>今回はやめる</button>
              </div>
            </>
          ) : (
            <>
              <p className="origin-jarvis__lead">計画を確認し、あなたの承認後に進めます。承認されるまで実行しません。</p>
              <ol className="origin-jarvis__steps">
                <li>計画を選ぶ</li>
                <li>内容を確認する</li>
                <li>画面のボタンで承認する（声の「はい」は承認になりません）</li>
              </ol>
              {terminal && <p data-testid="origin-jarvis-terminal" role="status" className="origin-jarvis__terminal">
                {terminal.kind === 'success' ? '読み取り専用の確認が終わりました。外部送信・書き込みはしていません。'
                  : terminal.kind === 'cancelled' ? 'やめました。何も実行していません。'
                  : '止めました。危険な操作は実行していません。新しいカードでやり直せます。'}
              </p>}
              <div className="origin-jarvis__row">
                <button type="button" data-testid="origin-jarvis-start-read"
                  className="origin-jarvis__btn origin-jarvis__btn--primary"
                  onClick={() => { core.start(['read', 'transform']); setOpen(true); refresh(); }}>読み取りだけの計画を確認する</button>
                <button type="button" data-testid="origin-jarvis-start-blocked"
                  className="origin-jarvis__btn origin-jarvis__btn--outline"
                  onClick={() => { core.start(['read', 'external']); setOpen(true); refresh(); }}>外部送信を含む計画を確認する（実行しません）</button>
              </div>
            </>
          )}
          <p data-testid="origin-jarvis-audit" className="origin-jarvis__audit">
            {JARVIS_SAFETY_LINE}／記録 {core.audit.length}件・改ざん検出 {core.verifyAudit() ? '正常' : '異常'}。個人情報の中身は残しません。
          </p>
        </div>
      )}
    </section>
  );
}

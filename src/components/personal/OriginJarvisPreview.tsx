import { useRef, useState } from 'react';
import { JARVIS_RECOVERY_REASONS, JARVIS_SAFETY_LINE, OriginJarvisPreview as JarvisCore } from '../../agent/originJarvisPreview';
import './OriginJarvisPreview.css';

/**
 * JARVIS 読み取り専用・限定公開パネル（?jarvis=preview のときだけ表示、既定OFF）。
 * 危険操作・外部送信・書き込みは実行せず、承認カードで fail-closed に止める。
 */
export function OriginJarvisPreviewPanel() {
  const coreRef = useRef<JarvisCore | null>(null);
  if (!coreRef.current) coreRef.current = new JarvisCore();
  const core = coreRef.current;
  const [, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);
  const terminal = core.terminal;

  return (
    <section data-testid="origin-jarvis-preview" aria-label="JARVIS（読み取り専用・限定公開）" className="origin-jarvis-preview">
      <h2>JARVIS（読み取り専用）</h2>
      <p data-testid="origin-jarvis-safety">{JARVIS_SAFETY_LINE}</p>
      {core.halted ? (
        <>
          <p role="alert">緊急停止中です。承認待ちのカードはすべて無効です。</p>
          {JARVIS_RECOVERY_REASONS.map((r) => (
            <button key={r} type="button" onClick={() => { core.recover(r); refresh(); }}>{r}（再開する）</button>
          ))}
        </>
      ) : core.wording && !terminal ? (
        <>
          <pre data-testid="origin-jarvis-card">{core.wording}</pre>
          <button type="button" data-testid="origin-jarvis-approve" disabled={!core.canApprove}
            onClick={() => { core.approve('screen', core.wording ?? ''); refresh(); }}>この内容で進める</button>
          <button type="button" data-testid="origin-jarvis-cancel" onClick={() => { core.cancel(); refresh(); }}>やめる</button>
        </>
      ) : (
        <>
          {terminal && <p data-testid="origin-jarvis-terminal" role="status">
            {terminal.kind === 'success' ? '読み取り専用の確認が終わりました。外部送信・書き込みはしていません。'
              : terminal.kind === 'cancelled' ? 'やめました。何も実行していません。'
              : '止めました。危険な操作は実行していません。新しいカードでやり直せます。'}
          </p>}
          <button type="button" data-testid="origin-jarvis-start-read"
            onClick={() => { core.start(['read', 'transform']); refresh(); }}>読み取りだけの計画を確認する</button>
          <button type="button" data-testid="origin-jarvis-start-blocked"
            onClick={() => { core.start(['read', 'external']); refresh(); }}>外部送信を含む計画を確認する（実行しません）</button>
        </>
      )}
      <button type="button" data-testid="origin-jarvis-stop" onClick={() => { core.emergencyStop(); refresh(); }}>
        緊急停止（すべて止める）
      </button>
      <p data-testid="origin-jarvis-audit">
        記録 {core.audit.length}件・改ざん検出 {core.verifyAudit() ? '正常' : '異常'}。個人情報の中身は残しません。
      </p>
    </section>
  );
}

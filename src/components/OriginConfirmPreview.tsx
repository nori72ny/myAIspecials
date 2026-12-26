// 脳みそ確認UI プレビュー配線（既定OFF・限定URLのみ）
//
// ?confirm=preview の完全一致（ちょうど1回）のときだけ表示する。通常トップ
// では何も描画しない。S1分類・S2確認要否判定・S3確認UI・S4実行束縛を
// 見本計画で実画面確認するための配線で、実際の操作は一切実行しない
// （承認しても「プレビューでは実行しません」で終わる）。ネットワーク送信・
// 保存・個人情報の保持なし、費用$0。

import { useState } from 'react';
import {
  decideConfirmation,
  type ConfirmDecision,
  type PlannedStep,
} from '../brain/originConfirmDecision.js';
import {
  approveConfirmSession,
  cancelConfirmSession,
  createConfirmSession,
  verifyBeforeExecution,
  type ConfirmSession,
} from '../brain/originConfirmExecution.js';
import OriginConfirmDialog from './OriginConfirmDialog.js';

export function isConfirmPreviewEnabled(search: string): boolean {
  const values = new URLSearchParams(search).getAll('confirm');
  return values.length === 1 && values[0] === 'preview';
}

interface Scenario {
  id: string;
  label: string;
  steps: PlannedStep[];
  interpretationNote?: string;
  ambiguousPlan?: boolean;
}

export const CONFIRM_PREVIEW_SCENARIOS: readonly Scenario[] = [
  {
    id: 'send',
    label: '見本1：報告書をメールで送る',
    steps: [
      { toolId: 'file_writer', operationKind: 'send_email', target: '報告書', destination: 'メール' },
    ],
    interpretationNote: '最新の報告書を送る解釈です',
  },
  {
    id: 'ambiguous-write',
    label: '見本2：あのファイルを直す（対象が曖昧）',
    steps: [{ toolId: 'file_writer', targetUnknown: true, ambiguous: true }],
    interpretationNote: '直近で開いたファイルを直す解釈です',
  },
  {
    id: 'clear-search',
    label: '見本3：Webで調べる（明確・副作用なし）',
    steps: [{ toolId: 'web_search_grounding', target: '最新のAIニュース' }],
  },
  {
    id: 'ambiguous-search',
    label: '見本4：あれを調べて（曖昧・副作用なし）',
    steps: [{ toolId: 'web_search_grounding', ambiguous: true }],
    ambiguousPlan: true,
  },
];

type Phase =
  | { kind: 'idle' }
  | { kind: 'awaiting'; scenario: Scenario; decision: ConfirmDecision; session: ConfirmSession }
  | { kind: 'done'; message: string };

export default function OriginConfirmPreview() {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  if (typeof window === 'undefined') return null;
  if (!isConfirmPreviewEnabled(window.location.search)) return null;

  const start = (scenario: Scenario) => {
    const decision = decideConfirmation(scenario.steps, {
      interpretationNote: scenario.interpretationNote,
      ambiguousPlan: scenario.ambiguousPlan,
    });
    if (decision.action === 'execute') {
      setPhase({
        kind: 'done',
        message: '確認は不要な操作です。プレビューでは実際には実行しません。',
      });
      return;
    }
    if (decision.action === 'clarify') {
      setPhase({
        kind: 'done',
        message: '内容が曖昧なため、実行せずに聞き返します。何を調べればよいですか。',
      });
      return;
    }
    const { session } = createConfirmSession(decision, Date.now());
    setPhase({ kind: 'awaiting', scenario, decision, session });
  };

  const approve = () => {
    if (phase.kind !== 'awaiting') return;
    const { session: approved } = approveConfirmSession(phase.session, Date.now());
    const check = verifyBeforeExecution(approved, phase.scenario.steps, Date.now());
    setPhase({
      kind: 'done',
      message: check.allowed
        ? '承認と計画の一致を確認しました。プレビューでは実際には実行しません。'
        : '確認の条件を満たさないため、実行しませんでした。',
    });
  };

  const cancel = () => {
    if (phase.kind !== 'awaiting') return;
    cancelConfirmSession(phase.session, Date.now());
    setPhase({ kind: 'done', message: 'やめました。何も実行していません。' });
  };

  return (
    <div
      data-testid="origin-confirm-preview"
      style={{
        position: 'fixed',
        top: 72,
        left: 12,
        right: 12,
        zIndex: 50,
        maxWidth: 560,
        margin: '0 auto',
        maxHeight: 'calc(100vh - 160px)',
        overflowY: 'auto',
      }}
    >
      <div
        style={{
          borderRadius: 16,
          border: '1px solid rgba(120,120,120,0.35)',
          background: 'rgba(255,255,255,0.96)',
          color: '#1f2937',
          padding: 16,
          boxShadow: '0 12px 32px rgba(0,0,0,0.18)',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 15 }}>実行前確認のプレビュー</div>
        <p style={{ fontSize: 13, lineHeight: 1.7, margin: '8px 0' }}>
          見本を選ぶと、操作の前に確認画面が出ます。承認しても実際には実行しません。
          送信なし・費用$0・学習なし。
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {CONFIRM_PREVIEW_SCENARIOS.map((scenario) => (
            <button
              key={scenario.id}
              type="button"
              onClick={() => start(scenario)}
              style={{
                textAlign: 'left',
                borderRadius: 12,
                border: '1px solid rgba(120,120,120,0.4)',
                background: '#fff',
                color: '#1f2937',
                padding: '10px 12px',
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              {scenario.label}
            </button>
          ))}
        </div>
        {phase.kind === 'awaiting' ? (
          <div style={{ marginTop: 12 }}>
            <OriginConfirmDialog decision={phase.decision} onApprove={approve} onCancel={cancel} />
          </div>
        ) : null}
        {phase.kind === 'done' ? (
          <p data-testid="origin-confirm-preview-result" style={{ fontSize: 14, lineHeight: 1.7, marginTop: 12 }}>
            {phase.message}
          </p>
        ) : null}
      </div>
    </div>
  );
}

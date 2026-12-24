// 統括台帳シャドウ表示（S1・既定OFF・記録のみ）
//
// ?coordinatorLedger=shadow の完全一致のときだけ表示する。通常トップでは
// 何も描画しない。ネットワーク送信・保存・実データ接続は一切しない。
// 台帳の正はORIGIN側1つ（単一書き込み者リース）。競合時は両方停止
// （fail closed）する設計であることを表示で示す。
//
// 既定は右上の1行ピル最小表示とし、タップで詳細を展開する。入力欄・
// 候補チップ（画面下部）には重ならない配置とし、幅は390px画面で
// 最大240px・画面幅60%以下に制限する（Preview実画面で右下表示が
// 画面幅約83%まで広がり入力欄に重なった欠陥の是正）。

import { useState } from 'react';
import { DEFAULT_STALL_AFTER_SEC, ORIGIN_TASK_KINDS } from './originCoordinatorLedger.js';

export function isCoordinatorLedgerShadowEnabled(search: string): boolean {
  return new URLSearchParams(search).get('coordinatorLedger') === 'shadow';
}

export default function CoordinatorLedgerShadow() {
  const [expanded, setExpanded] = useState(false);
  if (typeof window === 'undefined') return null;
  if (!isCoordinatorLedgerShadowEnabled(window.location.search)) return null;
  return (
    <div
      data-testid="coordinator-ledger-shadow"
      style={{
        // 配置はユーティリティクラスに依存せずインラインで固定する。
        position: 'fixed',
        top: 72,
        right: 12,
        zIndex: 50,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 6,
        width: 'fit-content',
        maxWidth: 'min(240px, 60vw)',
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="border border-slate-300 bg-white text-slate-700 shadow-lg"
        style={{
          width: 'fit-content',
          maxWidth: 'min(240px, 60vw)',
          borderRadius: 999,
          padding: '6px 12px',
          fontSize: 12,
          lineHeight: 1.4,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          cursor: 'pointer',
        }}
      >
        統括台帳シャドウ 0件 {expanded ? '▲' : '▼'}
      </button>
      {expanded ? (
        <div
          role="status"
          className="rounded-2xl border border-slate-300 bg-white text-slate-700 shadow-lg"
          style={{
            width: 'fit-content',
            maxWidth: 'min(240px, 60vw)',
            maxHeight: '50vh',
            overflow: 'auto',
            padding: '10px 14px',
            fontSize: 12,
            lineHeight: 1.6,
          }}
        >
          <p className="font-bold text-slate-900" style={{ margin: 0 }}>統括台帳シャドウ（記録のみ）</p>
          <p style={{ margin: 0 }}>タスク 0件／種別 {ORIGIN_TASK_KINDS.length}種</p>
          <p style={{ margin: 0 }}>単一書き込み者：ORIGIN（競合時は両方停止・fail closed）</p>
          <p style={{ margin: 0 }}>無言検知：{DEFAULT_STALL_AFTER_SEC}秒／送信・保存・費用なし</p>
        </div>
      ) : null}
    </div>
  );
}

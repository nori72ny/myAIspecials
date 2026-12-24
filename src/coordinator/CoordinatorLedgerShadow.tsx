// 統括台帳シャドウ表示（S1・既定OFF・記録のみ）
//
// ?coordinatorLedger=shadow の完全一致のときだけ表示する。通常トップでは
// 何も描画しない。ネットワーク送信・保存・実データ接続は一切しない。
// 台帳の正はORIGIN側1つ（単一書き込み者リース）。競合時は両方停止
// （fail closed）する設計であることを表示で示す。

import { DEFAULT_STALL_AFTER_SEC, ORIGIN_TASK_KINDS } from './originCoordinatorLedger.js';

export function isCoordinatorLedgerShadowEnabled(search: string): boolean {
  return new URLSearchParams(search).get('coordinatorLedger') === 'shadow';
}

export default function CoordinatorLedgerShadow() {
  if (typeof window === 'undefined') return null;
  if (!isCoordinatorLedgerShadowEnabled(window.location.search)) return null;
  return (
    <div
      role="status"
      data-testid="coordinator-ledger-shadow"
      style={{
        // 配置はユーティリティクラスに依存せずインラインで固定する
        // （Preview実画面でクラスが効かず横幅いっぱいに広がった欠陥の是正）。
        // 右下の小さな表示とし、入力欄（画面下部）に被らないよう下端から
        // 余白を取り、モバイル幅でも最大幅を制限する。操作は一切妨げない。
        position: 'fixed',
        right: 12,
        bottom: 112,
        zIndex: 50,
        width: 'fit-content',
        maxWidth: 'min(320px, calc(100vw - 24px))',
        pointerEvents: 'none',
        borderRadius: 16,
        border: '1px solid #cbd5e1',
        background: '#ffffff',
        padding: '10px 14px',
        fontSize: 12,
        lineHeight: 1.6,
        color: '#334155',
        boxShadow: '0 8px 24px rgba(15,23,42,0.14)',
      }}
    >
      <p style={{ fontWeight: 700, color: '#0f172a', margin: 0 }}>統括台帳シャドウ（記録のみ）</p>
      <p style={{ margin: 0 }}>タスク 0件／種別 {ORIGIN_TASK_KINDS.length}種</p>
      <p style={{ margin: 0 }}>単一書き込み者：ORIGIN（競合時は両方停止・fail closed）</p>
      <p style={{ margin: 0 }}>無言検知：{DEFAULT_STALL_AFTER_SEC}秒／送信・保存・費用なし</p>
    </div>
  );
}

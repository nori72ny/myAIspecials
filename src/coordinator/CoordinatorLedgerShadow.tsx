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
      className="fixed bottom-4 right-4 z-50 rounded-2xl border border-slate-300 bg-white px-4 py-3 text-xs leading-5 text-slate-700 shadow-lg"
    >
      <p className="font-bold text-slate-900">統括台帳シャドウ（記録のみ）</p>
      <p>タスク 0件／種別 {ORIGIN_TASK_KINDS.length}種</p>
      <p>単一書き込み者：ORIGIN（競合時は両方停止・fail closed）</p>
      <p>無言検知：{DEFAULT_STALL_AFTER_SEC}秒／送信・保存・費用なし</p>
    </div>
  );
}

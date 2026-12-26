import type { ConfirmDecision } from "../brain/originConfirmDecision";

interface OriginConfirmDialogProps {
  decision: ConfirmDecision;
  onApprove: () => void;
  onCancel: () => void;
}

/**
 * S3: pre-execution confirmation dialog (brain confirm UI design 2026-12-26).
 * Shows what will happen, where, and whether it can be undone. The default
 * focus is the cancel side, so Enter never executes. Shadow only: not wired
 * into any production screen yet.
 */
export default function OriginConfirmDialog({
  decision,
  onApprove,
  onCancel,
}: OriginConfirmDialogProps) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="実行前の確認"
      data-testid="origin-confirm-dialog"
      className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-400/20 dark:bg-amber-400/10"
    >
      <div className="text-sm font-bold text-slate-900 dark:text-white">
        実行する前に確認してください
      </div>

      <ul className="mt-3 space-y-2">
        {decision.displayItems.map((item, index) => (
          <li
            key={index}
            data-testid="origin-confirm-item"
            className="rounded-xl bg-white/70 p-3 text-sm leading-6 text-slate-800 dark:bg-white/5 dark:text-neutral-100"
          >
            <div className="font-semibold">{item.plainDescription}</div>
            {item.target ? <div>対象：{item.target}</div> : null}
            {item.destination ? <div>宛先：{item.destination}</div> : null}
            <div>{item.reversible ? "取り消せます" : "取り消せません"}</div>
          </li>
        ))}
      </ul>

      {decision.interpretationNote ? (
        <p className="mt-3 text-sm leading-6 text-slate-700 dark:text-neutral-200">
          解釈の前提：{decision.interpretationNote}
        </p>
      ) : null}

      <p className="mt-3 text-xs leading-5 text-slate-600 dark:text-neutral-300">
        費用は$0です。
        {decision.totalQuotaUnits > 0
          ? `無料枠を約${decision.totalQuotaUnits}単位使います。`
          : ""}
        ここに書かれていない操作は実行されません。
      </p>

      <div className="mt-4 flex gap-3">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          data-testid="origin-confirm-cancel"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 dark:border-neutral-600 dark:bg-transparent dark:text-neutral-100"
        >
          やめる
        </button>
        <button
          type="button"
          onClick={onApprove}
          data-testid="origin-confirm-approve"
          className="rounded-xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white"
        >
          この内容で実行する
        </button>
      </div>
    </div>
  );
}

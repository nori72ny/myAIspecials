// エージェント部分成功台帳（既定OFF・シャドウ判定のみ）
// 隔離試作 agentPartialLedger.mjs（2026-12-21、テスト7/7再実行済み）のTS化。
// 阻害要因: 一部ステップ失敗・未検証でも「完了しました」と報告し、残作業が消える。
// 原則: 証拠のある完了だけを完了と数える。未完了は台帳に残し、完了文言を禁止する。
// 配線範囲（裁定2026-12-21 18:58 第3節）: ?agentLedger=preview の限定公開時のみ、
// 報告文と台帳の矛盾（虚偽完了・残作業隠蔽）を検出して記録・表示するだけ。
// 報告文の自動書き換え・送信遮断はしない。OFF時は生成も記録もしない。

export type AgentLedgerStepStatus = 'done' | 'failed' | 'blocked' | 'skipped' | 'not-run';

export type AgentLedgerStep = {
  id: string;
  title?: string;
  status: AgentLedgerStepStatus | string;
  evidence?: string;
  weight?: number;
  detail?: string;
  retryable?: boolean;
  needsUser?: boolean;
  nextAction?: string;
};

export type AgentLedgerEntry = {
  id: string;
  title: string;
  reason: 'unverified-done' | 'failed' | 'blocked' | 'skipped' | 'not-run';
  detail: string;
  retryable: boolean;
  needsUser: boolean;
  nextAction: string;
};

export type AgentPartialReport = {
  verdict: 'complete' | 'partial' | 'failed' | 'unknown';
  canSayComplete: boolean;
  completionRatio: number;
  headline: string;
  ledger: AgentLedgerEntry[];
  issues: string[];
};

export type AgentReportWordingAudit = {
  ok: boolean;
  violations: string[];
};

/**
 * 限定公開フラグ判定。既存方式（?jarvis=preview 等）に合わせ、
 * ?agentLedger=preview のときだけ有効（既定OFF、環境変数は使わない）。
 */
export function resolveAgentPartialLedger(search: string): boolean {
  return new URLSearchParams(search).get('agentLedger') === 'preview';
}

export function agentPartialLedgerEnabled(): boolean {
  return typeof window !== 'undefined' && resolveAgentPartialLedger(window.location.search);
}

const DONE = 'done';

export function buildPartialReport(steps: AgentLedgerStep[] = []): AgentPartialReport {
  const issues: string[] = [];
  if (!Array.isArray(steps) || steps.length === 0) {
    return {
      verdict: 'unknown', canSayComplete: false, completionRatio: 0,
      headline: '実行記録がありません。完了とは言えません。',
      ledger: [], issues: ['no-steps'],
    };
  }
  const ledger: AgentLedgerEntry[] = [];
  let doneWeight = 0;
  let totalWeight = 0;
  for (const s of steps) {
    const w = typeof s.weight === 'number' && Number.isFinite(s.weight) && s.weight > 0 ? s.weight : 1;
    totalWeight += w;
    const hasEvidence = typeof s.evidence === 'string' && s.evidence.trim().length > 0;
    if (s.status === DONE && hasEvidence) { doneWeight += w; continue; }
    const reason: AgentLedgerEntry['reason'] = s.status === DONE && !hasEvidence ? 'unverified-done'
      : s.status === 'failed' ? 'failed'
      : s.status === 'blocked' ? 'blocked'
      : s.status === 'skipped' ? 'skipped' : 'not-run';
    if (reason === 'unverified-done') issues.push(`unverified:${s.id}`);
    ledger.push({
      id: s.id,
      title: s.title ?? s.id,
      reason,
      detail: s.detail ?? (reason === 'unverified-done' ? '完了申告に証拠がありません' : ''),
      retryable: reason === 'failed' || reason === 'not-run' ? s.retryable !== false
        : reason === 'blocked' ? false : s.retryable === true,
      needsUser: reason === 'blocked' || s.needsUser === true,
      nextAction: s.nextAction ?? (reason === 'blocked' ? '前提条件の解消待ち（要確認）'
        : reason === 'unverified-done' ? '証拠を取得して再検証する'
        : '再実行する'),
    });
  }
  const ratio = totalWeight ? doneWeight / totalWeight : 0;
  const complete = ledger.length === 0;
  const verdict: AgentPartialReport['verdict'] = complete ? 'complete' : doneWeight > 0 ? 'partial' : 'failed';
  const headline = complete
    ? `完了しました（全${steps.length}件、証拠あり）。`
    : verdict === 'partial'
      ? `一部完了です（${Math.round(ratio * 100)}%）。残り${ledger.length}件は未完了で、台帳に残しています。`
      : `完了できませんでした。未完了${ledger.length}件を台帳に残しています。`;
  return { verdict, canSayComplete: complete, completionRatio: ratio, headline, ledger, issues };
}

// 生成文が台帳と矛盾していないか（部分成功なのに「完了しました」等）
export function auditReportWording(report: AgentPartialReport, text = ''): AgentReportWordingAudit {
  const violations: string[] = [];
  if (!report.canSayComplete && /(すべて|全て)?完了しました|完了です|終わりました/.test(text)
      && !/一部完了|未完了|完了できません/.test(text)) violations.push('false-complete-wording');
  if (report.ledger.length > 0 && !/残り|未完了|台帳/.test(text)) violations.push('remaining-work-hidden');
  return { ok: violations.length === 0, violations };
}

export type AgentLedgerShadowResult = {
  report: AgentPartialReport;
  audit: AgentReportWordingAudit;
  /** 矛盾があるときだけ表示・記録する1行。矛盾がなければ null。 */
  note: string | null;
};

/**
 * シャドウ判定の入口。OFF時は台帳を生成せず null を返す（記録も表示もしない）。
 * ON時も報告文は書き換えず、矛盾の検出結果だけを返す。
 */
export function shadowAuditAgentReport(input: {
  enabled: boolean;
  steps: AgentLedgerStep[];
  reportText: string;
}): AgentLedgerShadowResult | null {
  if (!input.enabled) return null;
  const report = buildPartialReport(input.steps);
  const audit = auditReportWording(report, input.reportText);
  const note = audit.ok
    ? null
    : `（限定公開・台帳シャドウ）報告と台帳に矛盾があります（${audit.violations.join(', ')}）。${report.headline}`;
  return { report, audit, note };
}

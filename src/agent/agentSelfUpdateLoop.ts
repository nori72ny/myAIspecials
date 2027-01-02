import {
  refreshSelfUpdateFindingEvidence,
  transitionSelfUpdateFinding,
  type SelfUpdateFinding,
  type SelfUpdateFindingStatus,
} from './agentSelfUpdateFindings.js';
import { SELF_UPDATE_PROTECTED_PATHS } from './agentSelfUpdatePlan.js';

/**
 * Self-update loop core (self-update loop design 2026-11-29, P4-P6
 * plus the 2026-12-22 loop guardrails P0): the deterministic
 * evaluation, packaging, CI-feedback, merge and handover parts that
 * were missing between P1 (detection) / P2 (planning) and a loop
 * ORIGIN and SOLA can run without the coordinator in the middle.
 *
 * Everything here is pure: no I/O, no dispatch, no publishing.
 * The invariants are enforced as verdicts, not advice:
 * - a change touching a protected path (the gates and yardsticks
 *   that judge the loop) can never become PR-ready; it escalates;
 * - missing or failing verification is rework, never PR-ready;
 * - repair rounds are capped (guardrail: 3 rounds, then change
 *   method / escalate instead of looping);
 * - any cost, git publication or deployment in the attempt record
 *   escalates: the loop only ever produces a PR-ready package.
 *
 * The handover packet is the memory-continuity shape: a successor
 * (the other product, a later session, an external reviewer) can
 * reconstruct loop state from it alone. It carries no personal
 * context items and redacts identifier-like text from titles, so
 * it stays inside the $0 / no-personal-data-egress boundary.
 */

export const SELF_UPDATE_MAX_REPAIR_ROUNDS = 3;
export const SELF_UPDATE_MAX_CONSECUTIVE_SAME_FAILURE = 2;

export type SelfUpdateVerificationCheck = {
  kind: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
};

export type SelfUpdateAttempt = {
  /** Changed file paths in the working copy, repo-relative. */
  changedPaths: readonly string[];
  verificationChecks: readonly SelfUpdateVerificationCheck[];
  repairRounds: number;
  freeOnly: boolean;
  costUsd: number;
  gitPublished: boolean;
  deployed: boolean;
};

export type SelfUpdateVerdict = 'pr_ready' | 'rework' | 'escalate';

export type SelfUpdateEvaluation = {
  verdict: SelfUpdateVerdict;
  /** Machine-readable reason codes, in gate order. Empty only for pr_ready. */
  reasons: string[];
  protectedPathsTouched: string[];
  failedChecks: string[];
};

function protectedPathPrefixes(): string[] {
  return SELF_UPDATE_PROTECTED_PATHS.map(entry => entry.split(' ')[0] ?? entry);
}

export function selfUpdateProtectedPathsTouched(changedPaths: readonly string[]): string[] {
  const prefixes = protectedPathPrefixes();
  return changedPaths.filter(path => prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`)));
}

/**
 * Evaluate one implementation attempt against the loop gates.
 * Gate order is fixed so the same attempt always yields the same
 * verdict and reasons: safety invariants first (escalate), then
 * protected paths (escalate), then round cap (escalate), then
 * verification completeness (rework).
 */
export function evaluateSelfUpdateAttempt(attempt: SelfUpdateAttempt): SelfUpdateEvaluation {
  const reasons: string[] = [];
  const protectedPathsTouched = selfUpdateProtectedPathsTouched(attempt.changedPaths);
  const failedChecks = attempt.verificationChecks.filter(check => !check.ok || check.timedOut).map(check => check.kind);

  if (attempt.freeOnly !== true || attempt.costUsd !== 0) reasons.push('cost_invariant_broken');
  if (attempt.gitPublished) reasons.push('git_published_outside_loop');
  if (attempt.deployed) reasons.push('deployed_outside_loop');
  if (protectedPathsTouched.length > 0) reasons.push('protected_path_touched');
  if (reasons.length > 0) return { verdict: 'escalate', reasons, protectedPathsTouched, failedChecks };

  if (attempt.repairRounds > SELF_UPDATE_MAX_REPAIR_ROUNDS) {
    return { verdict: 'escalate', reasons: ['repair_round_cap_exceeded'], protectedPathsTouched, failedChecks };
  }
  if (attempt.changedPaths.length === 0) reasons.push('no_changes');
  if (attempt.verificationChecks.length === 0) reasons.push('verification_missing');
  if (failedChecks.length > 0) reasons.push('verification_failed');
  if (reasons.length > 0) return { verdict: 'rework', reasons, protectedPathsTouched, failedChecks };

  return { verdict: 'pr_ready', reasons: [], protectedPathsTouched, failedChecks };
}

/**
 * Circuit breaker over attempt history (guardrail P0): the same
 * failure signature twice in a row, or the round cap, stops the
 * loop for this finding and escalates instead of burning rounds.
 */
export function selfUpdateShouldEscalate(failureSignatures: readonly string[]): boolean {
  if (failureSignatures.length > SELF_UPDATE_MAX_REPAIR_ROUNDS) return true;
  let run = 1;
  for (let index = 1; index < failureSignatures.length; index += 1) {
    run = failureSignatures[index] === failureSignatures[index - 1] ? run + 1 : 1;
    if (run >= SELF_UPDATE_MAX_CONSECUTIVE_SAME_FAILURE) return true;
  }
  return false;
}

export type SelfUpdatePrReadyPackage = {
  fingerprint: string;
  title: string;
  changedPaths: string[];
  verificationSummary: string[];
  prBodyMarkdown: string;
  ciCheckProcedure: string[];
};

/**
 * Build the PR-ready package (P4). Returns null unless the
 * evaluation is pr_ready: a package must never exist for an
 * attempt that failed a gate, so downstream hands cannot
 * accidentally publish it.
 */
export function buildSelfUpdatePrReadyPackage(
  finding: SelfUpdateFinding,
  attempt: SelfUpdateAttempt,
  evaluation: SelfUpdateEvaluation,
): SelfUpdatePrReadyPackage | null {
  if (evaluation.verdict !== 'pr_ready') return null;
  const changedPaths = [...attempt.changedPaths].sort();
  const verificationSummary = attempt.verificationChecks.map(
    check => `${check.kind}: ${check.ok && !check.timedOut ? 'ok' : 'failed'} (exit ${check.exitCode ?? 'n/a'})`,
  );
  const verificationMethod = finding.verificationMethod
    ?? '対象テストと全体テストで回帰がないことを確認する';
  const prBodyMarkdown = [
    `## 自己アップデート: ${finding.title}`,
    '',
    `- 対象 finding: ${finding.fingerprint}`,
    `- 出所: ${finding.source.kind === 'audit_import' ? finding.source.sourceRef : 'run failure pattern'}`,
    `- 証拠: 観測 ${finding.evidence.occurrences} 件 / 試行 ${finding.evidence.totalAttempts} 回 / ラン ${finding.evidence.runIds.length} 件`,
    '',
    '### 変更ファイル',
    ...changedPaths.map(path => `- ${path}`),
    '',
    '### 検証',
    ...verificationSummary.map(line => `- ${line}`),
    `- 修正確認の方法: ${verificationMethod}`,
    `- 修理ラウンド: ${attempt.repairRounds} / ${SELF_UPDATE_MAX_REPAIR_ROUNDS}`,
    '',
    '### 境界',
    '- 費用 $0（freeOnly）、git 公開・デプロイはこのループでは行っていない。',
    '- 保護パス（ゲート・物差し・承認・パス範囲定義）への変更は含まない。',
    '- マージ・公開は承認ゲートを通すこと。',
  ].join('\n');
  return {
    fingerprint: finding.fingerprint,
    title: finding.title,
    changedPaths,
    verificationSummary,
    prBodyMarkdown,
    ciCheckProcedure: [
      'PR 作成後、head SHA の check-runs を読み、全チェック完了まで待つ。',
      '失敗があれば finding を planned へ戻し、失敗チェック名を次の計画の入力にする。',
      '成功したら merged 待ちとし、マージ後に修正確認の方法を再実行する。',
      '再発を検知したら finding を detected へ戻す（新しい finding は作らない）。',
    ],
  };
}

export type SelfUpdateCiCheckRun = {
  name: string;
  status: string;
  conclusion: string | null;
};

export type SelfUpdateCiFeedback = {
  state: 'pending' | 'success' | 'failure' | 'no_checks';
  failedChecks: string[];
  /** Lifecycle move the caller should apply, or null to stay. */
  nextStatus: SelfUpdateFindingStatus | null;
};

/**
 * Normalize CI check-runs into loop feedback (P5). No checks at
 * all is its own state, never success: a branch whose checks
 * never started must not look green.
 */
export function normalizeSelfUpdateCiFeedback(
  finding: SelfUpdateFinding,
  checkRuns: readonly SelfUpdateCiCheckRun[],
): SelfUpdateCiFeedback {
  if (checkRuns.length === 0) return { state: 'no_checks', failedChecks: [], nextStatus: null };
  const failedChecks = checkRuns
    .filter(run => run.status === 'completed' && run.conclusion !== 'success' && run.conclusion !== 'neutral' && run.conclusion !== 'skipped')
    .map(run => run.name)
    .sort();
  if (failedChecks.length > 0) {
    return {
      state: 'failure',
      failedChecks,
      nextStatus: finding.status === 'pr_ready' ? 'planned' : null,
    };
  }
  if (checkRuns.some(run => run.status !== 'completed')) {
    return { state: 'pending', failedChecks: [], nextStatus: null };
  }
  return {
    state: 'success',
    failedChecks: [],
    nextStatus: finding.status === 'pr_ready' ? 'merged' : null,
  };
}

/**
 * Merge freshly detected findings into the stored set (P6,
 * persistence-agnostic): known fingerprints refresh evidence
 * without moving status, except a recurrence after merged /
 * confirmed_fixed reopens to detected. New fingerprints are
 * appended. Output is sorted by fingerprint.
 */
export function mergeSelfUpdateFindings(
  existing: readonly SelfUpdateFinding[],
  incoming: readonly SelfUpdateFinding[],
  nowMs: number,
): SelfUpdateFinding[] {
  const byFingerprint = new Map(existing.map(finding => [finding.fingerprint, finding]));
  for (const next of incoming) {
    const current = byFingerprint.get(next.fingerprint);
    if (!current) {
      byFingerprint.set(next.fingerprint, next);
      continue;
    }
    const refreshed = refreshSelfUpdateFindingEvidence(current, next, nowMs);
    if ((current.status === 'merged' || current.status === 'confirmed_fixed')
      && next.evidence.lastSeenAt > current.evidence.lastSeenAt) {
      byFingerprint.set(next.fingerprint, transitionSelfUpdateFinding(refreshed, 'detected', nowMs) ?? refreshed);
    } else {
      byFingerprint.set(next.fingerprint, refreshed);
    }
  }
  return [...byFingerprint.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0));
}

const IDENTIFIER_LIKE = /[\w.+-]+@[\w-]+\.[\w.]+|\b\d{2,4}-\d{2,4}-\d{4}\b|\b\d{10,}\b/g;

export function redactSelfUpdateTitle(title: string): string {
  return title.replace(IDENTIFIER_LIKE, '[redacted]');
}

export type SelfUpdateHandoverPacket = {
  schemaVersion: 1;
  generatedAt: number;
  countsByStatus: Record<string, number>;
  openFindings: Array<{
    fingerprint: string;
    title: string;
    status: SelfUpdateFindingStatus;
    sourceKind: SelfUpdateFinding['source']['kind'];
    verificationMethod: string | null;
    lastSeenAt: number;
  }>;
  invariants: string[];
  nextActions: string[];
};

const HANDOVER_INVARIANTS = [
  '費用は常に $0.00。有料経路・自動フォールバック禁止。無料条件が不明なら fail closed。',
  '個人情報を外部へ送らない・学習に使わせない。個人文脈は端末内暗号化・同意既定OFF。',
  '保護パス（ゲート・物差し・承認・パス範囲定義）は自己更新の提案対象外。',
  'マージ・公開は承認ゲートを通す。ループの成果物は PR-ready パッケージまで。',
  '修理は3巡まで。同じ失敗が2巡続いたら方法転換かエスカレーション。',
  '合格は外部検査と本番再測定でだけ言う。自作テスト合格で完了にしない。',
] as const;

/**
 * Build the handover packet: everything a successor needs to
 * continue the loop, and nothing it must not carry. Next actions
 * are derived deterministically from finding states.
 */
export function buildSelfUpdateHandoverPacket(
  findings: readonly SelfUpdateFinding[],
  nowMs: number,
): SelfUpdateHandoverPacket {
  const countsByStatus: Record<string, number> = {};
  for (const finding of findings) countsByStatus[finding.status] = (countsByStatus[finding.status] ?? 0) + 1;
  const openFindings = findings
    .filter(finding => finding.status !== 'confirmed_fixed' && finding.status !== 'rejected' && finding.status !== 'superseded')
    .map(finding => ({
      fingerprint: finding.fingerprint,
      title: redactSelfUpdateTitle(finding.title),
      status: finding.status,
      sourceKind: finding.source.kind,
      verificationMethod: finding.verificationMethod ?? null,
      lastSeenAt: finding.evidence.lastSeenAt,
    }))
    .sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1));
  const nextActions: string[] = [];
  const count = (status: SelfUpdateFindingStatus) => countsByStatus[status] ?? 0;
  if (count('detected') > 0) nextActions.push(`detected ${count('detected')} 件を triage する（やる／やらないを決める）。`);
  if (count('triaged') > 0) nextActions.push(`triaged ${count('triaged')} 件を計画へ変換し、計画承認に乗せる。`);
  if (count('planned') > 0) nextActions.push(`planned ${count('planned')} 件を作業コピーで実装し、検証を通す。`);
  if (count('implementing') > 0) nextActions.push(`implementing ${count('implementing')} 件の検証結果を評価し、pr_ready／rework／escalate を決める。`);
  if (count('verified') > 0) nextActions.push(`verified ${count('verified')} 件の PR-ready パッケージを作る。`);
  if (count('pr_ready') > 0) nextActions.push(`pr_ready ${count('pr_ready')} 件は承認ゲートへ。CI 結果を finding へ戻す。`);
  if (count('merged') > 0) nextActions.push(`merged ${count('merged')} 件は修正確認の方法を再実行し、合格で confirmed_fixed、再発で detected へ戻す。`);
  if (nextActions.length === 0) nextActions.push('開いた finding はない。検知（run 失敗パターン・監査取り込み）を回す。');
  return {
    schemaVersion: 1,
    generatedAt: nowMs,
    countsByStatus,
    openFindings,
    invariants: [...HANDOVER_INVARIANTS],
    nextActions,
  };
}

/** Fail-closed validation for a packet received from elsewhere. */
export function isSelfUpdateHandoverPacket(value: unknown): value is SelfUpdateHandoverPacket {
  if (typeof value !== 'object' || value === null) return false;
  const packet = value as Record<string, unknown>;
  if (packet.schemaVersion !== 1 || typeof packet.generatedAt !== 'number') return false;
  if (typeof packet.countsByStatus !== 'object' || packet.countsByStatus === null) return false;
  if (!Array.isArray(packet.openFindings) || !Array.isArray(packet.invariants) || !Array.isArray(packet.nextActions)) return false;
  return packet.openFindings.every(entry => {
    if (typeof entry !== 'object' || entry === null) return false;
    const finding = entry as Record<string, unknown>;
    return typeof finding.fingerprint === 'string'
      && typeof finding.title === 'string'
      && typeof finding.status === 'string'
      && (finding.sourceKind === 'run_failure_pattern' || finding.sourceKind === 'audit_import');
  });
}

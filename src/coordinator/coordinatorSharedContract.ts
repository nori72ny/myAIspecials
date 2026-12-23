// 統括台帳 共通契約（ORIGIN・SOLA 共有ベース）第1スライス（2026-12-24）
//
// 位置づけ：SOLA側統括台帳（maro-sola-transfer-2026-12-24/coordinator-slice/
// coordinatorLedger.ts、470行・テスト16/16・未配線）と ORIGIN側台帳で
// 二重実装しないための共通契約。状態・遷移・承認・巡数・証拠段階・
// ファイル非重複・個人情報様文字列の拒否はここに一本化する想定であり、
// ORIGIN側（originCoordinatorLedger.ts）は本契約を import して使う。
// SOLA側ファイルは本スライスでは一切編集していない（配線時に本契約へ
// 寄せるのが次の承認事項。寄せ終わるまでは「共通化できた」と言わない）。
//
// 既知の差異（配線時に統一する）：
// - テスト修正巡数の上限判定。SOLA現行は testFixRounds > 3 で停止、
//   本契約は >= 3（3巡使い切ったら停止）で、より厳しい側に寄せた。
// - 承認範囲に ORIGIN固有の 'merge' / 'plan' を追加した（SOLA側は未使用でよい）。
//
// 絶対原則：純粋関数のみ。ネットワーク・外部送信・自己改変・自動公開はしない。
// 費用$0・学習利用なし・保持なし。個人情報詳細・認証情報・会話原文は扱わない。

export type EvidenceStage =
  | 'CODE-PROVEN'
  | 'TEST-COVERED'
  | 'EXECUTED'
  | 'PRODUCTION-VERIFIED'
  | 'INDEPENDENTLY-PASSED'
  | 'UNVERIFIED';

export const EVIDENCE_STAGES: readonly EvidenceStage[] = [
  'CODE-PROVEN',
  'TEST-COVERED',
  'EXECUTED',
  'PRODUCTION-VERIFIED',
  'INDEPENDENTLY-PASSED',
  'UNVERIFIED'
];

export type TaskStatus =
  | 'intake' // 受付直後（計画前）
  | 'planned' // レーン分割済み・開始前
  | 'running' // 実行中
  | 'verifying' // 検証中（テスト・CI・Preview・本番再測定・外部検査）
  | 'awaiting_approval' // 本人承認待ちで停止
  | 'approved' // 承認済み・次の実行待ち
  | 'blocked' // 障害・競合・方法転換待ち
  | 'done'
  | 'cancelled';

export const TASK_STATUSES: readonly TaskStatus[] = [
  'intake',
  'planned',
  'running',
  'verifying',
  'awaiting_approval',
  'approved',
  'blocked',
  'done',
  'cancelled'
];

export type ApprovalScope =
  | 'implementation'
  | 'plan' // エージェント計画の実行承認（ORIGIN固有。本人のみ）
  | 'merge' // PRマージ（ORIGIN固有。本人のみ）
  | 'publish'
  | 'billing'
  | 'permission'
  | 'host-allowlist'
  | 'external-send';

export const APPROVAL_SCOPES: readonly ApprovalScope[] = [
  'implementation',
  'plan',
  'merge',
  'publish',
  'billing',
  'permission',
  'host-allowlist',
  'external-send'
];

/**
 * 本人承認が必須の範囲。統括（ORIGIN／SOLA自身）の承認では代替できない。
 * 公開・課金・権限・外部送信・マージ・計画実行・許可ホスト拡張。
 */
export const OWNER_ONLY_SCOPES: readonly ApprovalScope[] = [
  'plan',
  'merge',
  'publish',
  'billing',
  'permission',
  'host-allowlist',
  'external-send'
];

export interface Lane {
  id: string;
  role: string;
  /** このレーンが触るファイル（開始前に列挙する。P0ファイル非重複） */
  files: string[];
  status: 'pending' | 'running' | 'done' | 'blocked';
}

export interface EvidenceRecord {
  stage: EvidenceStage;
  /** 短い要約のみ（生ログ・個人情報・会話原文は入れない） */
  summary: string;
  at: string; // ISO
}

export interface ApprovalRecord {
  scope: ApprovalScope;
  /** 承認対象（候補・差分・公開物・計画）のハッシュ。対象が変われば無効 */
  subjectHash: string;
  grantedBy: 'owner' | 'coordinator';
  grantedAt: string; // ISO
  expiresAt: string; // ISO
  consumed: boolean;
}

/** ORIGIN・SOLA 共通のタスク基底。製品固有項目は各台帳が拡張する。 */
export interface CoordinatorTaskBase {
  id: string;
  /** 短い目標文（200字以内、個人情報を含めない） */
  goal: string;
  status: TaskStatus;
  lanes: Lane[];
  evidence: EvidenceRecord[];
  approvals: ApprovalRecord[];
  /** このタスク完了に必要な承認範囲 */
  requiredScopes: ApprovalScope[];
  /** 外部合格（全軸9.0以上）まで完了と言わないタスクか */
  requiresExternalPass: boolean;
  testFixRounds: number;
  /** 同じ欠陥が続いた巡数（収束しなければ方法転換） */
  sameDefectRounds: number;
  blockedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 巡数上限（ループ・ガードレールP0）：テスト修正3巡、同欠陥2巡で方法転換。 */
export const TEST_FIX_ROUND_LIMIT = 3;
export const SAME_DEFECT_ROUND_LIMIT = 2;

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;

// メール・電話・カード様の数字列・認証情報ラベル付き代入を台帳へ入れない。
const PERSONAL_PATTERN =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b0\d{1,4}-\d{1,4}-\d{4}\b|\b(?:\d[ -]?){13,19}\b|\b(?:password|passwd|api[_-]?key|secret|token)\s*[:=]/i;

export function textIsClean(text: string): boolean {
  return !PERSONAL_PATTERN.test(text);
}

export function isValidIso(text: string): boolean {
  return typeof text === 'string' && text.length >= 10 && !Number.isNaN(Date.parse(text));
}

/** 決定的ハッシュ（承認束縛用。暗号用途ではない）。SOLA台帳と同方式。 */
export function subjectHashOf(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return `h${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** 並行レーンのファイル重複を検出する。重なれば開始させない（P0）。 */
export function laneFileConflicts(lanes: Lane[]): Array<{ file: string; laneIds: string[] }> {
  const byFile = new Map<string, string[]>();
  for (const lane of lanes) {
    if (lane.status === 'done') continue;
    for (const file of lane.files) {
      const ids = byFile.get(file) ?? [];
      if (!ids.includes(lane.id)) ids.push(lane.id);
      byFile.set(file, ids);
    }
  }
  return [...byFile.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([file, laneIds]) => ({ file, laneIds }));
}

export const ALLOWED_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  intake: ['planned', 'cancelled'],
  planned: ['running', 'blocked', 'cancelled'],
  running: ['verifying', 'awaiting_approval', 'blocked', 'cancelled'],
  verifying: ['running', 'awaiting_approval', 'blocked', 'done', 'cancelled'],
  awaiting_approval: ['approved', 'blocked', 'cancelled'],
  approved: ['running', 'verifying', 'done', 'blocked', 'cancelled'],
  blocked: ['planned', 'running', 'cancelled'],
  done: [],
  cancelled: []
};

export function hasStage(task: CoordinatorTaskBase, stage: EvidenceStage): boolean {
  return task.evidence.some((e) => e.stage === stage);
}

/** EXECUTED 以上の実行証拠があるか（証拠なし完了の禁止判定）。 */
export function hasExecutedOrAbove(task: CoordinatorTaskBase): boolean {
  return (
    hasStage(task, 'EXECUTED') ||
    hasStage(task, 'PRODUCTION-VERIFIED') ||
    hasStage(task, 'INDEPENDENTLY-PASSED')
  );
}

/**
 * 承認が有効か：範囲・対象ハッシュ一致、未消費、期限内、
 * 本人必須範囲は grantedBy='owner' のみ。
 */
export function approvalSatisfied(
  task: CoordinatorTaskBase,
  scope: ApprovalScope,
  subjectHash: string,
  nowIso: string
): boolean {
  if (!isValidIso(nowIso)) return false;
  const now = Date.parse(nowIso);
  return task.approvals.some(
    (a) =>
      a.scope === scope &&
      a.subjectHash === subjectHash &&
      a.consumed === false &&
      isValidIso(a.expiresAt) &&
      Date.parse(a.expiresAt) > now &&
      (OWNER_ONLY_SCOPES.includes(scope) ? a.grantedBy === 'owner' : true)
  );
}

/** 巡数上限に達しているか。達していれば再実行せず方法転換へ上げる。 */
export function roundLimitReached(task: CoordinatorTaskBase): boolean {
  return (
    task.testFixRounds >= TEST_FIX_ROUND_LIMIT ||
    task.sameDefectRounds >= SAME_DEFECT_ROUND_LIMIT
  );
}

export const ROUND_LIMIT_REASON =
  '巡数上限（テスト修正3巡／同欠陥2巡）に達しました。同じ方法を繰り返さず、' +
  '方法転換・別外部・本人判断へ上げてください';

/** レーン計画の共通検証。問題があれば理由文字列、なければ null。 */
export function validateLanes(lanes: Lane[]): string | null {
  if (lanes.length === 0) return 'レーンが空です';
  const ids = new Set<string>();
  for (const lane of lanes) {
    if (!ID_PATTERN.test(lane.id) || ids.has(lane.id)) {
      return `レーンIDが不正または重複しています: ${lane.id}`;
    }
    ids.add(lane.id);
    if (!lane.role.trim() || !textIsClean(lane.role)) {
      return `レーン ${lane.id} の役割が不正です`;
    }
    if (lane.files.length === 0) {
      return `レーン ${lane.id} は触るファイルの列挙が必須です`;
    }
    for (const file of lane.files) {
      if (!file.trim() || file.length > 300 || !textIsClean(file)) {
        return `レーン ${lane.id} のファイル指定が不正です`;
      }
    }
  }
  return null;
}

/** 承認記録の共通検証。問題があれば理由文字列、なければ null。 */
export function validateApproval(approval: ApprovalRecord): string | null {
  if (!APPROVAL_SCOPES.includes(approval.scope)) return '承認範囲が不正です';
  if (!approval.subjectHash.trim() || !textIsClean(approval.subjectHash)) {
    return '承認の対象ハッシュが不正です';
  }
  if (OWNER_ONLY_SCOPES.includes(approval.scope) && approval.grantedBy !== 'owner') {
    return `承認範囲 ${approval.scope} は本人承認必須で、統括の承認では代替できません`;
  }
  if (!isValidIso(approval.grantedAt) || !isValidIso(approval.expiresAt)) {
    return '承認の時刻が不正です';
  }
  if (Date.parse(approval.expiresAt) <= Date.parse(approval.grantedAt)) {
    return '承認の期限が不正です';
  }
  return null;
}

/** 証拠記録の共通検証。問題があれば理由文字列、なければ null。 */
export function validateEvidence(record: EvidenceRecord): string | null {
  if (!EVIDENCE_STAGES.includes(record.stage)) return '証拠段階が不正です';
  if (!record.summary.trim() || record.summary.length > 300 || !textIsClean(record.summary)) {
    return '証拠要約は300字以内・個人情報なしで記録します';
  }
  if (!isValidIso(record.at)) return '証拠の時刻が不正です';
  return null;
}

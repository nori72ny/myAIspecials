// 統括台帳 共通契約（ORIGIN・SOLA 共有ベース）第1スライス（2026-12-24）
//
// 位置づけ：台帳の正は ORIGIN 側1つ。SOLA は本契約を仕様流用する読み取り側で、
// 二重統括を作らない（SOLAは常に読み取り専用。書けるのはORIGINがリース保持中の
// ときだけ。競合は両方停止 fail closed）。本ファイルのコード部は SOLA 側
// coordinatorSharedContract.ts と同一に保つ（ヘッダのみ差異）。
// 既知差異の統一：テスト修正巡数は >= 3 で停止（厳しい側）、承認範囲に
// 'merge' / 'plan' / 'delete' / 'lease-reclaim' / 'self-update-apply' を含む
// （いずれも本人必須）。認証情報様文字列も fail closed で拒否する。
// 外部検査指摘（2026-12-24）の反映：承認の操作束縛（boundAt/boundOperationId）、
// 承認対象の正規化ハッシュ、凍結した状態遷移表、resumeCheckpoint。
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
  | 'external-send'
  | 'delete' // 削除（本人のみ）
  | 'lease-reclaim' // リース強制回収（本人のみ）
  | 'self-update-apply'; // 自己更新の適用（本人のみ）

export const APPROVAL_SCOPES: readonly ApprovalScope[] = [
  'implementation',
  'plan',
  'merge',
  'publish',
  'billing',
  'permission',
  'host-allowlist',
  'external-send',
  'delete',
  'lease-reclaim',
  'self-update-apply'
];

/**
 * 本人承認が必須の範囲。統括（ORIGIN／SOLA自身）の承認では代替できない。
 * 公開・課金・権限・外部送信・マージ・計画実行・許可ホスト拡張・削除・
 * リース強制回収・自己更新適用。
 */
export const OWNER_ONLY_SCOPES: readonly ApprovalScope[] = [
  'plan',
  'merge',
  'publish',
  'billing',
  'permission',
  'host-allowlist',
  'external-send',
  'delete',
  'lease-reclaim',
  'self-update-apply'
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
  /** 一回性nonce。記録された承認は同じnonce提示でのみ使え、再利用は拒否する */
  nonce?: string | null;
  /** 承認を特定の操作開始へ束縛した時刻（未束縛は null／省略） */
  boundAt?: string | null;
  /** 束縛先の操作ID。束縛済み承認は別操作では使えない（二重開始防止） */
  boundOperationId?: string | null;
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
  /** 再開チェックポイント（単調増加のみ。巻き戻し禁止） */
  resumeCheckpoint?: number;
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

/** 実行時actor検証：型を迂回した未知actor・偽装文字列を拒否する。 */
export function isKnownActor(value: unknown): value is 'origin' | 'sola' {
  return value === 'origin' || value === 'sola';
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

/**
 * 承認対象テキストの正規化：CRLF／CR→LF、各行末尾の空白除去、
 * 末尾改行はちょうど1つに統一する（空テキストは空のまま）。
 * 改行コードや行末空白だけの差で承認ハッシュが変わらないようにする。
 */
export function canonicalSubjectText(text: string): string {
  const lines = text.normalize('NFC').replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/[ \t\f\v]+$/, ''));
  const body = lines.join('\n').replace(/\n+$/, '');
  return body === '' ? '' : `${body}\n`;
}

/** 正規化済みテキストの承認ハッシュ。 */
export function subjectHashOfCanonical(text: string): string {
  return subjectHashOf(canonicalSubjectText(text));
}

/**
 * 承認対象レコードの正規形：キーを昇順に並べ、各値を正規化したJSON。
 * キー順・改行コード・行末空白だけの差では同じ正規形になる。
 */
export function canonicalApprovalSubject(record: Record<string, string>): string {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) {
    const normalizedKey = key.normalize('NFC');
    const value = canonicalSubjectText(record[key]);
    // NFC正規化で別キーが衝突し値が違う場合は、片方を黙って落とさず拒否する。
    if (normalizedKey in sorted && sorted[normalizedKey] !== value) {
      throw new Error(`承認対象キーがUnicode正規化で衝突しています: ${normalizedKey}`);
    }
    sorted[normalizedKey] = value;
  }
  return JSON.stringify(sorted);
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

/** 状態遷移表（凍結）。遷移可否はこの表だけで決める。 */
export const TRANSITION_TABLE: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = Object.freeze({
  intake: Object.freeze(['planned', 'cancelled'] as const),
  planned: Object.freeze(['running', 'blocked', 'cancelled'] as const),
  running: Object.freeze(['verifying', 'awaiting_approval', 'blocked', 'cancelled'] as const),
  verifying: Object.freeze(['running', 'awaiting_approval', 'blocked', 'done', 'cancelled'] as const),
  awaiting_approval: Object.freeze(['approved', 'blocked', 'cancelled'] as const),
  approved: Object.freeze(['running', 'verifying', 'done', 'blocked', 'cancelled'] as const),
  blocked: Object.freeze(['intake', 'planned', 'running', 'cancelled'] as const),
  done: Object.freeze([] as const),
  cancelled: Object.freeze([] as const)
});

/** 互換用エイリアス（正は TRANSITION_TABLE）。 */
export const ALLOWED_TRANSITIONS = TRANSITION_TABLE;

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TRANSITION_TABLE[from]?.includes(to) ?? false;
}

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
 * 本人必須範囲は grantedBy='owner' のみ。操作へ束縛済み（bound）の承認は
 * 同じ operationId のときだけ満たし、別操作（未指定含む）では満たさない。
 */
export function approvalSatisfied(
  task: CoordinatorTaskBase,
  scope: ApprovalScope,
  subjectHash: string,
  nowIso: string,
  operationId?: string,
  nonce?: string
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
      (OWNER_ONLY_SCOPES.includes(scope) ? a.grantedBy === 'owner' : true) &&
      (!a.boundOperationId || a.boundOperationId === operationId) &&
      // 保護操作（本人必須範囲）はnonce必須。nonceなし承認は通らない。
      // nonceは本人確認そのものではない。署名検証は実データ接続前の
      // 次スライス条件（証拠バンドルに明記）で、本スライスは一回性のみ担保する。
      (OWNER_ONLY_SCOPES.includes(scope)
        ? typeof a.nonce === 'string' && a.nonce.length > 0 && a.nonce === nonce
        : !a.nonce || a.nonce === nonce)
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
  if (
    OWNER_ONLY_SCOPES.includes(approval.scope) &&
    (approval.nonce === undefined || approval.nonce === null || approval.nonce === '')
  ) {
    return `承認範囲 ${approval.scope} は保護操作のため一回性nonceが必須です（nonceなし承認は通しません）`;
  }
  if (
    approval.nonce !== undefined &&
    approval.nonce !== null &&
    (typeof approval.nonce !== 'string' ||
      !ID_PATTERN.test(approval.nonce) ||
      !textIsClean(approval.nonce))
  ) {
    return '承認nonceの形式が不正です';
  }
  if (!isValidIso(approval.grantedAt) || !isValidIso(approval.expiresAt)) {
    return '承認の時刻が不正です';
  }
  if (Date.parse(approval.expiresAt) <= Date.parse(approval.grantedAt)) {
    return '承認の期限が不正です';
  }
  const hasBoundAt = approval.boundAt !== undefined && approval.boundAt !== null;
  const hasBoundOperation =
    approval.boundOperationId !== undefined && approval.boundOperationId !== null;
  if (hasBoundAt !== hasBoundOperation) {
    return '承認の束縛情報（boundAt／boundOperationId）が不整合です';
  }
  if (hasBoundAt && hasBoundOperation) {
    if (typeof approval.boundAt !== 'string' || !isValidIso(approval.boundAt)) {
      return '承認の束縛時刻が不正です';
    }
    if (
      Date.parse(approval.boundAt) < Date.parse(approval.grantedAt) ||
      Date.parse(approval.boundAt) >= Date.parse(approval.expiresAt)
    ) {
      return '承認の束縛時刻が承認期間の外です';
    }
    if (
      typeof approval.boundOperationId !== 'string' ||
      !ID_PATTERN.test(approval.boundOperationId) ||
      !textIsClean(approval.boundOperationId)
    ) {
      return '承認の束縛先操作IDが不正です';
    }
  }
  return null;
}

/** 費用上限は絶対条件$0.00のため定数0。非0の予算・見込み・使用済みは全拒否する。 */
export const COST_BUDGET_MICRO_USD = 0;

/**
 * 保持（永続化）許可リスト：保存してよいのはID・列挙値・数値・時刻・
 * ハッシュのみ。本文・自由記述（目標文、証拠要約、レーン役割・ファイル名、
 * 停止理由）は保存せず、ハッシュへ置き換える。直列化はこの許可リストの
 * 射影だけを出し、許可リスト外フィールドは落とす。
 */
export const RETAINED_TASK_FIELDS: readonly string[] = Object.freeze([
  'id', 'kind', 'goalHash', 'status', 'lanes', 'evidence', 'approvals',
  'requiredScopes', 'requiresExternalPass', 'testFixRounds', 'sameDefectRounds',
  'blockedReasonHash', 'resumeCheckpoint', 'createdAt', 'updatedAt',
  'requestId', 'appliedOperationIds', 'estimatedCostMicroUsd',
  'lastHeartbeatAt', 'stallAfterSec'
]);
export const RETAINED_LANE_FIELDS: readonly string[] = Object.freeze([
  'id', 'status', 'fileHashes'
]);
export const RETAINED_EVIDENCE_FIELDS: readonly string[] = Object.freeze([
  'stage', 'summaryHash', 'at'
]);
export const RETAINED_APPROVAL_FIELDS: readonly string[] = Object.freeze([
  'scope', 'subjectHash', 'grantedBy', 'grantedAt', 'expiresAt', 'consumed',
  'nonce', 'boundAt', 'boundOperationId'
]);

/** 証拠記録の共通検証。問題があれば理由文字列、なければ null。 */
export function validateEvidence(record: EvidenceRecord): string | null {
  if (!EVIDENCE_STAGES.includes(record.stage)) return '証拠段階が不正です';
  if (!record.summary.trim() || record.summary.length > 300 || !textIsClean(record.summary)) {
    return '証拠要約は300字以内・個人情報なしで記録します';
  }
  if (!isValidIso(record.at)) return '証拠の時刻が不正です';
  return null;
}

// ORIGIN 統括台帳（コーディネーター・レジャー）第1スライス（2026-12-24）
//
// 背景：ノリさん 2026-12-24 07:25 JST「SOLAだけではなくもちろんORIGINも同じです」。
// 将来マロ（統括AI）なしで ORIGIN と SOLA だけになった時にもアップデート・
// 追加機能開発ができるよう、マロの統括能力を ORIGIN へも共有する第1スライス。
// SOLA側は統括台帳を隔離実装済み（未配線）。本ファイルは ORIGIN 側の欠落
// 「統括台帳のORIGIN適用＋SOLAとの二重統括防止」を隔離実装する。
//
// 共通化：状態・遷移・承認・巡数・証拠段階は coordinatorSharedContract.ts に切り分け、
// 本ファイルは import して使う（二重実装しない）。SOLA側ファイルは編集して
// いないため、配線時に SOLA も同契約へ寄せるまでは共通化完了とは言わない。
//
// ORIGIN固有：タスク種別（エージェントrun・計画承認・PR/CI・Preview/公開・
// 本番再測定・外部委任）、種別ごとの完了証拠と既定承認範囲、タスクを跨ぐ
// ファイル非重複ゲート、台帳所有権（ORIGIN／SOLA のどちらが正を持つか）。
//
// 二重統括防止の設計：
// - 台帳の正本は1つ。書けるのは所有権リース（holder＋epoch＋期限）を
//   持つ側だけ。もう一方は読み取り専用（シャドウ評価のみ）。
// - 種別による担当の目安（実行系=ORIGIN／知識系=SOLA）は提案であり権限ではない。
// - 競合（両者が同時保持を主張・epoch同値で holder 相違等）は優先順位で
//   片方を勝たせず、両方停止（fail closed）して本人判断へ上げる。
// - 所有権の移転は本人承認（permission 範囲・対象ハッシュ束縛・期限）必須。
//
// 外部助言の反映（Antigravity並行監査 2026-12-24、正本
// origin-fix/EXTERNAL_ADVICE_ANTIGRAVITY_MARO_TRANSFER_2026-12-24.md。
// Gemini系のため最終合格判定には使わない。実物照合のうえ採用）：
// ①単一書き込み者の共有台帳（所有権リース、下記）②冪等性・再開可能性
// （requestId・operationId・承認/証拠の二重適用防止、resumeTask）
// ③費用メーターの決定的遮断（$0超過見込み・費用不明で実行開始を止める）
// ④ハートビート／タイムアウトで無言失敗を可視化（detectStall・sweepStalls）
// ⑤承認待ち表示に差分・費用・影響範囲・期限（buildApprovalCard）。
//
// 絶対原則：純粋関数のみ。ネットワーク・外部送信・push・マージ・公開・
// 自己改変は一切しない（台帳は記録と判定だけ）。既定OFF／シャドウ。
// 費用$0・学習利用なし・保持なし。個人情報詳細・認証情報・会話原文は扱わない。

import {
  APPROVAL_SCOPES,
  COST_BUDGET_MICRO_USD,
  EVIDENCE_STAGES,
  ID_PATTERN,
  OWNER_ONLY_SCOPES,
  ROUND_LIMIT_REASON,
  TASK_STATUSES,
  approvalSatisfied,
  canTransition,
  canonicalApprovalSubject,
  canonicalSubjectText,
  hasExecutedOrAbove,
  hasStage,
  isKnownActor,
  isValidIso,
  laneFileConflicts,
  roundLimitReached,
  subjectHashOf,
  subjectHashOfCanonical,
  textIsClean,
  validateApproval,
  validateEvidence,
  validateLanes,
  type ApprovalRecord,
  type ApprovalScope,
  type CoordinatorTaskBase,
  type EvidenceRecord,
  type Lane,
  type TaskStatus
} from './coordinatorSharedContract.js';

export {
  canTransition,
  canonicalApprovalSubject,
  canonicalSubjectText,
  subjectHashOf,
  subjectHashOfCanonical
};
export { TRANSITION_TABLE } from './coordinatorSharedContract.js';
export type { ApprovalRecord, ApprovalScope, EvidenceRecord, Lane, TaskStatus };

/** ORIGIN固有のタスク種別。 */
export type OriginTaskKind =
  | 'agent-run' // エージェント実行（計画承認→実行→検証）
  | 'plan-approval' // 計画の本人承認待ちそのもの
  | 'pr-ci' // PR作成〜CI結果確認（マージは本人承認）
  | 'preview-publish' // Preview実測→公開承認→公開
  | 'production-remeasure' // 本番再測定
  | 'external-delegation'; // 外部AI・専門家への委任（送信は本人承認）

export const ORIGIN_TASK_KINDS: readonly OriginTaskKind[] = [
  'agent-run',
  'plan-approval',
  'pr-ci',
  'preview-publish',
  'production-remeasure',
  'external-delegation'
];

export interface OriginTask extends CoordinatorTaskBase {
  kind: OriginTaskKind;
  /** 冪等キー（同じ依頼の再送を二重受付しない。連携契約の requestId と同型） */
  requestId: string;
  /** 適用済み操作ID（同じ承認・実行・記録の二重適用防止） */
  appliedOperationIds: string[];
  /** 見込み費用（マイクロUSD）。0=$0確定、null=不明（不明は実行開始を止める） */
  estimatedCostMicroUsd: number | null;
  /** 最終ハートビート（実行中の無言失敗検知用） */
  lastHeartbeatAt: string | null;
  /** この秒数ハートビートが無ければ無言失敗疑いとして可視化する */
  stallAfterSec: number;
}

export const DEFAULT_STALL_AFTER_SEC = 900;

/**
 * 種別ごとの既定承認範囲。完了に必要な本人承認を種別から決定的に導く。
 * 呼び出し側が requiredScopes を明示した場合はそちらを優先するが、
 * 本人必須範囲を外すことはできない（createTask で補完する）。
 */
export const KIND_DEFAULT_SCOPES: Record<OriginTaskKind, ApprovalScope[]> = {
  'agent-run': ['plan'],
  'plan-approval': ['plan'],
  'pr-ci': ['merge'],
  'preview-publish': ['publish'],
  'production-remeasure': [],
  'external-delegation': ['external-send']
};

/** 種別ごとの担当目安（提案であり権限ではない。書けるのはリース保持者だけ）。 */
export function suggestedHolderFor(kind: OriginTaskKind): LedgerHolder {
  // 実行系はすべて ORIGIN が主担当。知識系タスクは SOLA 台帳側の種別で扱う。
  void kind;
  return 'origin';
}

// --- 台帳所有権（二重統括防止） ---

export type LedgerHolder = 'origin' | 'sola';

export interface OwnershipClaim {
  holder: LedgerHolder;
  /** 単調増加。移転・再取得のたびに +1。古い epoch の主張は無効 */
  epoch: number;
  claimedAt: string; // ISO
  expiresAt: string; // ISO
}

export type ClaimResult =
  | { ok: true; claim: OwnershipClaim; reason: string }
  | { ok: false; claim: OwnershipClaim | null; reason: string };

function claimIsLive(claim: OwnershipClaim, nowIso: string): boolean {
  return (
    isKnownActor(claim.holder) &&
    Number.isSafeInteger(claim.epoch) &&
    claim.epoch >= 1 &&
    isValidIso(claim.claimedAt) &&
    isValidIso(claim.expiresAt) &&
    isValidIso(nowIso) &&
    Date.parse(claim.expiresAt) > Date.parse(nowIso)
  );
}

/**
 * 所有権の取得・更新。
 * - 未保持／期限切れ：取得できる（epoch+1）。
 * - 同一保持者の更新：期限を延ばす（epoch据え置き）。
 * - 他方が保持中：取得できない（fail closed。二重統括を作らない）。
 */
export function claimOwnership(
  current: OwnershipClaim | null,
  claimant: LedgerHolder,
  nowIso: string,
  expiresAt: string
): ClaimResult {
  if (!isKnownActor(claimant)) {
    return { ok: false, claim: current, reason: '未知actorのため所有権を取得できません（実行時actor検証、fail closed）' };
  }
  if (!isValidIso(nowIso) || !isValidIso(expiresAt) || Date.parse(expiresAt) <= Date.parse(nowIso)) {
    return { ok: false, claim: current, reason: '所有権リースの期限が不正です' };
  }
  if (current !== null && claimIsLive(current, nowIso)) {
    if (current.holder !== claimant) {
      return {
        ok: false,
        claim: current,
        reason:
          `台帳の正本は ${current.holder} が保持中（epoch ${current.epoch}、期限 ${current.expiresAt}）。` +
          '二重統括を避けるため取得できません。読み取り専用（シャドウ）で進めてください'
      };
    }
    return {
      ok: true,
      claim: { ...current, expiresAt },
      reason: `所有権を更新しました（${claimant}、epoch ${current.epoch}）`
    };
  }
  if (current !== null && (!Number.isSafeInteger(current.epoch) || current.epoch >= Number.MAX_SAFE_INTEGER)) {
    return { ok: false, claim: current, reason: '所有権epochが上限のため取得できません（fail closed）' };
  }
  const epoch = (current?.epoch ?? 0) + 1;
  return {
    ok: true,
    claim: { holder: claimant, epoch, claimedAt: nowIso, expiresAt },
    reason: `所有権を取得しました（${claimant}、epoch ${epoch}）`
  };
}

/** その主体が今、台帳へ書けるか（保持者かつ期限内のみ）。 */
export function canWriteLedger(
  claim: OwnershipClaim | null,
  actor: LedgerHolder,
  nowIso: string
): boolean {
  return claim !== null && claim.holder === actor && claimIsLive(claim, nowIso);
}

export type ConflictResult =
  | { ok: true; claim: OwnershipClaim; reason: string }
  | { ok: false; claim: null; reason: string };

/**
 * 2つの主張が食い違ったときの裁定。
 * - 同一 holder：epoch の大きい方（新しい方）を正とする。
 * - holder 相違で片方だけ期限内：期限内の方を正とする。
 * - holder 相違で両方期限内：優先順位で勝たせず両方停止（fail closed）。
 *   本人判断で所有権を決め直すまで、どちらも書けない。
 */
export function resolveOwnershipConflict(
  a: OwnershipClaim,
  b: OwnershipClaim,
  nowIso: string
): ConflictResult {
  if (a.holder === b.holder) {
    const winner = a.epoch >= b.epoch ? a : b;
    return { ok: true, claim: winner, reason: `同一保持者（${winner.holder}）の新しい主張 epoch ${winner.epoch} を正とします` };
  }
  const aLive = claimIsLive(a, nowIso);
  const bLive = claimIsLive(b, nowIso);
  if (aLive && !bLive) return { ok: true, claim: a, reason: `${a.holder} のみ期限内のため正とします` };
  if (bLive && !aLive) return { ok: true, claim: b, reason: `${b.holder} のみ期限内のため正とします` };
  if (!aLive && !bLive) {
    return { ok: false, claim: null, reason: '両主張とも期限切れです。所有権を取り直してください' };
  }
  return {
    ok: false,
    claim: null,
    reason:
      `所有権競合（origin epoch ${a.holder === 'origin' ? a.epoch : b.epoch} / ` +
      `sola epoch ${a.holder === 'sola' ? a.epoch : b.epoch}、両方期限内）。` +
      '二重統括を避けるため両方停止します（fail closed）。本人判断で正本を決めてください'
  };
}

/**
 * 所有権の移転。現保持者から他方へ渡すには本人承認が必須
 * （permission 範囲、対象ハッシュは「from->to:epoch」に束縛、期限内、未消費）。
 */
export function transferOwnership(
  current: OwnershipClaim,
  to: LedgerHolder,
  approval: ApprovalRecord,
  nowIso: string,
  expiresAt: string,
  nonce?: string
): ClaimResult {
  if (!isKnownActor(to)) {
    return { ok: false, claim: current, reason: '未知actorへは所有権を移転できません（実行時actor検証、fail closed）' };
  }
  if (to === current.holder) {
    return { ok: false, claim: current, reason: '移転先が現在の保持者と同じです' };
  }
  if (!claimIsLive(current, nowIso)) {
    return { ok: false, claim: current, reason: '現リースが期限切れです。移転ではなく取得し直してください' };
  }
  const invalid = validateApproval(approval);
  if (invalid !== null) return { ok: false, claim: current, reason: invalid };
  const expectedHash = subjectHashOf(`transfer:${current.holder}->${to}:${current.epoch}`);
  const probe: CoordinatorTaskBase = {
    id: 'ownership-transfer',
    goal: '所有権移転',
    status: 'awaiting_approval',
    lanes: [],
    evidence: [],
    approvals: [approval],
    requiredScopes: ['permission'],
    requiresExternalPass: false,
    resumeCheckpoint: 0,
    testFixRounds: 0,
    sameDefectRounds: 0,
    blockedReason: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  if (approval.scope !== 'permission' || !approvalSatisfied(probe, 'permission', expectedHash, nowIso, undefined, nonce)) {
    return {
      ok: false,
      claim: current,
      reason: '所有権移転には本人承認（permission・移転対象ハッシュ束縛・期限内）が必須です'
    };
  }
  if (!isValidIso(expiresAt) || Date.parse(expiresAt) <= Date.parse(nowIso)) {
    return { ok: false, claim: current, reason: '移転後リースの期限が不正です' };
  }
  return {
    ok: true,
    claim: { holder: to, epoch: current.epoch + 1, claimedAt: nowIso, expiresAt },
    reason: `所有権を ${current.holder} から ${to} へ移転しました（epoch ${current.epoch + 1}）`
  };
}

// --- タスク操作（全て所有権チェック付き） ---

export interface TransitionResult {
  ok: boolean;
  task: OriginTask;
  reason: string;
}

export interface ActorContext {
  actor: LedgerHolder;
  claim: OwnershipClaim | null;
  nowIso: string;
  /**
   * 現在の正本リース（fencing用）。指定時は ctx.claim の holder／epoch が
   * これと一致しない書き込みを拒否する。自身のリースが期限内でも、古い
   * epoch のゾンビ書き込みは通さない。未指定（undefined）は従来判定のみ。
   */
  currentClaim?: OwnershipClaim | null;
}

/** fencingトークン（保持者＋epoch）。古いトークンの書き込みは拒否される。 */
export function fencingTokenOf(claim: OwnershipClaim): string {
  return `${claim.holder}:${claim.epoch}`;
}

function writeGuard(ctx: ActorContext): string | null {
  if (!isKnownActor(ctx.actor)) {
    return '未知actorのため書けません（実行時actor検証、fail closed）';
  }
  if (ctx.claim !== null && ctx.claim.holder !== ctx.actor) {
    return `actor偽装のため書けません（actor=${ctx.actor}、リース保持者=${ctx.claim.holder}、fail closed）`;
  }
  if (ctx.currentClaim !== undefined) {
    const current = ctx.currentClaim;
    if (
      current !== null &&
      ctx.claim !== null &&
      ctx.claim.holder === current.holder &&
      Number.isSafeInteger(ctx.claim.epoch) &&
      Number.isSafeInteger(current.epoch) &&
      ctx.claim.epoch > current.epoch
    ) {
      return (
        `未来epoch（主張 ${ctx.claim.epoch} > 正本 ${current.epoch}）のため書けません（fail closed）`
      );
    }
    if (
      current === null ||
      ctx.claim === null ||
      ctx.claim.holder !== current.holder ||
      ctx.claim.epoch !== current.epoch
    ) {
      return (
        '古い所有権（fencingトークン不一致）のため書けません。' +
        `現在の正本は ${current === null ? 'なし' : fencingTokenOf(current)}、` +
        `主張は ${ctx.claim === null ? 'なし' : fencingTokenOf(ctx.claim)} です（ゾンビ書き込み拒否）`
      );
    }
  }
  if (canWriteLedger(ctx.claim, ctx.actor, ctx.nowIso)) return null;
  return (
    `台帳の正本を保持していないため書けません（actor=${ctx.actor}）。` +
    '二重統括防止のため読み取り専用です'
  );
}

export interface CreateTaskInput {
  id: string;
  kind: OriginTaskKind;
  goal: string;
  /** 冪等キー。省略時は id を使う */
  requestId?: string;
  requiredScopes?: ApprovalScope[];
  requiresExternalPass?: boolean;
  /** 見込み費用（マイクロUSD）。省略時0、null=不明 */
  estimatedCostMicroUsd?: number | null;
  stallAfterSec?: number;
}

export function createTask(
  input: CreateTaskInput,
  ctx: ActorContext
): { ok: true; task: OriginTask } | { ok: false; reason: string } {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, reason: guard };
  if (!ORIGIN_TASK_KINDS.includes(input.kind)) return { ok: false, reason: 'タスク種別が不正です' };
  if (!ID_PATTERN.test(input.id)) return { ok: false, reason: 'タスクIDの形式が不正です' };
  const goal = input.goal.trim();
  if (!goal || goal.length > 200) return { ok: false, reason: '目標は1〜200字で記録します' };
  if (!textIsClean(goal)) {
    return { ok: false, reason: '個人情報様の文字列を含むため台帳へ記録しません（fail closed）' };
  }
  // 種別既定の本人必須範囲は、明示指定があっても外せない。
  const requestId = input.requestId ?? input.id;
  if (!ID_PATTERN.test(requestId)) return { ok: false, reason: 'requestIdの形式が不正です' };
  const estimated = input.estimatedCostMicroUsd === undefined ? 0 : input.estimatedCostMicroUsd;
  // 費用はマイクロUSD最小単位の整数のみ。小数は fail closed で拒否する。
  if (estimated !== null && (!Number.isInteger(estimated) || estimated < 0)) {
    return { ok: false, reason: '見込み費用が不正です（マイクロUSD整数のみ）' };
  }
  const stallAfterSec = input.stallAfterSec ?? DEFAULT_STALL_AFTER_SEC;
  if (!Number.isFinite(stallAfterSec) || stallAfterSec <= 0) {
    return { ok: false, reason: '無言失敗の判定秒数が不正です' };
  }
  const scopes = [...new Set([...(input.requiredScopes ?? []), ...KIND_DEFAULT_SCOPES[input.kind]])];
  for (const scope of scopes) {
    if (!APPROVAL_SCOPES.includes(scope)) return { ok: false, reason: `承認範囲が不正です: ${scope}` };
  }
  return {
    ok: true,
    task: {
      id: input.id,
      kind: input.kind,
      goal,
      status: 'intake',
      lanes: [],
      evidence: [],
      approvals: [],
      requiredScopes: scopes,
      requiresExternalPass: input.requiresExternalPass ?? false,
      resumeCheckpoint: 0,
      testFixRounds: 0,
      sameDefectRounds: 0,
      blockedReason: null,
      createdAt: ctx.nowIso,
      updatedAt: ctx.nowIso,
      requestId,
      appliedOperationIds: [],
      estimatedCostMicroUsd: estimated,
      lastHeartbeatAt: null,
      stallAfterSec
    }
  };
}

/**
 * 冪等な受付：同じ requestId の再送は既存タスクを返し、二重受付しない。
 * 同じ requestId で種別・目標が違う場合は競合として fail closed で拒否する。
 */
export function intakeTask(
  tasks: OriginTask[],
  input: CreateTaskInput,
  ctx: ActorContext
): { ok: true; task: OriginTask; replayed: boolean } | { ok: false; reason: string } {
  const requestId = input.requestId ?? input.id;
  const existing = tasks.find((t) => t.requestId === requestId);
  if (existing !== undefined) {
    const sameScopes =
      JSON.stringify([...(input.requiredScopes ?? [])].sort()) ===
      JSON.stringify(existing.requiredScopes.filter((sc) => !KIND_DEFAULT_SCOPES[existing.kind].includes(sc)).sort());
    if (
      existing.kind !== input.kind ||
      existing.goal !== input.goal.trim() ||
      (input.requiresExternalPass ?? false) !== existing.requiresExternalPass ||
      (input.estimatedCostMicroUsd === undefined ? 0 : input.estimatedCostMicroUsd) !==
        existing.estimatedCostMicroUsd ||
      (input.requiredScopes !== undefined && !sameScopes)
    ) {
      return {
        ok: false,
        reason: `requestId ${requestId} は別の依頼で使用済みです（冪等競合、fail closed）`
      };
    }
    return { ok: true, task: existing, replayed: true };
  }
  const created = createTask(input, ctx);
  if (created.ok === false) return created;
  return { ok: true, task: created.task, replayed: false };
}

/**
 * 操作ID＋内容指紋で冪等判定する。同じ操作IDで内容が違う再送は競合拒否。
 * 記録形式は `operationId.内容ハッシュ`（旧形式の素のoperationIdも再生扱い）。
 */
function operationEntry(operationId: string, payload: string): string {
  return `${operationId}.${subjectHashOf(payload)}`;
}

type OperationState = 'new' | 'replay' | 'conflict';

function operationState(
  task: OriginTask,
  operationId: string | undefined,
  payload: string
): OperationState {
  if (operationId === undefined) return 'new';
  const entry = operationEntry(operationId, payload);
  if (task.appliedOperationIds.includes(entry)) return 'replay';
  if (
    task.appliedOperationIds.some(
      (id) => id === operationId || id.startsWith(`${operationId}.`)
    )
  ) {
    // 素のoperationId（旧形式）は内容不明のため再生として扱う。
    return task.appliedOperationIds.includes(operationId) ? 'replay' : 'conflict';
  }
  return 'new';
}

function markApplied(
  task: OriginTask,
  operationId: string | undefined,
  payload: string = ''
): OriginTask {
  if (operationId === undefined) return task;
  const entry = operationEntry(operationId, payload);
  if (task.appliedOperationIds.includes(entry)) return task;
  return { ...task, appliedOperationIds: [...task.appliedOperationIds, entry] };
}

const REPLAY_REASON = '適用済み操作のため再適用しません（冪等）';
const OPERATION_CONFLICT_REASON =
  '同じ操作IDで内容が違う再送のため拒否します（冪等競合、fail closed）';

/** 終端状態（done／cancelled）は不変。書込みは全て拒否する。 */
function terminalGuard(task: OriginTask): string | null {
  return task.status === 'done' || task.status === 'cancelled'
    ? `終端状態 ${task.status} は不変のため書き換えできません（新規タスクとして扱ってください）`
    : null;
}

export function planLanes(
  task: OriginTask,
  lanes: Lane[],
  ctx: ActorContext,
  operationId?: string
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const payload = `plan:${JSON.stringify(lanes)}`;
  const op = operationState(task, operationId, payload);
  if (op === 'replay') return { ok: true, task, reason: REPLAY_REASON };
  if (op === 'conflict') return { ok: false, task, reason: OPERATION_CONFLICT_REASON };
  if (task.status !== 'intake' && task.status !== 'planned' && task.status !== 'blocked') {
    return { ok: false, task, reason: `状態 ${task.status} では計画を変更できません` };
  }
  const invalid = validateLanes(lanes);
  if (invalid !== null) return { ok: false, task, reason: invalid };
  const conflicts = laneFileConflicts(lanes);
  const next: OriginTask = {
    ...task,
    lanes: lanes.map((l) => ({ ...l, files: [...l.files] })),
    updatedAt: ctx.nowIso
  };
  if (conflicts.length > 0) {
    // 拒否時は台帳不変（blocked化は呼び出し側が遷移表経由で明示する）。
    return {
      ok: false,
      task,
      reason:
        'ファイル重複のため並行開始できません（直列化か分割が必要）: ' +
        conflicts.map((c) => `${c.file} [${c.laneIds.join(', ')}]`).join(' / ')
    };
  }
  next.status = 'planned';
  next.blockedReason = null;
  return { ok: true, task: markApplied(next, operationId, payload), reason: '計画を記録しました（ファイル重複なし）' };
}

/**
 * タスクを跨ぐファイル重複（並行タスク同士）。
 * 実行中・計画済みタスクの未完了レーンが同じファイルを触れば競合。
 */
export function crossTaskFileConflicts(
  tasks: OriginTask[]
): Array<{ file: string; taskIds: string[] }> {
  const byFile = new Map<string, string[]>();
  for (const task of tasks) {
    if (task.status !== 'planned' && task.status !== 'running' && task.status !== 'verifying') {
      continue;
    }
    for (const lane of task.lanes) {
      if (lane.status === 'done') continue;
      for (const file of lane.files) {
        const ids = byFile.get(file) ?? [];
        if (!ids.includes(task.id)) ids.push(task.id);
        byFile.set(file, ids);
      }
    }
  }
  return [...byFile.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([file, taskIds]) => ({ file, taskIds }));
}

/** 種別ごとの完了証拠ゲート。不足があれば理由、足りていれば null。 */
export function completionEvidenceGap(task: OriginTask): string | null {
  if (!hasExecutedOrAbove(task)) {
    return '実行証拠（EXECUTED以上）なしに完了にできません';
  }
  switch (task.kind) {
    case 'pr-ci':
      if (!hasStage(task, 'TEST-COVERED') && !hasStage(task, 'PRODUCTION-VERIFIED')) {
        return 'PR/CIタスクの完了にはテスト証拠（TEST-COVERED以上、CI結果の記録）が必要です';
      }
      break;
    case 'preview-publish':
    case 'production-remeasure':
      if (!hasStage(task, 'PRODUCTION-VERIFIED')) {
        return '公開・本番再測定タスクの完了には本番実測証拠（PRODUCTION-VERIFIED）が必要です。Previewの結果を本番の結果と言いません';
      }
      break;
    default:
      break;
  }
  if (task.requiresExternalPass && !hasStage(task, 'INDEPENDENTLY-PASSED')) {
    return '外部合格（INDEPENDENTLY-PASSED）の証拠がないため完了と言えません';
  }
  return null;
}

export interface AdvanceOptions {
  /** 冪等キー。適用済みなら状態を変えず成功として返す */
  operationId?: string;
  /** 承認照合に使う対象ハッシュ（計画・差分・公開物の同一性） */
  subjectHash?: string;
  /** 並行タスク（タスク跨ぎファイル重複ゲート用） */
  otherTasks?: OriginTask[];
  /** nonce付き承認の提示nonce（不一致・未提示では完了できない） */
  approvalNonce?: string;
}

/**
 * 状態遷移。ゲートは実行可能な検査だけ（チェックリスト指示をゲートにしない）。
 * - 全遷移：所有権保持者のみ書ける（二重統括防止）。
 * - running 開始：レーン計画済み＋タスク内・タスク跨ぎのファイル重複なし＋巡数上限未達。
 * - done：種別ごとの完了証拠＋外部合格必須なら INDEPENDENTLY-PASSED＋
 *   必須承認（対象ハッシュ・期限・本人承認）。承認は完了時に消費する。
 */
export function advance(
  task: OriginTask,
  to: TaskStatus,
  ctx: ActorContext,
  opts: AdvanceOptions = {}
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const payload = `advance:->${to}:${opts.subjectHash ?? ''}`;
  const op = operationState(task, opts.operationId, payload);
  if (op === 'replay') return { ok: true, task, reason: REPLAY_REASON };
  if (op === 'conflict') return { ok: false, task, reason: OPERATION_CONFLICT_REASON };
  if (!canTransition(task.status, to)) {
    return { ok: false, task, reason: `遷移 ${task.status} → ${to} は許可されていません` };
  }
  if (to === 'running') {
    if (task.lanes.length === 0) return { ok: false, task, reason: 'レーン計画がありません' };
    const conflicts = laneFileConflicts(task.lanes);
    if (conflicts.length > 0) {
      return {
        ok: false,
        task,
        reason: `ファイル重複のため開始できません: ${conflicts.map((c) => c.file).join(', ')}`
      };
    }
    const cross = crossTaskFileConflicts([task, ...(opts.otherTasks ?? [])]).filter((c) =>
      c.taskIds.includes(task.id)
    );
    if (cross.length > 0) {
      const reason =
        '並行タスクとファイルが重複するため開始できません（直列化か分割が必要）: ' +
        cross.map((c) => `${c.file} [${c.taskIds.join(', ')}]`).join(' / ');
      return { ok: false, task, reason };
    }
    const cost = evaluateCostGate(task.estimatedCostMicroUsd);
    if (cost.ok === false) return { ok: false, task, reason: cost.reason };
    if (roundLimitReached(task)) return { ok: false, task, reason: ROUND_LIMIT_REASON };
  }
  if (to === 'done') {
    const gap = completionEvidenceGap(task);
    if (gap !== null) return { ok: false, task, reason: gap };
    const hash = opts.subjectHash ?? '';
    for (const scope of task.requiredScopes) {
      // 束縛済み承認は束縛先の操作（operationId）でしか満たせない。
      if (!approvalSatisfied(task, scope, hash, ctx.nowIso, opts.operationId, opts.approvalNonce)) {
        return {
          ok: false,
          task,
          reason: `承認範囲 ${scope} の有効な承認記録がありません（対象ハッシュ・期限・本人承認・nonce・束縛先操作を確認）`
        };
      }
    }
    // 承認を消費して再利用を防ぐ（1承認1操作、範囲ごとに1件）。
    // 別操作へ束縛済みの承認は消費しない（同一操作または未束縛のみ）。
    const consumedIndexes = new Set<number>();
    for (const scope of task.requiredScopes) {
      const index = task.approvals.findIndex(
        (a, i) =>
          !consumedIndexes.has(i) &&
          a.scope === scope &&
          a.subjectHash === hash &&
          a.consumed === false &&
          (a.boundOperationId === undefined ||
            a.boundOperationId === null ||
            a.boundOperationId === opts.operationId) &&
          (!a.nonce || a.nonce === opts.approvalNonce)
      );
      if (index >= 0) consumedIndexes.add(index);
    }
    const approvals = task.approvals.map((a, i) =>
      consumedIndexes.has(i) ? { ...a, consumed: true } : a
    );
    return {
      ok: true,
      task: markApplied(
        { ...task, status: 'done', approvals, blockedReason: null, updatedAt: ctx.nowIso },
        opts.operationId,
        payload
      ),
      reason: '状態を done へ進めました（承認は消費済み）'
    };
  }
  return {
    ok: true,
    task: markApplied(
      {
        ...task,
        status: to,
        blockedReason: to === 'blocked' ? task.blockedReason : null,
        updatedAt: ctx.nowIso,
        lastHeartbeatAt: to === 'running' ? ctx.nowIso : task.lastHeartbeatAt
      },
      opts.operationId,
      payload
    ),
    reason: `状態を ${to} へ進めました`
  };
}

export function recordEvidence(
  task: OriginTask,
  record: EvidenceRecord,
  ctx: ActorContext,
  operationId?: string
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const payload = `evidence:${JSON.stringify(record)}`;
  const op = operationState(task, operationId, payload);
  if (op === 'replay') return { ok: true, task, reason: REPLAY_REASON };
  if (op === 'conflict') return { ok: false, task, reason: OPERATION_CONFLICT_REASON };
  const terminal = terminalGuard(task);
  if (terminal !== null) return { ok: false, task, reason: terminal };
  const duplicate = task.evidence.some(
    (e) => e.stage === record.stage && e.summary === record.summary && e.at === record.at
  );
  if (duplicate) return { ok: true, task, reason: '同一証拠の二重記録を防止しました（冪等）' };
  const invalid = validateEvidence(record);
  if (invalid !== null) return { ok: false, task, reason: invalid };
  return {
    ok: true,
    task: markApplied({ ...task, evidence: [...task.evidence, record], updatedAt: record.at }, operationId, payload),
    reason: `証拠 ${record.stage} を記録しました`
  };
}

export function recordApproval(
  task: OriginTask,
  approval: ApprovalRecord,
  ctx: ActorContext,
  operationId?: string
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const payload = `approval:${JSON.stringify(approval)}`;
  const op = operationState(task, operationId, payload);
  if (op === 'replay') return { ok: true, task, reason: REPLAY_REASON };
  if (op === 'conflict') return { ok: false, task, reason: OPERATION_CONFLICT_REASON };
  const terminal = terminalGuard(task);
  if (terminal !== null) return { ok: false, task, reason: terminal };
  const duplicate = task.approvals.some(
    (a) =>
      a.scope === approval.scope &&
      a.subjectHash === approval.subjectHash &&
      a.grantedAt === approval.grantedAt &&
      (a.nonce ?? null) === (approval.nonce ?? null) &&
      a.consumed === false
  );
  if (duplicate) return { ok: true, task, reason: '同一承認の二重記録を防止しました（冪等）' };
  if (approval.nonce && task.approvals.some((a) => a.nonce === approval.nonce)) {
    return { ok: false, task, reason: '承認nonceの再利用は拒否します（一回性、fail closed）' };
  }
  const invalid = validateApproval(approval);
  if (invalid !== null) return { ok: false, task, reason: invalid };
  return {
    ok: true,
    task: markApplied(
      { ...task, approvals: [...task.approvals, approval], updatedAt: approval.grantedAt },
      operationId,
      payload
    ),
    reason: `承認 ${approval.scope} を記録しました`
  };
}

/** 検証で欠陥が続いた巡を数える。収束（欠陥解消）でリセットする。 */
export function recordRound(
  task: OriginTask,
  kind: 'test-fix' | 'same-defect' | 'converged',
  ctx: ActorContext,
  operationId?: string
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const payload = `round:${kind}`;
  const op = operationState(task, operationId, payload);
  if (op === 'replay') return { ok: true, task, reason: REPLAY_REASON };
  if (op === 'conflict') return { ok: false, task, reason: OPERATION_CONFLICT_REASON };
  const terminal = terminalGuard(task);
  if (terminal !== null) return { ok: false, task, reason: terminal };
  const next = { ...task, updatedAt: ctx.nowIso };
  if (kind === 'test-fix') next.testFixRounds += 1;
  if (kind === 'same-defect') next.sameDefectRounds += 1;
  if (kind === 'converged') {
    next.testFixRounds = 0;
    next.sameDefectRounds = 0;
  }
  return { ok: true, task: markApplied(next, operationId, payload), reason: `巡数 ${kind} を記録しました` };
}

/**
 * 承認を特定の操作へ原子的に束縛する（二重開始防止）。
 * 有効な未束縛承認を boundAt=ctx.nowIso で束縛し、以後その承認は
 * 同じ operationId の完了でしか満たせない。別 operationId で既に
 * 束縛済みなら拒否し、同一 operationId の再束縛は冪等に成功する。
 * operationId は束縛先そのものなので適用済み操作としては記録しない
 * （同じ operationId の advance done を冪等再生で潰さないため）。
 */
export function bindApproval(
  task: OriginTask,
  scope: ApprovalScope,
  subjectHash: string,
  operationId: string,
  ctx: ActorContext,
  nonce?: string
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const terminal = terminalGuard(task);
  if (terminal !== null) return { ok: false, task, reason: terminal };
  if (!APPROVAL_SCOPES.includes(scope)) return { ok: false, task, reason: '承認範囲が不正です' };
  if (!subjectHash.trim() || !textIsClean(subjectHash)) {
    return { ok: false, task, reason: '承認の対象ハッシュが不正です' };
  }
  if (!ID_PATTERN.test(operationId)) {
    return { ok: false, task, reason: '束縛先操作IDの形式が不正です' };
  }
  if (!isValidIso(ctx.nowIso)) return { ok: false, task, reason: '束縛時刻が不正です' };
  const candidates = task.approvals
    .map((approval, index) => ({ approval, index }))
    .filter(
      ({ approval }) =>
        approval.scope === scope &&
        approval.subjectHash === subjectHash &&
        approval.consumed === false &&
        (!approval.nonce || approval.nonce === nonce) &&
        validateApproval(approval) === null &&
        Date.parse(approval.expiresAt) > Date.parse(ctx.nowIso)
    );
  const alreadyBound = candidates.find(
    ({ approval }) => approval.boundOperationId === operationId
  );
  if (alreadyBound !== undefined) {
    return { ok: true, task, reason: '同一操作へ束縛済みのため再束縛しません（冪等）' };
  }
  const unbound = candidates.find(
    ({ approval }) => approval.boundOperationId === undefined || approval.boundOperationId === null
  );
  if (unbound === undefined) {
    const boundToOther = candidates.some(
      ({ approval }) =>
        approval.boundOperationId !== undefined && approval.boundOperationId !== null
    );
    return {
      ok: false,
      task,
      reason: boundToOther
        ? '承認は別の操作へ束縛済みのため二重開始できません（fail closed）'
        : `承認範囲 ${scope} の有効な未束縛承認がありません（対象ハッシュ・期限・本人承認を確認）`
    };
  }
  if (Date.parse(ctx.nowIso) < Date.parse(unbound.approval.grantedAt)) {
    return { ok: false, task, reason: '束縛時刻が承認時刻より前です' };
  }
  const approvals = task.approvals.map((approval, index) =>
    index === unbound.index
      ? { ...approval, boundAt: ctx.nowIso, boundOperationId: operationId }
      : approval
  );
  return {
    ok: true,
    task: { ...task, approvals, updatedAt: ctx.nowIso },
    reason: `承認 ${scope} を操作 ${operationId} へ束縛しました`
  };
}

/**
 * 再開チェックポイントの更新（単調増加のみ）。
 * 現在値未満への巻き戻しは拒否し、同値は冪等に成功する。
 * 負数・小数は fail closed で拒否する。
 */
export function updateResumeCheckpoint(
  task: OriginTask,
  checkpoint: number,
  ctx: ActorContext,
  operationId?: string
): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const payload = `checkpoint:${checkpoint}`;
  const op = operationState(task, operationId, payload);
  if (op === 'replay') return { ok: true, task, reason: REPLAY_REASON };
  if (op === 'conflict') return { ok: false, task, reason: OPERATION_CONFLICT_REASON };
  const terminal = terminalGuard(task);
  if (terminal !== null) return { ok: false, task, reason: terminal };
  if (!Number.isInteger(checkpoint) || checkpoint < 0) {
    return { ok: false, task, reason: '再開チェックポイントは0以上の整数のみです（fail closed）' };
  }
  const current = task.resumeCheckpoint ?? 0;
  if (!Number.isInteger(current) || current < 0) {
    return { ok: false, task, reason: '現在の再開チェックポイントが不正です（fail closed）' };
  }
  if (checkpoint < current) {
    return {
      ok: false,
      task,
      reason: `再開チェックポイントは巻き戻せません（現在 ${current}、指定 ${checkpoint}）`
    };
  }
  if (checkpoint === current) {
    return {
      ok: true,
      task: markApplied(task, operationId, payload),
      reason: '再開チェックポイントは現在値と同じです（冪等）'
    };
  }
  return {
    ok: true,
    task: markApplied({ ...task, resumeCheckpoint: checkpoint, updatedAt: ctx.nowIso }, operationId, payload),
    reason: `再開チェックポイントを ${checkpoint} へ進めました`
  };
}

// --- 費用メーターの決定的遮断（$0絶対条件） ---

/**
 * 費用ゲート：予算は常に $0。見込みが1マイクロUSDでも超える、または
 * 費用が不明（null）なら実行開始を止める（無料条件不明は fail closed）。
 * 承認があってもこのゲートは緩まない（課金承認は別途本人の明示判断）。
 */
export function evaluateCostGate(
  estimatedCostMicroUsd: number | null,
  spentMicroUsd: number = 0,
  budgetMicroUsd: number = COST_BUDGET_MICRO_USD
): { ok: true; reason: string } | { ok: false; reason: string } {
  // 費用上限は絶対条件$0.00の定数0。非0予算を渡しても緩まない（全拒否）。
  if (budgetMicroUsd !== COST_BUDGET_MICRO_USD) {
    return { ok: false, reason: '費用上限は定数$0.00です。非0の予算は受け付けません（fail closed）' };
  }
  // 費用は全てマイクロUSD最小単位の整数のみ。小数は fail closed で止める。
  if (
    !Number.isSafeInteger(spentMicroUsd) ||
    !Number.isSafeInteger(budgetMicroUsd) ||
    spentMicroUsd < 0 ||
    budgetMicroUsd < 0
  ) {
    return { ok: false, reason: '費用メーターの値が不正なため止めます（マイクロUSD整数のみ、fail closed）' };
  }
  if (
    estimatedCostMicroUsd === null ||
    !Number.isSafeInteger(estimatedCostMicroUsd) ||
    estimatedCostMicroUsd < 0
  ) {
    return { ok: false, reason: '費用見込みが不明なため実行を開始しません（無料条件不明は fail closed）' };
  }
  if (spentMicroUsd + estimatedCostMicroUsd > budgetMicroUsd) {
    return {
      ok: false,
      reason:
        `費用$0超過見込みのため止めます（見込み ${estimatedCostMicroUsd} マイクロUSD、` +
        `使用済み ${spentMicroUsd}、予算 ${budgetMicroUsd}）`
    };
  }
  return { ok: true, reason: '費用見込みは$0以内です' };
}

// --- ハートビート／タイムアウト（無言失敗の可視化） ---

export function recordHeartbeat(task: OriginTask, ctx: ActorContext): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  const terminal = terminalGuard(task);
  if (terminal !== null) return { ok: false, task, reason: terminal };
  return {
    ok: true,
    task: { ...task, lastHeartbeatAt: ctx.nowIso, updatedAt: ctx.nowIso },
    reason: 'ハートビートを記録しました'
  };
}

export interface StallInfo {
  stalled: boolean;
  /** 最後に生存が確認できた時刻（ハートビート無しは更新時刻） */
  lastSeenAt: string;
  silentSec: number;
  reason: string;
}

/** 実行中・検証中タスクの無言失敗疑いを判定する（表示用、状態は変えない）。 */
export function detectStall(task: OriginTask, nowIso: string): StallInfo {
  const lastSeenAt = task.lastHeartbeatAt ?? task.updatedAt;
  if (task.status !== 'running' && task.status !== 'verifying') {
    return { stalled: false, lastSeenAt, silentSec: 0, reason: '実行中ではないため対象外です' };
  }
  if (!isValidIso(nowIso) || !isValidIso(lastSeenAt)) {
    return { stalled: true, lastSeenAt, silentSec: 0, reason: '時刻が読めないため無言失敗疑いとして扱います' };
  }
  const silentSec = Math.floor((Date.parse(nowIso) - Date.parse(lastSeenAt)) / 1000);
  if (silentSec < 0) {
    return {
      stalled: true,
      lastSeenAt,
      silentSec,
      reason: `時計の巻き戻りを検知しました（現在 ${nowIso} < 最終確認 ${lastSeenAt}）。無言失敗疑いとして扱います`
    };
  }
  if (silentSec > task.stallAfterSec) {
    return {
      stalled: true,
      lastSeenAt,
      silentSec,
      reason: `無言失敗疑い：${silentSec}秒ハートビートがありません（上限${task.stallAfterSec}秒、最終確認 ${lastSeenAt}）`
    };
  }
  return { stalled: false, lastSeenAt, silentSec, reason: 'ハートビートは正常です' };
}

/**
 * 無言失敗疑いタスクを blocked へ落として可視化する（所有権保持者のみ）。
 * 勝手に再実行はしない。再開は resumeTask で条件を確認してから。
 */
export function sweepStalls(
  tasks: OriginTask[],
  ctx: ActorContext
): { ok: boolean; tasks: OriginTask[]; stalledIds: string[]; reason: string } {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, tasks, stalledIds: [], reason: guard };
  const stalledIds: string[] = [];
  const next = tasks.map((task) => {
    const info = detectStall(task, ctx.nowIso);
    if (!info.stalled || !canTransition(task.status, 'blocked')) return task;
    stalledIds.push(task.id);
    return { ...task, status: 'blocked' as TaskStatus, blockedReason: info.reason, updatedAt: ctx.nowIso };
  });
  return {
    ok: true,
    tasks: next,
    stalledIds,
    reason:
      stalledIds.length === 0
        ? '無言失敗疑いはありません'
        : `無言失敗疑い ${stalledIds.length}件を停止として可視化しました: ${stalledIds.join(', ')}`
  };
}

// --- 再開可能性（途中停止からの再開） ---

/** どこから再開すべきかを台帳の記録から決定的に導く。 */
export function resumePoint(task: OriginTask): string {
  switch (task.status) {
    case 'intake':
      return '受付済み。レーン分割から再開する（依頼の再送は不要、requestIdで冪等）';
    case 'planned':
      return '計画済み。ファイル重複と費用ゲートを確認して実行開始から再開する';
    case 'running':
    case 'verifying':
      return '実行・検証の途中。ハートビートと証拠を確認し、済んだ操作は operationId で二重適用を避けて続きから再開する';
    case 'awaiting_approval':
      return '承認待ち。承認が記録されていれば承認済み範囲から、無ければ承認カード再提示から再開する';
    case 'approved':
      return '承認済み。承認対象ハッシュが変わっていないことを確認して実行から再開する';
    case 'blocked':
      return `停止中。停止理由（${task.blockedReason ?? '未記録'}）を解消してから再開する`;
    case 'done':
      return '完了済み。再開せず、必要なら新規タスクとして扱う';
    case 'cancelled':
      return '取消済み。再開せず、必要なら新規タスクとして扱う';
  }
}

/**
 * 停止タスクの再開。blocked から planned へ戻すのは、レーン計画あり・
 * ファイル重複なし・巡数上限未達・費用ゲート通過のときだけ。
 * done／cancelled は再開できない（新規タスクにする）。
 */
export function resumeTask(task: OriginTask, ctx: ActorContext): TransitionResult {
  const guard = writeGuard(ctx);
  if (guard !== null) return { ok: false, task, reason: guard };
  if (task.status === 'done' || task.status === 'cancelled') {
    return { ok: false, task, reason: `${task.status} は再開できません。新規タスクとして扱ってください` };
  }
  if (task.status !== 'blocked') {
    return { ok: true, task, reason: `再開点: ${resumePoint(task)}` };
  }
  if (task.lanes.length === 0) {
    if (!canTransition(task.status, 'intake')) {
      return { ok: false, task, reason: `遷移 ${task.status} → intake は許可されていません` };
    }
    return {
      ok: true,
      task: { ...task, status: 'intake', blockedReason: null, updatedAt: ctx.nowIso },
      reason: '計画前へ戻しました。レーン分割から再開してください'
    };
  }
  const conflicts = laneFileConflicts(task.lanes);
  if (conflicts.length > 0) {
    return { ok: false, task, reason: `ファイル重複が残っているため再開できません: ${conflicts.map((c) => c.file).join(', ')}` };
  }
  if (roundLimitReached(task)) {
    return { ok: false, task, reason: ROUND_LIMIT_REASON };
  }
  const cost = evaluateCostGate(task.estimatedCostMicroUsd);
  if (cost.ok === false) return { ok: false, task, reason: cost.reason };
  if (!canTransition(task.status, 'planned')) {
    return { ok: false, task, reason: `遷移 ${task.status} → planned は許可されていません` };
  }
  return {
    ok: true,
    task: { ...task, status: 'planned', blockedReason: null, updatedAt: ctx.nowIso },
    reason: '再開可能として計画済みへ戻しました'
  };
}

// --- 承認待ち表示（差分・費用・影響範囲・期限） ---

export interface ApprovalCard {
  taskId: string;
  kind: OriginTaskKind;
  scope: ApprovalScope;
  subjectHash: string;
  /** 差分要約（短文のみ、生差分・個人情報は入れない） */
  diffSummary: string;
  estimatedCostMicroUsd: number | null;
  /** 影響範囲（何が変わるか、短文のみ） */
  impactSummary: string;
  expiresAt: string;
  ownerOnly: boolean;
}

export function buildApprovalCard(
  task: OriginTask,
  input: {
    scope: ApprovalScope;
    subjectHash: string;
    diffSummary: string;
    impactSummary: string;
    expiresAt: string;
  }
): { ok: true; card: ApprovalCard } | { ok: false; reason: string } {
  if (!APPROVAL_SCOPES.includes(input.scope)) return { ok: false, reason: '承認範囲が不正です' };
  if (!input.subjectHash.trim() || !textIsClean(input.subjectHash)) {
    return { ok: false, reason: '承認対象ハッシュが不正です' };
  }
  for (const [label, text] of [
    ['差分要約', input.diffSummary],
    ['影響範囲', input.impactSummary]
  ] as const) {
    if (!text.trim() || text.length > 300 || !textIsClean(text)) {
      return { ok: false, reason: `${label}は300字以内・個人情報なしで表示します` };
    }
  }
  if (!isValidIso(input.expiresAt)) return { ok: false, reason: '承認期限が不正です' };
  return {
    ok: true,
    card: {
      taskId: task.id,
      kind: task.kind,
      scope: input.scope,
      subjectHash: input.subjectHash,
      diffSummary: input.diffSummary.trim(),
      estimatedCostMicroUsd: task.estimatedCostMicroUsd,
      impactSummary: input.impactSummary.trim(),
      expiresAt: input.expiresAt,
      ownerOnly: OWNER_ONLY_SCOPES.includes(input.scope)
    }
  };
}

/** 承認カードの表示行。費用が$0でない／不明なら、承認されても止まる旨を明示する。 */
export function formatApprovalCard(card: ApprovalCard): string[] {
  const cost = evaluateCostGate(card.estimatedCostMicroUsd);
  const costLine =
    card.estimatedCostMicroUsd === null
      ? '費用: 不明（無料条件不明のため、承認されても実行は止まります）'
      : card.estimatedCostMicroUsd === 0
        ? '費用: $0.00（見込み）'
        : `費用: 見込み ${card.estimatedCostMicroUsd} マイクロUSD（$0超過のため、承認されても費用ゲートで止まります）`;
  return [
    `承認が必要です: ${card.taskId}（${card.kind}／範囲 ${card.scope}${card.ownerOnly ? '／本人承認必須' : ''}）`,
    `差分: ${card.diffSummary}`,
    costLine,
    `影響範囲: ${card.impactSummary}`,
    `対象ハッシュ: ${card.subjectHash}（対象が変われば承認は無効）`,
    `期限: ${card.expiresAt}`,
    ...(cost.ok === false ? [`注意: ${cost.reason}`] : [])
  ];
}

/** 次アクションを種別×状態で決定的に導く（無言で止まらないための表示用）。 */
export function nextAction(task: OriginTask, nowIso?: string): string {
  if (nowIso !== undefined) {
    const stall = detectStall(task, nowIso);
    if (stall.stalled) return `${stall.reason}。生存確認し、再開点を確認する（${resumePoint(task)}）`;
  }
  switch (task.status) {
    case 'intake':
      return task.kind === 'plan-approval'
        ? '計画を本人へ提示し、承認カードを出す'
        : 'レーン分割と触るファイルの列挙を行う';
    case 'planned':
      return 'ファイル重複なし（タスク跨ぎ含む）を確認して実行を開始する';
    case 'running':
      switch (task.kind) {
        case 'agent-run':
          return 'エージェントrunの完了を待ち、結果と証拠を記録する';
        case 'pr-ci':
          return 'CI結果を能動的に確認し、緑/赤を証拠に記録する';
        case 'preview-publish':
          return 'Previewへ出し、本番と同じ検査で実測する';
        case 'external-delegation':
          return '外部の回答を回収し、実物と照合して採否を記録する';
        default:
          return '実行中のレーンを完了させ、検証へ進める';
      }
    case 'verifying':
      if (task.requiresExternalPass && !hasStage(task, 'INDEPENDENTLY-PASSED')) {
        return '本番再測定と外部検査を行い、合格証拠を記録する';
      }
      switch (task.kind) {
        case 'pr-ci':
          return 'CI結果とテスト証拠を記録し、マージ承認を本人へ出す';
        case 'preview-publish':
          return 'Preview実測の証拠を記録し、公開承認を本人へ出す';
        case 'production-remeasure':
          return '本番で同じ課題を再測定し、PRODUCTION-VERIFIED証拠を記録する';
        default:
          return 'テスト・本番再測定の証拠を記録して完了判定する';
      }
    case 'awaiting_approval':
      return `本人承認を待つ（範囲: ${task.requiredScopes.join(', ') || '未設定'}）。承認不要の作業は並行する`;
    case 'approved':
      return task.kind === 'preview-publish'
        ? '承認済みの対象だけを公開し、直後に本番再測定する'
        : '承認済みの範囲で実行し、結果を本番で再測定する';
    case 'blocked':
      return `停止理由を解消する: ${task.blockedReason ?? '理由未記録（要記録）'}`;
    case 'done':
      return '次回改善の候補として自己更新キューへ回す';
    case 'cancelled':
      return '取消済み。再開は新規タスクとして扱う';
  }
}

/**
 * 進捗報告（結論先行・短く具体的に）。
 * INDEPENDENTLY-PASSED 証拠なしに「合格」と書かない。
 * 所有権の保持者と期限も明示し、二重統括の有無が読める形にする。
 */
export function formatProgressReport(
  tasks: OriginTask[],
  claim: OwnershipClaim | null,
  nowIso: string
): string[] {
  const lines: string[] = [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const waiting = tasks.filter((t) => t.status === 'awaiting_approval');
  const blocked = tasks.filter((t) => t.status === 'blocked');
  const ownerLine =
    claim !== null && claimIsLive(claim, nowIso)
      ? `正本保持: ${claim.holder}（epoch ${claim.epoch}、期限 ${claim.expiresAt}）`
      : '正本保持: なし（所有権の取得が必要。取得までは読み取り専用）';
  lines.push(
    `ORIGIN統括台帳：全${tasks.length}件中 完了${done}件・承認待ち${waiting.length}件・停止${blocked.length}件／${ownerLine}`
  );
  for (const t of tasks) {
    const stages = [...new Set(t.evidence.map((e) => e.stage))].join('/') || '証拠なし';
    const pass = hasStage(t, 'INDEPENDENTLY-PASSED') ? '外部合格' : '合格ではありません';
    lines.push(`- [${t.status}/${t.kind}] ${t.goal}（証拠: ${stages}／${pass}）次: ${nextAction(t)}`);
  }
  if (waiting.length > 0) {
    lines.push(`承認が必要: ${waiting.map((t) => `${t.id}(${t.requiredScopes.join(',')})`).join('、')}`);
  }
  const stalled = tasks.filter((t) => detectStall(t, nowIso).stalled);
  if (stalled.length > 0) {
    lines.push(`無言失敗疑い: ${stalled.map((t) => t.id).join('、')}（ハートビート期限超過）`);
  }
  return lines;
}

/**
 * シャドウ評価：既定OFFでは何も変えず、「有効なら次に何をするか」だけ返す。
 * 所有権を持たない側（SOLA等）は常にこの形で並走し、一致率と致命件数を測る。
 */
export function evaluateShadow(
  tasks: OriginTask[],
  enabled: boolean = false
): { applied: boolean; wouldDo: string[] } {
  const wouldDo = tasks
    .filter((t) => t.status !== 'done' && t.status !== 'cancelled')
    .map((t) => `${t.id}: ${nextAction(t)}`);
  return { applied: enabled, wouldDo };
}

// --- 永続化（端末内保存用。呼び出し側が暗号化金庫へ入れる） ---

export interface SerializedOriginLedger {
  version: 2;
  claim: OwnershipClaim | null;
  tasks: Array<Record<string, unknown>>;
}

/**
 * 保持許可リスト射影：保存してよいのはID・列挙値・数値・時刻・ハッシュのみ。
 * 本文・自由記述（目標文・証拠要約・レーン役割／ファイル名・停止理由）は
 * 保存せずハッシュへ置き換える。許可リスト外フィールドは落とす。
 * 復元は射影からの再構成で、自由記述は戻らない（保持しない設計）。
 */
export function serializeLedger(
  tasks: OriginTask[],
  claim: OwnershipClaim | null
): string {
  const projected = tasks.map((t) => ({
    id: t.id,
    kind: t.kind,
    goalHash: subjectHashOf(t.goal),
    status: t.status,
    lanes: t.lanes.map((l) => ({
      id: l.id,
      status: l.status,
      fileHashes: l.files.map((f) => subjectHashOf(f))
    })),
    evidence: t.evidence.map((e) => ({
      stage: e.stage,
      summaryHash: subjectHashOf(e.summary),
      at: e.at
    })),
    approvals: t.approvals.map((a) => ({
      scope: a.scope,
      subjectHash: a.subjectHash,
      grantedBy: a.grantedBy,
      grantedAt: a.grantedAt,
      expiresAt: a.expiresAt,
      consumed: a.consumed,
      nonce: a.nonce ?? null,
      boundAt: a.boundAt ?? null,
      boundOperationId: a.boundOperationId ?? null
    })),
    requiredScopes: [...t.requiredScopes],
    requiresExternalPass: t.requiresExternalPass,
    testFixRounds: t.testFixRounds,
    sameDefectRounds: t.sameDefectRounds,
    blockedReasonHash: t.blockedReason === null ? null : subjectHashOf(t.blockedReason),
    resumeCheckpoint: t.resumeCheckpoint ?? 0,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    requestId: t.requestId,
    appliedOperationIds: [...t.appliedOperationIds],
    estimatedCostMicroUsd: t.estimatedCostMicroUsd,
    lastHeartbeatAt: t.lastHeartbeatAt,
    stallAfterSec: t.stallAfterSec
  }));
  return JSON.stringify({ version: 2, claim, tasks: projected } satisfies SerializedOriginLedger);
}

function isValidClaim(value: unknown): value is OwnershipClaim {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Partial<OwnershipClaim>;
  return (
    (c.holder === 'origin' || c.holder === 'sola') &&
    typeof c.epoch === 'number' &&
    Number.isSafeInteger(c.epoch) &&
    c.epoch >= 1 &&
    typeof c.claimedAt === 'string' &&
    isValidIso(c.claimedAt) &&
    typeof c.expiresAt === 'string' &&
    isValidIso(c.expiresAt)
  );
}

const HASH_PATTERN = /^h[0-9a-f]{16}$/;

/** 保持許可リスト射影の検証と再構成。自由記述はハッシュ表示へ置き換わる。 */
function restoreTask(value: unknown): OriginTask | null {
  if (typeof value !== 'object' || value === null) return null;
  const t = value as Record<string, unknown>;
  const lanesRaw = t.lanes;
  const evidenceRaw = t.evidence;
  const approvalsRaw = t.approvals;
  if (
    typeof t.id !== 'string' || !ID_PATTERN.test(t.id) ||
    typeof t.kind !== 'string' || !ORIGIN_TASK_KINDS.includes(t.kind as OriginTaskKind) ||
    typeof t.goalHash !== 'string' || !HASH_PATTERN.test(t.goalHash) ||
    typeof t.status !== 'string' || !TASK_STATUSES.includes(t.status as TaskStatus) ||
    !Array.isArray(lanesRaw) || !Array.isArray(evidenceRaw) || !Array.isArray(approvalsRaw) ||
    !Array.isArray(t.requiredScopes) ||
    typeof t.requiresExternalPass !== 'boolean' ||
    typeof t.testFixRounds !== 'number' || !Number.isInteger(t.testFixRounds) || t.testFixRounds < 0 ||
    typeof t.sameDefectRounds !== 'number' || !Number.isInteger(t.sameDefectRounds) || t.sameDefectRounds < 0 ||
    !(t.blockedReasonHash === null || (typeof t.blockedReasonHash === 'string' && HASH_PATTERN.test(t.blockedReasonHash))) ||
    typeof t.resumeCheckpoint !== 'number' || !Number.isInteger(t.resumeCheckpoint) || t.resumeCheckpoint < 0 ||
    typeof t.createdAt !== 'string' || !isValidIso(t.createdAt) ||
    typeof t.updatedAt !== 'string' || !isValidIso(t.updatedAt) ||
    typeof t.requestId !== 'string' || !ID_PATTERN.test(t.requestId) ||
    !Array.isArray(t.appliedOperationIds) ||
    !t.appliedOperationIds.every(
      (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}(\.h[0-9a-f]{16})?$/.test(id)
    ) ||
    !(t.estimatedCostMicroUsd === null ||
      (typeof t.estimatedCostMicroUsd === 'number' &&
        Number.isSafeInteger(t.estimatedCostMicroUsd) &&
        t.estimatedCostMicroUsd >= 0)) ||
    !(t.lastHeartbeatAt === null ||
      (typeof t.lastHeartbeatAt === 'string' && isValidIso(t.lastHeartbeatAt))) ||
    typeof t.stallAfterSec !== 'number' || !Number.isFinite(t.stallAfterSec) || !(t.stallAfterSec > 0)
  ) {
    return null;
  }
  for (const scope of t.requiredScopes as unknown[]) {
    if (!APPROVAL_SCOPES.includes(scope as ApprovalScope)) return null;
  }
  for (const scope of KIND_DEFAULT_SCOPES[t.kind as OriginTaskKind]) {
    if (!(t.requiredScopes as unknown[]).includes(scope)) return null;
  }
  const lanes: Lane[] = [];
  for (const raw of lanesRaw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const l = raw as Record<string, unknown>;
    if (
      typeof l.id !== 'string' || !ID_PATTERN.test(l.id) ||
      !['pending', 'running', 'done', 'blocked'].includes(l.status as string) ||
      !Array.isArray(l.fileHashes) || l.fileHashes.length === 0 ||
      !l.fileHashes.every((h) => typeof h === 'string' && HASH_PATTERN.test(h))
    ) return null;
    lanes.push({
      id: l.id,
      role: '(保持対象外)',
      files: (l.fileHashes as string[]).map((h) => `file:${h}`),
      status: l.status as Lane['status']
    });
  }
  const evidence: EvidenceRecord[] = [];
  for (const raw of evidenceRaw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const e = raw as Record<string, unknown>;
    if (
      typeof e.stage !== 'string' || !EVIDENCE_STAGES.includes(e.stage as EvidenceRecord['stage']) ||
      typeof e.summaryHash !== 'string' || !HASH_PATTERN.test(e.summaryHash) ||
      typeof e.at !== 'string' || !isValidIso(e.at)
    ) return null;
    evidence.push({
      stage: e.stage as EvidenceRecord['stage'],
      summary: `summary:${e.summaryHash}`,
      at: e.at
    });
  }
  const approvals: ApprovalRecord[] = [];
  for (const raw of approvalsRaw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const a = raw as unknown as ApprovalRecord;
    if (validateApproval(a) !== null) return null;
    approvals.push(a);
  }
  return {
    id: t.id,
    kind: t.kind as OriginTaskKind,
    goal: `goal:${t.goalHash}`,
    status: t.status as TaskStatus,
    lanes,
    evidence,
    approvals,
    requiredScopes: t.requiredScopes as ApprovalScope[],
    requiresExternalPass: t.requiresExternalPass,
    testFixRounds: t.testFixRounds,
    sameDefectRounds: t.sameDefectRounds,
    blockedReason: t.blockedReasonHash === null ? null : `reason:${t.blockedReasonHash as string}`,
    resumeCheckpoint: t.resumeCheckpoint,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    requestId: t.requestId,
    appliedOperationIds: t.appliedOperationIds as string[],
    estimatedCostMicroUsd: t.estimatedCostMicroUsd as number | null,
    lastHeartbeatAt: t.lastHeartbeatAt as string | null,
    stallAfterSec: t.stallAfterSec
  };
}

export type ParseResult =
  | { ok: true; claim: OwnershipClaim | null; tasks: OriginTask[] }
  | { ok: false; claim: null; tasks: OriginTask[]; reason: string };

/**
 * 検証付き復元（保持許可リスト射影のみ）。不正が1件でもあれば全体を
 * 拒否する（fail closed。部分復元で承認境界を落とさない）。
 */
export function parseLedger(json: string | null): ParseResult {
  if (!json) return { ok: true, claim: null, tasks: [] };
  let parsed: Partial<SerializedOriginLedger>;
  try {
    parsed = JSON.parse(json) as Partial<SerializedOriginLedger>;
  } catch {
    return { ok: false, claim: null, tasks: [], reason: '台帳データがJSONとして読めません' };
  }
  if (parsed.version !== 2 || !Array.isArray(parsed.tasks)) {
    return { ok: false, claim: null, tasks: [], reason: '台帳データの形式が不正です' };
  }
  if (parsed.claim !== null && parsed.claim !== undefined && !isValidClaim(parsed.claim)) {
    return { ok: false, claim: null, tasks: [], reason: '所有権データが不正です' };
  }
  const ids = new Set<string>();
  const tasks: OriginTask[] = [];
  for (const raw of parsed.tasks) {
    const task = restoreTask(raw);
    if (task === null) {
      return { ok: false, claim: null, tasks: [], reason: 'タスクデータが不正なため復元しません（fail closed）' };
    }
    if (ids.has(task.id)) {
      return { ok: false, claim: null, tasks: [], reason: `タスクIDが重複しています: ${task.id}` };
    }
    ids.add(task.id);
    tasks.push(task);
  }
  return { ok: true, claim: parsed.claim ?? null, tasks };
}

export { COST_BUDGET_MICRO_USD, OWNER_ONLY_SCOPES };

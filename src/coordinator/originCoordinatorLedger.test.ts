import { it as test } from 'vitest';
import assert from 'node:assert/strict';
import {
  advance,
  bindApproval,
  buildApprovalCard,
  canTransition,
  canonicalApprovalSubject,
  canonicalSubjectText,
  fencingTokenOf,
  canWriteLedger,
  claimOwnership,
  createTask,
  crossTaskFileConflicts,
  detectStall,
  evaluateCostGate,
  evaluateShadow,
  formatApprovalCard,
  formatProgressReport,
  intakeTask,
  nextAction,
  parseLedger,
  planLanes,
  recordApproval,
  recordEvidence,
  recordHeartbeat,
  recordRound,
  resolveOwnershipConflict,
  resumePoint,
  resumeTask,
  serializeLedger,
  subjectHashOf,
  subjectHashOfCanonical,
  sweepStalls,
  TRANSITION_TABLE,
  transferOwnership,
  updateResumeCheckpoint,
  type ActorContext,
  type Lane,
  type OriginTask,
  type OwnershipClaim
} from './originCoordinatorLedger.js';
import { isCoordinatorLedgerShadowEnabled } from './CoordinatorLedgerShadow.js';

const NOW = '2026-12-24T08:00:00+09:00';
const LATER = '2026-12-31T08:00:00+09:00';
const EXPIRED = '2026-12-24T07:00:00+09:00';

function originClaim(): OwnershipClaim {
  const r = claimOwnership(null, 'origin', NOW, LATER);
  if (r.ok === false) throw new Error(r.reason);
  return r.claim;
}

function ctx(over: Partial<ActorContext> = {}): ActorContext {
  return { actor: 'origin', claim: originClaim(), nowIso: NOW, ...over };
}

function makeTask(
  over: Partial<Parameters<typeof createTask>[0]> = {},
  c: ActorContext = ctx()
): OriginTask {
  const r = createTask(
    { id: 'task-1', kind: 'agent-run', goal: 'エージェントrunを検証する', ...over },
    c
  );
  if (r.ok === false) throw new Error(r.reason);
  return r.task;
}

const lane = (id: string, files: string[]): Lane => ({
  id,
  role: '実装',
  files,
  status: 'pending'
});

function toVerifying(t: OriginTask, c: ActorContext = ctx()): OriginTask {
  t = planLanes(t, [lane('lane-a', ['src/a.ts'])], c).task;
  t = advance(t, 'running', c).task;
  t = advance(t, 'verifying', c).task;
  return t;
}

// --- 所有権・二重統括防止（①単一書き込み者） ---

test('所有権：未保持から取得でき、他方は保持中に取得できない', () => {
  const claim = originClaim();
  assert.equal(claim.holder, 'origin');
  assert.equal(claim.epoch, 1);
  const solaTry = claimOwnership(claim, 'sola', NOW, LATER);
  assert.equal(solaTry.ok, false);
  assert.match(solaTry.reason, /二重統括/);
  assert.equal(canWriteLedger(claim, 'origin', NOW), true);
  assert.equal(canWriteLedger(claim, 'sola', NOW), false);
});

test('所有権：期限切れなら他方が取得でき epoch が進む', () => {
  const old: OwnershipClaim = { holder: 'origin', epoch: 3, claimedAt: EXPIRED, expiresAt: EXPIRED };
  const r = claimOwnership(old, 'sola', NOW, LATER);
  if (r.ok === false) throw new Error(r.reason);
  assert.equal(r.claim.holder, 'sola');
  assert.equal(r.claim.epoch, 4);
});

test('所有権：競合（両方期限内・holder相違）は両方停止（fail closed）', () => {
  const a: OwnershipClaim = { holder: 'origin', epoch: 2, claimedAt: NOW, expiresAt: LATER };
  const b: OwnershipClaim = { holder: 'sola', epoch: 2, claimedAt: NOW, expiresAt: LATER };
  const r = resolveOwnershipConflict(a, b, NOW);
  assert.equal(r.ok, false);
  assert.equal(r.claim, null);
  assert.match(r.reason, /両方停止/);
  const bExpired: OwnershipClaim = { ...b, expiresAt: EXPIRED };
  const r2 = resolveOwnershipConflict(a, bExpired, NOW);
  assert.equal(r2.ok, true);
});

test('所有権：移転は本人承認（permission・対象束縛）必須', () => {
  const claim = originClaim();
  const hash = subjectHashOf('transfer:origin->sola:1');
  const byCoordinator = transferOwnership(
    claim,
    'sola',
    { scope: 'permission', subjectHash: hash, grantedBy: 'coordinator', grantedAt: NOW, expiresAt: LATER, consumed: false },
    NOW,
    LATER
  );
  assert.equal(byCoordinator.ok, false);
  const wrongHash = transferOwnership(
    claim,
    'sola',
    { scope: 'permission', subjectHash: subjectHashOf('other'), grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    NOW,
    LATER
  );
  assert.equal(wrongHash.ok, false);
  const good = transferOwnership(
    claim,
    'sola',
    { scope: 'permission', subjectHash: hash, grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    NOW,
    LATER,
    'nonce-test-1'
  );
  if (good.ok === false) throw new Error(good.reason);
  assert.equal(good.claim.holder, 'sola');
  assert.equal(good.claim.epoch, 2);
});

test('二重統括防止：保持者でない側はタスクを作成・遷移できない', () => {
  const solaCtx = ctx({ actor: 'sola' });
  const created = createTask({ id: 'task-x', kind: 'agent-run', goal: 'x' }, solaCtx);
  assert.equal(created.ok, false);
  const t = makeTask();
  assert.equal(advance(t, 'planned', solaCtx).ok, false);
  assert.equal(planLanes(t, [lane('lane-a', ['src/a.ts'])], solaCtx).ok, false);
});

// --- 作成・種別・承認境界 ---

test('作成：個人情報様・認証情報様の目標は fail closed で拒否', () => {
  assert.equal(
    createTask({ id: 'task-x', kind: 'agent-run', goal: '連絡先 test@example.com へ送る' }, ctx()).ok,
    false
  );
  assert.equal(
    createTask({ id: 'task-x', kind: 'agent-run', goal: 'token=abc を使う' }, ctx()).ok,
    false
  );
});

test('作成：種別既定の本人必須範囲は外せない（pr-ci→merge、preview-publish→publish）', () => {
  const pr = makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す', requiredScopes: [] });
  assert.deepEqual(pr.requiredScopes, ['merge']);
  const pub = makeTask({ id: 'task-pub', kind: 'preview-publish', goal: '公開する' });
  assert.deepEqual(pub.requiredScopes, ['publish']);
  const ext = makeTask({ id: 'task-ext', kind: 'external-delegation', goal: '外部へ委任する' });
  assert.deepEqual(ext.requiredScopes, ['external-send']);
});

test('承認：マージ・公開・計画・外部送信は本人承認必須、統括承認では代替不可', () => {
  const t = makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' });
  for (const scope of ['merge', 'publish', 'plan', 'external-send', 'billing', 'permission'] as const) {
    const bad = recordApproval(
      t,
      { scope, subjectHash: subjectHashOf('c'), grantedBy: 'coordinator', grantedAt: NOW, expiresAt: LATER, consumed: false },
      ctx()
    );
    assert.equal(bad.ok, false, scope);
  }
  const good = recordApproval(
    t,
    { scope: 'merge', subjectHash: subjectHashOf('c'), grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    ctx()
  );
  assert.equal(good.ok, true);
});

// --- ファイル非重複ゲート ---

test('計画：タスク内ファイル重複は blocked', () => {
  const t = makeTask();
  const r = planLanes(t, [lane('lane-a', ['src/App.tsx']), lane('lane-b', ['src/App.tsx'])], ctx());
  assert.equal(r.ok, false);
  assert.equal(r.task.status, 'intake'); // 拒否時は台帳不変
  assert.deepEqual(r.task, t);
});

test('開始：並行タスク跨ぎのファイル重複でも開始できない', () => {
  const c = ctx();
  let a = makeTask({ id: 'task-a', goal: 'A' }, c);
  a = planLanes(a, [lane('lane-a', ['src/shared.ts'])], c).task;
  a = advance(a, 'running', c).task;
  let b = makeTask({ id: 'task-b', goal: 'B' }, c);
  b = planLanes(b, [lane('lane-b', ['src/shared.ts'])], c).task;
  assert.equal(crossTaskFileConflicts([a, b]).length, 1);
  const r = advance(b, 'running', c, { otherTasks: [a] });
  assert.equal(r.ok, false);
  assert.equal(r.task.status, 'planned'); // 拒否時は台帳不変
  assert.deepEqual(r.task, b);
  assert.match(r.reason, /並行タスク/);
});

// --- 完了証拠・外部合格・承認束縛 ---

test('完了：実行証拠なしでは done にできない', () => {
  const c = ctx();
  const t = toVerifying(makeTask({ kind: 'production-remeasure', goal: '再測定する' }), c);
  const r = advance(t, 'done', c);
  assert.equal(r.ok, false);
  assert.match(r.reason, /実行証拠/);
});

test('完了：本番再測定・公開は PRODUCTION-VERIFIED 必須（Preview結果で代替不可）', () => {
  const c = ctx();
  let t = toVerifying(makeTask({ kind: 'production-remeasure', goal: '再測定する' }), c);
  t = recordEvidence(t, { stage: 'EXECUTED', summary: 'Previewで確認', at: NOW }, c).task;
  assert.equal(advance(t, 'done', c).ok, false);
  t = recordEvidence(t, { stage: 'PRODUCTION-VERIFIED', summary: '本番再測定8/8', at: NOW }, c).task;
  assert.equal(advance(t, 'done', c).ok, true);
});

test('完了：PR/CIはテスト証拠＋マージ本人承認（対象束縛）必須、承認は消費される', () => {
  const c = ctx();
  let t = toVerifying(makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' }), c);
  t = recordEvidence(t, { stage: 'EXECUTED', summary: 'CI実行', at: NOW }, c).task;
  assert.equal(advance(t, 'done', c, { subjectHash: subjectHashOf('pr-v1') }).ok, false);
  t = recordEvidence(t, { stage: 'TEST-COVERED', summary: 'CI全緑14件', at: NOW }, c).task;
  t = recordApproval(
    t,
    { scope: 'merge', subjectHash: subjectHashOf('pr-v1'), grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    c
  ).task;
  const changed = advance(t, 'done', c, { subjectHash: subjectHashOf('pr-v2'), approvalNonce: 'nonce-test-1' });
  assert.equal(changed.ok, false);
  assert.equal(changed.task.status, 'verifying'); // 拒否時は台帳不変
  const same = advance(t, 'done', c, { subjectHash: subjectHashOf('pr-v1'), approvalNonce: 'nonce-test-1' });
  assert.equal(same.ok, true);
  assert.equal(same.task.approvals[0].consumed, true);
});

test('完了：外部合格必須タスクは INDEPENDENTLY-PASSED なしで完了と言えない', () => {
  const c = ctx();
  let t = toVerifying(
    makeTask({ kind: 'production-remeasure', goal: '再測定する', requiresExternalPass: true }),
    c
  );
  t = recordEvidence(t, { stage: 'PRODUCTION-VERIFIED', summary: '本番再測定8/8', at: NOW }, c).task;
  assert.equal(advance(t, 'done', c).ok, false);
  t = recordEvidence(t, { stage: 'INDEPENDENTLY-PASSED', summary: '外部全軸9.0以上', at: NOW }, c).task;
  assert.equal(advance(t, 'done', c).ok, true);
});

test('承認：期限切れ承認は無効', () => {
  const c = ctx();
  let t = toVerifying(makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' }), c);
  t = recordEvidence(t, { stage: 'TEST-COVERED', summary: 'CI全緑', at: NOW }, c).task;
  t = recordApproval(
    t,
    {
      scope: 'merge',
      subjectHash: subjectHashOf('pr'),
      grantedBy: 'owner',
      nonce: 'nonce-test-1',
      grantedAt: '2026-12-01T08:00:00+09:00',
      expiresAt: '2026-12-08T08:00:00+09:00',
      consumed: false
    },
    c
  ).task;
  assert.equal(advance(t, 'done', c, { subjectHash: subjectHashOf('pr') }).ok, false);
});

// --- 巡数上限 ---

test('巡数上限：テスト修正3巡・同欠陥2巡で再実行を止め方法転換へ', () => {
  const c = ctx();
  let t = toVerifying(makeTask(), c);
  for (let i = 0; i < 3; i++) t = recordRound(t, 'test-fix', c, `op-fix-${i}`).task;
  const r = advance(t, 'running', c);
  assert.equal(r.ok, false);
  assert.equal(r.task.status, 'verifying'); // 拒否時は台帳不変
  assert.match(r.reason, /方法転換/);

  let t2 = toVerifying(makeTask({ id: 'task-2', goal: '別件' }), c);
  t2 = recordRound(t2, 'same-defect', c, 'op-d1').task;
  t2 = recordRound(t2, 'same-defect', c, 'op-d2').task;
  assert.equal(advance(t2, 'running', c).ok, false);
  const reset = recordRound(t2, 'converged', c, 'op-c1').task;
  assert.equal(reset.sameDefectRounds, 0);
});

// --- 冪等性・再開可能性（②） ---

test('冪等：同じ requestId の再送は二重受付せず、内容違いは競合拒否', () => {
  const c = ctx();
  const first = intakeTask([], { id: 'task-1', kind: 'agent-run', goal: '検証する', requestId: 'req-1' }, c);
  if (first.ok === false) throw new Error(first.reason);
  const replay = intakeTask(
    [first.task],
    { id: 'task-1', kind: 'agent-run', goal: '検証する', requestId: 'req-1' },
    c
  );
  if (replay.ok === false) throw new Error(replay.reason);
  assert.equal(replay.replayed, true);
  const conflict = intakeTask(
    [first.task],
    { id: 'task-9', kind: 'pr-ci', goal: '別の依頼', requestId: 'req-1' },
    c
  );
  assert.equal(conflict.ok, false);
});

test('冪等：同じ operationId の遷移・巡数記録は二重適用しない', () => {
  const c = ctx();
  let t = makeTask();
  t = planLanes(t, [lane('lane-a', ['src/a.ts'])], c, 'op-plan').task;
  const replayPlan = planLanes(t, [lane('lane-a', ['src/a.ts'])], c, 'op-plan');
  assert.equal(replayPlan.ok, true);
  assert.match(replayPlan.reason, /冪等/);
  t = advance(t, 'running', c, { operationId: 'op-run' }).task;
  const replayRun = advance(t, 'running', c, { operationId: 'op-run' });
  assert.equal(replayRun.ok, true);
  assert.equal(replayRun.task.status, 'running');
  t = recordRound(t, 'test-fix', c, 'op-round').task;
  const replayRound = recordRound(t, 'test-fix', c, 'op-round');
  assert.equal(replayRound.task.testFixRounds, 1);
});

test('冪等：同一承認・同一証拠の二重記録を防止する', () => {
  const c = ctx();
  let t = makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' });
  const approval = {
    scope: 'merge' as const,
    subjectHash: subjectHashOf('pr'),
    grantedBy: 'owner' as const,
    nonce: 'nonce-test-1',
    grantedAt: NOW,
    expiresAt: LATER,
    consumed: false
  };
  t = recordApproval(t, approval, c).task;
  const again = recordApproval(t, approval, c);
  assert.equal(again.ok, true);
  assert.equal(again.task.approvals.length, 1);
  t = recordEvidence(t, { stage: 'EXECUTED', summary: 'CI実行', at: NOW }, c).task;
  const evAgain = recordEvidence(t, { stage: 'EXECUTED', summary: 'CI実行', at: NOW }, c);
  assert.equal(evAgain.task.evidence.length, 1);
});

test('再開：blocked は条件を満たせば planned へ戻り、done は再開できない', () => {
  const c = ctx();
  let t = makeTask();
  const conflict = planLanes(t, [lane('lane-a', ['src/App.tsx']), lane('lane-b', ['src/App.tsx'])], c);
  assert.equal(conflict.ok, false);
  assert.deepEqual(conflict.task, t); // 拒否時は台帳不変
  t = { ...t, lanes: [lane('lane-a', ['src/App.tsx']), lane('lane-b', ['src/App.tsx'])], status: 'blocked' as const };
  assert.equal(resumeTask(t, c).ok, false); // 重複が残っている
  t = planLanes(t, [lane('lane-a', ['src/a.ts']), lane('lane-b', ['src/b.ts'])], c).task;
  assert.equal(t.status, 'planned');
  const doneTask = { ...t, status: 'done' as const };
  assert.equal(resumeTask(doneTask, c).ok, false);
  assert.match(resumePoint(doneTask), /新規タスク/);
  assert.match(resumePoint(makeTask()), /レーン分割/);
});

// --- 費用メーター決定的遮断（③） ---

test('費用：$0超過見込み・費用不明は遮断、$0確定のみ通過', () => {
  assert.equal(evaluateCostGate(0).ok, true);
  assert.equal(evaluateCostGate(1).ok, false);
  assert.equal(evaluateCostGate(null).ok, false);
  assert.equal(evaluateCostGate(Number.NaN).ok, false);
  assert.equal(evaluateCostGate(0, 1, 0).ok, false);
});

test('費用：見込み>0／不明のタスクは実行開始を拒否し台帳不変', () => {
  const c = ctx();
  let paid = makeTask({ id: 'task-paid', goal: '有料見込み', estimatedCostMicroUsd: 100 }, c);
  paid = planLanes(paid, [lane('lane-a', ['src/a.ts'])], c).task;
  const r = advance(paid, 'running', c);
  assert.equal(r.ok, false);
  assert.equal(r.task.status, 'planned');
  assert.deepEqual(r.task, paid);
  assert.match(r.reason, /費用\$0超過/);

  let unknown = makeTask({ id: 'task-unk', goal: '費用不明', estimatedCostMicroUsd: null }, c);
  unknown = planLanes(unknown, [lane('lane-a', ['src/a.ts'])], c).task;
  assert.equal(advance(unknown, 'running', c).ok, false);
});

// --- ハートビート／無言失敗（④） ---

test('ハートビート：期限超過で無言失敗疑いを検知し、sweep で blocked 化する', () => {
  const c = ctx();
  let t = makeTask({ stallAfterSec: 60 });
  t = planLanes(t, [lane('lane-a', ['src/a.ts'])], c).task;
  t = advance(t, 'running', c).task;
  assert.equal(t.lastHeartbeatAt, NOW);
  assert.equal(detectStall(t, '2026-12-24T08:00:30+09:00').stalled, false);
  const later = '2026-12-24T08:05:00+09:00';
  const info = detectStall(t, later);
  assert.equal(info.stalled, true);
  assert.match(info.reason, /無言失敗疑い/);
  assert.match(nextAction(t, later), /無言失敗疑い/);
  const swept = sweepStalls([t], ctx({ nowIso: later }));
  assert.equal(swept.ok, true);
  assert.deepEqual(swept.stalledIds, ['task-1']);
  assert.equal(swept.tasks[0].status, 'blocked');
  // ハートビート更新で疑いは解ける
  const alive = recordHeartbeat(t, ctx({ nowIso: later })).task;
  assert.equal(detectStall(alive, later).stalled, false);
});

// --- 承認カード（⑤） ---

test('承認カード：差分・費用・影響範囲・期限・対象ハッシュを表示する', () => {
  const t = makeTask({ id: 'task-pub', kind: 'preview-publish', goal: '公開する' });
  const built = buildApprovalCard(t, {
    scope: 'publish',
    subjectHash: subjectHashOf('candidate'),
    diffSummary: '台帳モジュール追加（新規2ファイル）',
    impactSummary: '本番トップの表示は変わらず、限定URLのみ',
    expiresAt: LATER
  });
  if (built.ok === false) throw new Error(built.reason);
  const lines = formatApprovalCard(built.card);
  assert.ok(lines.some((l) => l.includes('差分:')));
  assert.ok(lines.some((l) => l.includes('費用: $0.00')));
  assert.ok(lines.some((l) => l.includes('影響範囲:')));
  assert.ok(lines.some((l) => l.includes('期限:')));
  assert.ok(lines.some((l) => l.includes('本人承認必須')));
});

test('承認カード：費用>0なら承認されても止まる旨を表示し、個人情報入りは拒否', () => {
  const t = makeTask({ id: 'task-paid', goal: '有料見込み', estimatedCostMicroUsd: 500 });
  const built = buildApprovalCard(t, {
    scope: 'billing',
    subjectHash: subjectHashOf('c'),
    diffSummary: '差分なし',
    impactSummary: '課金が発生する',
    expiresAt: LATER
  });
  if (built.ok === false) throw new Error(built.reason);
  assert.ok(formatApprovalCard(built.card).some((l) => l.includes('費用ゲートで止まります')));
  const poisoned = buildApprovalCard(t, {
    scope: 'billing',
    subjectHash: subjectHashOf('c'),
    diffSummary: '連絡先 test@example.com',
    impactSummary: '影響なし',
    expiresAt: LATER
  });
  assert.equal(poisoned.ok, false);
});

// --- 報告・シャドウ・永続化 ---

test('報告：外部合格証拠なしに「合格」と書かず、正本保持と無言失敗疑いを示す', () => {
  const c = ctx();
  let t = makeTask({ stallAfterSec: 60 });
  t = planLanes(t, [lane('lane-a', ['src/a.ts'])], c).task;
  t = advance(t, 'running', c).task;
  t = recordEvidence(t, { stage: 'TEST-COVERED', summary: '単体テスト通過', at: NOW }, c).task;
  const lines = formatProgressReport([t], originClaim(), '2026-12-24T08:05:00+09:00');
  assert.ok(lines.some((l) => l.includes('合格ではありません')));
  assert.ok(!lines.some((l) => /外部合格）/.test(l)));
  assert.ok(lines.some((l) => l.includes('正本保持: origin')));
  assert.ok(lines.some((l) => l.includes('無言失敗疑い')));
});

test('次アクション：種別ごとに具体的な次手を示す', () => {
  const pr = { ...makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PR' }), status: 'verifying' as const };
  assert.match(nextAction(pr), /マージ承認/);
  const pub = {
    ...makeTask({ id: 'task-pub', kind: 'preview-publish', goal: '公開' }),
    status: 'awaiting_approval' as const
  };
  assert.match(nextAction(pub), /本人承認を待つ/);
  assert.match(nextAction(pub), /並行/);
});

test('シャドウ：既定OFFでは applied=false で wouldDo のみ返す', () => {
  const t = makeTask();
  const off = evaluateShadow([t]);
  assert.equal(off.applied, false);
  assert.equal(off.wouldDo.length, 1);
  assert.equal(evaluateShadow([t], true).applied, true);
});

test('永続化：所有権ごと往復でき、不正・個人情報・必須範囲欠落は全体拒否', () => {
  const t = makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' });
  const back = parseLedger(serializeLedger([t], originClaim()));
  if (back.ok === false) throw new Error(back.reason);
  assert.equal(back.tasks[0].id, 'task-pr');
  assert.equal(back.claim?.holder, 'origin');
  assert.equal(parseLedger('not-json').ok, false);
  assert.equal(parseLedger(null).ok, true);
  const poisoned = JSON.stringify({
    version: 1,
    claim: null,
    tasks: [{ ...t, goal: 'mail test@example.com' }]
  });
  assert.equal(parseLedger(poisoned).ok, false);
  const missingScope = JSON.stringify({
    version: 1,
    claim: null,
    tasks: [{ ...t, requiredScopes: [] }]
  });
  assert.equal(parseLedger(missingScope).ok, false);
});

test('証拠：個人情報様の要約は記録しない', () => {
  const t = makeTask();
  const r = recordEvidence(
    t,
    { stage: 'EXECUTED', summary: '電話 090-1234-5678 で確認', at: NOW },
    ctx()
  );
  assert.equal(r.ok, false);
});

// --- 外部検査指摘の敵対的テスト（2026-12-24） ---

test('敵対：ゾンビ書き込み拒否（旧epoch＋currentClaim新epoch、自身の期限内でも）', () => {
  const oldClaim: OwnershipClaim = { holder: 'origin', epoch: 1, claimedAt: NOW, expiresAt: LATER };
  const newClaim: OwnershipClaim = { holder: 'origin', epoch: 2, claimedAt: NOW, expiresAt: LATER };
  assert.equal(fencingTokenOf(newClaim), 'origin:2');
  const zombie = ctx({ claim: oldClaim, currentClaim: newClaim });
  // 旧リース自体は期限内だが、現在の正本と epoch が違うため書けない。
  assert.equal(createTask({ id: 'task-z', kind: 'agent-run', goal: 'zombie' }, zombie).ok, false);
  const t = makeTask();
  assert.equal(advance(t, 'planned', zombie).ok, false);
  assert.equal(planLanes(t, [lane('lane-a', ['src/a.ts'])], zombie).ok, false);
  assert.equal(recordHeartbeat(t, zombie).ok, false);
  // 現在の正本と一致する主張は書ける。
  const current = ctx({ claim: newClaim, currentClaim: newClaim });
  assert.equal(createTask({ id: 'task-ok', kind: 'agent-run', goal: 'current' }, current).ok, true);
  // currentClaim が null（正本なし）指定でも主張だけでは書けない。
  assert.equal(
    createTask({ id: 'task-z2', kind: 'agent-run', goal: 'zombie' }, ctx({ claim: oldClaim, currentClaim: null })).ok,
    false
  );
});

test('敵対：承認二重開始拒否（bind後、別operationIdのbind／doneは不可、同一は冪等）', () => {
  const c = ctx();
  let t = toVerifying(makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' }), c);
  t = recordEvidence(t, { stage: 'EXECUTED', summary: 'CI実行', at: NOW }, c).task;
  t = recordEvidence(t, { stage: 'TEST-COVERED', summary: 'CI全緑', at: NOW }, c).task;
  const hash = subjectHashOf('pr-v1');
  t = recordApproval(
    t,
    { scope: 'merge', subjectHash: hash, grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    c
  ).task;
  const bound = bindApproval(t, 'merge', hash, 'op-merge-a', c, 'nonce-test-1');
  assert.equal(bound.ok, true);
  t = bound.task;
  assert.equal(t.approvals[0].boundOperationId, 'op-merge-a');
  assert.equal(t.approvals[0].boundAt, NOW);
  // 同一 operationId の再束縛は冪等。
  assert.equal(bindApproval(t, 'merge', hash, 'op-merge-a', c, 'nonce-test-1').ok, true);
  // 別 operationId の束縛（＝二重開始）は拒否。
  assert.equal(bindApproval(t, 'merge', hash, 'op-merge-b', c, 'nonce-test-1').ok, false);
  // 別 operationId の done も、操作未指定の done も承認を満たせない。
  assert.equal(advance(t, 'done', c, { subjectHash: hash, operationId: 'op-merge-b', approvalNonce: 'nonce-test-1' }).ok, false);
  assert.equal(advance(t, 'done', c, { subjectHash: hash, approvalNonce: 'nonce-test-1' }).ok, false);
  // 束縛先の操作だけが完了でき、承認は消費される。
  const done = advance(t, 'done', c, { subjectHash: hash, operationId: 'op-merge-a', approvalNonce: 'nonce-test-1' });
  assert.equal(done.ok, true);
  assert.equal(done.task.approvals[0].consumed, true);
});

test('敵対：束縛情報が不完全な承認記録は拒否（片方だけ・不正時刻・ID形式）', () => {
  const t = makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' });
  const baseApproval = {
    scope: 'merge' as const,
    subjectHash: subjectHashOf('pr'),
    grantedBy: 'owner' as const,
    nonce: 'nonce-test-1',
    grantedAt: NOW,
    expiresAt: LATER,
    consumed: false
  };
  assert.equal(recordApproval(t, { ...baseApproval, boundAt: NOW }, ctx()).ok, false);
  assert.equal(recordApproval(t, { ...baseApproval, boundOperationId: 'op-1' }, ctx()).ok, false);
  assert.equal(
    recordApproval(t, { ...baseApproval, boundAt: 'not-a-date', boundOperationId: 'op-1' }, ctx()).ok,
    false
  );
  assert.equal(
    recordApproval(t, { ...baseApproval, boundAt: NOW, boundOperationId: 'bad id!' }, ctx()).ok,
    false
  );
  assert.equal(
    recordApproval(t, { ...baseApproval, boundAt: NOW, boundOperationId: 'op-1' }, ctx()).ok,
    true
  );
});

test('敵対：delete／lease-reclaim／self-update-apply は本人必須（統括承認は無効・done不可）', () => {
  const c = ctx();
  let t = toVerifying(
    makeTask({ id: 'task-del', kind: 'production-remeasure', goal: '削除する', requiredScopes: ['delete'] }),
    c
  );
  for (const scope of ['delete', 'lease-reclaim', 'self-update-apply'] as const) {
    const bad = recordApproval(
      t,
      { scope, subjectHash: subjectHashOf('target'), grantedBy: 'coordinator', grantedAt: NOW, expiresAt: LATER, consumed: false },
      c
    );
    assert.equal(bad.ok, false, scope);
  }
  t = recordEvidence(t, { stage: 'PRODUCTION-VERIFIED', summary: '本番確認', at: NOW }, c).task;
  // 統括承認を直接埋め込んだ改竄データでも done にはできない。
  const forged: OriginTask = {
    ...t,
    approvals: [
      {
        scope: 'delete',
        subjectHash: subjectHashOf('target'),
        grantedBy: 'coordinator',
        grantedAt: NOW,
        expiresAt: LATER,
        consumed: false
      }
    ]
  };
  assert.equal(advance(forged, 'done', c, { subjectHash: subjectHashOf('target') }).ok, false);
  const ownerApproved = recordApproval(
    t,
    { scope: 'delete', subjectHash: subjectHashOf('target'), grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    c
  ).task;
  assert.equal(advance(ownerApproved, 'done', c, { subjectHash: subjectHashOf('target'), approvalNonce: 'nonce-test-1' }).ok, true);
});

test('敵対：resumeCheckpoint は単調増加のみ（巻き戻し・負・小数拒否、同値は冪等）', () => {
  const c = ctx();
  let t = makeTask();
  assert.equal(t.resumeCheckpoint, 0);
  t = updateResumeCheckpoint(t, 5, c, 'op-cp-5').task;
  assert.equal(t.resumeCheckpoint, 5);
  assert.equal(updateResumeCheckpoint(t, 3, c).ok, false);
  assert.equal(updateResumeCheckpoint(t, 5, c).ok, true);
  assert.equal(updateResumeCheckpoint(t, -1, c).ok, false);
  assert.equal(updateResumeCheckpoint(t, 5.5, c).ok, false);
  assert.equal(updateResumeCheckpoint(t, Number.NaN, c).ok, false);
  // 復元データの負・非整数チェックポイントも全体拒否。
  for (const bad of [-1, 1.5]) {
    const poisoned = JSON.stringify({ version: 1, claim: null, tasks: [{ ...t, resumeCheckpoint: bad }] });
    assert.equal(parseLedger(poisoned).ok, false, String(bad));
  }
  const back = parseLedger(serializeLedger([t], originClaim()));
  if (back.ok === false) throw new Error(back.reason);
  assert.equal(back.tasks[0].resumeCheckpoint, 5);
});

test('敵対：費用はマイクロUSD整数のみ（小数は作成・ゲートとも fail closed）', () => {
  assert.equal(createTask({ id: 'task-f', kind: 'agent-run', goal: 'x', estimatedCostMicroUsd: 0.5 }, ctx()).ok, false);
  assert.equal(createTask({ id: 'task-f', kind: 'agent-run', goal: 'x', estimatedCostMicroUsd: -1 }, ctx()).ok, false);
  assert.equal(evaluateCostGate(0.5).ok, false);
  assert.equal(evaluateCostGate(0, 0.5, 0).ok, false);
  assert.equal(evaluateCostGate(0, 0, 0.5).ok, false);
  assert.equal(evaluateCostGate(-1).ok, false);
  assert.equal(evaluateCostGate(0, 0, 0).ok, true);
});

test('敵対：承認ハッシュ正規化（CRLF・末尾空白・末尾改行で同一、内容違いで相違）', () => {
  const lf = 'line1\nline2\n';
  const crlf = 'line1  \r\nline2\t\r\n\r\n';
  const noTrailing = 'line1\nline2';
  assert.equal(canonicalSubjectText(crlf), lf);
  assert.equal(subjectHashOfCanonical(crlf), subjectHashOfCanonical(lf));
  assert.equal(subjectHashOfCanonical(noTrailing), subjectHashOfCanonical(lf));
  assert.notEqual(subjectHashOfCanonical('line1\nline3\n'), subjectHashOfCanonical(lf));
  assert.notEqual(subjectHashOfCanonical('line1\n line2\n'), subjectHashOfCanonical(lf));
  // レコードはキー順の差異で同一、値の差異で相違。
  const a = canonicalApprovalSubject({ scope: 'merge', target: 'pr-1' });
  const b = canonicalApprovalSubject({ target: 'pr-1', scope: 'merge' });
  assert.equal(a, b);
  assert.notEqual(canonicalApprovalSubject({ scope: 'merge', target: 'pr-2' }), a);
});

test('敵対：遷移表は凍結され、canTransition が表どおりに判定する', () => {
  assert.equal(Object.isFrozen(TRANSITION_TABLE), true);
  assert.equal(Object.isFrozen(TRANSITION_TABLE.running), true);
  assert.equal(canTransition('running', 'verifying'), true);
  assert.equal(canTransition('running', 'done'), false);
  assert.equal(canTransition('done', 'running'), false);
  assert.equal(canTransition('intake', 'done'), false);
});

test('敵対：シャドウは coordinatorLedger=shadow がちょうど1回のときだけ有効（重複は無効）', () => {
  assert.equal(isCoordinatorLedgerShadowEnabled('?coordinatorLedger=shadow'), true);
  assert.equal(isCoordinatorLedgerShadowEnabled('?coordinatorLedger=shadow&coordinatorLedger=shadow'), false);
  assert.equal(isCoordinatorLedgerShadowEnabled('?coordinatorLedger=shadow&coordinatorLedger=off'), false);
  assert.equal(isCoordinatorLedgerShadowEnabled('?coordinatorLedger=off'), false);
  assert.equal(isCoordinatorLedgerShadowEnabled(''), false);
});

// --- 外部再検査残課題（2026-12-24） ---

test('再検査1：実行時actor検証（未知actor・SOLA名乗り・actor偽装を全て拒否）', () => {
  const claim = originClaim();
  const unknown = { actor: 'evil', claim, nowIso: NOW } as unknown as ActorContext;
  assert.equal(createTask({ id: 'task-u', kind: 'agent-run', goal: '検証' }, unknown).ok, false);
  const solaClaim: OwnershipClaim = { holder: 'sola', epoch: 1, claimedAt: NOW, expiresAt: LATER };
  // SOLAを名乗る書込み（リースはORIGIN保持）
  assert.equal(
    createTask({ id: 'task-u', kind: 'agent-run', goal: '検証' }, { actor: 'sola', claim, nowIso: NOW }).ok,
    false
  );
  // actor偽装（actor=originだがリース保持者はsola）
  const forged = createTask(
    { id: 'task-u', kind: 'agent-run', goal: '検証' },
    { actor: 'origin', claim: solaClaim, nowIso: NOW }
  );
  assert.equal(forged.ok, false);
  if (forged.ok === false) assert.match(forged.reason, /actor偽装/);
  // 未知actorの所有権取得・移転先も拒否
  assert.equal(claimOwnership(null, 'evil' as never, NOW, LATER).ok, false);
  const approval = {
    scope: 'permission' as const,
    subjectHash: subjectHashOf('transfer:origin->sola:1'),
    grantedBy: 'owner' as const,
    nonce: 'nonce-test-1',
    grantedAt: NOW,
    expiresAt: LATER,
    consumed: false
  };
  assert.equal(transferOwnership(claim, 'evil' as never, approval, NOW, LATER).ok, false);
  // epoch不正（0・小数）のリースは保持中とみなさない
  assert.equal(canWriteLedger({ ...claim, epoch: 0 }, 'origin', NOW), false);
  assert.equal(canWriteLedger({ ...claim, epoch: 1.5 }, 'origin', NOW), false);
});

test('再検査2：承認nonce一回性（不一致・未提示・再利用・期限切れを拒否）', () => {
  const c = ctx();
  let t = toVerifying(makeTask(), c);
  t = recordEvidence(t, { stage: 'EXECUTED', summary: '実行済み', at: NOW }, c).task;
  const hash = subjectHashOfCanonical('plan-v1');
  const approval = {
    scope: 'plan' as const,
    subjectHash: hash,
    grantedBy: 'owner' as const,
    grantedAt: NOW,
    expiresAt: LATER,
    consumed: false,
    nonce: 'nonce-0001'
  };
  t = recordApproval(t, approval, c).task;
  // nonce再利用（別対象でも同じnonceは記録不可）
  assert.equal(
    recordApproval(t, { ...approval, subjectHash: subjectHashOfCanonical('other') }, c).ok,
    false
  );
  // nonce不一致・未提示のbindは拒否、正しいnonceのみ束縛できる
  assert.equal(bindApproval(t, 'plan', hash, 'op-1', c, 'nonce-9999').ok, false);
  assert.equal(bindApproval(t, 'plan', hash, 'op-1', c).ok, false);
  const bound = bindApproval(t, 'plan', hash, 'op-1', c, 'nonce-0001');
  assert.equal(bound.ok, true);
  t = bound.task;
  // 完了もnonce提示必須
  assert.equal(advance(t, 'done', c, { operationId: 'op-1', subjectHash: hash }).ok, false);
  assert.equal(
    advance(t, 'done', c, { operationId: 'op-1', subjectHash: hash, approvalNonce: 'nonce-9999' }).ok,
    false
  );
  const done = advance(t, 'done', c, {
    operationId: 'op-1',
    subjectHash: hash,
    approvalNonce: 'nonce-0001'
  });
  assert.equal(done.ok, true);
  assert.equal(done.task.approvals[0].consumed, true);
  // 期限切れ承認はbindも完了も不可
  let t2 = toVerifying(makeTask({ id: 'task-2' }), c);
  t2 = recordEvidence(t2, { stage: 'EXECUTED', summary: '実行済み', at: NOW }, c).task;
  t2 = recordApproval(
    t2,
    { ...approval, grantedAt: EXPIRED, expiresAt: NOW, nonce: 'nonce-0002' },
    c
  ).task;
  assert.equal(bindApproval(t2, 'plan', hash, 'op-2', c, 'nonce-0002').ok, false);
  assert.equal(
    advance(t2, 'done', c, { operationId: 'op-2', subjectHash: hash, approvalNonce: 'nonce-0002' }).ok,
    false
  );
});

test('再検査3：fencingは全書込み経路で照合される（旧epochは全経路拒否）', () => {
  const c = ctx();
  const stale: ActorContext = {
    actor: 'origin',
    claim: originClaim(),
    currentClaim: { holder: 'origin', epoch: 2, claimedAt: NOW, expiresAt: LATER },
    nowIso: NOW
  };
  const t = toVerifying(makeTask(), c);
  const hash = subjectHashOfCanonical('plan-v1');
  const results: Array<[string, boolean]> = [
    ['createTask', createTask({ id: 'task-s', kind: 'agent-run', goal: '検証' }, stale).ok],
    ['intakeTask', intakeTask([], { id: 'task-s', kind: 'agent-run', goal: '検証' }, stale).ok],
    ['planLanes', planLanes(t, [lane('lane-b', ['src/b.ts'])], stale).ok],
    ['advance', advance(t, 'blocked', stale).ok],
    ['recordEvidence', recordEvidence(t, { stage: 'EXECUTED', summary: 'x', at: NOW }, stale).ok],
    [
      'recordApproval',
      recordApproval(
        t,
        { scope: 'plan', subjectHash: hash, grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
        stale
      ).ok
    ],
    ['recordRound', recordRound(t, 'test-fix', stale).ok],
    ['bindApproval', bindApproval(t, 'plan', hash, 'op-s', stale).ok],
    ['updateResumeCheckpoint', updateResumeCheckpoint(t, 1, stale).ok],
    ['recordHeartbeat', recordHeartbeat(t, stale).ok],
    ['sweepStalls', sweepStalls([t], stale).ok],
    ['resumeTask', resumeTask({ ...t, status: 'blocked' }, stale).ok]
  ];
  for (const [name, ok] of results) assert.equal(ok, false, `${name} が旧epochで通った`);
});

test('再検査4：bindApproval競合は先勝ちで線形化される（後続の別操作bind拒否）', () => {
  const c = ctx();
  let t = toVerifying(makeTask(), c);
  const hash = subjectHashOfCanonical('plan-v1');
  t = recordApproval(
    t,
    { scope: 'plan', subjectHash: hash, grantedBy: 'owner', nonce: 'nonce-test-1', grantedAt: NOW, expiresAt: LATER, consumed: false },
    c
  ).task;
  const first = bindApproval(t, 'plan', hash, 'op-a', c, 'nonce-test-1');
  assert.equal(first.ok, true);
  // 最新状態への競合bind（別操作）は拒否、同一操作は冪等
  assert.equal(bindApproval(first.task, 'plan', hash, 'op-b', c, 'nonce-test-1').ok, false);
  assert.equal(bindApproval(first.task, 'plan', hash, 'op-a', c, 'nonce-test-1').ok, true);
});

test('再検査5：ハッシュUnicode正規化・キー順序不変・費用境界値', () => {
  // NFD（分解形）とNFC（合成形）は同じ正規形・同じハッシュ
  assert.equal(canonicalSubjectText('か\u3099'), canonicalSubjectText('が'));
  assert.equal(subjectHashOfCanonical('e\u0301'), subjectHashOfCanonical('\u00e9'));
  assert.equal(
    canonicalApprovalSubject({ b: '2', a: '1' }),
    canonicalApprovalSubject({ a: '1', b: '2' })
  );
  assert.equal(
    canonicalApprovalSubject({ 'e\u0301': 'x' }),
    canonicalApprovalSubject({ '\u00e9': 'x' })
  );
  assert.notEqual(subjectHashOfCanonical('が'), subjectHashOfCanonical('か'));
  // 費用境界：上限は定数$0。0のみ通過、非0予算・見込み・使用済みは全拒否
  assert.equal(evaluateCostGate(0, 0, 0).ok, true);
  assert.equal(evaluateCostGate(1, 0, 0).ok, false);
  assert.equal(evaluateCostGate(100, 900, 1000).ok, false);
  assert.equal(evaluateCostGate(0, 0, 1000).ok, false);
  assert.equal(evaluateCostGate(0, 1, 0).ok, false);
  assert.equal(evaluateCostGate(Number.MAX_SAFE_INTEGER + 1, 0, 0).ok, false);
});

test('再検査6：遷移表は全状態×全イベント（9×9）で網羅判定される', () => {
  const statuses = Object.keys(TRANSITION_TABLE) as Array<keyof typeof TRANSITION_TABLE>;
  assert.equal(statuses.length, 9);
  let allowed = 0;
  for (const from of statuses) {
    for (const to of statuses) {
      const expected = TRANSITION_TABLE[from].includes(to);
      assert.equal(canTransition(from, to), expected, `${from}->${to}`);
      if (expected) allowed += 1;
      // advanceでも禁止遷移は理由付きで拒否される（許可遷移は別ゲートで落ちてもよい）
      const t = { ...makeTask(), status: from };
      const r = advance(t, to, ctx());
      if (!expected) {
        assert.equal(r.ok, false, `${from}->${to} が通った`);
        assert.match(r.reason, /許可されていません/);
      }
    }
  }
  assert.equal(allowed, 26);
});

// --- Claude再々検査（2026-12-24）A〜F ---

test('再々B：保護操作はnonceなし承認が通らない（記録・束縛・完了・移転）', () => {
  const c = ctx();
  let t = toVerifying(makeTask({ id: 'task-pr', kind: 'pr-ci', goal: 'PRを出す' }), c);
  t = recordEvidence(t, { stage: 'TEST-COVERED', summary: 'CI全緑', at: NOW }, c).task;
  const hash = subjectHashOf('pr-v1');
  const noNonce = {
    scope: 'merge' as const, subjectHash: hash, grantedBy: 'owner' as const,
    grantedAt: NOW, expiresAt: LATER, consumed: false
  };
  assert.equal(recordApproval(t, noNonce, c).ok, false);
  // 改竄で直接埋め込んでも束縛・完了は通らない
  const forged: OriginTask = { ...t, approvals: [noNonce] };
  assert.equal(bindApproval(forged, 'merge', hash, 'op-x', c).ok, false);
  assert.equal(advance(forged, 'done', c, { subjectHash: hash }).ok, false);
  assert.equal(
    transferOwnership(originClaim(), 'sola',
      { scope: 'permission', subjectHash: subjectHashOf('transfer:origin->sola:1'), grantedBy: 'owner', grantedAt: NOW, expiresAt: LATER, consumed: false },
      NOW, LATER).ok,
    false
  );
});

test('再々C：未来epoch・同キー異内容・証拠/ラウンド再送不増・NFC衝突・費用異常値', () => {
  const c = ctx();
  // 未来epoch拒否
  const future: ActorContext = {
    actor: 'origin',
    claim: { holder: 'origin', epoch: 5, claimedAt: NOW, expiresAt: LATER },
    currentClaim: { holder: 'origin', epoch: 2, claimedAt: NOW, expiresAt: LATER },
    nowIso: NOW
  };
  const fr = createTask({ id: 'task-future', kind: 'agent-run', goal: '検証' }, future);
  assert.equal(fr.ok, false);
  if (fr.ok === false) assert.match(fr.reason, /未来epoch/);
  // intake同キー異内容（費用・外部合格・範囲違い）拒否
  const first = intakeTask([], { id: 'task-1', kind: 'agent-run', goal: '検証', requestId: 'req-c' }, c);
  if (first.ok === false) throw new Error(first.reason);
  assert.equal(intakeTask([first.task], { id: 'task-1', kind: 'agent-run', goal: '検証', requestId: 'req-c', estimatedCostMicroUsd: 5 }, c).ok, false);
  assert.equal(intakeTask([first.task], { id: 'task-1', kind: 'agent-run', goal: '検証', requestId: 'req-c', requiresExternalPass: true }, c).ok, false);
  assert.equal(intakeTask([first.task], { id: 'task-1', kind: 'agent-run', goal: '検証', requestId: 'req-c', requiredScopes: ['delete'] }, c).ok, false);
  // 証拠・ラウンド再送で増えない／同操作ID異内容は競合拒否
  let t = makeTask();
  t = recordEvidence(t, { stage: 'EXECUTED', summary: '実行', at: NOW }, c, 'op-ev').task;
  const evReplay = recordEvidence(t, { stage: 'EXECUTED', summary: '実行', at: NOW }, c, 'op-ev');
  assert.equal(evReplay.task.evidence.length, 1);
  assert.equal(recordEvidence(t, { stage: 'EXECUTED', summary: '別内容', at: NOW }, c, 'op-ev').ok, false);
  t = recordRound(t, 'test-fix', c, 'op-rd').task;
  assert.equal(recordRound(t, 'test-fix', c, 'op-rd').task.testFixRounds, 1);
  assert.equal(recordRound(t, 'same-defect', c, 'op-rd').ok, false);
  // NFC衝突（別キーが正規化で衝突し値が違う）は拒否、同じ値なら同一
  assert.throws(() => canonicalApprovalSubject({ 'e\u0301': 'x', '\u00e9': 'y' }), /衝突/);
  assert.equal(
    canonicalApprovalSubject({ 'e\u0301': 'x', '\u00e9': 'x' }),
    canonicalApprovalSubject({ '\u00e9': 'x' })
  );
  // 費用異常値
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0.5]) {
    assert.equal(evaluateCostGate(bad).ok, false, String(bad));
    assert.equal(createTask({ id: 'task-bad', kind: 'agent-run', goal: 'x', estimatedCostMicroUsd: bad }, c).ok, false, String(bad));
  }
  assert.equal(evaluateCostGate(undefined as never).ok, false);
  assert.equal(evaluateCostGate(0, Number.NaN, 0).ok, false);
});

test('再々D：費用上限は定数0・保持は許可リスト射影（自由記述を保存しない）', async () => {
  const { COST_BUDGET_MICRO_USD, RETAINED_TASK_FIELDS } = await import('./coordinatorSharedContract.js');
  assert.equal(COST_BUDGET_MICRO_USD, 0);
  assert.equal(evaluateCostGate(0, 0, 1).ok, false);
  let t = makeTask({ id: 'task-pr', kind: 'pr-ci', goal: '秘密の目標文テキスト' });
  t = planLanes(t, [lane('lane-a', ['src/secret-file.ts'])], ctx()).task;
  t = recordEvidence(t, { stage: 'EXECUTED', summary: '証拠の自由記述テキスト', at: NOW }, ctx()).task;
  const json = serializeLedger([t], originClaim());
  assert.ok(!json.includes('秘密の目標文テキスト'));
  assert.ok(!json.includes('証拠の自由記述テキスト'));
  assert.ok(!json.includes('secret-file'));
  assert.ok(!json.includes('"goal":'));
  assert.ok(!json.includes('"summary":'));
  const parsed = JSON.parse(json) as { version: number; tasks: Array<Record<string, unknown>> };
  assert.equal(parsed.version, 2);
  for (const key of Object.keys(parsed.tasks[0])) {
    assert.ok(RETAINED_TASK_FIELDS.includes(key), `許可リスト外: ${key}`);
  }
  const back = parseLedger(json);
  if (back.ok === false) throw new Error(back.reason);
  assert.match(back.tasks[0].goal, /^goal:h[0-9a-f]{16}$/);
  assert.equal(back.tasks[0].evidence[0].stage, 'EXECUTED');
  // 旧形式（自由記述入り）は復元拒否
  assert.equal(parseLedger(JSON.stringify({ version: 1, claim: null, tasks: [t] })).ok, false);
});

test('再々E：全状態×12書込みで拒否時不変・終端不変・900秒境界・時計巻き戻り', () => {
  const c = ctx();
  const statuses = Object.keys(TRANSITION_TABLE) as Array<keyof typeof TRANSITION_TABLE>;
  const hash = subjectHashOf('subject');
  for (const status of statuses) {
    const base: OriginTask = {
      ...makeTask(),
      status,
      lanes: [lane('lane-a', ['src/a.ts'])],
      evidence: [{ stage: 'EXECUTED', summary: '実行', at: NOW }],
      approvals: [{
        scope: 'plan', subjectHash: hash, grantedBy: 'owner', nonce: 'nonce-e',
        grantedAt: NOW, expiresAt: LATER, consumed: false
      }],
      lastHeartbeatAt: NOW
    };
    const writes: Array<[string, { ok: boolean; task: OriginTask }]> = [
      ['planLanes', planLanes(base, [lane('lane-b', ['src/b.ts'])], c)],
      ['advance', advance(base, 'blocked', c)],
      ['recordEvidence', recordEvidence(base, { stage: 'TEST-COVERED', summary: 't', at: NOW }, c)],
      ['recordApproval', recordApproval(base, { scope: 'implementation', subjectHash: hash, grantedBy: 'coordinator', grantedAt: NOW, expiresAt: LATER, consumed: false }, c)],
      ['bindApproval', bindApproval(base, 'plan', hash, 'op-e', c, 'nonce-e')],
      ['updateResumeCheckpoint', updateResumeCheckpoint(base, 9, c)],
      ['recordRound', recordRound(base, 'test-fix', c)],
      ['recordHeartbeat', recordHeartbeat(base, c)],
      ['resumeTask', resumeTask(base, c)]
    ];
    for (const [name, r] of writes) {
      if (!r.ok) assert.deepEqual(r.task, base, `${status}/${name} 拒否時に変化した`);
      if (status === 'done' || status === 'cancelled') {
        assert.equal(r.ok, false, `${status}/${name} 終端で通った`);
        assert.deepEqual(r.task, base);
      }
    }
    // create/intake/sweep（残り3経路）
    assert.equal(createTask({ id: 'task-e', kind: 'agent-run', goal: '検証' }, c).ok, true);
    const intake = intakeTask([base], { id: base.id, kind: 'agent-run', goal: base.goal, requestId: base.requestId }, c);
    assert.equal(intake.ok, true);
    const swept = sweepStalls([base], ctx({ nowIso: '2026-12-24T09:00:00+09:00' }));
    if (status === 'running' || status === 'verifying') {
      assert.equal(swept.tasks[0].status, 'blocked'); // 遷移表 running/verifying→blocked 経由
    } else {
      assert.deepEqual(swept.tasks[0], base, `${status}/sweep`);
    }
  }
  // 証拠＋有効承認なし完了不可（承認なし・証拠なし・nonce未提示）
  let t = toVerifying(makeTask(), c);
  assert.equal(advance(t, 'done', c, { subjectHash: hash, approvalNonce: 'nonce-e' }).ok, false);
  t = recordEvidence(t, { stage: 'EXECUTED', summary: '実行', at: NOW }, c).task;
  assert.equal(advance(t, 'done', c, { subjectHash: hash }).ok, false);
  // 900秒境界 899/900/901 と時計巻き戻り
  let run = makeTask();
  run = planLanes(run, [lane('lane-a', ['src/a.ts'])], c).task;
  run = advance(run, 'running', c).task;
  assert.equal(detectStall(run, '2026-12-24T08:14:59+09:00').stalled, false); // 899秒
  assert.equal(detectStall(run, '2026-12-24T08:15:00+09:00').stalled, false); // 900秒
  assert.equal(detectStall(run, '2026-12-24T08:15:01+09:00').stalled, true); // 901秒
  const rollback = detectStall(run, '2026-12-24T07:59:59+09:00');
  assert.equal(rollback.stalled, true);
  assert.match(rollback.reason, /巻き戻り/);
  // resume は遷移表経由（blocked→intake/planned のみ）
  const blockedNoLane: OriginTask = { ...makeTask(), status: 'blocked', lanes: [] };
  assert.equal(resumeTask(blockedNoLane, c).task.status, 'intake');
  assert.equal(canTransition('blocked', 'intake'), true);
});

test('再々F：ピル44px・Escで閉じる・フォーカス表示（ソース検査）', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('src/coordinator/CoordinatorLedgerShadow.tsx', 'utf8');
  assert.match(src, /minHeight: 44/);
  assert.match(src, /event\.key === 'Escape'/);
  assert.match(src, /outline: focused/);
  assert.match(src, /maxWidth: 'min\(240px, 60vw\)'/);
});

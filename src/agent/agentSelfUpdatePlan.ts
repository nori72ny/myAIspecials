import type { AgentRunPlanStep } from './agentRunRecord.js';
import type { SelfUpdateFinding } from './agentSelfUpdateFindings.js';

/**
 * Finding -> self-update plan (self-update loop design
 * 2026-11-29, P2): the deterministic mapping from a triaged
 * finding to a run plan in the existing plan-approval flow.
 *
 * The mapping is deliberately not an interpretation of a goal
 * sentence: a finding is structured input, so its plan is a
 * fixed pipeline shape — investigate the named area, implement
 * in a working copy through the coding-job delegation, verify
 * with the finding's own verification method, and package the
 * PR-ready bundle. Every step carries the finding's
 * fingerprint, so the plan display, the run record and the
 * package all point back at the one finding they serve.
 *
 * The protected-path rule rides in the implementation step's
 * job goal as an explicit exclusion: a self-update may never
 * propose changes to the gates and yardsticks that judge it
 * (the pair gate and circuit breaker, the budget rules, the
 * approval flow, the path policy itself, and this loop's own
 * safety parts). Enforcement lives in the coding pipeline's
 * path policy (P3); the plan states the exclusion so it is
 * visible at approval time, before anything runs.
 */

export const SELF_UPDATE_PROTECTED_PATHS: readonly string[] = Object.freeze([
  'src/agent/agentAttachmentTools.ts (pair gate / circuit breaker predicates)',
  'src/agent/agentSelfUpdateFindings.ts',
  'src/agent/agentSelfUpdatePlan.ts',
  'src/agent/agentSelfUpdateLoop.ts',
  'src/legacy/originProviderClient.ts (completion budget rules)',
  'src/agent/agentApproval.ts',
  'src/agent/agentV3Capability.ts',
  'src/agent/codingPathPolicyV14.ts',
]);

export type SelfUpdatePlan = {
  /** The run goal, composed deterministically from the finding. */
  goal: string;
  steps: AgentRunPlanStep[];
  fingerprint: string;
};

function findingEvidenceSummary(finding: SelfUpdateFinding): string {
  const { evidence } = finding;
  if (finding.source.kind === 'audit_import') {
    return `出所: ${finding.source.sourceRef}`;
  }
  return [
    `失敗コード: ${evidence.errorCodes.join(', ') || 'なし'}`,
    `対象ツール: ${evidence.tools.join(', ') || 'なし'}`,
    `観測: ${evidence.occurrences} 件（試行 ${evidence.totalAttempts} 回、ラン ${evidence.runIds.length} 件）`,
    `ラン: ${evidence.runIds.join(', ') || 'なし'}`,
  ].join(' / ');
}

/**
 * Build the self-update plan for a finding. Planning is the
 * triaged -> planned transition's payload, so only a triaged
 * finding is plannable; anything else returns null and the
 * caller leaves the finding where it is.
 */
export function planSelfUpdateForFinding(finding: SelfUpdateFinding): SelfUpdatePlan | null {
  if (finding.status !== 'triaged') return null;
  const fingerprint = finding.fingerprint;
  const summary = findingEvidenceSummary(finding);
  const verification = finding.verificationMethod
    ?? '対象テストと全体テストで回帰がないことを確認し、可能なら finding の証拠となった失敗の再現が解消することを確かめる';
  const jobGoal = [
    `自己アップデートの実装: ${finding.title}`,
    `対象 finding: ${fingerprint}`,
    `証拠: ${summary}`,
    '作業コピーで実装し、対象テストを通すこと。',
    `保護パス（変更を提案してはならない）: ${SELF_UPDATE_PROTECTED_PATHS.join(' / ')}`,
    'git への公開とデプロイは行わない（結果は差分と検証結果まで）。',
  ].join('\n');
  const steps: AgentRunPlanStep[] = [
    {
      toolName: 'repository_explorer',
      params: {
        purpose: 'investigate',
        selfUpdateFingerprint: fingerprint,
        instruction: `finding「${finding.title}」の対象箇所を特定する。証拠: ${summary}`,
      },
      dependsOn: [],
    },
    {
      toolName: 'code_interpreter',
      params: {
        purpose: 'implement',
        selfUpdateFingerprint: fingerprint,
        goal: jobGoal,
      },
      dependsOn: [0],
      inputFrom: 0,
    },
    {
      toolName: 'verification_runner',
      params: {
        purpose: 'verify',
        selfUpdateFingerprint: fingerprint,
        verificationMethod: verification,
      },
      dependsOn: [1],
      inputFrom: 1,
    },
    {
      toolName: 'document_generator',
      params: {
        purpose: 'package',
        selfUpdateFingerprint: fingerprint,
        instruction: 'PR-ready パッケージを作る: 差分、変更ファイル一覧、テスト証跡、PR 本文案（問題・原因・変更・検証・残るリスク）、対象 finding への参照を含める。',
      },
      dependsOn: [2],
      inputFrom: 2,
    },
  ];
  return {
    goal: `自己アップデート: ${finding.title}（${fingerprint}）`,
    steps,
    fingerprint,
  };
}

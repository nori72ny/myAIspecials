// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  aggregateRunFailureFindings,
  importAuditFinding,
  transitionSelfUpdateFinding,
} from './agentSelfUpdateFindings';
import { planSelfUpdateForFinding, SELF_UPDATE_PROTECTED_PATHS } from './agentSelfUpdatePlan';
import type { AgentRunRecord } from './agentRunRecord';

function failedRun(runId: string, updatedAt: number): AgentRunRecord {
  return {
    runId,
    ownerBinding: 'owner',
    goal: 'g',
    status: 'failed',
    plan: [{ toolName: 'attachment_analyzer', params: {}, dependsOn: [] }],
    planDigest: null,
    stepsState: [{ id: 'task-1', status: 'failed', attempts: 2, errorCode: 'PROVIDER_INVALID_RESPONSE' }],
    parentRunId: null,
    priority: 0,
    hold: null,
    quotaLedger: {},
    approvalDeadlineAt: null,
    priorResumeAttempts: null,
    version: 1,
    createdAt: updatedAt - 1_000,
    updatedAt,
    expiresAt: updatedAt + 86_400_000,
  };
}

function triagedPatternFinding() {
  const detected = aggregateRunFailureFindings([failedRun('run-1', 1_000), failedRun('run-2', 2_000)], 3_000)[0]!;
  return transitionSelfUpdateFinding(detected, 'triaged', 3_500)!;
}

describe('planSelfUpdateForFinding (self-update loop P2)', () => {
  it('maps a triaged finding to the fixed four-step pipeline with chained dependencies', () => {
    const finding = triagedPatternFinding();
    const plan = planSelfUpdateForFinding(finding);
    expect(plan).not.toBeNull();
    expect(plan!.fingerprint).toBe(finding.fingerprint);
    expect(plan!.goal).toContain(finding.fingerprint);
    expect(plan!.steps.map((step) => step.toolName)).toEqual([
      'repository_explorer',
      'code_interpreter',
      'verification_runner',
      'document_generator',
    ]);
    expect(plan!.steps.map((step) => step.dependsOn)).toEqual([[], [0], [1], [2]]);
    for (const step of plan!.steps) {
      expect(step.params.selfUpdateFingerprint).toBe(finding.fingerprint);
    }
  });

  it('states the protected-path exclusion and the no-publish rule in the implementation job goal', () => {
    const plan = planSelfUpdateForFinding(triagedPatternFinding())!;
    const jobGoal = String(plan.steps[1]!.params.goal);
    for (const path of SELF_UPDATE_PROTECTED_PATHS) {
      expect(jobGoal).toContain(path);
    }
    expect(jobGoal).toContain('git への公開とデプロイは行わない');
    expect(jobGoal).toContain('PROVIDER_INVALID_RESPONSE');
  });

  it('carries the finding verification method into the verify step, with a stated default', () => {
    const withMethod = transitionSelfUpdateFinding(
      importAuditFinding({ sourceRef: 'DEFECT_REGISTER#DR-9', title: '位置のページ変換', verificationMethod: '保存済みバンドルの再生', nowMs: 100 }),
      'triaged',
      200,
    )!;
    expect(planSelfUpdateForFinding(withMethod)!.steps[2]!.params.verificationMethod).toBe('保存済みバンドルの再生');
    const without = planSelfUpdateForFinding(triagedPatternFinding())!;
    expect(String(without.steps[2]!.params.verificationMethod)).toContain('対象テストと全体テスト');
  });

  it('refuses findings that are not triaged', () => {
    const detected = aggregateRunFailureFindings([failedRun('run-1', 1_000), failedRun('run-2', 2_000)], 3_000)[0]!;
    expect(planSelfUpdateForFinding(detected)).toBeNull();
    const planned = transitionSelfUpdateFinding(triagedPatternFinding(), 'planned', 4_000)!;
    expect(planSelfUpdateForFinding(planned)).toBeNull();
  });

  it('is deterministic: the same finding yields the identical plan', () => {
    const finding = triagedPatternFinding();
    expect(planSelfUpdateForFinding(finding)).toEqual(planSelfUpdateForFinding(finding));
  });
});

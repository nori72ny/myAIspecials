// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { AgentRunRecord } from './agentRunRecord';
import {
  aggregateRunFailureFindings,
  canSelfUpdateFindingTransition,
  importAuditFinding,
  refreshSelfUpdateFindingEvidence,
  selfUpdateFindingFingerprint,
  transitionSelfUpdateFinding,
} from './agentSelfUpdateFindings';

function failedRun(input: {
  runId: string;
  updatedAt: number;
  steps: Array<{ toolName?: string; errorCode?: string; attempts?: number; status?: string }>;
  status?: AgentRunRecord['status'];
}): AgentRunRecord {
  return {
    runId: input.runId,
    ownerBinding: 'owner',
    goal: 'test goal',
    status: input.status ?? 'failed',
    plan: input.steps.map((step) => ({
      toolName: (step.toolName ?? 'attachment_analyzer') as AgentRunRecord['plan'][number]['toolName'],
      params: {},
      dependsOn: [],
    })),
    planDigest: null,
    stepsState: input.steps.map((step, index) => ({
      id: `task-${index + 1}`,
      status: (step.status ?? (step.errorCode ? 'failed' : 'completed')) as 'failed' | 'completed',
      attempts: step.attempts ?? 1,
      ...(step.errorCode ? { errorCode: step.errorCode } : {}),
    })),
    parentRunId: null,
    priority: 0,
    hold: null,
    quotaLedger: {},
    approvalDeadlineAt: null,
    priorResumeAttempts: null,
    version: 1,
    createdAt: input.updatedAt - 1_000,
    updatedAt: input.updatedAt,
    expiresAt: input.updatedAt + 86_400_000,
  };
}

describe('aggregateRunFailureFindings (self-update loop P1)', () => {
  it('stands a finding for a failure pattern repeated across two runs', () => {
    const records = [
      failedRun({ runId: 'run-b', updatedAt: 2_000, steps: [{ errorCode: 'PROVIDER_INVALID_RESPONSE' }] }),
      failedRun({ runId: 'run-a', updatedAt: 1_000, steps: [{ errorCode: 'PROVIDER_INVALID_RESPONSE' }] }),
    ];
    const findings = aggregateRunFailureFindings(records, 5_000);
    expect(findings).toHaveLength(1);
    const finding = findings[0]!;
    expect(finding.source.kind).toBe('run_failure_pattern');
    expect(finding.status).toBe('detected');
    expect(finding.evidence.runIds).toEqual(['run-a', 'run-b']);
    expect(finding.evidence.occurrences).toBe(2);
    expect(finding.evidence.firstSeenAt).toBe(1_000);
    expect(finding.evidence.lastSeenAt).toBe(2_000);
    expect(finding.evidence.tools).toEqual(['attachment_analyzer']);
    expect(finding.fingerprint).toBe(
      selfUpdateFindingFingerprint({ kind: 'run_failure_pattern' }, { tool: 'attachment_analyzer', errorCode: 'PROVIDER_INVALID_RESPONSE' }),
    );
  });

  it('stands a finding for repeated attempts inside one run, but not for a single one-off failure', () => {
    const burned = aggregateRunFailureFindings([
      failedRun({ runId: 'run-1', updatedAt: 1_000, steps: [{ errorCode: 'AGENT_DATA_OUTPUT_INVALID', attempts: 3 }] }),
    ], 5_000);
    expect(burned).toHaveLength(1);
    const oneOff = aggregateRunFailureFindings([
      failedRun({ runId: 'run-1', updatedAt: 1_000, steps: [{ errorCode: 'AGENT_DATA_OUTPUT_INVALID', attempts: 1 }] }),
    ], 5_000);
    expect(oneOff).toHaveLength(0);
  });

  it('ignores completed runs, non-failed steps and failures without a code', () => {
    const records = [
      failedRun({ runId: 'run-1', updatedAt: 1_000, status: 'completed', steps: [{ errorCode: 'X_CODE' }] }),
      failedRun({ runId: 'run-2', updatedAt: 1_000, steps: [{ status: 'failed' }] }),
      failedRun({ runId: 'run-3', updatedAt: 1_000, steps: [{ errorCode: 'X_CODE', status: 'completed' }] }),
    ];
    expect(aggregateRunFailureFindings(records, 5_000)).toHaveLength(0);
  });

  it('is deterministic: the same records give the same fingerprints in the same order', () => {
    const records = [
      failedRun({ runId: 'run-1', updatedAt: 1_000, steps: [{ toolName: 'web_search_grounding', errorCode: 'E1' }, { toolName: 'attachment_analyzer', errorCode: 'E2' }] }),
      failedRun({ runId: 'run-2', updatedAt: 2_000, steps: [{ toolName: 'web_search_grounding', errorCode: 'E1' }, { toolName: 'attachment_analyzer', errorCode: 'E2' }] }),
    ];
    const a = aggregateRunFailureFindings(records, 5_000);
    const b = aggregateRunFailureFindings([...records].reverse(), 5_000);
    expect(a.map((f) => f.fingerprint)).toEqual(b.map((f) => f.fingerprint));
    expect(a).toHaveLength(2);
  });
});

describe('finding lifecycle', () => {
  it('allows the loop paths and refuses illegal moves', () => {
    expect(canSelfUpdateFindingTransition('detected', 'triaged')).toBe(true);
    expect(canSelfUpdateFindingTransition('pr_ready', 'planned')).toBe(true); // CI failure return
    expect(canSelfUpdateFindingTransition('confirmed_fixed', 'detected')).toBe(true); // recurrence
    expect(canSelfUpdateFindingTransition('detected', 'merged')).toBe(false);
    expect(canSelfUpdateFindingTransition('rejected', 'triaged')).toBe(false);
    const finding = importAuditFinding({ sourceRef: 'DEFECT_REGISTER#DR-1', title: 'x', nowMs: 100 });
    expect(transitionSelfUpdateFinding(finding, 'merged', 200)).toBeNull();
    const triaged = transitionSelfUpdateFinding(finding, 'triaged', 200);
    expect(triaged?.status).toBe('triaged');
    expect(triaged?.updatedAt).toBe(200);
    expect(triaged?.createdAt).toBe(100);
  });

  it('re-detection refreshes evidence without moving the status or the creation time', () => {
    const first = aggregateRunFailureFindings([
      failedRun({ runId: 'run-1', updatedAt: 1_000, steps: [{ errorCode: 'E1' }] }),
      failedRun({ runId: 'run-2', updatedAt: 2_000, steps: [{ errorCode: 'E1' }] }),
    ], 3_000)[0]!;
    const triaged = transitionSelfUpdateFinding(first, 'triaged', 3_500)!;
    const more = aggregateRunFailureFindings([
      failedRun({ runId: 'run-1', updatedAt: 1_000, steps: [{ errorCode: 'E1' }] }),
      failedRun({ runId: 'run-2', updatedAt: 2_000, steps: [{ errorCode: 'E1' }] }),
      failedRun({ runId: 'run-3', updatedAt: 4_000, steps: [{ errorCode: 'E1' }] }),
    ], 4_500)[0]!;
    const refreshed = refreshSelfUpdateFindingEvidence(triaged, more, 5_000);
    expect(refreshed.status).toBe('triaged');
    expect(refreshed.createdAt).toBe(3_000);
    expect(refreshed.evidence.runIds).toEqual(['run-1', 'run-2', 'run-3']);
    expect(refreshed.updatedAt).toBe(5_000);
    // A different fingerprint never touches the finding.
    const other = importAuditFinding({ sourceRef: 'X#1', title: 'y', nowMs: 100 });
    expect(refreshSelfUpdateFindingEvidence(triaged, other, 6_000)).toBe(triaged);
  });
});

describe('importAuditFinding', () => {
  it('keys identity on the source reference and the normalized title', () => {
    const a = importAuditFinding({ sourceRef: 'DEFECT_REGISTER#DR-9', title: '位置マーカーが ページ形式でない', verificationMethod: 'fixture', nowMs: 100 });
    const b = importAuditFinding({ sourceRef: 'DEFECT_REGISTER#DR-9', title: '位置マーカーが　ページ形式でない', nowMs: 200 });
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.verificationMethod).toBe('fixture');
    const c = importAuditFinding({ sourceRef: 'DEFECT_REGISTER#DR-10', title: '位置マーカーが ページ形式でない', nowMs: 100 });
    expect(c.fingerprint).not.toBe(a.fingerprint);
  });
});

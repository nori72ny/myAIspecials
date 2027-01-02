import { describe, expect, it } from 'vitest';
import { importAuditFinding, type SelfUpdateFinding } from './agentSelfUpdateFindings';
import {
  buildSelfUpdateHandoverPacket,
  buildSelfUpdatePrReadyPackage,
  evaluateSelfUpdateAttempt,
  isSelfUpdateHandoverPacket,
  mergeSelfUpdateFindings,
  normalizeSelfUpdateCiFeedback,
  redactSelfUpdateTitle,
  selfUpdateShouldEscalate,
  type SelfUpdateAttempt,
} from './agentSelfUpdateLoop';

const NOW = 1_700_000_000_000;

function finding(status: SelfUpdateFinding['status'] = 'verified'): SelfUpdateFinding {
  const base = importAuditFinding({
    sourceRef: 'DEFECT_REGISTER#X-1',
    title: 'Example defect',
    verificationMethod: '固定フィクスチャを再生する',
    nowMs: NOW,
  });
  return { ...base, status };
}

function attempt(overrides: Partial<SelfUpdateAttempt> = {}): SelfUpdateAttempt {
  return {
    changedPaths: ['src/agent/example.ts'],
    verificationChecks: [
      { kind: 'typecheck', ok: true, exitCode: 0, timedOut: false },
      { kind: 'test', ok: true, exitCode: 0, timedOut: false },
    ],
    repairRounds: 1,
    freeOnly: true,
    costUsd: 0,
    gitPublished: false,
    deployed: false,
    ...overrides,
  };
}

describe('evaluateSelfUpdateAttempt', () => {
  it('passes a clean verified attempt as pr_ready', () => {
    expect(evaluateSelfUpdateAttempt(attempt())).toMatchObject({ verdict: 'pr_ready', reasons: [] });
  });

  it('escalates when a protected path is touched, even if checks pass', () => {
    const evaluation = evaluateSelfUpdateAttempt(attempt({ changedPaths: ['src/agent/agentSelfUpdatePlan.ts'] }));
    expect(evaluation.verdict).toBe('escalate');
    expect(evaluation.reasons).toContain('protected_path_touched');
    expect(evaluation.protectedPathsTouched).toEqual(['src/agent/agentSelfUpdatePlan.ts']);
  });

  it('escalates on cost, publication or deployment outside the loop', () => {
    expect(evaluateSelfUpdateAttempt(attempt({ costUsd: 0.01 })).verdict).toBe('escalate');
    expect(evaluateSelfUpdateAttempt(attempt({ freeOnly: false })).verdict).toBe('escalate');
    expect(evaluateSelfUpdateAttempt(attempt({ gitPublished: true })).verdict).toBe('escalate');
    expect(evaluateSelfUpdateAttempt(attempt({ deployed: true })).verdict).toBe('escalate');
  });

  it('escalates past the repair round cap instead of looping', () => {
    expect(evaluateSelfUpdateAttempt(attempt({ repairRounds: 4 })).reasons).toEqual(['repair_round_cap_exceeded']);
  });

  it('sends missing or failing verification back as rework', () => {
    expect(evaluateSelfUpdateAttempt(attempt({ verificationChecks: [] })).reasons).toContain('verification_missing');
    const failed = evaluateSelfUpdateAttempt(attempt({
      verificationChecks: [{ kind: 'test', ok: false, exitCode: 1, timedOut: false }],
    }));
    expect(failed).toMatchObject({ verdict: 'rework', failedChecks: ['test'] });
    expect(evaluateSelfUpdateAttempt(attempt({ changedPaths: [] })).reasons).toContain('no_changes');
  });
});

describe('selfUpdateShouldEscalate', () => {
  it('stops on the same failure twice in a row or past the round cap', () => {
    expect(selfUpdateShouldEscalate(['a'])).toBe(false);
    expect(selfUpdateShouldEscalate(['a', 'b'])).toBe(false);
    expect(selfUpdateShouldEscalate(['a', 'a'])).toBe(true);
    expect(selfUpdateShouldEscalate(['a', 'b', 'c', 'd'])).toBe(true);
  });
});

describe('buildSelfUpdatePrReadyPackage', () => {
  it('builds a package only for a pr_ready evaluation', () => {
    const clean = attempt();
    const pkg = buildSelfUpdatePrReadyPackage(finding(), clean, evaluateSelfUpdateAttempt(clean));
    expect(pkg?.changedPaths).toEqual(['src/agent/example.ts']);
    expect(pkg?.prBodyMarkdown).toContain('固定フィクスチャを再生する');
    expect(pkg?.ciCheckProcedure.length).toBeGreaterThan(0);

    const dirty = attempt({ changedPaths: ['src/agent/codingPathPolicyV14.ts'] });
    expect(buildSelfUpdatePrReadyPackage(finding(), dirty, evaluateSelfUpdateAttempt(dirty))).toBeNull();
  });
});

describe('normalizeSelfUpdateCiFeedback', () => {
  it('never treats zero checks as success', () => {
    expect(normalizeSelfUpdateCiFeedback(finding('pr_ready'), [])).toMatchObject({ state: 'no_checks', nextStatus: null });
  });

  it('returns a pr_ready finding to planned on CI failure', () => {
    const feedback = normalizeSelfUpdateCiFeedback(finding('pr_ready'), [
      { name: 'build-and-test', status: 'completed', conclusion: 'failure' },
      { name: 'lint', status: 'completed', conclusion: 'success' },
    ]);
    expect(feedback).toMatchObject({ state: 'failure', failedChecks: ['build-and-test'], nextStatus: 'planned' });
  });

  it('moves pr_ready to merged only when every check completed green', () => {
    expect(normalizeSelfUpdateCiFeedback(finding('pr_ready'), [
      { name: 'build-and-test', status: 'in_progress', conclusion: null },
    ])).toMatchObject({ state: 'pending', nextStatus: null });
    expect(normalizeSelfUpdateCiFeedback(finding('pr_ready'), [
      { name: 'build-and-test', status: 'completed', conclusion: 'success' },
    ])).toMatchObject({ state: 'success', nextStatus: 'merged' });
  });
});

describe('mergeSelfUpdateFindings', () => {
  it('refreshes evidence without moving status, and reopens on recurrence', () => {
    const stored = finding('planned');
    const incoming = { ...finding('detected'), evidence: { ...stored.evidence, lastSeenAt: NOW + 1000, occurrences: 3 } };
    const merged = mergeSelfUpdateFindings([stored], [incoming], NOW + 2000);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.status).toBe('planned');
    expect(merged[0]?.evidence.occurrences).toBe(3);

    const fixed = finding('confirmed_fixed');
    const recurred = mergeSelfUpdateFindings([fixed], [incoming], NOW + 2000);
    expect(recurred[0]?.status).toBe('detected');
  });

  it('appends new fingerprints and keeps output sorted', () => {
    const other = importAuditFinding({ sourceRef: 'DEFECT_REGISTER#X-2', title: 'Other', nowMs: NOW });
    const merged = mergeSelfUpdateFindings([finding()], [other], NOW);
    expect(merged).toHaveLength(2);
    expect(merged.map(entry => entry.fingerprint)).toEqual([...merged.map(entry => entry.fingerprint)].sort());
  });
});

describe('handover packet', () => {
  it('summarizes open findings, derives next actions and validates', () => {
    const packet = buildSelfUpdateHandoverPacket([finding('detected'), finding('confirmed_fixed')], NOW);
    expect(packet.countsByStatus).toMatchObject({ detected: 1, confirmed_fixed: 1 });
    expect(packet.openFindings).toHaveLength(1);
    expect(packet.nextActions[0]).toContain('triage');
    expect(packet.invariants.join(' ')).toContain('$0.00');
    expect(isSelfUpdateHandoverPacket(packet)).toBe(true);
    expect(isSelfUpdateHandoverPacket({ schemaVersion: 2 })).toBe(false);
    expect(isSelfUpdateHandoverPacket(null)).toBe(false);
  });

  it('redacts identifier-like text from titles', () => {
    expect(redactSelfUpdateTitle('mail me at a@example.com or 090-1234-5678')).not.toContain('a@example.com');
    expect(redactSelfUpdateTitle('mail me at a@example.com or 090-1234-5678')).not.toContain('090-1234-5678');
  });
});

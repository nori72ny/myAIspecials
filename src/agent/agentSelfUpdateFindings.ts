import type { AgentRunRecord } from './agentRunRecord.js';

/**
 * Self-update findings (self-update loop design 2026-11-29, P1):
 * the detection entry point of ORIGIN's self-update loop.
 *
 * A finding is the one structured shape every detected problem
 * takes before it can be planned against — whether it came from
 * ORIGIN's own run records (a repeated failure pattern) or from
 * an external audit / defect-register item handed in by the
 * coordinator. Detection is deterministic: the same records
 * always produce the same findings with the same fingerprints,
 * so re-detection refreshes evidence on the existing finding
 * instead of creating a duplicate, and never moves its status.
 *
 * This module is pure: persistence (P6) and the finding -> plan
 * mapping (P2) live elsewhere. Nothing here executes, dispatches
 * or publishes anything.
 */

export const SELF_UPDATE_FINDING_STATUSES = [
  'detected',
  'triaged',
  'planned',
  'implementing',
  'verified',
  'pr_ready',
  'merged',
  'confirmed_fixed',
  'rejected',
  'superseded',
] as const;

export type SelfUpdateFindingStatus = typeof SELF_UPDATE_FINDING_STATUSES[number];

export const SELF_UPDATE_FINDING_TERMINAL_STATUSES: ReadonlySet<SelfUpdateFindingStatus> = new Set([
  'confirmed_fixed',
  'rejected',
  'superseded',
]);

/**
 * The single definition of legal finding transitions, in the
 * same style as the run record state machine.
 *
 * - `implementing -> planned` and `verified -> planned` are the
 *   rework paths (a failed attempt, a failed verification).
 * - `pr_ready -> planned` is the CI-failure return (P5).
 * - `merged -> detected` and `confirmed_fixed -> detected` are
 *   the recurrence paths: a problem that comes back reopens the
 *   finding instead of creating a second one.
 * - `rejected` and `superseded` are terminal.
 */
export const SELF_UPDATE_FINDING_TRANSITIONS: Readonly<Record<SelfUpdateFindingStatus, readonly SelfUpdateFindingStatus[]>> = Object.freeze({
  detected: ['triaged', 'rejected', 'superseded'],
  triaged: ['planned', 'rejected', 'superseded'],
  planned: ['implementing', 'rejected', 'superseded'],
  implementing: ['verified', 'planned', 'rejected'],
  verified: ['pr_ready', 'planned'],
  pr_ready: ['merged', 'planned'],
  merged: ['confirmed_fixed', 'detected'],
  confirmed_fixed: ['detected'],
  rejected: [],
  superseded: [],
});

export type SelfUpdateFindingSource =
  | { kind: 'run_failure_pattern' }
  | { kind: 'audit_import'; sourceRef: string };

export type SelfUpdateFindingEvidence = {
  /** Distinct run ids the pattern was observed in, sorted. */
  runIds: string[];
  /** Failed-step observations behind the finding. */
  occurrences: number;
  /** Sum of step attempts across the observations. */
  totalAttempts: number;
  /** Distinct failure codes, sorted. */
  errorCodes: string[];
  /** Distinct tool names, sorted. */
  tools: string[];
  firstSeenAt: number;
  lastSeenAt: number;
};

export type SelfUpdateFinding = {
  /** Deterministic identity (see selfUpdateFindingFingerprint). */
  fingerprint: string;
  title: string;
  source: SelfUpdateFindingSource;
  status: SelfUpdateFindingStatus;
  evidence: SelfUpdateFindingEvidence;
  /**
   * How the fix is confirmed (the per-factor verification from
   * the base-factor audit: an offline bundle replay, a fixed
   * fixture, a probe). Carried from intake so P6 can re-run it
   * after a merge instead of re-running a whole task.
   */
  verificationMethod?: string;
  createdAt: number;
  updatedAt: number;
};

/** FNV-1a over UTF-16 code units, 8 hex chars (same shape as the plan store's input hash). */
export function selfUpdateFingerprintHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function normalizeFingerprintPart(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The deterministic identity of a finding. Run failure patterns
 * key on (tool, error code); audit imports key on the source
 * reference plus the normalized title, so the same register
 * item handed in twice is the same finding.
 */
export function selfUpdateFindingFingerprint(
  source: SelfUpdateFindingSource,
  keyParts: { tool?: string; errorCode?: string; title?: string },
): string {
  if (source.kind === 'run_failure_pattern') {
    return `run-failure:${selfUpdateFingerprintHash(`${keyParts.tool ?? ''}|${keyParts.errorCode ?? ''}`)}`;
  }
  return `audit:${selfUpdateFingerprintHash(`${source.sourceRef}|${normalizeFingerprintPart(keyParts.title ?? '')}`)}`;
}

export function canSelfUpdateFindingTransition(from: SelfUpdateFindingStatus, to: SelfUpdateFindingStatus): boolean {
  return SELF_UPDATE_FINDING_TRANSITIONS[from].includes(to);
}

/** Move a finding along the lifecycle; an illegal move returns null and changes nothing. */
export function transitionSelfUpdateFinding(
  finding: SelfUpdateFinding,
  to: SelfUpdateFindingStatus,
  nowMs: number,
): SelfUpdateFinding | null {
  if (!canSelfUpdateFindingTransition(finding.status, to)) return null;
  return { ...finding, status: to, updatedAt: nowMs };
}

/**
 * Re-detection of an existing finding: evidence is replaced by
 * the fresher complete observation (aggregation recomputes it
 * from the source records, so replacing never double-counts),
 * the status is never moved by detection itself, and the
 * original creation time is kept.
 */
export function refreshSelfUpdateFindingEvidence(
  existing: SelfUpdateFinding,
  incoming: SelfUpdateFinding,
  nowMs: number,
): SelfUpdateFinding {
  if (existing.fingerprint !== incoming.fingerprint) return existing;
  return {
    ...existing,
    evidence: incoming.evidence,
    ...(existing.verificationMethod === undefined && incoming.verificationMethod !== undefined
      ? { verificationMethod: incoming.verificationMethod }
      : {}),
    updatedAt: nowMs,
  };
}

/** A pattern is worth a finding when it repeats across runs, or burned repeated attempts inside runs. */
export const SELF_UPDATE_PATTERN_MIN_DISTINCT_RUNS = 2;
export const SELF_UPDATE_PATTERN_MIN_TOTAL_ATTEMPTS = 3;

/**
 * Aggregate run records into failure-pattern findings.
 *
 * Only terminally failed runs are signals, and only their
 * failed steps that carry a failure code. Steps are joined to
 * the plan by index for their tool name; a record without a
 * plan contributes its steps under the tool name 'unknown'.
 * The output is sorted by fingerprint so the result is a pure
 * function of the input set.
 */
export function aggregateRunFailureFindings(
  records: readonly AgentRunRecord[],
  nowMs: number,
): SelfUpdateFinding[] {
  type Group = {
    tool: string;
    errorCode: string;
    runIds: Set<string>;
    occurrences: number;
    totalAttempts: number;
    firstSeenAt: number;
    lastSeenAt: number;
  };
  const groups = new Map<string, Group>();
  for (const record of records) {
    if (record.status !== 'failed') continue;
    record.stepsState.forEach((step, index) => {
      if (step.status !== 'failed' || !step.errorCode) return;
      const tool = record.plan?.[index]?.toolName ?? 'unknown';
      const key = `${tool}|${step.errorCode}`;
      const group = groups.get(key) ?? {
        tool,
        errorCode: step.errorCode,
        runIds: new Set<string>(),
        occurrences: 0,
        totalAttempts: 0,
        firstSeenAt: record.updatedAt,
        lastSeenAt: record.updatedAt,
      };
      group.runIds.add(record.runId);
      group.occurrences += 1;
      group.totalAttempts += Math.max(1, step.attempts);
      group.firstSeenAt = Math.min(group.firstSeenAt, record.updatedAt);
      group.lastSeenAt = Math.max(group.lastSeenAt, record.updatedAt);
      groups.set(key, group);
    });
  }
  const findings: SelfUpdateFinding[] = [];
  for (const group of groups.values()) {
    if (group.runIds.size < SELF_UPDATE_PATTERN_MIN_DISTINCT_RUNS
      && group.totalAttempts < SELF_UPDATE_PATTERN_MIN_TOTAL_ATTEMPTS) continue;
    const source: SelfUpdateFindingSource = { kind: 'run_failure_pattern' };
    findings.push({
      fingerprint: selfUpdateFindingFingerprint(source, { tool: group.tool, errorCode: group.errorCode }),
      title: `Run failure pattern: ${group.tool} fails with ${group.errorCode}`,
      source,
      status: 'detected',
      evidence: {
        runIds: [...group.runIds].sort(),
        occurrences: group.occurrences,
        totalAttempts: group.totalAttempts,
        errorCodes: [group.errorCode],
        tools: [group.tool],
        firstSeenAt: group.firstSeenAt,
        lastSeenAt: group.lastSeenAt,
      },
      createdAt: nowMs,
      updatedAt: nowMs,
    });
  }
  return findings.sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0));
}

/**
 * The intake form for an external audit / defect-register item
 * handed in by the coordinator. ORIGIN never reads the
 * coordinator's files directly; the item arrives in this shape.
 */
export function importAuditFinding(input: {
  sourceRef: string;
  title: string;
  verificationMethod?: string;
  nowMs: number;
}): SelfUpdateFinding {
  const source: SelfUpdateFindingSource = { kind: 'audit_import', sourceRef: input.sourceRef };
  return {
    fingerprint: selfUpdateFindingFingerprint(source, { title: input.title }),
    title: input.title,
    source,
    status: 'detected',
    evidence: {
      runIds: [],
      occurrences: 0,
      totalAttempts: 0,
      errorCodes: [],
      tools: [],
      firstSeenAt: input.nowMs,
      lastSeenAt: input.nowMs,
    },
    ...(input.verificationMethod ? { verificationMethod: input.verificationMethod } : {}),
    createdAt: input.nowMs,
    updatedAt: input.nowMs,
  };
}

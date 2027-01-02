/**
 * S2: confirmation decision (brain confirm UI design 2026-12-26).
 *
 * Pure function: planned steps + ambiguity marks -> whether pre-execution
 * confirmation is required, the display items, and a plan hash the
 * confirmation is bound to (S4 verifies the hash before execution).
 * Shadow only: nothing in the production path imports this yet.
 */

import {
  classifyStep,
  isKnownTool,
  stricterClass,
  QUOTA_CONFIRM_THRESHOLD_UNITS,
  type SideEffectClass,
} from './originSideEffectClassification.js';

export interface PlannedStep {
  toolId: string;
  operationKind?: string;
  /** Plain-language target name shown to the user (file, recipient, ...). */
  target?: string;
  /** Destination service/place for external operations. */
  destination?: string;
  overwrite?: boolean;
  /** Interpretation of this step is ambiguous. */
  ambiguous?: boolean;
  /** Target could not be uniquely identified. */
  targetUnknown?: boolean;
  /** Overrides the table quota estimate for this step. */
  quotaUnits?: number;
}

export interface ConfirmContext {
  /** The plan as a whole has competing interpretations. */
  ambiguousPlan?: boolean;
  /** How the ambiguous request will be interpreted, shown to the user. */
  interpretationNote?: string;
  /** Free-quota units already used today. */
  quotaDailyUsedUnits?: number;
}

export type ConfirmAction = 'execute' | 'confirm' | 'clarify';

export interface ConfirmDisplayItem {
  plainDescription: string;
  target: string | null;
  destination: string | null;
  reversible: boolean;
  sideEffectClass: SideEffectClass;
}

export interface ConfirmDecision {
  action: ConfirmAction;
  confirmationRequired: boolean;
  strictestClass: SideEffectClass;
  reasons: string[];
  displayItems: ConfirmDisplayItem[];
  interpretationNote: string | null;
  totalQuotaUnits: number;
  /** Deterministic hash of the canonical plan; confirmation binds to it. */
  planHash: string;
}

function canonicalPlan(steps: readonly PlannedStep[]): string {
  return steps
    .map((s) =>
      [
        s.toolId,
        s.operationKind ?? '',
        s.target ?? '',
        s.destination ?? '',
        s.overwrite === true ? 'overwrite' : '',
        classifyStep(s).sideEffectClass,
      ].join('|'),
    )
    .join('\n');
}

/** cyrb53 pair: deterministic, dependency-free, stable across runtimes. */
export function planHashOf(steps: readonly PlannedStep[]): string {
  const text = canonicalPlan(steps);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export function decideConfirmation(
  steps: readonly PlannedStep[],
  context: ConfirmContext = {},
): ConfirmDecision {
  const reasons: string[] = [];
  let strictest: SideEffectClass = 'C';
  let totalQuotaUnits = 0;
  let hasSideEffectStep = false;

  const displayItems: ConfirmDisplayItem[] = steps.map((step) => {
    const entry = classifyStep(step);
    strictest = stricterClass(strictest, entry.sideEffectClass);
    totalQuotaUnits += step.quotaUnits ?? entry.quotaUnitsPerRun;
    if (entry.sideEffectClass !== 'C') hasSideEffectStep = true;
    return {
      plainDescription: entry.plainDescription,
      target: step.target ?? null,
      destination: step.destination ?? null,
      reversible: entry.reversible,
      sideEffectClass: entry.sideEffectClass,
    };
  });

  if (steps.length === 0) reasons.push('EMPTY_PLAN');

  for (const step of steps) {
    const entry = classifyStep(step);
    if (!isKnownTool(step.toolId)) reasons.push('UNKNOWN_TOOL');
    if (entry.sideEffectClass === 'A') reasons.push('CLASS_A');
    if (entry.sideEffectClass === 'B') {
      if (step.ambiguous === true) reasons.push('CLASS_B_AMBIGUOUS');
      if (step.targetUnknown === true) reasons.push('CLASS_B_TARGET_UNKNOWN');
      if (step.overwrite === true) reasons.push('CLASS_B_OVERWRITE');
    }
  }

  const dailyUsed = context.quotaDailyUsedUnits ?? 0;
  if (
    totalQuotaUnits > QUOTA_CONFIRM_THRESHOLD_UNITS ||
    (totalQuotaUnits > 0 && dailyUsed + totalQuotaUnits > QUOTA_CONFIRM_THRESHOLD_UNITS * 4)
  ) {
    reasons.push('QUOTA_LARGE');
  }

  if (context.ambiguousPlan === true && hasSideEffectStep) {
    reasons.push('AMBIGUOUS_PLAN_WITH_SIDE_EFFECT');
  }

  const uniqueReasons = [...new Set(reasons)];
  const confirmationRequired = uniqueReasons.length > 0;

  let action: ConfirmAction = 'execute';
  if (confirmationRequired) action = 'confirm';
  else if (context.ambiguousPlan === true) action = 'clarify';

  return {
    action,
    confirmationRequired,
    strictestClass: strictest,
    reasons: uniqueReasons,
    displayItems,
    interpretationNote: context.interpretationNote ?? null,
    totalQuotaUnits,
    planHash: planHashOf(steps),
  };
}

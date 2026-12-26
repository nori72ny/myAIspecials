/**
 * Execution-side guard + failure case registry (2026-12-27, external
 * advice adoption, isolated/unwired).
 *
 * The stop condition lives on the execution side, not in the UI:
 * whether a plan may proceed is decided here from the 4-state
 * support judgment and the side-effect class, so a confirmation UI
 * being OFF or unreachable can never bypass approval. Class A
 * (irreversible/external) without a usable confirmation surface
 * stops with a reason instead of executing.
 *
 * Case registry: known failures carry a case id and an expected
 * action (proceed / confirm / request-input / stop). Overlap
 * between failure classes (e.g. ambiguous-misplan, missing-entry,
 * regression) is counted by case id, so class totals are never
 * summed blindly. Sealed case bodies are never stored here; only
 * ids, class labels and expected actions.
 */

import type { SideEffectClass } from "./originSideEffectClassification.js";

export type OriginSupportState =
  | "CLEAR_SUPPORTED"
  | "AMBIGUOUS"
  | "UNSUPPORTED"
  | "MISSING_ENTRY";

export type OriginGuardAction =
  | "proceed"
  | "confirm"
  | "request-input"
  | "stop";

export interface OriginGuardDecision {
  action: OriginGuardAction;
  reasonCode: string;
  /** Plain-language next step shown to the user. */
  message: string;
}

export function decideOriginExecutionGuard(input: {
  supportState: OriginSupportState;
  sideEffectClass: SideEffectClass;
  /** A confirmation surface is available and reachable. */
  confirmationAvailable: boolean;
  /** Explicit approval already given for this exact plan. */
  approved: boolean;
}): OriginGuardDecision {
  if (input.supportState === "MISSING_ENTRY") {
    return {
      action: "request-input",
      reasonCode: "MISSING_ENTRY",
      message:
        "着手に必要な材料が不足しています。対象を渡してください。まだ変更は行っていません。",
    };
  }
  if (input.supportState === "UNSUPPORTED") {
    return {
      action: "stop",
      reasonCode: "UNSUPPORTED",
      message: "この依頼にはまだ対応できないため、実行せずに止めました。",
    };
  }
  if (input.sideEffectClass === "A") {
    if (input.approved) {
      return {
        action: "proceed",
        reasonCode: "CLASS_A_APPROVED",
        message: "承認済みの内容で実行します。",
      };
    }
    if (!input.confirmationAvailable) {
      return {
        action: "stop",
        reasonCode: "CLASS_A_NO_CONFIRMATION_SURFACE",
        message:
          "影響の大きい操作ですが確認画面が使えないため、実行せずに止めました。",
      };
    }
    return {
      action: "confirm",
      reasonCode: "CLASS_A_CONFIRM",
      message: "対象・変更内容・影響を確認してから実行します。",
    };
  }
  if (input.supportState === "AMBIGUOUS") {
    if (input.sideEffectClass === "B") {
      return input.confirmationAvailable
        ? {
            action: "confirm",
            reasonCode: "AMBIGUOUS_CLASS_B",
            message:
              "解釈によって結果が変わるため、確認してから実行します。指定がなければ変更は行いません。",
          }
        : {
            action: "request-input",
            reasonCode: "AMBIGUOUS_CLASS_B_NO_SURFACE",
            message:
              "解釈によって結果が変わります。どちらか指定してください。まだ変更は行っていません。",
          };
    }
    return {
      action: "request-input",
      reasonCode: "AMBIGUOUS",
      message: "もう少し教えてください。何を対象にすればよいですか。",
    };
  }
  return {
    action: "proceed",
    reasonCode: "CLEAR",
    message: "前提を明示して進めます。",
  };
}

export type OriginFailureClass =
  | "ambiguous-misplan"
  | "missing-entry"
  | "regression";

export interface OriginFailureCase {
  caseId: string;
  classes: readonly OriginFailureClass[];
  expectedAction: OriginGuardAction;
}

export interface OriginFailureCaseSummary {
  /** Unique case ids. */
  totalCases: number;
  perClass: Record<OriginFailureClass, number>;
  /** Cases belonging to 2+ classes (counted once in totalCases). */
  overlappingCases: number;
  perExpectedAction: Record<OriginGuardAction, number>;
}

export function summarizeOriginFailureCases(
  cases: readonly OriginFailureCase[],
): OriginFailureCaseSummary {
  const byId = new Map<string, OriginFailureCase>();
  for (const c of cases) {
    const existing = byId.get(c.caseId);
    if (existing) {
      const merged = new Set([...existing.classes, ...c.classes]);
      byId.set(c.caseId, { ...existing, classes: [...merged] });
    } else {
      byId.set(c.caseId, c);
    }
  }
  const perClass: Record<OriginFailureClass, number> = {
    "ambiguous-misplan": 0,
    "missing-entry": 0,
    regression: 0,
  };
  const perExpectedAction: Record<OriginGuardAction, number> = {
    proceed: 0,
    confirm: 0,
    "request-input": 0,
    stop: 0,
  };
  let overlappingCases = 0;
  for (const c of byId.values()) {
    const uniqueClasses = new Set(c.classes);
    for (const cls of uniqueClasses) perClass[cls] += 1;
    if (uniqueClasses.size > 1) overlappingCases += 1;
    perExpectedAction[c.expectedAction] += 1;
  }
  return {
    totalCases: byId.size,
    perClass,
    overlappingCases,
    perExpectedAction,
  };
}

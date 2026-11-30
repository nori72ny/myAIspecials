// Progress management table deterministic model (Phase D of the
// analysis/proposal strengthening, ANALYSIS_PROPOSAL_STRENGTHENING_
// 2026-11-30 §1.5).
//
// Until now the progress-table side of the business capability had no
// deterministic model at all: the required columns (項目／担当／期限／
// 状態／次回アクション／停滞日数） existed only as wording in a
// measurement fixture, and stall / overdue detection was left to the
// model. This module is the model half of the fix, built in the same
// shape as the sales KPI engine (OriginSalesKpi.ts): pure functions
// only — no I/O, no clock, no randomness. "Today" is injected by the
// caller as an ISO date string, so every figure is reproducible and
// pinned by unit tests.
//
// Discipline (mirrors the KPI engine):
//  - Missing or unusable input never throws and never gets invented:
//    a structurally unusable request returns a reason code, and a
//    field that cannot be derived for an item is null （未確定）,
//    named in missingFields / invalidFields, never guessed.
//  - Dates are strict YYYY-MM-DD calendar dates. Day differences are
//    computed on UTC epoch days, so results do not depend on the
//    host timezone or on daylight-saving rules.
//  - Stall means: a non-terminal item whose days since its last
//    update EXCEED the threshold (strictly greater — an item exactly
//    at the threshold is not stalled yet). Overdue means: a
//    non-terminal item whose due date is BEFORE today; an item due
//    today is not overdue (0 days over). Completed and cancelled
//    items are terminal: they are never stalled and never overdue.
//  - The default stall threshold (7 days) is a PROVISIONAL
//    placeholder: no playbook figure exists for it yet. It is
//    labelled provisional in every result that uses it, and callers
//    can override it — the same treatment as the provisional grade
//    weights in the KPI engine.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProgressItemStatus = "not-started" | "in-progress" | "on-hold" | "completed" | "cancelled";

export const PROGRESS_STATUS_LABELS: Readonly<Record<ProgressItemStatus, string>> = {
  "not-started": "未着手",
  "in-progress": "進行中",
  "on-hold": "保留",
  completed: "完了",
  cancelled: "中止",
};

const PROGRESS_STATUSES: ReadonlySet<string> = new Set(Object.keys(PROGRESS_STATUS_LABELS));

/** Terminal statuses: no further progress is expected. */
const TERMINAL_STATUSES: ReadonlySet<ProgressItemStatus> = new Set(["completed", "cancelled"]);

export interface ProgressItemInput {
  id: string;
  /** 項目. */
  title: string;
  /** 担当. Absent or blank is reported as a missing field. */
  owner?: string;
  /** 期限, strict YYYY-MM-DD. */
  dueDate?: string;
  status: ProgressItemStatus;
  /** 次回アクション. Required for non-terminal items. */
  nextAction?: string;
  /** 最終更新日, strict YYYY-MM-DD. The basis of 停滞日数. */
  lastUpdatedDate?: string;
}

export type ProgressMissingField = "owner" | "dueDate" | "nextAction" | "lastUpdatedDate";
export type ProgressInvalidField = "dueDate" | "lastUpdatedDate";

export interface ProgressItemEvaluation {
  id: string;
  title: string;
  owner: string | null;
  status: ProgressItemStatus;
  dueDate: string | null;
  nextAction: string | null;
  lastUpdatedDate: string | null;
  /** Days since the last update, for non-terminal items with a
   * usable update date. Clamped at 0 when the update date is today
   * or in the future. Null when not applicable or not derivable. */
  stallDays: number | null;
  /** Days past the due date, for non-terminal items whose due date
   * is today or earlier (0 when due today). Null when the due date
   * is in the future, absent, invalid, or the item is terminal. */
  overdueDays: number | null;
  isStalled: boolean;
  isOverdue: boolean;
  isDueToday: boolean;
  /** Fields the table needs but the input does not carry. nextAction
   * and lastUpdatedDate are only required for non-terminal items. */
  missingFields: readonly ProgressMissingField[];
  /** Fields present but unusable (e.g. a malformed date). Treated as
   * unknown for computation, and named here rather than silently
   * dropped. */
  invalidFields: readonly ProgressInvalidField[];
}

export interface ProgressTableSummary {
  asOfDate: string;
  totalCount: number;
  countsByStatus: Readonly<Record<ProgressItemStatus, number>>;
  /** Non-terminal items (not completed / cancelled). */
  openCount: number;
  stalledCount: number;
  overdueCount: number;
  stalledAndOverdueCount: number;
  dueTodayCount: number;
  /** Non-terminal items whose stall days cannot be derived because
   * the last update date is missing or invalid. */
  stallUnknownCount: number;
  /** Non-terminal items whose overdue state cannot be derived
   * because the due date is missing or invalid. */
  overdueUnknownCount: number;
  itemsWithMissingFieldsCount: number;
  itemsWithInvalidFieldsCount: number;
  stallThresholdDays: number;
  /** True when the provisional default threshold was used. */
  stallThresholdProvisional: boolean;
}

export interface ProgressTableCheck {
  name: "status-counts-sum" | "open-count" | "stalled-list-match" | "overdue-list-match" | "evaluation-count";
  diff: number;
}

export type ProgressTableReason =
  | "INVALID_AS_OF_DATE"
  | "ITEM_ID_MISSING"
  | "ITEM_TITLE_MISSING"
  | "ITEM_STATUS_INVALID";

export type ProgressTableAnalysis =
  | {
      ok: true;
      summary: ProgressTableSummary;
      /** Every item, in input order. */
      items: readonly ProgressItemEvaluation[];
      /** Stalled items, worst first (stall days descending, id
       * ascending as the deterministic tie-break). */
      stalledItems: readonly ProgressItemEvaluation[];
      /** Overdue items, worst first (overdue days descending, id
       * ascending as the deterministic tie-break). */
      overdueItems: readonly ProgressItemEvaluation[];
      checks: readonly ProgressTableCheck[];
      verified: boolean;
    }
  | { ok: false; reason: ProgressTableReason };

// ---------------------------------------------------------------------------
// Stall threshold — provisional placeholder. No playbook figure
// exists yet, so the default is labelled provisional at the point of
// use (same discipline as SALES_GRADE_WEIGHTS_PROVISIONAL).
// ---------------------------------------------------------------------------

export const PROGRESS_STALL_THRESHOLD_DAYS_PROVISIONAL = 7;

// ---------------------------------------------------------------------------
// Dates: strict YYYY-MM-DD on UTC epoch days.
// ---------------------------------------------------------------------------

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MILLIS_PER_DAY = 86_400_000;

/** Epoch day for a strict YYYY-MM-DD string, or null when the value
 * is not a real calendar date in that shape. */
function parseDateToEpochDay(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = DATE_PATTERN.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const roundTrip = new Date(ms);
  if (roundTrip.getUTCFullYear() !== year || roundTrip.getUTCMonth() !== month - 1 || roundTrip.getUTCDate() !== day) {
    return null; // e.g. 2026-02-30 rolls over into March — not a real date
  }
  return ms / MILLIS_PER_DAY;
}

type FieldState =
  | { kind: "present"; raw: string; epochDay: number }
  | { kind: "missing" }
  | { kind: "invalid" };

function classifyDateField(value: string | undefined): FieldState {
  if (typeof value !== "string" || value.trim() === "") return { kind: "missing" };
  const epochDay = parseDateToEpochDay(value);
  if (epochDay === null) return { kind: "invalid" };
  return { kind: "present", raw: value.trim(), epochDay };
}

function blankToNull(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export function analyzeProgressTable(
  items: readonly ProgressItemInput[],
  options: { today: string; stallThresholdDays?: number },
): ProgressTableAnalysis {
  const todayEpochDay = parseDateToEpochDay(options?.today);
  if (todayEpochDay === null) return { ok: false, reason: "INVALID_AS_OF_DATE" };

  for (const item of items) {
    if (typeof item?.id !== "string" || item.id.trim() === "") return { ok: false, reason: "ITEM_ID_MISSING" };
    if (typeof item.title !== "string" || item.title.trim() === "") return { ok: false, reason: "ITEM_TITLE_MISSING" };
    if (!PROGRESS_STATUSES.has(item.status)) return { ok: false, reason: "ITEM_STATUS_INVALID" };
  }

  const override = options.stallThresholdDays;
  const thresholdValid = typeof override === "number" && Number.isFinite(override) && Number.isInteger(override) && override >= 0;
  const stallThresholdDays = thresholdValid ? override : PROGRESS_STALL_THRESHOLD_DAYS_PROVISIONAL;
  const stallThresholdProvisional = !thresholdValid;

  const evaluations: ProgressItemEvaluation[] = items.map((item) => {
    const terminal = TERMINAL_STATUSES.has(item.status);
    const owner = blankToNull(item.owner);
    const nextAction = blankToNull(item.nextAction);
    const due = classifyDateField(item.dueDate);
    const updated = classifyDateField(item.lastUpdatedDate);

    const missingFields: ProgressMissingField[] = [];
    const invalidFields: ProgressInvalidField[] = [];
    if (owner === null) missingFields.push("owner");
    if (due.kind === "missing") missingFields.push("dueDate");
    if (due.kind === "invalid") invalidFields.push("dueDate");
    if (!terminal) {
      if (nextAction === null) missingFields.push("nextAction");
      if (updated.kind === "missing") missingFields.push("lastUpdatedDate");
      if (updated.kind === "invalid") invalidFields.push("lastUpdatedDate");
    }

    let stallDays: number | null = null;
    if (!terminal && updated.kind === "present") {
      stallDays = Math.max(0, todayEpochDay - updated.epochDay);
    }
    let overdueDays: number | null = null;
    let isDueToday = false;
    if (!terminal && due.kind === "present") {
      const diff = todayEpochDay - due.epochDay;
      if (diff >= 0) overdueDays = diff;
      isDueToday = diff === 0;
    }

    return {
      id: item.id,
      title: item.title,
      owner,
      status: item.status,
      dueDate: due.kind === "present" ? due.raw : null,
      nextAction,
      lastUpdatedDate: updated.kind === "present" ? updated.raw : null,
      stallDays,
      overdueDays,
      isStalled: stallDays !== null && stallDays > stallThresholdDays,
      isOverdue: overdueDays !== null && overdueDays > 0,
      isDueToday,
      missingFields,
      invalidFields,
    };
  });

  const countsByStatus: Record<ProgressItemStatus, number> = {
    "not-started": 0,
    "in-progress": 0,
    "on-hold": 0,
    completed: 0,
    cancelled: 0,
  };
  for (const evaluation of evaluations) countsByStatus[evaluation.status] += 1;
  const openCount = evaluations.filter((evaluation) => !TERMINAL_STATUSES.has(evaluation.status)).length;

  const byWorstFirst = (metric: (evaluation: ProgressItemEvaluation) => number | null) =>
    (a: ProgressItemEvaluation, b: ProgressItemEvaluation) =>
      (metric(b) ?? -1) - (metric(a) ?? -1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const stalledItems = evaluations.filter((evaluation) => evaluation.isStalled).sort(byWorstFirst((e) => e.stallDays));
  const overdueItems = evaluations.filter((evaluation) => evaluation.isOverdue).sort(byWorstFirst((e) => e.overdueDays));

  const summary: ProgressTableSummary = {
    asOfDate: options.today.trim(),
    totalCount: evaluations.length,
    countsByStatus,
    openCount,
    stalledCount: stalledItems.length,
    overdueCount: overdueItems.length,
    stalledAndOverdueCount: evaluations.filter((evaluation) => evaluation.isStalled && evaluation.isOverdue).length,
    dueTodayCount: evaluations.filter((evaluation) => evaluation.isDueToday).length,
    stallUnknownCount: evaluations.filter(
      (evaluation) => !TERMINAL_STATUSES.has(evaluation.status) && evaluation.stallDays === null,
    ).length,
    overdueUnknownCount: evaluations.filter(
      (evaluation) => !TERMINAL_STATUSES.has(evaluation.status) && evaluation.dueDate === null,
    ).length,
    itemsWithMissingFieldsCount: evaluations.filter((evaluation) => evaluation.missingFields.length > 0).length,
    itemsWithInvalidFieldsCount: evaluations.filter((evaluation) => evaluation.invalidFields.length > 0).length,
    stallThresholdDays,
    stallThresholdProvisional,
  };

  // Self-verification: each aggregate is re-derived by a second path
  // (status counts summed independently, list lengths against the
  // flag counts) so a future edit that breaks an identity fails
  // loudly here and in the unit tests that pin diff === 0.
  const statusSum = Object.values(countsByStatus).reduce((sum, count) => sum + count, 0);
  const openFromStatuses = countsByStatus["not-started"] + countsByStatus["in-progress"] + countsByStatus["on-hold"];
  const checks: ProgressTableCheck[] = [
    { name: "status-counts-sum", diff: statusSum - summary.totalCount },
    { name: "open-count", diff: openFromStatuses - openCount },
    { name: "stalled-list-match", diff: stalledItems.length - evaluations.filter((e) => e.isStalled).length },
    { name: "overdue-list-match", diff: overdueItems.length - evaluations.filter((e) => e.isOverdue).length },
    { name: "evaluation-count", diff: evaluations.length - items.length },
  ];
  const verified = checks.every((check) => check.diff === 0);

  return { ok: true, summary, items: evaluations, stalledItems, overdueItems, checks, verified };
}

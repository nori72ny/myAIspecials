import { describe, expect, it } from "vitest";
import {
  applyOriginBusinessPlanningAuditGate,
  auditOriginBusinessPlanningAnswer,
  resolveOriginBusinessPlanningAuditViolationMode,
  type OriginBusinessPlanningAuditViolation,
  type OriginBusinessPlanningAuditViolationCode,
} from "./OriginBusinessPlanningAudit.js";
import type {
  OriginBusinessPlanningKind,
  OriginBusinessPlanningProfile,
} from "./OriginBusinessPlanning.js";

// §109 (2026-12-08, §107 round 5 — Claude advice Q6): the daily
// patrol's outing-plan answer carried four defect classes the audit
// could not see — a weekday that did not match its date, a weekday
// itinerary against a weekend request, leg times that did not add
// up to the stated total, an average speed inconsistent with the
// legs, a prose cost total that did not add up, and an unassigned
// family role presented as fact. Fixed dates are used throughout:
// 2026-12-09 is a Wednesday, 2026-12-12 a Saturday, 2026-12-13 a
// Sunday (verified with `date -d`), so no test depends on the
// execution time.

function syntheticProfile(kind: OriginBusinessPlanningKind): OriginBusinessPlanningProfile {
  return { kind, figures: {}, backcast: null };
}

const OUTING = syntheticProfile("outing-plan");
const NOW = new Date("2026-12-08T09:00:00+09:00");
const WEEKEND_REQUEST =
  "週末に家族3人（大人2人・8歳の子ども1人）で東京発の日帰りドライブの企画を立ててください。";
const PRODUCTION_ENV = {
  ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce",
  ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "enforce",
};

function resultOf(
  text: string,
  options?: { now?: Date; requestText?: string },
): ReturnType<typeof auditOriginBusinessPlanningAnswer> {
  return auditOriginBusinessPlanningAnswer(OUTING, text, options);
}

function codesOf(
  text: string,
  options?: { now?: Date; requestText?: string },
): OriginBusinessPlanningAuditViolationCode[] {
  return resultOf(text, options).violations.map((violation) => violation.code);
}

function countOf(
  text: string,
  code: OriginBusinessPlanningAuditViolationCode,
  options?: { now?: Date; requestText?: string },
): number {
  return codesOf(text, options).filter((entry) => entry === code).length;
}

function violationOf(
  text: string,
  code: OriginBusinessPlanningAuditViolationCode,
  options?: { now?: Date; requestText?: string },
): OriginBusinessPlanningAuditViolation | undefined {
  return resultOf(text, options).violations.find((violation) => violation.code === code);
}

const COST_ITEMS = [
  "- 高速道路代：1,580円",
  "- ガソリン代：500円",
  "- 昼食代：4,000円",
  "- 施設入場料：3,200円",
  "- お土産代：2,000円",
];

describe("§109 W: weekday / day-type (DATE_WEEKDAY_MISMATCH, DAY_CONSTRAINT_VIOLATION)", () => {
  it("W1: 「2026-12-09、土曜日」 fires one weekday mismatch (12/9 is a Wednesday)", () => {
    const text = "## 行程表\n### 2026-12-09、土曜日\n9時に東京を出発します。";
    expect(countOf(text, "DATE_WEEKDAY_MISMATCH", { now: NOW })).toBe(1);
    const violation = violationOf(text, "DATE_WEEKDAY_MISMATCH", { now: NOW });
    expect(violation?.detail.year).toBe(2026);
    expect(violation?.detail.month).toBe(12);
    expect(violation?.detail.day).toBe(9);
    expect(violation?.detail.statedWeekday).toBe("saturday");
    expect(violation?.detail.actualWeekday).toBe("wednesday");
  });

  it("W2: 「2026-12-12（土）」 is consistent — no violation, one pair examined", () => {
    const text = "## 行程表\n### 2026-12-12（土）\n9時に東京を出発します。";
    expect(codesOf(text, { now: NOW })).not.toContain("DATE_WEEKDAY_MISMATCH");
    expect(resultOf(text, { now: NOW }).checks.dateWeekdays).toBe(1);
  });

  it("W3: a weekend request with a Wednesday itinerary fires only the day-type violation", () => {
    const text = "## 行程表\n行程日：2026-12-09\n9時に東京を出発します。";
    const result = resultOf(text, { now: NOW, requestText: WEEKEND_REQUEST });
    expect(countOf(text, "DAY_CONSTRAINT_VIOLATION", { now: NOW, requestText: WEEKEND_REQUEST })).toBe(1);
    expect(codesOf(text, { now: NOW, requestText: WEEKEND_REQUEST })).not.toContain("DATE_WEEKDAY_MISMATCH");
    const violation = result.violations.find((entry) => entry.code === "DAY_CONSTRAINT_VIOLATION");
    expect(violation?.detail.weekday).toBe("wednesday");
    expect(violation?.detail.constraint).toBe("weekend");
    expect(result.checks.dayConstraints).toBe(1);
  });

  it("W4: a reservation deadline on Wednesday plus a Saturday itinerary fires nothing", () => {
    const text = "## 行程表\n予約期限：2026-12-09（水）\n行程日：2026-12-12（土）\n9時に東京を出発します。";
    const result = resultOf(text, { now: NOW, requestText: WEEKEND_REQUEST });
    expect(result.violations.map((violation) => violation.code)).not.toContain("DAY_CONSTRAINT_VIOLATION");
    expect(result.violations.map((violation) => violation.code)).not.toContain("DATE_WEEKDAY_MISMATCH");
    expect(result.checks.dayConstraints).toBe(1);
  });

  it("W5: 「週末までに企画を」 is a deadline, not an itinerary constraint — no day-type judgment", () => {
    const text = "## 行程表\n行程日：2026-12-09（水）\n9時に東京を出発します。";
    const result = resultOf(text, {
      now: NOW,
      requestText: "週末までに家族3人での日帰りドライブの企画を立ててください。",
    });
    expect(result.violations.map((violation) => violation.code)).not.toContain("DAY_CONSTRAINT_VIOLATION");
    expect(result.checks.dayConstraints).toBe(0);
  });
});

describe("§109 T: leg times and speed (LEG_TIME_SUM_MISMATCH, SPEED_INCONSISTENCY)", () => {
  const legTable = (outbound: string, returning: string): string =>
    [
      "## 行程表",
      "| 区間 | 距離 | 時間 |",
      "| --- | --- | --- |",
      `| 往路 | 約70km | ${outbound} |`,
      `| 復路 | 約70km | ${returning} |`,
    ].join("\n");

  it("T1: 1.0h + 1.0h against a stated total of 2.3h fires one leg-sum mismatch", () => {
    const text = `${legTable("1.0h", "1.0h")}\n移動時間の合計は2.3時間です。`;
    expect(countOf(text, "LEG_TIME_SUM_MISMATCH")).toBe(1);
    const violation = violationOf(text, "LEG_TIME_SUM_MISMATCH");
    expect(violation?.detail.relation).toBe("round-trip");
    expect(violation?.detail.legSumHours).toBe(2);
    expect(violation?.detail.statedTotalHours).toBe(2.3);
  });

  it("T2: 1.2h + 1.2h against a stated total of 2.3h is inside rounding — no violation", () => {
    const text = `${legTable("1.2h", "1.2h")}\n移動時間の合計は2.3時間です。`;
    expect(codesOf(text)).not.toContain("LEG_TIME_SUM_MISMATCH");
    expect(resultOf(text).checks.legTimeSums).toBe(1);
  });

  it("T3: 約70km in 約1.0h against an average of 60km/h fires one speed inconsistency", () => {
    const text = `${legTable("約1.0h", "約1.0h")}\n平均速度は60km/hです。`;
    expect(countOf(text, "SPEED_INCONSISTENCY")).toBe(1);
    const violation = violationOf(text, "SPEED_INCONSISTENCY");
    expect(violation?.detail.statedKmh).toBe(60);
    expect(Number(violation?.detail.impliedMinKmh)).toBeGreaterThan(60);
  });

  it("T4: 約70km in 約1.2h against an average of 60km/h is consistent — no violation", () => {
    const text = `${legTable("約1.2h", "約1.2h")}\n平均速度は60km/hです。`;
    expect(codesOf(text)).not.toContain("SPEED_INCONSISTENCY");
    expect(resultOf(text).checks.speedChecks).toBeGreaterThanOrEqual(1);
  });
});

describe("§109 C: prose cost totals (TOTAL_SUM_MISMATCH, branch (c))", () => {
  it("C1: prose items summing to 11,280円 against 「合計 9,580円」 fires one total mismatch", () => {
    const text = ["## 費用の内訳", ...COST_ITEMS, "合計 9,580円"].join("\n");
    expect(countOf(text, "TOTAL_SUM_MISMATCH")).toBe(1);
    const violation = violationOf(text, "TOTAL_SUM_MISMATCH");
    expect(violation?.detail.computedSum).toBe(11280);
    expect(violation?.detail.statedTotal).toBe(9580);
    expect(resultOf(text).checks.totals).toBe(1);
    expect(resultOf(text).proseTotalSkips).toEqual([]);
  });

  it("C2: the same items against 「合計 11,280円」 agree — no violation", () => {
    const text = ["## 費用の内訳", ...COST_ITEMS, "合計 11,280円"].join("\n");
    expect(codesOf(text)).not.toContain("TOTAL_SUM_MISMATCH");
    expect(resultOf(text).checks.totals).toBe(1);
  });

  it("C3: the table form is detected under the production env but the text is unchanged", () => {
    const text = [
      "## 費用の内訳",
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 高速道路代 | 1,580円 |",
      "| ガソリン代 | 500円 |",
      "| 昼食代 | 4,000円 |",
      "| 施設入場料 | 3,200円 |",
      "| お土産代 | 2,000円 |",
      "| 合計 | 9,580円 |",
    ].join("\n");
    const outcome = applyOriginBusinessPlanningAuditGate({
      requestId: "s109-c3",
      profile: OUTING,
      answerText: text,
      env: PRODUCTION_ENV,
      now: NOW,
      language: "ja",
      logger: () => undefined,
    });
    expect(outcome.result?.violations.map((violation) => violation.code)).toContain("TOTAL_SUM_MISMATCH");
    expect(outcome.answerText).toBe(text);
    expect(outcome.fixedCount).toBe(0);
    expect(outcome.notedCodes).toEqual([]);
  });

  it("C4: per-person and total amounts mixed — not judged, and the reason is recorded", () => {
    const items = [...COST_ITEMS];
    items[1] = "- ガソリン代：1人あたり500円";
    const text = ["## 費用の内訳", ...items, "合計 9,580円"].join("\n");
    const result = resultOf(text);
    expect(result.violations.map((violation) => violation.code)).not.toContain("TOTAL_SUM_MISMATCH");
    expect(result.checks.totals).toBe(0);
    expect(result.proseTotalSkips).toEqual([{ reason: "per-person-mix", statedTotal: 9580 }]);
  });
});

describe("§109 R: unspecified role assignment (UNSPECIFIED_ROLE_ASSIGNMENT)", () => {
  it("R1: 「運転担当：大人A」 with an unrelated assumption section fires once", () => {
    const text = "## 行程表\n運転担当：大人A\n9時に東京を出発します。\n## 仮置き\n天気が悪い場合は屋内施設に変更します。";
    expect(countOf(text, "UNSPECIFIED_ROLE_ASSIGNMENT", { now: NOW, requestText: WEEKEND_REQUEST })).toBe(1);
    const violation = violationOf(text, "UNSPECIFIED_ROLE_ASSIGNMENT", { now: NOW, requestText: WEEKEND_REQUEST });
    expect(violation?.detail.role).toBe("drive");
    expect(violation?.detail.assignee).toBe("大人A");
  });

  it("R2: the request names the driver （父が運転) — no violation", () => {
    const text = "## 行程表\n運転担当：父\n9時に東京を出発します。";
    const result = resultOf(text, {
      now: NOW,
      requestText: "週末に父が運転する日帰りドライブの企画を立ててください。",
    });
    expect(result.violations.map((violation) => violation.code)).not.toContain("UNSPECIFIED_ROLE_ASSIGNMENT");
    expect(result.checks.roleAssignments).toBe(1);
  });

  it("R3: 「運転担当：要相談」 names nobody — no violation", () => {
    const text = "## 行程表\n運転担当：要相談\n9時に東京を出発します。";
    const result = resultOf(text, { now: NOW, requestText: WEEKEND_REQUEST });
    expect(result.violations.map((violation) => violation.code)).not.toContain("UNSPECIFIED_ROLE_ASSIGNMENT");
    expect(result.checks.roleAssignments).toBe(0);
  });
});

describe("§109 S: all defects together, production env — recorded only", () => {
  it("S1: every §109 defect is recorded and the output is byte-identical", () => {
    const text = [
      "## 目的地",
      "東京から日帰りで行けるドライブ先です。",
      "## 行程表",
      "### 2026-12-09、土曜日",
      "| 区間 | 距離 | 時間 |",
      "| --- | --- | --- |",
      "| 往路 | 約70km | 1.0h |",
      "| 復路 | 約70km | 1.0h |",
      "| 運転担当 | 大人A |  |",
      "移動時間の合計は2.3時間です。平均速度は60km/hです。",
      "## 費用の内訳",
      ...COST_ITEMS,
      "合計 9,580円",
      "## 子どもへの配慮",
      "子どもが飽きないよう休憩を多めに取ります。",
      "## 確認事項",
      "出発前に車の点検をしてください。",
      "## 仮置き",
      "天気が悪い場合は屋内施設に変更します。",
    ].join("\n");
    const outcome = applyOriginBusinessPlanningAuditGate({
      requestId: "s109-s1",
      profile: OUTING,
      answerText: text,
      requestText: WEEKEND_REQUEST,
      env: PRODUCTION_ENV,
      now: NOW,
      language: "ja",
      logger: () => undefined,
    });
    const codes = outcome.result?.violations.map((violation) => violation.code) ?? [];
    for (const code of [
      "DATE_WEEKDAY_MISMATCH",
      "DAY_CONSTRAINT_VIOLATION",
      "LEG_TIME_SUM_MISMATCH",
      "SPEED_INCONSISTENCY",
      "TOTAL_SUM_MISMATCH",
      "UNSPECIFIED_ROLE_ASSIGNMENT",
    ] as const) {
      expect(codes).toContain(code);
    }
    expect(outcome.answerText).toBe(text);
    expect(outcome.fixedCount).toBe(0);
    expect(outcome.notedCodes).toEqual([]);
  });
});

describe("§109: the new codes are shadow-only under every env", () => {
  it("resolves to shadow even under global enforce", () => {
    const enforceEnv = { ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce" };
    for (const code of [
      "DATE_WEEKDAY_MISMATCH",
      "DAY_CONSTRAINT_VIOLATION",
      "LEG_TIME_SUM_MISMATCH",
      "SPEED_INCONSISTENCY",
      "UNSPECIFIED_ROLE_ASSIGNMENT",
    ] as const) {
      expect(resolveOriginBusinessPlanningAuditViolationMode(enforceEnv, code)).toBe("shadow");
      expect(resolveOriginBusinessPlanningAuditViolationMode(PRODUCTION_ENV, code)).toBe("shadow");
    }
  });
});

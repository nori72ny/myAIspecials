import { describe, expect, it } from "vitest";
import {
  applyOriginBusinessPlanningAuditGate,
  auditOriginBusinessPlanningAnswer,
  type OriginBusinessPlanningAuditViolation,
  type OriginBusinessPlanningAuditViolationCode,
} from "./OriginBusinessPlanningAudit.js";
import type {
  OriginBusinessPlanningKind,
  OriginBusinessPlanningProfile,
} from "./OriginBusinessPlanning.js";

// §107 DR-P90 (2026-12-07): the weekly production inspection's Q3
// planning answer carried three defect classes the audit could not
// see — a distance limit contradicted by its own legs, deadline
// dates whose relative labels were false, and an owner table the
// owner check could not read. Fixed cases for the three checks
// added on the external design advice (A-1/A-2/A-3), plus the
// distance dimension in the formula check.

function syntheticProfile(kind: OriginBusinessPlanningKind): OriginBusinessPlanningProfile {
  return { kind, figures: {}, backcast: null };
}

function violationsOf(
  text: string,
  options?: { now?: Date },
): readonly OriginBusinessPlanningAuditViolation[] {
  return auditOriginBusinessPlanningAnswer(syntheticProfile("proposal-outline"), text, options).violations;
}

function codesOf(text: string, options?: { now?: Date }): OriginBusinessPlanningAuditViolationCode[] {
  return violationsOf(text, options).map((violation) => violation.code);
}

const BASE_NOW = new Date("2026-12-07T00:00:00+09:00");

describe("limit-vs-breakdown constraint check (A-1)", () => {
  it("fires on the Q3 shape: a 200km round-trip limit against 150km + 150km legs", () => {
    const violations = violationsOf(
      "走行可能距離の上限は200km（往復）です。往路は150km、復路は150kmを予定しています。",
    );
    const violation = violations.find((entry) => entry.code === "DISTANCE_LIMIT_EXCEEDED");
    expect(violation).toBeDefined();
    expect(violation?.detail.dimension).toBe("distance");
    expect(violation?.detail.relation).toBe("round-trip");
    expect(violation?.detail.limitKm).toBe(200);
    expect(violation?.detail.sumKm).toBe(300);
  });

  it("does not fire when the legs fit the limit", () => {
    const result = auditOriginBusinessPlanningAnswer(
      syntheticProfile("proposal-outline"),
      "走行可能距離の上限は300km（往復）です。往路は150km、復路は140kmを予定しています。",
    );
    expect(result.violations.map((violation) => violation.code)).not.toContain("DISTANCE_LIMIT_EXCEEDED");
    expect(result.checks.limitConstraints).toBeGreaterThanOrEqual(1);
  });

  it("never sums candidate distances that carry no leg or total label", () => {
    const result = auditOriginBusinessPlanningAnswer(
      syntheticProfile("proposal-outline"),
      "候補Aまでは120km、候補Bまでは150kmです。走行距離の上限は200kmです。",
    );
    expect(result.violations.map((violation) => violation.code)).not.toContain("DISTANCE_LIMIT_EXCEEDED");
    expect(result.checks.limitConstraints).toBe(0);
  });

  it("compares a stated total against the limit", () => {
    const violations = violationsOf("合計の走行距離は320kmです。走行距離の上限は300kmです。");
    const violation = violations.find((entry) => entry.code === "DISTANCE_LIMIT_EXCEEDED");
    expect(violation).toBeDefined();
    expect(violation?.detail.relation).toBe("total");
    expect(violation?.detail.sumKm).toBe(320);
  });

  it("treats a limit whose line says 片道 as governing a single leg", () => {
    const violations = violationsOf("片道の上限は100kmです。往路は150km、復路は90kmを予定しています。");
    const violation = violations.find((entry) => entry.code === "DISTANCE_LIMIT_EXCEEDED");
    expect(violation).toBeDefined();
    expect(violation?.detail.relation).toBe("outbound");
    expect(violation?.detail.sumKm).toBe(150);
  });

  it("checks duration limits in minutes (legs stated in 時間/分)", () => {
    const violations = violationsOf("運転時間の上限は3時間です。往路は2時間、復路は1時間30分を予定しています。");
    const violation = violations.find((entry) => entry.code === "DISTANCE_LIMIT_EXCEEDED");
    expect(violation).toBeDefined();
    expect(violation?.detail.dimension).toBe("duration");
    expect(violation?.detail.limitMinutes).toBe(180);
    expect(violation?.detail.sumMinutes).toBe(210);
  });

  it("recomputes a formula stated over kilometres (the distance dimension)", () => {
    expect(codesOf("片道150km × 2 = 300kmが往復の距離です。")).not.toContain("FORMULA_RESULT_MISMATCH");
    const violations = violationsOf("片道150km × 2 = 250kmが往復の距離です。");
    const violation = violations.find((entry) => entry.code === "FORMULA_RESULT_MISMATCH");
    expect(violation).toBeDefined();
    expect(violation?.detail.dimension).toBe("distance");
  });

  it("surfaces in the enforce-mode disclosure note", () => {
    const outcome = applyOriginBusinessPlanningAuditGate({
      requestId: "s107-distance",
      profile: syntheticProfile("proposal-outline"),
      answerText: "走行可能距離の上限は200km（往復）です。往路は150km、復路は150kmを予定しています。",
      env: { ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce" },
      logger: () => {},
    });
    expect(outcome.notedCodes).toContain("DISTANCE_LIMIT_EXCEEDED");
    expect(outcome.answerText).toContain("上限を超えています");
  });
});

describe("deadline-label check (A-2)", () => {
  it("fires on 2026-12-15 labelled 1週間以内 (8 days after the base day)", () => {
    const violations = violationsOf("期限は2026年12月15日（1週間以内）です。", { now: BASE_NOW });
    const violation = violations.find((entry) => entry.code === "DEADLINE_LABEL_MISMATCH");
    expect(violation).toBeDefined();
    expect(violation?.detail.label).toBe("1週間以内");
    expect(violation?.detail.daysFromBase).toBe(8);
  });

  it("fires on 2026-12-20 labelled 3日前 (a future date with a past label)", () => {
    const violations = violationsOf("2026年12月20日（3日前）までに確認します。", { now: BASE_NOW });
    const violation = violations.find((entry) => entry.code === "DEADLINE_LABEL_MISMATCH");
    expect(violation).toBeDefined();
    expect(violation?.detail.daysFromBase).toBe(13);
  });

  it("does not fire on 2026-12-10 labelled 2週間以内 (3 days after, inside the span)", () => {
    // The weekly report's first reading called this date an error
    // too; it is consistent (3 <= 14), and the check must not flag
    // it (external advice correction, 2026-12-07).
    const result = auditOriginBusinessPlanningAnswer(
      syntheticProfile("proposal-outline"),
      "期限は2026年12月10日（2週間以内）です。",
      { now: BASE_NOW },
    );
    expect(result.violations.map((violation) => violation.code)).not.toContain("DEADLINE_LABEL_MISMATCH");
    expect(result.checks.deadlineLabels).toBe(1);
  });

  it("accepts exact labels: 1週間後 at +7 days and 3日前 at -3 days", () => {
    expect(codesOf("期限は2026年12月14日（1週間後）です。", { now: BASE_NOW })).not.toContain(
      "DEADLINE_LABEL_MISMATCH",
    );
    expect(codesOf("基準日は2026年12月4日（3日前）です。", { now: BASE_NOW })).not.toContain(
      "DEADLINE_LABEL_MISMATCH",
    );
    expect(codesOf("期限は2026年12月13日（1週間後）です。", { now: BASE_NOW })).toContain(
      "DEADLINE_LABEL_MISMATCH",
    );
  });

  it("reports a month-based label as unverifiable instead of passing it", () => {
    const violations = violationsOf("期限は2027年3月31日（3か月以内）です。", { now: BASE_NOW });
    const violation = violations.find((entry) => entry.code === "DEADLINE_LABEL_UNVERIFIABLE");
    expect(violation).toBeDefined();
    expect(violation?.detail.label).toBe("3か月以内");
  });

  it("examines nothing without a base date or without a label", () => {
    const noNow = auditOriginBusinessPlanningAnswer(
      syntheticProfile("proposal-outline"),
      "期限は2026年12月15日（1週間以内）です。",
    );
    expect(noNow.checks.deadlineLabels).toBe(0);
    const noLabel = auditOriginBusinessPlanningAnswer(
      syntheticProfile("proposal-outline"),
      "期限は2026年12月15日です。",
      { now: BASE_NOW },
    );
    expect(noLabel.checks.deadlineLabels).toBe(0);
    expect(noLabel.violations.map((violation) => violation.code)).not.toContain("DEADLINE_LABEL_MISMATCH");
  });
});

describe("owner table form (A-3)", () => {
  it("counts a table whose 担当 column carries concrete values (the Q3 shape)", () => {
    const text = [
      "| 項目 | 担当 | 期限 |",
      "| --- | --- | --- |",
      "| 施設の予約 | 父 | 2026年12月10日 |",
      "| 当日の運転 | 母 | 当日 |",
    ].join("\n");
    expect(codesOf(text)).not.toContain("OWNER_MISSING");
  });

  it("counts a 役割 column the same way", () => {
    const text = ["| 役割 | 内容 |", "| --- | --- |", "| 運転担当 | 父 |", "| 予約担当 | 母 |"].join("\n");
    expect(codesOf(text)).not.toContain("OWNER_MISSING");
  });

  it("does not count a column whose values are all 未定/TBD", () => {
    const text = ["| 項目 | 担当 |", "| --- | --- |", "| 施設の予約 | 未定 |", "| 当日の運転 | TBD |"].join("\n");
    expect(codesOf(text)).toContain("OWNER_MISSING");
  });

  it("keeps the assignment-form design: a general noun mention never counts", () => {
    expect(codesOf("担当者のフォローアップを丁寧に行います。")).toContain("OWNER_MISSING");
  });

  it("does not mistake the premise table for an owner table", () => {
    const text = [
      "| 指標 | 値 | 単位 | 種別 | 根拠 |",
      "| --- | --- | --- | --- | --- |",
      "| 予算 | 15000 | 円 | 仮置き | 標準的な日帰り費用 |",
    ].join("\n");
    expect(codesOf(text)).toContain("OWNER_MISSING");
  });
});

describe("assumption labelling common to every planning kind (A-4)", () => {
  it("fires ASSUMPTION_LABELLING_MISSING for proposal-outline when nothing is labelled", () => {
    // Before §107, proposal-outline carried no 仮置き part, so this
    // signal could not fire for the kind the Q3 answer used.
    expect(codesOf("目的とゴール: 売上拡大。対象: 中小企業。提供価値: 効率化。リスクと代替案: 遅延。次の一手: 担当：営業部、期限は2026年12月20日。")).toContain(
      "ASSUMPTION_LABELLING_MISSING",
    );
  });

  it("does not fire when an assumption is labelled", () => {
    expect(
      codesOf("目的とゴール: 売上拡大。対象: 中小企業。提供価値: 効率化。リスクと代替案: 遅延。次の一手: 担当：営業部、期限は2026年12月20日。予算は仮置き（仮定）として15,000円を置く。"),
    ).not.toContain("ASSUMPTION_LABELLING_MISSING");
  });
});

describe("outing-plan parts (A-5)", () => {
  const outingProfile: OriginBusinessPlanningProfile = { kind: "outing-plan", figures: {}, backcast: null };

  it("accepts an answer carrying every outing part", () => {
    const text = [
      "目的地: 箱根（候補の中で子どもの滞在設備が最も整っているため）",
      "行程表: 9:00 出発、11:00 到着、12:00 昼食、15:00 帰路、17:30 帰宅",
      "費用の内訳: ガソリン代 3,000円、高速代 2,500円、合計 5,500円",
      "子どもへの配慮: 1時間ごとに休憩を入れる",
      "確認事項: 駐車場の予約可否",
      "予算は仮置き（仮定）として15,000円を置く",
    ].join("\n");
    const result = auditOriginBusinessPlanningAnswer(outingProfile, text);
    expect(result.violations.filter((violation) => violation.code === "REQUIRED_PART_MISSING")).toEqual([]);
    expect(result.violations.map((violation) => violation.code)).not.toContain("ASSUMPTION_LABELLING_MISSING");
    // Not an execution-plan kind: no owner/deadline demand.
    expect(result.violations.map((violation) => violation.code)).not.toContain("OWNER_MISSING");
    expect(result.violations.map((violation) => violation.code)).not.toContain("DEADLINE_MISSING");
  });

  it("reports a missing timetable as a missing part", () => {
    const text = [
      "目的地: 箱根",
      "費用の内訳: 合計 5,500円",
      "子どもへの配慮: 休憩を多めに入れる",
      "確認事項: 駐車場の予約可否",
      "予算は仮置き（仮定）として15,000円を置く",
    ].join("\n");
    const result = auditOriginBusinessPlanningAnswer(outingProfile, text);
    const missing = result.violations
      .filter((violation) => violation.code === "REQUIRED_PART_MISSING")
      .map((violation) => violation.detail.part);
    expect(missing).toContain("行程表");
  });
});

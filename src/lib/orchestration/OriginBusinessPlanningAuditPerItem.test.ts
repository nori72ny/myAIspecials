import { describe, expect, it } from "vitest";
import {
  applyOriginBusinessPlanningAuditGate,
  auditOriginBusinessPlanningAnswer,
  resolveOriginBusinessPlanningAuditItemMode,
  resolveOriginBusinessPlanningAuditViolationMode,
} from "./OriginBusinessPlanningAudit.js";
import type {
  OriginBusinessPlanningKind,
  OriginBusinessPlanningProfile,
} from "./OriginBusinessPlanning.js";

// §107 F3 (2026-12-07, owner-approved per-item stage 2): the
// deadline-label and distance items enforce ahead of the rest.
// The matrix pinned here: item switch > global mode; an unset item
// follows the global mode; an invalid item value fails closed to
// shadow for that item; unregistered/monotonicity codes never
// enforce. Boundary cases for the label check itself (the exact
// 7th day, the JST day boundary, the year crossing) are pinned at
// the audit level below.

function syntheticProfile(kind: OriginBusinessPlanningKind): OriginBusinessPlanningProfile {
  return { kind, figures: {}, backcast: null };
}

const NOW = new Date("2026-12-07T00:00:00+09:00");
const DEADLINE_ANSWER = "準備は2026年12月15日（1週間以内）に終わらせます。";
const FORMULA_ANSWER = "必要な商談数：60件（120件 ÷ 20%）";
const DISTANCE_ANSWER = "走行可能距離の上限は200km（往復）です。往路は150km、復路は150kmを予定しています。";
const COMBINED_ANSWER = `${DEADLINE_ANSWER}\n${FORMULA_ANSWER}`;

function gate(answerText: string, env: NodeJS.ProcessEnv) {
  return applyOriginBusinessPlanningAuditGate({
    requestId: "per-item-test",
    profile: syntheticProfile("proposal-outline"),
    answerText,
    env,
    now: NOW,
    language: "ja",
    logger: () => undefined,
  });
}

describe("per-item mode resolution (§107 F3)", () => {
  it("lets an item switch override the global mode in both directions", () => {
    expect(resolveOriginBusinessPlanningAuditItemMode({}, "deadline-label")).toBe("shadow");
    expect(resolveOriginBusinessPlanningAuditItemMode(
      { ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce" }, "deadline-label",
    )).toBe("enforce");
    expect(resolveOriginBusinessPlanningAuditItemMode(
      { ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce" }, "deadline-label",
    )).toBe("enforce");
    expect(resolveOriginBusinessPlanningAuditItemMode(
      {
        ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce",
        ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "shadow",
      },
      "deadline-label",
    )).toBe("shadow");
  });

  it("fails closed to shadow on an invalid item value, even under global enforce", () => {
    expect(resolveOriginBusinessPlanningAuditItemMode(
      {
        ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce",
        ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "ENFORCE",
      },
      "deadline-label",
    )).toBe("shadow");
    expect(resolveOriginBusinessPlanningAuditItemMode(
      { ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "on" }, "distance",
    )).toBe("shadow");
  });

  it("pins monotonicity to shadow and keeps every registered code mapped", () => {
    expect(resolveOriginBusinessPlanningAuditViolationMode(
      { ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce" }, "MONOTONICITY_MISMATCH",
    )).toBe("shadow");
    expect(resolveOriginBusinessPlanningAuditViolationMode(
      { ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce" }, "DEADLINE_LABEL_MISMATCH",
    )).toBe("enforce");
    expect(resolveOriginBusinessPlanningAuditViolationMode(
      { ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce" }, "DISTANCE_LIMIT_EXCEEDED",
    )).toBe("shadow");
  });
});

describe("per-item enforcement at the gate (§107 F3)", () => {
  it("global shadow + deadline-label enforce: the specific note is appended, nothing else changes", () => {
    const outcome = gate(DEADLINE_ANSWER, { ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce" });
    expect(outcome.mode).toBe("shadow");
    expect(outcome.notedCodes).toContain("DEADLINE_LABEL_MISMATCH");
    expect(outcome.answerText).toContain("期限の日付と目安の表示が合っていない可能性があります");
    expect(outcome.answerText).toContain("『12月15日』は『1週間以内』ではなく、基準日から8日後にあたります");
    expect(outcome.answerText).toContain("日付を基準にご確認ください。");
    // The label itself is never rewritten (that step needs its own approval).
    expect(outcome.answerText).toContain(DEADLINE_ANSWER);
  });

  it("global shadow + deadline-label enforce: a formula slip in the same answer is neither fixed nor noted", () => {
    const outcome = gate(COMBINED_ANSWER, { ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce" });
    expect(outcome.answerText).toContain("必要な商談数：60件（120件 ÷ 20%）");
    expect(outcome.fixedCount).toBe(0);
    expect(outcome.notedCodes).not.toContain("FORMULA_RESULT_MISMATCH");
    expect(outcome.notedCodes).toContain("DEADLINE_LABEL_MISMATCH");
  });

  it("global enforce + deadline-label shadow: the formula is fixed, the label is not noted", () => {
    const outcome = gate(COMBINED_ANSWER, {
      ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "shadow",
    });
    expect(outcome.answerText).toContain("必要な商談数：600件（120件 ÷ 20%）");
    expect(outcome.fixedCount).toBe(1);
    expect(outcome.notedCodes).not.toContain("DEADLINE_LABEL_MISMATCH");
    expect(outcome.answerText).not.toContain("期限の日付と目安の表示が合っていない");
  });

  it("global enforce + distance shadow: the distance violation is not noted", () => {
    const outcome = gate(DISTANCE_ANSWER, {
      ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "shadow",
    });
    expect(outcome.notedCodes).not.toContain("DISTANCE_LIMIT_EXCEEDED");
    expect(outcome.answerText).not.toContain("距離や時間の上限と、内訳の合計が一致していません");
    // The violation is still detected and reported in the result.
    expect(outcome.remainingViolations.map((violation) => violation.code)).toContain("DISTANCE_LIMIT_EXCEEDED");
  });

  it("global shadow + distance enforce: the distance note is appended on its own", () => {
    const outcome = gate(DISTANCE_ANSWER, { ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "enforce" });
    expect(outcome.notedCodes).toContain("DISTANCE_LIMIT_EXCEEDED");
    expect(outcome.answerText).toContain("距離や時間の上限と、内訳の合計が一致していません");
  });

  it("an invalid item value keeps the gate in shadow for that item", () => {
    const outcome = gate(DEADLINE_ANSWER, { ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "ENFORCE" });
    expect(outcome.answerText).toBe(DEADLINE_ANSWER);
    expect(outcome.notedCodes).toEqual([]);
  });

  it("item unset + global enforce: the deadline label is noted (follows the global mode)", () => {
    const outcome = gate(DEADLINE_ANSWER, { ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce" });
    expect(outcome.notedCodes).toContain("DEADLINE_LABEL_MISMATCH");
    expect(outcome.answerText).toContain("『12月15日』は『1週間以内』ではなく、基準日から8日後にあたります");
  });

  it("no switches at all: the answer is delivered unchanged (stage-1 behaviour)", () => {
    const outcome = gate(COMBINED_ANSWER, {});
    expect(outcome.answerText).toBe(COMBINED_ANSWER);
    expect(outcome.notedCodes).toEqual([]);
    expect(outcome.fixedCount).toBe(0);
  });
});

describe("deadline-label boundaries (§107 F3)", () => {
  function codes(text: string, now: Date) {
    return auditOriginBusinessPlanningAnswer(syntheticProfile("proposal-outline"), text, { now })
      .violations.map((violation) => violation.code);
  }

  it("treats the 7th day as inside 「1週間以内」 and the 8th as outside", () => {
    expect(codes("期限は2026年12月14日（1週間以内）です。", NOW)).not.toContain("DEADLINE_LABEL_MISMATCH");
    expect(codes("期限は2026年12月15日（1週間以内）です。", NOW)).toContain("DEADLINE_LABEL_MISMATCH");
  });

  it("uses the JST calendar day at the day boundary", () => {
    // 2026-12-07T15:30Z is 2026-12-08 00:30 in JST: the base day
    // has already rolled over, so 12/15 is exactly 7 days out.
    expect(codes("期限は2026年12月15日（1週間以内）です。", new Date("2026-12-07T15:30:00Z")))
      .not.toContain("DEADLINE_LABEL_MISMATCH");
    // 2026-12-07T14:59Z is still 23:59 JST on 12/7: 8 days out.
    expect(codes("期限は2026年12月15日（1週間以内）です。", new Date("2026-12-07T14:59:00Z")))
      .toContain("DEADLINE_LABEL_MISMATCH");
  });

  it("crosses the year boundary by day count", () => {
    const newYearNow = new Date("2026-12-30T00:00:00+09:00");
    expect(codes("期限は2027年1月5日（1週間以内）です。", newYearNow)).not.toContain("DEADLINE_LABEL_MISMATCH");
    expect(codes("期限は2027年1月7日（1週間以内）です。", newYearNow)).toContain("DEADLINE_LABEL_MISMATCH");
  });
});

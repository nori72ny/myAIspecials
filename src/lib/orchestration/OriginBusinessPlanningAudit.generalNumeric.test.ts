import { describe, expect, it } from "vitest";
import {
  applyOriginGeneralNumericConsistencyGate,
  checkOriginGeneralNumericConsistency,
  originGeneralNumericGateMayArm,
} from "./OriginBusinessPlanningAudit.js";

/**
 * DR-P20 (2026-12-01): the general numeric consistency checks. The
 * incident answer's conclusion was right (220万円) while its table
 * was uniformly one digit small; the planning audit never ran on it
 * (no planning classification) and could not have seen it anyway
 * (the table is internally consistent). All fixtures are written by
 * hand from the incident shape.
 */

const INCIDENT_REQUEST = "200万円の消費税10%込みの金額を計算してください";
const INCIDENT_ANSWER = [
  "200万円に消費税10%を加えた税込金額は、220万円です。",
  "",
  "| 項目 | 金額 |",
  "| --- | --- |",
  "| 税抜き金額 | 200,000円 |",
  "| 消費税額 | 20,000円 |",
  "| 税込合計 | 220,000円 |",
].join("\n");

const CORRECT_ANSWER = [
  "200万円に消費税10%を加えた税込金額は、220万円です。",
  "",
  "| 項目 | 金額 |",
  "| --- | --- |",
  "| 税抜き金額 | 2,000,000円 |",
  "| 消費税額 | 200,000円 |",
  "| 税込合計 | 2,200,000円 |",
].join("\n");

describe("checkOriginGeneralNumericConsistency (DR-P20)", () => {
  it("flags the incident answer on both anchors", () => {
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: INCIDENT_REQUEST,
      answerText: INCIDENT_ANSWER,
    });
    const codes = violations.map((violation) => violation.code);
    expect(codes).toContain("BASE_FIGURE_REQUEST_MISMATCH");
    expect(codes).toContain("TOTAL_PROSE_MISMATCH");
    const base = violations.find((violation) => violation.code === "BASE_FIGURE_REQUEST_MISMATCH");
    expect(base?.detail.requestYen).toBe(2_000_000);
    expect(base?.detail.rowYen).toBe(200_000);
    const total = violations.find((violation) => violation.code === "TOTAL_PROSE_MISMATCH");
    expect(total?.detail.tableTotalYen).toBe(220_000);
    expect(total?.detail.proseYen).toBe(2_200_000);
  });

  it("collects no violations for the correct answer", () => {
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: INCIDENT_REQUEST,
      answerText: CORRECT_ANSWER,
    });
    expect(violations).toEqual([]);
  });

  it("does not fire the base check when the request states two yen figures", () => {
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: "200万円の商品と50万円の商品の消費税10%込みの金額を計算してください",
      answerText: INCIDENT_ANSWER,
    });
    expect(violations.map((violation) => violation.code)).not.toContain("BASE_FIGURE_REQUEST_MISMATCH");
  });

  it("pins the total check's known limitation: an unrelated same-digits figure under the label keyword", () => {
    // The prose figure (220万円) is a budget cap, not a restatement of
    // the total (22,000円) — but it shares the label keyword (税込) and
    // the total's significant digits ("22"), so TOTAL_PROSE_MISMATCH
    // fires. This is why that code is a shadow-grade signal: the
    // decisive anchor is BASE_FIGURE_REQUEST_MISMATCH (which correctly
    // stays silent here, the base row matching the request). The
    // fixture pins the limitation so tightening it later is a
    // deliberate, visible change.
    const answer = [
      "税込の上限は予算の220万円までです。",
      "",
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 税抜き金額 | 20,000円 |",
      "| 消費税額 | 2,000円 |",
      "| 税込合計 | 22,000円 |",
    ].join("\n");
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: "2万円の消費税10%込みの金額を計算してください",
      answerText: answer,
    });
    const codes = violations.map((violation) => violation.code);
    expect(codes).toContain("TOTAL_PROSE_MISMATCH");
    expect(codes).not.toContain("BASE_FIGURE_REQUEST_MISMATCH");
  });

  it("tolerates an approximate restatement of the total", () => {
    const answer = [
      "税込金額は約220万円です。",
      "",
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 税抜き金額 | 2,000,000円 |",
      "| 消費税額 | 200,000円 |",
      "| 税込合計 | 2,200,000円 |",
    ].join("\n");
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: INCIDENT_REQUEST,
      answerText: answer,
    });
    expect(violations).toEqual([]);
  });

  it("flags a slipped base row under a non-tax base label", () => {
    const answer = [
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 本体価格 | 300,000円 |",
      "| 手数料 | 30,000円 |",
      "| 合計 | 330,000円 |",
    ].join("\n");
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: "300万円の本体価格に手数料10%を加えた合計を計算してください",
      answerText: answer,
    });
    expect(violations.map((violation) => violation.code)).toContain("BASE_FIGURE_REQUEST_MISMATCH");
  });

  it("collects nothing when the answer has no table", () => {
    const { violations } = checkOriginGeneralNumericConsistency({
      requestText: INCIDENT_REQUEST,
      answerText: "税込金額は220万円です。",
    });
    expect(violations).toEqual([]);
  });
});

describe("applyOriginGeneralNumericConsistencyGate (DR-P20 enforce)", () => {
  it("appends the concrete disclosure note for the incident answer", () => {
    const outcome = applyOriginGeneralNumericConsistencyGate({
      requestId: "test",
      requestText: INCIDENT_REQUEST,
      answerText: INCIDENT_ANSWER,
      language: "ja",
      logger: () => {},
    });
    expect(outcome.notedCodes).toEqual(["BASE_FIGURE_REQUEST_MISMATCH"]);
    expect(outcome.answerText.startsWith(INCIDENT_ANSWER)).toBe(true);
    expect(outcome.answerText).toContain("**自動チェックで気づいた点**");
    expect(outcome.answerText).toContain(
      "表の「税抜き金額」の金額は200,000円ですが、ご依頼の金額は2,000,000円で、1,800,000円異なっています。",
    );
    // The figures themselves are never rewritten.
    expect(outcome.answerText).toContain("| 税込合計 | 220,000円 |");
  });

  it("leaves the correct answer untouched", () => {
    const outcome = applyOriginGeneralNumericConsistencyGate({
      requestId: "test",
      requestText: INCIDENT_REQUEST,
      answerText: CORRECT_ANSWER,
      language: "ja",
      logger: () => {},
    });
    expect(outcome.answerText).toBe(CORRECT_ANSWER);
    expect(outcome.notedCodes).toEqual([]);
  });

  it("never notes a TOTAL_PROSE-only firing", () => {
    const answer = [
      "税込の上限は予算の220万円までです。",
      "",
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 税抜き金額 | 20,000円 |",
      "| 消費税額 | 2,000円 |",
      "| 税込合計 | 22,000円 |",
    ].join("\n");
    const outcome = applyOriginGeneralNumericConsistencyGate({
      requestId: "test",
      requestText: "2万円の消費税10%込みの金額を計算してください",
      answerText: answer,
      language: "ja",
      logger: () => {},
    });
    expect(outcome.result?.violations.map((violation) => violation.code)).toContain("TOTAL_PROSE_MISMATCH");
    expect(outcome.answerText).toBe(answer);
    expect(outcome.notedCodes).toEqual([]);
  });
});

describe("originGeneralNumericGateMayArm (DR-P20 streaming arming)", () => {
  it("arms for the incident request shape", () => {
    expect(originGeneralNumericGateMayArm(INCIDENT_REQUEST)).toBe(true);
  });

  it("does not arm when the request states two yen figures", () => {
    expect(originGeneralNumericGateMayArm("200万円と50万円の消費税10%込みを計算してください")).toBe(false);
  });

  it("does not arm without a rate or tax/calculation marker", () => {
    expect(originGeneralNumericGateMayArm("200万円の内訳を表で示してください")).toBe(false);
  });
});

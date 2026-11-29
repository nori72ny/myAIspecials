import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyOriginSearchQuestion } from "./originSearchClassifier";

/**
 * Stable-fact classifier guard (STABLE_FACTS_AND_ESTAT_DESIGN_
 * 2026-11-28 §1.6 point 1): only with the rollout switch ON does a
 * table question classify as no_search / stable-fact-table. In
 * shadow (the default) and off, classification is byte-for-byte
 * the legacy behavior — the questions still promote as policy.
 */
let savedMode: string | undefined;
beforeEach(() => {
  savedMode = process.env.ORIGIN_STABLE_FACT_TABLE_MODE;
});
afterEach(() => {
  if (savedMode === undefined) delete process.env.ORIGIN_STABLE_FACT_TABLE_MODE;
  else process.env.ORIGIN_STABLE_FACT_TABLE_MODE = savedMode;
});

describe("stable-fact classifier guard", () => {
  it("classifies table questions as stable-fact-table when the switch is on", () => {
    process.env.ORIGIN_STABLE_FACT_TABLE_MODE = "on";
    for (const question of ["日本の消費税率は？", "消費税率を教えてください", "日銀の政策金利は何%ですか"]) {
      const classification = classifyOriginSearchQuestion(question);
      expect(classification.type, question).toBe("no_search");
      expect(classification.rule, question).toBe("stable-fact-table");
    }
  });

  it("keeps the legacy policy classification in shadow and off", () => {
    delete process.env.ORIGIN_STABLE_FACT_TABLE_MODE;
    expect(classifyOriginSearchQuestion("日本の消費税率は？").rule).toBe("policy-signal");
    process.env.ORIGIN_STABLE_FACT_TABLE_MODE = "off";
    expect(classifyOriginSearchQuestion("日本の消費税率は？").rule).toBe("policy-signal");
  });

  it("does not swallow calculations or history questions when on", () => {
    process.env.ORIGIN_STABLE_FACT_TABLE_MODE = "on";
    expect(classifyOriginSearchQuestion("200万円の消費税10%込みの金額は？").rule)
      .toBe("deterministic-calculation-answer");
    expect(classifyOriginSearchQuestion("消費税率の歴史は？").rule).not.toBe("stable-fact-table");
  });
});

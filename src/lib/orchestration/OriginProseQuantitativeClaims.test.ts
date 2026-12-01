import { describe, expect, it } from "vitest";
import {
  checkOriginProseQuantitativeClaims,
  logOriginProseQuantitativeClaimsShadow,
} from "./OriginBusinessPlanningAudit.js";

describe("checkOriginProseQuantitativeClaims (DR-P25)", () => {
  it("flags the production assertion: an unsourced multiplier with inverted subject", () => {
    const result = checkOriginProseQuantitativeClaims({
      requestText: "売上を上げたい",
      answerText:
        "**ポイント**\n- 既存顧客は新規獲得コストが約3倍高いので、リピート施策が即効性が高い。\n- 施策は必ず数値で評価し、効果が出ないものは速やかに中止するサイクルを回すことが重要です。",
    });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      code: "UNSOURCED_QUANTITATIVE_CLAIM",
      detail: { kind: "multiplier", value: 3 },
    });
  });

  it("flags an unsourced percentage-change assertion", () => {
    const result = checkOriginProseQuantitativeClaims({
      requestText: "離職率について教えて",
      answerText: "離職率は前年から20%増加しました。",
    });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]!.detail).toMatchObject({ kind: "percent-change", value: 20 });
  });

  it("does not flag a claim the sentence itself attributes to a source", () => {
    for (const answerText of [
      "総務省の調査では、普及率は3倍に増えました。",
      "厚生労働省によると、離職率は20%増加しました。",
      "有効求人倍率は1.19倍でした。[S1](https://www.mhlw.go.jp/stf/newpage.html)",
    ]) {
      const result = checkOriginProseQuantitativeClaims({ requestText: "教えて", answerText });
      expect(result.violations).toHaveLength(0);
    }
  });

  it("does not flag hearsay-hedged folklore", () => {
    const result = checkOriginProseQuantitativeClaims({
      requestText: "売上を上げたい",
      answerText: "新規顧客の獲得コストは既存顧客の維持コストの5倍と言われています。そのためリピート施策が重要です。",
    });
    expect(result.violations).toHaveLength(0);
  });

  it("does not flag assumption-labelled or conditional figures", () => {
    for (const answerText of [
      "獲得コストが3倍になると仮定すると、必要予算は大きくなります。",
      "仮に解約率が20%増加した場合は、この計画を見直します。",
      "前提として、反応率は2倍に伸びる想定で試算しています。",
    ]) {
      const result = checkOriginProseQuantitativeClaims({ requestText: "計画を作って", answerText });
      expect(result.violations).toHaveLength(0);
    }
  });

  it("does not flag a restatement of the request's own figure, or arithmetic derived from it", () => {
    const restated = checkOriginProseQuantitativeClaims({
      requestText: "売上を3倍にしたい。方法を教えて",
      answerText: "売上を3倍にするには、既存顧客のリピート率を上げるのが近道です。",
    });
    expect(restated.violations).toHaveLength(0);

    const derived = checkOriginProseQuantitativeClaims({
      requestText: "単価100円の商品を買うといくらになりますか",
      answerText: "100円の3倍で300円です。",
    });
    expect(derived.violations).toHaveLength(0);
  });

  it("skips tables, code fences and questions", () => {
    const result = checkOriginProseQuantitativeClaims({
      requestText: "比較して",
      answerText:
        "| 項目 | 値 |\n|---|---|\n| コスト比 | 3倍 |\n\n```\nconst ratio = 3; // 3倍\n```\n\nコストは3倍になりますか？",
    });
    expect(result.violations).toHaveLength(0);
  });

  it("shadow hook logs codes and values only, and only on a firing", () => {
    const lines: Array<{ message: string; fields: Record<string, unknown> }> = [];
    const logger = (message: string, fields: Record<string, unknown>) => {
      lines.push({ message, fields });
    };
    const fired = logOriginProseQuantitativeClaimsShadow({
      requestId: "req-1",
      requestText: "売上を上げたい",
      answerText: "既存顧客は新規獲得コストが約3倍高いので、リピート施策が即効性が高い。",
      logger,
    });
    expect(fired?.violations).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.message).toContain("(shadow)");
    expect(JSON.stringify(lines[0]!.fields)).not.toContain("既存顧客");

    lines.length = 0;
    const clean = logOriginProseQuantitativeClaimsShadow({
      requestId: "req-2",
      requestText: "売上を上げたい",
      answerText: "まずは顧客が何に価値を感じているかを明確にしましょう。",
      logger,
    });
    expect(clean?.violations).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });
});

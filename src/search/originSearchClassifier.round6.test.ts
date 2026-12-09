import { describe, expect, it } from "vitest";
import { classifyOriginSearchQuestion, isOriginComparisonRequest } from "./originSearchClassifier.js";
import { requiresOriginGroundedResearchRouted } from "../legacy/originChatResponsePolicy.js";

// Register §100 sixth design (2026-12-09), defect 3: the
// paraphrase routing hole. Acceptance rows are the round-6
// production failures, Claude's acceptance table
// (EXTERNAL_ADVICE_S100_ROUND6_CLAUDE_2026-12-09) as adopted
// by the coordinator, and the protected exclusions the narrow
// cue originally existed for.

describe("§100 round 6 defect 3: paraphrases reach the comparison route", () => {
  it("admits the two production failures (X1 choice, X4 attribute+table)", () => {
    for (const question of [
      "ベネフィット・ワンとリロクラブ、どっちがお得？",
      "イーウェルとJTBベネフィットの特徴を教えて、表にして",
    ]) {
      expect(isOriginComparisonRequest(question)).toBe(true);
      expect(classifyOriginSearchQuestion(question).type).toBe("comparison");
      expect(requiresOriginGroundedResearchRouted(question, {})).toBe(true);
    }
  });

  it("admits Claude's acceptance rows", () => {
    for (const question of [
      "ベネワンとリロ、どっちがお得？",
      "WELBOXってえらべる倶楽部より高い？",
      "イーウェルとJTBベネフィットの特徴を表にして",
    ]) {
      expect(isOriginComparisonRequest(question)).toBe(true);
      expect(classifyOriginSearchQuestion(question).type).toBe("comparison");
    }
  });

  it("admits a cued comparison over registry companies with no other companion (b)", () => {
    expect(isOriginComparisonRequest("ベネフィット・ワンとリロクラブを比較して")).toBe(true);
    expect(isOriginComparisonRequest("WELBOXとえらべる倶楽部を比べて")).toBe(true);
  });

  it("keeps the fixed ten on the comparison route", () => {
    for (const question of [
      "福利厚生サービスの大手3社を比較して",
      "ベネフィット・ワンとリロクラブとイーウェルの違いを教えて",
      "福利厚生のアウトソーシング大手3社の料金と特徴を比較して",
      "福利厚生サービスの比較表を作って",
      "大手3社の違い",
      "福利厚生のアウトソーシングで、WELBOXとベネフィット・ステーションの料金を比べて",
      "社員100人の会社が福利厚生を外注するときの費用感を3社で比較して",
      "格安SIMの大手3社を比較して",
    ]) {
      expect(isOriginComparisonRequest(question)).toBe(true);
    }
  });
});

describe("§100 round 6 defect 3: the exclusions hold", () => {
  it("does not compare a career choice or a writing request", () => {
    for (const question of [
      "リロクラブとイーウェル、転職するならどっちか悩んでる",
      "リロクラブとイーウェル、転職するならどっちがいい？",
      "ベネワンの担当者へのお礼メールを書いて",
      "うちの福利厚生がしょぼくてつらい",
    ]) {
      expect(isOriginComparisonRequest(question)).toBe(false);
      expect(classifyOriginSearchQuestion(question).type).not.toBe("comparison");
    }
  });

  it("keeps the bare conceptual difference unsearched as a comparison", () => {
    expect(isOriginComparisonRequest("資本主義と共産主義の違いを教えて")).toBe(false);
    expect(isOriginComparisonRequest("猫と犬の違い")).toBe(false);
  });

  it("does not admit a choice question with no named entity and no registry hit", () => {
    expect(isOriginComparisonRequest("この二つの傘、どっちがいい？")).toBe(false);
    expect(isOriginComparisonRequest("どっちがお得？")).toBe(false);
  });
});

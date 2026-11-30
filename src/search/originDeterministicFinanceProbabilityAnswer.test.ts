/**
 * Both-direction tests for the Wave 2 finance / probability shapes:
 * the stated shapes fire, and near-miss shapes (a missing input, an
 * unstated independence assumption, an attached research request)
 * do not — they stay with the legacy routes.
 */
import { describe, expect, it } from "vitest";
import {
  buildOriginDeterministicFinanceProbabilityAnswer,
  parseAmountToken,
  parseOriginDeterministicFinanceProbabilityQuestion,
} from "./originDeterministicFinanceProbabilityAnswer.js";

describe("parseAmountToken", () => {
  it("accepts digits, magnitudes, kanji and mixed forms", () => {
    expect(parseAmountToken("100万")).toBe(1000000);
    expect(parseAmountToken("2,000")).toBe(2000);
    expect(parseAmountToken("三千")).toBe(3000);
    expect(parseAmountToken("133万1千")).toBe(1331000);
    expect(parseAmountToken("110万2千5百")).toBe(1102500);
    expect(parseAmountToken("50万")).toBe(500000);
  });
  it("rejects non-amounts", () => {
    expect(parseAmountToken("")).toBeNull();
    expect(parseAmountToken("abc")).toBeNull();
    expect(parseAmountToken("たくさん")).toBeNull();
  });
});

describe("finance/probability shapes fire", () => {
  it("states the calculation condition in finance answers", () => {
    const q = parseOriginDeterministicFinanceProbabilityQuestion("100万円を年率5%の複利で3年運用すると、いくらになりますか？");
    expect(q?.patternId).toBe("F-01-fv");
    expect(buildOriginDeterministicFinanceProbabilityAnswer(q!)).toContain("年1回複利");
  });
  it("Bayes answers carry the natural-frequency breakdown", () => {
    const q = parseOriginDeterministicFinanceProbabilityQuestion("有病率1%、感度90%、偽陽性率5%の検査で陽性でした。本当に病気である確率は？");
    const answer = buildOriginDeterministicFinanceProbabilityAnswer(q!);
    expect(answer).toContain("1万人");
    expect(answer).toContain("495人");
  });
  it("break-even with no solution says so instead of a number", () => {
    const q = parseOriginDeterministicFinanceProbabilityQuestion("固定費30万円、販売価格1,000円、1個あたり変動費1,200円の損益分岐点は？");
    expect(buildOriginDeterministicFinanceProbabilityAnswer(q!)).toContain("存在しません");
  });
});

describe("near-miss shapes do not fire", () => {
  it("Bayes without the false-positive rate stays unanswered here", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("有病率1%、感度90%の検査で陽性でした。本当に病気である確率は？")).toBeNull();
  });
  it("independent composition without a stated independence stays unanswered", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("成功率30%の試行を3回行います。少なくとも1回成功する確率は？")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("雨の確率が80%の日が2日続きます。2日とも雨である確率は？")).toBeNull();
  });
  it("a loan shape whose months disagree with years stays unanswered", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("200万円を年率2%、2年（30回）、元利均等で借りると毎月の返済額はいくらですか？")).toBeNull();
  });
  it("a finance shape with a research request attached stays unanswered", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("100万円を年率5%の複利で3年運用すると、いくらになりますか？最新の金利動向も調べてください")).toBeNull();
  });
  it("an annuity shape whose deposit count disagrees stays unanswered", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("毎年末に10万円ずつ、年率5%で3回積み立てると、2回目の積立直後の合計はいくらですか？")).toBeNull();
  });
});

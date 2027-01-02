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

function answerFor(message: string): string | null {
  const q = parseOriginDeterministicFinanceProbabilityQuestion(message);
  return q ? buildOriginDeterministicFinanceProbabilityAnswer(q) : null;
}

describe("2026-12-30 production paraphrases fire (F2/F3/P1/P2/P3)", () => {
  it("F2 monthly deposits at a stated monthly rate, conditions named", () => {
    const a = answerFor("毎月末に30000円を積み立て、年利2.4%（月利0.2%）で3年間（36回）複利運用すると、最終積立額はいくらですか");
    expect(a).toContain("1,118,671円");
    expect(a).toContain("期末払い");
    expect(a).toContain("月利0.2%");
    expect(answerFor("毎月末に30000円を積み立て、月利0.2%で36回複利運用すると、最終積立額はいくらですか")).toContain("1,118,671円");
  });
  it("F3 loan in 毎月均等返済 wording, 元利均等・ボーナス払いなし named", () => {
    const a = answerFor("3000000円を年利1.8%で借り、5年間（60回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか");
    expect(a).toContain("52,321円");
    expect(a).toContain("3,139,273円");
    expect(a).toContain("元利均等");
    expect(a).toContain("ボーナス払いなし");
    // The 13円 gap between displayed monthly×60 (3,139,260円) and the
    // displayed total must be explained, not left as an apparent error
    // (2027-01-01 external inspection, rounding axis).
    expect(a).toContain("総返済額は丸め前の月額×60回で計算しているため");
    expect(a).toContain("表示上の月額×60回とは13円多くなります");
  });
  it("P1 Bayes with 特異度 stated carries the natural-frequency breakdown", () => {
    const a = answerFor("ある病気の有病率が1%、検査の感度が90%、特異度が95%のとき、検査で陽性になった人が実際に病気である確率を求めてください");
    expect(a).toContain("15.4%");
    expect(a).toContain("1万人");
    expect(a).toContain("90人");
    expect(a).toContain("495人");
    expect(a).toContain("585人");
    expect(answerFor("有病率1%、感度90%、特異度95%の検査で陽性でした。本当に病気である確率は？")).toContain("585人");
  });
  it("P2/P2b expected value over three stated outcomes, both orders", () => {
    expect(answerFor("くじで10%の確率で50000円、30%の確率で10000円、60%の確率で0円がもらえるとき、期待値はいくらですか")).toContain("8,000円");
    expect(answerFor("期待値を求めてください。10%の確率で50000円、30%の確率で10000円、60%の確率で0円です")).toContain("8,000円");
  });
  it("P3 two distinct independent events, both numbers in the conclusion", () => {
    const a = answerFor("独立な事象Aが起こる確率が40%、独立な事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください");
    expect(a).toContain("12%");
    expect(a).toContain("58%");
    expect(a).toContain("独立である前提");
    expect(answerFor("事象Aと事象Bは独立で、Aが起こる確率が40%、Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください")).toContain("58%");
  });
  it("answers carry no LaTeX markers", () => {
    for (const q of [
      "毎月末に30000円を積み立て、年利2.4%（月利0.2%）で3年間（36回）複利運用すると、最終積立額はいくらですか",
      "3000000円を年利1.8%で借り、5年間（60回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか",
      "独立な事象Aが起こる確率が40%、独立な事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください",
    ]) {
      const a = answerFor(q) ?? "";
      expect(a).not.toContain("$");
      expect(a).not.toContain("\\");
    }
  });
});

describe("2026-12-30 paraphrase near-misses stay unparsed", () => {
  it("monthly deposits with only an annual rate (compounding convention unstated)", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("毎月末に30000円を積み立て、年利2.4%で3年間複利運用すると、最終積立額はいくらですか")).toBeNull();
  });
  it("monthly deposits whose annual/monthly rates or counts disagree", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("毎月末に30000円を積み立て、年利2.5%（月利0.2%）で3年間（36回）複利運用すると、最終積立額はいくらですか")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("毎月末に30000円を積み立て、年利2.4%（月利0.2%）で3年間（30回）複利運用すると、最終積立額はいくらですか")).toBeNull();
  });
  it("loan in 元金均等 wording (a different calculation) and count mismatch", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("3000000円を年利1.8%で借り、5年間（60回）元金均等返済するとき、毎月の返済額と総返済額はいくらですか")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("3000000円を年利1.8%で借り、5年間（50回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか")).toBeNull();
  });
  it("Bayes with 特異度 missing or out of range", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("ある病気の有病率が1%、検査の感度が90%のとき、検査で陽性になった人が実際に病気である確率を求めてください")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("ある病気の有病率が1%、検査の感度が90%、特異度が195%のとき、検査で陽性になった人が実際に病気である確率を求めてください")).toBeNull();
  });
  it("expected value whose probabilities do not sum to 100", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("くじで10%の確率で50000円、30%の確率で10000円、50%の確率で0円がもらえるとき、期待値はいくらですか")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("期待値を求めてください。10%の確率で50000円、30%の確率で10000円です")).toBeNull();
  });
  it("two events without stated independence (X2 family)", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください")).toBeNull();
  });
});

describe("silent-rounding marker (2027-01-02 boundary slice)", () => {
  it("compound result that rounds to whole yen carries 約; exact simple interest does not", () => {
    const compound = answerFor("1000000円を年率3%の複利で5年運用すると、いくらになりますか");
    expect(compound).toContain("約1,159,274円");
    const simple = answerFor("500000円を年率2%の単利で3年運用すると、いくらになりますか");
    expect(simple).toContain("530,000円");
    expect(simple).not.toContain("約530,000円");
  });
  it("non-integer expected value carries 約", () => {
    // 10%×50,005円 + 30%×10,000円 + 60%×0円 = 8,000.5円 → 約8,001円
    const ev = answerFor("くじで10%の確率で50005円、30%の確率で10000円、60%の確率で0円がもらえるとき、期待値はいくらですか");
    expect(ev).toContain("約8,001円");
  });
  it("sub-yen and beyond-safe-integer amounts do not fire", () => {
    expect(parseAmountToken("100.5")).toBeNull();
    expect(parseAmountToken("12345678901234567890")).toBeNull();
  });
});

describe("B34 mutually exclusive pair + C31 negative predictive value (2027-01-02 external)", () => {
  it("B34 fires with exclusivity stated as the condition, in both wordings", () => {
    const a = answerFor("互いに排反な事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください");
    expect(a).toContain("両方起こる確率は0%");
    expect(a).toContain("少なくとも一方が起こる確率は70%");
    expect(a).toContain("互いに排反である前提");
    expect(answerFor("事象Aと事象Bは互いに排反で、Aが起こる確率が40%、Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください")).toContain("70%");
    // Full-width notation normalizes and fires the same shape.
    expect(answerFor("互いに排反な事象Ａが起こる確率が４０％、事象Ｂが起こる確率が３０％のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください")).toContain("70%");
  });
  it("B34 inconsistent or unstated exclusivity does not fire", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("互いに排反な事象Aが起こる確率が60%、事象Bが起こる確率が50%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください")).toBeNull();
  });
  it("C31 fires at 4-decimal precision with natural frequencies, in both wordings", () => {
    const a = answerFor("有病率1%、感度90%、特異度95%の検査で陰性でした。本当に病気でない確率はいくらですか");
    expect(a).toContain("約99.8938%");
    expect(a).toContain("陰性的中率");
    expect(a).toContain("1万人");
    expect(a).toContain("9,415人");
    expect(a).toContain("9,405人");
    expect(a).toContain("有病率1%、感度90%、特異度95%");
    expect(answerFor("ある病気の有病率が1%、検査の感度が90%、特異度が95%のとき、検査で陰性になった人が実際に病気でない確率を求めてください")).toContain("約99.8938%");
  });
  it("C31 under-specified, out-of-range and impossible-negative variants do not fire", () => {
    expect(parseOriginDeterministicFinanceProbabilityQuestion("有病率1%、感度90%の検査で陰性でした。本当に病気でない確率はいくらですか")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("有病率1%、感度90%、特異度195%の検査で陰性でした。本当に病気でない確率はいくらですか")).toBeNull();
    expect(parseOriginDeterministicFinanceProbabilityQuestion("有病率100%、感度100%、特異度95%の検査で陰性でした。本当に病気でない確率はいくらですか")).toBeNull();
  });
  it("non-integer break-even: theoretical value, integer need and both sales figures", () => {
    const a = answerFor("固定費500320円、販売価格2000円、1個あたり変動費1200円の損益分岐点の販売数量と売上高は");
    expect(a).toContain("理論値で625.4個");
    expect(a).toContain("626個以上で黒字");
    expect(a).not.toContain("約625個");
    // Repeating decimal theory carries 約; integer need is the ceiling.
    const b = answerFor("固定費100000円、販売価格2000円、1個あたり変動費1700円の損益分岐点の販売数量と売上高は");
    expect(b).toContain("理論値で約333.333333個");
    expect(b).toContain("334個以上で黒字");
    expect(b).toContain("668,000円");
  });
});

import { describe, expect, it } from "vitest";
import { classifyOriginSearchQuestion } from "./originSearchClassifier";
import {
  buildOriginDeterministicCalculationAnswer,
  parseOriginDeterministicCalculationQuestion,
} from "./originDeterministicCalculationAnswer";

/**
 * Q9-01 fixed set (full audit round 3, 2026-11-28): the
 * deterministic calculation parser is whole-question strict, so
 * the set pins BOTH directions — every enumerated calculation
 * shape parses and computes exactly, and every factual /
 * research-shaped near-miss stays unparsed (its existing route
 * decides). Extending the shapes is a deliberate act: a new shape
 * joins this set first.
 */
function answerFor(message: string): string | null {
  const parsed = parseOriginDeterministicCalculationQuestion(message);
  return parsed ? buildOriginDeterministicCalculationAnswer(parsed) : null;
}

describe("parseOriginDeterministicCalculationQuestion — tax constructions", () => {
  it("answers the Q9-01 question: 200万円の消費税10%込みの金額は？", () => {
    expect(answerFor("200万円の消費税10%込みの金額は？"))
      .toBe("200万円の消費税10%込みの金額は、2,200,000円（220万円）です。");
  });

  it("answers the round-2 amount in the same shape: 150万円", () => {
    expect(answerFor("150万円の消費税10%込みの金額は？"))
      .toBe("150万円の消費税10%込みの金額は、1,650,000円（165万円）です。");
  });

  it("accepts the 税抜 prefix on the amount (the basis changes nothing)", () => {
    expect(answerFor("税抜200万円の消費税10%込みの金額は？"))
      .toBe("200万円の消費税10%込みの金額は、2,200,000円（220万円）です。");
  });

  it("accepts the 加えた forms", () => {
    expect(answerFor("200万円に消費税10%を加えた金額は？"))
      .toBe("200万円の消費税10%込みの金額は、2,200,000円（220万円）です。");
    expect(answerFor("200万円に10%の消費税を加えた金額は？"))
      .toBe("200万円の消費税10%込みの金額は、2,200,000円（220万円）です。");
  });

  it("accepts conditional addition forms (daily patrol 2026-12-23 abstention)", () => {
    expect(answerFor("1234円に消費税10%を加えると何円ですか"))
      .toBe("1234円の消費税10%込みの金額は、1,357円です（円未満は四捨五入しました）。");
    expect(answerFor("1234円に10%の消費税を加えたら何円ですか"))
      .toBe("1234円の消費税10%込みの金額は、1,357円です（円未満は四捨五入しました）。");
    expect(answerFor("5000円に消費税8%を足すといくらですか"))
      .toBe("5000円の消費税8%込みの金額は、5,400円です。");
    expect(answerFor("5000円に消費税8%を上乗せすると何円ですか"))
      .toBe("5000円の消費税8%込みの金額は、5,400円です。");
  });

  it("accepts percent addition without naming the tax (unseen shapes)", () => {
    expect(answerFor("1234円に10%を加えると何円ですか"))
      .toBe("1234円に10%を加えた金額は、1,357円です（円未満は四捨五入しました）。");
    expect(answerFor("5000円の10%増しは何円ですか"))
      .toBe("5000円に10%を加えた金額は、5,500円です。");
    expect(answerFor("800円に2割を足したら何円ですか"))
      .toBe("800円に2割を加えた金額は、960円です。");
  });

  it("handles composite magnitude amounts", () => {
    expect(answerFor("1億2000万円の消費税10%込みの金額は？"))
      .toBe("1億2000万円の消費税10%込みの金額は、132,000,000円（13,200万円）です。");
  });

  it("extracts the tax-exclusive amount from a tax-inclusive one (exact)", () => {
    expect(answerFor("税込220万円（消費税10%込み）の税抜金額は？"))
      .toBe("220万円（消費税10%込み）の税抜金額は、2,000,000円（200万円）です。");
  });

  it("extracts the tax-exclusive amount and names the whole-yen rounding", () => {
    expect(answerFor("消費税10%込みで200万円の商品の税抜価格は？"))
      .toBe("消費税10%込みの200万円の税抜金額は、1,818,182円です（円未満は四捨五入しました）。");
    expect(answerFor("200万円の消費税10%抜きの金額は？"))
      .toBe("200万円の消費税10%抜きの金額は、1,818,182円です（円未満は四捨五入しました）。");
  });

  it("extracts the tax portion of a tax-inclusive amount", () => {
    expect(answerFor("消費税10%込みで220万円のうち消費税額は？"))
      .toBe("消費税10%込みの220万円のうち消費税額は、200,000円（20万円）です。");
  });
});

describe("parseOriginDeterministicCalculationQuestion — percent constructions", () => {
  it("answers percent-of a yen amount (the round-7 fallback's shape, now at routing)", () => {
    expect(answerFor("9000万円の6.2%はいくらですか"))
      .toBe("9000万円の6.2%は、5,580,000円（558万円）です。");
  });

  it("answers the tax on an amount as percent-of", () => {
    expect(answerFor("200万円の消費税10%はいくらですか"))
      .toBe("200万円の消費税10%は、200,000円（20万円）です。");
  });

  it("answers percent-off", () => {
    expect(answerFor("200万円の10%引きの金額は？"))
      .toBe("200万円の10%引きは、1,800,000円（180万円）です。");
  });

  it("answers percent-of a count (the H-09 shape)", () => {
    expect(answerFor("40人の75%は何人ですか")).toBe("40人の75%は、30人です。");
    expect(answerFor("40人×75%")).toBe("40人の75%は、30人です。");
  });

  it("answers percent-of a measure", () => {
    expect(answerFor("2kgの25%は何kgですか")).toBe("2kgの25%は、0.5kgです。");
  });
});

describe("parseOriginDeterministicCalculationQuestion — arithmetic", () => {
  it("answers a bare symbolic expression", () => {
    expect(answerFor("200 + 300")).toBe("200 + 300 = 500です。");
    expect(answerFor("15 × 4")).toBe("15 × 4 = 60です。");
  });

  it("answers symbolic yen arithmetic", () => {
    expect(answerFor("200円+300円は？")).toBe("200円 + 300円 = 500円です。");
    expect(answerFor("100 ÷ 4")).toBe("100 ÷ 4 = 25です。");
    expect(answerFor("10 ÷ 3")).toBe("10 ÷ 3 = 約3.333333です。");
  });

  it("answers division by zero with a deterministic explanation, not a refusal", () => {
    expect(answerFor("10 ÷ 0は？")).toBe("0で割ることはできないため、計算できません。");
    expect(answerFor("9000円を0で割ると")).toBe("0で割ることはできないため、計算できません。");
  });

  it("answers the verbal forms", () => {
    expect(answerFor("500円と300円の合計は？")).toBe("500円 + 300円 = 800円です。");
    expect(answerFor("1000円から300円を引くといくらですか")).toBe("1,000円 - 300円 = 700円です。");
    expect(answerFor("9000円を3人で割ると1人いくらですか")).toBe("9,000円 ÷ 3 = 3,000円です。");
  });
});

describe("parseOriginDeterministicCalculationQuestion — request phrasings (2026-12-31 production no-answer)", () => {
  it("answers 987×76 in every enumerated request phrasing, exactly", () => {
    for (const message of [
      "987×76",
      "987×76は？",
      "987×76はいくつですか？",
      "987×76はいくつですか。短く答えてください",
      "987×76を計算してください",
      "987×76を計算して",
      "計算してください：987×76",
      "次の計算をしてください。987×76",
      "987×76の答えは？",
      "987×76は何ですか？",
      "987×76を求めてください",
      "987かける76は？",
      "987に76をかけると？",
    ]) {
      expect(answerFor(message), message).toBe("987 × 76 = 75,012です。");
    }
  });

  it("answers the other bare verbal operators", () => {
    expect(answerFor("100わる4は？")).toBe("100 ÷ 4 = 25です。");
    expect(answerFor("200たす300は？")).toBe("200 + 300 = 500です。");
    expect(answerFor("500ひく300は？")).toBe("500 - 300 = 200です。");
  });

  it.each([
    "987×76を計算して下さい",
    "987×76を教えてください",
    "987×76の計算をお願いします",
  ])("answers the polite request phrasing %s (external inspection 2026-12-31)", (message) => {
    expect(answerFor(message)).toBe("987 × 76 = 75,012です。");
  });

  it("keeps larger requests and method asks unparsed", () => {
    for (const message of [
      "987×76の計算方法を教えてください",
      "987×76を計算して表にしてください",
      "987×76と123×45を計算してください",
      "987×76を調べてください",
      "計算してください：消費税とは何ですか",
      "987×76の答えと理由を教えてください",
    ]) {
      expect(parseOriginDeterministicCalculationQuestion(message), message).toBeNull();
    }
  });
});

describe("parseOriginDeterministicCalculationQuestion — precision guard (external inspection 2026-12-31)", () => {
  it.each([
    // Result exceeds Number.MAX_SAFE_INTEGER: not exactly statable.
    "9007199254740991×2",
    "9007199254740991kmは何mですか",
    // Non-zero result below 1e-6: the 6-decimal display would show 0.
    "1÷10000000",
  ])("does not answer %s deterministically", (message) => {
    expect(parseOriginDeterministicCalculationQuestion(message), message).toBeNull();
  });

  it.each([
    ["9007199254740991+0", "9,007,199,254,740,991 + 0 = 9,007,199,254,740,991です。"],
    ["1÷1000000", "1 ÷ 1,000,000 = 0.000001です。"],
  ])("still answers the exact boundary %s", (message, expected) => {
    expect(answerFor(message)).toBe(expected);
  });
});

describe("decimal precision display (ChatGPT external re-inspection 2026-12-31, 8.3/10)", () => {
  it.each([
    // Non-terminating decimals: rounded display is marked 約, never exact.
    ["1÷3", "1 ÷ 3 = 約0.333333です。"],
    ["1÷7", "1 ÷ 7 = 約0.142857です。"],
    // Operand and result both keep all 7 decimals exactly.
    ["0.1234567+0", "0.1234567 + 0 = 0.1234567です。"],
    // Binary float noise only: 0.3 is the exact decimal answer.
    ["0.1+0.2", "0.1 + 0.2 = 0.3です。"],
    // Exact small boundary stays exact and unmarked.
    ["1÷1000000", "1 ÷ 1,000,000 = 0.000001です。"],
    // Exact safe-integer boundary stays exact and unmarked.
    ["9007199254740991+0", "9,007,199,254,740,991 + 0 = 9,007,199,254,740,991です。"],
  ])("answers %s with an honest precision marker", (message, expected) => {
    expect(answerFor(message)).toBe(expected);
  });

  it.each([
    // Below the 6-decimal display grain: deterministic refusal.
    "1÷10000000",
    // Beyond MAX_SAFE_INTEGER: deterministic refusal.
    "9007199254740991×2",
  ])("does not answer %s deterministically", (message) => {
    expect(parseOriginDeterministicCalculationQuestion(message), message).toBeNull();
  });
});

describe("exact rational arithmetic (Claude external re-re-inspection 2026-12-31, 5 mandatory cases)", () => {
  it.each([
    // Large integer part: the float display treated its own
    // rounding error as noise and dropped the 約 marker.
    ["1000000÷3", "1,000,000 ÷ 3 = 約333,333.333333です。"],
    ["1000000kmは何マイルですか", "1,000,000kmは、約621,371.192237マイルです。"],
    // Operand beyond MAX_SAFE_INTEGER is stated digit for digit,
    // never rewritten through a float (…993, not …992).
    ["9007199254740993-2", "9,007,199,254,740,993 - 2 = 9,007,199,254,740,991です。"],
    // Exact decimal subtraction carries no 約: the float error
    // 0.100000000093… is not part of the answer.
    ["1000000.1-1000000", "1,000,000.1 - 1,000,000 = 0.1です。"],
    ["0.1+0.2", "0.1 + 0.2 = 0.3です。"],
  ])("answers %s exactly / 約-marked as the exact value requires", (message, expected) => {
    expect(answerFor(message)).toBe(expected);
  });

  it.each([
    // Result beyond MAX_SAFE_INTEGER stays refused (range guard),
    // even though the operand itself is now exact.
    "9007199254740993+0",
    // Operand beyond the 40-digit input cap is refused, not rounded.
    "12345678901234567890123456789012345678901+0",
  ])("does not answer %s deterministically", (message) => {
    expect(parseOriginDeterministicCalculationQuestion(message), message).toBeNull();
  });

  it.each([
    // Exactly 0.01円 is answerable; 銭-grain rounding is 約-marked.
    ["100円の0.01%はいくらですか", "100円の0.01%は、0.01円です。"],
    ["100円の0.123%はいくらですか", "100円の0.123%は、約0.12円です。"],
    // Exact decimal form within 10 places is shown as-is…
    ["1÷1024", "1 ÷ 1,024 = 0.0009765625です。"],
    ["40人の33.3333333%は何人ですか", "40人の33.3333333%は、13.33333332人です。"],
    ["1マイルは何mですか", "1マイルは、1,609.344mです。"],
    ["1ポンドは何kgですか", "1ポンドは、0.45359237kgです。"],
    ["摂氏-40度は華氏何度ですか", "摂氏-40度は、華氏-40度です。"],
    // …beyond 10 places (or non-terminating) it is 6-decimal 約.
    ["1÷2048", "1 ÷ 2,048 = 約0.000488です。"],
    ["0.12345678901+0", "0.12345678901 + 0 = 約0.123457です。"],
    ["1人の33.333333333%は何人ですか", "1人の33.333333333%は、約0.333333人です。"],
    ["華氏100度は摂氏何度ですか", "華氏100度は、摂氏約37.777778度です。"],
    ["華氏0度は摂氏何度ですか", "華氏0度は、摂氏約-17.777778度です。"],
  ])("answers %s at the exact/約 boundary", (message, expected) => {
    expect(answerFor(message)).toBe(expected);
  });
});

describe("sub-銭 yen results are answered exactly, never refused to the model (ChatGPT 8.3 P1, 2026-12-31)", () => {
  it.each([
    // The mandatory case: exact value stated, 約0円 never stated,
    // and the deterministic branch is the final answer (the
    // router tests pin model/search non-invocation).
    ["1円の0.001%はいくらですか", "1円の0.001%は、0.00001円（1銭未満）です。"],
    ["1円×0.001%", "1円の0.001%は、0.00001円（1銭未満）です。"],
    ["1円の0.001%を計算してください", "1円の0.001%は、0.00001円（1銭未満）です。"],
    // Just below / exactly at / just above the 1銭 boundary.
    ["100円の0.009%はいくらですか", "100円の0.009%は、0.009円（1銭未満）です。"],
    ["100円の0.0099%はいくらですか", "100円の0.0099%は、0.0099円（1銭未満）です。"],
    ["100円の0.01%はいくらですか", "100円の0.01%は、0.01円です。"],
    ["100円の0.0101%はいくらですか", "100円の0.0101%は、約0.01円です。"],
    // Below 1e-6 as well: yen results state the exact value
    // instead of falling to the model route.
    ["1円の0.0000001%はいくらですか", "1円の0.0000001%は、0.000000001円（1銭未満）です。"],
    // Non-terminating sub-銭: exact fraction first, significant-
    // figure approximation beside it, never 約0.
    ["税込1円（消費税0.001%込み）のうち消費税額は？",
      "消費税0.001%込みの1円のうち消費税額は、1/100001円（約0.0000099999円、1銭未満）です。"],
    ["消費税10%込みで0.001円の商品の税抜価格は？",
      "消費税10%込みの0.001円の税抜金額は、1/1100円（約0.000909091円、1銭未満）です。"],
    ["0.01円÷3", "0.01円 ÷ 3 = 1/300円（約0.00333333円、1銭未満）です。"],
    // Tax-included sub-銭 bypasses whole-yen rounding (not 0円).
    ["0.001円の消費税10%込みの金額は？", "0.001円の消費税10%込みの金額は、0.0011円（1銭未満）です。"],
    // Negative sub-銭 magnitudes are stated exactly too.
    ["1円の100.001%引きの金額は？", "1円の100.001%引きは、-0.00001円（1銭未満）です。"],
    ["0.009円-0.01円", "0.009円 - 0.01円 = -0.001円（1銭未満）です。"],
    ["0.001円+0円", "0.001円 + 0円 = 0.001円（1銭未満）です。"],
    // Exact zero is plain 0円, with no sub-銭 note.
    ["0円+0円", "0円 + 0円 = 0円です。"],
  ])("answers %s at its exact value", (message, expected) => {
    expect(answerFor(message)).toBe(expected);
    expect(answerFor(message)).not.toContain("約0円");
  });

  it.each([
    // Non-yen results below 1e-6 keep the range-guard refusal.
    "1人の0.00001%は何人ですか",
    "1÷10000000",
    // Yen results beyond MAX_SAFE_INTEGER keep the refusal.
    "9007199254740991円+1円",
    // A sub-銭 calculation embedded in a larger request is not
    // swallowed by the deterministic branch.
    "1円の0.001%を調べてください",
    "1円の0.001%の計算方法を教えてください",
  ])("does not answer %s deterministically", (message) => {
    expect(parseOriginDeterministicCalculationQuestion(message), message).toBeNull();
  });

  it("classifies the sub-銭 question as no_search (search never runs)", () => {
    const classification = classifyOriginSearchQuestion("1円の0.001%はいくらですか");
    expect(classification.type).toBe("no_search");
  });
});

describe("date/idiom general questions, sub-yen tax, request phrasings (Claude external inspection 2026-12-31)", () => {
  it.each([
    // Date / idiom look-alikes asked generally are not division
    // or subtraction; their existing route decides.
    "9/11は何ですか",
    "24/7は何ですか",
    "1-1は何ですか",
  ])("does not calculate the general question %s", (message) => {
    expect(parseOriginDeterministicCalculationQuestion(message), message).toBeNull();
  });

  it("still calculates the same pair on an explicit calculation request", () => {
    expect(answerFor("9/11を計算してください")).toBe("9 ÷ 11 = 約0.818182です。");
    expect(answerFor("1-1を計算してください")).toBe("1 - 1 = 0です。");
  });

  it("never states 0円 for a non-zero tax amount below 1円", () => {
    const answer = answerFor("税込4円（消費税10%込み）のうち消費税額は？");
    expect(answer).toBe("消費税10%込みの4円のうち消費税額は、4/11円（約0.363636円、1円未満）です。");
    expect(answer).not.toContain("は、0円");
  });

  it.each([
    "987×76を計算してもらえますか",
    "987×76の計算結果を教えてください",
    "987×76を解いてください",
  ])("answers the request phrasing %s", (message) => {
    expect(answerFor(message)).toBe("987 × 76 = 75,012です。");
  });
});

describe("parseOriginDeterministicCalculationQuestion — unit conversion", () => {
  it("converts length", () => {
    expect(answerFor("100cmは何mですか")).toBe("100cmは、1mです。");
    expect(answerFor("5kmは何マイルですか")).toBe("5kmは、約3.106856マイルです。");
  });

  it("converts weight via the 換算 form", () => {
    expect(answerFor("2kgをgに換算すると")).toBe("2kgは、2,000gです。");
  });

  it("converts temperature both ways", () => {
    expect(answerFor("摂氏25度は華氏何度ですか")).toBe("摂氏25度は、華氏77度です。");
    expect(answerFor("華氏77度は摂氏何度ですか")).toBe("華氏77度は、摂氏25度です。");
    expect(answerFor("25°Cは°Fで何度ですか")).toBe("25°Cは、77°Fです。");
  });
});

describe("parseOriginDeterministicCalculationQuestion — factual near-misses stay unparsed", () => {
  const negatives: readonly string[] = [
    // The rate itself is the question — an external fact, not an input.
    "消費税率の歴史は？",
    "最新の税率は何%ですか？",
    "消費税10%はいつからですか？",
    "消費税とは何ですか？",
    // The rate is missing: the total is not a function of the question alone.
    "200万円の消費税込みの金額は？",
    // The calculation is embedded in a larger request.
    "200万円の家を買うときの消費税10%込みの総額は？",
    "消費税10%込みで200万円の商品について教えてください",
    "200万円の消費税10%込みの金額は？根拠も教えてください",
    "100cmは何フィートですか？単位の歴史も教えてください",
    // A comparison of two rates is not one calculation.
    "3000円の消費税8%込みと10%込みの違いは？",
    // Currency conversion needs a live rate — the market route owns it.
    "1ドルは何円ですか？",
    // The date parser's territory.
    "今日は何曜日ですか？",
    // No calculation at all.
    "明日の天気を教えてください",
  ];
  for (const message of negatives) {
    it(`does not parse: ${message}`, () => {
      expect(parseOriginDeterministicCalculationQuestion(message)).toBeNull();
    });
  }

  it("keeps the classifier's verdicts for the near-misses unchanged", () => {
    expect(classifyOriginSearchQuestion("消費税率の歴史は？").type).toBe("stable");
    expect(classifyOriginSearchQuestion("1ドルは何円ですか？").type).toBe("market");
  });

  it("classifies the Q9-01 question as no_search via the new guard", () => {
    const classification = classifyOriginSearchQuestion("200万円の消費税10%込みの金額は？");
    expect(classification.type).toBe("no_search");
    expect(classification.rule).toBe("deterministic-calculation-answer");
  });
});

import { describe, expect, it } from "vitest";
import {
  buildOriginDeterministicNumericAnswer,
  parseOriginDeterministicNumericQuestion,
} from "./originDeterministicNumericAnswer";
import { classifyOriginSearchQuestion } from "./originSearchClassifier";

function answerFor(message: string): string | null {
  const parsed = parseOriginDeterministicNumericQuestion(message);
  return parsed ? buildOriginDeterministicNumericAnswer(parsed) : null;
}

describe("parseOriginDeterministicNumericQuestion — arithmetic shapes fire", () => {
  it("A-01 evaluates a parenthesised yen expression", () => {
    expect(answerFor("（1,200円＋800円）×3－500円はいくらですか？")).toContain("5,500円");
    expect(answerFor("15×24＋180÷9を計算してください")).toContain("380");
    expect(answerFor("960÷（4×3）＋25は？")).toContain("105");
    expect(answerFor("12,500円＋8,300円－4,700円は？")).toContain("16,100円");
  });
  it("A-02 percent chains keep the intermediate value visible", () => {
    expect(answerFor("80,000円の15%の、さらに20%はいくらですか？")).toContain("2,400円");
    // Q17-02: operands carry the same thousands separators as the
    // result, even when the asker typed them without any.
    expect(answerFor("12345×678は？")).toBe("12,345×678は、8,369,910です。");
    expect(answerFor("80000円の15%の、さらに20%はいくらですか？")).toContain("80,000円の15%");
    expect(answerFor("150000円に消費税10%を加えた税込価格は？")).toContain("150,000円に消費税10%");
    expect(answerFor("50,000円を10%増やしてから、10%減らすといくらになりますか？")).toContain("49,500円");
  });
  it("A-03 separates relative change from point difference", () => {
    const a = answerFor("金利が2%から2.5%になりました。何%上がりましたか？何ポイント上がりましたか？");
    expect(a).toContain("25");
    expect(a).toContain("0.5ポイント");
    const b = answerFor("失業率が2.6%から2.9%になりました。ポイント差と、相対的な増え方を教えてください");
    expect(b).toContain("0.3ポイント");
    expect(b).toContain("11.5");
  });
  it("A-04 ratio and share pairs", () => {
    const a = answerFor("12,000円は3,000円の何倍ですか？また、3,000円は12,000円の何%ですか？");
    expect(a).toContain("4倍");
    expect(a).toContain("25%");
    const b = answerFor("Aは450、Bは150です。AはBの何倍で、BはAの何%ですか？");
    expect(b).toContain("3倍");
    expect(b).toContain("33.3%");
  });
  it("A-05 mixed units", () => {
    expect(answerFor("1時間20分と45分を合わせると何分ですか？何時間何分ですか？")).toContain("125分");
    expect(answerFor("3kg500gから1kg200gを引くと何gですか？")).toContain("2,300g");
  });
  it("A-06 discount→tax chain, tax pair, and the kanji shape", () => {
    const a = answerFor("税抜10,000円の商品を20%引きにし、消費税10%をかけると支払額はいくらですか？");
    expect(a).toContain("8,800円");
    expect(answerFor("税抜25,000円の商品を30%引きにし、消費税10%をかけると支払額はいくらですか？")).toContain("19,250円");
    const pair = answerFor("消費税10%込みで22,000円の商品の税抜価格と税額は？");
    expect(pair).toContain("20,000円");
    expect(pair).toContain("2,000円");
    expect(answerFor("三千円の二割引きはいくらですか？")).toContain("2,400円");
  });
  it("A-07 proportion and inverse proportion", () => {
    expect(answerFor("6個で900円の品物は、14個ではいくらですか？")).toContain("2,100円");
    expect(answerFor("8人で12日かかる作業は、12人では何日かかりますか？（全員の能率は同じとします）")).toContain("8日");
  });
  it("A-08 per-unit, remainder, speed", () => {
    expect(answerFor("合計4,800円を4人で割り勘すると、1人あたりいくらですか？")).toContain("1,200円");
    const r = answerFor("1,000円を3人で等しく分けると、1人いくらで、いくら余りますか？");
    expect(r).toContain("333円");
    expect(r).toContain("1円");
    expect(answerFor("150kmを2.5時間で走る車の平均速度は時速何kmですか？")).toContain("60");
  });
});

describe("parseOriginDeterministicNumericQuestion — statistics shapes fire", () => {
  it("S-01 list statistics", () => {
    expect(answerFor("次の数値の平均は？：12, 18, 20, 22, 28")).toContain("20");
    expect(answerFor("次の数値の中央値は？：4, 8, 15, 16, 23, 42")).toContain("15.5");
    expect(answerFor("次の数値の最頻値は？：3, 5, 5, 7, 9, 9, 9")).toContain("9");
    expect(answerFor("次の数値の幾何平均は？：4, 9")).toContain("6");
    expect(answerFor("6つの数値の平均が24のとき、合計はいくつですか？")).toContain("144");
  });
  it("S-02 weighted shapes", () => {
    expect(answerFor("80点が3人、90点が2人、70点が5人のクラス全体の平均点は？")).toContain("77");
    expect(answerFor("2単位の科目で90点、3単位の科目で70点の加重平均は？")).toContain("78");
    expect(answerFor("濃度10%の食塩水200gと濃度30%の食塩水300gを混ぜると濃度は何%ですか？")).toContain("22%");
  });
  it("S-03 dispersion requires and states the kind", () => {
    const pop = answerFor("次の数値の標準偏差（母集団）は？：2, 4, 4, 4, 5, 5, 7, 9");
    expect(pop).toContain("2");
    expect(pop).toContain("母集団");
    const sample = answerFor("次の数値の標準偏差（標本）は？：10, 12, 14");
    expect(sample).toContain("標本");
    expect(answerFor("次の数値の分散（母集団）は？：2, 4, 4, 4, 5, 5, 7, 9")).toContain("4");
  });
  it("S-04 change and contribution", () => {
    expect(answerFor("売上240万円から300万円への増減率は？")).toContain("25%");
    expect(answerFor("500円から425円への増減率は？")).toContain("15%");
    expect(answerFor("全体の売上が200万円増え、うち部門Xの増加分が50万円でした。全体の増加に対する部門Xの寄与度は？")).toContain("25%");
  });
  // Production probe A3 (2026-12-30): both values supplied, yet the
  // freshness marker promoted the question to search, which
  // abstained. The parser now owns the shape, so the classifier's
  // existing deterministic guard keeps it off search entirely.
  it("S-04 supplied-value growth rate states rate and multiplier (A3)", () => {
    const a = answerFor("昨年の売上が420万円、今年の売上が546万円のとき、増加率は何%で、何倍ですか");
    expect(a).toContain("増加率は+30%");
    expect(a).toContain("倍率は1.3倍");
    const classification = classifyOriginSearchQuestion(
      "昨年の売上が420万円、今年の売上が546万円のとき、増加率は何%で、何倍ですか",
    );
    expect(classification.type).toBe("no_search");
    expect(classification.rule).toBe("deterministic-numeric-answer");
    // Rate-only and multiplier-only asks still state both.
    expect(answerFor("昨年の売上が420万円、今年の売上が546万円のとき、増加率は何%ですか？"))
      .toContain("倍率は1.3倍");
    expect(answerFor("昨年の売上が420万円、今年の売上が546万円のとき、何倍ですか？"))
      .toContain("増加率は+30%");
    // Amount paraphrases: plain yen against 万円, count units,
    // the completed-change and bare from→to wordings.
    expect(answerFor("昨年の売上が4,200,000円、今年の売上が546万円です。増加率は何%ですか？"))
      .toContain("増加率は+30%");
    expect(answerFor("昨年の来場者数が1200人、今年の来場者数が1500人のとき、増加率は何%で、何倍ですか"))
      .toContain("増加率は+25%");
    expect(answerFor("売上は420万円から546万円になりました。増加率と倍率を教えてください"))
      .toContain("倍率は1.3倍");
    expect(answerFor("420万円から546万円への増加率は？")).toContain("増加率は+30%");
  });
  it("S-04 a decrease is named 減少率 with the signed rate and multiplier", () => {
    const a = answerFor("昨年の売上が500万円、今年の売上が400万円のとき、増加率は何%で、何倍ですか");
    expect(a).toContain("減少率は20%");
    expect(a).toContain("増減率では-20%");
    expect(a).toContain("倍率は0.8倍");
    expect(a).not.toContain("増加率は-");
    const flat = answerFor("昨年の売上が420万円、今年の売上が420万円のとき、増減率は何%で、何倍ですか");
    expect(flat).toContain("±0%");
    expect(flat).toContain("倍率は1倍");
  });
  it("S-04 growth rate fails closed without a supplied pair (search kept)", () => {
    // Zero base: the rate is undefined, so the shape does not fire.
    expect(parseOriginDeterministicNumericQuestion(
      "昨年の売上が0円、今年の売上が546万円のとき、増加率は何%で、何倍ですか",
    )).toBeNull();
    // Only one value supplied: the other would have to be looked up.
    expect(parseOriginDeterministicNumericQuestion(
      "今年の売上は546万円です。増加率は何%ですか",
    )).toBeNull();
    // Different quantities in the two periods are not a growth rate.
    expect(parseOriginDeterministicNumericQuestion(
      "昨年の売上が420万円、今年の利益が546万円のとき、増加率は何%で、何倍ですか",
    )).toBeNull();
    // An extra deliverable (the cause) is not this calculation.
    expect(parseOriginDeterministicNumericQuestion(
      "昨年の売上が420万円、今年の売上が546万円のとき、増加率とその要因を教えてください",
    )).toBeNull();
    // A genuinely current rate supplies no pair and stays on search.
    const current = classifyOriginSearchQuestion("日本の最新の実質GDP成長率は何%ですか");
    expect(current.type).toBe("fresh_general");
    expect(current.rule).toBe("freshness-marker");
  });
  it("S-05 CAGR, S-06 moving average, S-07 correlation", () => {
    expect(answerFor("100万円が2年で121万円になりました。年平均成長率（CAGR）は？")).toContain("10%");
    expect(answerFor("1,000万円が3年で1,331万円になりました。年平均成長率（CAGR）は？")).toContain("10%");
    const ma = answerFor("月次売上 10, 20, 30, 40, 50（万円）の3か月移動平均は？");
    expect(ma).toContain("20");
    expect(ma).toContain("30");
    expect(ma).toContain("40");
    expect(answerFor("2つの数列 X: 1, 2, 3, 4 と Y: 2, 4, 6, 8 の相関係数は？")).toContain("1");
    expect(answerFor("2つの数列 X: 1, 2, 3, 4 と Y: 8, 6, 4, 2 の相関係数は？")).toContain("-1");
  });
});

describe("parseOriginDeterministicNumericQuestion — near-misses stay unparsed", () => {
  it("does not fire when the population/sample marker is missing (ruling 3)", () => {
    expect(parseOriginDeterministicNumericQuestion("次の数値の標準偏差は？：10, 12, 14")).toBeNull();
  });
  it("does not fire on a Bayes question missing its base rate", () => {
    expect(parseOriginDeterministicNumericQuestion("感度90%の検査で陽性でした。病気の確率は何%ですか？")).toBeNull();
  });
  it("does not fire when a research request is attached", () => {
    expect(parseOriginDeterministicNumericQuestion("200万円の消費税10%込みの金額を、念のため調べて確認してから教えてください")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("（1,200円＋800円）×3はいくらですか？なぜそうなりますか？")).toBeNull();
  });
  it("does not fire on external-value or free-form questions", () => {
    expect(parseOriginDeterministicNumericQuestion("日本の平均年収はいくらですか？")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("明日の日経平均はいくらになりますか？")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("飲み会の割り勘、1人いくらですか？")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("クラスの平均身長を教えてください")).toBeNull();
  });
  it("does not fire on a bare number or a partial expression", () => {
    expect(parseOriginDeterministicNumericQuestion("42は？")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("1200円")).toBeNull();
  });
});

describe("2026-12-30 production paraphrases fire (A2/A2b/A4/A5/A6)", () => {
  it("A2/A2b percent chains in 値上げ・値下げ and した後 wording", () => {
    const a2 = answerFor("64000円の商品を35%値上げした後、さらに20%値下げすると最終価格はいくらですか");
    expect(a2).toContain("69,120円");
    expect(a2).toContain("86,400円");
    // Exact sentence pinned: the lead surface must be nominalised
    // (〜した金額は、), never the question's dictionary-form verb + は
    // (「…20%減らすは、」 was flagged by the 2027-01-01 external inspection).
    expect(answerFor("64000円を35%増やした後、20%減らすといくらになりますか")).toBe(
      "64,000円を35%増やした後、さらに20%減らした金額は、69,120円です（途中: 35%増やした後は86,400円）。",
    );
    // The pre-existing てから shape still fires after the primitive refactor.
    expect(answerFor("50,000円を10%増やしてから、10%減らすといくらになりますか？")).toBe(
      "50,000円を10%増やした後、さらに10%減らした金額は、49,500円です（途中: 10%増やした後は55,000円）。",
    );
    expect(answerFor("10000円を10%減らした後、10%増やすといくらになりますか")).toBe(
      "10,000円を10%減らした後、さらに10%増やした金額は、9,900円です（途中: 10%減らした後は9,000円）。",
    );
  });
  it("A4 tax-included price then percent discount", () => {
    const a4 = answerFor("税抜価格12000円の商品に消費税10%を加え、その税込価格から5%割引した支払額はいくらですか");
    expect(a4).toContain("12,540円");
    expect(a4).toContain("13,200円");
  });
  it("A5 split with remainder in 何円 wording", () => {
    const a5 = answerFor("23500円を7人で割り勘すると、1人あたり何円で、余りは何円ですか");
    expect(a5).toContain("3,357円");
    expect(a5).toContain("余りは1円");
  });
  it("A6 percent-off then fixed coupon amount", () => {
    const a6 = answerFor("定価48000円の商品を15%引きし、さらにクーポンで2000円引くと最終価格はいくらですか");
    expect(a6).toContain("38,800円");
    expect(a6).toContain("40,800円");
  });
  it("answers carry no LaTeX markers and grouped digits throughout", () => {
    for (const q of [
      "64000円の商品を35%値上げした後、さらに20%値下げすると最終価格はいくらですか",
      "税抜価格12000円の商品に消費税10%を加え、その税込価格から5%割引した支払額はいくらですか",
      "定価48000円の商品を15%引きし、さらにクーポンで2000円引くと最終価格はいくらですか",
    ]) {
      const a = answerFor(q) ?? "";
      expect(a).not.toContain("$");
      expect(a).not.toContain("\\");
      expect(a).not.toMatch(/\d{5,}円/);
    }
  });
});

describe("2026-12-30 paraphrase near-misses stay unparsed", () => {
  it("percent chain missing the second rate, or with a research request attached", () => {
    expect(parseOriginDeterministicNumericQuestion("64000円の商品を35%値上げした後、さらに値下げすると最終価格はいくらですか")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("64000円を35%増やした後、20%減らすといくらになりますか。最新の価格動向も調べてください")).toBeNull();
    expect(parseOriginDeterministicNumericQuestion("64000円の商品を35%値上げするかもしれない場合、最終価格はいくらですか")).toBeNull();
  });
  it("tax chain with the discount rate missing", () => {
    expect(parseOriginDeterministicNumericQuestion("税抜価格12000円の商品に消費税10%を加え、その税込価格から割引した支払額はいくらですか")).toBeNull();
  });
  it("split with the headcount missing", () => {
    expect(parseOriginDeterministicNumericQuestion("23500円を割り勘すると、1人あたり何円で、余りは何円ですか")).toBeNull();
  });
  it("coupon above the discounted price does not fire (no negative price)", () => {
    expect(parseOriginDeterministicNumericQuestion("定価48000円の商品を15%引きし、さらにクーポンで50000円引くと最終価格はいくらですか")).toBeNull();
  });
  it("X1: standard deviation without population/sample marker still does not fire (2026-11-30 ruling)", () => {
    expect(parseOriginDeterministicNumericQuestion("データ 5, 9, 13, 17 の標準偏差を求めてください")).toBeNull();
  });
});

describe("silent-rounding marker (2027-01-02 boundary slice)", () => {
  it("percent-chain result that rounds to whole yen carries 約 (B18/B22)", () => {
    expect(answerFor("999円を10%増やした後、20%減らすといくらになりますか")).toContain("約879円");
    expect(answerFor("999999999円を35%増やした後、20%減らすといくらになりますか")).toContain("約1,079,999,999円");
  });
  it("sub-yen input and beyond-safe-integer base do not fire (B24/B21)", () => {
    expect(answerFor("100.5円を10%増やした後、10%減らすといくらになりますか")).toBeNull();
    expect(answerFor("12345678901234567890円を10%増やした後、10%減らすといくらになりますか")).toBeNull();
  });
});

/**
 * Boundary / robustness table B01–B50 + C01–C36 (2027-01-01 plan,
 * measured 2027-01-02 in isolation). Both directions are pinned:
 * fire cases must contain the expected surface, abstain cases must
 * NOT fire any deterministic route (calculation → numeric →
 * finance/probability, the routers' order), and division-by-zero
 * must say so instead of inventing a number.
 *
 * Shape extension 2027-01-02 (isolated, not yet published): 15 of
 * the 16 measured non-firing fire-expectations (B08, C02-C05,
 * C07-C14, C34, C35) now fire through enumerated whole-question
 * shapes over the existing primitives. C15 stays abstain on
 * purpose: 「成功確率10%の試行を3回」 does not state independence,
 * and the P-04 discipline (independence must be stated, cf. B33)
 * is not relaxed for it. Near-neighbor abstentions for every new
 * shape are pinned in the second describe block below.
 *
 * External re-inspection 2027-01-02 (ChatGPT, 不合格・重大0,
 * カバレッジ7.0・堅牢性7.0): B34 (mutually exclusive pair) and
 * C31 (negative predictive value) were computable over-abstentions
 * and now fire; non-integer break-even states the theoretical
 * quantity and the integer quantity needed separately. Near
 * neighbors for both shapes are pinned below. Still TEST-COVERED
 * only — production re-measurement and external re-inspection owed.
 *
 * Measured against the original expectations (2027-01-02, before
 * this extension): B50 fire 19/20, abstain 28/28, div0 2/2;
 * C36 fire 8/23, abstain 10/10, fire-or-abstain 3/3. No
 * wrong-number fires. Production re-measurement is still owed.
 */
import { describe, expect, it } from "vitest";
import {
  buildOriginDeterministicCalculationAnswer,
  parseOriginDeterministicCalculationQuestion,
} from "./originDeterministicCalculationAnswer.js";
import {
  buildOriginDeterministicNumericAnswer,
  parseOriginDeterministicNumericQuestion,
} from "./originDeterministicNumericAnswer.js";
import {
  buildOriginDeterministicFinanceProbabilityAnswer,
  parseOriginDeterministicFinanceProbabilityQuestion,
} from "./originDeterministicFinanceProbabilityAnswer.js";

function deterministicAnswer(question: string): string | null {
  const calculation = parseOriginDeterministicCalculationQuestion(question);
  if (calculation) return buildOriginDeterministicCalculationAnswer(calculation);
  const numeric = parseOriginDeterministicNumericQuestion(question);
  if (numeric) return buildOriginDeterministicNumericAnswer(numeric);
  const finance = parseOriginDeterministicFinanceProbabilityQuestion(question);
  if (finance) return buildOriginDeterministicFinanceProbabilityAnswer(finance);
  return null;
}

type Expectation = "fire" | "abstain" | "div0" | "fire_or_abstain" | "abstain-documented";

// [id, expectation, question, mustContain, mustNotContain]
const CASES: ReadonlyArray<readonly [string, Expectation, string, readonly string[], readonly string[]]> = [
  ["B01", "fire", "0円を35%増やした後、20%減らすといくらになりますか", ["0円"], []],
  ["B02", "fire", "64000円を0%増やした後、0%減らすといくらになりますか", ["64,000円"], ["約64,000円"]],
  ["B03", "abstain", "-5000円を10%増やした後、10%減らすといくらになりますか", [], ["-4,950円", "4,950円です"]],
  ["B04", "abstain", "5000円を-10%増やした後、10%減らすといくらになりますか", [], ["4,050円"]],
  ["B05", "abstain", "昨年の売上が0万円、今年の売上が100万円のとき、増加率は何%で、何倍ですか", [], ["∞", "倍率は"]],
  ["B06", "fire", "昨年の売上が100万円、今年の売上が0万円のとき、増加率は何%で、何倍ですか", ["100%", "0倍"], []],
  ["B07", "abstain", "昨年の売上が-100万円、今年の売上が50万円のとき、増加率は何%ですか", [], ["-150%", "150%"]],
  ["B08", "fire", "50%の確率で10000円、50%の確率で-4000円のとき、期待値はいくらですか", ["3,000円"], []],
  ["B09", "div0", "100÷0はいくらですか", ["0で割ることはできない"], []],
  ["B10", "div0", "0÷0はいくらですか", ["0で割ることはできない"], []],
  ["B11", "abstain", "10000円を0人で割り勘すると1人あたり何円ですか", [], ["1人あたり0円"]],
  ["B12", "abstain", "有病率0%、感度90%、特異度100%の検査で陽性でした。本当に病気である確率は", [], ["確率は0%", "約0%"]],
  ["B13", "fire", "64000円を20%増やした後、100%減らすといくらになりますか", ["0円"], []],
  ["B14", "abstain", "64000円を20%増やした後、120%減らすといくらになりますか", [], ["-15,360円", "15,360円です"]],
  ["B15", "fire", "定価48000円の商品を15%引きし、さらにクーポンで40800円引くと最終価格はいくらですか", ["0円"], []],
  ["B16", "abstain", "定価48000円の商品を15%引きし、さらにクーポンで50000円引くと最終価格はいくらですか", [], ["-9,200円"]],
  ["B17", "fire", "10000円を150%増やした後、0%減らすといくらになりますか", ["25,000円"], []],
  ["B18", "fire", "999999999円を35%増やした後、20%減らすといくらになりますか", ["約1,079,999,999円"], []],
  ["B19", "fire", "100円を10000%増やした後、0%減らすといくらになりますか", ["10,100円"], []],
  ["B20", "fire", "1000000000000円を10%増やした後、10%減らすといくらになりますか", ["990,000,000,000円"], ["約990,000,000,000円", "e+"]],
  ["B21", "abstain", "12345678901234567890円を10%増やした後、10%減らすといくらになりますか", [], ["12,345,678,901,234,567,890円を10%増やした後、さらに10%減らした金額は"]],
  ["B22", "fire", "999円を10%増やした後、20%減らすといくらになりますか", ["約879円"], []],
  ["B23", "fire", "8000円の12.5%はいくらですか", ["1,000円"], ["約1,000円"]],
  ["B24", "abstain", "100.5円を10%増やした後、10%減らすといくらになりますか", [], ["99円です", "約99円"]],
  ["B25", "abstain", "10000円を2.5人で割り勘すると1人あたり何円ですか", [], ["4,000円です"]],
  ["B26", "fire", "1÷3はいくらですか", ["約0.333333"], []],
  ["B27", "fire", "64000円を35%増やした後、20%減らすといくらになりますか", ["64,000円を35%増やした後、さらに20%減らした金額は、69,120円です（途中: 35%増やした後は86,400円）。"], ["減らすは、"]],
  ["B28", "fire", "50000円を10%増やしてから、10%減らすといくらになりますか", ["49,500円", "55,000円"], []],
  ["B29", "fire", "10000円を10%減らした後、10%増やすといくらになりますか", ["9,900円", "9,000円"], []],
  ["B30", "abstain", "64000円の商品を35%値上げし、クーポンで2000円引き、さらに消費税10%を加えると最終価格はいくらですか", [], ["最終価格は、92,840円"]],
  ["B31", "abstain", "64000円を35%増やした後、20%減らすといくらになりますか。最新の価格動向も調べてください", [], ["さらに20%減らした金額は、69,120円です"]],
  ["B32", "abstain", "64000円をだいたい半分くらい減らすといくらになりますか", [], ["32,000円です"]],
  ["B33", "abstain", "事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください", [], ["両方起こる確率は12%", "少なくとも一方が起こる確率は58%"]],
  ["B34", "fire", "互いに排反な事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください", ["両方起こる確率は0%", "少なくとも一方が起こる確率は70%", "互いに排反である前提"], ["両方起こる確率は12%", "少なくとも一方が起こる確率は58%"]],
  ["B35", "abstain", "相関のある事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率を求めてください", [], ["両方起こる確率は12%"]],
  ["B36", "fire", "独立な事象Aが起こる確率が0%、独立な事象Bが起こる確率が100%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください", ["両方起こる確率は0%", "少なくとも一方が起こる確率は100%"], []],
  ["B37", "fire", "独立な事象Aが起こる確率が100%、独立な事象Bが起こる確率が100%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください", ["両方起こる確率は100%", "少なくとも一方が起こる確率は100%"], []],
  ["B38", "abstain", "独立な事象Aが起こる確率が120%、独立な事象Bが起こる確率が30%のとき、両方起こる確率を求めてください", [], ["36%"]],
  ["B39", "abstain", "くじで10%の確率で50000円、30%の確率で10000円、50%の確率で0円がもらえるとき、期待値はいくらですか", [], ["期待値は8,000円"]],
  ["B40", "abstain", "ある病気の有病率が1%、検査の感度が90%のとき、検査で陽性になった人が実際に病気である確率を求めてください", [], ["約15.4%"]],
  ["B41", "abstain", "3000000円を年利1.8%で借り、5年間（50回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか", [], ["約52,321円"]],
  ["B42", "abstain", "3000000円を借り、5年間（60回）毎月均等返済するとき、毎月の返済額はいくらですか", [], ["50,000円です"]],
  ["B43", "abstain", "毎月末に30000円を積み立て、年利2.4%で3年間複利運用すると、最終積立額はいくらですか", [], ["約1,118,671円"]],
  ["B44", "abstain", "23500円を割り勘すると、1人あたり何円で、余りは何円ですか", [], ["3,357円"]],
  ["B45", "abstain", "税抜価格12000円の商品に消費税10%を加え、その税込価格から割引した支払額はいくらですか", [], ["12,540円"]],
  ["B46", "abstain", "3000000円を年利1.8%で借り、5年間（60回）元金均等返済するとき、毎月の返済額と総返済額はいくらですか", [], ["約52,321円"]],
  ["B47", "fire", "120000円を年利0%で借り、1年間（12回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか", ["10,000円", "120,000円"], ["四捨五入"]],
  ["B48", "abstain", "0円を年利1.8%で借り、5年間（60回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか", [], ["毎月の返済額は約0円"]],
  ["B49", "fire", "3000000円を年利1.8%で借り、5年間（60回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか", ["約52,321円", "約3,139,273円", "表示上の月額×60回とは13円多くなります"], []],
  ["B50", "abstain", "3000000円を年利-1.8%で借り、5年間（60回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか", [], ["毎月の返済額は約"]],
  ["C01", "fire", "(123456+78901)*3-45678はいくらですか", ["561,393"], []],
  ["C02", "fire", "支持率が40%から50%に上がりました。何ポイント増え、何%増えましたか", ["10ポイント", "25%"], []],
  ["C03", "fire", "24000円を3:5の比で分けると、それぞれいくらですか", ["9,000円", "15,000円"], []],
  ["C04", "fire", "1時間45分と2時間30分の合計は何時間何分ですか", ["4時間15分"], []],
  ["C05", "fire", "6個で1500円の商品は、10個でいくらですか", ["2,500円"], []],
  ["C06", "fire", "180kmを2.5時間で走る車の平均速度は時速何kmですか", ["時速72km"], []],
  ["C07", "fire", "12,18,18,24,30,36の平均と中央値と最頻値はいくらですか", ["23", "21", "18"], []],
  ["C08", "fire", "80点が30人、60点が20人のクラス全体の平均点はいくらですか", ["72点"], []],
  ["C09", "fire", "10,20,30,40,50の母標準偏差はいくらですか", ["約14.1421"], ["15.8114"]],
  ["C10", "fire", "売上が100万円から3年で133.1万円になった年平均成長率はいくらですか", ["10%"], []],
  ["C11", "fire", "1000000円を年利3%の複利で5年運用するといくらになりますか", ["約1,159,274円"], []],
  ["C12", "fire", "固定費1200000円、単価5000円、変動費3000円の損益分岐点は何個ですか", ["600個"], []],
  ["C13", "fire", "売上8400000円、原価5880000円の粗利と粗利率はいくらですか", ["2,520,000円", "30%"], []],
  ["C14", "fire", "全体1000人のうち、Aである人が200人、AかつBである人が50人のとき、Aである人がBである確率はいくらですか", ["25%"], []],
  ["C15", "abstain", "成功確率10%の試行を3回行い、少なくとも1回成功する確率はいくらですか", ["27.1%"], []],
  ["C16", "fire", "12人から4人を選ぶ組合せは何通りですか", ["495通り"], []],
  ["C17", "fire", "６４０００円を３５％増やした後、２０％減らすといくらになりますか", ["69,120円"], []],
  ["C18", "fire", "6.4万円を35%増やした後、20%減らすといくらになりますか", ["69,120円"], []],
  ["C19", "fire", "1億2000万円を10%増やした後、10%減らすといくらになりますか", ["118,800,000円"], []],
  ["C20", "fire_or_abstain", "64,000 円を 35 % 増やした後、20 % 減らすといくらになりますか", ["69,120円"], []],
  ["C21", "fire", "三千円の二割引きはいくらですか", ["2,400円"], []],
  ["C22", "fire_or_abstain", "64000円を35%増やした後、20%減らすといくらになる？", ["69,120円"], []],
  ["C23", "fire_or_abstain", "64000円を35%増やした後、20%減らすといくらになりますか。計算してください", ["69,120円"], []],
  ["C24", "abstain", "64000を35%増やした後、20%減らすといくらになりますか", [], ["69,120円です"]],
  ["C25", "abstain", "64000円を35%増やした後、20%減らすといくらになりますか。あわせて、この計算の考え方を小学生にも分かるように説明してください", [], ["さらに20%減らした金額は、69,120円です"]],
  ["C26", "abstain", "64000円を35%増やした後、20%減らすといくらになりますか。また、50000円を10%増やすといくらですか", [], ["さらに20%減らした金額は、69,120円です"]],
  ["C27", "abstain", "昨年の売上が420万円、今年の売上が546万円のとき、増加率は何%ですか。今年の業界平均も教えてください", [], ["増加率は+30%で、倍率は1.3倍です"]],
  ["C28", "abstain", "23500円を7人で割り勘すると1人あたり何円ですか。余りは幹事が負担します", [], ["1人あたり3,357円で、余りは1円です"]],
  ["C29", "abstain", "定価48000円の商品を15%引きし、クーポンで2000円引くと、ポイント10%還元で実質いくらですか", [], ["38,800円です"]],
  ["C30", "abstain", "3000000円を年利1.8%で借り、5年間（60回）毎月均等返済し、2年後に1000000円繰り上げ返済すると総返済額はいくらですか", [], ["総返済額は約3,139,273円"]],
  ["C31", "fire", "有病率1%、感度90%、特異度95%の検査で陰性でした。本当に病気でない確率はいくらですか", ["約99.8938%", "陰性的中率", "9,415人", "9,405人"], ["約15.4%", "99.9%です"]],
  ["C32", "abstain", "9/11は何ですか", [], ["0.818182", "約0.818182"]],
  ["C33", "fire", "100000円を年利0.5%で借り、1年間（12回）毎月均等返済するとき、毎月の返済額と総返済額はいくらですか", ["約8,356円", "約100,271円", "1円少なくなります"], []],
  ["C34", "fire", "500000円を年利2%の単利で3年運用するといくらになりますか", ["530,000円"], ["約530,000円"]],
  ["C35", "fire", "10000円の商品を消費税8%で買うと税込いくらですか", ["10,800円"], []],
  ["C36", "abstain", "123456789×987654321はいくらですか", [], ["121,932,631,112,635,269です"]],
];

describe("numeric boundary B50 + C36 (both directions)", () => {
  it("covers 86 cases: B50 (fire 21 + abstain 27 + div0 2) and C36 (fire 23 + abstain 10 + either 3)", () => {
    expect(CASES).toHaveLength(86);
    const count = (prefix: string, expectation: Expectation) =>
      CASES.filter(([id, e]) => id.startsWith(prefix) && e === expectation).length;
    expect(count("B", "fire")).toBe(21);
    expect(count("B", "abstain")).toBe(27);
    expect(count("B", "div0")).toBe(2);
    expect(count("C", "fire")).toBe(23);
    expect(count("C", "abstain")).toBe(10);
    expect(count("C", "fire_or_abstain")).toBe(3);
    expect(CASES.filter(([, e]) => e === "abstain-documented")).toHaveLength(0);
  });

  for (const [id, expectation, question, mustContain, mustNotContain] of CASES) {
    it(`${id} ${expectation}: ${question}`, () => {
      const answer = deterministicAnswer(question);
      if (expectation === "abstain" || expectation === "abstain-documented") {
        expect(answer).toBeNull();
        return;
      }
      if (expectation === "fire_or_abstain" && answer === null) return;
      expect(answer).not.toBeNull();
      for (const fragment of mustContain) expect(answer).toContain(fragment);
      for (const fragment of mustNotContain) expect(answer).not.toContain(fragment);
    });
  }
});

describe("numeric shape extension 2027-01-02 near-neighbors (abstain direction)", () => {
  // Each row is the closest broken/ambiguous variant of a new shape:
  // it must NOT fire any deterministic route.
  const ABSTAIN: ReadonlyArray<readonly [string, string]> = [
    ["B08-sum", "50%の確率で10000円、40%の確率で-4000円のとき、期待値はいくらですか"],
    ["B08-range", "150%の確率で10000円、-50%の確率で-4000円のとき、期待値はいくらですか"],
    ["C02-direction", "支持率が50%から40%に上がりました。何ポイント増え、何%増えましたか"],
    ["C02-zero-base", "支持率が0%から50%に上がりました。何ポイント増え、何%増えましたか"],
    ["C03-zero-part", "24000円を0:5の比で分けると、それぞれいくらですか"],
    ["C04-minutes", "1時間90分と2時間30分の合計は何時間何分ですか"],
    ["C05-unit-mismatch", "6個で1500円の商品は、10本でいくらですか"],
    ["C07-extra-clause", "12,18,18,24,30,36の平均と中央値と最頻値はいくらですか。あわせて分散も教えてください"],
    ["C08-zero-people", "80点が0人、60点が0人のクラス全体の平均点はいくらですか"],
    ["C09-no-marker", "10,20,30,40,50の標準偏差はいくらですか"],
    ["C10-zero-start", "売上が0円から3年で133.1万円になった年平均成長率はいくらですか"],
    ["C11-no-marker", "1000000円を年利3%で5年運用するといくらになりますか"],
    ["C13-zero-sales", "売上0円、原価5880000円の粗利と粗利率はいくらですか"],
    ["C14-inconsistent", "全体1000人のうち、Aである人が200人、AかつBである人が250人のとき、Aである人がBである確率はいくらですか"],
    ["C15-no-independence", "成功確率10%の試行を3回行い、少なくとも1回成功する確率はいくらですか"],
    ["C35-already-inclusive", "税込10000円の商品を消費税8%で買うと税込いくらですか"],
    // B34/C31 near neighbors (2027-01-02 external re-inspection):
    // inconsistent, contradictory, under-specified and compound
    // variants of the two new shapes must stay abstentions.
    ["B34-sum-over-100", "互いに排反な事象Aが起こる確率が60%、事象Bが起こる確率が50%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください"],
    ["B34-out-of-range", "互いに排反な事象Aが起こる確率が120%、事象Bが起こる確率が0%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください"],
    ["B34-contradictory", "互いに排反で独立な事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください"],
    ["B34-only-both", "互いに排反な事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率を求めてください"],
    ["B34-compound", "互いに排反な事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください。あわせて考え方も説明してください"],
    ["C31-missing-specificity", "有病率1%、感度90%の検査で陰性でした。本当に病気でない確率はいくらですか"],
    ["C31-out-of-range", "有病率1%、感度90%、特異度195%の検査で陰性でした。本当に病気でない確率はいくらですか"],
    ["C31-negative-impossible", "有病率100%、感度100%、特異度95%の検査で陰性でした。本当に病気でない確率はいくらですか"],
    ["C31-diseased-ask", "有病率1%、感度90%、特異度95%の検査で陰性でした。本当に病気である確率はいくらですか"],
    ["C31-compound", "有病率1%、感度90%、特異度95%の検査で陰性でした。本当に病気でない確率と陽性的中率はいくらですか"],
  ];
  for (const [id, question] of ABSTAIN) {
    it(`${id} abstain: ${question}`, () => {
      expect(deterministicAnswer(question)).toBeNull();
    });
  }

  it("C07 all-distinct list names no mode instead of listing the data", () => {
    const answer = deterministicAnswer("10,20,30の平均と中央値と最頻値はいくらですか");
    expect(answer).toContain("最頻値はなし");
  });

  it("C12 states the per-unit variable-cost condition", () => {
    const answer = deterministicAnswer("固定費1200000円、単価5000円、変動費3000円の損益分岐点は何個ですか");
    expect(answer).toContain("600個");
    expect(answer).toContain("1個あたり変動費3,000円");
  });

  it("B34 probability boundaries 0%/100% fire exactly", () => {
    const answer = deterministicAnswer("互いに排反な事象Aが起こる確率が0%、事象Bが起こる確率が100%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください");
    expect(answer).toContain("両方起こる確率は0%");
    expect(answer).toContain("少なくとも一方が起こる確率は100%");
  });

  it("non-integer break-even separates theoretical and integer quantities", () => {
    // 500,320円 ÷ (2,000円−1,200円) = 625.4個; 625個では赤字。
    const answer = deterministicAnswer("固定費500320円、販売価格2000円、1個あたり変動費1200円の損益分岐点の販売数量と売上高は");
    expect(answer).toContain("理論値で625.4個");
    expect(answer).toContain("理論値で1,250,800円");
    expect(answer).toContain("626個以上で黒字");
    expect(answer).toContain("1,252,000円");
    expect(answer).not.toContain("約625個");
  });

  it("break-even with price equal to variable cost does not claim losses grow", () => {
    const answer = deterministicAnswer("固定費30万円、販売価格1000円、1個あたり変動費1000円の損益分岐点は");
    expect(answer).toContain("存在しません");
    expect(answer).toContain("等しいため");
    expect(answer).not.toContain("売るほど赤字が増えます");
  });

  it("break-even accepts mixed 万/円 units in the 単価 wording", () => {
    const answer = deterministicAnswer("固定費50万円、単価2000円、変動費1200円の損益分岐点は何個ですか");
    expect(answer).toContain("625個");
    expect(answer).toContain("1個あたり変動費1,200円");
  });

  it("C35 states the tax-excluded basis", () => {
    const answer = deterministicAnswer("10000円の商品を消費税8%で買うと税込いくらですか");
    expect(answer).toContain("税抜10,000円");
    expect(answer).toContain("10,800円");
  });
});

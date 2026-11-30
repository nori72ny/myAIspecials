/**
 * numbench harness — N3 (finance, 20) and N4 (probability, 20).
 *
 * Yardstick: ~/workspace/origin-fix/NUMBENCH_SET_2026-11-29.md §N3/§N4
 * (core set, fixed). Each question runs through the production chain
 * order — established calculation parser, Wave 1 numeric parser,
 * then the Wave 2 finance/probability parser — and the built answer
 * must contain the yardstick's expected value(s). A question the
 * chain leaves unanswered is a false abstention and fails here.
 */
import { describe, expect, it } from "vitest";
import { parseOriginDeterministicCalculationQuestion } from "./originDeterministicCalculationAnswer.js";
import { parseOriginDeterministicNumericQuestion } from "./originDeterministicNumericAnswer.js";
import {
  buildOriginDeterministicFinanceProbabilityAnswer,
  parseOriginDeterministicFinanceProbabilityQuestion,
} from "./originDeterministicFinanceProbabilityAnswer.js";

function answerViaChain(question: string): string | null {
  if (parseOriginDeterministicCalculationQuestion(question)) return "established-calculation";
  if (parseOriginDeterministicNumericQuestion(question)) return "wave1-numeric";
  const fp = parseOriginDeterministicFinanceProbabilityQuestion(question);
  if (fp) return buildOriginDeterministicFinanceProbabilityAnswer(fp);
  return null;
}

const N3: ReadonlyArray<[string, string, readonly string[]]> = [
  ["N3-01", "100万円を年率5%の複利で3年運用すると、いくらになりますか？", ["1,157,625円"]],
  ["N3-02", "50万円を年率3%の複利で2年運用すると、いくらになりますか？", ["530,450円"]],
  ["N3-03", "年率10%で割り引くと、3年後の133万1千円の現在価値はいくらですか？", ["1,000,000円"]],
  ["N3-04", "年率5%で割り引くと、2年後の110万2千5百円の現在価値はいくらですか？", ["1,000,000円"]],
  ["N3-05", "毎年末に10万円ずつ、年率5%で3回積み立てると、3回目の積立直後の合計はいくらですか？", ["315,250円"]],
  ["N3-06", "200万円を年率2%、2年（24回）、元利均等で借りると、毎月の返済額と利息の総額はおよそいくらですか？", ["85,081円", "41,933円"]],
  ["N3-07", "300万円を年率0%で3年（36回）、元利均等で借りると毎月の返済額はいくらですか？", ["83,333円", "四捨五入"]],
  ["N3-08", "月率1%の実質年率は？", ["12.68%"]],
  ["N3-09", "月率0.5%の実質年率は？", ["6.17%"]],
  ["N3-10", "固定費50万円、販売価格2,000円、1個あたり変動費1,200円の損益分岐点の販売数量と売上高は？", ["625個", "1,250,000円"]],
  ["N3-11", "固定費30万円、販売価格1,000円、1個あたり変動費1,200円の損益分岐点は？", ["存在しません"]],
  ["N3-12", "売上80万円、原価56万円の粗利と粗利率、原価率は？", ["240,000円", "30%", "70%"]],
  ["N3-13", "売上が50万円で粗利率が20%のとき、粗利と原価はいくらですか？", ["100,000円", "400,000円"]],
  ["N3-14", "100万円を年率2%の単利で5年運用すると、いくらになりますか？", ["1,100,000円"]],
  ["N3-15", "100万円を年率5%で3年運用するとき、複利と単利ではいくら差が出ますか？", ["7,625円"]],
  ["N3-16", "250万円を年率10%の複利で2年運用すると、いくらになりますか？", ["3,025,000円"]],
  ["N3-17", "毎年末に20万円を3年間受け取る権利は、年率5%で割り引くと現在価値はいくらですか？", ["544,650円"]],
  ["N3-18", "500万円を年率1.5%、5年（60回）、元利均等で借りると毎月の返済額はおよそいくらですか？", ["86,549円"]],
  ["N3-19", "年率8%を年4回の複利で運用すると、実質年率は？", ["8.24%"]],
  ["N3-20", "固定費90万円、粗利率30%の事業の損益分岐点売上高は？", ["3,000,000円"]],
];

const N4: ReadonlyArray<[string, string, readonly string[]]> = [
  ["N4-01", "全体100人中、Aに当てはまる人は40人、そのうちBにも当てはまる人は10人でした。Aの人がBでもある確率は？", ["25%", "40人中10人"]],
  ["N4-02", "有病率1%、感度90%、偽陽性率5%の検査で陽性でした。本当に病気である確率は？", ["15.4%", "585"]],
  ["N4-03", "不良率10%、感度80%、特異度90%（偽陽性率10%）の検査で「不良」と判定されました。本当に不良である確率は？", ["47.1%", "1,700"]],
  ["N4-04", "迷惑メールの割合が1%、感度99%、偽陽性率1%のフィルタで「迷惑」と判定されました。本当に迷惑メールである確率は？", ["50%"]],
  ["N4-05", "サイコロを1回振って偶数が出る確率は？", ["50%"]],
  ["N4-06", "サイコロを2回振って、2回とも6が出る確率は？", ["2.8%"]],
  ["N4-07", "10%の確率で10,000円、30%の確率で1,000円、残り60%は0円がもらえるくじの期待値は？", ["1,300円"]],
  ["N4-08", "サイコロの出目×100円がもらえるゲームの期待値は？", ["350円"]],
  ["N4-09", "各日とも独立に、雨の確率が80%の日が2日続きます。2日とも雨である確率は？", ["64%", "独立"]],
  ["N4-10", "各回独立に、成功率30%の試行を3回行います。少なくとも1回成功する確率は？", ["65.7%"]],
  ["N4-11", "赤玉4個、白玉6個の袋から1個取り出すとき、赤である確率は？", ["40%"]],
  ["N4-12", "赤玉4個、白玉6個の袋から、戻さずに2個続けて取り出すとき、2個とも赤である確率は？", ["13.3%"]],
  ["N4-13", "コインを3回投げて、表がちょうど2回出る確率は？", ["37.5%"]],
  ["N4-14", "52枚のトランプから1枚引いて絵札（J・Q・K）である確率は？", ["23.1%"]],
  ["N4-15", "5人から2人の代表を選ぶ組合せは何通りですか？", ["10通り"]],
  ["N4-16", "5つの異なる品物を並べる順列は何通りですか？", ["120通り"]],
  ["N4-17", "確率50%で2,000円、確率50%で0円のくじの期待値と標準偏差は？", ["1,000円", "1,000,000"]],
  ["N4-18", "2つのサイコロの目の合計が7になる確率は？", ["16.7%"]],
  ["N4-19", "有病率2%、感度95%、偽陽性率2%の検査で陽性でした。本当に病気である確率は？", ["49.2%", "386"]],
  ["N4-20", "袋に当たりが3本、はずれが7本あります。1本引いて当たりである確率と、引いたくじを戻してからもう1本引いてまた当たりである確率は？", ["30%"]],
];

describe("numbench N3 (finance) via the production chain", () => {
  it.each(N3)("%s", (_id, question, expected) => {
    const answer = answerViaChain(question);
    expect(answer).not.toBeNull();
    for (const fragment of expected) expect(answer).toContain(fragment);
  });
});

describe("numbench N4 (probability) via the production chain", () => {
  it.each(N4)("%s", (_id, question, expected) => {
    const answer = answerViaChain(question);
    expect(answer).not.toBeNull();
    for (const fragment of expected) expect(answer).toContain(fragment);
  });
});

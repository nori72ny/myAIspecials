import { describe, expect, it } from "vitest";
import {
  buildOriginDeterministicCalculationAnswer,
  parseOriginDeterministicCalculationQuestion,
} from "./originDeterministicCalculationAnswer";
import {
  buildOriginDeterministicNumericAnswer,
  parseOriginDeterministicNumericQuestion,
} from "./originDeterministicNumericAnswer";

/**
 * numbench harness (NUMBENCH_SET_2026-11-29 §1–§2): the N1
 * (arithmetic, 25) and N2 (statistics, 20) sets run through the
 * production parsers — the established deterministic parser first,
 * the Phase 1 numeric parser second, exactly as the routers chain
 * them. Each case pins the question text and the values the answer
 * must contain; a case that does not parse at all fails here, which
 * is the false-abstention side of the bench. Measured locally only;
 * no production quota is spent.
 */
function answerFor(message: string): string | null {
  const established = parseOriginDeterministicCalculationQuestion(message);
  if (established) return buildOriginDeterministicCalculationAnswer(established);
  const numeric = parseOriginDeterministicNumericQuestion(message);
  return numeric ? buildOriginDeterministicNumericAnswer(numeric) : null;
}

const N1: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ["N1-01", "（1,200円＋800円）×3－500円はいくらですか？", ["5,500円"]],
  ["N1-02", "15×24＋180÷9を計算してください", ["380"]],
  ["N1-03", "960÷（4×3）＋25は？", ["105"]],
  ["N1-04", "80,000円の15%の、さらに20%はいくらですか？", ["2,400円"]],
  ["N1-05", "50,000円を10%増やしてから、10%減らすといくらになりますか？", ["49,500円"]],
  ["N1-06", "金利が2%から2.5%になりました。何%上がりましたか？何ポイント上がりましたか？", ["25", "0.5ポイント"]],
  ["N1-07", "失業率が2.6%から2.9%になりました。ポイント差と、相対的な増え方を教えてください", ["0.3ポイント", "11.5"]],
  ["N1-08", "12,000円は3,000円の何倍ですか？また、3,000円は12,000円の何%ですか？", ["4倍", "25%"]],
  ["N1-09", "Aは450、Bは150です。AはBの何倍で、BはAの何%ですか？", ["3倍", "33.3%"]],
  ["N1-10", "1時間20分と45分を合わせると何分ですか？何時間何分ですか？", ["125分", "2時間5分"]],
  ["N1-11", "3kg500gから1kg200gを引くと何gですか？", ["2,300g"]],
  ["N1-12", "税抜10,000円の商品を20%引きにし、消費税10%をかけると支払額はいくらですか？", ["8,800円"]],
  ["N1-13", "税抜25,000円の商品を30%引きにし、消費税10%をかけると支払額はいくらですか？", ["19,250円"]],
  ["N1-14", "6個で900円の品物は、14個ではいくらですか？", ["2,100円"]],
  ["N1-15", "8人で12日かかる作業は、12人では何日かかりますか？（全員の能率は同じとします）", ["8日"]],
  ["N1-16", "合計4,800円を4人で割り勘すると、1人あたりいくらですか？", ["1,200円"]],
  ["N1-17", "150kmを2.5時間で走る車の平均速度は時速何kmですか？", ["60"]],
  ["N1-18", "200万円の15%はいくらですか？", ["300,000円"]],
  ["N1-19", "8,800円の25%引きはいくらですか？", ["6,600円"]],
  ["N1-20", "150,000円に消費税10%を加えた税込価格は？", ["165,000円"]],
  ["N1-21", "消費税10%込みで22,000円の商品の税抜価格と税額は？", ["20,000円", "2,000円"]],
  ["N1-22", "12,500円＋8,300円－4,700円は？", ["16,100円"]],
  ["N1-23", "400円の125%はいくらですか？元の金額から何%増えていますか？", ["500円", "25"]],
  ["N1-24", "三千円の二割引きはいくらですか？", ["2,400円"]],
  ["N1-25", "1,000円を3人で等しく分けると、1人いくらで、いくら余りますか？", ["333円", "1円"]],
];

const N2: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ["N2-01", "次の数値の平均は？：12, 18, 20, 22, 28", ["20"]],
  ["N2-02", "次の数値の中央値は？：4, 8, 15, 16, 23, 42", ["15.5"]],
  ["N2-03", "次の数値の最頻値は？：3, 5, 5, 7, 9, 9, 9", ["9"]],
  ["N2-04", "80点が3人、90点が2人、70点が5人のクラス全体の平均点は？", ["77"]],
  ["N2-05", "濃度10%の食塩水200gと濃度30%の食塩水300gを混ぜると濃度は何%ですか？", ["22%"]],
  ["N2-06", "次の数値の標準偏差（母集団）は？：2, 4, 4, 4, 5, 5, 7, 9", ["2", "母集団"]],
  ["N2-07", "次の数値の標準偏差（標本）は？：10, 12, 14", ["2", "標本"]],
  ["N2-08", "次の数値の分散（母集団）は？：2, 4, 4, 4, 5, 5, 7, 9", ["4"]],
  ["N2-09", "売上240万円から300万円への増減率は？", ["25%"]],
  ["N2-10", "500円から425円への増減率は？", ["15%"]],
  ["N2-11", "100万円が2年で121万円になりました。年平均成長率（CAGR）は？", ["10%"]],
  ["N2-12", "1,000万円が3年で1,331万円になりました。年平均成長率（CAGR）は？", ["10%"]],
  ["N2-13", "月次売上 10, 20, 30, 40, 50（万円）の3か月移動平均は？", ["20", "30", "40"]],
  ["N2-14", "2つの数列 X: 1, 2, 3, 4 と Y: 2, 4, 6, 8 の相関係数は？", ["1"]],
  ["N2-15", "2つの数列 X: 1, 2, 3, 4 と Y: 8, 6, 4, 2 の相関係数は？", ["-1"]],
  ["N2-16", "次の数値の幾何平均は？：4, 9", ["6"]],
  ["N2-17", "次の数値の中央値は？：7, 3, 9, 1, 5", ["5"]],
  ["N2-18", "2単位の科目で90点、3単位の科目で70点の加重平均は？", ["78"]],
  ["N2-19", "6つの数値の平均が24のとき、合計はいくつですか？", ["144"]],
  ["N2-20", "全体の売上が200万円増え、うち部門Xの増加分が50万円でした。全体の増加に対する部門Xの寄与度は？", ["25%"]],
];

describe("numbench N1 (arithmetic, 25)", () => {
  for (const [id, question, expected] of N1) {
    it(`${id} answers deterministically`, () => {
      const answer = answerFor(question);
      expect(answer, `${id} did not parse (false abstention)`).not.toBeNull();
      for (const part of expected) {
        expect(answer, `${id} answer misses ${part}`).toContain(part);
      }
    });
  }
});

describe("numbench N2 (statistics, 20)", () => {
  for (const [id, question, expected] of N2) {
    it(`${id} answers deterministically`, () => {
      const answer = answerFor(question);
      expect(answer, `${id} did not parse (false abstention)`).not.toBeNull();
      for (const part of expected) {
        expect(answer, `${id} answer misses ${part}`).toContain(part);
      }
    });
  }
});

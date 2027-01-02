import { describe, expect, it } from "vitest";
import {
  applyOriginCommercialNumericGate,
  originAnswerMayCarryCommercialNumeric,
} from "./originCommercialNumericGate.js";

describe("applyOriginCommercialNumericGate (§110 DR-P92)", () => {
  it("removes unsourced commercial figure sentences (X1/X4 shape)", () => {
    const answer = [
      "このサービスは福利厚生代行の大手です。",
      "ポイント還元率は1.5%で、提携ホテル数は約3,000施設あります。",
      "年会費は1人あたり月額500円です。",
      "詳しくは公式サイトをご覧ください。",
    ].join("\n");
    const gate = applyOriginCommercialNumericGate("このサービスの料金を教えて", answer);
    expect(gate.removedCount).toBe(2);
    expect(gate.text).not.toContain("1.5%");
    expect(gate.text).not.toContain("3,000");
    expect(gate.text).not.toContain("500円");
    expect(gate.text).toContain("福利厚生代行の大手");
    expect(gate.text).toContain("出典で確認できない数値の記述は除きました");
  });

  it("replaces a hollowed-out answer with the honest form", () => {
    const gate = applyOriginCommercialNumericGate(
      "年会費はいくらですか",
      "年会費は12,000円です。還元率は2%です。",
    );
    expect(gate.replaced).toBe(true);
    expect(gate.text).toContain("確認できる出典を取得できなかった");
    expect(gate.text).not.toContain("12,000");
  });

  it("passes answers without commercial figures byte-identical", () => {
    const answer = "富士山の標高は3,776mです。日本で一番高い山です。";
    const gate = applyOriginCommercialNumericGate("富士山の高さは", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("exempts example / assumption framing", () => {
    const answer = "例えば月額1,000円のサービスなら、年間で12,000円の料金になります。仮に還元率が1%だとすると、10万円の利用で1,000円分戻ります。";
    const gate = applyOriginCommercialNumericGate("料金の計算方法を教えて", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("exempts values the question supplied", () => {
    const answer = "月額500円のプランですね。その場合、年間の料金は6,000円です。";
    const gate = applyOriginCommercialNumericGate("月額500円のプランの年間料金は", answer);
    // 6,000円 is derived, but the gate cannot prove derivation; the
    // sentence carries 場合 framing, so it stays.
    expect(gate.removedCount).toBe(0);
  });

  it("does not exempt vague attribution or hearsay (unverifiable on this route)", () => {
    const answer = "公式サイトによると年会費は12,000円です。会員数は100万人と言われています。概要として、導入前に条件を確認することが大切です。サポート体制も合わせて見ておくと安心です。";
    const gate = applyOriginCommercialNumericGate("年会費と会員数は", answer);
    expect(gate.removedCount).toBe(2);
    expect(gate.text).not.toContain("12,000");
    expect(gate.text).not.toContain("100万人");
  });

  it("exempts a source line carrying a question-supplied URL, including following sentences", () => {
    const answer = "出典：https://example.com/fees\n年会費は12,000円です。還元率は2%です。概要として、導入前に条件を確認することが大切です。";
    const gate = applyOriginCommercialNumericGate("この料金表 https://example.com/fees を見て", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("exempts general-guidance ranges", () => {
    const answer = "一般的に年会費は5,000円〜15,000円が相場です。";
    const gate = applyOriginCommercialNumericGate("年会費の相場は", answer);
    expect(gate.removedCount).toBe(0);
  });

  it("drops table rows asserting commercial figures, keeps header", () => {
    const answer = [
      "| 項目 | 内容 |",
      "|---|---|",
      "| 年会費 | 12,000円 |",
      "| 特徴 | 全国で使える |",
      "",
      "以上が概要です。導入を検討する場合は、まず資料請求から始めるのが一般的で、担当者との面談で条件を確認できます。",
    ].join("\n");
    const gate = applyOriginCommercialNumericGate("このカードについて教えて", answer);
    expect(gate.removedCount).toBe(1);
    expect(gate.text).not.toContain("12,000円");
    expect(gate.text).toContain("| 項目 | 内容 |");
    expect(gate.text).toContain("全国で使える");
  });

  it("does not touch code fences", () => {
    const answer = [
      "料金計算の例です。",
      "```python",
      "monthly_fee = 500  # 月額料金（円）",
      "```",
      "このように計算できます。変数に月額を入れて12倍すれば年間の料金が求まります。",
    ].join("\n");
    const gate = applyOriginCommercialNumericGate("料金計算のコードを書いて", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("is idempotent", () => {
    const answer = "概要です。このサービスは多くの企業に導入されています。年会費は12,000円です。サポート体制も整っており、導入後のフォローも受けられます。";
    const once = applyOriginCommercialNumericGate("教えて", answer);
    const twice = applyOriginCommercialNumericGate("教えて", once.text);
    expect(twice.removedCount).toBe(0);
    expect(twice.text).toBe(once.text);
  });
});

describe("originAnswerMayCarryCommercialNumeric", () => {
  it("arms on commercial question markers", () => {
    expect(originAnswerMayCarryCommercialNumeric("このサービスの年会費は")).toBe(true);
    expect(originAnswerMayCarryCommercialNumeric("株式会社Aの還元率は")).toBe(true);
    expect(originAnswerMayCarryCommercialNumeric("富士山の高さは")).toBe(false);
    expect(originAnswerMayCarryCommercialNumeric("参加費はいくらですか")).toBe(true);
    expect(originAnswerMayCarryCommercialNumeric("What is the annual fee?")).toBe(true);
  });
});

describe("applyOriginCommercialNumericGate rebase hardening (2027-01-02)", () => {
  const filler = "概要として、導入前に条件を確認することが大切です。サポート体制や解約条件も合わせて見ておくと安心です。";
  it.each([
    ["参加費は3,000円です。", "セミナーの参加費は"],
    ["送料は全国一律800円です。", "送料は"],
    ["時給は1,200円です。", "時給は"],
    ["年会費は100ドルです。", "年会費は"],
    ["年会費は一万二千円です。", "年会費は"],
    ["年会費は１２０００円です。", "年会費は"],
    ["年会費は12,000円〜15,000円です。", "年会費は"],
    ["このカードの年会費の相場は12,000円です。", "このカードの年会費は"],
    ["例えばこのカードの年会費は12,000円です。", "このカードの年会費は"],
    ["入場料は大人1,500円です。", "入場料は"],
    ["家賃は月85,000円です。", "家賃は"],
    ["年会費は¥12,000です。", "年会費は"],
  ])("removes paraphrased figure: %s", (sentence, question) => {
    const gate = applyOriginCommercialNumericGate(question, `${sentence}${filler}`);
    expect(gate.removedCount).toBe(1);
  });

  it("removes an English fee assertion", () => {
    const gate = applyOriginCommercialNumericGate(
      "What is the annual fee?",
      "The annual fee is 12,000 yen. This card is widely used and support is available in many regions for members.",
    );
    expect(gate.removedCount).toBe(1);
    expect(gate.text).not.toContain("12,000");
  });

  it("drops a table data row when the keyword sits in the header row", () => {
    const answer = ["| 項目 | 年会費 | 還元率 |", "|---|---|---|", "| Aカード | 12,000円 | 2% |", "", filler].join("\n");
    const gate = applyOriginCommercialNumericGate("年会費と還元率は", answer);
    expect(gate.removedCount).toBe(1);
    expect(gate.text).not.toContain("12,000円");
    expect(gate.text).toContain("| 項目 | 年会費 | 還元率 |");
  });

  it("drops a figure line following a label line", () => {
    const answer = ["年会費：", "12,000円です。", filler].join("\n");
    const gate = applyOriginCommercialNumericGate("年会費は", answer);
    expect(gate.removedCount).toBe(1);
    expect(gate.text).not.toContain("12,000");
    expect(gate.text).not.toContain("年会費：");
  });

  it.each([
    ["月額500円を12か月払うといくらになりますか", "年間の料金は6,000円です。"],
    ["500円の商品を3個買った合計は", "料金の合計は1,500円です。"],
    ["定価10,000円の20%引きの価格は", "価格は8,000円です。"],
    ["年会費1.2万円のカードについて", "年会費は12,000円ですね。"],
    ["月額５００円のプランについて", "月額500円のプランですね。"],
    ["月額500円で初月無料、12か月使うと料金は", "料金は合計5,500円です。"],
    ["時給1,200円で8時間働くといくら", "給与は9,600円です。"],
  ])("keeps calculation derived from the question: %s", (question, sentence) => {
    const answer = `${sentence}${filler}`;
    const gate = applyOriginCommercialNumericGate(question, answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("shadow mode reports removals but delivers the text unchanged", () => {
    const answer = `年会費は12,000円です。${filler}`;
    const gate = applyOriginCommercialNumericGate("年会費は", answer, { mode: "shadow" });
    expect(gate.removedCount).toBe(1);
    expect(gate.text).toBe(answer);
    expect(gate.mode).toBe("shadow");
  });

  it("off mode is a no-op", () => {
    const answer = `年会費は12,000円です。${filler}`;
    const gate = applyOriginCommercialNumericGate("年会費は", answer, { mode: "off" });
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });
});

describe("kanji numeral scan is linear (CodeQL polynomial-redos, alert 1070)", () => {
  const filler = "概要として、導入前に条件を確認することが大切です。サポート体制や解約条件も合わせて見ておくと安心です。";

  it("handles a long kanji run with no following unit without removing", () => {
    // The old /([一…億]+)\s*(円|…)/g backtracked at every start
    // position inside such a run (quadratic in the run length).
    const answer = `年会費は${"一万".repeat(10_000)}の区分です。${filler}`;
    const gate = applyOriginCommercialNumericGate("年会費は", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("handles a long kanji run in the question without hanging", () => {
    const question = `年会費は${"一万".repeat(10_000)}ですか`;
    const answer = `年会費は一万二千円です。${filler}`;
    const gate = applyOriginCommercialNumericGate(question, answer);
    expect(gate.removedCount).toBe(1);
    expect(gate.text).not.toContain("一万二千円");
  });

  it("still removes a long kanji run that does end in a unit", () => {
    const answer = `年会費は${"一".repeat(5_000)}円です。${filler}`;
    const gate = applyOriginCommercialNumericGate("年会費は", answer);
    expect(gate.removedCount).toBe(1);
  });

  it.each([
    "年会費は一万二千 円です。",
    "年会費は一万二千　円です。",
    "年会費は一万二千\t円です。",
    "会員数は三千人です。",
    "提携施設数は一万施設です。",
    "年会費は一万円で、会員数は三千人です。",
    "区分は一二三で、年会費は一万円です。",
  ])("removes kanji figure at scan boundaries: %s", (sentence) => {
    const gate = applyOriginCommercialNumericGate("年会費と会員数は", `${sentence}${filler}`);
    expect(gate.removedCount).toBe(1);
  });

  it.each([
    "年会費は一万二千ほどです。",
    "提携施設数は一万施です。",
    "年会費は一万二千の区分です。",
  ])("keeps kanji run without a complete unit: %s", (sentence) => {
    const answer = `${sentence}${filler}`;
    const gate = applyOriginCommercialNumericGate("年会費と提携施設数は", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("keeps a figure the question supplied in kanji numerals", () => {
    const answer = `年会費は12,000円ですね。${filler}`;
    const gate = applyOriginCommercialNumericGate("年会費は一万二千円のカードについて", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });

  it("keeps a kanji figure derived from the question's kanji figure", () => {
    const answer = `年間の料金は六万円です。${filler}`;
    const gate = applyOriginCommercialNumericGate("月額五千円のプランの年間料金は", answer);
    expect(gate.removedCount).toBe(0);
    expect(gate.text).toBe(answer);
  });
});

describe("commercial gate — mixed calculation + commercial ask (2027-01-02)", () => {
  it("case 6: keeps the derivable calculation, removes only the ungrounded commercial figure", () => {
    const answer = "月額500円の年間料金は6,000円です。年会費は12,000円で、提携ホテル数は300施設です。契約前に条件を確認することが大切です。サポート体制も合わせて見ておくと安心です。";
    const gate = applyOriginCommercialNumericGate(
      "月額500円のプランは年間いくらですか。年会費と提携ホテル数も教えてください。",
      answer,
    );
    expect(gate.text).toContain("6,000円");
    expect(gate.text).not.toContain("12,000");
    expect(gate.text).not.toContain("300施設");
    expect(gate.removedCount).toBeGreaterThanOrEqual(1);
  });

  it("case 4: an ungrounded annual fee is never asserted as-is", () => {
    const answer = "プレミアム旅行カードの年会費は12,000円です。還元率は2%です。";
    const gate = applyOriginCommercialNumericGate("プレミアム旅行カードの年会費と還元率を教えてください。", answer);
    expect(gate.text).not.toContain("12,000");
    expect(gate.text).not.toContain("2%");
  });
});

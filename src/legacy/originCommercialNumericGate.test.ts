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

  it("exempts attributed and hedged sentences", () => {
    const answer = "公式サイトによると年会費は12,000円です。会員数は100万人と言われています。";
    const gate = applyOriginCommercialNumericGate("年会費と会員数は", answer);
    expect(gate.removedCount).toBe(0);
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
  });
});

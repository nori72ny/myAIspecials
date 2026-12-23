import { describe, expect, it } from "vitest";
import { normalizeLatexToPlainText } from "./OriginLatexPlainText.js";

describe("normalizeLatexToPlainText (Q17-01)", () => {
  it("rewrites the production compound-interest form to plain text", () => {
    const input = "複利の計算式は次のとおりです。\n[ \\text{将来価値} = 1,000,000 \\times (1+0.03)^5 = 1,159,274 ]\nしたがって約1,159,274円になります。";
    const out = normalizeLatexToPlainText(input);
    expect(out).not.toContain("\\text");
    expect(out).not.toContain("\\times");
    expect(out).toContain("将来価値 = 1,000,000 × (1+0.03)^5 = 1,159,274");
    expect(out).toContain("約1,159,274円になります");
  });

  it("handles proper delimiters, fractions, roots and scripts", () => {
    expect(normalizeLatexToPlainText("式は \\[ x = \\frac{1}{2} \\] です")).toContain("x = 1/2");
    expect(normalizeLatexToPlainText("式は \\( \\sqrt{16} = 4 \\) です")).toContain("√16 = 4");
    expect(normalizeLatexToPlainText("面積は $r^{2}\\pi$ です")).toContain("r^2π");
    expect(normalizeLatexToPlainText("合計は $$a_{1} + a_{2}$$ です")).toContain("a_1 + a_2");
    expect(normalizeLatexToPlainText("確率は \\( p \\leq 0.05 \\) です")).toContain("p ≤ 0.05");
    expect(normalizeLatexToPlainText("式 \\[ \\frac{a+b}{c} \\]")).toContain("(a+b)/(c)");
  });

  it("does not fuse a fraction with an adjacent digit (daily patrol 2026-12-23)", () => {
    expect(normalizeLatexToPlainText("割合は \\( \\frac{10}{110}8\\% \\) です")).toContain("(10/110)8%");
    expect(normalizeLatexToPlainText("割合は \\( 2\\frac{1}{2} \\) です")).toContain("2(1/2)");
    expect(normalizeLatexToPlainText("式は \\[ x = \\frac{1}{2} \\] です")).toContain("x = 1/2");
  });

  it("leaves ordinary text and stray backslashes untouched", () => {
    const path = "ファイルは C:\\Users\\nori にあります。価格は100\\u5186ではありません。";
    expect(normalizeLatexToPlainText(path)).toBe(path);
    const plain = "売上は1,000,000円で、前年比105%です。[資料] を参照してください。";
    expect(normalizeLatexToPlainText(plain)).toBe(plain);
  });

  it("does not rewrite code spans or fenced blocks", () => {
    const input = "コマンドは `\\text{abc}` のままです。\n```\n\\frac{1}{2}\n```\n式 \\( \\frac{1}{2} \\) は直します。";
    const out = normalizeLatexToPlainText(input);
    expect(out).toContain("`\\text{abc}`");
    expect(out).toContain("\\frac{1}{2}\n```");
    expect(out).toContain("式 1/2 は直します");
  });

  it("never alters digits", () => {
    const input = "[ \\text{値} = 12,345 \\times 678 ]";
    const out = normalizeLatexToPlainText(input);
    expect(out).toContain("12,345");
    expect(out).toContain("678");
  });
});

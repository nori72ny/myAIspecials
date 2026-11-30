import { describe, expect, it } from "vitest";
import { checkOriginPremiseExamination } from "./OriginPremiseExaminationCheck.js";

const LONG_ANALYSIS = "この事業の売上は来期120万円規模と見込まれます。利益率の分析では、現在の価格設定を維持する限り、粗利は安定する見通しです。今後の判断では仕入価格の動向が重要になります。";

describe("premise examination form (shadow)", () => {
  it("flags an analysis answer with no stated premise", () => {
    const r = checkOriginPremiseExamination(LONG_ANALYSIS);
    expect(r.applicable).toBe(true);
    expect(r.findings).toContain("PREMISE_NOT_STATED");
  });

  it("flags stated premises without a sensitivity note", () => {
    const r = checkOriginPremiseExamination(`${LONG_ANALYSIS}前提として、仕入価格は現状維持と仮定しています。`);
    expect(r.findings).toContain("SENSITIVITY_NOTE_MISSING");
    expect(r.findings).not.toContain("PREMISE_NOT_STATED");
  });

  it("passes when premises and sensitivity are both stated", () => {
    const r = checkOriginPremiseExamination(
      `${LONG_ANALYSIS}前提として、仕入価格は現状維持と仮定しています。仕入価格が変わると粗利の見通しも変わります。`,
    );
    expect(r.findings).not.toContain("PREMISE_NOT_STATED");
    expect(r.findings).not.toContain("SENSITIVITY_NOTE_MISSING");
  });

  it("flags definitive causation without a hedge (ruling: no causal engine, discipline only)", () => {
    const r = checkOriginPremiseExamination(`${LONG_ANALYSIS}売上減少の原因は価格設定である。前提として現状維持を仮定し、変わると結果も変わります。`);
    expect(r.findings).toContain("CAUSATION_OVERCLAIM");
  });

  it("does not flag hedged causation", () => {
    const r = checkOriginPremiseExamination(`${LONG_ANALYSIS}価格設定が原因で売上が減った可能性があります。前提として現状維持を仮定し、変わると結果も変わります。`);
    expect(r.findings).not.toContain("CAUSATION_OVERCLAIM");
  });

  it("flags absolute certainty attached to an estimate (confidence calibration)", () => {
    const r = checkOriginPremiseExamination(`${LONG_ANALYSIS}来期の売上見込みは必ず達成できます。前提として現状維持を仮定し、変わると結果も変わります。`);
    expect(r.findings).toContain("CONFIDENCE_UNCALIBRATED");
  });

  it("short non-analysis text is not applicable", () => {
    const r = checkOriginPremiseExamination("売上の計算です。");
    expect(r.applicable).toBe(false);
  });
});

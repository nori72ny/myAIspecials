import { describe, expect, it } from "vitest";
import { checkOriginNumericPresentation } from "./OriginNumericPresentationCheck";

const codes = (text: string) => checkOriginNumericPresentation(text).map((f) => f.code);

describe("checkOriginNumericPresentation — natural frequency", () => {
  it("flags a probability % with no frequency co-presentation", () => {
    expect(codes("検査で陽性の場合、実際に病気である確率は15.4%です。")).toContain("NATURAL_FREQUENCY_MISSING");
  });
  it("passes when the frequency form rides along", () => {
    expect(codes("実際に病気である確率は15.4%です（1,000件中154件）。")).not.toContain("NATURAL_FREQUENCY_MISSING");
  });
  it("does not flag non-probability percents", () => {
    expect(codes("消費税率は10%です。")).not.toContain("NATURAL_FREQUENCY_MISSING");
  });
});

describe("checkOriginNumericPresentation — % vs points", () => {
  it("flags the point difference stated as a relative percent", () => {
    expect(codes("金利は2%から2.5%になりました。これは0.5%上がったことになります。")).toContain("PERCENT_POINT_CONFUSION");
  });
  it("passes when the relative percent is stated correctly", () => {
    expect(codes("金利は2%から2.5%になりました。これは25%上がったことになります。")).not.toContain("PERCENT_POINT_CONFUSION");
  });
  it("passes when points are named as points", () => {
    expect(codes("金利は2%から2.5%になりました。0.5ポイントの上昇です。")).not.toContain("PERCENT_POINT_CONFUSION");
  });
});

describe("checkOriginNumericPresentation — point estimates", () => {
  it("flags a forecast stated as a single point value", () => {
    expect(codes("来年の売上は1億2,000万円になると予測しています。")).toContain("POINT_ESTIMATE_WITHOUT_INTERVAL");
  });
  it("passes an interval forecast", () => {
    expect(codes("来年の売上は1億1,600万円〜1億2,400万円の範囲と予測しています。")).not.toContain("POINT_ESTIMATE_WITHOUT_INTERVAL");
  });
  it("does not flag a non-forecast statement of fact", () => {
    expect(codes("今年の売上は1億2,000万円でした。")).not.toContain("POINT_ESTIMATE_WITHOUT_INTERVAL");
  });
  it("returns no findings for empty text", () => {
    expect(checkOriginNumericPresentation("")).toEqual([]);
  });
});

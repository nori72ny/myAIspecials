import { describe, expect, it } from "vitest";
import {
  numericCagr,
  numericContributionPercent,
  numericDivisionRemainder,
  numericGeometricMean,
  numericInverseScaleDays,
  numericMean,
  numericMedian,
  numericMixtureConcentrationPercent,
  numericMode,
  numericMovingAverage,
  numericPearsonCorrelation,
  numericPercentChange,
  numericPercentOf,
  numericPointDifference,
  numericProportionalScale,
  numericRatio,
  numericSharePercent,
  numericStandardDeviation,
  numericSumFromMean,
  numericTaxChain,
  numericVariance,
  numericWeightedMean,
} from "./originNumericPrimitives";

describe("originNumericPrimitives — arithmetic", () => {
  it("percentOf computes and reverse-checks", () => {
    const r = numericPercentOf(2000000, 15);
    expect(r.ok && r.value).toBe(300000);
  });
  it("percentChange uses the old value as denominator", () => {
    const r = numericPercentChange(240, 300);
    expect(r.ok && r.value.rateFraction).toBeCloseTo(0.25, 10);
    const down = numericPercentChange(500, 425);
    expect(down.ok && down.value.rateFraction).toBeCloseTo(-0.15, 10);
  });
  it("percentChange on a zero base fails as division-by-zero", () => {
    expect(numericPercentChange(0, 100)).toMatchObject({ ok: false, reason: "division-by-zero" });
  });
  it("pointDifference is points, not percent", () => {
    const r = numericPointDifference(2, 2.5);
    expect(r.ok && r.value).toBeCloseTo(0.5, 10);
  });
  it("ratio and sharePercent are inverses in shape", () => {
    expect(numericRatio(12000, 3000)).toMatchObject({ ok: true, value: 4 });
    expect(numericSharePercent(3000, 12000)).toMatchObject({ ok: true, value: 25 });
  });
  it("divisionRemainder keeps quotient × divisor + remainder = dividend", () => {
    const r = numericDivisionRemainder(1000, 3);
    expect(r.ok && r.value).toEqual({ quotient: 333, remainder: 1 });
  });
  it("proportional and inverse scales", () => {
    const p = numericProportionalScale(900, 6, 14);
    expect(p.ok && p.value.value).toBe(2100);
    expect(p.ok && p.value.unitValue).toBe(150);
    expect(numericInverseScaleDays(8, 12, 12)).toMatchObject({ ok: true, value: 8 });
  });
  it("taxChain applies discount then tax with whole-yen totals", () => {
    const r = numericTaxChain(10000, 20, 10);
    expect(r.ok && r.value).toEqual({ discountedYen: 8000, taxYen: 800, totalYen: 8800 });
    const noDiscount = numericTaxChain(25000, 30, 10);
    expect(noDiscount.ok && noDiscount.value.totalYen).toBe(19250);
  });
});

describe("originNumericPrimitives — statistics", () => {
  it("mean / median / mode with definitions", () => {
    expect(numericMean([12, 18, 20, 22, 28])).toMatchObject({ ok: true, value: 20 });
    expect(numericMedian([4, 8, 15, 16, 23, 42])).toMatchObject({ ok: true, value: 15.5 });
    expect(numericMedian([7, 3, 9, 1, 5])).toMatchObject({ ok: true, value: 5 });
    expect(numericMode([3, 5, 5, 7, 9, 9, 9])).toMatchObject({ ok: true, value: [9] });
  });
  it("weighted mean respects weights and stays inside the value range", () => {
    expect(numericWeightedMean([80, 90, 70], [3, 2, 5])).toMatchObject({ ok: true, value: 77 });
    expect(numericWeightedMean([90, 70], [2, 3])).toMatchObject({ ok: true, value: 78 });
  });
  it("population vs sample standard deviation are distinct definitions", () => {
    const pop = numericStandardDeviation([2, 4, 4, 4, 5, 5, 7, 9], "population");
    expect(pop.ok && pop.value).toBeCloseTo(2, 10);
    expect(pop.ok && pop.definition).toContain("母集団");
    const sample = numericStandardDeviation([10, 12, 14], "sample");
    expect(sample.ok && sample.value).toBeCloseTo(2, 10);
    expect(sample.ok && sample.definition).toContain("標本");
    expect(numericVariance([2, 4, 4, 4, 5, 5, 7, 9], "population")).toMatchObject({ ok: true, value: 4 });
  });
  it("sample variance with one element is insufficient-input", () => {
    expect(numericVariance([5], "sample")).toMatchObject({ ok: false, reason: "insufficient-input" });
  });
  it("geometric mean and CAGR reverse-check", () => {
    expect(numericGeometricMean([4, 9])).toMatchObject({ ok: true, value: 6 });
    const cagr = numericCagr(100, 121, 2);
    expect(cagr.ok && cagr.value).toBeCloseTo(0.1, 10);
    const cagr3 = numericCagr(1000, 1331, 3);
    expect(cagr3.ok && cagr3.value).toBeCloseTo(0.1, 10);
  });
  it("moving average and correlation", () => {
    expect(numericMovingAverage([10, 20, 30, 40, 50], 3)).toMatchObject({ ok: true, value: [20, 30, 40] });
    expect(numericPearsonCorrelation([1, 2, 3, 4], [2, 4, 6, 8])).toMatchObject({ ok: true, value: 1 });
    expect(numericPearsonCorrelation([1, 2, 3, 4], [8, 6, 4, 2])).toMatchObject({ ok: true, value: -1 });
  });
  it("mixture concentration is a weighted mean bounded by the parts", () => {
    const r = numericMixtureConcentrationPercent([
      { concentrationPercent: 10, amount: 200 },
      { concentrationPercent: 30, amount: 300 },
    ]);
    expect(r.ok && r.value).toBeCloseTo(22, 10);
  });
  it("sumFromMean and contribution", () => {
    expect(numericSumFromMean(24, 6)).toMatchObject({ ok: true, value: 144 });
    expect(numericContributionPercent(50, 200)).toMatchObject({ ok: true, value: 25 });
  });
  it("rejects empty and oversized sequences", () => {
    expect(numericMean([]).ok).toBe(false);
    expect(numericMean(new Array(201).fill(1)).ok).toBe(false);
    expect(numericMean(new Array(200).fill(1)).ok).toBe(true);
  });
});

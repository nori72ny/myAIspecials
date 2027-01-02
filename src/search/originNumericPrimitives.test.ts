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
  numericAhpWeights,
  numericAnnuityFutureValue,
  numericAnnuityPresentValue,
  numericBayesPosterior,
  numericBinomialExactly,
  numericBreakEvenQuantity,
  numericBreakEvenSalesByMargin,
  numericClassicalProbability,
  numericCombination,
  numericCompoundFutureValue,
  numericCompoundPresentValue,
  numericConditionalProbability,
  numericDrawWithoutReplacement,
  numericEffectiveAnnualRatePercent,
  numericExpectedValue,
  numericGrossFromMargin,
  numericGrossProfit,
  numericIndependentAll,
  numericFixedAmountOff,
  numericIndependentAtLeastOne,
  numericIndependentPair,
  numericLoanPayment,
  numericMonthlyAnnuityFutureValue,
  numericPercentAdjust,
  numericPermutation,
  numericSimpleFutureValue,
  numericTwoDiceSum,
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

describe("originNumericPrimitives — finance (Wave 2)", () => {
  it("compound FV/PV round-trip", () => {
    const fv3 = numericCompoundFutureValue(1000000, 5, 3);
    expect(fv3.ok && Math.abs(fv3.value - 1157625) < 1e-6).toBe(true);
    const pv3 = numericCompoundPresentValue(1331000, 10, 3);
    expect(pv3.ok && Math.abs(pv3.value - 1000000) < 1e-6).toBe(true);
    const sfv = numericSimpleFutureValue(1000000, 2, 5);
    expect(sfv.ok && Math.abs(sfv.value - 1100000) < 1e-6).toBe(true);
  });
  it("annuity FV and PV by separate path", () => {
    const fv = numericAnnuityFutureValue(100000, 5, 3);
    expect(fv.ok && Math.abs(fv.value.total - 315250) < 1e-6).toBe(true);
    const pv = numericAnnuityPresentValue(200000, 5, 3);
    expect(pv.ok && Math.abs(pv.value - 544649.68) < 1).toBe(true);
  });
  it("loan payment incl. the zero-rate path", () => {
    const loan = numericLoanPayment(2000000, 2, 24);
    expect(loan.ok && Math.abs(loan.value.monthly - 85081) < 1).toBe(true);
    expect(loan.ok && Math.abs(loan.value.totalInterest - 41933) < 5).toBe(true);
    const zero = numericLoanPayment(3000000, 0, 36);
    expect(zero.ok && Math.abs(zero.value.monthly - 83333.333) < 0.01).toBe(true);
  });
  it("effective annual rate", () => {
    const ear = numericEffectiveAnnualRatePercent(1, 12);
    expect(ear.ok && Math.abs(ear.value - 12.6825) < 0.001).toBe(true);
  });
  it("break-even, incl. no-solution", () => {
    const be = numericBreakEvenQuantity(500000, 2000, 1200);
    expect(be).toMatchObject({ ok: true, value: { quantity: 625, sales: 1250000 } });
    expect(numericBreakEvenQuantity(300000, 1000, 1200)).toMatchObject({ ok: false, reason: "no-solution" });
    expect(numericBreakEvenSalesByMargin(900000, 30)).toMatchObject({ ok: true, value: 3000000 });
  });
  it("gross profit family", () => {
    expect(numericGrossProfit(800000, 560000)).toMatchObject({ ok: true, value: { profit: 240000, marginPercent: 30, costRatioPercent: 70 } });
    expect(numericGrossFromMargin(500000, 20)).toMatchObject({ ok: true, value: { profit: 100000, cost: 400000 } });
  });
});

describe("originNumericPrimitives — probability (Wave 2)", () => {
  it("conditional probability and Bayes with frequency breakdown", () => {
    expect(numericConditionalProbability(40, 10)).toMatchObject({ ok: true, value: 25 });
    const bayes = numericBayesPosterior(1, 90, 5);
    expect(bayes.ok && Math.abs(bayes.value.posteriorPercent - 15.3846) < 0.001).toBe(true);
    expect(bayes.ok && bayes.value.breakdown).toMatchObject({ scale: 10000, targetCount: 100, truePositive: 90, falsePositive: 495, totalPositive: 585 });
  });
  it("expected value validates the probability sum", () => {
    const ev = numericExpectedValue([
      { probabilityPercent: 10, value: 10000 },
      { probabilityPercent: 30, value: 1000 },
      { probabilityPercent: 60, value: 0 },
    ]);
    expect(ev).toMatchObject({ ok: true, value: { expected: 1300 } });
    expect(numericExpectedValue([{ probabilityPercent: 50, value: 100 }])).toMatchObject({ ok: false, reason: "domain-error" });
  });
  it("independent composition, classical probability, draws, binomial, dice", () => {
    const ia = numericIndependentAll(80, 2);
    expect(ia.ok && Math.abs(ia.value - 64) < 1e-9).toBe(true);
    const alo = numericIndependentAtLeastOne(30, 3);
    expect(alo.ok && Math.abs(alo.value - 65.7) < 1e-9).toBe(true);
    expect(numericClassicalProbability(4, 10)).toMatchObject({ ok: true, value: 40 });
    const draw = numericDrawWithoutReplacement(4, 10, 2);
    expect(draw.ok && Math.abs(draw.value - 13.3333) < 0.001).toBe(true);
    expect(numericBinomialExactly(3, 2, 50)).toMatchObject({ ok: true, value: 37.5 });
    expect(numericTwoDiceSum(7)).toMatchObject({ ok: true, value: { favorable: 6, percent: 16.666666666666664 } });
  });
  it("combination and permutation", () => {
    expect(numericCombination(5, 2)).toMatchObject({ ok: true, value: 10 });
    expect(numericPermutation(5, 5)).toMatchObject({ ok: true, value: 120 });
    expect(numericPermutation(5, 2)).toMatchObject({ ok: true, value: 20 });
  });
});

describe("originNumericPrimitives — AHP (Phase 2 asset)", () => {
  it("weights sum to 1 and CR is 0 for a perfectly consistent matrix", () => {
    const r = numericAhpWeights([
      [1, 2, 4],
      [1 / 2, 1, 2],
      [1 / 4, 1 / 2, 1],
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Math.abs(r.value.weights[0] - 4 / 7) < 1e-9).toBe(true);
      expect(Math.abs(r.value.consistencyRatio) < 1e-9).toBe(true);
    }
  });
  it("rejects a non-reciprocal matrix", () => {
    expect(numericAhpWeights([
      [1, 2],
      [1 / 3, 1],
    ])).toMatchObject({ ok: false, reason: "domain-error" });
  });
});

describe("originNumericPrimitives — 2026-12-30 widening primitives", () => {
  it("percent adjust and fixed amount off, with domain failures", () => {
    expect(numericPercentAdjust(64000, 35, "increase")).toMatchObject({ ok: true, value: 86400 });
    expect(numericPercentAdjust(86400, 20, "decrease")).toMatchObject({ ok: true, value: 69120 });
    expect(numericPercentAdjust(1000, 150, "decrease")).toMatchObject({ ok: false, reason: "domain-error" });
    expect(numericFixedAmountOff(40800, 2000)).toMatchObject({ ok: true, value: 38800 });
    expect(numericFixedAmountOff(40800, 50000)).toMatchObject({ ok: false, reason: "domain-error" });
  });
  it("monthly annuity future value (month-end deposits, monthly rate)", () => {
    const r = numericMonthlyAnnuityFutureValue(30000, 0.2, 36);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Math.abs(r.value.total - 1118671.12) < 0.01).toBe(true);
      expect(r.value.contributions).toBe(1080000);
    }
    expect(numericMonthlyAnnuityFutureValue(30000, 0, 36)).toMatchObject({ ok: true, value: { total: 1080000 } });
    expect(numericMonthlyAnnuityFutureValue(0, 0.2, 36)).toMatchObject({ ok: false, reason: "domain-error" });
    expect(numericMonthlyAnnuityFutureValue(30000, 0.2, 0)).toMatchObject({ ok: false, reason: "domain-error" });
  });
  it("independent pair: both and at-least-one, cross-checked", () => {
    const pair = numericIndependentPair(40, 30);
    expect(pair.ok).toBe(true);
    if (pair.ok) {
      expect(Math.abs(pair.value.bothPercent - 12) < 1e-9).toBe(true);
      expect(Math.abs(pair.value.atLeastOnePercent - 58) < 1e-9).toBe(true);
    }
    const zeroPair = numericIndependentPair(0, 30);
    expect(zeroPair.ok && zeroPair.value.bothPercent === 0 && Math.abs(zeroPair.value.atLeastOnePercent - 30) < 1e-9).toBe(true);
    expect(numericIndependentPair(140, 30)).toMatchObject({ ok: false, reason: "domain-error" });
  });
});

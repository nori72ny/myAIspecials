import { describe, expect, it } from "vitest";
import {
  computeSalesKpiTree,
  detectStalledDeals,
  parseSalesAnalysisFigures,
  reconcileForecastVsActual,
  SALES_GRADE_WEIGHTS_PROVISIONAL,
  type SalesDealInput,
} from "./OriginSalesKpi.js";

// Hand-computed fixtures: every expected figure below was derived by
// hand from the fixture inputs (the arithmetic is shown in comments),
// so the tests pin the engine to independent values, not to itself.

const DEALS: SalesDealInput[] = [
  { id: "a", name: "A社", amountYen: 3_000_000, grade: "A" },
  { id: "b", name: "B社", amountYen: 2_000_000, grade: "B" },
  { id: "c", name: "C社", amountYen: 1_000_000, grade: "C" },
  { id: "d", name: "D社", amountYen: 4_000_000, probabilityPercent: 50 },
  { id: "e", name: "E社", amountYen: 500_000 },
];
// raw = 3,000,000+2,000,000+1,000,000+4,000,000+500,000 = 10,500,000
// weighted = 3,000,000*0.7 + 2,000,000*0.45 + 1,000,000*0.2 + 4,000,000*0.5 + 0
//          = 2,100,000 + 900,000 + 200,000 + 2,000,000 = 5,200,000

describe("computeSalesKpiTree", () => {
  it("computes the full KPI tree with exact hand-computed values", () => {
    const result = computeSalesKpiTree({
      targetRevenueYen: 10_000_000,
      achievedRevenueYen: 4_000_000,
      deals: DEALS,
      averageCycleDays: 40,
      winRate: 0.25,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { tree } = result;
    expect(tree.achievementRatePercent).toBe(40.0); // 4,000,000 / 10,000,000
    expect(tree.pipelineRawYen).toBe(10_500_000);
    expect(tree.pipelineWeightedYen).toBe(5_200_000);
    expect(tree.unweightedDealCount).toBe(1); // E社 has no weight basis
    expect(tree.gapYen).toBe(800_000); // 10,000,000 - 4,000,000 - 5,200,000
    expect(tree.averageDealYen).toBe(2_100_000); // 10,500,000 / 5
    expect(tree.requiredAdditionalOrders).toBe(1); // ceil(800,000 / 2,100,000)
    expect(tree.requiredAdditionalMeetings).toBe(4); // ceil(1 / 0.25)
    expect(tree.coverageRaw).toBe(1.45); // (4,000,000 + 10,500,000) / 10,000,000
    expect(tree.coverageWeighted).toBe(0.92); // (4,000,000 + 5,200,000) / 10,000,000
    expect(tree.velocityYenPerDay).toBe(130_000); // 5,200,000 / 40 days
    expect(tree.gradeWeightsProvisional).toBe(true);
    // Self-verification: every check diff is exactly zero.
    expect(result.verified).toBe(true);
    for (const check of result.checks) expect(check.diffYen, check.name).toBe(0);
  });

  it("carries the ±0.1 sensitivity of the provisional grade weights", () => {
    const result = computeSalesKpiTree({ targetRevenueYen: 10_000_000, achievedRevenueYen: 4_000_000, deals: DEALS });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // -0.1: A 0.6 -> 1,800,000; B 0.35 -> 700,000; C 0.1 -> 100,000; D unchanged 2,000,000
    // +0.1: A 0.8 -> 2,400,000; B 0.55 -> 1,100,000; C 0.3 -> 300,000; D unchanged 2,000,000
    expect(result.tree.gradeSensitivity).toEqual({
      weightedYenAtMinus: 4_600_000,
      weightedYenAtPlus: 5_800_000,
      gapYenAtMinus: 1_400_000, // 10,000,000 - 4,000,000 - 4,600,000
      gapYenAtPlus: 200_000, // 10,000,000 - 4,000,000 - 5,800,000
    });
  });

  it("reports a closed gap as zero required orders, with the surplus visible in the gap", () => {
    const result = computeSalesKpiTree({
      targetRevenueYen: 5_000_000,
      achievedRevenueYen: 4_800_000,
      deals: [{ id: "x", amountYen: 1_000_000, probabilityPercent: 50 }],
      winRate: 0.2,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tree.gapYen).toBe(-300_000); // 5,000,000 - 4,800,000 - 500,000
    expect(result.tree.requiredAdditionalOrders).toBe(0);
    expect(result.tree.requiredAdditionalMeetings).toBe(0);
    expect(result.verified).toBe(true);
  });

  it("leaves achieved-dependent fields undetermined (null) when achieved is unknown", () => {
    const result = computeSalesKpiTree({
      targetRevenueYen: 10_000_000,
      deals: [{ id: "a", amountYen: 2_000_000, grade: "A" }],
      averageCycleDays: 20,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tree.achievementRatePercent).toBeNull();
    expect(result.tree.gapYen).toBeNull();
    expect(result.tree.coverageRaw).toBeNull();
    expect(result.tree.coverageWeighted).toBeNull();
    expect(result.tree.requiredAdditionalOrders).toBeNull();
    expect(result.tree.velocityYenPerDay).toBe(70_000); // 1,400,000 / 20
    expect(result.tree.gradeSensitivity?.gapYenAtMinus).toBeNull();
  });

  it("returns reason codes instead of throwing or inventing", () => {
    expect(computeSalesKpiTree({ targetRevenueYen: 0, deals: [] })).toEqual({ ok: false, reason: "TARGET_MISSING" });
    expect(computeSalesKpiTree({ targetRevenueYen: 1_000_000, achievedRevenueYen: -1, deals: [] })).toEqual({ ok: false, reason: "INVALID_ACHIEVED" });
    expect(computeSalesKpiTree({ targetRevenueYen: 1_000_000, deals: [{ id: "x", amountYen: -100 }] })).toEqual({ ok: false, reason: "INVALID_DEAL_AMOUNT" });
  });

  it("pins the provisional grade weights (coordinator ruling 2026-11-30)", () => {
    expect(SALES_GRADE_WEIGHTS_PROVISIONAL).toEqual({ A: 0.7, B: 0.45, C: 0.2 });
  });
});

describe("detectStalledDeals", () => {
  it("uses the average cycle x 1.5 as the threshold and the activity age first", () => {
    const result = detectStalledDeals([
      { id: "x", name: "X社", amountYen: 100, lastActivityDaysAgo: 50 },
      { id: "y", name: "Y社", amountYen: 100, createdDaysAgo: 60 },
      { id: "z", name: "Z社", amountYen: 100, lastActivityDaysAgo: 45 },
      { id: "w", name: "W社", amountYen: 100 },
    ], { averageCycleDays: 30 });
    expect(result.thresholdDays).toBe(45); // 30 * 1.5
    expect(result.thresholdBasis).toBe("average-cycle-x1.5");
    expect(result.stalled.map((deal) => deal.id)).toEqual(["x", "y"]); // 45 days exactly is not stalled
    expect(result.stalled[1].ageBasis).toBe("created");
    expect(result.excludedCount).toBe(1); // W社 has no age at all
  });

  it("falls back to the provisional 45 days when no cycle is known", () => {
    const result = detectStalledDeals([{ id: "x", amountYen: 100, lastActivityDaysAgo: 46 }]);
    expect(result.thresholdDays).toBe(45);
    expect(result.thresholdBasis).toBe("fallback-45-days");
    expect(result.stalled).toHaveLength(1);
  });
});

describe("reconcileForecastVsActual", () => {
  it("computes amount, rate and unit-price differences", () => {
    const result = reconcileForecastVsActual({ forecastYen: 8_000_000, actualYen: 6_600_000, forecastDeals: 10, actualDeals: 10 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reconciliation.diffYen).toBe(-1_400_000);
    expect(result.reconciliation.diffPercent).toBe(-17.5); // -1,400,000 / 8,000,000
    expect(result.reconciliation.forecastUnitYen).toBe(800_000);
    expect(result.reconciliation.actualUnitYen).toBe(660_000);
    expect(result.reconciliation.unitDiffYen).toBe(-140_000);
  });

  it("returns reason codes for missing sides", () => {
    expect(reconcileForecastVsActual({ actualYen: 100 })).toEqual({ ok: false, reason: "FORECAST_MISSING" });
    expect(reconcileForecastVsActual({ forecastYen: 100 })).toEqual({ ok: false, reason: "ACTUAL_MISSING" });
    expect(reconcileForecastVsActual({ forecastYen: -5, actualYen: 100 })).toEqual({ ok: false, reason: "INVALID_AMOUNT" });
  });
});

describe("parseSalesAnalysisFigures", () => {
  it("extracts achieved revenue, cycle and enumerated deals, skipping aggregate figures", () => {
    const figures = parseSalesAnalysisFigures(
      "今期の売上目標は1億円、実績は6,200万円です。案件は、A社 300万円 確度A、B社 200万円 確度B 60日前から動きなし、C社 150万円 50%、D社 100万円。平均サイクルは30日です。成約率は25%です。",
    );
    expect(figures.achievedRevenueYen).toBe(62_000_000);
    expect(figures.averageCycleDays).toBe(30);
    expect(figures.deals).toHaveLength(4);
    expect(figures.deals[0]).toMatchObject({ name: "A社", amountYen: 3_000_000, grade: "A" });
    expect(figures.deals[1]).toMatchObject({ name: "B社", amountYen: 2_000_000, grade: "B", lastActivityDaysAgo: 60 });
    expect(figures.deals[2]).toMatchObject({ name: "C社", amountYen: 1_500_000, probabilityPercent: 50 });
    expect(figures.deals[3]).toMatchObject({ name: "D社", amountYen: 1_000_000 });
  });

  it("reads full-width digits and grade letters", () => {
    const figures = parseSalesAnalysisFigures("Ａ社 ３００万円 確度Ａ");
    expect(figures.deals).toHaveLength(1);
    expect(figures.deals[0]).toMatchObject({ name: "A社", amountYen: 3_000_000, grade: "A" });
  });

  it("reads grade-first deals joined by と (2026-11-30 production question, verbatim)", () => {
    const figures = parseSalesAnalysisFigures(
      "目標1000万円、実績600万円、見込みは確度Aの案件300万円と確度Bの案件200万円があります。達成見込みを分析して",
    );
    expect(figures.targetRevenueYen).toBe(10_000_000);
    expect(figures.achievedRevenueYen).toBe(6_000_000);
    expect(figures.deals).toHaveLength(2);
    expect(figures.deals[0]).toMatchObject({ name: "確度Aの案件", amountYen: 3_000_000, grade: "A" });
    expect(figures.deals[1]).toMatchObject({ name: "確度Bの案件", amountYen: 2_000_000, grade: "B" });
    const computed = computeSalesKpiTree({
      targetRevenueYen: figures.targetRevenueYen ?? 0,
      achievedRevenueYen: figures.achievedRevenueYen,
      deals: figures.deals,
    });
    expect(computed.ok).toBe(true);
    if (!computed.ok) return;
    // weighted = 3,000,000*0.7 + 2,000,000*0.45 = 3,000,000
    expect(computed.tree.pipelineWeightedYen).toBe(3_000_000);
    // gap = 10,000,000 - 6,000,000 - 3,000,000 = 1,000,000
    expect(computed.tree.gapYen).toBe(1_000_000);
    expect(computed.tree.achievementRatePercent).toBe(60);
  });

  it("reads a grade before the amount when a company name is present", () => {
    const figures = parseSalesAnalysisFigures("A社 確度A 300万円、B社 確度B 200万円");
    expect(figures.deals).toHaveLength(2);
    expect(figures.deals[0]).toMatchObject({ name: "A社", amountYen: 3_000_000, grade: "A" });
    expect(figures.deals[1]).toMatchObject({ name: "B社", amountYen: 2_000_000, grade: "B" });
  });

  it("finds nothing in a number-free request (the engine must not fire)", () => {
    const figures = parseSalesAnalysisFigures("今月の営業状況を分析して、未達の対策を考えて。");
    expect(figures.deals).toEqual([]);
    expect(figures.achievedRevenueYen).toBeUndefined();
    expect(figures.forecastRevenueYen).toBeUndefined();
    expect(figures.averageCycleDays).toBeUndefined();
  });
});

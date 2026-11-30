// Sales KPI deterministic computation engine (slice 1 of the
// analysis/proposal strengthening, ANALYSIS_PROPOSAL_STRENGTHENING_
// 2026-11-30 §3; playbook canon BUSINESS_CAPABILITY_PROGRAM_2026-11-13
// §2.2/§2.3).
//
// Until now the sales/analysis side of the business capability had no
// deterministic engine at all: a sales-analysis request fell through
// to a raw model answer with no computed KPI tree, no premise table
// instruction and no audit — while the owner's own work is sales.
// This module is the engine half of the fix. It is pure functions
// only: no I/O, no clock, no randomness. All arithmetic is done here,
// never by the model, and every result carries its own verification
// (checks whose diffs must be exactly zero).
//
// Discipline (mirrors the funnel backcast and the numeric primitives):
//  - Missing or unusable input never throws and never gets invented:
//    the computation returns a reason code, and individual tree
//    fields that cannot be derived are null (未確定), not guessed.
//  - Money is integer yen throughout. A deal's weighted amount is
//    rounded to integer yen once, at the deal level, so every sum and
//    the gap identity （目標 = 実績 + 加重見込み + ギャップ) hold
//    exactly, with zero verification diff by construction.
//  - Grade weights (A/B/C) are PROVISIONAL placeholders (coordinator
//    ruling, 2026-11-30): A=0.7 / B=0.45 / C=0.2. They are labelled
//    provisional in the result, and the tree always carries the
//    ±0.1 sensitivity of the weighted pipeline and the gap so an
//    answer can show how much the placeholder matters.
//  - The stall threshold is the average sales cycle x 1.5 (playbook
//    decision 2); when no cycle is known, 45 days is used and the
//    result says the threshold is the provisional fallback.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SalesDealInput {
  id: string;
  name?: string;
  amountYen: number;
  stage?: string;
  /** Close probability in percent (0-100). Wins over grade and stage. */
  probabilityPercent?: number;
  grade?: "A" | "B" | "C";
  expectedCloseMonth?: string;
  lastActivityDaysAgo?: number;
  createdDaysAgo?: number;
}

export interface SalesKpiInput {
  periodLabel?: string;
  targetRevenueYen: number;
  achievedRevenueYen?: number;
  deals: readonly SalesDealInput[];
  averageCycleDays?: number;
  /** Historical win rate (0-1) used only for 必要商談数. */
  winRate?: number;
  /** Overrides for the grade conversion table. */
  gradeWeights?: { A: number; B: number; C: number };
  /** Stage -> weight standard rates, when the caller has them. */
  stageWeights?: Readonly<Record<string, number>>;
}

export type SalesKpiReason =
  | "TARGET_MISSING"
  | "INVALID_ACHIEVED"
  | "INVALID_DEAL_AMOUNT";

export interface SalesWeightedDeal {
  id: string;
  amountYen: number;
  weight: number | null;
  weightSource: "probability" | "grade" | "stage" | "none";
  weightedYen: number;
}

export interface SalesGradeSensitivity {
  /** Weighted pipeline with every grade-derived weight shifted -0.1. */
  weightedYenAtMinus: number;
  /** Weighted pipeline with every grade-derived weight shifted +0.1. */
  weightedYenAtPlus: number;
  gapYenAtMinus: number | null;
  gapYenAtPlus: number | null;
}

export interface SalesKpiTree {
  targetRevenueYen: number;
  achievedRevenueYen: number | null;
  /** 達成率 in percent, one decimal. Null when achieved is unknown. */
  achievementRatePercent: number | null;
  dealCount: number;
  pipelineRawYen: number;
  pipelineWeightedYen: number;
  weightedDeals: readonly SalesWeightedDeal[];
  /** Deals with no probability/grade/stage basis: counted in the raw
   * pipeline, contributing 0 to the weighted pipeline, and named here
   * so an answer can say they are not in the weighted figure. */
  unweightedDealCount: number;
  /** 目標 − 実績 − 加重見込み. Negative means the weighted pipeline
   * already covers the target. Null when achieved is unknown. */
  gapYen: number | null;
  /** Additional orders still needed to close the gap: 0 when the gap
   * is already closed, null when the gap or the average deal size is
   * unknown. */
  requiredAdditionalOrders: number | null;
  /** Meetings needed for those orders at the supplied win rate. */
  requiredAdditionalMeetings: number | null;
  /** (実績 + パイプライン生) / 目標. Null when achieved is unknown. */
  coverageRaw: number | null;
  /** (実績 + 加重見込み) / 目標. Null when achieved is unknown. */
  coverageWeighted: number | null;
  /** 加重見込み / 平均サイクル日数 (yen per day, integer). */
  velocityYenPerDay: number | null;
  averageDealYen: number | null;
  /** True when the default provisional grade weights were used for
   * at least one deal. */
  gradeWeightsProvisional: boolean;
  /** ±0.1 grade-weight sensitivity; null when no deal used a grade. */
  gradeSensitivity: SalesGradeSensitivity | null;
}

export interface SalesKpiCheck {
  name: "gap-identity" | "weighted-parts-sum" | "raw-parts-sum" | "required-orders-ceil";
  diffYen: number;
}

export type SalesKpiComputation =
  | { ok: true; tree: SalesKpiTree; checks: readonly SalesKpiCheck[]; verified: boolean }
  | { ok: false; reason: SalesKpiReason };

// ---------------------------------------------------------------------------
// Grade weights — provisional placeholders (coordinator ruling 1,
// 2026-11-30). Always labelled provisional at the point of use and
// always accompanied by the ±0.1 sensitivity in the tree.
// ---------------------------------------------------------------------------

export const SALES_GRADE_WEIGHTS_PROVISIONAL: Readonly<{ A: number; B: number; C: number }> = {
  A: 0.7,
  B: 0.45,
  C: 0.2,
};

export const SALES_GRADE_SENSITIVITY_DELTA = 0.1;
export const SALES_STALL_CYCLE_MULTIPLIER = 1.5;
export const SALES_STALL_FALLBACK_DAYS = 45;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampWeight(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function resolveDealWeight(
  deal: SalesDealInput,
  gradeWeights: { A: number; B: number; C: number },
  stageWeights: Readonly<Record<string, number>> | undefined,
): { weight: number | null; source: SalesWeightedDeal["weightSource"] } {
  if (typeof deal.probabilityPercent === "number" && Number.isFinite(deal.probabilityPercent)
    && deal.probabilityPercent >= 0 && deal.probabilityPercent <= 100) {
    return { weight: deal.probabilityPercent / 100, source: "probability" };
  }
  if (deal.grade === "A" || deal.grade === "B" || deal.grade === "C") {
    return { weight: gradeWeights[deal.grade], source: "grade" };
  }
  if (typeof deal.stage === "string" && stageWeights && typeof stageWeights[deal.stage] === "number") {
    return { weight: clampWeight(stageWeights[deal.stage]), source: "stage" };
  }
  return { weight: null, source: "none" };
}

export function computeSalesKpiTree(input: SalesKpiInput): SalesKpiComputation {
  const target = input.targetRevenueYen;
  if (typeof target !== "number" || !Number.isFinite(target) || target <= 0) {
    return { ok: false, reason: "TARGET_MISSING" };
  }
  const achieved = typeof input.achievedRevenueYen === "number" ? input.achievedRevenueYen : null;
  if (achieved !== null && (!Number.isFinite(achieved) || achieved < 0)) {
    return { ok: false, reason: "INVALID_ACHIEVED" };
  }
  for (const deal of input.deals) {
    if (typeof deal.amountYen !== "number" || !Number.isFinite(deal.amountYen) || deal.amountYen < 0) {
      return { ok: false, reason: "INVALID_DEAL_AMOUNT" };
    }
  }

  const gradeWeights = input.gradeWeights ?? SALES_GRADE_WEIGHTS_PROVISIONAL;
  const gradeWeightsProvisional = !input.gradeWeights
    && input.deals.some((deal) => resolveDealWeight(deal, gradeWeights, input.stageWeights).source === "grade");

  const weightedDeals: SalesWeightedDeal[] = input.deals.map((deal) => {
    const { weight, source } = resolveDealWeight(deal, gradeWeights, input.stageWeights);
    return {
      id: deal.id,
      amountYen: deal.amountYen,
      weight,
      weightSource: source,
      weightedYen: weight === null ? 0 : Math.round(deal.amountYen * weight),
    };
  });

  const pipelineRawYen = input.deals.reduce((sum, deal) => sum + deal.amountYen, 0);
  const pipelineWeightedYen = weightedDeals.reduce((sum, deal) => sum + deal.weightedYen, 0);
  const unweightedDealCount = weightedDeals.filter((deal) => deal.weightSource === "none").length;

  const achievementRatePercent = achieved === null ? null : round1((achieved / target) * 100);
  const gapYen = achieved === null ? null : target - achieved - pipelineWeightedYen;
  const averageDealYen = input.deals.length > 0 ? Math.round(pipelineRawYen / input.deals.length) : null;

  let requiredAdditionalOrders: number | null = null;
  if (gapYen !== null) {
    if (gapYen <= 0) requiredAdditionalOrders = 0;
    else if (averageDealYen !== null && averageDealYen > 0) requiredAdditionalOrders = Math.ceil(gapYen / averageDealYen);
  }
  let requiredAdditionalMeetings: number | null = null;
  if (requiredAdditionalOrders !== null) {
    if (requiredAdditionalOrders === 0) requiredAdditionalMeetings = 0;
    else if (typeof input.winRate === "number" && input.winRate > 0 && input.winRate <= 1) {
      requiredAdditionalMeetings = Math.ceil(requiredAdditionalOrders / input.winRate);
    }
  }

  const coverageRaw = achieved === null ? null : (achieved + pipelineRawYen) / target;
  const coverageWeighted = achieved === null ? null : (achieved + pipelineWeightedYen) / target;
  const velocityYenPerDay = typeof input.averageCycleDays === "number" && Number.isFinite(input.averageCycleDays) && input.averageCycleDays > 0
    ? Math.round(pipelineWeightedYen / input.averageCycleDays)
    : null;

  // ±0.1 sensitivity over grade-derived weights only (probability and
  // stage weights are given facts / caller tables, not the provisional
  // placeholders). Recomputed per deal with the same integer rounding.
  let gradeSensitivity: SalesGradeSensitivity | null = null;
  if (weightedDeals.some((deal) => deal.weightSource === "grade")) {
    const shifted = (delta: number) => input.deals.reduce((sum, deal) => {
      const { weight, source } = resolveDealWeight(deal, gradeWeights, input.stageWeights);
      if (weight === null) return sum;
      const effective = source === "grade" ? clampWeight(weight + delta) : weight;
      return sum + Math.round(deal.amountYen * effective);
    }, 0);
    const weightedAtMinus = shifted(-SALES_GRADE_SENSITIVITY_DELTA);
    const weightedAtPlus = shifted(SALES_GRADE_SENSITIVITY_DELTA);
    gradeSensitivity = {
      weightedYenAtMinus: weightedAtMinus,
      weightedYenAtPlus: weightedAtPlus,
      gapYenAtMinus: achieved === null ? null : target - achieved - weightedAtMinus,
      gapYenAtPlus: achieved === null ? null : target - achieved - weightedAtPlus,
    };
  }

  const tree: SalesKpiTree = {
    targetRevenueYen: target,
    achievedRevenueYen: achieved,
    achievementRatePercent,
    dealCount: input.deals.length,
    pipelineRawYen,
    pipelineWeightedYen,
    weightedDeals,
    unweightedDealCount,
    gapYen,
    requiredAdditionalOrders,
    requiredAdditionalMeetings,
    coverageRaw,
    coverageWeighted,
    velocityYenPerDay,
    averageDealYen,
    gradeWeightsProvisional,
    gradeSensitivity,
  };

  // Self-verification. Money identities are exact by construction
  // (integer yen); the checks re-derive each figure by a second path
  // so a future edit that breaks an identity fails loudly here and in
  // the unit tests that pin diff === 0.
  const checks: SalesKpiCheck[] = [];
  if (gapYen !== null && achieved !== null) {
    checks.push({ name: "gap-identity", diffYen: achieved + pipelineWeightedYen + gapYen - target });
  }
  checks.push({
    name: "weighted-parts-sum",
    diffYen: weightedDeals.reduce((sum, deal) => sum + deal.weightedYen, 0) - pipelineWeightedYen,
  });
  checks.push({
    name: "raw-parts-sum",
    diffYen: [...input.deals].reverse().reduce((sum, deal) => sum + deal.amountYen, 0) - pipelineRawYen,
  });
  if (requiredAdditionalOrders !== null && requiredAdditionalOrders > 0 && gapYen !== null && averageDealYen !== null) {
    const covers = requiredAdditionalOrders * averageDealYen >= gapYen ? 0 : 1;
    const minimal = (requiredAdditionalOrders - 1) * averageDealYen < gapYen ? 0 : 1;
    checks.push({ name: "required-orders-ceil", diffYen: covers + minimal });
  }
  const verified = checks.every((check) => check.diffYen === 0);
  return { ok: true, tree, checks, verified };
}

// ---------------------------------------------------------------------------
// Stall detection (playbook decision 2): a deal is stalled when the
// days since its last activity exceed the threshold — the average
// cycle x 1.5, or the provisional 45-day fallback when no cycle is
// known. Deals with neither an activity age nor a creation age are
// excluded and counted, never guessed.
// ---------------------------------------------------------------------------

export interface SalesStalledDeal {
  id: string;
  name?: string;
  daysSinceActivity: number;
  ageBasis: "last-activity" | "created";
}

export interface SalesStallDetection {
  thresholdDays: number;
  thresholdBasis: "average-cycle-x1.5" | "fallback-45-days";
  stalled: readonly SalesStalledDeal[];
  excludedCount: number;
}

export function detectStalledDeals(
  deals: readonly SalesDealInput[],
  options: { averageCycleDays?: number } = {},
): SalesStallDetection {
  const cycle = options.averageCycleDays;
  const hasCycle = typeof cycle === "number" && Number.isFinite(cycle) && cycle > 0;
  const thresholdDays = hasCycle ? Math.round(cycle * SALES_STALL_CYCLE_MULTIPLIER) : SALES_STALL_FALLBACK_DAYS;
  const stalled: SalesStalledDeal[] = [];
  let excludedCount = 0;
  for (const deal of deals) {
    const last = typeof deal.lastActivityDaysAgo === "number" && Number.isFinite(deal.lastActivityDaysAgo) ? deal.lastActivityDaysAgo : null;
    const created = typeof deal.createdDaysAgo === "number" && Number.isFinite(deal.createdDaysAgo) ? deal.createdDaysAgo : null;
    const days = last ?? created;
    if (days === null) { excludedCount += 1; continue; }
    if (days > thresholdDays) {
      stalled.push({ id: deal.id, ...(deal.name ? { name: deal.name } : {}), daysSinceActivity: days, ageBasis: last !== null ? "last-activity" : "created" });
    }
  }
  return {
    thresholdDays,
    thresholdBasis: hasCycle ? "average-cycle-x1.5" : "fallback-45-days",
    stalled,
    excludedCount,
  };
}

// ---------------------------------------------------------------------------
// Forecast vs actual reconciliation: differences in amount, in rate,
// and in per-deal unit price (which separates a volume miss from a
// price miss). Reason-coded like the tree computation.
// ---------------------------------------------------------------------------

export type SalesReconcileReason = "FORECAST_MISSING" | "ACTUAL_MISSING" | "INVALID_AMOUNT";

export interface SalesForecastReconciliation {
  forecastYen: number;
  actualYen: number;
  /** actual − forecast (negative = shortfall). */
  diffYen: number;
  /** Difference rate in percent, one decimal, against the forecast. */
  diffPercent: number | null;
  forecastUnitYen: number | null;
  actualUnitYen: number | null;
  unitDiffYen: number | null;
}

export type SalesReconciliation =
  | { ok: true; reconciliation: SalesForecastReconciliation }
  | { ok: false; reason: SalesReconcileReason };

export function reconcileForecastVsActual(input: {
  forecastYen?: number;
  actualYen?: number;
  forecastDeals?: number;
  actualDeals?: number;
}): SalesReconciliation {
  const { forecastYen, actualYen } = input;
  if (typeof forecastYen !== "number" || !Number.isFinite(forecastYen)) return { ok: false, reason: "FORECAST_MISSING" };
  if (typeof actualYen !== "number" || !Number.isFinite(actualYen)) return { ok: false, reason: "ACTUAL_MISSING" };
  if (forecastYen < 0 || actualYen < 0) return { ok: false, reason: "INVALID_AMOUNT" };
  const unit = (yen: number, deals?: number) =>
    typeof deals === "number" && Number.isFinite(deals) && deals > 0 ? Math.round(yen / deals) : null;
  const forecastUnitYen = unit(forecastYen, input.forecastDeals);
  const actualUnitYen = unit(actualYen, input.actualDeals);
  return {
    ok: true,
    reconciliation: {
      forecastYen,
      actualYen,
      diffYen: actualYen - forecastYen,
      diffPercent: forecastYen > 0 ? round1(((actualYen - forecastYen) / forecastYen) * 100) : null,
      forecastUnitYen,
      actualUnitYen,
      unitDiffYen: forecastUnitYen !== null && actualUnitYen !== null ? actualUnitYen - forecastUnitYen : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic parsing of sales figures from chat text (slice 1:
// numbers stated in the message only — pasted-table parsing is a
// later slice). Conservative by design, mirroring
// parseBusinessPlanningFigures: only explicitly labelled amounts are
// taken as aggregates, and a segment is only read as a deal when it
// carries a name plus an amount and is not an aggregate label. A
// segment that cannot be read as a deal is ignored, never guessed.
// ---------------------------------------------------------------------------

export interface SalesAnalysisFigures {
  targetRevenueYen?: number;
  achievedRevenueYen?: number;
  forecastRevenueYen?: number;
  averageCycleDays?: number;
  deals: SalesDealInput[];
}

function normalizeSalesText(text: string): string {
  return text
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[ＡＢＣ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[，、]/g, ",")
    .replace(/．/g, ".");
}

const SALES_YEN_UNITS: Record<string, number> = { "億円": 1e8, "万円": 1e4, "千円": 1e3, "円": 1, "億": 1e8, "万": 1e4 };
const SALES_AMOUNT = "([0-9][0-9,]*(?:\\.[0-9]*)?)";
const SALES_YEN_UNIT = "(億円|万円|千円|円|億|万)";

function parseSalesYen(rawNumber: string, unit: string | undefined): number | null {
  const value = Number(rawNumber.replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * (unit ? SALES_YEN_UNITS[unit] ?? 1 : 1));
}

function firstSalesMatch(text: string, patterns: readonly RegExp[]): RegExpMatchArray | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match;
  }
  return null;
}

// Labels that make a segment an aggregate figure, never a single deal.
const AGGREGATE_LABEL = /(?:目標|実績|合計|総額|平均|単価|予算|見込み|予測|売上高|成約率|達成率|サイクル|期間|今期|今月|先月|当月|四半期|年度|全体)/;
const DEAL_STAGE_WORDS = ["受注確実", "クロージング", "成約間近", "商談中", "商談", "見積もり", "見積", "提案", "交渉", "アポ", "リード"] as const;

// A grade token in either form (確度A / Aランク). Searched in the name
// part before the amount as well as after it: the natural phrasing
// "確度Aの案件300万円" puts the grade first (2026-11-30 production
// question), while "A社 300万円 確度A" puts it after.
const GRADE_RE = /(?:確度\s*([ABC])|([ABC])\s*ランク)/;

function gradeOf(text: string): "A" | "B" | "C" | null {
  const match = text.match(GRADE_RE);
  const letter = match?.[1] ?? match?.[2];
  return letter === "A" || letter === "B" || letter === "C" ? letter : null;
}

function cleanDealName(rawName: string): string {
  return rawName
    .replace(/^(?:案件は|案件|と|・|※|\s)+/, "")
    .replace(/(?:は|が|：|:|の案件|案件)$/, "")
    .trim();
}

// Every yen amount in one segment is a deal candidate, not just the
// first: "確度Aの案件300万円と確度Bの案件200万円" carries two deals
// in a single clause. Each amount reads its own grade from the text
// before it (name part) or between it and the next amount.
function parseDealSegments(segment: string, startIndex: number): SalesDealInput[] {
  const amountRe = /([0-9][0-9,]*(?:\.[0-9]*)?)\s*(億円|万円|千円|円|億|万)/g;
  const amounts = [...segment.matchAll(amountRe)];
  const deals: SalesDealInput[] = [];
  for (let i = 0; i < amounts.length; i += 1) {
    const amount = amounts[i];
    const amountStart = amount.index ?? 0;
    const amountEnd = amountStart + amount[0].length;
    const nextStart = i + 1 < amounts.length ? (amounts[i + 1].index ?? segment.length) : segment.length;
    const prevEnd = i === 0 ? 0 : (amounts[i - 1].index ?? 0) + amounts[i - 1][0].length;
    // The name sits in the last 24 characters before this amount.
    const namePart = segment.slice(prevEnd, amountStart).slice(-24);
    // The tail is the text up to the next amount (its own grade/stage
    // fields live there; the next deal's grade must not be stolen).
    const tail = segment.slice(amountEnd, nextStart);
    const amountYen = parseSalesYen(amount[1], amount[2]);
    if (amountYen === null) continue;
    // Grade first: a grade in the name part wins (it belongs to this
    // amount); otherwise the tail's grade applies (grade after amount).
    const grade = gradeOf(namePart) ?? gradeOf(tail);
    let rawName = cleanDealName(namePart);
    if (grade) {
      // Remove the grade token from the name; what remains is the
      // company/name, or nothing when the grade itself was the name
      // ("確度Aの案件" -> the grade is the name).
      const withoutGrade = rawName
        .replace(/確度\s*[ABC]/, "")
        .replace(/[ABC]\s*ランク/, "")
        .replace(/(?:は|が|：|:|の案件|案件)$/, "")
        .trim();
      rawName = withoutGrade && !AGGREGATE_LABEL.test(withoutGrade)
        ? withoutGrade
        : `確度${grade}の案件`;
    }
    if (!rawName || AGGREGATE_LABEL.test(rawName)) continue;
    if (/[0-9]/.test(rawName)) continue;
    const deal: SalesDealInput = { id: `deal-${startIndex + deals.length + 1}`, name: rawName, amountYen };
    if (grade) deal.grade = grade;
    const probability = tail.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:%|％)/);
    if (probability) {
      const percent = Number(probability[1]);
      if (Number.isFinite(percent) && percent >= 0 && percent <= 100) deal.probabilityPercent = percent;
    }
    const stage = DEAL_STAGE_WORDS.find((word) => tail.includes(word));
    if (stage) deal.stage = stage;
    const activity = tail.match(/([0-9]+)\s*日(?:前|間)?(?:[^\d]{0,6})(?:動きなし|停滞|放置)/) ?? tail.match(/(?:最終活動|最後の活動|動きなし)\s*([0-9]+)\s*日/);
    if (activity) deal.lastActivityDaysAgo = Number(activity[1]);
    else {
      const daysAgo = tail.match(/([0-9]+)\s*日前/);
      if (daysAgo && /(?:活動|連絡|訪問|商談)/.test(tail)) deal.lastActivityDaysAgo = Number(daysAgo[1]);
    }
    const created = tail.match(/(?:発生|登録|起票)(?:から)?\s*([0-9]+)\s*日/);
    if (created) deal.createdDaysAgo = Number(created[1]);
    if (typeof deal.expectedCloseMonth !== "string") {
      const closeMonth = tail.match(/([0-9]{1,2})月(?:に)?(?:受注|成約|クローズ|予定)/);
      if (closeMonth) deal.expectedCloseMonth = `${closeMonth[1]}月`;
    }
    deals.push(deal);
  }
  return deals;
}

export function parseSalesAnalysisFigures(input: string): SalesAnalysisFigures {
  const text = normalizeSalesText(input);
  const figures: SalesAnalysisFigures = { deals: [] };

  const target = firstSalesMatch(text, [
    new RegExp(`(?:売上)?目標(?:は|が|を|：|:|\\s)*${SALES_AMOUNT}\\s*${SALES_YEN_UNIT}`),
  ]);
  if (target) {
    const yen = parseSalesYen(target[1], target[2]);
    if (yen !== null) figures.targetRevenueYen = yen;
  }

  const achieved = firstSalesMatch(text, [
    new RegExp(`(?:売上)?実績(?:は|が|：|:|\\s)*${SALES_AMOUNT}\\s*${SALES_YEN_UNIT}`),
    new RegExp(`現在の売上(?:は|が|：|:|\\s)*${SALES_AMOUNT}\\s*${SALES_YEN_UNIT}`),
  ]);
  if (achieved) {
    const yen = parseSalesYen(achieved[1], achieved[2]);
    if (yen !== null) figures.achievedRevenueYen = yen;
  }

  const forecast = firstSalesMatch(text, [
    new RegExp(`(?:売上)?(?:見込み|予測)(?:は|が|：|:|\\s)*${SALES_AMOUNT}\\s*${SALES_YEN_UNIT}`),
  ]);
  if (forecast) {
    const yen = parseSalesYen(forecast[1], forecast[2]);
    if (yen !== null) figures.forecastRevenueYen = yen;
  }

  const cycle = text.match(/(?:平均)?(?:営業)?サイクル(?:は|が|：|:|\s)*([0-9]+(?:\.[0-9]+)?)\s*日/)
    ?? text.match(/成約まで(?:平均)?\s*([0-9]+(?:\.[0-9]+)?)\s*日/);
  if (cycle) {
    const days = Number(cycle[1]);
    if (Number.isFinite(days) && days > 0) figures.averageCycleDays = days;
  }

  // Deal enumeration: sentence/clause segments carrying a name and an
  // amount. Capped so a long paste cannot flood the tree.
  const segments = text.split(/[、,\n。;；]/);
  for (const segment of segments) {
    if (figures.deals.length >= 50) break;
    for (const deal of parseDealSegments(segment.trim(), figures.deals.length)) {
      if (figures.deals.length >= 50) break;
      figures.deals.push(deal);
    }
  }
  return figures;
}

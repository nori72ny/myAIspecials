/**
 * Numeric primitives for the Numeric Analysis Engine, Phase 1
 * (NUMERIC_PHASE1_DETAIL_DESIGN_2026-11-29 §2; coordinator ruling
 * 2026-11-30: new-module split, sequence inputs capped at 200).
 *
 * Pure functions only: no string parsing, no I/O, no model. Every
 * function returns an outcome VALUE — never throws for bad input —
 * carrying the computed result, the definition name (so an answer
 * can state which definition was used), and the self-checks that
 * were run. A failed check turns the whole outcome into a failure:
 * a wrong number must never leave this layer dressed as a result.
 * The parser layer (originDeterministicNumericAnswer) treats any
 * failure as "do not fire", leaving the question to its legacy
 * route — failing closed here is what keeps the deterministic
 * path's numbers trustworthy.
 */

export interface NumericCheck {
  name: "reverse" | "alternate-path" | "range" | "dimension";
  passed: boolean;
}

export type NumericPrimitiveFailureReason =
  | "insufficient-input"
  | "dimension-mismatch"
  | "division-by-zero"
  | "domain-error"
  | "no-solution"
  | "check-failed";

export type NumericPrimitiveOutcome<T> =
  | { ok: true; value: T; definition: string; checks: NumericCheck[] }
  | { ok: false; reason: NumericPrimitiveFailureReason; detail: string };

function pass<T>(value: T, definition: string, checks: NumericCheck[]): NumericPrimitiveOutcome<T> {
  if (checks.some((c) => !c.passed)) {
    return { ok: false, reason: "check-failed", detail: definition };
  }
  return { ok: true, value, definition, checks };
}

function fail<T>(reason: NumericPrimitiveFailureReason, detail: string): NumericPrimitiveOutcome<T> {
  return { ok: false, reason, detail };
}

const EPS = 1e-9;
function near(a: number, b: number, tolerance = 1e-6): boolean {
  return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
}

/** The Phase 1 cap on sequence inputs (coordinator ruling 2026-11-30). */
export const NUMERIC_SEQUENCE_MAX_LENGTH = 200;

function checkSequence(values: readonly number[]): NumericPrimitiveFailureReason | null {
  if (values.length === 0) return "insufficient-input";
  if (values.length > NUMERIC_SEQUENCE_MAX_LENGTH) return "insufficient-input";
  if (values.some((v) => !Number.isFinite(v))) return "domain-error";
  return null;
}

/* ------------------------------------------------------------------ */
/* Arithmetic                                                          */
/* ------------------------------------------------------------------ */

/** base × rate (rate is a percent value: 15 means 15%). */
export function numericPercentOf(base: number, ratePercent: number): NumericPrimitiveOutcome<number> {
  if (!Number.isFinite(base) || !Number.isFinite(ratePercent)) return fail("domain-error", "percent-of");
  const value = (base * ratePercent) / 100;
  return pass(value, "割合（基準×率）", [
    { name: "reverse", passed: ratePercent === 0 ? value === 0 : near((value * 100) / ratePercent, base) },
    { name: "range", passed: Number.isFinite(value) },
  ]);
}

/**
 * Apply a percent increase/decrease to a value (値上げ・値下げ・割引の
 * 1段): value × (1 ± rate/100). A decrease above 100% would flip the
 * sign of a price, so it is a domain error (fail closed).
 */
export function numericPercentAdjust(
  value: number,
  ratePercent: number,
  direction: "increase" | "decrease",
): NumericPrimitiveOutcome<number> {
  if (!Number.isFinite(value) || !Number.isFinite(ratePercent) || ratePercent < 0) {
    return fail("domain-error", "percent-adjust");
  }
  if (direction === "decrease" && ratePercent > 100) return fail("domain-error", "percent-adjust");
  const factor = direction === "increase" ? 1 + ratePercent / 100 : 1 - ratePercent / 100;
  const adjusted = value * factor;
  return pass(adjusted, direction === "increase" ? "割合の増加（基準×(1＋率)）" : "割合の減少（基準×(1−率)）", [
    { name: "reverse", passed: factor === 0 ? adjusted === 0 : near(adjusted / factor, value) },
    { name: "range", passed: Number.isFinite(adjusted) },
  ]);
}

/**
 * Fixed-amount discount (クーポン等の定額引き): price − amount.
 * An amount above the price would make the final price negative,
 * which the stated shape does not cover — domain error.
 */
export function numericFixedAmountOff(
  priceYen: number,
  amountYen: number,
): NumericPrimitiveOutcome<number> {
  if (!Number.isFinite(priceYen) || !Number.isFinite(amountYen) || priceYen < 0 || amountYen < 0) {
    return fail("domain-error", "fixed-amount-off");
  }
  if (amountYen > priceYen) return fail("domain-error", "fixed-amount-off");
  const value = priceYen - amountYen;
  return pass(value, "定額引き（価格−定額）", [
    { name: "reverse", passed: near(value + amountYen, priceYen) },
    { name: "range", passed: value >= 0 },
  ]);
}

export interface PercentChangeResult {
  /** Signed relative change as a fraction (0.25 means +25%). */
  rateFraction: number;
  /** new / old. */
  multiplier: number;
}

/** Relative change from oldValue to newValue; the denominator is the OLD value. */
export function numericPercentChange(oldValue: number, newValue: number): NumericPrimitiveOutcome<PercentChangeResult> {
  if (oldValue === 0) return fail("division-by-zero", "percent-change");
  if (!Number.isFinite(oldValue) || !Number.isFinite(newValue)) return fail("domain-error", "percent-change");
  const rateFraction = (newValue - oldValue) / oldValue;
  return pass({ rateFraction, multiplier: newValue / oldValue }, "増減率（旧値を分母）", [
    { name: "alternate-path", passed: near(oldValue * (1 + rateFraction), newValue) },
  ]);
}

/** Difference of two percent values, expressed in points (not %). */
export function numericPointDifference(aPercent: number, bPercent: number): NumericPrimitiveOutcome<number> {
  if (!Number.isFinite(aPercent) || !Number.isFinite(bPercent)) return fail("domain-error", "point-difference");
  const value = bPercent - aPercent;
  return pass(value, "ポイント差（%同士の差）", [
    { name: "range", passed: Number.isFinite(value) },
    { name: "reverse", passed: near(aPercent + value, bPercent) },
  ]);
}

/** a / b as a multiplier (「何倍」). */
export function numericRatio(a: number, b: number): NumericPrimitiveOutcome<number> {
  if (b === 0) return fail("division-by-zero", "ratio");
  const value = a / b;
  return pass(value, "倍率（a÷b）", [{ name: "reverse", passed: near(value * b, a) }]);
}

/** part / whole as a percent value. */
export function numericSharePercent(part: number, whole: number): NumericPrimitiveOutcome<number> {
  if (whole === 0) return fail("division-by-zero", "share");
  const value = (part / whole) * 100;
  return pass(value, "構成比・割合（部分÷全体）", [
    { name: "reverse", passed: near((value / 100) * whole, part) },
  ]);
}

/** Integer division with remainder (割り勘・配分の端数). */
export function numericDivisionRemainder(
  dividend: number,
  divisor: number,
): NumericPrimitiveOutcome<{ quotient: number; remainder: number }> {
  if (divisor === 0) return fail("division-by-zero", "division-remainder");
  if (!Number.isInteger(dividend) || !Number.isInteger(divisor) || dividend < 0 || divisor < 0) {
    return fail("domain-error", "division-remainder");
  }
  const quotient = Math.floor(dividend / divisor);
  const remainder = dividend - quotient * divisor;
  return pass({ quotient, remainder }, "割り算（商と余り）", [
    { name: "reverse", passed: quotient * divisor + remainder === dividend },
  ]);
}

/** Direct proportion: a quantity for `fromQty` scales to `toQty` (単価経由). */
export function numericProportionalScale(
  totalForFromQty: number,
  fromQty: number,
  toQty: number,
): NumericPrimitiveOutcome<{ unitValue: number; value: number }> {
  if (fromQty === 0) return fail("division-by-zero", "proportional-scale");
  const unitValue = totalForFromQty / fromQty;
  const value = unitValue * toQty;
  return pass({ unitValue, value }, "比例（単位量あたり×数量）", [
    { name: "reverse", passed: near(unitValue * fromQty, totalForFromQty) },
  ]);
}

/** Inverse proportion: total work (workers × days) is conserved. */
export function numericInverseScaleDays(
  workersFrom: number,
  daysFrom: number,
  workersTo: number,
): NumericPrimitiveOutcome<number> {
  if (workersTo === 0) return fail("division-by-zero", "inverse-scale");
  const value = (workersFrom * daysFrom) / workersTo;
  return pass(value, "反比例（仕事量＝人数×日数を保存）", [
    { name: "reverse", passed: near(value * workersTo, workersFrom * daysFrom) },
  ]);
}

export interface TaxChainResult {
  discountedYen: number;
  taxYen: number;
  totalYen: number;
}

/** Discount (optional) then consumption tax, on a tax-exclusive price. Whole-yen rounding at each stated step. */
export function numericTaxChain(
  priceExTaxYen: number,
  discountRatePercent: number | null,
  taxRatePercent: number,
): NumericPrimitiveOutcome<TaxChainResult> {
  if (!Number.isFinite(priceExTaxYen) || !Number.isFinite(taxRatePercent)) return fail("domain-error", "tax-chain");
  const discounted = discountRatePercent === null
    ? priceExTaxYen
    : (priceExTaxYen * (100 - discountRatePercent)) / 100;
  const totalExact = (discounted * (100 + taxRatePercent)) / 100;
  const totalYen = Math.round(totalExact);
  const discountedYen = Math.round(discounted);
  const taxYen = totalYen - discountedYen;
  return pass({ discountedYen, taxYen, totalYen }, "割引→消費税の連鎖", [
    { name: "alternate-path", passed: discountedYen + taxYen === totalYen },
    { name: "reverse", passed: near((totalYen * 100) / (100 + taxRatePercent), discounted, 0.01) },
  ]);
}

/* ------------------------------------------------------------------ */
/* Statistics                                                          */
/* ------------------------------------------------------------------ */

export function numericMean(values: readonly number[]): NumericPrimitiveOutcome<number> {
  const bad = checkSequence(values);
  if (bad) return fail(bad, "mean");
  const sum = values.reduce((a, b) => a + b, 0);
  const value = sum / values.length;
  const min = Math.min(...values);
  const max = Math.max(...values);
  return pass(value, "平均（算術平均）", [
    { name: "range", passed: value >= min - EPS && value <= max + EPS },
    { name: "alternate-path", passed: near(value * values.length, sum) },
  ]);
}

export function numericWeightedMean(
  values: readonly number[],
  weights: readonly number[],
): NumericPrimitiveOutcome<number> {
  if (values.length === 0 || values.length !== weights.length) return fail("insufficient-input", "weighted-mean");
  if (values.length > NUMERIC_SEQUENCE_MAX_LENGTH) return fail("insufficient-input", "weighted-mean");
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum === 0) return fail("division-by-zero", "weighted-mean");
  const value = values.reduce((acc, v, i) => acc + v * (weights[i] ?? 0), 0) / weightSum;
  const min = Math.min(...values);
  const max = Math.max(...values);
  return pass(value, "加重平均", [
    { name: "range", passed: value >= min - EPS && value <= max + EPS },
  ]);
}

export function numericMedian(values: readonly number[]): NumericPrimitiveOutcome<number> {
  const bad = checkSequence(values);
  if (bad) return fail(bad, "median");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  return pass(value, sorted.length % 2 === 1 ? "中央値" : "中央値（偶数個は中央2値の平均）", [
    { name: "range", passed: value >= (sorted[0] as number) - EPS && value <= (sorted[sorted.length - 1] as number) + EPS },
  ]);
}

export function numericMode(values: readonly number[]): NumericPrimitiveOutcome<number[]> {
  const bad = checkSequence(values);
  if (bad) return fail(bad, "mode");
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const maxCount = Math.max(...counts.values());
  const modes = [...counts.entries()].filter(([, c]) => c === maxCount).map(([v]) => v).sort((a, b) => a - b);
  return pass(modes, "最頻値", [{ name: "range", passed: modes.length >= 1 && maxCount >= 1 }]);
}

export function numericGeometricMean(values: readonly number[]): NumericPrimitiveOutcome<number> {
  const bad = checkSequence(values);
  if (bad) return fail(bad, "geometric-mean");
  if (values.some((v) => v <= 0)) return fail("domain-error", "geometric-mean");
  const value = Math.exp(values.reduce((acc, v) => acc + Math.log(v), 0) / values.length);
  return pass(value, "幾何平均", [
    { name: "reverse", passed: near(value ** values.length, values.reduce((a, b) => a * b, 1), 1e-4) },
  ]);
}

export type VarianceKind = "population" | "sample";

export function numericVariance(
  values: readonly number[],
  kind: VarianceKind,
): NumericPrimitiveOutcome<number> {
  const bad = checkSequence(values);
  if (bad) return fail(bad, "variance");
  if (kind === "sample" && values.length < 2) return fail("insufficient-input", "variance-sample");
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const divisor = kind === "population" ? values.length : values.length - 1;
  const value = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / divisor;
  // Alternate path: E[x²] − (E[x])² holds exactly for the population form.
  const alternate = kind === "population"
    ? values.reduce((acc, v) => acc + v * v, 0) / values.length - mean ** 2
    : value;
  return pass(value, kind === "population" ? "分散（母集団）" : "分散（標本）", [
    { name: "range", passed: value >= -EPS },
    { name: "alternate-path", passed: near(value, alternate, 1e-6) },
  ]);
}

export function numericStandardDeviation(
  values: readonly number[],
  kind: VarianceKind,
): NumericPrimitiveOutcome<number> {
  const variance = numericVariance(values, kind);
  if (!variance.ok) return variance;
  const value = Math.sqrt(Math.max(0, variance.value));
  return pass(value, kind === "population" ? "標準偏差（母集団）" : "標準偏差（標本）", [
    { name: "reverse", passed: near(value * value, variance.value) },
    { name: "range", passed: value >= 0 },
  ]);
}

/** Compound annual growth rate as a fraction (0.10 means 10%). */
export function numericCagr(
  startValue: number,
  endValue: number,
  years: number,
): NumericPrimitiveOutcome<number> {
  if (years <= 0 || startValue <= 0 || endValue < 0) return fail("domain-error", "cagr");
  const value = (endValue / startValue) ** (1 / years) - 1;
  return pass(value, "年平均成長率（CAGR）", [
    { name: "reverse", passed: near(startValue * (1 + value) ** years, endValue, 1e-6) },
  ]);
}

export function numericMovingAverage(
  values: readonly number[],
  window: number,
): NumericPrimitiveOutcome<number[]> {
  const bad = checkSequence(values);
  if (bad) return fail(bad, "moving-average");
  if (!Number.isInteger(window) || window < 1 || window > values.length) {
    return fail("insufficient-input", "moving-average");
  }
  const out: number[] = [];
  for (let i = 0; i + window <= values.length; i += 1) {
    out.push(values.slice(i, i + window).reduce((a, b) => a + b, 0) / window);
  }
  return pass(out, `移動平均（${window}期）`, [
    { name: "alternate-path", passed: out.every((v, i) => near(v * window, values.slice(i, i + window).reduce((a, b) => a + b, 0))) },
  ]);
}

export function numericPearsonCorrelation(
  xs: readonly number[],
  ys: readonly number[],
): NumericPrimitiveOutcome<number> {
  if (xs.length !== ys.length || xs.length < 2) return fail("insufficient-input", "correlation");
  if (xs.length > NUMERIC_SEQUENCE_MAX_LENGTH) return fail("insufficient-input", "correlation");
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const a = (xs[i] as number) - mx;
    const b = (ys[i] as number) - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return fail("domain-error", "correlation");
  const value = num / Math.sqrt(dx * dy);
  return pass(value, "相関係数（Pearson）", [
    { name: "range", passed: value >= -1 - 1e-9 && value <= 1 + 1e-9 },
  ]);
}

/** Mixture concentration: parts of (concentration percent, amount) → overall percent. */
export function numericMixtureConcentrationPercent(
  parts: readonly { concentrationPercent: number; amount: number }[],
): NumericPrimitiveOutcome<number> {
  if (parts.length === 0) return fail("insufficient-input", "mixture");
  const totalAmount = parts.reduce((a, p) => a + p.amount, 0);
  if (totalAmount === 0) return fail("division-by-zero", "mixture");
  const solute = parts.reduce((a, p) => a + (p.concentrationPercent / 100) * p.amount, 0);
  const value = (solute / totalAmount) * 100;
  const min = Math.min(...parts.map((p) => p.concentrationPercent));
  const max = Math.max(...parts.map((p) => p.concentrationPercent));
  return pass(value, "混合濃度（加重平均）", [
    { name: "range", passed: value >= min - EPS && value <= max + EPS },
    { name: "reverse", passed: near((value / 100) * totalAmount, solute) },
  ]);
}

/** Sum implied by a stated mean and count (平均→合計の逆算). */
export function numericSumFromMean(mean: number, count: number): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(count) || count < 1) return fail("insufficient-input", "sum-from-mean");
  const value = mean * count;
  return pass(value, "合計（平均×個数）", [{ name: "reverse", passed: near(value / count, mean) }]);
}

/** Contribution share: part of a total change, as a percent. */
export function numericContributionPercent(partChange: number, totalChange: number): NumericPrimitiveOutcome<number> {
  if (totalChange === 0) return fail("division-by-zero", "contribution");
  const value = (partChange / totalChange) * 100;
  return pass(value, "寄与度（部分の変化÷全体の変化）", [
    { name: "reverse", passed: near((value / 100) * totalChange, partChange) },
  ]);
}

/* ------------------------------------------------------------------ */
/* Finance (Phase 1 Wave 2, F-01〜F-06)                                */
/* ------------------------------------------------------------------ */

function checkRateYears(annualRatePercent: number, years: number): NumericPrimitiveFailureReason | null {
  if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) return "domain-error";
  if (!Number.isInteger(years) || years < 1 || years > 200) return "domain-error";
  return null;
}

/** Compound future value (F-01): principal × (1+r)^years. */
export function numericCompoundFutureValue(
  principal: number,
  annualRatePercent: number,
  years: number,
): NumericPrimitiveOutcome<number> {
  const bad = checkRateYears(annualRatePercent, years);
  if (bad) return fail(bad, "compound-fv");
  const value = principal * Math.pow(1 + annualRatePercent / 100, years);
  return pass(value, "複利の将来価値（元本×(1＋年率)^年数、年1回複利）", [
    { name: "reverse", passed: near(value / Math.pow(1 + annualRatePercent / 100, years), principal) },
  ]);
}

/** Compound present value (F-01): future ÷ (1+r)^years. */
export function numericCompoundPresentValue(
  futureValue: number,
  annualRatePercent: number,
  years: number,
): NumericPrimitiveOutcome<number> {
  const bad = checkRateYears(annualRatePercent, years);
  if (bad) return fail(bad, "compound-pv");
  const value = futureValue / Math.pow(1 + annualRatePercent / 100, years);
  return pass(value, "現在価値（将来価値÷(1＋年率)^年数、年1回複利）", [
    { name: "reverse", passed: near(value * Math.pow(1 + annualRatePercent / 100, years), futureValue) },
  ]);
}

/** Simple-interest future value (F-01 variant): principal × (1 + r×years). */
export function numericSimpleFutureValue(
  principal: number,
  annualRatePercent: number,
  years: number,
): NumericPrimitiveOutcome<number> {
  const bad = checkRateYears(annualRatePercent, years);
  if (bad) return fail(bad, "simple-fv");
  const value = principal * (1 + (annualRatePercent / 100) * years);
  return pass(value, "単利の将来価値（元本×(1＋年率×年数)、利息は元本に対してのみ）", [
    { name: "reverse", passed: near((value - principal) / years / ((annualRatePercent / 100) || 1), annualRatePercent === 0 ? 0 : principal) || annualRatePercent === 0 },
  ]);
}

/** Future value of year-end deposits (F-02): payment × ((1+r)^n − 1)/r. */
export function numericAnnuityFutureValue(
  paymentPerPeriod: number,
  annualRatePercent: number,
  periods: number,
): NumericPrimitiveOutcome<{ total: number; contributions: number; interest: number }> {
  if (!Number.isInteger(periods) || periods < 1 || periods > 600) return fail("domain-error", "annuity-fv");
  if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) return fail("domain-error", "annuity-fv");
  const r = annualRatePercent / 100;
  const total = r === 0 ? paymentPerPeriod * periods : paymentPerPeriod * ((Math.pow(1 + r, periods) - 1) / r);
  // Separate-path check: sum the per-deposit growth directly.
  let direct = 0;
  for (let k = 0; k < periods; k += 1) direct += paymentPerPeriod * Math.pow(1 + r, periods - 1 - k);
  const contributions = paymentPerPeriod * periods;
  return pass({ total, contributions, interest: total - contributions }, "積立の将来価値（毎期末払い、年金将来価値）", [
    { name: "alternate-path", passed: near(direct, total) },
    { name: "alternate-path", passed: near(contributions + (total - contributions), total) },
  ]);
}

/** Present value of year-end receipts (F-02 variant): payment × (1 − (1+r)^−n)/r. */
export function numericAnnuityPresentValue(
  paymentPerPeriod: number,
  annualRatePercent: number,
  periods: number,
): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(periods) || periods < 1 || periods > 600) return fail("domain-error", "annuity-pv");
  if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) return fail("domain-error", "annuity-pv");
  const r = annualRatePercent / 100;
  const value = r === 0 ? paymentPerPeriod * periods : paymentPerPeriod * ((1 - Math.pow(1 + r, -periods)) / r);
  let direct = 0;
  for (let k = 1; k <= periods; k += 1) direct += paymentPerPeriod / Math.pow(1 + r, k);
  return pass(value, "年金の現在価値（毎期末受取を年率で割り引く）", [
    { name: "alternate-path", passed: near(direct, value) },
  ]);
}

/**
 * Future value of month-end deposits at a MONTHLY rate (F-02 monthly
 * variant): payment × ((1+r)^n − 1)/r with r the monthly rate. Kept
 * separate from numericAnnuityFutureValue (annual rate, year-end
 * deposits) so a monthly rate is never silently fed to the annual
 * definition.
 */
export function numericMonthlyAnnuityFutureValue(
  paymentPerMonth: number,
  monthlyRatePercent: number,
  months: number,
): NumericPrimitiveOutcome<{ total: number; contributions: number; interest: number }> {
  if (!Number.isInteger(months) || months < 1 || months > 600) return fail("domain-error", "monthly-annuity-fv");
  if (!Number.isFinite(paymentPerMonth) || paymentPerMonth <= 0) return fail("domain-error", "monthly-annuity-fv");
  if (!Number.isFinite(monthlyRatePercent) || monthlyRatePercent < 0) return fail("domain-error", "monthly-annuity-fv");
  const r = monthlyRatePercent / 100;
  const total = r === 0 ? paymentPerMonth * months : paymentPerMonth * ((Math.pow(1 + r, months) - 1) / r);
  // Separate-path check: grow each month-end deposit directly. The
  // last deposit earns no interest (期末払い).
  let direct = 0;
  for (let k = 0; k < months; k += 1) direct += paymentPerMonth * Math.pow(1 + r, months - 1 - k);
  const contributions = paymentPerMonth * months;
  return pass({ total, contributions, interest: total - contributions }, "月次積立の将来価値（毎月末払い・月利複利）", [
    { name: "alternate-path", passed: near(direct, total) },
    { name: "range", passed: total >= contributions },
  ]);
}

/** Level-payment loan (F-03). Totals use the unrounded monthly payment. */
export function numericLoanPayment(
  principal: number,
  annualRatePercent: number,
  months: number,
): NumericPrimitiveOutcome<{ monthly: number; totalPayment: number; totalInterest: number }> {
  if (!Number.isInteger(months) || months < 1 || months > 600) return fail("domain-error", "loan");
  if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) return fail("domain-error", "loan");
  const r = annualRatePercent / 100 / 12;
  const monthly = r === 0 ? principal / months : (principal * r) / (1 - Math.pow(1 + r, -months));
  const totalPayment = monthly * months;
  // Separate-path check: amortize the balance month by month.
  let balance = principal;
  for (let k = 0; k < months; k += 1) balance = balance * (1 + r) - monthly;
  return pass({ monthly, totalPayment, totalInterest: totalPayment - principal }, "元利均等返済（ボーナス払いなし）", [
    { name: "alternate-path", passed: Math.abs(balance) <= Math.max(0.01, principal * 1e-9) },
  ]);
}

/** Effective annual rate (F-04): (1 + periodicRate)^periods − 1, in percent. */
export function numericEffectiveAnnualRatePercent(
  periodicRatePercent: number,
  periodsPerYear: number,
): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(periodsPerYear) || periodsPerYear < 1 || periodsPerYear > 365) return fail("domain-error", "ear");
  if (!Number.isFinite(periodicRatePercent) || periodicRatePercent < 0) return fail("domain-error", "ear");
  const value = (Math.pow(1 + periodicRatePercent / 100, periodsPerYear) - 1) * 100;
  return pass(value, "実質年率（期間利率の複利換算）", [
    { name: "reverse", passed: near((Math.pow(1 + value / 100, 1 / periodsPerYear) - 1) * 100, periodicRatePercent) },
  ]);
}

/** Break-even quantity and sales (F-05). Fails with no-solution when price ≤ variable cost. */
export function numericBreakEvenQuantity(
  fixedCost: number,
  pricePerUnit: number,
  variableCostPerUnit: number,
): NumericPrimitiveOutcome<{ quantity: number; sales: number }> {
  const margin = pricePerUnit - variableCostPerUnit;
  if (margin <= 0) return fail("no-solution", "break-even");
  const quantity = fixedCost / margin;
  const sales = quantity * pricePerUnit;
  const profit = sales - (fixedCost + quantity * variableCostPerUnit);
  return pass({ quantity, sales }, "損益分岐点（固定費÷(単価−変動費)）", [
    { name: "alternate-path", passed: near(profit, 0) },
  ]);
}

/** Break-even sales from a gross-margin rate (F-05 variant): fixed ÷ marginRate. */
export function numericBreakEvenSalesByMargin(
  fixedCost: number,
  marginRatePercent: number,
): NumericPrimitiveOutcome<number> {
  if (marginRatePercent <= 0) return fail("no-solution", "break-even-margin");
  if (marginRatePercent > 100) return fail("domain-error", "break-even-margin");
  const value = fixedCost / (marginRatePercent / 100);
  return pass(value, "損益分岐点売上高（固定費÷粗利率）", [
    { name: "reverse", passed: near(value * (marginRatePercent / 100), fixedCost) },
  ]);
}

/** Gross profit / margin / cost ratio (F-06). */
export function numericGrossProfit(
  sales: number,
  cost: number,
): NumericPrimitiveOutcome<{ profit: number; marginPercent: number; costRatioPercent: number }> {
  if (sales === 0) return fail("division-by-zero", "gross-profit");
  const profit = sales - cost;
  const marginPercent = (profit / sales) * 100;
  const costRatioPercent = (cost / sales) * 100;
  return pass({ profit, marginPercent, costRatioPercent }, "粗利・粗利率・原価率（売上基準）", [
    { name: "alternate-path", passed: near(marginPercent + costRatioPercent, 100) },
    { name: "reverse", passed: near(profit + cost, sales) },
  ]);
}

/** Gross profit and cost from sales and a margin rate (F-06 variant). */
export function numericGrossFromMargin(
  sales: number,
  marginPercent: number,
): NumericPrimitiveOutcome<{ profit: number; cost: number }> {
  if (marginPercent < 0 || marginPercent > 100) return fail("domain-error", "gross-from-margin");
  const profit = sales * (marginPercent / 100);
  const cost = sales - profit;
  return pass({ profit, cost }, "粗利と原価（売上×粗利率）", [
    { name: "reverse", passed: near(profit + cost, sales) },
  ]);
}

/* ------------------------------------------------------------------ */
/* Probability (Phase 1 Wave 2, P-01〜P-05)                            */
/* ------------------------------------------------------------------ */

/** Conditional probability from frequencies (P-01): both ÷ base. */
export function numericConditionalProbability(
  baseCount: number,
  bothCount: number,
): NumericPrimitiveOutcome<number> {
  if (baseCount <= 0) return fail("division-by-zero", "conditional-probability");
  if (bothCount < 0 || bothCount > baseCount) return fail("domain-error", "conditional-probability");
  const value = (bothCount / baseCount) * 100;
  return pass(value, "条件付き確率（該当者中の割合、%)", [
    { name: "range", passed: value >= 0 && value <= 100 },
    { name: "reverse", passed: near((value / 100) * baseCount, bothCount) },
  ]);
}

export interface BayesBreakdown {
  scale: number;
  targetCount: number;
  truePositive: number;
  healthyCount: number;
  falsePositive: number;
  totalPositive: number;
}

/** Bayes posterior with a natural-frequency breakdown (P-02). */
export function numericBayesPosterior(
  prevalencePercent: number,
  sensitivityPercent: number,
  falsePositivePercent: number,
): NumericPrimitiveOutcome<{ posteriorPercent: number; breakdown: BayesBreakdown }> {
  for (const p of [prevalencePercent, sensitivityPercent, falsePositivePercent]) {
    if (!Number.isFinite(p) || p < 0 || p > 100) return fail("domain-error", "bayes");
  }
  const prev = prevalencePercent / 100;
  const sens = sensitivityPercent / 100;
  const fpr = falsePositivePercent / 100;
  const posterior = (prev * sens) / (prev * sens + (1 - prev) * fpr);
  if (!Number.isFinite(posterior)) return fail("division-by-zero", "bayes");
  // Pick the smallest scale (10k → 100k → 1M) whose frequency counts are whole.
  let scale = 10000;
  let counts: BayesBreakdown | null = null;
  while (scale <= 1000000) {
    const targetCount = scale * prev;
    const truePositive = targetCount * sens;
    const healthyCount = scale - targetCount;
    const falsePositive = healthyCount * fpr;
    if ([targetCount, truePositive, healthyCount, falsePositive].every((v) => near(v, Math.round(v), 1e-9))) {
      counts = {
        scale,
        targetCount: Math.round(targetCount),
        truePositive: Math.round(truePositive),
        healthyCount: Math.round(healthyCount),
        falsePositive: Math.round(falsePositive),
        totalPositive: Math.round(truePositive) + Math.round(falsePositive),
      };
      break;
    }
    scale *= 10;
  }
  if (!counts) return fail("check-failed", "bayes-scale");
  const posteriorPercent = posterior * 100;
  return pass({ posteriorPercent, breakdown: counts }, "ベイズ更新（事後確率、自然頻度併記）", [
    { name: "alternate-path", passed: near((counts.truePositive / counts.totalPositive) * 100, posteriorPercent) },
    { name: "range", passed: posteriorPercent >= 0 && posteriorPercent <= 100 },
  ]);
}

/** Expected value (and optional variance/SD) over probability-weighted outcomes (P-03). */
export function numericExpectedValue(
  outcomes: readonly { probabilityPercent: number; value: number }[],
): NumericPrimitiveOutcome<{ expected: number; variance: number; standardDeviation: number }> {
  if (outcomes.length === 0) return fail("insufficient-input", "expected-value");
  const totalProbability = outcomes.reduce((a, o) => a + o.probabilityPercent, 0);
  if (!near(totalProbability, 100)) return fail("domain-error", "expected-value-probability-sum");
  const expected = outcomes.reduce((a, o) => a + (o.probabilityPercent / 100) * o.value, 0);
  const variance = outcomes.reduce((a, o) => a + (o.probabilityPercent / 100) * Math.pow(o.value - expected, 2), 0);
  return pass({ expected, variance, standardDeviation: Math.sqrt(variance) }, "期待値（確率加重平均）と分散", [
    { name: "dimension", passed: near(totalProbability, 100) },
    { name: "range", passed: variance >= -EPS },
  ]);
}

/** Probability that an independent event happens on every trial (P-04). */
export function numericIndependentAll(probabilityPercent: number, trials: number): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(trials) || trials < 1 || trials > 1000) return fail("domain-error", "independent-all");
  if (probabilityPercent < 0 || probabilityPercent > 100) return fail("domain-error", "independent-all");
  const value = Math.pow(probabilityPercent / 100, trials) * 100;
  return pass(value, "独立試行が全回起こる確率（独立の前提つき、%)", [
    { name: "range", passed: value >= 0 && value <= 100 },
  ]);
}

/** Probability of at least one success in independent trials (P-04, complement). */
export function numericIndependentAtLeastOne(probabilityPercent: number, trials: number): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(trials) || trials < 1 || trials > 1000) return fail("domain-error", "at-least-one");
  if (probabilityPercent < 0 || probabilityPercent > 100) return fail("domain-error", "at-least-one");
  const value = (1 - Math.pow(1 - probabilityPercent / 100, trials)) * 100;
  return pass(value, "少なくとも1回起こる確率（余事象、独立の前提つき、%)", [
    { name: "alternate-path", passed: near(value + Math.pow(1 - probabilityPercent / 100, trials) * 100, 100) },
  ]);
}

/**
 * Two DISTINCT independent events A and B (P-04 pair variant): both
 * occur with pA×pB, at least one occurs with 1−(1−pA)(1−pB). The
 * caller must only use this when independence is stated in the
 * question; the union is cross-checked against pA+pB−both.
 */
export function numericIndependentPair(
  probabilityAPercent: number,
  probabilityBPercent: number,
): NumericPrimitiveOutcome<{ bothPercent: number; atLeastOnePercent: number }> {
  for (const p of [probabilityAPercent, probabilityBPercent]) {
    if (!Number.isFinite(p) || p < 0 || p > 100) return fail("domain-error", "independent-pair");
  }
  const a = probabilityAPercent / 100;
  const b = probabilityBPercent / 100;
  const bothPercent = a * b * 100;
  const atLeastOnePercent = (1 - (1 - a) * (1 - b)) * 100;
  return pass({ bothPercent, atLeastOnePercent }, "独立な2事象（両方／少なくとも一方、独立の前提つき、%)", [
    { name: "alternate-path", passed: near(atLeastOnePercent, probabilityAPercent + probabilityBPercent - bothPercent) },
    { name: "range", passed: bothPercent >= 0 && bothPercent <= Math.min(probabilityAPercent, probabilityBPercent) + EPS },
    { name: "range", passed: atLeastOnePercent >= Math.max(probabilityAPercent, probabilityBPercent) - EPS && atLeastOnePercent <= 100 },
  ]);
}

/** Classical probability from counts (favorable ÷ total), in percent. */
export function numericClassicalProbability(favorable: number, total: number): NumericPrimitiveOutcome<number> {
  if (total <= 0) return fail("division-by-zero", "classical-probability");
  if (favorable < 0 || favorable > total) return fail("domain-error", "classical-probability");
  const value = (favorable / total) * 100;
  return pass(value, "古典的確率（該当数÷全体数、%)", [
    { name: "range", passed: value >= 0 && value <= 100 },
  ]);
}

/** Sequential draws without replacement, all favorable: Π (f−k)/(t−k). */
export function numericDrawWithoutReplacement(
  favorable: number,
  total: number,
  draws: number,
): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(draws) || draws < 1 || draws > favorable || draws > total) return fail("domain-error", "draw-without-replacement");
  let p = 1;
  for (let k = 0; k < draws; k += 1) p *= (favorable - k) / (total - k);
  const value = p * 100;
  return pass(value, "戻さずに続けて引く確率（非復元抽出、%)", [
    { name: "range", passed: value >= 0 && value <= 100 },
  ]);
}

/** Binomial probability of exactly k successes in n trials (P-04/P-05 bridge). */
export function numericBinomialExactly(
  trials: number,
  successes: number,
  successPercent: number,
): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(trials) || !Number.isInteger(successes) || successes < 0 || successes > trials || trials > 200) {
    return fail("domain-error", "binomial");
  }
  const comb = numericCombination(trials, successes);
  if (!comb.ok) return comb;
  const p = successPercent / 100;
  const value = comb.value * Math.pow(p, successes) * Math.pow(1 - p, trials - successes) * 100;
  return pass(value, "二項確率（ちょうどk回成功、%)", [
    { name: "range", passed: value >= 0 && value <= 100 },
  ]);
}

/** Two-dice sum probability by full enumeration (36 outcomes). */
export function numericTwoDiceSum(target: number): NumericPrimitiveOutcome<{ favorable: number; percent: number }> {
  if (!Number.isInteger(target) || target < 2 || target > 12) return fail("domain-error", "two-dice-sum");
  let favorable = 0;
  for (let a = 1; a <= 6; a += 1) for (let b = 1; b <= 6; b += 1) if (a + b === target) favorable += 1;
  return pass({ favorable, percent: (favorable / 36) * 100 }, "2つのサイコロの合計（36通りの列挙）", [
    { name: "alternate-path", passed: favorable >= 1 && favorable <= 6 },
  ]);
}

/** Combination nCr (P-05), computed multiplicatively to stay exact. */
export function numericCombination(n: number, r: number): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n || n > 200) return fail("domain-error", "combination");
  const k = Math.min(r, n - r);
  let value = 1;
  for (let i = 0; i < k; i += 1) value = (value * (n - i)) / (i + 1);
  return pass(value, "組合せ nCr", [{ name: "range", passed: near(value, Math.round(value)) }]);
}

/** Permutation nPr (P-05); factorial is the r = n case. */
export function numericPermutation(n: number, r: number): NumericPrimitiveOutcome<number> {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n || n > 200) return fail("domain-error", "permutation");
  let value = 1;
  for (let i = 0; i < r; i += 1) value *= n - i;
  return pass(value, "順列 nPr", [{ name: "range", passed: value >= 1 }]);
}

/* ------------------------------------------------------------------ */
/* AHP (Phase 2 asset, coordinator ruling 2026-11-30: adopted)         */
/* ------------------------------------------------------------------ */

const AHP_RANDOM_INDEX: Record<number, number> = {
  1: 0, 2: 0, 3: 0.58, 4: 0.9, 5: 1.12, 6: 1.24, 7: 1.32, 8: 1.41, 9: 1.45, 10: 1.49,
};

export interface AhpResult {
  weights: number[];
  lambdaMax: number;
  consistencyIndex: number;
  consistencyRatio: number;
}

/**
 * AHP priority weights from a reciprocal pairwise-comparison matrix,
 * by the geometric-mean method, with Saaty's consistency ratio.
 * The matrix itself is the caller's stated input; this primitive only
 * computes. Fails when the matrix is not reciprocal (a_ji ≠ 1/a_ij),
 * because a non-reciprocal matrix is not an AHP input.
 */
export function numericAhpWeights(matrix: readonly (readonly number[])[]): NumericPrimitiveOutcome<AhpResult> {
  const n = matrix.length;
  if (n < 2 || n > 10) return fail("insufficient-input", "ahp-size");
  for (const row of matrix) if (row.length !== n) return fail("dimension-mismatch", "ahp-shape");
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const v = matrix[i][j];
      if (!Number.isFinite(v) || v <= 0) return fail("domain-error", "ahp-positive");
      if (!near(v * matrix[j][i], 1, 1e-6)) return fail("domain-error", "ahp-reciprocity");
    }
    if (!near(matrix[i][i], 1)) return fail("domain-error", "ahp-diagonal");
  }
  const geoMeans = matrix.map((row) => Math.pow(row.reduce((a, v) => a * v, 1), 1 / n));
  const sum = geoMeans.reduce((a, v) => a + v, 0);
  const weights = geoMeans.map((v) => v / sum);
  // λmax from (A·w)/w averaged.
  let lambdaMax = 0;
  for (let i = 0; i < n; i += 1) {
    const aw = matrix[i].reduce((a, v, j) => a + v * weights[j], 0);
    lambdaMax += aw / weights[i];
  }
  lambdaMax /= n;
  // n >= 2 is guaranteed by the size guard above, so no n === 1 case exists.
  const ci = (lambdaMax - n) / (n - 1);
  const ri = AHP_RANDOM_INDEX[n];
  const cr = ri === 0 ? 0 : ci / ri;
  return pass({ weights, lambdaMax, consistencyIndex: ci, consistencyRatio: cr }, "AHP優先度（幾何平均法）と整合性指標CR", [
    { name: "alternate-path", passed: near(weights.reduce((a, v) => a + v, 0), 1) },
    { name: "range", passed: lambdaMax >= n - 1e-6 },
  ]);
}

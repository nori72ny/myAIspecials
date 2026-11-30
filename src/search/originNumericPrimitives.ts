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

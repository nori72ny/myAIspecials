/**
 * Deterministic calculation questions — Q9-01 fix (full audit
 * round 3, 2026-11-28; the calculation half of round-9 measure 3,
 * ROUND9_DESIGN_MEASURE3_2026-11-28 §2, brought forward).
 *
 * 「200万円の消費税10%込みの金額は？」 was refused / source-summarised
 * in production (cf6e3100) while the same calculation with a
 * different amount had been answered correctly one release earlier
 * (eeb1ea86). The bisection is in the routing layers, not in the
 * model: with the result cue changed to いくらですか the question
 * escapes to the direct path at BOTH layers (classifier rule
 * deterministic-calculation, policy exemption
 * isSuppliedPriceArithmeticRequest), while the 金額は？ cue matches
 * no enumerated cue in either layer, 消費税 trips the classifier's
 * POLICY_SIGNAL, and the question lands in grounded research —
 * where its fate depends on live search and synthesis outcomes.
 * The exemption family is an enumerated list of surface shapes, so
 * any calculation phrasing nobody enumerated falls through; and
 * the only deterministic net behind it
 * (groundedDeterministicCalculation) sits at the grounded path's
 * ZERO-source exit and parses only the amount-の-rate and discount
 * constructions — in Q9-01 research returned a source, so the net
 * never even ran.
 *
 * This module owns the calculation the way
 * originDeterministicDateAnswer owns the clock question: a
 * WHOLE-QUESTION strict parser over enumerated constructions
 * (tax-inclusive / tax-exclusive / tax amount, percent-of,
 * percent-off, one binary operation, unit conversion, temperature
 * conversion), a deterministic answer builder, a classifier guard
 * and a policy exemption, and a branch in each chat router ahead
 * of the grounded branch. A question that merely CONTAINS a
 * calculation — extra clauses, a comparison of two rates, a
 * request to research — does not parse and keeps its existing
 * route, and a tax question whose rate is not supplied (「消費税
 * 込みの金額は？」 with no rate, 「最新の税率は何%？」) does not
 * parse either: the rate would have to come from outside the
 * question, so it is not a function of the question's own numbers.
 * No search, no model, no freshness gate.
 */

/**
 * An exact rational value: numerator / denominator with BigInt
 * parts, denominator positive, fraction reduced. Every operand is
 * parsed from its decimal text into this form and every operation
 * (四則・単位/温度変換・数量割合・税/割合の円計算) is carried out
 * on it, so no binary float ever rewrites an input
 * (9007199254740993 stays itself, not …992) or invents error
 * (1000000.1 − 1000000 is exactly 0.1, 1000000 ÷ 3 is exactly
 * 1000000/3 and its rounded display is marked 約). External
 * re-re-inspection 2026-12-31 (Claude, 5 mandatory cases).
 */
export interface ExactRational {
  numerator: bigint;
  denominator: bigint;
}

export type OriginDeterministicCalculationQuestion =
  | {
      kind: "tax-included" | "tax-excluded" | "tax-amount" | "percent-of" | "percent-off";
      language: "ja";
      /** The noun phrase naming what is computed, e.g. 「200万円の消費税10%込みの金額」. */
      leadSurface: string;
      /** The exact computed result, in yen (display rounding per the kind's rule). */
      resultYen: ExactRational;
      /** True when whole-yen rounding changed the value (stated in the answer). */
      rounded: boolean;
    }
  | {
      kind: "percent-of-unit";
      language: "ja";
      leadSurface: string;
      resultValue: ExactRational;
      /** The unit surface the result is expressed in (the amount's own surface). */
      unitSurface: string;
    }
  | {
      kind: "arithmetic";
      language: "ja";
      /** The equation as displayed, e.g. 「200円 + 300円」. */
      expressionSurface: string;
      resultValue: ExactRational;
      unitSurface: string;
    }
  | {
      kind: "unit-conversion" | "temperature-conversion";
      language: "ja";
      leadSurface: string;
      resultValue: ExactRational;
      /** Word-form temperature answers carry a 華氏/摂氏 prefix before the number. */
      resultPrefix: string;
      unitSurface: string;
    }
  | {
      kind: "division-by-zero";
      language: "ja";
    };

/* ------------------------------------------------------------------ */
/* Shared pieces                                                       */
/* ------------------------------------------------------------------ */

const MAGNITUDE_MULTIPLIER: Readonly<Record<string, bigint>> = {
  "億": 100_000_000n,
  "万": 10_000n,
};

/* ------------------------------------------------------------------ */
/* Exact rational arithmetic (BigInt numerator / denominator)          */
/* ------------------------------------------------------------------ */

/**
 * Input digit cap: an operand written with more digits than this
 * is not answered deterministically. BigInt keeps every accepted
 * operand exact; the cap only bounds absurd inputs (and the size
 * of the exact products they could force).
 */
const MAX_OPERAND_DIGITS = 40;

function bigintGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const rest = x % y;
    x = y;
    y = rest;
  }
  return x === 0n ? 1n : x;
}

function makeRational(numerator: bigint, denominator: bigint): ExactRational {
  if (denominator === 0n) throw new Error("rational with zero denominator");
  const sign = denominator < 0n ? -1n : 1n;
  const divisor = bigintGcd(numerator, denominator);
  return {
    numerator: (sign * numerator) / divisor,
    denominator: (sign * denominator) / divisor,
  };
}

function rationalFromInteger(value: bigint): ExactRational {
  return { numerator: value, denominator: 1n };
}

/**
 * Parse a decimal text ("-12.340", "9007199254740993") into the
 * exact rational it denotes — never through Number, so no digit
 * is ever rewritten. Null when the digit cap is exceeded.
 */
function parseDecimalRational(text: string): ExactRational | null {
  const match = text.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const [, sign, integerDigits, fractionDigits = ""] = match;
  if (integerDigits.length + fractionDigits.length > MAX_OPERAND_DIGITS) return null;
  const numerator = BigInt(integerDigits + fractionDigits) * (sign === "-" ? -1n : 1n);
  return makeRational(numerator, 10n ** BigInt(fractionDigits.length));
}

function addRational(a: ExactRational, b: ExactRational): ExactRational {
  return makeRational(
    a.numerator * b.denominator + b.numerator * a.denominator,
    a.denominator * b.denominator,
  );
}

function subtractRational(a: ExactRational, b: ExactRational): ExactRational {
  return makeRational(
    a.numerator * b.denominator - b.numerator * a.denominator,
    a.denominator * b.denominator,
  );
}

function multiplyRational(a: ExactRational, b: ExactRational): ExactRational {
  return makeRational(a.numerator * b.numerator, a.denominator * b.denominator);
}

function divideRational(a: ExactRational, b: ExactRational): ExactRational {
  return makeRational(a.numerator * b.denominator, a.denominator * b.numerator);
}

function isZeroRational(value: ExactRational): boolean {
  return value.numerator === 0n;
}

/** |value| <= bound, compared exactly. */
function absAtMost(value: ExactRational, bound: ExactRational): boolean {
  const magnitude = value.numerator < 0n ? -value.numerator : value.numerator;
  return magnitude * bound.denominator <= bound.numerator * value.denominator;
}

/** |value| >= bound, compared exactly. */
function absAtLeast(value: ExactRational, bound: ExactRational): boolean {
  const magnitude = value.numerator < 0n ? -value.numerator : value.numerator;
  return magnitude * bound.denominator >= bound.numerator * value.denominator;
}

/**
 * A yen amount token: digit runs joined by magnitude units
 * (1億2000万, 9000万, 5000). Runs on the NFKC + separator-stripped
 * copy, so it only ever faces plain digit runs (the classifier's
 * CodeQL discipline: no overlapping quantifiers over digit classes).
 */
const AMOUNT_TOKEN = String.raw`((?:\d+(?:\.\d+)?\s*[億万]\s*)+|\d+(?:\.\d+)?)`;

function parseYenAmountToken(token: string): ExactRational | null {
  let total = rationalFromInteger(0n);
  let matched = false;
  for (const segment of token.replace(/\s+/g, "").matchAll(/(\d+(?:\.\d+)?)(億|万)?/g)) {
    matched = true;
    const segmentValue = parseDecimalRational(segment[1]);
    if (segmentValue === null) return null;
    const multiplier = segment[2] ? MAGNITUDE_MULTIPLIER[segment[2]] : 1n;
    total = addRational(total, multiplyRational(segmentValue, rationalFromInteger(multiplier)));
  }
  return matched ? total : null;
}

/** A rate token: a number with % / パーセント / 割 (a 割 rate converts ×10). */
const RATE_TOKEN = String.raw`(\d+(?:\.\d+)?)\s*(%|パーセント|割)`;

interface ParsedRate {
  percent: ExactRational;
  surface: string;
}

function rateFromMatch(match: RegExpMatchArray, numberIndex: number, unitIndex: number): ParsedRate | null {
  const value = parseDecimalRational(match[numberIndex]);
  if (value === null) return null;
  const unit = match[unitIndex];
  return {
    percent: unit === "割" ? multiplyRational(value, rationalFromInteger(10n)) : value,
    surface: `${match[numberIndex]}${unit}`,
  };
}

/**
 * The ask / teach tails a whole question may end with after its
 * construction: a bare は, a result-amount ask （いくら/何円/いくつ）,
 * a polite copula, or a を教えてください framing. Anything else
 * after the construction (another clause, a comparison, a request
 * for grounds) leaves the remainder unconsumed and the anchored
 * match fails — the same discipline as the date parser's trailing
 * set.
 */
const ASK_TAIL = String.raw`(?:は|の)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?`;
const TEACH_TAIL = String.raw`(?:を)?教えて(?:ください|下さい)?`;
const TAIL = `(?:${ASK_TAIL}|${TEACH_TAIL})`;

/** Sentence-final punctuation stripped before shape matching (manual loop, no regex on user input). */
const TRAILING_PUNCTUATION: ReadonlySet<string> = new Set(["。", ".", "？", "?", "！", "!"]);

function questionCore(message: string): string {
  const normalized = message
    .normalize("NFKC")
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  let coreEnd = normalized.length;
  while (coreEnd > 0 && TRAILING_PUNCTUATION.has(normalized[coreEnd - 1] as string)) coreEnd -= 1;
  return normalized.slice(0, coreEnd).trim();
}

/* ------------------------------------------------------------------ */
/* Exact decimal formatting (the grounded fallback's established form) */
/* ------------------------------------------------------------------ */

function withCommas(decimalText: string): string {
  const [integerPart, ...rest] = decimalText.split(".");
  const signed = integerPart.startsWith("-");
  const digits = signed ? integerPart.slice(1) : integerPart;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${signed ? "-" : ""}${grouped}${rest.length > 0 ? `.${rest.join(".")}` : ""}`;
}

/**
 * The exact decimal expansion of a rational when it terminates
 * within `maxPlaces` decimal places, else null. A reduced
 * denominator of the form 2^a·5^b terminates in max(a, b) places;
 * any other denominator (1000000/3, km→マイル) never terminates,
 * however large the integer part — the case the float display
 * got wrong by treating its own rounding error as noise.
 */
function exactDecimalText(value: ExactRational, maxPlaces: number): string | null {
  let rest = value.denominator;
  let twos = 0;
  while (rest % 2n === 0n) { rest /= 2n; twos += 1; }
  let fives = 0;
  while (rest % 5n === 0n) { rest /= 5n; fives += 1; }
  if (rest !== 1n) return null;
  const places = Math.max(twos, fives);
  if (places > maxPlaces) return null;
  const scaled = value.numerator * 2n ** BigInt(places - twos) * 5n ** BigInt(places - fives);
  return scaledDecimalText(scaled, places);
}

/** Decimal text for scaled / 10^places, trailing fraction zeros trimmed. */
function scaledDecimalText(scaled: bigint, places: number): string {
  const sign = scaled < 0n ? "-" : "";
  const digits = (scaled < 0n ? -scaled : scaled).toString().padStart(places + 1, "0");
  const integerPart = places === 0 ? digits : digits.slice(0, -places);
  const fractionPart = places === 0 ? "" : digits.slice(-places).replace(/0+$/, "");
  return `${sign}${integerPart}${fractionPart ? `.${fractionPart}` : ""}`;
}

/**
 * Round a rational to `places` decimals, half away from zero
 * （四捨五入 on the magnitude), returning the scaled integer
 * round(value × 10^places) and whether rounding changed the value.
 */
function roundRationalToPlaces(value: ExactRational, places: number): { scaled: bigint; changed: boolean } {
  const scaledNumerator = value.numerator * 10n ** BigInt(places);
  const magnitude = scaledNumerator < 0n ? -scaledNumerator : scaledNumerator;
  const quotient = magnitude / value.denominator;
  const remainder = magnitude % value.denominator;
  const roundedMagnitude = remainder * 2n >= value.denominator ? quotient + 1n : quotient;
  const scaled = scaledNumerator < 0n ? -roundedMagnitude : roundedMagnitude;
  return { scaled, changed: remainder !== 0n };
}

/**
 * An operand as the asker wrote it, digit for digit:
 * 0.1234567 stays 0.1234567 and 9007199254740993 stays itself
 * instead of being rewritten through a float
 * (external re-re-inspection 2026-12-31).
 */
function formatOperand(value: ExactRational): string {
  const exact = exactDecimalText(value, MAX_OPERAND_DIGITS);
  // Operands are parsed from decimal text, so they always terminate.
  return withCommas(exact ?? value.numerator.toString());
}

/**
 * A result with its honesty marker, decided on the exact value:
 * a result whose exact decimal form fits in 10 decimal places is
 * shown as-is (0.1234567, 0.000001, 1000000.1−1000000 = 0.1);
 * anything else — non-terminating (1000000÷3, 1000000km→マイル)
 * or longer than 10 places — is rounded to 6 decimals and
 * prefixed with 約. A rounded value is never presented as exact,
 * and an exact value is never marked approximate.
 */
function formatResult(value: ExactRational): string {
  const exact = exactDecimalText(value, 10);
  if (exact !== null) return withCommas(exact);
  const { scaled } = roundRationalToPlaces(value, 6);
  return `約${withCommas(scaledDecimalText(scaled, 6))}`;
}

/** 1銭 = 0.01円: the grain below which a yen result needs its exact value stated. */
const MIN_YEN_MAGNITUDE: ExactRational = { numerator: 1n, denominator: 100n };

/** A non-zero yen result whose magnitude is below 1銭 (0.01円). */
function isSubSenYen(value: ExactRational): boolean {
  return !isZeroRational(value) && !absAtLeast(value, MIN_YEN_MAGNITUDE);
}

/**
 * Approximate decimal text at 6 significant figures for a small
 * non-zero value, however many leading zeros it carries
 * (1/100001 = 約0.0000099999, never 約0.000000). Used only beside
 * the exact fraction, so the approximation is never the sole
 * statement of the value.
 */
function approximateSignificantDecimalText(value: ExactRational): string {
  const significant = 6;
  let scaled = value;
  let places = 0;
  while (places < 1000 && !absAtLeast(scaled, rationalFromInteger(1n))) {
    scaled = multiplyRational(scaled, rationalFromInteger(10n));
    places += 1;
  }
  const { scaled: rounded } = roundRationalToPlaces(scaled, significant - 1);
  return scaledDecimalText(rounded, places + significant - 1);
}

/**
 * A sub-銭 yen result stated at its exact value, as the final
 * deterministic answer (external re-inspection 2026-12-31,
 * ChatGPT 8.3 P1): refusing it here would hand the question to
 * the model route, which can state 約0円 for a non-zero amount.
 * A terminating value is shown digit for digit
 * (1円の0.001% = 0.00001円）; a non-terminating one is shown as
 * its exact fraction with a significant-figure approximation
 * beside it （税込1円の消費税額 = 1/100001円（約0.0000099999円）).
 * 約0円 is never stated, and the model/search routes never run.
 */
function formatSubSenYen(value: ExactRational): string {
  const exact = exactDecimalText(value, 200);
  if (exact !== null) return `${withCommas(exact)}円（1銭未満）`;
  return `${value.numerator}/${value.denominator}円（約${approximateSignificantDecimalText(value)}円、1銭未満）`;
}

/**
 * A non-zero tax result below 1円 stated at its exact value
 * (external inspection 2026-12-31, Claude): whole-yen rounding
 * stated 0円 for a non-zero tax amount （税込4円・消費税10%の
 * 消費税額 4/11円 → 「0円です（円未満は四捨五入しました）」),
 * the same false-zero class as the sub-銭 case one grain up.
 * Terminating values are shown digit for digit, non-terminating
 * ones as the exact fraction with a significant-figure
 * approximation beside it; 0円 is stated only for an exact zero.
 */
function formatSubYenTax(value: ExactRational): string {
  if (isSubSenYen(value)) return formatSubSenYen(value);
  const exact = exactDecimalText(value, 200);
  if (exact !== null) return `${withCommas(exact)}円（1円未満）`;
  return `${value.numerator}/${value.denominator}円（約${approximateSignificantDecimalText(value)}円、1円未満）`;
}

/**
 * A yen result at the 銭 (2-decimal) grain: exact within 2 places
 * as-is, otherwise rounded to 2 places and marked 約. A whole
 * 万円 form rides along when it is exact at the 100-yen grain:
 * 5,580,000円（558万円） — the form the asker most likely expects
 * back for a magnitude amount. A non-zero result below 0.01円
 * bypasses the 銭 grain entirely and is stated exactly
 * (formatSubSenYen), so 約0円 can never be stated.
 */
function formatYen(value: ExactRational): string {
  if (isSubSenYen(value)) return formatSubSenYen(value);
  const exact = exactDecimalText(value, 2);
  if (exact === null) {
    const { scaled } = roundRationalToPlaces(value, 2);
    return `約${withCommas(scaledDecimalText(scaled, 2))}円`;
  }
  const body = withCommas(exact);
  if (value.denominator === 1n && value.numerator >= 10_000n && value.numerator % 100n === 0n) {
    const manYen = exactDecimalText(
      makeRational(value.numerator, 10_000n),
      2,
    );
    if (manYen !== null) return `${body}円（${withCommas(manYen)}万円）`;
  }
  return `${body}円`;
}

/** Whole-yen rounding for tax results; the flag is stated in the answer when it bites. */
function roundYen(value: ExactRational): { result: ExactRational; rounded: boolean } {
  const { scaled, changed } = roundRationalToPlaces(value, 0);
  return { result: rationalFromInteger(scaled), rounded: changed };
}

/* ------------------------------------------------------------------ */
/* Tax constructions                                                   */
/* ------------------------------------------------------------------ */

const HUNDRED = rationalFromInteger(100n);

function taxIncluded(amountYen: ExactRational, amountSurface: string, rate: ParsedRate, leadSurface?: string): OriginDeterministicCalculationQuestion {
  const resultYen = divideRational(
    multiplyRational(amountYen, addRational(HUNDRED, rate.percent)),
    HUNDRED,
  );
  return {
    kind: "tax-included",
    language: "ja",
    leadSurface: leadSurface ?? `${amountSurface}の消費税${rate.surface}込みの金額`,
    resultYen,
    rounded: roundYen(resultYen).rounded,
  };
}

function taxExcluded(amountYen: ExactRational, leadSurface: string, rate: ParsedRate): OriginDeterministicCalculationQuestion {
  const resultYen = divideRational(
    multiplyRational(amountYen, HUNDRED),
    addRational(HUNDRED, rate.percent),
  );
  return { kind: "tax-excluded", language: "ja", leadSurface, resultYen, rounded: roundYen(resultYen).rounded };
}

function parseTaxConstructions(core: string): OriginDeterministicCalculationQuestion | null {
  // A1: 「200万円の消費税10%込みの金額は？」 — the Q9-01 shape. An
  // optional 税抜 prefix names the amount's basis and changes
  // nothing: the supplied rate is applied to the supplied amount.
  const a1 = core.match(new RegExp(
    `^(?:税抜(?:き)?)?${AMOUNT_TOKEN}\\s*円\\s*の消費税${RATE_TOKEN}込み(?:の(?:金額|価格|値段|合計|総額))?${TAIL}$`,
  ));
  if (a1) {
    const amountYen = parseYenAmountToken(a1[1]);
    const rate = rateFromMatch(a1, 2, 3);
    if (amountYen === null || rate === null) return null;
    return taxIncluded(amountYen, `${a1[1].replace(/\s+/g, "")}円`, rate);
  }
  // A2: 「200万円に消費税10%を加えた金額は？」 / 「200万円に10%の消費税を加えた金額は？」
  // Conditional verb forms are the same whole-question calculation:
  // 「1234円に消費税10%を加えると何円ですか」 (daily patrol
  // 2026-12-23) previously matched no construction — the verb was
  // 加えると, not 加えた, and the result cue was 何円, not 金額は —
  // so it fell to grounded research and abstained over unrelated
  // sources. 足す / 上乗せする conditional and past forms join it.
  const a2 = core.match(new RegExp(
    `^${AMOUNT_TOKEN}\\s*円\\s*に(?:消費税${RATE_TOKEN}|${RATE_TOKEN}の消費税)を(?:加えた|加えると|加えたら|足した|足すと|足したら|上乗せした|上乗せすると|上乗せしたら)(?:金額|価格|合計|総額)?${TAIL}$`,
  ));
  if (a2) {
    const amountYen = parseYenAmountToken(a2[1]);
    if (amountYen === null) return null;
    const rate = a2[2] !== undefined ? rateFromMatch(a2, 2, 3) : rateFromMatch(a2, 4, 5);
    if (rate === null) return null;
    return taxIncluded(amountYen, `${a2[1].replace(/\s+/g, "")}円`, rate);
  }
  // A3: the same addition without naming the tax:
  // 「1234円に10%を加えると何円ですか」 / 「5000円の10%増しは何円ですか」.
  const a3 = core.match(new RegExp(
    `^${AMOUNT_TOKEN}\\s*円\\s*(?:に${RATE_TOKEN}を(?:加えた|加えると|加えたら|足した|足すと|足したら|上乗せした|上乗せすると|上乗せしたら)|の${RATE_TOKEN}(?:増し|増|アップ))(?:金額|価格|合計|総額)?${TAIL}$`,
  ));
  if (a3) {
    const amountYen = parseYenAmountToken(a3[1]);
    if (amountYen === null) return null;
    const rate = a3[2] !== undefined ? rateFromMatch(a3, 2, 3) : rateFromMatch(a3, 4, 5);
    if (rate === null) return null;
    const amountSurface = `${a3[1].replace(/\s+/g, "")}円`;
    return taxIncluded(amountYen, amountSurface, rate, `${amountSurface}に${rate.surface}を加えた金額`);
  }
  // B1: 「税込220万円（消費税10%込み）の税抜金額は？」
  const b1 = core.match(new RegExp(
    `^(?:税込(?:み)?)?${AMOUNT_TOKEN}\\s*円\\s*[（(]消費税${RATE_TOKEN}込み[）)]の税抜(?:き)?(?:の)?(?:金額|価格|値段)?${TAIL}$`,
  ));
  if (b1) {
    const amountYen = parseYenAmountToken(b1[1]);
    if (amountYen === null) return null;
    const rate = rateFromMatch(b1, 2, 3);
    if (rate === null) return null;
    const amountSurface = `${b1[1].replace(/\s+/g, "")}円`;
    return taxExcluded(amountYen, `${amountSurface}（消費税${rate.surface}込み）の税抜金額`, rate);
  }
  // B2: 「消費税10%込みで200万円の商品の税抜価格は？」
  const b2 = core.match(new RegExp(
    `^消費税${RATE_TOKEN}込み(?:で|の)${AMOUNT_TOKEN}\\s*円(?:の商品)?の税抜(?:き)?(?:価格|金額|値段)?${TAIL}$`,
  ));
  if (b2) {
    const amountYen = parseYenAmountToken(b2[3]);
    if (amountYen === null) return null;
    const rate = rateFromMatch(b2, 1, 2);
    if (rate === null) return null;
    const amountSurface = `${b2[3].replace(/\s+/g, "")}円`;
    return taxExcluded(amountYen, `消費税${rate.surface}込みの${amountSurface}の税抜金額`, rate);
  }
  // B3: 「200万円の消費税10%抜きの金額は？」
  const b3 = core.match(new RegExp(
    `^${AMOUNT_TOKEN}\\s*円\\s*の消費税${RATE_TOKEN}抜き(?:の)?(?:金額|価格|値段)?${TAIL}$`,
  ));
  if (b3) {
    const amountYen = parseYenAmountToken(b3[1]);
    if (amountYen === null) return null;
    const rate = rateFromMatch(b3, 2, 3);
    if (rate === null) return null;
    const amountSurface = `${b3[1].replace(/\s+/g, "")}円`;
    return taxExcluded(amountYen, `${amountSurface}の消費税${rate.surface}抜きの金額`, rate);
  }
  // B4: the tax portion of a tax-inclusive amount:
  // 「消費税10%込みで220万円のうち消費税額は？」 /
  // 「税込220万円（消費税10%込み）のうち消費税額は？」
  const b4 = core.match(new RegExp(
    `^(?:消費税${RATE_TOKEN}込み(?:で|の)${AMOUNT_TOKEN}\\s*円(?:の商品)?|(?:税込(?:み)?)?${AMOUNT_TOKEN}\\s*円\\s*[（(]消費税${RATE_TOKEN}込み[）)])のうち消費税(?:額)?${TAIL}$`,
  ));
  if (b4) {
    // Group layout: branch 1 (rate-first) is rate 1/2 + amount 3;
    // branch 2 (amount-first) is amount 4 + rate 5/6.
    const rate = b4[1] !== undefined ? rateFromMatch(b4, 1, 2) : rateFromMatch(b4, 5, 6);
    const amountToken = b4[1] !== undefined ? b4[3] : b4[4];
    const amountYen = parseYenAmountToken(amountToken ?? "");
    if (amountYen === null || rate === null) return null;
    const amountSurface = `${(amountToken ?? "").replace(/\s+/g, "")}円`;
    const resultYen = subtractRational(
      amountYen,
      divideRational(multiplyRational(amountYen, HUNDRED), addRational(HUNDRED, rate.percent)),
    );
    return {
      kind: "tax-amount",
      language: "ja",
      leadSurface: `消費税${rate.surface}込みの${amountSurface}のうち消費税額`,
      resultYen,
      rounded: roundYen(resultYen).rounded,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Percent constructions                                               */
/* ------------------------------------------------------------------ */

/**
 * Count / measure units for percent-of questions: the surface the
 * amount carries, and the 何-tails that ask for the result in that
 * unit. The result is expressed in the amount's own surface.
 */
const PERCENT_UNIT_TAILS: Readonly<Record<string, readonly string[]>> = {
  "人": ["何人"],
  "個": ["何個"],
  "本": ["何本"],
  "枚": ["何枚"],
  "台": ["何台"],
  "件": ["何件"],
  "冊": ["何冊"],
  "匹": ["何匹"],
  "頭": ["何頭"],
  "羽": ["何羽"],
  "杯": ["何杯"],
  "箱": ["何箱"],
  "袋": ["何袋"],
  "セット": ["何セット"],
  "キログラム": ["何キログラム", "何kg"],
  "kg": ["何kg", "何キログラム"],
  "グラム": ["何グラム", "何g"],
  "g": ["何g", "何グラム"],
  "ミリグラム": ["何ミリグラム", "何mg"],
  "mg": ["何mg", "何ミリグラム"],
  "キロメートル": ["何キロメートル", "何km"],
  "km": ["何km", "何キロメートル"],
  "メートル": ["何メートル", "何m"],
  "m": ["何m", "何メートル"],
  "センチメートル": ["何センチメートル", "何cm"],
  "cm": ["何cm", "何センチメートル"],
  "ミリメートル": ["何ミリメートル", "何mm"],
  "mm": ["何mm", "何ミリメートル"],
  "リットル": ["何リットル", "何L", "何l"],
  "L": ["何L", "何リットル"],
  "l": ["何l", "何L", "何リットル"],
  "ミリリットル": ["何ミリリットル", "何ml"],
  "ml": ["何ml", "何ミリリットル"],
};

const PERCENT_UNIT_PATTERN = Object.keys(PERCENT_UNIT_TAILS)
  .sort((a, b) => b.length - a.length)
  .join("|");

function parsePercentConstructions(core: string): OriginDeterministicCalculationQuestion | null {
  // Percent-off first: 「200万円の10%引き」 also contains the plain
  // percent-of shape's head, and the discount reading is the one
  // the asker means (the grounded fallback's ordering).
  const off = core.match(new RegExp(
    `^${AMOUNT_TOKEN}\\s*円\\s*の${RATE_TOKEN}引き(?:の(?:金額|価格|値段))?${TAIL}$`,
  ));
  if (off) {
    const amountYen = parseYenAmountToken(off[1]);
    const rate = rateFromMatch(off, 2, 3);
    if (amountYen === null || rate === null) return null;
    const amountSurface = `${off[1].replace(/\s+/g, "")}円`;
    return {
      kind: "percent-off",
      language: "ja",
      leadSurface: `${amountSurface}の${rate.surface}引き`,
      resultYen: divideRational(multiplyRational(amountYen, subtractRational(HUNDRED, rate.percent)), HUNDRED),
      rounded: false,
    };
  }
  // Percent-of a yen amount: 「9000万円の6.2%はいくらですか」 and,
  // with the tax named, the tax on the amount:
  // 「200万円の消費税10%はいくらですか」.
  const ofYen = core.match(new RegExp(
    `^${AMOUNT_TOKEN}\\s*円\\s*の(消費税)?${RATE_TOKEN}${TAIL}$`,
  ));
  if (ofYen) {
    const amountYen = parseYenAmountToken(ofYen[1]);
    const rate = rateFromMatch(ofYen, 3, 4);
    if (amountYen === null || rate === null) return null;
    const amountSurface = `${ofYen[1].replace(/\s+/g, "")}円`;
    return {
      kind: "percent-of",
      language: "ja",
      leadSurface: `${amountSurface}の${ofYen[2] ?? ""}${rate.surface}`,
      resultYen: divideRational(multiplyRational(amountYen, rate.percent), HUNDRED),
      rounded: false,
    };
  }
  // Percent-of a count / measure: 「40人の75%は何人ですか」.
  const ofUnit = core.match(new RegExp(
    `^(\\d+(?:\\.\\d+)?)\\s*(${PERCENT_UNIT_PATTERN})\\s*の${RATE_TOKEN}(?:は)?(何[^\\s?？]{0,6}?|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$`,
  ));
  if (ofUnit) {
    const unitSurface = ofUnit[2];
    const tail = ofUnit[5];
    if (tail !== undefined && tail !== "いくつ") {
      const accepted = PERCENT_UNIT_TAILS[unitSurface] ?? [];
      if (!accepted.includes(tail)) return null;
    }
    if (tail === "いくつ" && !["人", "個", "本", "枚", "台", "件", "冊", "匹", "頭", "羽", "杯", "箱", "袋", "セット"].includes(unitSurface)) return null;
    const rate = rateFromMatch(ofUnit, 3, 4);
    const amount = parseDecimalRational(ofUnit[1]);
    if (rate === null || amount === null) return null;
    return {
      kind: "percent-of-unit",
      language: "ja",
      leadSurface: `${formatOperand(amount)}${unitSurface}の${rate.surface}`,
      resultValue: divideRational(multiplyRational(amount, rate.percent), HUNDRED),
      unitSurface,
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Arithmetic: one binary operation                                    */
/* ------------------------------------------------------------------ */

const ARITHMETIC_UNIT_PATTERN = PERCENT_UNIT_PATTERN;

function arithmeticResult(
  aText: string,
  aUnit: string,
  op: "+" | "-" | "×" | "÷",
  bText: string,
  bUnit: string,
): OriginDeterministicCalculationQuestion | null {
  const a = parseDecimalRational(aText);
  const b = parseDecimalRational(bText);
  if (a === null || b === null) return null;
  const aSurface = `${formatOperand(a)}${aUnit}`;
  // A percent second operand makes the operation a percent-of,
  // whatever the operator glyph (「40人×75%」, 「200円の10%」の
  // 乗算形）: the result carries the first operand's unit.
  if (bUnit === "%" || bUnit === "パーセント") {
    if (op !== "×") return null;
    return {
      kind: "percent-of-unit",
      language: "ja",
      leadSurface: `${aSurface}の${formatOperand(b)}%`,
      resultValue: divideRational(multiplyRational(a, b), HUNDRED),
      unitSurface: aUnit,
    };
  }
  const unitSurface = aUnit || bUnit;
  if (aUnit && bUnit && aUnit !== bUnit) return null;
  if (op === "÷" && isZeroRational(b)) return { kind: "division-by-zero", language: "ja" };
  const resultValue = op === "+" ? addRational(a, b)
    : op === "-" ? subtractRational(a, b)
    : op === "×" ? multiplyRational(a, b)
    : divideRational(a, b);
  const bSurface = `${formatOperand(b)}${bUnit}`;
  return {
    kind: "arithmetic",
    language: "ja",
    expressionSurface: `${aSurface} ${op} ${bSurface}`,
    resultValue,
    unitSurface,
  };
}

function parseArithmetic(core: string): OriginDeterministicCalculationQuestion | null {
  // Symbolic: 「200 + 300」, 「200円+300円は？」, 「40人×75%」.
  // After NFKC the full-width operators ＋－＝＊ are folded to
  // ASCII; × ÷ ✕ remain as-is.
  const symbolic = core.match(new RegExp(
    `^(\\d+(?:\\.\\d+)?)\\s*(円|${ARITHMETIC_UNIT_PATTERN})?\\s*(\\+|-|×|✕|\\*|÷|\\/)\\s*(\\d+(?:\\.\\d+)?)\\s*(円|%|パーセント)?\\s*(?:=)?(?:は)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$`,
  ));
  if (symbolic) {
    const aUnit = symbolic[2] ?? "";
    // A non-yen unit on the first operand is only meaningful with
    // a percent second operand (percent-of); a plain operation
    // over counts is not one of the enumerated shapes.
    const bUnitRaw = symbolic[5] ?? "";
    if (aUnit !== "" && aUnit !== "円" && bUnitRaw !== "%" && bUnitRaw !== "パーセント") return null;
    const op = symbolic[3] === "*" || symbolic[3] === "✕" ? "×" : symbolic[3] === "/" ? "÷" : symbolic[3] as "+" | "-" | "×" | "÷";
    return arithmeticResult(symbolic[1], aUnit, op, symbolic[4], bUnitRaw);
  }
  // Verbal forms over yen / bare numbers.
  const verbal: ReadonlyArray<{
    pattern: RegExp;
    op: "+" | "-" | "×" | "÷";
  }> = [
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?と(\d+(?:\.\d+)?)\s*(円)?の合計(?:は)?(?:いくら|何円)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "+" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?に(\d+(?:\.\d+)?)\s*(円)?を(?:足すと|加えると)(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "+" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?から(\d+(?:\.\d+)?)\s*(円)?を(?:引くと|引いた(?:金額|残り|値段)?(?:は)?)(?:いくら|何円)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "-" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?に(\d+(?:\.\d+)?)を(?:掛けると|かけると)(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "×" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?を(\d+(?:\.\d+)?)\s*(人)?(?:で割ると|で等分すると|等分すると)(?:1人|一人)?(?:あたり)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "÷" },
    // Bare verbal operators: 「987かける76は？」 (2026-12-31).
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?(?:かける|掛ける)(\d+(?:\.\d+)?)\s*(円)?(?:は)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "×" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?(?:わる|割る)(\d+(?:\.\d+)?)\s*(円)?(?:は)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "÷" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?(?:たす|足す)(\d+(?:\.\d+)?)\s*(円)?(?:は)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "+" },
    { pattern: /^(\d+(?:\.\d+)?)\s*(円)?(?:ひく|引く)(\d+(?:\.\d+)?)\s*(円)?(?:は)?(?:いくら|何円|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/, op: "-" },
  ];
  for (const { pattern, op } of verbal) {
    const match = core.match(pattern);
    if (!match) continue;
    const aUnit = match[2] ?? "";
    const bUnit = op === "÷" ? "" : (match[4] ?? "");
    if (aUnit && bUnit && aUnit !== bUnit) return null;
    return arithmeticResult(match[1], aUnit, op, match[3], bUnit);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Unit conversion                                                     */
/* ------------------------------------------------------------------ */

interface ConversionUnit {
  dimension: "length" | "weight" | "volume";
  /** Exact factor to the dimension's base unit (m / kg / L), as decimal text. */
  toBase: string;
}

const CONVERSION_UNITS: Readonly<Record<string, ConversionUnit>> = {
  "キロメートル": { dimension: "length", toBase: "1000" },
  "km": { dimension: "length", toBase: "1000" },
  "メートル": { dimension: "length", toBase: "1" },
  "m": { dimension: "length", toBase: "1" },
  "センチメートル": { dimension: "length", toBase: "0.01" },
  "cm": { dimension: "length", toBase: "0.01" },
  "ミリメートル": { dimension: "length", toBase: "0.001" },
  "mm": { dimension: "length", toBase: "0.001" },
  "マイル": { dimension: "length", toBase: "1609.344" },
  "インチ": { dimension: "length", toBase: "0.0254" },
  "フィート": { dimension: "length", toBase: "0.3048" },
  "ヤード": { dimension: "length", toBase: "0.9144" },
  "トン": { dimension: "weight", toBase: "1000" },
  "t": { dimension: "weight", toBase: "1000" },
  "キログラム": { dimension: "weight", toBase: "1" },
  "kg": { dimension: "weight", toBase: "1" },
  "グラム": { dimension: "weight", toBase: "0.001" },
  "g": { dimension: "weight", toBase: "0.001" },
  "ポンド": { dimension: "weight", toBase: "0.45359237" },
  "リットル": { dimension: "volume", toBase: "1" },
  "L": { dimension: "volume", toBase: "1" },
  "l": { dimension: "volume", toBase: "1" },
  "ミリリットル": { dimension: "volume", toBase: "0.001" },
  "ml": { dimension: "volume", toBase: "0.001" },
  "cc": { dimension: "volume", toBase: "0.001" },
};

const CONVERSION_UNIT_PATTERN = Object.keys(CONVERSION_UNITS)
  .sort((a, b) => b.length - a.length)
  .join("|");

function conversionResult(
  valueText: string,
  fromSurface: string,
  toSurface: string,
): OriginDeterministicCalculationQuestion | null {
  const from = CONVERSION_UNITS[fromSurface];
  const to = CONVERSION_UNITS[toSurface];
  if (!from || !to || from.dimension !== to.dimension) return null;
  const value = parseDecimalRational(valueText);
  const fromFactor = parseDecimalRational(from.toBase);
  const toFactor = parseDecimalRational(to.toBase);
  if (value === null || fromFactor === null || toFactor === null) return null;
  return {
    kind: "unit-conversion",
    language: "ja",
    leadSurface: `${formatOperand(value)}${fromSurface}`,
    resultValue: divideRational(multiplyRational(value, fromFactor), toFactor),
    resultPrefix: "",
    unitSurface: toSurface,
  };
}

function celsiusToFahrenheit(value: ExactRational): ExactRational {
  return addRational(
    divideRational(multiplyRational(value, rationalFromInteger(9n)), rationalFromInteger(5n)),
    rationalFromInteger(32n),
  );
}

function fahrenheitToCelsius(value: ExactRational): ExactRational {
  return divideRational(
    multiplyRational(subtractRational(value, rationalFromInteger(32n)), rationalFromInteger(5n)),
    rationalFromInteger(9n),
  );
}

function parseUnitConversion(core: string): OriginDeterministicCalculationQuestion | null {
  const e1 = core.match(new RegExp(
    `^(\\d+(?:\\.\\d+)?)\\s*(${CONVERSION_UNIT_PATTERN})は(?:何|いくつ)(${CONVERSION_UNIT_PATTERN})(?:ですか|です|でしょう|かな|だ|なの|の)?$`,
  ));
  if (e1) return conversionResult(e1[1], e1[2], e1[3]);
  const e2 = core.match(new RegExp(
    `^(\\d+(?:\\.\\d+)?)\\s*(${CONVERSION_UNIT_PATTERN})は(${CONVERSION_UNIT_PATTERN})で(?:いくつ|何)?(?:ですか|です|でしょう|かな|だ|なの|の)?$`,
  ));
  if (e2) return conversionResult(e2[1], e2[2], e2[3]);
  const e3 = core.match(new RegExp(
    `^(\\d+(?:\\.\\d+)?)\\s*(${CONVERSION_UNIT_PATTERN})を(${CONVERSION_UNIT_PATTERN})に(?:換算|変換)すると(?:いくつ|何)?(?:ですか|です|でしょう|かな|だ|なの|の)?$`,
  ));
  if (e3) return conversionResult(e3[1], e3[2], e3[3]);
  // Temperature: the only dimension whose conversion is not a
  // ratio. NFKC folds ℃/℉ to °C/°F. Exact: °F = °C×9/5+32,
  // °C = (°F−32)×5/9 on the rational value (華氏100度 = 340/9,
  // displayed 約37.777778, never a float-rounded exact).
  const t1 = core.match(
    /^摂氏(-?\d+(?:\.\d+)?)度は華氏(?:何度)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/,
  );
  if (t1) {
    const value = parseDecimalRational(t1[1]);
    if (value === null) return null;
    return {
      kind: "temperature-conversion",
      language: "ja",
      leadSurface: `摂氏${formatOperand(value)}度`,
      resultValue: celsiusToFahrenheit(value),
      resultPrefix: "華氏",
      unitSurface: "度",
    };
  }
  const t2 = core.match(
    /^華氏(-?\d+(?:\.\d+)?)度は摂氏(?:何度)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/,
  );
  if (t2) {
    const value = parseDecimalRational(t2[1]);
    if (value === null) return null;
    return {
      kind: "temperature-conversion",
      language: "ja",
      leadSurface: `華氏${formatOperand(value)}度`,
      resultValue: fahrenheitToCelsius(value),
      resultPrefix: "摂氏",
      unitSurface: "度",
    };
  }
  const t3 = core.match(
    /^(-?\d+(?:\.\d+)?)\s*°Cは°?Fで(?:何度|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/,
  );
  if (t3) {
    const value = parseDecimalRational(t3[1]);
    if (value === null) return null;
    return {
      kind: "temperature-conversion",
      language: "ja",
      leadSurface: `${formatOperand(value)}°C`,
      resultValue: celsiusToFahrenheit(value),
      resultPrefix: "",
      unitSurface: "°F",
    };
  }
  const t4 = core.match(
    /^(-?\d+(?:\.\d+)?)\s*°Fは°?Cで(?:何度|いくつ)?(?:ですか|です|でしょう|かな|だ|なの|の)?$/,
  );
  if (t4) {
    const value = parseDecimalRational(t4[1]);
    if (value === null) return null;
    return {
      kind: "temperature-conversion",
      language: "ja",
      leadSurface: `${formatOperand(value)}°F`,
      resultValue: fahrenheitToCelsius(value),
      resultPrefix: "",
      unitSurface: "°C",
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Parser / builder                                                    */
/* ------------------------------------------------------------------ */

/**
 * Parse a whole question into a deterministic calculation, or null
 * when the question is anything else. The shapes are an enumerated
 * set — extending them is a deliberate act (each new shape must
 * keep the both-direction tests green), not a parser relaxation.
 */
/**
 * Enumerated request wrappers around a whole calculation
 * (2026-12-31 production defect: 「987×76」 asked with a request
 * phrasing escaped every enumerated shape, fell to the model
 * route, and the short plain answer was rejected there twice —
 * the same no-answer failure as the short-question 502). The
 * wrapper is stripped once, then the SAME whole-question strict
 * parsers decide: a calculation embedded in a larger request
 * (「〜を計算して表にしてください」, 「〜の計算方法を教えて」)
 * still does not parse.
 */
function stripCalculationRequestWrapper(core: string): string {
  let stripped = core.replace(
    /^(?:次の計算を(?:してください|して)[。:：]?|計算を(?:してください|して)[。:：]?|計算(?:してください|して|しなさい)[:：]?)\s*/,
    "",
  );
  stripped = stripped.replace(
    /(?:の計算をお願いします|の(?:計算)?結果を教えて(?:ください|下さい)?|を計算(?:してもらえますか|していただけますか|してください|して下さい|して|しなさい)|を解いて(?:ください|下さい)?|の答え(?:は|を教えてください|を教えて)|を教えてください|を求めて(?:ください)?|は答えは何(?:ですか)?|は何(?:ですか)?|[。、]?短く(?:答えて|教えて)ください)$/,
    "",
  );
  return stripped.trim();
}

/**
 * Range guard (external inspection 2026-12-31, kept under exact
 * arithmetic): a result whose magnitude exceeds
 * Number.MAX_SAFE_INTEGER, or a non-yen non-zero result below
 * 1e-6 (which the 6-decimal 約 display would round to
 * 約0.000000), is not answered deterministically; it keeps its
 * existing (model) route. Exactly MAX_SAFE_INTEGER and exactly
 * 1e-6 remain answerable, as does an exact zero — so
 * 9007199254740993−2 = 9007199254740991 answers exactly, with the
 * operand stated digit for digit.
 *
 * A yen result is the exception at the small end (external
 * re-inspection 2026-12-31, ChatGPT 8.3 P1): a non-zero magnitude
 * below 0.01円 (1銭) — even below 1e-6 — is answered here at its
 * exact value (formatSubSenYen) instead of being refused into
 * the model route, where 1円の0.001% could come back as 約0円.
 * The deterministic branch is the final answer; no model and no
 * search run for it.
 */
const MAX_RESULT_MAGNITUDE = rationalFromInteger(BigInt(Number.MAX_SAFE_INTEGER));
const MIN_RESULT_MAGNITUDE: ExactRational = { numerator: 1n, denominator: 1_000_000n };

function isExactlyStatableResult(question: OriginDeterministicCalculationQuestion): boolean {
  if (question.kind === "division-by-zero") return true;
  const result = "resultYen" in question ? question.resultYen : question.resultValue;
  if (!absAtMost(result, MAX_RESULT_MAGNITUDE)) return false;
  const yenDenominated = "resultYen" in question
    || ("unitSurface" in question && question.unitSurface === "円");
  if (!isZeroRational(result) && !absAtLeast(result, MIN_RESULT_MAGNITUDE)) {
    return yenDenominated;
  }
  return true;
}

/**
 * Date / idiom look-alikes asked as a general question are not a
 * calculation (external inspection 2026-12-31, Claude):
 * 「9/11は何ですか」「24/7は何ですか」「1-1は何ですか」 were
 * stripped of their は何ですか tail and answered as division /
 * subtraction (約0.818182, 約3.428571, 0), swallowing a question
 * about a date or an idiom into arithmetic. A slash/hyphen pair
 * that reads as a date (month 1–12, day 1–31) or as the 24/7
 * idiom, followed by a general ask （とは/って/は + 何・どういう
 * 意味・何の日・について…), keeps its existing (model/search)
 * route. An explicit calculation request （を計算してください,
 * を解いてください), a quantity ask （はいくつですか), or a bare
 * expression still calculates: the guard fires only on the
 * general-question tail.
 */
function isDateOrIdiomGeneralQuestion(core: string): boolean {
  const match = core.match(
    /^(\d{1,2})\s*([/-])\s*(\d{1,2})\s*(?:とは|って|は|について)(?:何の日|何日|何|なに|なん|どういう意味|どんな日|意味|日付|記念日|事件)?(?:ですか|です|でしょう|かな|の|こと)?(?:を)?(?:教えて(?:ください|下さい)?)?$/,
  );
  if (!match) return false;
  const first = Number(match[1]);
  const second = Number(match[3]);
  if (match[2] === "/" && first === 24 && second === 7) return true;
  return first >= 1 && first <= 12 && second >= 1 && second <= 31;
}

export function parseOriginDeterministicCalculationQuestion(
  message: string,
): OriginDeterministicCalculationQuestion | null {
  const rawCore = questionCore(message ?? "");
  if (isDateOrIdiomGeneralQuestion(rawCore)) return null;
  const core = stripCalculationRequestWrapper(rawCore);
  if (!core || !/\d/.test(core)) return null;
  const parsed =
    parseTaxConstructions(core)
    ?? parsePercentConstructions(core)
    ?? parseArithmetic(core)
    ?? parseUnitConversion(core);
  return parsed && isExactlyStatableResult(parsed) ? parsed : null;
}

/**
 * The deterministic answer: the result first, with the computed
 * construction stated in the same sentence — the form the grounded
 * calculation fallback established. Tax results are whole yen;
 * when the rounding bites, the answer says so (round-9 measure 3
 * §2.2: a rounded answer names its rounding).
 */
export function buildOriginDeterministicCalculationAnswer(
  question: OriginDeterministicCalculationQuestion,
): string {
  switch (question.kind) {
    case "tax-included":
    case "tax-excluded":
    case "tax-amount": {
      // A non-zero tax result below 1円 bypasses whole-yen
      // rounding, which would state 0円 for a non-zero amount
      // (sub-銭 included); the exact value is the final answer
      // instead. An exact zero still states plain 0円.
      if (!isZeroRational(question.resultYen) && !absAtLeast(question.resultYen, rationalFromInteger(1n))) {
        return `${question.leadSurface}は、${formatSubYenTax(question.resultYen)}です。`;
      }
      const roundingNote = question.rounded ? "（円未満は四捨五入しました）" : "";
      return `${question.leadSurface}は、${formatYen(roundYen(question.resultYen).result)}です${roundingNote}。`;
    }
    case "percent-of":
    case "percent-off": {
      // Percent-of/off yen results are stated at the 銭 grain;
      // formatYen marks 約 itself when that grain rounds the
      // exact value.
      return `${question.leadSurface}は、${formatYen(question.resultYen)}です。`;
    }
    case "percent-of-unit":
      if (question.unitSurface === "円" && isSubSenYen(question.resultValue)) {
        return `${question.leadSurface}は、${formatSubSenYen(question.resultValue)}です。`;
      }
      return `${question.leadSurface}は、${formatResult(question.resultValue)}${question.unitSurface}です。`;
    case "arithmetic":
      if (question.unitSurface === "円" && isSubSenYen(question.resultValue)) {
        return `${question.expressionSurface} = ${formatSubSenYen(question.resultValue)}です。`;
      }
      return `${question.expressionSurface} = ${formatResult(question.resultValue)}${question.unitSurface}です。`;
    case "unit-conversion":
      return `${question.leadSurface}は、${formatResult(question.resultValue)}${question.unitSurface}です。`;
    case "temperature-conversion":
      return `${question.leadSurface}は、${question.resultPrefix}${formatResult(question.resultValue)}${question.unitSurface}です。`;
    case "division-by-zero":
      return "0で割ることはできないため、計算できません。";
  }
}

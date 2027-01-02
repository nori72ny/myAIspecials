/**
 * Deterministic finance / probability answers — Numeric Analysis
 * Engine Phase 1, Wave 2 (F-01..F-06, P-01..P-05).
 *
 * Design source of truth:
 *   ~/workspace/origin-fix/NUMERIC_PHASE1_DETAIL_DESIGN_2026-11-29.md §3
 *   ~/workspace/origin-fix/NUMERIC_ANALYSIS_ENGINE_DESIGN_2026-11-29.md
 *
 * Same discipline as Wave 1 (originDeterministicNumericAnswer.ts):
 * - Whole-question matching only. A shape fires solely when every
 *   input is inside the question; anything else returns null and the
 *   legacy routes answer as before.
 * - All arithmetic goes through originNumericPrimitives (each result
 *   is self-checked there); this module never computes inline.
 * - Calculation conditions are stated in the answer (annual
 *   compounding, no bonus payments, independence where assumed) —
 *   design §6 item 4: a fixed definition is always named, never
 *   silently assumed.
 * - Bayes shapes fire only when prevalence, sensitivity AND the
 *   false-positive rate are all stated (P-02); independent-trial
 *   shapes fire only when independence is stated in the question,
 *   or is definitional for the apparatus (dice, coins, draws with
 *   replacement) — P-04.
 *
 * The classical-probability shapes in N4 (dice / coins / balls /
 * cards) are enumerated counting instances of the P-01/P-04/P-05
 * families and are implemented as such below.
 */

import {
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
  numericIndependentAtLeastOne,
  numericIndependentPair,
  numericLoanPayment,
  numericMonthlyAnnuityFutureValue,
  numericPermutation,
  numericSimpleFutureValue,
  numericTwoDiceSum,
  type NumericPrimitiveOutcome,
} from "./originNumericPrimitives.js";

export type OriginFinanceProbabilityPatternId =
  | "F-01-fv" | "F-01-pv" | "F-01-simple" | "F-01-diff"
  | "F-02-fv" | "F-02-monthly-fv" | "F-02-pv" | "F-03" | "F-04" | "F-05-qty" | "F-05-margin"
  | "F-06-gross" | "F-06-from-margin"
  | "P-01" | "P-02" | "P-02-negative" | "P-03-ev" | "P-03-ev2" | "P-03-ev-sd" | "P-03-dice-ev"
  | "P-04-all" | "P-04-at-least-one" | "P-04-pair" | "P-04-exclusive"
  | "P-05-combination" | "P-05-permutation"
  | "PC-die-parity" | "PC-dice-both" | "PC-dice-sum" | "PC-coin-exactly"
  | "PC-ball-single" | "PC-ball-sequence" | "PC-card-face" | "PC-lottery-replace";

export interface OriginDeterministicFinanceProbabilityQuestion {
  patternId: OriginFinanceProbabilityPatternId;
  language: "ja";
  /** Pattern-specific operands, already validated as finite numbers. */
  operands: Record<string, number>;
  /** Extra display nouns for the Bayes family. */
  nouns?: { target: string; healthy: string; unit: string };
}

/* ------------------------------------------------------------------ */
/* Shared helpers (kept local; Wave 1 helpers stay module-private)     */
/* ------------------------------------------------------------------ */

const TRAILING_PUNCTUATION: ReadonlySet<string> = new Set(["。", ".", "？", "?", "！", "!"]);

function questionCore(message: string): string {
  const normalized = message.normalize("NFKC").replace(/\s+/g, " ").trim();
  let core = normalized;
  while (core.length > 0 && TRAILING_PUNCTUATION.has(core.charAt(core.length - 1))) {
    core = core.slice(0, -1);
  }
  return core;
}

function formatYen(value: number): string {
  return `${Math.round(value).toLocaleString("en-US")}円`;
}

/** Computed yen result: 「約」 only when whole-yen rounding bites.
 *  Same contract as originDeterministicNumericAnswer.formatYenResult.
 *  Sites that already print 約 (F-02-monthly-fv, F-02-pv, F-03) and
 *  input echoes (principal, formula operands) keep plain formatYen. */
function formatYenResult(value: number): string {
  const tolerance = Math.max(1e-6, Math.abs(value) * Number.EPSILON * 8);
  const rounded = Math.abs(value - Math.round(value)) > tolerance;
  return `${rounded ? "約" : ""}${formatYen(value)}`;
}

function formatCount(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Percent with up to 1 decimal; returns the text and whether rounding occurred. */
function formatPercent(value: number): { text: string; rounded: boolean } {
  const rounded1 = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded1) ? `${rounded1}%` : `${rounded1.toFixed(1)}%`;
  return { text, rounded: Math.abs(rounded1 - value) > 1e-9 };
}

function formatPercent2(value: number): string {
  return `${(Math.round(value * 100) / 100).toFixed(2)}%`;
}

/** Percent with up to 4 decimals, trailing zeros trimmed. Used where
 *  1-decimal display would erase the answer's substance: a negative
 *  predictive value of 99.8938% must not collapse to 99.9% (its
 *  complement, the residual risk, is the point), and an exclusive
 *  pair summing to 66.66% must not read as 66.7% without 約. */
function formatPercentPrecise(value: number): { text: string; rounded: boolean } {
  const rounded4 = Math.round(value * 10000) / 10000;
  const text = `${rounded4.toLocaleString("en-US", { maximumFractionDigits: 4 })}%`;
  return { text, rounded: Math.abs(rounded4 - value) > 1e-9 };
}

/** Theoretical (non-integer) break-even quantity with up to 6
 *  decimals; 約 only when that display itself rounds. */
function formatQuantityTheory(value: number): { text: string; rounded: boolean } {
  const rounded6 = Math.round(value * 1000000) / 1000000;
  const text = rounded6.toLocaleString("en-US", { maximumFractionDigits: 6 });
  return { text, rounded: Math.abs(rounded6 - value) > 1e-9 };
}

const NUM = "(\\d+(?:\\.\\d+)?)";
const AMOUNT = "([^、]+?)円";

const KANJI_DIGIT: Readonly<Record<string, number>> = {
  "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
};

/**
 * Amount tokens in every written form the finance shapes accept:
 * plain digits, digit+magnitude (50万), full kanji (三千), and the
 * mixed journalistic forms (133万1千 / 110万2千5百).
 */
export function parseAmountToken(token: string): number | null {
  const s = token.replace(/,/g, "").trim();
  if (s === "") return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const value = Number(s);
    // Same boundary as the numeric module (B21/B24): sub-yen or
    // beyond-safe-integer yen amounts abstain, never digit-loss.
    return Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : null;
  }
  const tokens = s.match(/\d+|[一二三四五六七八九]|十|百|千|万|億/g);
  if (!tokens || tokens.join("") !== s) return null;
  let total = 0;
  let section = 0;
  let current: number | null = null;
  let saw = false;
  for (const t of tokens) {
    if (/^\d+$/.test(t)) { current = Number(t); saw = true; continue; }
    if (t in KANJI_DIGIT) { current = KANJI_DIGIT[t]; saw = true; continue; }
    if (t === "十" || t === "百" || t === "千") {
      const unit = t === "十" ? 10 : t === "百" ? 100 : 1000;
      section += (current ?? 1) * unit;
      current = null;
      saw = true;
      continue;
    }
    const magnitude = t === "万" ? 10000 : 100000000;
    total += (section + (current ?? 0) || 1) * magnitude;
    section = 0;
    current = null;
    saw = true;
  }
  total += section + (current ?? 0);
  return saw && Number.isFinite(total) && Math.abs(total) <= Number.MAX_SAFE_INTEGER ? total : null;
}

function outcome<T>(r: NumericPrimitiveOutcome<T>): T | null {
  return r.ok ? r.value : null;
}

function make(
  patternId: OriginFinanceProbabilityPatternId,
  operands: Record<string, number>,
  nouns?: OriginDeterministicFinanceProbabilityQuestion["nouns"],
): OriginDeterministicFinanceProbabilityQuestion | null {
  if (Object.values(operands).some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  return { patternId, language: "ja", operands, nouns };
}

/* ------------------------------------------------------------------ */
/* Finance shapes                                                      */
/* ------------------------------------------------------------------ */

function parseFinance(core: string): OriginDeterministicFinanceProbabilityQuestion | null {
  let m: RegExpMatchArray | null;

  // 年利 wording (probes C11/C34): 「1000000円を年利3%の複利で5年
  // 運用するといくらになりますか」. The 複利/単利 marker stays
  // mandatory — a bare 年利 shape does not say which, and abstains.
  if ((m = core.match(new RegExp(`^${AMOUNT}を年(?:率|利)${NUM}%の複利で(\\d+)年運用すると、?いくらになりますか$`)))) {
    const principal = parseAmountToken(m[1]);
    if (principal !== null
      && numericCompoundFutureValue(principal, Number(m[2]), Number(m[3])).ok) {
      return make("F-01-fv", { principal, rate: Number(m[2]), years: Number(m[3]) });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^${AMOUNT}を年(?:率|利)${NUM}%の単利で(\\d+)年運用すると、?いくらになりますか$`)))) {
    const principal = parseAmountToken(m[1]);
    if (principal !== null
      && numericSimpleFutureValue(principal, Number(m[2]), Number(m[3])).ok) {
      return make("F-01-simple", { principal, rate: Number(m[2]), years: Number(m[3]) });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^年率${NUM}%で割り引くと、(\\d+)年後の${AMOUNT}の現在価値はいくらですか$`)))) {
    const future = parseAmountToken(m[3]);
    if (future !== null) return make("F-01-pv", { future, rate: Number(m[1]), years: Number(m[2]) });
  }
  if ((m = core.match(new RegExp(`^${AMOUNT}を年率${NUM}%で(\\d+)年運用するとき、複利と単利ではいくら差が出ますか$`)))) {
    const principal = parseAmountToken(m[1]);
    if (principal !== null) return make("F-01-diff", { principal, rate: Number(m[2]), years: Number(m[3]) });
  }
  if ((m = core.match(new RegExp(`^毎年末に${AMOUNT}ずつ、年率${NUM}%で(\\d+)回積み立てると、(\\d+)回目の積立直後の合計はいくらですか$`)))) {
    const payment = parseAmountToken(m[1]);
    if (payment !== null && m[3] === m[4]) return make("F-02-fv", { payment, rate: Number(m[2]), periods: Number(m[3]) });
  }
  if ((m = core.match(new RegExp(`^毎年末に${AMOUNT}を(\\d+)年間受け取る権利は、年率${NUM}%で割り引くと現在価値はいくらですか$`)))) {
    const payment = parseAmountToken(m[1]);
    if (payment !== null) return make("F-02-pv", { payment, rate: Number(m[3]), periods: Number(m[2]) });
  }
  // Monthly deposits at a stated monthly rate (production probe F2):
  // 「毎月末に30000円を積み立て、年利2.4%(月利0.2%)で3年間(36回)
  // 複利運用すると、最終積立額はいくらですか」. The annual and
  // monthly rates must agree (年利÷12=月利) and the count must match
  // the years — otherwise which rate governs is ambiguous and the
  // shape does not fire. A monthly-deposit shape stating ONLY an
  // annual rate likewise does not fire (monthly vs annual
  // compounding is unstated).
  if ((m = core.match(new RegExp(`^毎月末に${AMOUNT}を積み立て、年利${NUM}%\\(月利${NUM}%\\)で(\\d+)年間\\((\\d+)回\\)複利運用すると、最終積立額はいくらですか$`)))) {
    const payment = parseAmountToken(m[1]);
    const annualRate = Number(m[2]);
    const monthlyRate = Number(m[3]);
    const years = Number(m[4]);
    const months = Number(m[5]);
    if (payment !== null && payment > 0 && months === years * 12
      && Math.abs(annualRate / 12 - monthlyRate) <= 1e-9) {
      return make("F-02-monthly-fv", { payment, monthlyRate, months });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^毎月末に${AMOUNT}を積み立て、月利${NUM}%で(\\d+)回複利運用すると、最終積立額はいくらですか$`)))) {
    const payment = parseAmountToken(m[1]);
    if (payment !== null && payment > 0) {
      return make("F-02-monthly-fv", { payment, monthlyRate: Number(m[2]), months: Number(m[3]) });
    }
    return null;
  }
  // Loan in 毎月均等返済 wording (production probe F3):
  // 「3000000円を年利1.8%で借り、5年間(60回)毎月均等返済するとき、
  // 毎月の返済額と総返済額はいくらですか」. Equal monthly payments
  // are 元利均等 by definition; the builder states that condition
  // (and ボーナス払いなし). 元金均等 wording never matches here.
  if ((m = core.match(new RegExp(`^${AMOUNT}を年利${NUM}%で借り、(\\d+)年間\\((\\d+)回\\)毎月均等返済するとき、毎月の返済額と総返済額はいくらですか$`)))) {
    const principal = parseAmountToken(m[1]);
    const years = Number(m[3]);
    const months = Number(m[4]);
    if (principal !== null && principal > 0 && months === years * 12) {
      return make("F-03", { principal, rate: Number(m[2]), months });
    }
    return null;
  }
  const loanTail = "、元利均等で借りると、?";
  if ((m = core.match(new RegExp(`^${AMOUNT}を年率${NUM}%[、で](\\d+)年\\((\\d+)回\\)${loanTail}毎月の返済額と利息の総額はおよそいくらですか$`)))
    || (m = core.match(new RegExp(`^${AMOUNT}を年率${NUM}%[、で](\\d+)年\\((\\d+)回\\)${loanTail}毎月の返済額はおよそいくらですか$`)))
    || (m = core.match(new RegExp(`^${AMOUNT}を年率${NUM}%[、で](\\d+)年\\((\\d+)回\\)${loanTail}毎月の返済額はいくらですか$`)))) {
    const principal = parseAmountToken(m[1]);
    const years = Number(m[3]);
    const months = Number(m[4]);
    if (principal !== null && months === years * 12) {
      return make("F-03", { principal, rate: Number(m[2]), months });
    }
  }
  if ((m = core.match(new RegExp(`^月率${NUM}%の実質年率は$`)))) {
    return make("F-04", { periodicRate: Number(m[1]), periodsPerYear: 12 });
  }
  if ((m = core.match(new RegExp(`^年率${NUM}%を年(\\d+)回の複利で運用すると、実質年率は$`)))) {
    const periods = Number(m[2]);
    if (periods >= 1) return make("F-04", { periodicRate: Number(m[1]) / periods, periodsPerYear: periods });
  }
  if ((m = core.match(new RegExp(`^固定費${AMOUNT}、販売価格${AMOUNT}、1個あたり変動費${AMOUNT}の損益分岐点の販売数量と売上高は$`)))
    || (m = core.match(new RegExp(`^固定費${AMOUNT}、販売価格${AMOUNT}、1個あたり変動費${AMOUNT}の損益分岐点は$`)))) {
    const fixed = parseAmountToken(m[1]);
    const price = parseAmountToken(m[2]);
    const variable = parseAmountToken(m[3]);
    if (fixed !== null && price !== null && variable !== null) {
      return make("F-05-qty", { fixed, price, variable });
    }
  }
  // 単価/変動費 wording (probe C12): 「固定費1200000円、単価5000円、
  // 変動費3000円の損益分岐点は何個ですか」. 変動費 is read as the
  // per-unit cost paired with 単価, and the builder states
  // 1個あたり変動費 so the condition is visible in the answer.
  if ((m = core.match(new RegExp(`^固定費${AMOUNT}、単価${AMOUNT}、変動費${AMOUNT}の損益分岐点は何個ですか$`)))) {
    const fixed = parseAmountToken(m[1]);
    const price = parseAmountToken(m[2]);
    const variable = parseAmountToken(m[3]);
    if (fixed !== null && price !== null && variable !== null) {
      return make("F-05-qty", { fixed, price, variable });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^固定費${AMOUNT}、粗利率${NUM}%の事業の損益分岐点売上高は$`)))) {
    const fixed = parseAmountToken(m[1]);
    if (fixed !== null) return make("F-05-margin", { fixed, marginRate: Number(m[2]) });
  }
  if ((m = core.match(new RegExp(`^売上${AMOUNT}、原価${AMOUNT}の粗利と粗利率(?:、原価率は|はいくらですか)$`)))) {
    const sales = parseAmountToken(m[1]);
    const cost = parseAmountToken(m[2]);
    if (sales !== null && cost !== null && numericGrossProfit(sales, cost).ok) {
      return make("F-06-gross", { sales, cost });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^売上が${AMOUNT}で粗利率が${NUM}%のとき、粗利と原価はいくらですか$`)))) {
    const sales = parseAmountToken(m[1]);
    if (sales !== null) return make("F-06-from-margin", { sales, marginRate: Number(m[2]) });
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Probability shapes                                                  */
/* ------------------------------------------------------------------ */

function parseProbability(core: string): OriginDeterministicFinanceProbabilityQuestion | null {
  let m: RegExpMatchArray | null;

  if ((m = core.match(/^全体(\d+)人中、Aに当てはまる人は(\d+)人、そのうちBにも当てはまる人は(\d+)人でした。Aの人がBでもある確率は$/))) {
    return make("P-01", { total: Number(m[1]), base: Number(m[2]), both: Number(m[3]) });
  }
  // Counts wording (probe C14): 「全体1000人のうち、Aである人が
  // 200人、AかつBである人が50人のとき、Aである人がBである確率
  // はいくらですか」. Inconsistent counts (both > base, or base >
  // total) do not fire; the primitive re-checks both <= base.
  if ((m = core.match(/^全体(\d+)人のうち、Aである人が(\d+)人、AかつBである人が(\d+)人のとき、Aである人がBである確率はいくらですか$/))) {
    const total = Number(m[1]);
    const base = Number(m[2]);
    const both = Number(m[3]);
    if (base >= 1 && both <= base && base <= total
      && numericConditionalProbability(base, both).ok) {
      return make("P-01", { total, base, both });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^有病率${NUM}%、感度${NUM}%、偽陽性率${NUM}%の検査で陽性でした。本当に病気である確率は$`)))) {
    return make("P-02", { prevalence: Number(m[1]), sensitivity: Number(m[2]), falsePositive: Number(m[3]) },
      { target: "病気", healthy: "健康", unit: "人" });
  }
  if ((m = core.match(new RegExp(`^不良率${NUM}%、感度${NUM}%、特異度${NUM}%\\(偽陽性率${NUM}%\\)の検査で「不良」と判定されました。本当に不良である確率は$`)))) {
    return make("P-02", { prevalence: Number(m[1]), sensitivity: Number(m[2]), falsePositive: Number(m[4]) },
      { target: "不良", healthy: "正常", unit: "個" });
  }
  if ((m = core.match(new RegExp(`^迷惑メールの割合が${NUM}%、感度${NUM}%、偽陽性率${NUM}%のフィルタで「迷惑」と判定されました。本当に迷惑メールである確率は$`)))) {
    return make("P-02", { prevalence: Number(m[1]), sensitivity: Number(m[2]), falsePositive: Number(m[3]) },
      { target: "迷惑メール", healthy: "通常のメール", unit: "通" });
  }
  // Bayes with 特異度 (specificity) stated instead of the
  // false-positive rate (production probe P1): 「ある病気の有病率が
  // 1%、検査の感度が90%、特異度が95%のとき、検査で陽性になった人
  // が実際に病気である確率を求めてください」. 偽陽性率=100−特異度
  // by definition; the builder always carries the natural-frequency
  // breakdown. Out-of-range inputs do not fire.
  if ((m = core.match(new RegExp(`^ある病気の有病率が${NUM}%、検査の感度が${NUM}%、特異度が${NUM}%のとき、検査で陽性になった人が実際に病気である確率を求めてください$`)))
    || (m = core.match(new RegExp(`^有病率${NUM}%、感度${NUM}%、特異度${NUM}%の検査で陽性でした。本当に病気である確率は$`)))) {
    const prevalence = Number(m[1]);
    const sensitivity = Number(m[2]);
    const specificity = Number(m[3]);
    if ([prevalence, sensitivity, specificity].every((p) => p >= 0 && p <= 100)
      && numericBayesPosterior(prevalence, sensitivity, 100 - specificity).ok) {
      return make("P-02", { prevalence, sensitivity, falsePositive: 100 - specificity },
        { target: "病気", healthy: "健康", unit: "人" });
    }
    return null;
  }
  // Negative predictive value (probe C31, external re-inspection
  // 2027-01-02: computable, abstention was excessive): 「有病率1%、
  // 感度90%、特異度95%の検査で陰性でした。本当に病気でない確率
  // はいくらですか」. All three inputs must be stated; the swapped
  // Bayes call in the builder reuses numericBayesPosterior with
  // 健康 as the target (prior 100−有病率, P(陰性|健康)=特異度,
  // P(陰性|病気)=100−感度). A zero denominator (e.g. 有病率100%・
  // 感度100%, where 陰性 never occurs) fails the primitive check
  // here and does not fire.
  if ((m = core.match(new RegExp(`^有病率${NUM}%、感度${NUM}%、特異度${NUM}%の検査で陰性でした。本当に病気でない確率(?:はいくらですか|は)$`)))
    || (m = core.match(new RegExp(`^ある病気の有病率が${NUM}%、検査の感度が${NUM}%、特異度が${NUM}%のとき、検査で陰性になった人が実際に病気でない確率を求めてください$`)))) {
    const prevalence = Number(m[1]);
    const sensitivity = Number(m[2]);
    const specificity = Number(m[3]);
    if ([prevalence, sensitivity, specificity].every((p) => p >= 0 && p <= 100)
      && numericBayesPosterior(100 - prevalence, specificity, 100 - sensitivity).ok) {
      return make("P-02-negative", { prevalence, sensitivity, specificity });
    }
    return null;
  }
  // Expected value over three stated outcomes (production probes
  // P2/P2b), in both orders. The probabilities must sum to 100 —
  // checked through the primitive itself, so a shape whose outcomes
  // do not exhaust the possibilities does not fire.
  if ((m = core.match(new RegExp(`^くじで${NUM}%の確率で${AMOUNT}、${NUM}%の確率で${AMOUNT}、${NUM}%の確率で${AMOUNT}がもらえるとき、期待値はいくらですか$`)))
    || (m = core.match(new RegExp(`^期待値を求めてください。${NUM}%の確率で${AMOUNT}、${NUM}%の確率で${AMOUNT}、${NUM}%の確率で${AMOUNT}です$`)))) {
    const v1 = parseAmountToken(m[2]);
    const v2 = parseAmountToken(m[4]);
    const v3 = parseAmountToken(m[6]);
    if (v1 !== null && v2 !== null && v3 !== null) {
      const operands = { p1: Number(m[1]), v1, p2: Number(m[3]), v2, p3: Number(m[5]), v3 };
      const check = numericExpectedValue([
        { probabilityPercent: operands.p1, value: v1 },
        { probabilityPercent: operands.p2, value: v2 },
        { probabilityPercent: operands.p3, value: v3 },
      ]);
      if (check.ok) return make("P-03-ev", operands);
    }
    return null;
  }
  // Two-outcome expected value, signed amounts allowed (probe B08):
  // 「50%の確率で10000円、50%の確率で-4000円のとき、期待値はいく
  // らですか」. A negative outcome is a stated loss, fully determined;
  // each probability must be within 0..100 and they must sum to 100
  // (primitive-checked), otherwise the shape does not fire.
  if ((m = core.match(new RegExp(`^${NUM}%の確率で(-?\\d+)円、${NUM}%の確率で(-?\\d+)円のとき、期待値はいくらですか$`)))) {
    const p1 = Number(m[1]);
    const v1 = Number(m[2]);
    const p2 = Number(m[3]);
    const v2 = Number(m[4]);
    const inRange = [p1, p2].every((p) => p >= 0 && p <= 100)
      && [v1, v2].every((v) => Math.abs(v) <= Number.MAX_SAFE_INTEGER);
    if (inRange && numericExpectedValue([
      { probabilityPercent: p1, value: v1 },
      { probabilityPercent: p2, value: v2 },
    ]).ok) {
      return make("P-03-ev2", { p1, v1, p2, v2 });
    }
    return null;
  }
  // Two distinct independent events (production probe P3):
  // 「独立な事象Aが起こる確率が40%、独立な事象Bが起こる確率が30%
  // のとき、両方起こる確率と、少なくとも一方が起こる確率を求めて
  // ください」. Independence must be stated for both events; the
  // same question without it (probe X2 family) does not fire.
  if ((m = core.match(new RegExp(`^独立な事象Aが起こる確率が${NUM}%、独立な事象Bが起こる確率が${NUM}%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください$`)))
    || (m = core.match(new RegExp(`^事象Aと事象Bは独立で、Aが起こる確率が${NUM}%、Bが起こる確率が${NUM}%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください$`)))) {
    const pA = Number(m[1]);
    const pB = Number(m[2]);
    if (numericIndependentPair(pA, pB).ok) return make("P-04-pair", { pA, pB });
    return null;
  }
  // Mutually exclusive pair (probe B34, external re-inspection
  // 2027-01-02: computable, abstention was excessive): 「互いに排反
  // な事象Aが起こる確率が40%、事象Bが起こる確率が30%のとき、両方
  // 起こる確率と、少なくとも一方が起こる確率を求めてください」.
  // Exclusivity must be stated (without it, B33, neither number is
  // determined). Probabilities summing over 100% contradict
  // exclusivity and do not fire.
  if ((m = core.match(new RegExp(`^互いに排反な事象Aが起こる確率が${NUM}%、事象Bが起こる確率が${NUM}%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください$`)))
    || (m = core.match(new RegExp(`^事象Aと事象Bは互いに排反で、Aが起こる確率が${NUM}%、Bが起こる確率が${NUM}%のとき、両方起こる確率と、少なくとも一方が起こる確率を求めてください$`)))) {
    const pA = Number(m[1]);
    const pB = Number(m[2]);
    if ([pA, pB].every((p) => p >= 0 && p <= 100) && pA + pB <= 100
      && numericConditionalProbability(100, pA + pB).ok) {
      return make("P-04-exclusive", { pA, pB });
    }
    return null;
  }
  if ((m = core.match(new RegExp(`^${NUM}%の確率で${AMOUNT}、${NUM}%の確率で${AMOUNT}、残り${NUM}%は0円がもらえるくじの期待値は$`)))) {
    const v1 = parseAmountToken(m[2]);
    const v2 = parseAmountToken(m[4]);
    if (v1 !== null && v2 !== null) {
      return make("P-03-ev", { p1: Number(m[1]), v1, p2: Number(m[3]), v2, p3: Number(m[5]), v3: 0 });
    }
  }
  if ((m = core.match(new RegExp(`^確率${NUM}%で${AMOUNT}、確率${NUM}%で${AMOUNT}のくじの期待値と標準偏差は$`)))) {
    const v1 = parseAmountToken(m[2]);
    const v2 = parseAmountToken(m[4]);
    if (v1 !== null && v2 !== null) {
      return make("P-03-ev-sd", { p1: Number(m[1]), v1, p2: Number(m[3]), v2 });
    }
  }
  if ((m = core.match(/^サイコロの出目×(\d+)円がもらえるゲームの期待値は$/))) {
    return make("P-03-dice-ev", { unitYen: Number(m[1]) });
  }
  if ((m = core.match(new RegExp(`^各日とも独立に、雨の確率が${NUM}%の日が(\\d+)日続きます。(\\d+)日とも雨である確率は$`)))) {
    if (m[2] === m[3]) return make("P-04-all", { probability: Number(m[1]), trials: Number(m[2]) });
  }
  if ((m = core.match(new RegExp(`^各回独立に、成功率${NUM}%の試行を(\\d+)回行います。少なくとも1回成功する確率は$`)))) {
    return make("P-04-at-least-one", { probability: Number(m[1]), trials: Number(m[2]) });
  }
  if ((m = core.match(new RegExp(`^確率${NUM}%のことが(\\d+)回とも起こる確率は\\(各回は独立\\)$`)))) {
    return make("P-04-all", { probability: Number(m[1]), trials: Number(m[2]) });
  }
  if ((m = core.match(/^(\d+)人から(\d+)人の代表を選ぶ組合せは何通りですか$/))) {
    return make("P-05-combination", { n: Number(m[1]), r: Number(m[2]) });
  }
  if ((m = core.match(/^(\d+)人から(\d+)人を選ぶ組合せは何通りですか$/))) {
    return make("P-05-combination", { n: Number(m[1]), r: Number(m[2]) });
  }
  if ((m = core.match(/^(\d+)つの異なる品物を並べる順列は何通りですか$/))) {
    return make("P-05-permutation", { n: Number(m[1]), r: Number(m[1]) });
  }
  if ((m = core.match(/^(\d+)個から(\d+)個を並べる順列は何通りですか$/))) {
    return make("P-05-permutation", { n: Number(m[1]), r: Number(m[2]) });
  }
  // Classical counting shapes (enumerated instances of the families).
  if ((m = core.match(/^サイコロを1回振って(偶数|奇数)が出る確率は$/))) {
    return make("PC-die-parity", { favorable: 3, total: 6, parity: m[1] === "偶数" ? 0 : 1 });
  }
  if ((m = core.match(/^サイコロを2回振って、2回とも(\d)が出る確率は$/))) {
    return make("PC-dice-both", { face: Number(m[1]) });
  }
  if ((m = core.match(/^2つのサイコロの目の合計が(\d+)になる確率は$/))) {
    return make("PC-dice-sum", { target: Number(m[1]) });
  }
  if ((m = core.match(/^コインを(\d+)回投げて、表がちょうど(\d+)回出る確率は$/))) {
    return make("PC-coin-exactly", { trials: Number(m[1]), successes: Number(m[2]) });
  }
  if ((m = core.match(/^赤玉(\d+)個、白玉(\d+)個の袋から1個取り出すとき、赤である確率は$/))) {
    return make("PC-ball-single", { red: Number(m[1]), white: Number(m[2]) });
  }
  if ((m = core.match(/^赤玉(\d+)個、白玉(\d+)個の袋から、戻さずに(\d+)個続けて取り出すとき、(\d+)個とも赤である確率は$/))) {
    if (m[3] === m[4]) return make("PC-ball-sequence", { red: Number(m[1]), white: Number(m[2]), draws: Number(m[3]) });
  }
  if (core.match(/^52枚のトランプから1枚引いて絵札\(J・Q・K\)である確率は$/)) {
    return make("PC-card-face", { favorable: 12, total: 52 });
  }
  if ((m = core.match(/^袋に当たりが(\d+)本、はずれが(\d+)本あります。1本引いて当たりである確率と、引いたくじを戻してからもう1本引いてまた当たりである確率は$/))) {
    return make("PC-lottery-replace", { win: Number(m[1]), lose: Number(m[2]) });
  }
  return null;
}

export function parseOriginDeterministicFinanceProbabilityQuestion(
  message: string,
): OriginDeterministicFinanceProbabilityQuestion | null {
  if (typeof message !== "string") return null;
  const core = questionCore(message);
  if (core === "") return null;
  return parseFinance(core) ?? parseProbability(core);
}

/* ------------------------------------------------------------------ */
/* Builders                                                            */
/* ------------------------------------------------------------------ */

function ensureEnding(text: string): string {
  return /[。！？]$/.test(text) ? text : `${text}。`;
}

export function buildOriginDeterministicFinanceProbabilityAnswer(
  question: OriginDeterministicFinanceProbabilityQuestion,
): string {
  const o = question.operands;
  switch (question.patternId) {
    case "F-01-fv": {
      const v = outcome(numericCompoundFutureValue(o.principal, o.rate, o.years));
      if (v === null) return "";
      return ensureEnding(`${formatYen(o.principal)}を年率${o.rate}%の複利で${o.years}年運用すると、${formatYenResult(v)}になります(計算条件:年1回複利)`);
    }
    case "F-01-simple": {
      const v = outcome(numericSimpleFutureValue(o.principal, o.rate, o.years));
      if (v === null) return "";
      return ensureEnding(`${formatYen(o.principal)}を年率${o.rate}%の単利で${o.years}年運用すると、${formatYenResult(v)}になります(単利では利息は元本に対してのみ付きます)`);
    }
    case "F-01-pv": {
      const v = outcome(numericCompoundPresentValue(o.future, o.rate, o.years));
      if (v === null) return "";
      return ensureEnding(`${o.years}年後の${formatYen(o.future)}を年率${o.rate}%で割り引いた現在価値は、${formatYenResult(v)}です(計算条件:年1回複利)`);
    }
    case "F-01-diff": {
      const compound = outcome(numericCompoundFutureValue(o.principal, o.rate, o.years));
      const simple = outcome(numericSimpleFutureValue(o.principal, o.rate, o.years));
      if (compound === null || simple === null) return "";
      return ensureEnding(`複利では${formatYenResult(compound)}、単利では${formatYenResult(simple)}になり、差は${formatYenResult(compound - simple)}です(計算条件:年1回複利)`);
    }
    case "F-02-fv": {
      const v = outcome(numericAnnuityFutureValue(o.payment, o.rate, o.periods));
      if (v === null) return "";
      return ensureEnding(`毎年末に${formatYen(o.payment)}ずつ${o.periods}回積み立てると、${o.periods}回目の積立直後の合計は${formatYenResult(v.total)}です(内訳:積立総額${formatYen(v.contributions)}+利息${formatYenResult(v.interest)}。計算条件:年率${o.rate}%、年1回複利)`);
    }
    case "F-02-monthly-fv": {
      const v = outcome(numericMonthlyAnnuityFutureValue(o.payment, o.monthlyRate, o.months));
      if (v === null) return "";
      return ensureEnding(`最終積立額は約${formatYen(v.total)}です(内訳:積立総額${formatYen(v.contributions)}+利息約${formatYen(v.interest)}。計算条件:毎月末に${formatYen(o.payment)}を${o.months}回積み立てる期末払い、月利${o.monthlyRate}%の複利、税・手数料は含みません)`);
    }
    case "F-02-pv": {
      const v = outcome(numericAnnuityPresentValue(o.payment, o.rate, o.periods));
      if (v === null) return "";
      return ensureEnding(`毎年末に${formatYen(o.payment)}を${o.periods}年間受け取る権利の現在価値は、年率${o.rate}%で割り引くと約${formatYen(v)}です`);
    }
    case "F-03": {
      const v = outcome(numericLoanPayment(o.principal, o.rate, o.months));
      if (v === null) return "";
      // Totals use the UNROUNDED monthly payment (see numericLoanPayment),
      // so displayed-monthly × months can differ from the displayed total
      // (F3 probe: 52,321円×60回=3,139,260円 vs 総返済額3,139,273円, a 13円
      // gap the 2027-01-01 external inspection flagged as unexplained).
      // State the convention and the exact gap instead of leaving the
      // reader to find an apparent inconsistency.
      const roundingGapYen = Math.round(v.totalPayment) - Math.round(v.monthly) * o.months;
      const roundingNote = Number.isInteger(v.monthly)
        ? ""
        : roundingGapYen === 0
          ? "(月額・総額とも円未満を四捨五入して表示。総返済額は丸め前の月額で合計しています)"
          : `(月額・総額とも円未満を四捨五入して表示。総返済額は丸め前の月額×${o.months}回で計算しているため、表示上の月額×${o.months}回とは${Math.abs(roundingGapYen).toLocaleString("en-US")}円${roundingGapYen > 0 ? "多く" : "少なく"}なります)`;
      return ensureEnding(`毎月の返済額は約${formatYen(v.monthly)}、総返済額は約${formatYen(v.totalPayment)}、利息の総額は約${formatYen(v.totalInterest)}です(条件:元利均等、ボーナス払いなし)${roundingNote}`);
    }
    case "F-04": {
      const v = outcome(numericEffectiveAnnualRatePercent(o.periodicRate, o.periodsPerYear));
      if (v === null) return "";
      return ensureEnding(`実質年率は約${formatPercent2(v)}です`);
    }
    case "F-05-qty": {
      const r = numericBreakEvenQuantity(o.fixed, o.price, o.variable);
      if (!r.ok) {
        // price == variable is not 「売るほど赤字が増える」: the loss
        // stays at the fixed cost however many are sold.
        const reason = o.price === o.variable
          ? `販売価格(${formatYen(o.price)})と1個あたり変動費(${formatYen(o.variable)})が等しいため、1個売っても固定費分は回収できません`
          : `販売価格(${formatYen(o.price)})が1個あたり変動費(${formatYen(o.variable)})を下回るため、売るほど赤字が増えます`;
        return ensureEnding(`損益分岐点は存在しません。${reason}`);
      }
      const quantity = r.value.quantity;
      if (Number.isInteger(quantity)) {
        return ensureEnding(`損益分岐点の販売数量は${formatCount(quantity)}個、売上高は${formatYenResult(r.value.sales)}です(計算条件:販売価格${formatYen(o.price)}、1個あたり変動費${formatYen(o.variable)})`);
      }
      // Non-integer break-even (external re-inspection 2027-01-02):
      // the theoretical quantity and the integer quantity actually
      // needed are different numbers and must not be conflated —
      // rounding 625.4個 to 「約625個」 reads as if 625個 sufficed.
      const theory = formatQuantityTheory(quantity);
      const integerQuantity = Math.ceil(quantity);
      return ensureEnding(`損益分岐点の販売数量は理論値で${theory.rounded ? "約" : ""}${theory.text}個、売上高は理論値で${formatYenResult(r.value.sales)}です。整数個で販売する場合は${formatCount(integerQuantity)}個以上で黒字になり、その売上高は${formatYen(integerQuantity * o.price)}です(計算条件:販売価格${formatYen(o.price)}、1個あたり変動費${formatYen(o.variable)})`);
    }
    case "F-05-margin": {
      const v = outcome(numericBreakEvenSalesByMargin(o.fixed, o.marginRate));
      if (v === null) return "";
      return ensureEnding(`損益分岐点売上高は${formatYenResult(v)}です(固定費${formatYen(o.fixed)}÷粗利率${o.marginRate}%)`);
    }
    case "F-06-gross": {
      const v = outcome(numericGrossProfit(o.sales, o.cost));
      if (v === null) return "";
      const margin = formatPercent(v.marginPercent);
      const costRatio = formatPercent(v.costRatioPercent);
      return ensureEnding(`粗利は${formatYenResult(v.profit)}、粗利率は${margin.rounded ? "約" : ""}${margin.text}、原価率は${costRatio.rounded ? "約" : ""}${costRatio.text}です`);
    }
    case "F-06-from-margin": {
      const v = outcome(numericGrossFromMargin(o.sales, o.marginRate));
      if (v === null) return "";
      return ensureEnding(`粗利は${formatYenResult(v.profit)}、原価は${formatYenResult(v.cost)}です`);
    }
    case "P-01": {
      const v = outcome(numericConditionalProbability(o.base, o.both));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`Aの人がBでもある確率は${p.rounded ? "約" : ""}${p.text}です(${formatCount(o.base)}人中${formatCount(o.both)}人)`);
    }
    case "P-02": {
      const v = outcome(numericBayesPosterior(o.prevalence, o.sensitivity, o.falsePositive));
      if (v === null || !question.nouns) return "";
      const b = v.breakdown;
      const p = formatPercent(v.posteriorPercent);
      const scaleLabel = `${b.scale / 10000}万`;
      return ensureEnding(
        `本当に${question.nouns.target}である確率は約${p.text}です。${scaleLabel}${question.nouns.unit}で考えると、${question.nouns.target}の${formatCount(b.targetCount)}${question.nouns.unit}のうち陽性は${formatCount(b.truePositive)}${question.nouns.unit}、${question.nouns.healthy}の${formatCount(b.healthyCount)}${question.nouns.unit}のうち偽陽性は${formatCount(b.falsePositive)}${question.nouns.unit}で、陽性は合計${formatCount(b.totalPositive)}${question.nouns.unit}。そのうち本当に${question.nouns.target}なのは${formatCount(b.truePositive)}${question.nouns.unit}です`,
      );
    }
    case "P-02-negative": {
      // Swapped Bayes: 健康 is the target, 陰性 is the evidence.
      // breakdown.targetCount = 健康な人, truePositive = 健康で陰性,
      // healthyCount = 病気の人, falsePositive = 病気なのに陰性.
      const v = outcome(numericBayesPosterior(100 - o.prevalence, o.specificity, 100 - o.sensitivity));
      if (v === null) return "";
      const b = v.breakdown;
      const p = formatPercentPrecise(v.posteriorPercent);
      const scaleLabel = `${b.scale / 10000}万`;
      return ensureEnding(
        `本当に病気でない確率(陰性的中率)は${p.rounded ? "約" : ""}${p.text}です。${scaleLabel}人で考えると、病気の${formatCount(b.healthyCount)}人のうち陰性は${formatCount(b.falsePositive)}人、健康な${formatCount(b.targetCount)}人のうち陰性は${formatCount(b.truePositive)}人で、陰性は合計${formatCount(b.totalPositive)}人。そのうち本当に病気でないのは${formatCount(b.truePositive)}人です(計算条件:有病率${o.prevalence}%、感度${o.sensitivity}%、特異度${o.specificity}%)`,
      );
    }
    case "P-03-ev": {
      const v = outcome(numericExpectedValue([
        { probabilityPercent: o.p1, value: o.v1 },
        { probabilityPercent: o.p2, value: o.v2 },
        { probabilityPercent: o.p3, value: o.v3 },
      ]));
      if (v === null) return "";
      return ensureEnding(`期待値は${formatYenResult(v.expected)}です(${o.p1}%×${formatYen(o.v1)}+${o.p2}%×${formatYen(o.v2)}+${o.p3}%×${formatYen(o.v3)})`);
    }
    case "P-03-ev2": {
      const v = outcome(numericExpectedValue([
        { probabilityPercent: o.p1, value: o.v1 },
        { probabilityPercent: o.p2, value: o.v2 },
      ]));
      if (v === null) return "";
      return ensureEnding(`期待値は${formatYenResult(v.expected)}です(${o.p1}%×${formatYen(o.v1)}+${o.p2}%×${formatYen(o.v2)})`);
    }
    case "P-03-ev-sd": {
      const v = outcome(numericExpectedValue([
        { probabilityPercent: o.p1, value: o.v1 },
        { probabilityPercent: o.p2, value: o.v2 },
      ]));
      if (v === null) return "";
      return ensureEnding(`期待値は${formatYenResult(v.expected)}、標準偏差は${formatYenResult(v.standardDeviation)}です(分散は${formatCount(v.variance)})`);
    }
    case "P-03-dice-ev": {
      const outcomes = [1, 2, 3, 4, 5, 6].map((face) => ({ probabilityPercent: 100 / 6, value: face * o.unitYen }));
      const v = outcome(numericExpectedValue(outcomes));
      if (v === null) return "";
      return ensureEnding(`期待値は${formatYenResult(v.expected)}です(出目の平均3.5×${formatYen(o.unitYen)})`);
    }
    case "P-04-all": {
      const v = outcome(numericIndependentAll(o.probability, o.trials));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`${o.trials}回とも起こる確率は${p.rounded ? "約" : ""}${p.text}です(各回が独立である前提で計算しています)`);
    }
    case "P-04-at-least-one": {
      const v = outcome(numericIndependentAtLeastOne(o.probability, o.trials));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`少なくとも1回成功する確率は${p.rounded ? "約" : ""}${p.text}です(1回も成功しない確率の余事象。各回が独立である前提で計算しています)`);
    }
    case "P-04-pair": {
      const v = outcome(numericIndependentPair(o.pA, o.pB));
      if (v === null) return "";
      const both = formatPercent(v.bothPercent);
      const either = formatPercent(v.atLeastOnePercent);
      return ensureEnding(`事象Aと事象Bが独立である前提で、両方起こる確率は${both.rounded ? "約" : ""}${both.text}(${o.pA}%×${o.pB}%)、少なくとも一方が起こる確率は${either.rounded ? "約" : ""}${either.text}です(どちらも起こらない確率の余事象)`);
    }
    case "P-04-exclusive": {
      const both = outcome(numericClassicalProbability(0, 100));
      const either = outcome(numericConditionalProbability(100, o.pA + o.pB));
      if (both === null || either === null) return "";
      const eitherSurface = formatPercentPrecise(either);
      return ensureEnding(`事象Aと事象Bが互いに排反である前提で、両方起こる確率は${formatPercentPrecise(both).text}、少なくとも一方が起こる確率は${eitherSurface.rounded ? "約" : ""}${eitherSurface.text}です(${o.pA}%+${o.pB}%。排反な事象では両方は同時に起こりません)`);
    }
    case "P-05-combination": {
      const v = outcome(numericCombination(o.n, o.r));
      if (v === null) return "";
      return ensureEnding(`組合せは${formatCount(v)}通りです(${o.n}C${o.r})`);
    }
    case "P-05-permutation": {
      const v = outcome(numericPermutation(o.n, o.r));
      if (v === null) return "";
      return ensureEnding(`順列は${formatCount(v)}通りです`);
    }
    case "PC-die-parity": {
      const v = outcome(numericClassicalProbability(o.favorable, o.total));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`${o.parity === 0 ? "偶数" : "奇数"}が出る確率は${p.text}です(6面中3面)`);
    }
    case "PC-dice-both": {
      const v = outcome(numericClassicalProbability(1, 36));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`2回とも${o.face}が出る確率は約${p.text}です(36通り中1通り)`);
    }
    case "PC-dice-sum": {
      const v = outcome(numericTwoDiceSum(o.target));
      if (v === null) return "";
      const p = formatPercent(v.percent);
      return ensureEnding(`合計が${o.target}になる確率は${p.rounded ? "約" : ""}${p.text}です(36通り中${v.favorable}通り)`);
    }
    case "PC-coin-exactly": {
      const v = outcome(numericBinomialExactly(o.trials, o.successes, 50));
      const comb = outcome(numericCombination(o.trials, o.successes));
      if (v === null || comb === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`表がちょうど${o.successes}回出る確率は${p.rounded ? "約" : ""}${p.text}です(${Math.pow(2, o.trials)}通り中${formatCount(comb)}通り)`);
    }
    case "PC-ball-single": {
      const total = o.red + o.white;
      const v = outcome(numericClassicalProbability(o.red, total));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`赤である確率は${p.rounded ? "約" : ""}${p.text}です(${formatCount(total)}個中${formatCount(o.red)}個)`);
    }
    case "PC-ball-sequence": {
      const total = o.red + o.white;
      const v = outcome(numericDrawWithoutReplacement(o.red, total, o.draws));
      if (v === null) return "";
      const p = formatPercent(v);
      const fractions: string[] = [];
      for (let k = 0; k < o.draws; k += 1) fractions.push(`${o.red - k}/${total - k}`);
      return ensureEnding(`${o.draws}個とも赤である確率は${p.rounded ? "約" : ""}${p.text}です(${fractions.join("×")})`);
    }
    case "PC-card-face": {
      const v = outcome(numericClassicalProbability(o.favorable, o.total));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`絵札である確率は${p.rounded ? "約" : ""}${p.text}です(52枚中12枚)`);
    }
    case "PC-lottery-replace": {
      const total = o.win + o.lose;
      const v = outcome(numericClassicalProbability(o.win, total));
      if (v === null) return "";
      const p = formatPercent(v);
      return ensureEnding(`どちらも${p.rounded ? "約" : ""}${p.text}です(引いたくじを戻すため、確率は変わりません)`);
    }
    default:
      return "";
  }
}

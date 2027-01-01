/**
 * Deterministic numeric questions — Numeric Analysis Engine Phase 1,
 * Wave 1 (NUMERIC_PHASE1_DETAIL_DESIGN_2026-11-29 §3; coordinator
 * rulings 2026-11-30: new-module split, sequence cap 200, and a
 * standard-deviation question WITHOUT a population/sample marker
 * does NOT fire here — the legacy route answers it while naming
 * the definition it used).
 *
 * A sibling of originDeterministicCalculationAnswer with the same
 * discipline: a WHOLE-QUESTION strict parser over enumerated
 * shapes (arithmetic A-01..A-08, statistics S-01..S-07), a
 * deterministic builder, and all arithmetic delegated to
 * originNumericPrimitives (this module never computes inline; a
 * primitive failure means "do not fire"). Shapes the sibling module
 * already owns (tax-included, percent-of, percent-off, one binary
 * operation, conversions) are NOT duplicated here — the routers try
 * the sibling first and this parser second.
 *
 * A question that merely CONTAINS one of these calculations —
 * extra clauses, a research request, a missing input, an ambiguous
 * definition — does not parse and keeps its existing route.
 */
import {
  numericCagr,
  numericContributionPercent,
  numericDivisionRemainder,
  numericFixedAmountOff,
  numericGeometricMean,
  numericInverseScaleDays,
  numericMean,
  numericMedian,
  numericMixtureConcentrationPercent,
  numericMode,
  numericMovingAverage,
  numericPearsonCorrelation,
  numericPercentAdjust,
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
  type NumericPrimitiveOutcome,
} from "./originNumericPrimitives.js";

export type OriginNumericPatternId =
  | "A-01" | "A-02" | "A-03" | "A-04" | "A-05" | "A-06" | "A-07" | "A-08"
  | "S-01" | "S-02" | "S-03" | "S-04" | "S-05" | "S-06" | "S-07"
  | "division-by-zero";

export interface OriginDeterministicNumericQuestion {
  kind: OriginNumericPatternId;
  language: "ja";
  leadSurface: string;
  resultSurface: string;
  noteSurface?: string;
}

/* ------------------------------------------------------------------ */
/* Shared pieces (mirroring the sibling module's established forms)    */
/* ------------------------------------------------------------------ */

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

function formatNumber(value: number, maxDecimals = 4): string {
  const factor = 10 ** maxDecimals;
  const rounded = Math.round(value * factor) / factor;
  const text = String(rounded === 0 ? 0 : rounded);
  const [integerPart, ...rest] = text.split(".");
  const signed = integerPart.startsWith("-");
  const digits = signed ? integerPart.slice(1) : integerPart;
  const withCommas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${signed ? "-" : ""}${withCommas}${rest.length > 0 ? `.${rest.join(".")}` : ""}`;
}

function formatYen(value: number): string {
  const rounded = Math.round(value);
  return `${formatNumber(rounded, 0)}円`;
}

/**
 * A computed yen result: 「約」 appears only when whole-yen rounding
 * actually bites (999円→879.12円 must not read as an exact 879円;
 * an exact 530,000円 must not gain a spurious 約). The tolerance
 * absorbs float error at large magnitudes without hiding a real
 * sub-yen fraction. Input echoes keep plain formatYen.
 */
function formatYenResult(value: number): string {
  const tolerance = Math.max(1e-6, Math.abs(value) * Number.EPSILON * 8);
  const rounded = Math.abs(value - Math.round(value)) > tolerance;
  return `${rounded ? "約" : ""}${formatYen(value)}`;
}

/** A computed non-yen result: 「約」 when display rounding bites
 *  (1÷3 must not read as an exact 0.333333; B26). */
function formatNumberResult(value: number, maxDecimals: number): string {
  const factor = 10 ** maxDecimals;
  const rounded = Math.round(value * factor) / factor;
  const tolerance = Math.max(1e-12, Math.abs(value) * Number.EPSILON * 8);
  return `${Math.abs(value - rounded) > tolerance ? "約" : ""}${formatNumber(value, maxDecimals)}`;
}

function formatPercent(value: number, maxDecimals = 1): string {
  return `${formatNumber(value, maxDecimals)}%`;
}

function formatSignedPercent(fraction: number): string {
  const pct = fraction * 100;
  const sign = pct > 0 ? "+" : pct < 0 ? "-" : "±";
  return `${sign}${formatNumber(Math.abs(pct), 1)}%`;
}

const NUM = "(\\d+(?:\\.\\d+)?)";
const MAGNITUDE: Readonly<Record<string, number>> = { "億": 100_000_000, "万": 10_000 };

/** A yen amount token with 万/億 magnitudes, e.g. 200万, 1億2000万, 5000. */
const YEN_TOKEN = "(\\d+(?:\\.\\d+)?(?:億|万)?(?:\\d+(?:\\.\\d+)?万)?)";

function parseYenToken(token: string): number | null {
  let total = 0;
  let matched = false;
  for (const segment of token.replace(/\s+/g, "").matchAll(/(\d+(?:\.\d+)?)(億|万)?/g)) {
    matched = true;
    total += Number(segment[1]) * (segment[2] ? (MAGNITUDE[segment[2]] as number) : 1);
  }
  if (!matched || !Number.isFinite(total)) return null;
  // Boundary B21/B24 (2027-01-02): a yen amount beyond the safe
  // integer range cannot be echoed or computed exactly (digit loss
  // in the answer surface), and a sub-yen input (100.5円) has no
  // defined rounding rule — both abstain instead of firing. The
  // tolerance snaps magnitude forms (6.4万円) whose float product
  // lands a hair off the whole yen.
  const whole = Math.round(total);
  if (Math.abs(total - whole) > 1e-6 || Math.abs(whole) > Number.MAX_SAFE_INTEGER) return null;
  return whole;
}

function parseNumberList(text: string): number[] | null {
  const parts = text.split(/[,、]/).map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) return null;
  const values: number[] = [];
  for (const part of parts) {
    if (!/^\d+(?:\.\d+)?$/.test(part)) return null;
    values.push(Number(part));
  }
  return values;
}

/** Kanji numerals for the enumerated kanji shapes (三千円の二割引き). */
const KANJI_DIGIT: Readonly<Record<string, number>> = {
  "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
};
const KANJI_UNIT: Readonly<Record<string, number>> = { "十": 10, "百": 100, "千": 1000 };

function parseKanjiNumber(token: string): number | null {
  if (!/^[一二三四五六七八九十百千万億]+$/.test(token)) return null;
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const ch of token) {
    if (ch in KANJI_DIGIT) {
      digit = KANJI_DIGIT[ch] as number;
    } else if (ch in KANJI_UNIT) {
      section += (digit === 0 ? 1 : digit) * (KANJI_UNIT[ch] as number);
      digit = 0;
    } else if (ch === "万" || ch === "億") {
      total += (section + digit) * (MAGNITUDE[ch] as number);
      section = 0;
      digit = 0;
    } else {
      return null;
    }
  }
  return total + section + digit;
}

function outcome<T>(r: NumericPrimitiveOutcome<T>): T | null {
  return r.ok ? r.value : null;
}

function make(
  kind: OriginNumericPatternId,
  leadSurface: string,
  resultSurface: string,
  noteSurface?: string,
): OriginDeterministicNumericQuestion {
  return { kind, language: "ja", leadSurface, resultSurface, noteSurface };
}

/* ------------------------------------------------------------------ */
/* A-01: a whole-question arithmetic expression                        */
/* ------------------------------------------------------------------ */

type ExprToken =
  | { type: "number"; value: number; yen: boolean }
  | { type: "op"; op: "+" | "-" | "*" | "/" }
  | { type: "open" }
  | { type: "close" };

function tokenizeExpression(text: string): ExprToken[] | null {
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === " ") { i += 1; continue; }
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < text.length && /[0-9.]/.test(text[j] as string)) j += 1;
      const raw = text.slice(i, j);
      if (!/^\d+(?:\.\d+)?$/.test(raw)) return null;
      let yen = false;
      if (text[j] === "円") { yen = true; j += 1; }
      tokens.push({ type: "number", value: Number(raw), yen });
      i = j;
      continue;
    }
    if (ch === "+" || ch === "-") { tokens.push({ type: "op", op: ch }); i += 1; continue; }
    if (ch === "×" || ch === "*") { tokens.push({ type: "op", op: "*" }); i += 1; continue; }
    if (ch === "÷" || ch === "/") { tokens.push({ type: "op", op: "/" }); i += 1; continue; }
    if (ch === "(") { tokens.push({ type: "open" }); i += 1; continue; }
    if (ch === ")") { tokens.push({ type: "close" }); i += 1; continue; }
    return null;
  }
  return tokens;
}

function evaluateTokens(tokens: ExprToken[]): { value: number; yen: boolean } | "division-by-zero" | null {
  let pos = 0;
  let yen = false;
  function parseExpr(): number | null {
    let value = parseTerm();
    if (value === null) return null;
    while (pos < tokens.length) {
      const t = tokens[pos] as ExprToken;
      if (t.type !== "op" || (t.op !== "+" && t.op !== "-")) break;
      pos += 1;
      const rhs = parseTerm();
      if (rhs === null) return null;
      value = t.op === "+" ? value + rhs : value - rhs;
    }
    return value;
  }
  function parseTerm(): number | null {
    let value = parseFactor();
    if (value === null) return null;
    while (pos < tokens.length) {
      const t = tokens[pos] as ExprToken;
      if (t.type !== "op" || (t.op !== "*" && t.op !== "/")) break;
      pos += 1;
      const rhs = parseFactor();
      if (rhs === null) return null;
      if (t.op === "/") {
        if (rhs === 0) throw new Error("division-by-zero");
        value = value / rhs;
      } else {
        value = value * rhs;
      }
    }
    return value;
  }
  function parseFactor(): number | null {
    const t = tokens[pos] as ExprToken | undefined;
    if (!t) return null;
    if (t.type === "op" && t.op === "-") {
      pos += 1;
      const v = parseFactor();
      return v === null ? null : -v;
    }
    if (t.type === "number") {
      pos += 1;
      if (t.yen) yen = true;
      return t.value;
    }
    if (t.type === "open") {
      pos += 1;
      const v = parseExpr();
      if (v === null) return null;
      const close = tokens[pos] as ExprToken | undefined;
      if (!close || close.type !== "close") return null;
      pos += 1;
      return v;
    }
    return null;
  }
  try {
    const value = parseExpr();
    if (value === null || pos !== tokens.length || !Number.isFinite(value)) return null;
    return { value, yen };
  } catch {
    return "division-by-zero";
  }
}

const EXPRESSION_TAILS = ["を計算してください", "はいくらですか", "はいくら", "の答えは", "は"] as const;

function parseExpressionShape(core: string): OriginDeterministicNumericQuestion | null {
  let exprText: string | null = null;
  for (const tail of EXPRESSION_TAILS) {
    if (core.endsWith(tail)) {
      exprText = core.slice(0, core.length - tail.length);
      break;
    }
  }
  if (exprText === null || exprText.length === 0) return null;
  if (!/[+\-×÷*/]/.test(exprText)) return null;
  const tokens = tokenizeExpression(exprText);
  if (!tokens || tokens.filter((t) => t.type === "number").length < 2) return null;
  if (!tokens.some((t) => t.type === "op")) return null;
  const evaluated = evaluateTokens(tokens);
  if (evaluated === "division-by-zero") {
    return make("division-by-zero", "", "");
  }
  if (evaluated === null) return null;
  // Safe-integer boundary (C36 family): an operand or result past
  // MAX_SAFE_INTEGER would print digit-loss digits as if exact.
  if (tokens.some((t) => t.type === "number" && Math.abs(t.value) > Number.MAX_SAFE_INTEGER)
    || Math.abs(evaluated.value) > Number.MAX_SAFE_INTEGER) return null;
  const result = evaluated.yen ? formatYenResult(evaluated.value) : formatNumberResult(evaluated.value, 6);
  // Q17-02: the surface is rebuilt from the parsed tokens, never
  // echoed raw — the asker's unseparated digits (12345×678) made the
  // expression side disagree with the separated result side.
  const surface = tokens.map((token) => {
    if (token.type === "number") return `${formatNumber(token.value, 6)}${token.yen ? "円" : ""}`;
    if (token.type === "op") return token.op === "*" ? "×" : token.op === "/" ? "÷" : token.op;
    return token.type === "open" ? "(" : ")";
  }).join("");
  return make("A-01", surface, result);
}

/* ------------------------------------------------------------------ */
/* A-02: percent chains                                                */
/* ------------------------------------------------------------------ */

function parsePercentChains(core: string): OriginDeterministicNumericQuestion | null {
  // A-02a: 「80000円の15%の、さらに20%はいくらですか」
  const a = core.match(new RegExp(`^${YEN_TOKEN}円の${NUM}%の、?さらに${NUM}%はいくらですか$`));
  if (a) {
    const base = parseYenToken(a[1] as string);
    if (base === null) return null;
    const step1 = outcome(numericPercentOf(base, Number(a[2])));
    if (step1 === null) return null;
    const step2 = outcome(numericPercentOf(step1, Number(a[3])));
    if (step2 === null || Math.abs(step1) > Number.MAX_SAFE_INTEGER || Math.abs(step2) > Number.MAX_SAFE_INTEGER) return null;
    return make(
      "A-02",
      `${formatNumber(base, 6)}円の${a[2]}%の、さらに${a[3]}%`,
      formatYenResult(step2),
      `途中: ${formatNumber(base, 6)}円の${a[2]}%は${formatYenResult(step1)}`,
    );
  }
  // A-02b: 「50000円を10%増やしてから、10%減らすといくらになりますか」
  // and the した後 paraphrase 「64000円を35%増やした後、20%減らすと
  // いくらになりますか」 (production probe A2b, 2026-12-30).
  const b2 = core.match(new RegExp(`^${YEN_TOKEN}円を${NUM}%(増やし|減らし)(てから|た後)、?${NUM}%(増やす|減らす)といくらになりますか$`));
  if (b2) {
    const base = parseYenToken(b2[1] as string);
    if (base === null) return null;
    const step1 = outcome(numericPercentAdjust(base, Number(b2[2]), (b2[3] as string).startsWith("増") ? "increase" : "decrease"));
    if (step1 === null) return null;
    const step2 = outcome(numericPercentAdjust(step1, Number(b2[5]), (b2[6] as string).startsWith("増") ? "increase" : "decrease"));
    if (step2 === null || Math.abs(step1) > Number.MAX_SAFE_INTEGER || Math.abs(step2) > Number.MAX_SAFE_INTEGER) return null;
    // The answer surface is nominalised (〜した金額は、) instead of echoing
    // the question's verb phrase: the old surface produced the ungrammatical
    // 「64,000円を35%増やした後20%減らすは、…」 (dictionary form + は), which
    // the 2027-01-01 external inspection flagged. The てから/た後 connector
    // is normalised to した後、さらに in both variants.
    const firstVerbPast = (b2[3] as string).startsWith("増") ? "増やした" : "減らした";
    const secondVerbPast = (b2[6] as string).startsWith("増") ? "増やした" : "減らした";
    return make(
      "A-02",
      `${formatNumber(base, 6)}円を${b2[2]}%${firstVerbPast}後、さらに${b2[5]}%${secondVerbPast}金額`,
      formatYenResult(step2),
      `途中: ${b2[2]}%${firstVerbPast}後は${formatYenResult(step1)}`,
    );
  }
  // A-02d: price wording 「64000円の商品を35%値上げした後、さらに
  // 20%値下げすると最終価格はいくらですか」 (production probe A2).
  const d = core.match(new RegExp(
    `^${YEN_TOKEN}円の商品を${NUM}%(値上げ|値下げ)した後、?さらに${NUM}%(値上げ|値下げ)すると最終価格はいくらですか$`,
  ));
  if (d) {
    const base = parseYenToken(d[1] as string);
    if (base === null) return null;
    const step1 = outcome(numericPercentAdjust(base, Number(d[2]), d[3] === "値上げ" ? "increase" : "decrease"));
    if (step1 === null) return null;
    const step2 = outcome(numericPercentAdjust(step1, Number(d[4]), d[5] === "値上げ" ? "increase" : "decrease"));
    if (step2 === null || Math.abs(step1) > Number.MAX_SAFE_INTEGER || Math.abs(step2) > Number.MAX_SAFE_INTEGER) return null;
    return make(
      "A-02",
      `${formatNumber(base, 6)}円の商品を${d[2]}%${d[3]}した後、さらに${d[4]}%${d[5]}した最終価格`,
      formatYenResult(step2),
      `途中: ${d[2]}%${d[3]}後は${formatYenResult(step1)}`,
    );
  }
  // A-06 coupon variant: 「定価48000円の商品を15%引きし、さらに
  // クーポンで2000円引くと最終価格はいくらですか」 (probe A6).
  // Percent-off first, then the fixed amount — order is stated, so
  // the chain is unambiguous; a coupon above the discounted price
  // fails in the primitive and does not fire.
  const coupon = core.match(new RegExp(
    `^定価${YEN_TOKEN}円の商品を${NUM}%引きし、?さらにクーポンで${YEN_TOKEN}円引くと最終価格はいくらですか$`,
  ));
  if (coupon) {
    const base = parseYenToken(coupon[1] as string);
    const amount = parseYenToken(coupon[3] as string);
    if (base === null || amount === null) return null;
    const discounted = outcome(numericPercentAdjust(base, Number(coupon[2]), "decrease"));
    if (discounted === null) return null;
    const final = outcome(numericFixedAmountOff(discounted, amount));
    if (final === null) return null;
    return make(
      "A-06",
      `定価${formatNumber(base, 6)}円の商品を${coupon[2]}%引きし、さらにクーポンで${formatNumber(amount, 6)}円引いた最終価格`,
      formatYenResult(final),
      `途中: ${coupon[2]}%引き後は${formatYenResult(discounted)}`,
    );
  }
  // A-02c: 「400円の125%はいくらですか[?。]元の金額から何%増えていますか」
  const c = core.match(new RegExp(`^${YEN_TOKEN}円の${NUM}%はいくらですか[?。]元の金額から何%増えていますか$`));
  if (c) {
    const base = parseYenToken(c[1] as string);
    const rate = Number(c[2]);
    if (base === null) return null;
    const value = outcome(numericPercentOf(base, rate));
    if (value === null) return null;
    const change = outcome(numericPercentChange(base, value));
    if (change === null) return null;
    return make(
      "A-02",
      `${formatNumber(base, 6)}円の${c[2]}%`,
      formatYenResult(value),
      `元の金額からは${formatSignedPercent(change.rateFraction)}`,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* A-03: rate changes (% vs points)                                    */
/* ------------------------------------------------------------------ */

function parseRateChange(core: string): OriginDeterministicNumericQuestion | null {
  const patterns = [
    new RegExp(`^(.+?)が${NUM}%から${NUM}%になりました。何%(?:上がりましたか|下がりましたか|増えましたか|減りましたか)[?。]?何ポイント(?:上がりましたか|下がりましたか|増えましたか|減りましたか)$`),
    new RegExp(`^(.+?)が${NUM}%から${NUM}%になりました。ポイント差と、相対的な(?:増え方|減り方)を教えてください$`),
  ];
  for (const pattern of patterns) {
    const m = core.match(pattern);
    if (!m) continue;
    const from = Number(m[2]);
    const to = Number(m[3]);
    const points = outcome(numericPointDifference(from, to));
    const change = outcome(numericPercentChange(from, to));
    if (points === null || change === null) return null;
    const direction = to > from ? "上昇" : to < from ? "下落" : "変化なし";
    return make(
      "A-03",
      `${m[1]}が${m[2]}%から${m[3]}%への変化`,
      `相対では${formatSignedPercent(change.rateFraction)}（${direction}）、ポイント差は${formatNumber(Math.abs(points), 2)}ポイント`,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* A-04: ratio / share pairs                                           */
/* ------------------------------------------------------------------ */

function parseRatioShare(core: string): OriginDeterministicNumericQuestion | null {
  const a = core.match(new RegExp(
    `^${YEN_TOKEN}円は${YEN_TOKEN}円の何倍ですか[?。]?また、${YEN_TOKEN}円は${YEN_TOKEN}円の何%ですか$`,
  ));
  if (a) {
    const v1 = parseYenToken(a[1] as string);
    const v2 = parseYenToken(a[2] as string);
    const v3 = parseYenToken(a[3] as string);
    const v4 = parseYenToken(a[4] as string);
    if (v1 === null || v2 === null || v3 === null || v4 === null) return null;
    const ratio = outcome(numericRatio(v1, v2));
    const share = outcome(numericSharePercent(v3, v4));
    if (ratio === null || share === null) return null;
    return make(
      "A-04",
      `${formatNumber(v1, 6)}円と${formatNumber(v2, 6)}円の関係`,
      `${formatNumber(v1, 6)}円は${formatNumber(v2, 6)}円の${formatNumber(ratio, 2)}倍、${formatNumber(v3, 6)}円は${formatNumber(v4, 6)}円の${formatPercent(share)}`,
    );
  }
  const b = core.match(new RegExp(`^Aは${NUM}、Bは${NUM}です。AはBの何倍で、BはAの何%ですか$`));
  if (b) {
    const va = Number(b[1]);
    const vb = Number(b[2]);
    const ratio = outcome(numericRatio(va, vb));
    const share = outcome(numericSharePercent(vb, va));
    if (ratio === null || share === null) return null;
    return make(
      "A-04",
      "AとBの関係",
      `AはBの${formatNumber(ratio, 2)}倍、BはAの${formatPercent(share)}`,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* A-05: mixed-unit addition / subtraction (time, weight)              */
/* ------------------------------------------------------------------ */

function parseMixedUnits(core: string): OriginDeterministicNumericQuestion | null {
  const time = core.match(/^(\d+)時間(\d+)分と(\d+)分を合わせると何分ですか[?。]何時間何分ですか$/);
  if (time) {
    const totalMinutes = Number(time[1]) * 60 + Number(time[2]) + Number(time[3]);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return make(
      "A-05",
      `${time[1]}時間${time[2]}分と${time[3]}分の合計`,
      `${totalMinutes}分（${hours}時間${minutes}分）`,
    );
  }
  const weight = core.match(/^(\d+(?:\.\d+)?)kg(\d+(?:\.\d+)?)gから(\d+(?:\.\d+)?)kg(\d+(?:\.\d+)?)gを引くと何gですか$/);
  if (weight) {
    const from = Number(weight[1]) * 1000 + Number(weight[2]);
    const sub = Number(weight[3]) * 1000 + Number(weight[4]);
    const diff = from - sub;
    const kg = Math.floor(diff / 1000);
    const g = diff % 1000;
    return make(
      "A-05",
      `${weight[1]}kg${weight[2]}gから${weight[3]}kg${weight[4]}gを引いた重さ`,
      `${formatNumber(diff, 0)}g（${kg}kg${g}g）`,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* A-06: discount → tax chains, and tax-excluded + tax amount pairs    */
/* ------------------------------------------------------------------ */

function parseTaxChains(core: string): OriginDeterministicNumericQuestion | null {
  const a = core.match(new RegExp(
    `^税抜${YEN_TOKEN}円(?:の商品)?を${NUM}%引きにし、消費税${NUM}%をかけると支払額はいくらですか$`,
  ));
  if (a) {
    const base = parseYenToken(a[1] as string);
    if (base === null) return null;
    const chain = outcome(numericTaxChain(base, Number(a[2]), Number(a[3])));
    if (chain === null) return null;
    return make(
      "A-06",
      `税抜${formatNumber(base, 6)}円の${a[2]}%引きに消費税${a[3]}%をかけた支払額`,
      formatYenResult(chain.totalYen),
      `割引後は${formatYenResult(chain.discountedYen)}、税額は${formatYenResult(chain.taxYen)}`,
    );
  }
  const b = core.match(new RegExp(
    `^消費税${NUM}%込みで${YEN_TOKEN}円(?:の商品)?の税抜価格と税額は$`,
  ));
  if (b) {
    const total = parseYenToken(b[2] as string);
    const rate = Number(b[1]);
    if (total === null) return null;
    // Keep the unrounded value so the 約 marker can see the rounding;
    // the tax side stays total − displayed-excluded so the pair sums.
    const excludedRaw = (total * 100) / (100 + rate);
    const tax = total - Math.round(excludedRaw);
    return make(
      "A-06",
      `消費税${b[1]}%込みの${formatNumber(total, 6)}円の税抜価格と税額`,
      `税抜価格は${formatYenResult(excludedRaw)}、税額は${formatYen(tax)}`,
    );
  }
  // Tax-included via the 加えた wording with a 税込価格 tail — a
  // surface the sibling module's 加えた shape does not cover:
  // 「150000円に消費税10%を加えた税込価格は？」
  const added = core.match(new RegExp(
    `^${YEN_TOKEN}円に消費税${NUM}%を加えた税込価格は$`,
  ));
  if (added) {
    const base = parseYenToken(added[1] as string);
    if (base === null) return null;
    const chain = outcome(numericTaxChain(base, null, Number(added[2])));
    if (chain === null) return null;
    return make(
      "A-06",
      `${formatNumber(base, 6)}円に消費税${added[2]}%を加えた税込価格`,
      formatYenResult(chain.totalYen),
      `税額は${formatYenResult(chain.taxYen)}`,
    );
  }
  // Tax first, then discount on the tax-included price:
  // 「税抜価格12000円の商品に消費税10%を加え、その税込価格から
  // 5%割引した支払額はいくらですか」 (production probe A4). The
  // order is stated explicitly; the reverse order (discount, then
  // tax) is shape `a` above and is not interchangeable in wording.
  const taxThenDiscount = core.match(new RegExp(
    `^税抜価格${YEN_TOKEN}円(?:の商品)?に消費税${NUM}%を加え、?その税込価格から${NUM}%割引した支払額はいくらですか$`,
  ));
  if (taxThenDiscount) {
    const base = parseYenToken(taxThenDiscount[1] as string);
    if (base === null) return null;
    const chain = outcome(numericTaxChain(base, null, Number(taxThenDiscount[2])));
    if (chain === null) return null;
    const payment = outcome(numericPercentAdjust(chain.totalYen, Number(taxThenDiscount[3]), "decrease"));
    if (payment === null) return null;
    return make(
      "A-06",
      `税抜価格${formatNumber(base, 6)}円に消費税${taxThenDiscount[2]}%を加え、その税込価格から${taxThenDiscount[3]}%割引した支払額`,
      formatYenResult(payment),
      `途中: 税込価格は${formatYenResult(chain.totalYen)}`,
    );
  }
  // Kanji shape: 「三千円の二割引きはいくらですか」
  const kanji = core.match(/^([一二三四五六七八九十百千万億]+)円の([一二三四五六七八九])割引きはいくらですか$/);
  if (kanji) {
    const base = parseKanjiNumber(kanji[1] as string);
    const wari = KANJI_DIGIT[kanji[2] as string];
    if (base === null || wari === undefined) return null;
    const value = outcome(numericPercentOf(base, 100 - wari * 10));
    if (value === null) return null;
    return make(
      "A-06",
      `${kanji[1]}円（${formatYen(base)}）の${kanji[2]}割引き`,
      formatYenResult(value),
      `${kanji[2]}割は${wari * 10}%`,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* A-07: proportion / inverse proportion                               */
/* ------------------------------------------------------------------ */

function parseProportions(core: string): OriginDeterministicNumericQuestion | null {
  const direct = core.match(new RegExp(`^${NUM}(個|枚|本)で${YEN_TOKEN}円の品物は、${NUM}(?:個|枚|本)ではいくらですか$`));
  if (direct) {
    const total = parseYenToken(direct[3] as string);
    if (total === null) return null;
    const scaled = outcome(numericProportionalScale(total, Number(direct[1]), Number(direct[4])));
    if (scaled === null) return null;
    return make(
      "A-07",
      `${direct[1]}${direct[2]}で${formatNumber(total, 6)}円の品物の${direct[4]}${direct[2]}分`,
      formatYenResult(scaled.value),
      `1${direct[2]}あたり${formatYenResult(scaled.unitValue)}`,
    );
  }
  const inverse = core.match(new RegExp(`^${NUM}人で${NUM}日かかる作業は、${NUM}人では何日かかりますか(?:\\?\\([^)]*\\)|\\?)?$`));
  if (inverse) {
    const days = outcome(numericInverseScaleDays(Number(inverse[1]), Number(inverse[2]), Number(inverse[3])));
    if (days === null) return null;
    return make(
      "A-07",
      `${inverse[1]}人で${inverse[2]}日かかる作業を${inverse[3]}人で行う場合`,
      `${formatNumber(days, 2)}日`,
      `仕事量は${formatNumber(Number(inverse[1]) * Number(inverse[2]), 0)}人日で一定`,
    );
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* A-08: per-unit division, remainder division, speed                  */
/* ------------------------------------------------------------------ */

function parsePerUnit(core: string): OriginDeterministicNumericQuestion | null {
  const split = core.match(new RegExp(`^合計${YEN_TOKEN}円を${NUM}人で割り勘すると、?1人あたりいくらですか$`));
  if (split) {
    const total = parseYenToken(split[1] as string);
    const people = Number(split[2]);
    if (total === null || !Number.isInteger(total)) return null;
    const div = outcome(numericDivisionRemainder(total, people));
    if (div === null) return null;
    return make(
      "A-08",
      `合計${formatNumber(total, 6)}円を${split[2]}人で割り勘した場合の1人あたり`,
      div.remainder === 0 ? formatYen(div.quotient) : `${formatYen(div.quotient)}（余り${formatYen(div.remainder)}）`,
    );
  }
  const remainder = core.match(new RegExp(`^${YEN_TOKEN}円を${NUM}人で等しく分けると、?1人いくらで、?いくら余りますか$`));
  if (remainder) {
    const total = parseYenToken(remainder[1] as string);
    const people = Number(remainder[2]);
    if (total === null || !Number.isInteger(total)) return null;
    const div = outcome(numericDivisionRemainder(total, people));
    if (div === null) return null;
    return make(
      "A-08",
      `${formatNumber(total, 6)}円を${remainder[2]}人で等しく分けた場合`,
      `1人${formatYen(div.quotient)}で、余りは${formatYen(div.remainder)}`,
    );
  }
  // Split with the remainder asked in 何円 wording:
  // 「23500円を7人で割り勘すると、1人あたり何円で、余りは何円
  // ですか」 (production probe A5).
  const splitRemainder = core.match(new RegExp(
    `^${YEN_TOKEN}円を(\\d+)人で割り勘すると、?1人あたり(?:何円|いくら)で、?余りは(?:何円|いくら)ですか$`,
  ));
  if (splitRemainder) {
    const total = parseYenToken(splitRemainder[1] as string);
    const people = Number(splitRemainder[2]);
    if (total === null || !Number.isInteger(total) || people < 1) return null;
    const div = outcome(numericDivisionRemainder(total, people));
    if (div === null) return null;
    return make(
      "A-08",
      `${formatNumber(total, 6)}円を${splitRemainder[2]}人で割り勘した場合`,
      `1人あたり${formatYen(div.quotient)}で、余りは${formatYen(div.remainder)}`,
    );
  }
  const speed = core.match(new RegExp(`^${NUM}kmを${NUM}時間で走る車の平均速度は時速何kmですか$`));
  if (speed) {
    const kmh = outcome(numericRatio(Number(speed[1]), Number(speed[2])));
    if (kmh === null) return null;
    return make("A-08", `${speed[1]}kmを${speed[2]}時間で走る車の平均速度`, `時速${formatNumber(kmh, 2)}km`);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* S-01: list statistics (mean / median / mode / geometric mean)       */
/* ------------------------------------------------------------------ */

function parseListStatistics(core: string): OriginDeterministicNumericQuestion | null {
  const m = core.match(/^次の数値の(平均|中央値|最頻値|幾何平均)は\?:(.+)$/);
  if (m) {
    const values = parseNumberList(m[2] as string);
    if (values === null) return null;
    const label = m[1] as string;
    if (label === "平均") {
      const r = numericMean(values);
      if (!r.ok) return null;
      return make("S-01", `次の数値の平均（算術平均）`, formatNumber(r.value, 4),
        `合計${formatNumber(values.reduce((a, b) => a + b, 0), 4)}÷${values.length}個`);
    }
    if (label === "中央値") {
      const r = numericMedian(values);
      if (!r.ok) return null;
      return make("S-01", "次の数値の中央値", formatNumber(r.value, 4));
    }
    if (label === "最頻値") {
      const r = numericMode(values);
      if (!r.ok) return null;
      return make("S-01", "次の数値の最頻値", r.value.map((v) => formatNumber(v, 4)).join("、"));
    }
    const r = numericGeometricMean(values);
    if (!r.ok) return null;
    return make("S-01", "次の数値の幾何平均", formatNumber(r.value, 4));
  }
  const sum = core.match(new RegExp(`^${NUM}つの数値の平均が${NUM}のとき、合計はいくつですか$`));
  if (sum) {
    const total = outcome(numericSumFromMean(Number(sum[2]), Number(sum[1])));
    if (total === null) return null;
    return make("S-01", `${sum[1]}つの数値の合計（平均${sum[2]}）`, formatNumber(total, 4));
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* S-02: weighted mean shapes                                          */
/* ------------------------------------------------------------------ */

function parseWeighted(core: string): OriginDeterministicNumericQuestion | null {
  // Scores by headcount: 「80点が3人、90点が2人、70点が5人のクラス全体の平均点は」
  if (core.endsWith("のクラス全体の平均点は")) {
    const body = core.slice(0, core.length - "のクラス全体の平均点は".length);
    const pairs = [...body.matchAll(/(\d+(?:\.\d+)?)点が(\d+)人/g)];
    const reconstructed = pairs.map((p) => `${p[1]}点が${p[2]}人`).join("、");
    if (pairs.length >= 2 && reconstructed === body) {
      const values = pairs.map((p) => Number(p[1]));
      const weights = pairs.map((p) => Number(p[2]));
      const r = numericWeightedMean(values, weights);
      if (!r.ok) return null;
      const totalPeople = weights.reduce((a, b) => a + b, 0);
      return make("S-02", "クラス全体の平均点（加重平均）", `${formatNumber(r.value, 4)}点`,
        `合計${formatNumber(values.reduce((a, v, i) => a + v * (weights[i] ?? 0), 0), 4)}点÷${totalPeople}人`);
    }
    return null;
  }
  const credits = core.match(new RegExp(`^${NUM}単位の科目で${NUM}点、${NUM}単位の科目で${NUM}点の加重平均は$`));
  if (credits) {
    const r = numericWeightedMean(
      [Number(credits[2]), Number(credits[4])],
      [Number(credits[1]), Number(credits[3])],
    );
    if (!r.ok) return null;
    return make("S-02", "単位で重みづけた加重平均", `${formatNumber(r.value, 4)}点`);
  }
  const mixture = core.match(new RegExp(
    `^濃度${NUM}%の食塩水${NUM}gと濃度${NUM}%の食塩水${NUM}gを混ぜると濃度は何%ですか$`,
  ));
  if (mixture) {
    const r = numericMixtureConcentrationPercent([
      { concentrationPercent: Number(mixture[1]), amount: Number(mixture[2]) },
      { concentrationPercent: Number(mixture[3]), amount: Number(mixture[4]) },
    ]);
    if (!r.ok) return null;
    return make("S-02", "混ぜた食塩水の濃度", formatPercent(r.value));
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* S-03: variance / standard deviation (kind marker is REQUIRED)       */
/* ------------------------------------------------------------------ */

function parseDispersion(core: string): OriginDeterministicNumericQuestion | null {
  const m = core.match(/^次の数値の(標準偏差|分散)\((母集団|標本)\)は\?:(.+)$/);
  if (!m) return null;
  const values = parseNumberList(m[3] as string);
  if (values === null) return null;
  const kind = (m[2] as string) === "母集団" ? "population" : "sample";
  if (m[1] === "標準偏差") {
    const r = numericStandardDeviation(values, kind);
    if (!r.ok) return null;
    return make("S-03", `次の数値の標準偏差（${m[2]}）`, formatNumber(r.value, 4));
  }
  const r = numericVariance(values, kind);
  if (!r.ok) return null;
  return make("S-03", `次の数値の分散（${m[2]}）`, formatNumber(r.value, 4));
}

/* ------------------------------------------------------------------ */
/* S-04: percent change / contribution                                 */
/* ------------------------------------------------------------------ */

/**
 * Supplied-value growth rate / multiplier (production probe A3,
 * 2026-12-30): 「昨年の売上が420万円、今年の売上が546万円のとき、
 * 増加率は何%で、何倍ですか」 supplies both values, yet no parser
 * owned the shape, so the freshness marker （今年） promoted it to
 * the grounded path, which abstained for stale sources. The
 * classifier and both routers already try this parser BEFORE any
 * search determination, so owning the whole-question shape here is
 * the entire fix — no classifier relaxation, and a question that
 * asks FOR a current rate (「日本の最新の実質GDP成長率」) supplies
 * no pair of values and never lands here. Both the rate and the
 * multiplier are always stated, whichever was asked; a decrease is
 * named 減少率 (with the signed 増減率 alongside), never dressed as
 * a negative 増加率. A zero base fails in the primitive and does
 * not fire (fail closed), as does any extra clause.
 */
const GROWTH_ASK =
  "(?:(?:増加率|減少率|増減率)は何%で、?何倍ですか"
  + "|何倍で、?(?:増加率|減少率|増減率)は何%ですか"
  + "|(?:増加率|減少率|増減率)と倍率を教えてください"
  + "|倍率と(?:増加率|減少率|増減率)を教えてください"
  + "|(?:増加率|減少率|増減率)は何%(?:ですか)?"
  + "|何倍(?:ですか)?"
  + "|(?:増加率|減少率|増減率)と倍率は(?:何%と何倍ですか)?)";

function growthRateResult(from: number, to: number): string | null {
  const change = outcome(numericPercentChange(from, to));
  const ratio = outcome(numericRatio(to, from));
  if (change === null || ratio === null) return null;
  const multiplier = `倍率は${formatNumber(ratio, 4)}倍`;
  if (change.rateFraction > 0) {
    return `増加率は${formatSignedPercent(change.rateFraction)}で、${multiplier}`;
  }
  if (change.rateFraction < 0) {
    return `減少率は${formatPercent(Math.abs(change.rateFraction) * 100)}`
      + `（増減率では${formatSignedPercent(change.rateFraction)}）で、${multiplier}`;
  }
  return `増減率は±0%（変化なし）で、${multiplier}`;
}

function parseSuppliedGrowthRate(core: string): OriginDeterministicNumericQuestion | null {
  // Period pair with a shared noun: the two subjects must name the
  // same quantity in two periods, so an unrelated pair
  // (「昨年の売上…今年の利益…」) stays unparsed.
  const periodPair = core.match(new RegExp(
    `^(?:昨年|去年|前年|前月|先月|前期|前回)の(?<noun>[^\\d、。]{1,20}?)(?:が|は)(?<from>${YEN_TOKEN})円、`
    + `(?:今年|本年|今月|今期|今回)の\\k<noun>(?:が|は)(?<to>${YEN_TOKEN})円(?:のとき、|です。)${GROWTH_ASK}$`,
  ));
  if (periodPair?.groups) {
    const from = parseYenToken(periodPair.groups.from as string);
    const to = parseYenToken(periodPair.groups.to as string);
    if (from === null || to === null) return null;
    const result = growthRateResult(from, to);
    if (result === null) return null;
    return make(
      "S-04",
      `${periodPair.groups.noun}の${formatNumber(from, 6)}円から${formatNumber(to, 6)}円への変化`,
      result,
    );
  }
  // Same period pair in a plain count unit, identical on both sides.
  const countPair = core.match(new RegExp(
    `^(?:昨年|去年|前年|前月|先月|前期|前回)の(?<noun>[^\\d、。]{1,20}?)(?:が|は)(?<from>${NUM})(?<unit>人|個|件|台|本|枚)、`
    + `(?:今年|本年|今月|今期|今回)の\\k<noun>(?:が|は)(?<to>${NUM})\\k<unit>(?:のとき、|です。)${GROWTH_ASK}$`,
  ));
  if (countPair?.groups) {
    const from = Number(countPair.groups.from);
    const to = Number(countPair.groups.to);
    const result = growthRateResult(from, to);
    if (result === null) return null;
    const unit = countPair.groups.unit as string;
    return make(
      "S-04",
      `${countPair.groups.noun}の${formatNumber(from, 6)}${unit}から${formatNumber(to, 6)}${unit}への変化`,
      result,
    );
  }
  // One subject, from→to stated as a completed change.
  const completed = core.match(new RegExp(
    `^(?<subj>[^\\d、。]{1,30}?)(?:が|は)(?<from>${YEN_TOKEN})円から(?<to>${YEN_TOKEN})円に`
    + `(?:なりました|増えました|減りました|変化しました)。${GROWTH_ASK}$`,
  ));
  if (completed?.groups) {
    const from = parseYenToken(completed.groups.from as string);
    const to = parseYenToken(completed.groups.to as string);
    if (from === null || to === null) return null;
    const result = growthRateResult(from, to);
    if (result === null) return null;
    return make(
      "S-04",
      `${completed.groups.subj}の${formatNumber(from, 6)}円から${formatNumber(to, 6)}円への変化`,
      result,
    );
  }
  // Bare from→to with the rate / multiplier ask (extends the
  // 増減率は shape below to also state the multiplier, and to the
  // 増加率・減少率・倍率 wordings).
  const bare = core.match(new RegExp(
    `^(?<subj>[^\\d、。]{0,20}?)(?<from>${YEN_TOKEN})円から(?<to>${YEN_TOKEN})円への`
    + `(?:(?:増加率|減少率|増減率)(?:と倍率)?|倍率(?:と(?:増加率|減少率|増減率))?)は$`,
  ));
  if (bare?.groups) {
    const from = parseYenToken(bare.groups.from as string);
    const to = parseYenToken(bare.groups.to as string);
    if (from === null || to === null) return null;
    const result = growthRateResult(from, to);
    if (result === null) return null;
    const subj = bare.groups.subj as string;
    return make(
      "S-04",
      `${subj ? `${subj}の` : ""}${formatNumber(from, 6)}円から${formatNumber(to, 6)}円への変化`,
      result,
    );
  }
  return null;
}

function parseChangeAndContribution(core: string): OriginDeterministicNumericQuestion | null {
  const growth = parseSuppliedGrowthRate(core);
  if (growth) return growth;
  const change = core.match(new RegExp(`^(?:売上)?${NUM}(万円|円)?から${NUM}(?:万円|円)?への増減率は$`));
  if (change) {
    const unitScale = change[2] === "万円" ? 10_000 : 1;
    const from = Number(change[1]) * unitScale;
    const to = Number(change[3]) * unitScale;
    const r = outcome(numericPercentChange(from, to));
    if (r === null) return null;
    return make("S-04", `${change[1]}${change[2] ?? ""}から${change[3]}${change[2] ?? ""}への増減率`,
      formatSignedPercent(r.rateFraction));
  }
  const contribution = core.match(new RegExp(
    `^全体の売上が${NUM}(万円|円)増え、うち部門(.+?)の増加分が${NUM}(?:万円|円)でした。全体の増加に対する部門.+?の寄与度は$`,
  ));
  if (contribution) {
    const r = outcome(numericContributionPercent(Number(contribution[4]), Number(contribution[1])));
    if (r === null) return null;
    return make("S-04", `全体の増加に対する部門${contribution[3]}の寄与度`, formatPercent(r));
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* S-05: CAGR                                                          */
/* ------------------------------------------------------------------ */

function parseCagr(core: string): OriginDeterministicNumericQuestion | null {
  const m = core.match(new RegExp(
    `^${NUM}(万円|円)?が${NUM}年で${NUM}(?:万円|円)?になりました。年平均成長率\\(CAGR\\)は$`,
  ));
  if (!m) return null;
  const scale = m[2] === "万円" ? 10_000 : 1;
  const r = outcome(numericCagr(Number(m[1]) * scale, Number(m[4]) * scale, Number(m[3])));
  if (r === null) return null;
  return make("S-05", `${m[1]}${m[2] ?? ""}が${m[3]}年で${m[4]}${m[2] ?? ""}になった年平均成長率（CAGR）`,
    formatPercent(r * 100));
}

/* ------------------------------------------------------------------ */
/* S-06: moving average                                                */
/* ------------------------------------------------------------------ */

function parseMovingAverage(core: string): OriginDeterministicNumericQuestion | null {
  const m = core.match(new RegExp(`^月次売上 (.+)\\(万円\\)の${NUM}か月移動平均は$`));
  if (!m) return null;
  const values = parseNumberList(m[1] as string);
  if (values === null) return null;
  const r = numericMovingAverage(values, Number(m[2]));
  if (!r.ok) return null;
  return make("S-06", `月次売上の${m[2]}か月移動平均`,
    `${r.value.map((v) => formatNumber(v, 4)).join("、")}（万円）`);
}

/* ------------------------------------------------------------------ */
/* S-07: correlation (value only; the builder states the caveat)       */
/* ------------------------------------------------------------------ */

function parseCorrelation(core: string): OriginDeterministicNumericQuestion | null {
  const m = core.match(/^2つの数列 X: (.+?) と Y: (.+?) の相関係数は$/);
  if (!m) return null;
  const xs = parseNumberList(m[1] as string);
  const ys = parseNumberList(m[2] as string);
  if (xs === null || ys === null) return null;
  const r = numericPearsonCorrelation(xs, ys);
  if (!r.ok) return null;
  return make("S-07", "2つの数列の相関係数（Pearson）", formatNumber(r.value, 4),
    "相関は因果関係を示すものではありません");
}

/* ------------------------------------------------------------------ */
/* Parser / builder                                                    */
/* ------------------------------------------------------------------ */

/**
 * Parse a whole question into a deterministic numeric answer, or
 * null when the question is anything else. The shapes are an
 * enumerated set (A-01..A-08, S-01..S-07) — extending them is a
 * deliberate act, not a parser relaxation.
 */
export function parseOriginDeterministicNumericQuestion(
  message: string,
): OriginDeterministicNumericQuestion | null {
  const core = questionCore(message ?? "");
  if (!core) return null;
  return (
    parseTaxChains(core)
    ?? parsePercentChains(core)
    ?? parseRateChange(core)
    ?? parseRatioShare(core)
    ?? parseMixedUnits(core)
    ?? parseProportions(core)
    ?? parsePerUnit(core)
    ?? parseListStatistics(core)
    ?? parseWeighted(core)
    ?? parseDispersion(core)
    ?? parseChangeAndContribution(core)
    ?? parseCagr(core)
    ?? parseMovingAverage(core)
    ?? parseCorrelation(core)
    ?? parseExpressionShape(core)
  );
}

export function buildOriginDeterministicNumericAnswer(
  question: OriginDeterministicNumericQuestion,
): string {
  if (question.kind === "division-by-zero") {
    return "0で割ることはできないため、計算できません。";
  }
  const note = question.noteSurface ? `（${question.noteSurface}）` : "";
  return `${question.leadSurface}は、${question.resultSurface}です${note}。`;
}

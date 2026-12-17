import {
  detectOriginPlanningNearMiss,
  ORIGIN_BUSINESS_PLANNING_EXECUTION_PLAN_KINDS,
  ORIGIN_BUSINESS_PLANNING_REQUIRED_PARTS,
  type OriginBusinessPlanningKind,
  type OriginBusinessPlanningProfile,
} from "./OriginBusinessPlanning.js";

// Deterministic numeric audit gate for business planning / marketing
// answers — stage 1: detection + shadow mode; stage 2: enforcement.
//
// Design canon: NUMERIC_AUDIT_GATE_DESIGN_2026-11-16.md. Two production
// measurements (2026-11-16, rounds 1 and 2) showed that strengthening the
// instruction does not make the model's arithmetic or part coverage
// reliable, so the finished answer is re-checked by deterministic code:
// explicit formulas are recomputed, itemised breakdowns are summed,
// funnel stage counts are multiplied by their stated rates, population
// shares are re-derived, and the required parts for the kind are checked
// for presence. No model call is made. In shadow mode (the default) the
// routers only log the result; the pure audit result is the single
// connection point the enforcement stage consumes.
//
// Stage 2 (enforcement) is selected per deployment with the env switch
// ORIGIN_BUSINESS_PLANNING_AUDIT_MODE=shadow|enforce (default shadow).
// Approval for stage 2 is granted PER CHECK ITEM, not globally
// (§107 F3, owner approval 2026-12-07): an item's own env switch
// (ORIGIN_BUSINESS_PLANNING_AUDIT_<ITEM>_MODE) overrides the global
// mode for that item only; an item with no switch set follows the
// global mode; a switch set to anything other than the exact values
// "enforce"/"shadow" fails closed to shadow for that item, so a typo
// can never widen enforcement. A violation code that belongs to no
// registered item always resolves to shadow — a new check enters in
// shadow and is enforced only after it is registered to an item and
// that item is approved. The monotonicity check and every §109-family
// item are pinned to shadow by construction (see
// SHADOW_PINNED_AUDIT_ITEMS). As of 2026-12-07 the approved items
// are deadline-label and distance; every other item remains shadow
// in production until separately approved.
// Enforcement never calls a model and never invents content:
// - a FORMULA_RESULT_MISMATCH whose stated result sits unambiguously
//   next to its formula is replaced by the recomputed value, and the
//   fix is kept only when a full re-audit of the corrected text shows
//   the violation gone and no new violation created;
// - every violation that cannot be corrected that way (and every
//   structural gap: missing parts, unlabelled assumptions, missing
//   owner/deadline, a deadline date already in the past, mixed yen /
//   dollar amounts with no stated conversion) is disclosed to the user
//   in a plain-language note appended to the answer, instead of being
//   passed through silently.
// Regeneration and answer suppression (design options (a) and the
// 差し止め form) are deliberately not implemented: regeneration needs
// an extra model call, and suppressing a mostly sound answer would
// break it; the note is the warning step of the staged rollout.
//
// Violation details carry numbers and fixed vocabulary only (part names,
// stage names) — never excerpts of the answer text — so the audit logs
// hold no personal information.
//
// Premise-table extension (round 5, detection only): since the premise
// table (前提表) became a standard part of planning answers, the table
// itself is re-checked — the arithmetic stated in a row's basis cell is
// recomputed against the row's value cell (operands may be other rows,
// referenced by name), rows labelled as input facts are compared with
// the figures the request itself supplied, and a revenue goal that
// exceeds the table's own market-size estimate is recorded. Round 5
// showed the defect centre moving into the table (a basis formula
// contradicting its own value cell, a digit slip shrinking a funnel, a
// budget restated at 10x), which the line-based checks cannot reach.
// The new codes are never auto-corrected by the stage-2 fixer: which
// cell of a row is wrong cannot be decided deterministically.
//
// Monotonicity check (detection 12, 2026-11-20 — knowhow 案3,
// EXTERNAL_KNOWHOW_BUSINESS_DOCS_2026-11-19 §3): a direction sanity
// check over funnel (stage count, sub-1 rate) pairs, as an extension of
// the funnel check (detection 4). Dividing a downstream count by a
// rate below 1 must grow it, and multiplying an upstream count by a
// rate below 1 must shrink it; an inverted pair is therefore wrong no
// matter what the exact product is. This reaches the failure type B
// chain (a digit slip collapsing a funnel — round 5 BP-6: 商談 500
// backcast at 30% stated as SQL 167) in the shapes the exact checks
// cannot: a premise row whose basis is prose the formula scanner
// cannot evaluate, and a body pair whose product still falls inside
// detection 4's agreement band. The check is SHADOW-ONLY by
// construction: its code is deliberately absent from the stage-2
// disclosure note's numeric code set and from the formula fixer's
// scope, so even in enforce mode it never alters or annotates an
// answer; it exists to size the defect class in the shadow log before
// any enforcement decision (which needs the owner's separate approval,
// like every enforcement step of this gate).
//
// §109 checks (2026-12-08, §107 round 5 — weekday/date, day-type,
// leg-time sums, speed consistency, prose totals, role assignment):
// the same shadow-only construction. Their codes belong to no
// registered item, so resolveOriginBusinessPlanningAuditViolationMode
// returns shadow for them under every env; the prose-total branch
// reuses TOTAL_SUM_MISMATCH, which already belongs to
// formula-figures (shadow in production). No new env switch is
// added with them, and enforceability is a separate approval per
// code (Claude advice Q4: split by code, notes only first, and
// never auto-rewrite a total — either side of a sum may be wrong).
//
// §107 round 5 second pass (2026-12-09, Claude advice
// EXTERNAL_ADVICE_S107_ROUND5_CLAUDE_2026-12-09): the preliminary
// §109 shadow checks are refined to the advice's design and the
// two diagnosed gaps get their own shadow checks instead of
// touching the enforced items — D1 (a deadline label carried only
// by the request) becomes REQUEST_DEADLINE_LABEL_MISMATCH, D2 (a
// round-trip limit misread as one-way because 片道 shares its
// line) becomes ROUND_TRIP_LIMIT_EXCEEDED. The advice's codes
// replace the preliminary ones (DAY_CONSTRAINT_VIOLATION →
// PLAN_DAYTYPE_MISMATCH, LEG_TIME_SUM_MISMATCH →
// LEG_SUM_MISMATCH covering time and distance, SPEED_INCONSISTENCY
// → SPEED_INCONSISTENT), each mapped to a new item key that is
// pinned to shadow by construction (see
// resolveOriginBusinessPlanningAuditItemMode), so no env can
// enforce them before a separate approval. Every §109-family
// check now records examined and indeterminate counts side by
// side, so "0 examined" can never read as "no violation". The
// preventive measure (passing JST-computed today / nearest weekend
// into the planning instruction) is NOT part of this change: it
// alters answers and needs its own approval.

export type OriginBusinessPlanningAuditViolationCode =
  | "FORMULA_RESULT_MISMATCH"
  | "TOTAL_SUM_MISMATCH"
  | "BREAKDOWN_SUM_MISMATCH"
  | "FUNNEL_RATE_MISMATCH"
  | "POPULATION_SHARE_MISMATCH"
  | "MIXED_CURRENCY"
  | "DEADLINE_PAST"
  | "DISTANCE_LIMIT_EXCEEDED"
  | "DEADLINE_LABEL_MISMATCH"
  | "DEADLINE_LABEL_UNVERIFIABLE"
  | "REQUIRED_PART_MISSING"
  | "ASSUMPTION_LABELLING_MISSING"
  | "OWNER_MISSING"
  | "DEADLINE_MISSING"
  | "PREMISE_FORMULA_MISMATCH"
  | "PREMISE_INPUT_FACT_MISMATCH"
  | "PREMISE_ESTIMATE_GOAL_MISMATCH"
  | "MONOTONICITY_MISMATCH"
  | "DATE_WEEKDAY_MISMATCH"
  | "PLAN_DAYTYPE_MISMATCH"
  | "LEG_SUM_MISMATCH"
  | "SPEED_INCONSISTENT"
  | "UNSPECIFIED_ROLE_ASSIGNMENT"
  | "REQUEST_DEADLINE_LABEL_MISMATCH"
  | "ROUND_TRIP_LIMIT_EXCEEDED";

export interface OriginBusinessPlanningAuditViolation {
  code: OriginBusinessPlanningAuditViolationCode;
  detail: Readonly<Record<string, string | number | readonly string[] | readonly number[]>>;
}

export interface OriginBusinessPlanningAuditChecks {
  formulas: number;
  totals: number;
  breakdowns: number;
  funnelRates: number;
  shares: number;
  currencyMixes: number;
  deadlineDates: number;
  limitConstraints: number;
  deadlineLabels: number;
  premiseFormulas: number;
  premiseInputFacts: number;
  premiseEstimateGoals: number;
  monotonicityPairs: number;
  dateWeekdays: number;
  dayConstraints: number;
  legSums: number;
  speedChecks: number;
  roleAssignments: number;
  requestDeadlineLabels: number;
  roundTripLimits: number;
  /** Indeterminate counts, one per §109-family check (2026-12-09
   * advice §6): a judgment the check saw but declined — a
   * year-less date in a past context, a total that mixes breaks
   * or alternatives, a stated speed with no comparable leg, a
   * month-based request label. Recorded beside the examined
   * counts so "0 examined" and "0 violations" stay distinct. */
  dateWeekdayIndeterminate: number;
  dayConstraintIndeterminate: number;
  legSumIndeterminate: number;
  speedIndeterminate: number;
  roleIndeterminate: number;
  requestDeadlineLabelIndeterminate: number;
  roundTripLimitIndeterminate: number;
  partsPresent: number;
  partsRequired: number;
}

/**
 * A prose-total statement the totals check declined to judge
 * (§109 Q3/C4): the statement was seen, but one of the shape
 * conditions failed, so the count of judged totals stays 0 for
 * it and the reason is recorded here instead — "0 checks" and
 * "0 violations" are different outcomes and the log must be
 * able to tell them apart. Details carry fixed reason codes
 * and numbers only, never answer text.
 */
export type ProseTotalSkipReason =
  | "too-few-items"
  | "range-amount"
  | "alternative-items"
  | "budget-or-limit-line"
  | "subtotal-present"
  | "per-person-mix"
  | "unit-price-times-count";

export interface ProseTotalSkip {
  reason: ProseTotalSkipReason;
  statedTotal: number;
}

export interface OriginBusinessPlanningAuditResult {
  kind: OriginBusinessPlanningKind;
  violations: readonly OriginBusinessPlanningAuditViolation[];
  checks: OriginBusinessPlanningAuditChecks;
  proseTotalSkips: readonly ProseTotalSkip[];
}

// ---------------------------------------------------------------------------
// Shared numeric text handling. Mirrors the figure-parsing conventions of
// OriginBusinessPlanning (full-width digits, yen units) so both modules
// read the same numbers the same way.
// ---------------------------------------------------------------------------

type Dimension = "yen" | "count" | "ratio" | "plain" | "distance";

interface NumToken {
  value: number;
  dimension: Dimension;
  start: number;
  end: number;
}

const YEN_UNIT_VALUES: Record<string, number> = {
  "億円": 1e8,
  "万円": 1e4,
  "千円": 1e3,
  "円": 1,
  "億": 1e8,
  "万": 1e4,
};
const COUNT_UNITS = new Set(["件", "社", "人", "校", "名", "店舗", "回"]);
const DISTANCE_UNITS = new Set(["km", "キロメートル", "キロ"]);
// §107 DR-P90 (2026-12-07): distance (km) joins the tokenizer as its
// own dimension so formula lines over distances are recomputed like
// any other quantity. Durations deliberately stay out of the generic
// tokenizer: normalising 時間 to minutes inside free formulas would
// corrupt speed × time shapes (時速60km × 2時間), so durations are
// handled statement-by-statement in the limit check (§7b) instead.
const NUM_TOKEN_RE = /(\d[\d,]*\.?\d*)\s*(億円|万円|千円|円|億|万|％|%|件|社|人|校|名|店舗|回|km|キロメートル|キロ)?/g;

function normalizeAuditText(text: string): string {
  return text
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/％/g, "%")
    .replace(/[，、]/g, ",")
    .replace(/．/g, ".")
    // Thousand separators written as spaces ("8 000 000") join back up.
    .replace(/(\d)[ \u2009\u202f](?=\d)/g, "$1");
}

function tokenizeLine(line: string): NumToken[] {
  const tokens: NumToken[] = [];
  NUM_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUM_TOKEN_RE.exec(line)) !== null) {
    const raw = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(raw)) continue;
    const unit = match[2];
    let value = raw;
    let dimension: Dimension = "plain";
    if (unit && unit in YEN_UNIT_VALUES) {
      value = raw * YEN_UNIT_VALUES[unit];
      dimension = "yen";
    } else if (unit === "%") {
      value = raw / 100;
      dimension = "ratio";
    } else if (unit && COUNT_UNITS.has(unit)) {
      dimension = "count";
    } else if (unit && DISTANCE_UNITS.has(unit)) {
      dimension = "distance";
    }
    tokens.push({ value, dimension, start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

/** Rounded values agree when they are within rounding distance: the
 * answers round aggressively ("約", "≈"), so the gate allows a relative
 * 2% or an absolute half unit, whichever is larger. A digit slip (10x) or
 * a wrong-direction division is far outside this band. */
function numbersAgree(computed: number, stated: number): boolean {
  if (!Number.isFinite(computed) || !Number.isFinite(stated)) return false;
  const diff = Math.abs(computed - stated);
  const scale = Math.max(Math.abs(computed), Math.abs(stated));
  return diff <= Math.max(0.5, scale * 0.02);
}

function roundForDetail(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Formula results stated as a percent need a tolerance in percentage
 * points, not in answer units: the shared half-unit floor of
 * numbersAgree (0.5) would wave through a stated 20% for a computed
 * 0.50 (round 3 BP-5: "1,500 ÷ 3,000" labelled 20%). Half a percentage
 * point (0.005) is the same half-unit rule expressed for rates, and
 * honest roundings (1/6 stated as 17%) stay inside it. */
function formulaResultsAgree(computed: number, stated: number, statedToken: NumToken): boolean {
  if (statedToken.dimension !== "ratio") return numbersAgree(computed, stated);
  if (!Number.isFinite(computed) || !Number.isFinite(stated)) return false;
  const diff = Math.abs(computed - stated);
  const scale = Math.max(Math.abs(computed), Math.abs(stated));
  return diff <= Math.max(0.005, scale * 0.02);
}

// ---------------------------------------------------------------------------
// 1. Formula check: a line's explicit arithmetic (numbers joined by × / ÷)
// is recomputed and compared with the result the same line states — after
// an equals sign, before a parenthesised formula, or in another cell of
// the same table row.
// ---------------------------------------------------------------------------

const OPERATOR_CHARS = new Set(["×", "÷", "*", "✕"]);

function multiplyDimension(a: Dimension, b: Dimension): Dimension {
  if (a === "ratio") return b;
  if (b === "ratio") return a;
  if (a === "yen" || b === "yen") return "yen";
  if (a === "distance" || b === "distance") return "distance";
  if (a === "count" || b === "count") return "count";
  return "plain";
}

function divideDimension(a: Dimension, b: Dimension): Dimension {
  if (b === "ratio") return a;
  if (a === b) return "plain";
  if (b === "plain") return a;
  return "plain";
}

interface FormulaExpression {
  tokens: readonly NumToken[];
  computed: number;
  dimension: Dimension;
  start: number;
  end: number;
}

function findFormulas(line: string, tokens: readonly NumToken[]): FormulaExpression[] {
  const expressions: FormulaExpression[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    // An expression starts at a token that is not already the continuation
    // of a previous expression on this line.
    if (expressions.some((expr) => expr.tokens.includes(tokens[i]))) continue;
    const chain: NumToken[] = [tokens[i]];
    const ops: string[] = [];
    let cursor = i;
    for (;;) {
      const next = tokens[cursor + 1];
      if (!next) break;
      const between = line.slice(tokens[cursor].end, next.start);
      // Between two operands there must be exactly one operator; a short
      // word prefix on the next operand ("× 月額5万円") is allowed.
      const segment = between.match(/^\s*([×÷*✕])\s*[^\d×÷*|＝=≈]{0,5}$/);
      if (!segment || !OPERATOR_CHARS.has(segment[1])) break;
      ops.push(segment[1]);
      chain.push(next);
      cursor += 1;
    }
    if (ops.length === 0) continue;
    let value = chain[0].value;
    let dimension = chain[0].dimension;
    let valid = true;
    for (let k = 0; k < ops.length; k += 1) {
      const operand = chain[k + 1];
      if (ops[k] === "÷") {
        if (operand.value === 0) { valid = false; break; }
        value /= operand.value;
        dimension = divideDimension(dimension, operand.dimension);
      } else {
        value *= operand.value;
        dimension = multiplyDimension(dimension, operand.dimension);
      }
    }
    if (!valid || !Number.isFinite(value)) continue;
    expressions.push({
      tokens: chain,
      computed: value,
      dimension,
      start: chain[0].start,
      end: chain[chain.length - 1].end,
    });
    i = cursor;
  }
  return expressions;
}

function dimensionAccepts(computed: Dimension, candidate: Dimension): boolean {
  if (computed === "plain") return true;
  if (computed === "yen") return candidate === "yen";
  if (computed === "count") return candidate === "count" || candidate === "plain";
  if (computed === "distance") return candidate === "distance" || candidate === "plain";
  return candidate === "ratio" || candidate === "plain";
}

function resolveStatedResult(
  line: string,
  expr: FormulaExpression,
  tokens: readonly NumToken[],
  consumed: ReadonlySet<NumToken>,
): NumToken | null {
  // (a) An explicit "= N" right after the expression wins. The gap may
  // carry markdown bold markers and spaces ("≈ **2,000件**").
  for (const token of tokens) {
    if (token.start < expr.end || consumed.has(token)) continue;
    const between = line.slice(expr.end, token.start).replace(/[\s*＊]/g, "");
    if (between === "=" || between === "＝" || between === "≈") return token;
    break;
  }
  // (b) Otherwise the closest unconsumed, dimension-compatible number on
  // the same line (the value a parenthesised formula explains, or the
  // result cell of the same table row). A percent equal to one of the
  // expression's own ratio operands is the rate being applied, never the
  // result, and is excluded.
  const ratioOperands = expr.tokens.filter((token) => token.dimension === "ratio").map((token) => token.value);
  let best: NumToken | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const token of tokens) {
    if (consumed.has(token) || !dimensionAccepts(expr.dimension, token.dimension)) continue;
    if (token.dimension === "ratio" && ratioOperands.some((operand) => numbersAgree(operand, token.value))) continue;
    const distance = token.end <= expr.start ? expr.start - token.end : token.start - expr.end;
    if (distance < bestDistance) {
      best = token;
      bestDistance = distance;
    }
  }
  return best;
}

function checkFormulas(lines: readonly string[], violations: OriginBusinessPlanningAuditViolation[]): number {
  let checked = 0;
  for (const line of lines) {
    const tokens = tokenizeLine(line);
    if (tokens.length < 2) continue;
    const expressions = findFormulas(line, tokens);
    if (expressions.length === 0) continue;
    const consumed = new Set<NumToken>();
    for (const expr of expressions) for (const token of expr.tokens) consumed.add(token);
    for (const expr of expressions) {
      const stated = resolveStatedResult(line, expr, tokens, consumed);
      if (!stated) continue;
      checked += 1;
      if (!formulaResultsAgree(expr.computed, stated.value, stated)) {
        violations.push({
          code: "FORMULA_RESULT_MISMATCH",
          detail: { computed: roundForDetail(expr.computed), stated: roundForDetail(stated.value), dimension: expr.dimension },
        });
      }
    }
  }
  return checked;
}

// ---------------------------------------------------------------------------
// 2. Total check: an explicit total (a 合計 row in a table, or a "合計：X"
// statement right after a table) must equal the sum of the itemised
// amounts in that table. Collection is scoped to the one table so prose
// repetitions of the same amounts are never double-counted.
// ---------------------------------------------------------------------------

interface TableBlock {
  startLine: number;
  endLine: number;
  rows: readonly (readonly string[])[];
}

function parseTables(lines: readonly string[]): TableBlock[] {
  const tables: TableBlock[] = [];
  let current: { startLine: number; rows: string[][] } | null = null;
  const flush = (endLine: number) => {
    if (current && current.rows.length > 0) {
      tables.push({ startLine: current.startLine, endLine, rows: current.rows });
    }
    current = null;
  };
  lines.forEach((line, index) => {
    if (/^\s*\|/.test(line)) {
      if (!current) current = { startLine: index, rows: [] };
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      current.rows.push(cells);
    } else {
      flush(index - 1);
    }
  });
  flush(lines.length - 1);
  return tables;
}

function firstTokenInCell(cell: string): NumToken | null {
  const tokens = tokenizeLine(cell.replace(/\*/g, ""));
  return tokens.length > 0 ? tokens[0] : null;
}

function sumTableColumn(table: TableBlock, column: number, dimension: Dimension, excludeRow: number): { sum: number; items: number } {
  let sum = 0;
  let items = 0;
  table.rows.forEach((row, rowIndex) => {
    if (rowIndex === excludeRow) return;
    const cell = row[column];
    if (cell === undefined) return;
    const token = firstTokenInCell(cell);
    if (token && token.dimension === dimension) {
      sum += token.value;
      items += 1;
    }
  });
  return { sum, items };
}

function checkTotals(
  lines: readonly string[],
  text: string,
  violations: OriginBusinessPlanningAuditViolation[],
  skips: ProseTotalSkip[],
): number {
  let checked = 0;
  const tables = parseTables(lines);
  const tablesWithOwnTotal = new Set<TableBlock>();
  // Lines whose 合計 statement branch (b) already judged, so the
  // prose branch below never counts the same statement twice.
  const judgedStatementLines = new Set<number>();
  // (a) A 合計 row inside the table.
  for (const table of tables) {
    for (let r = 0; r < table.rows.length; r += 1) {
      const row = table.rows[r];
      if (!row.some((cell) => cell.includes("合計"))) continue;
      for (let c = 0; c < row.length; c += 1) {
        const token = firstTokenInCell(row[c]);
        if (!token || (token.dimension !== "yen" && token.dimension !== "count")) continue;
        const { sum, items } = sumTableColumn(table, c, token.dimension, r);
        if (items < 2) continue;
        checked += 1;
        tablesWithOwnTotal.add(table);
        if (!numbersAgree(sum, token.value)) {
          violations.push({
            code: "TOTAL_SUM_MISMATCH",
            detail: { computedSum: roundForDetail(sum), statedTotal: roundForDetail(token.value), dimension: token.dimension },
          });
        }
      }
    }
  }
  // (b) A "合計：X" statement whose itemisation is the table right before it.
  const totalStatement = /(?:^|\n)[^\n]*?合計[：:]\s*約?\s*/g;
  let match: RegExpExecArray | null;
  while ((match = totalStatement.exec(text)) !== null) {
    const after = text.slice(match.index + match[0].length);
    const tokenMatch = after.match(/^(\d[\d,]*\.?\d*)\s*(億円|万円|千円|円|億|万|件|社|人|校|名|店舗|回)?/);
    if (!tokenMatch) continue;
    const totalKeywordIndex = match.index + match[0].indexOf("合計");
    const statementLine = text.slice(0, totalKeywordIndex).split("\n").length - 1;
    const table = [...tables].reverse().find((t) => t.endLine < statementLine && !tablesWithOwnTotal.has(t));
    if (!table) continue;
    const raw = Number(tokenMatch[1].replace(/,/g, ""));
    const unit = tokenMatch[2];
    const dimension: Dimension = unit && unit in YEN_UNIT_VALUES ? "yen" : unit ? "count" : "plain";
    const stated = unit && unit in YEN_UNIT_VALUES ? raw * YEN_UNIT_VALUES[unit] : raw;
    if (dimension === "plain") continue;
    // The amount column is the one (past the label column) where at least
    // two rows carry an amount of the same dimension.
    for (let c = 1; c < (table.rows[0]?.length ?? 0); c += 1) {
      const { sum, items } = sumTableColumn(table, c, dimension, -1);
      if (items < 2) continue;
      checked += 1;
      judgedStatementLines.add(statementLine);
      if (!numbersAgree(sum, stated)) {
        violations.push({
          code: "TOTAL_SUM_MISMATCH",
          detail: { computedSum: roundForDetail(sum), statedTotal: roundForDetail(stated), dimension },
        });
      }
      break;
    }
  }
  // (c) A prose / bullet "合計 X円" statement (no colon) whose
  // itemisation is the consecutive block in the same heading
  // section (§109 Q3, 2026-12-08: the patrol's "合計 9,580円"
  // over a prose itemisation was invisible to (a) and (b), so
  // the totals count stayed 0 and no violation was ever raised).
  // All of these must hold, or the statement is not judged and
  // the reason is recorded in `skips` instead:
  //  ① an amount follows 合計 directly （は・コロン・「約」 optional);
  //  ② the same section's consecutive block holds 3+ item lines
  //     (2026-12-09 advice §3: two-item shapes stay unjudged);
  //  ③ no subtotal double-count, no "または" alternative, no
  //     budget / limit line mixed in;
  //  ④ per-person amounts and totals never mix (when a line
  //     states its amount as a formula, the formula's result is
  //     the item's amount); a unit-price × headcount line whose
  //     product is not stated is not an amount at all;
  //  ⑤ a range amount is never summed — the statement is not judged.
  // Agreement is exact when the total carries no 約; with 約 it
  // is allowed up to the stated figure's rounding digit (advice
  // §3) — the 2% band of numbersAgree does not apply here.
  const proseTotalRe = /合計\s*[：:は]?\s*(?:1人あたり|1名あたり|一人あたり)?\s*(約)?\s*(\d[\d,]*\.?\d*)\s*(億円|万円|千円|円|億|万|件|社|人|校|名|店舗|回)/g;
  const judgedProseLines = new Set<number>();
  for (let statementLine = 0; statementLine < lines.length; statementLine += 1) {
    const line = lines[statementLine];
    if (/^\s*\|/.test(line)) continue;
    proseTotalRe.lastIndex = 0;
    const proseMatch = proseTotalRe.exec(line);
    if (!proseMatch) continue;
    if (judgedStatementLines.has(statementLine) || judgedProseLines.has(statementLine)) continue;
    judgedProseLines.add(statementLine);
    const approx = proseMatch[1] === "約";
    const raw = Number(proseMatch[2].replace(/,/g, ""));
    const unit = proseMatch[3];
    const stated = unit in YEN_UNIT_VALUES ? raw * YEN_UNIT_VALUES[unit] : raw;
    const dimension: Dimension = unit in YEN_UNIT_VALUES ? "yen" : "count";
    // The item block: consecutive lines above the statement in the
    // same heading section. A heading, a table row, another 合計
    // line, or a blank line ends the block.
    const itemLines: string[] = [];
    for (let index = statementLine - 1; index >= 0; index -= 1) {
      const itemLine = lines[index];
      if (/^\s*#/.test(itemLine) || /^\s*\|/.test(itemLine) || itemLine.includes("合計") || itemLine.trim() === "") break;
      itemLines.unshift(itemLine);
    }
    const perPersonRe = /(?:1人あたり|1名あたり|一人あたり)/;
    let itemCount = 0;
    let perPersonItems = 0;
    let sum = 0;
    let skipReason: ProseTotalSkipReason | null = null;
    for (const itemLine of itemLines) {
      if (itemLine.includes("小計")) { skipReason = "subtotal-present"; break; }
      if (/または|もしくは/.test(itemLine)) { skipReason = "alternative-items"; break; }
      if (/予算|上限/.test(itemLine)) { skipReason = "budget-or-limit-line"; break; }
      if (/〜|～/.test(itemLine) || /[\d,]+\s*(?:円|万円|千円)\s*(?:から|以上|以下)/.test(itemLine)) {
        skipReason = "range-amount";
        break;
      }
      // A formula line contributes its stated result, not its
      // first operand ("500円×3人=1,500円" is a 1,500円 item).
      const formulaResult = itemLine.match(/[＝=]\s*約?\s*(\d[\d,]*\.?\d*)\s*(億円|万円|千円|円|億|万)?/);
      if (formulaResult) {
        const value = Number(formulaResult[1].replace(/,/g, ""));
        const formulaUnit = formulaResult[2];
        sum += formulaUnit && formulaUnit in YEN_UNIT_VALUES ? value * YEN_UNIT_VALUES[formulaUnit] : value;
        itemCount += 1;
        if (perPersonRe.test(itemLine)) perPersonItems += 1;
        continue;
      }
      // A unit-price × headcount line with no stated product
      // ("500円×3人", "1人1,500円×3人") states no amount: the
      // line's figure is a unit price, not the item's amount.
      if (/×/.test(itemLine) && /人/.test(itemLine) && /(円|万円|千円)/.test(itemLine)) {
        skipReason = "unit-price-times-count";
        break;
      }
      const tokens = tokenizeLine(itemLine.replace(/\*/g, "")).filter((token) => token.dimension === dimension);
      if (tokens.length === 0) continue;
      sum += tokens[0].value;
      itemCount += 1;
      if (perPersonRe.test(itemLine)) perPersonItems += 1;
    }
    if (skipReason === null && perPersonItems > 0 && (!perPersonRe.test(line) || perPersonItems < itemCount)) {
      skipReason = "per-person-mix";
    }
    if (skipReason === null && itemCount < 3) skipReason = "too-few-items";
    if (skipReason !== null) {
      skips.push({ reason: skipReason, statedTotal: roundForDetail(stated) });
      continue;
    }
    checked += 1;
    if (!proseTotalsAgree(sum, stated, approx)) {
      violations.push({
        code: "TOTAL_SUM_MISMATCH",
        detail: { computedSum: roundForDetail(sum), statedTotal: roundForDetail(stated), dimension },
      });
    }
  }
  return checked;
}

/** A prose total agrees exactly when it carries no 約; with 約 it
 * may differ by up to half the stated figure's last displayed
 * digit (its rounding digit): 約11,300円 tolerates ±50, 約11,280円
 * tolerates ±0.5 — effectively exact. */
function proseTotalsAgree(sum: number, stated: number, approx: boolean): boolean {
  if (!approx) return sum === stated;
  const integerPart = Math.trunc(Math.abs(stated));
  let trailingZeros = 0;
  let rest = integerPart;
  while (rest > 0 && rest % 10 === 0) {
    trailingZeros += 1;
    rest = Math.floor(rest / 10);
  }
  const tolerance = 0.5 * 10 ** trailingZeros;
  return Math.abs(sum - stated) <= tolerance;
}

// ---------------------------------------------------------------------------
// 3. Breakdown check: a channel/means list that itemises contributions to
// a stage must add up to the required count the answer itself states for
// that stage. Monthly figures are annualised when the answer works on a
// 12-month frame. Fewer than two contributions never fire.
// ---------------------------------------------------------------------------

const STAGE_ALIASES: Record<string, string> = {
  "リード": "リード",
  "商談": "商談",
  "受注": "受注",
  "成約": "受注",
  "購入": "受注",
};
const REQUIRED_COUNT_RE = /必要(?:な)?(リード|商談|受注|成約|購入)件?数(?:（[^）]*）)?[：:は]?\s*約?([\d,]+)\s*件/g;
const BREAKDOWN_CONTEXT_RE = /(?:獲得手段|チャネル|流入経路|獲得経路|集客経路)/;
const ANNUAL_COUNT_RE = /(?:年間|12か月で|1年で)\s*約?([\d,]+)\s*件/;
const MONTHLY_COUNT_RE = /月間\s*約?([\d,]+)\s*件/;

function checkBreakdowns(text: string, violations: OriginBusinessPlanningAuditViolation[]): number {
  let checked = 0;
  const required = new Map<string, number>();
  REQUIRED_COUNT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = REQUIRED_COUNT_RE.exec(text)) !== null) {
    const stage = STAGE_ALIASES[match[1]];
    if (stage && !required.has(stage)) required.set(stage, Number(match[2].replace(/,/g, "")));
  }
  if (required.size === 0) return 0;
  const blocks = text.split(/\n\s*\n/);
  for (const block of blocks) {
    if (!BREAKDOWN_CONTEXT_RE.test(block)) continue;
    for (const [stage, requiredCount] of required) {
      if (!block.includes(stage)) continue;
      const contributions: number[] = [];
      for (const line of block.split("\n")) {
        const annual = line.match(ANNUAL_COUNT_RE);
        if (annual) {
          contributions.push(Number(annual[1].replace(/,/g, "")));
          continue;
        }
        const monthly = line.match(MONTHLY_COUNT_RE);
        if (monthly && text.includes("12か月")) contributions.push(Number(monthly[1].replace(/,/g, "")) * 12);
      }
      if (contributions.length < 2) continue;
      checked += 1;
      const sum = contributions.reduce((acc, value) => acc + value, 0);
      if (!numbersAgree(sum, requiredCount)) {
        violations.push({
          code: "BREAKDOWN_SUM_MISMATCH",
          detail: { stage, computedSum: sum, statedTotal: requiredCount },
        });
      }
    }
  }
  return checked;
}

// ---------------------------------------------------------------------------
// 4. Funnel check: when a stage-to-stage rate is stated with its pair
// (「（リードから購入）」, an arrow pair, or the fixed named rates
// 成約率 = 商談→受注 / 商談化率 = リード→商談) and both stage counts are
// stated, input × rate must reproduce the output count. Aspirational
// rates ("引き上げる余地" etc.) are improvement talk, not the plan's
// operating rates, and are skipped; a missing stage count never fires.
// ---------------------------------------------------------------------------

const FUNNEL_STAGE_COUNT_PATTERNS: readonly ((text: string) => Map<string, number>)[] = [
  (text) => collectStageCounts(text, /必要(?:な)?(リード|商談|受注|成約|購入)件?数(?:（[^）]*）)?[：:は]?\s*約?([\d,]+)\s*件/g),
  (text) => collectStageCounts(text, /(リード|商談|受注|成約|購入)(?:獲得)?件?数[：:＝=]\s*約?([\d,]+)\s*件/g),
  (text) => collectStageCounts(text, /([\d,]+)\s*件の(リード|商談|受注|成約|購入)/g, true),
  (text) => collectStageCounts(text, /([\d,]+)\s*件(リード|商談|受注|成約|購入)/g, true),
  (text) => collectStageCounts(text, /(リード|商談|受注|成約|購入)[^。\n|]{0,10}?([\d,]+)\s*件/g),
];

function collectStageCounts(text: string, pattern: RegExp, valueFirst = false): Map<string, number> {
  const found = new Map<string, number>();
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    // A monthly flow figure ("月間250件のリード") is a per-month rate of
    // acquisition, not the stage's total count; value-first patterns skip
    // it so a channel bullet can never pose as the funnel total.
    if (valueFirst && /(?:月間|月)\s*$/.test(text.slice(0, match.index))) continue;
    const stage = STAGE_ALIASES[valueFirst ? match[2] : match[1]];
    const value = Number((valueFirst ? match[1] : match[2]).replace(/,/g, ""));
    if (stage && Number.isFinite(value) && !found.has(stage)) found.set(stage, value);
  }
  return found;
}

function extractStageCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const pattern of FUNNEL_STAGE_COUNT_PATTERNS) {
    for (const [stage, value] of pattern(text)) {
      if (!counts.has(stage)) counts.set(stage, value);
    }
  }
  return counts;
}

interface StatedRate {
  from: string;
  to: string;
  rate: number;
}

const ASPIRATIONAL_RATE_RE = /(?:引き上げ|向上させ|改善|高め|アップさせ|余地)/;
const EXPLICIT_PAIR_RE = /(リード|商談|受注|成約|購入|MQL|SQL)\s*から\s*(リード|商談|受注|成約|購入|MQL|SQL)/;
const ARROW_PAIR_RE = /(リード|商談|受注|成約|購入)\s*(?:→|->)\s*(リード|商談|受注|成約|購入)(?:への)?(?:転換率|率)?[^%\d]{0,16}?(\d+\.?\d*)\s*%/;
const NAMED_RATE_RES: readonly { pattern: RegExp; from: string; to: string }[] = [
  { pattern: /成約率\s*[：:は]?\s*約?\s*(\d+\.?\d*)\s*%/, from: "商談", to: "受注" },
  { pattern: /商談化率\s*[：:は]?\s*約?\s*(\d+\.?\d*)\s*%/, from: "リード", to: "商談" },
];

function extractStatedRates(lines: readonly string[]): StatedRate[] {
  const rates: StatedRate[] = [];
  const push = (from: string, to: string, rawPercent: number) => {
    const fromStage = STAGE_ALIASES[from] ?? from;
    const toStage = STAGE_ALIASES[to] ?? to;
    const rate = rawPercent / 100;
    if (rate <= 0 || rate > 1) return;
    if (!rates.some((r) => r.from === fromStage && r.to === toStage && r.rate === rate)) {
      rates.push({ from: fromStage, to: toStage, rate });
    }
  };
  for (const line of lines) {
    if (ASPIRATIONAL_RATE_RE.test(line)) continue;
    const pair = line.match(EXPLICIT_PAIR_RE);
    if (pair) {
      // The rate belonging to an explicit pair is the percent closest to
      // the pair label on the same line.
      const percents = [...line.matchAll(/(\d+\.?\d*)\s*%/g)];
      const labelIndex = pair.index ?? 0;
      let best: number | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const percent of percents) {
        const distance = Math.abs((percent.index ?? 0) - labelIndex);
        if (distance < bestDistance) {
          best = Number(percent[1]);
          bestDistance = distance;
        }
      }
      if (best !== null) push(pair[1], pair[2], best);
    }
    const arrow = line.match(ARROW_PAIR_RE);
    if (arrow) push(arrow[1], arrow[2], Number(arrow[3]));
    for (const named of NAMED_RATE_RES) {
      const namedMatch = line.match(named.pattern);
      if (namedMatch) push(named.from, named.to, Number(namedMatch[1]));
    }
  }
  return rates;
}

function checkFunnel(text: string, lines: readonly string[], violations: OriginBusinessPlanningAuditViolation[]): number {
  let checked = 0;
  const counts = extractStageCounts(text);
  if (counts.size < 2) return 0;
  for (const rate of extractStatedRates(lines)) {
    const input = counts.get(rate.from);
    const output = counts.get(rate.to);
    if (input === undefined || output === undefined) continue;
    checked += 1;
    const computed = input * rate.rate;
    if (!numbersAgree(computed, output)) {
      violations.push({
        code: "FUNNEL_RATE_MISMATCH",
        detail: {
          stageFrom: rate.from,
          stageTo: rate.to,
          rate: roundForDetail(rate.rate),
          inputCount: input,
          computedOutput: roundForDetail(computed),
          statedOutput: output,
        },
      });
    }
  }
  return checked;
}

// ---------------------------------------------------------------------------
// 5. Population share check: inside one block, a count explicitly marked
// as the population ("…を対象に"), a share percent, and a count explicitly
// presented as derived from that population ("潜在需要は…") must satisfy
// population × share (or its complement) = derived count.
// ---------------------------------------------------------------------------

const POPULATION_BASE_RE = /([\d,]+)\s*(件|社|人|校|名|店舗)(?:を対象に|を母数に|が全体|の総数)/;
const POPULATION_DERIVED_RE = /(?:潜在需要|需要|該当数|相当数)[はが]?\s*約?\s*([\d,]+)\s*(件|社|人|校|名|店舗)/;
const PERCENT_RE = /(\d+\.?\d*)\s*%/g;

function checkPopulationShares(text: string, violations: OriginBusinessPlanningAuditViolation[]): number {
  let checked = 0;
  for (const block of text.split(/\n\s*\n/)) {
    const base = block.match(POPULATION_BASE_RE);
    const derived = block.match(POPULATION_DERIVED_RE);
    if (!base || !derived || base[2] !== derived[2]) continue;
    const percents = [...block.matchAll(PERCENT_RE)].map((m) => Number(m[1]) / 100).filter((p) => p > 0 && p < 1);
    if (percents.length === 0) continue;
    checked += 1;
    const baseValue = Number(base[1].replace(/,/g, ""));
    const derivedValue = Number(derived[1].replace(/,/g, ""));
    const candidates = new Set<number>();
    for (const p of percents) {
      candidates.add(baseValue * p);
      candidates.add(baseValue * (1 - p));
    }
    if (![...candidates].some((candidate) => numbersAgree(candidate, derivedValue))) {
      violations.push({
        code: "POPULATION_SHARE_MISMATCH",
        detail: {
          base: baseValue,
          statedDerived: derivedValue,
          shares: [...new Set(percents.map(roundForDetail))],
        },
      });
    }
  }
  return checked;
}

// ---------------------------------------------------------------------------
// 6. Currency-mix check: a plan whose goal is stated in yen but whose
// derivation (a backcast line carrying a formula or a revenue keyword)
// runs in dollars, with no conversion basis anywhere in the answer,
// mixes two currencies that cannot be compared as stated (round 3
// BP-4: a ¥1,000,000 monthly ARR goal backed out as 200 × $500 =
// $100,000). A dollar figure that is merely mentioned (a tool price)
// never fires: a derivation line is required, and any conversion
// vocabulary (換算・為替・ドル円) suppresses the check entirely.
// ---------------------------------------------------------------------------

const CURRENCY_CONVERSION_RE = /(?:換算|為替|ドル円|円ドル)/;
const YEN_AMOUNT_RE = /\d[\d,]*\.?\d*\s*(?:億円|万円|千円|円)/g;
const DOLLAR_AMOUNT_RE = /\$\s*\d[\d,]*\.?\d*|\d[\d,]*\.?\d*\s*(?:ドル|USD)/g;
const DOLLAR_AMOUNT_PRESENT_RE = /\$\s*\d|\d[\d,]*\.?\d*\s*(?:ドル|USD)/;
const DERIVATION_LINE_RE = /(?:×|÷|=|＝|≈|ARR|売上|収益|合計|逆算|Backcast)/;

function checkCurrencyMix(text: string, violations: OriginBusinessPlanningAuditViolation[]): number {
  if (CURRENCY_CONVERSION_RE.test(text)) return 0;
  const yenAmounts = text.match(YEN_AMOUNT_RE)?.length ?? 0;
  const dollarAmounts = text.match(DOLLAR_AMOUNT_RE)?.length ?? 0;
  if (yenAmounts === 0 || dollarAmounts === 0) return 0;
  const derived = text
    .split("\n")
    .some((line) => DOLLAR_AMOUNT_PRESENT_RE.test(line) && DERIVATION_LINE_RE.test(line));
  if (!derived) return 0;
  violations.push({
    code: "MIXED_CURRENCY",
    detail: { yenAmounts, dollarAmounts },
  });
  return 1;
}

// ---------------------------------------------------------------------------
// 7. Past-deadline check: an explicit calendar date (YYYY年M月D日 or
// YYYY-MM-DD) on a deadline line (期限・締切・までに) that is already
// past cannot be a plan deadline (round 3 BP-2/BP-7 carried 2024–2025
// deadlines). The detector needs the current date, so it only runs
// when the caller supplies one; dates are compared as Asia/Tokyo
// calendar days, and a deadline of today is not past. Mentions of past
// dates without deadline context (a results report) never fire.
// ---------------------------------------------------------------------------

const FULL_DATE_RES: readonly RegExp[] = [
  /(\d{4})年(\d{1,2})月(\d{1,2})日/g,
  /(\d{4})[-/‐‑‒–—](\d{1,2})[-/‐‑‒–—](\d{1,2})/g,
];
const DEADLINE_CONTEXT_RE = /(?:期限|締切|デッドライン|までに|まで)/;

function jstCalendarDay(now: Date): readonly [number, number, number] {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return [jst.getUTCFullYear(), jst.getUTCMonth() + 1, jst.getUTCDate()];
}

function checkPastDeadlines(
  lines: readonly string[],
  now: Date,
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  const [todayYear, todayMonth, todayDay] = jstCalendarDay(now);
  let examined = 0;
  const reported = new Set<string>();
  for (const line of lines) {
    if (!DEADLINE_CONTEXT_RE.test(line)) continue;
    for (const pattern of FULL_DATE_RES) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(line)) !== null) {
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        if (month < 1 || month > 12 || day < 1 || day > 31) continue;
        examined += 1;
        const past =
          year < todayYear ||
          (year === todayYear && (month < todayMonth || (month === todayMonth && day < todayDay)));
        const key = `${year}-${month}-${day}`;
        if (past && !reported.has(key)) {
          reported.add(key);
          violations.push({ code: "DEADLINE_PAST", detail: { year, month, day } });
        }
      }
    }
  }
  return examined;
}

// ---------------------------------------------------------------------------
// 7b. Limit-vs-breakdown constraint check (§107 DR-P90, 2026-12-07,
// external design advice A-1): a stated limit and the breakdown it
// governs are compared only when the answer itself makes the relation
// explicit — legs labelled 往路/復路 (a round trip), a 片道 figure
// (doubled for the round trip), or a 合計 figure against the cap.
// Candidate distances that merely coexist (two possible destinations)
// are never summed: without a leg/total label there is no relation to
// check, and the figures stay unchecked rather than guessed at. A
// limit whose own line says 片道 governs a single leg, not the total.
// The same shapes are checked for durations, parsed statement by
// statement into minutes (see the tokenizer note in §1 for why
// durations are not normalised inside free formulas). Exceeding the
// limit by more than the shared agreement band (max(0.5, 2%)) fires;
// sitting exactly at or under the limit never does.
// ---------------------------------------------------------------------------

const KM_CAPTURE = "(\\d[\\d,]*\\.?\\d*)\\s*(?:km|キロメートル|キロ)";
const DURATION_CAPTURE = "((?:\\d[\\d,]*\\.?\\d*\\s*時間(?:\\s*\\d[\\d,]*\\.?\\d*\\s*分)?|\\d[\\d,]*\\.?\\d*\\s*分))";

function parseDurationMinutes(raw: string): number | null {
  const hours = raw.match(/(\d[\d,]*\.?\d*)\s*時間/);
  const minutes = raw.match(/(\d[\d,]*\.?\d*)\s*分/);
  if (!hours && !minutes) return null;
  const total =
    (hours ? Number(hours[1].replace(/,/g, "")) * 60 : 0) +
    (minutes ? Number(minutes[1].replace(/,/g, "")) : 0);
  return Number.isFinite(total) ? total : null;
}

type LegKind = "outbound" | "return" | "oneway";

interface LimitSpec {
  dimension: "distance" | "duration";
  limitPatterns: readonly RegExp[];
  legPatterns: readonly { leg: LegKind; pattern: RegExp }[];
  totalPatterns: readonly RegExp[];
  parse: (raw: string) => number | null;
  limitKey: string;
  sumKey: string;
}

const LIMIT_SPECS: readonly LimitSpec[] = [
  {
    dimension: "distance",
    limitPatterns: [
      new RegExp(`(?:上限|最大)[^。\\n]{0,16}?${KM_CAPTURE}`, "g"),
      new RegExp(`${KM_CAPTURE}\\s*(?:以内|以下)`, "g"),
    ],
    legPatterns: [
      { leg: "outbound", pattern: new RegExp(`往路[^。\\n]{0,12}?${KM_CAPTURE}`, "g") },
      { leg: "return", pattern: new RegExp(`復路[^。\\n]{0,12}?${KM_CAPTURE}`, "g") },
      { leg: "oneway", pattern: new RegExp(`片道[^。\\n]{0,12}?${KM_CAPTURE}`, "g") },
      { leg: "outbound", pattern: new RegExp(`${KM_CAPTURE}[^。\\n]{0,6}?往路`, "g") },
      { leg: "return", pattern: new RegExp(`${KM_CAPTURE}[^。\\n]{0,6}?復路`, "g") },
      { leg: "oneway", pattern: new RegExp(`${KM_CAPTURE}[^。\\n]{0,6}?片道`, "g") },
    ],
    totalPatterns: [
      new RegExp(`合計[^。\\n]{0,8}?${KM_CAPTURE}`, "g"),
      new RegExp(`${KM_CAPTURE}[^。\\n]{0,6}?合計`, "g"),
    ],
    parse: (raw) => {
      const value = Number(raw.replace(/,/g, ""));
      return Number.isFinite(value) ? value : null;
    },
    limitKey: "limitKm",
    sumKey: "sumKm",
  },
  {
    dimension: "duration",
    limitPatterns: [
      new RegExp(`(?:上限|最大)[^。\\n]{0,16}?${DURATION_CAPTURE}`, "g"),
      new RegExp(`${DURATION_CAPTURE}\\s*(?:以内|以下)`, "g"),
    ],
    legPatterns: [
      { leg: "outbound", pattern: new RegExp(`往路[^。\\n]{0,12}?${DURATION_CAPTURE}`, "g") },
      { leg: "return", pattern: new RegExp(`復路[^。\\n]{0,12}?${DURATION_CAPTURE}`, "g") },
      { leg: "oneway", pattern: new RegExp(`片道[^。\\n]{0,12}?${DURATION_CAPTURE}`, "g") },
      { leg: "outbound", pattern: new RegExp(`${DURATION_CAPTURE}[^。\\n]{0,6}?往路`, "g") },
      { leg: "return", pattern: new RegExp(`${DURATION_CAPTURE}[^。\\n]{0,6}?復路`, "g") },
      { leg: "oneway", pattern: new RegExp(`${DURATION_CAPTURE}[^。\\n]{0,6}?片道`, "g") },
    ],
    totalPatterns: [
      new RegExp(`合計[^。\\n]{0,8}?${DURATION_CAPTURE}`, "g"),
      new RegExp(`${DURATION_CAPTURE}[^。\\n]{0,6}?合計`, "g"),
    ],
    parse: parseDurationMinutes,
    limitKey: "limitMinutes",
    sumKey: "sumMinutes",
  },
];

function collectMatches(patterns: readonly RegExp[], text: string, parse: (raw: string) => number | null): number[] {
  const values: number[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = parse(match[1]);
      if (value !== null && value > 0 && !values.includes(value)) values.push(value);
    }
  }
  return values;
}

function checkLimitConstraints(
  lines: readonly string[],
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  const text = lines.join("\n");
  let compared = 0;
  for (const spec of LIMIT_SPECS) {
    // Limits are collected per line: the line's own wording （片道)
    // fixes what the limit governs.
    const limits: { value: number; oneWay: boolean }[] = [];
    for (const line of lines) {
      for (const value of collectMatches(spec.limitPatterns, line, spec.parse)) {
        const entry = { value, oneWay: line.includes("片道") };
        if (!limits.some((limit) => limit.value === entry.value && limit.oneWay === entry.oneWay)) limits.push(entry);
      }
    }
    if (limits.length === 0) continue;
    const legs = new Map<LegKind, number>();
    for (const { leg, pattern } of spec.legPatterns) {
      if (legs.has(leg)) continue;
      const values = collectMatches([pattern], text, spec.parse);
      if (values.length > 0) legs.set(leg, values[0]);
    }
    const totals = collectMatches(spec.totalPatterns, text, spec.parse);
    const outbound = legs.get("outbound");
    const returning = legs.get("return");
    const oneway = legs.get("oneway");
    const roundTrip = outbound !== undefined && returning !== undefined ? outbound + returning : oneway !== undefined ? oneway * 2 : null;
    for (const limit of limits) {
      const candidates: { sum: number; relation: string }[] = [];
      if (limit.oneWay) {
        for (const [leg, value] of legs) candidates.push({ sum: value, relation: leg });
      } else {
        if (roundTrip !== null) candidates.push({ sum: roundTrip, relation: "round-trip" });
        for (const total of totals) candidates.push({ sum: total, relation: "total" });
      }
      for (const candidate of candidates) {
        compared += 1;
        const excess = candidate.sum - limit.value;
        if (excess > Math.max(0.5, limit.value * 0.02)) {
          violations.push({
            code: "DISTANCE_LIMIT_EXCEEDED",
            detail: {
              dimension: spec.dimension,
              relation: candidate.relation,
              [spec.limitKey]: roundForDetail(limit.value),
              [spec.sumKey]: roundForDetail(candidate.sum),
            },
          });
          break;
        }
      }
    }
  }
  return compared;
}

const LIMIT_SCOPE_MARKERS: readonly { marker: string; oneWay: boolean }[] = [
  { marker: "片道", oneWay: true },
  { marker: "往復", oneWay: false },
  { marker: "合計", oneWay: false },
];

/** D2 (§107 form B, 2026-12-09 — shadow only): the enforced
 * check above decides what a limit governs from its whole line
 * (any 片道 anywhere makes it one-way), so "片道約80kmで、往復
 * 合計約100km以内に収まります" compares one leg (80) against
 * the limit (100) and passes, while the round trip (160) exceeds
 * it. This check re-reads the limit's scope from the markers
 * nearest the limit value (24 characters back) and fires only
 * where that reading disagrees with the line reading AND the
 * enforced check would miss it — a leg already over the limit
 * is the enforced check's own catch, not this one's. The scope
 * rule itself is never changed for the enforced item here. */
function checkRoundTripLimits(
  lines: readonly string[],
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  const text = lines.join("\n");
  let examined = 0;
  let indeterminate = 0;
  const reported = new Set<string>();
  for (const spec of LIMIT_SPECS) {
    const legs = new Map<LegKind, number>();
    for (const { leg, pattern } of spec.legPatterns) {
      if (legs.has(leg)) continue;
      const values = collectMatches([pattern], text, spec.parse);
      if (values.length > 0) legs.set(leg, values[0]);
    }
    const outbound = legs.get("outbound");
    const returning = legs.get("return");
    const oneway = legs.get("oneway");
    const roundTrip = outbound !== undefined && returning !== undefined
      ? outbound + returning
      : oneway !== undefined
        ? oneway * 2
        : null;
    for (const line of lines) {
      if (!line.includes("片道")) continue;
      for (const pattern of spec.limitPatterns) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(line)) !== null) {
          const value = spec.parse(match[1]);
          if (value === null || value <= 0) continue;
          const valueStart = match.index + match[0].indexOf(match[1]);
          const windowStart = Math.max(0, valueStart - 24);
          const window = line.slice(windowStart, valueStart);
          let scope: { marker: string; oneWay: boolean; index: number } | null = null;
          for (const { marker, oneWay } of LIMIT_SCOPE_MARKERS) {
            const index = window.lastIndexOf(marker);
            if (index !== -1 && (scope === null || index > scope.index)) {
              scope = { marker, oneWay, index };
            }
          }
          // The line reading says one-way (the line holds 片道);
          // only a round-trip neighbourhood disagrees with it.
          if (!scope || scope.oneWay) continue;
          if (roundTrip === null) {
            indeterminate += 1;
            continue;
          }
          examined += 1;
          // A leg already over the limit is the enforced check's
          // catch: this check measures only what it misses.
          if ([...legs.values()].some((leg) => leg - value > Math.max(0.5, value * 0.02))) continue;
          const key = `${spec.dimension}|${value}`;
          if (roundTrip - value > Math.max(0.5, value * 0.02) && !reported.has(key)) {
            reported.add(key);
            violations.push({
              code: "ROUND_TRIP_LIMIT_EXCEEDED",
              detail: {
                dimension: spec.dimension,
                relation: "round-trip",
                [spec.limitKey]: roundForDetail(value),
                [spec.sumKey]: roundForDetail(roundTrip),
              },
            });
          }
        }
      }
    }
  }
  return { examined, indeterminate };
}

// ---------------------------------------------------------------------------
// 7c. Deadline-label check (§107 DR-P90, 2026-12-07, external design
// advice A-2): a full calendar date carrying a relative label
// （「2026-12-15（1週間以内）」) makes a claim about the distance
// between the date and the base day (the audit's `now`, the same base
// the past-deadline check uses). The label definitions are fixed:
// N日以内 = 0..N days after the base day; N週間以内 = 0..7N days;
// N日前 = exactly N days before; N日後 = exactly N days after;
// N週間前/後 = exactly 7N days before/after. A date that satisfies
// its label never fires — 2026-12-10 labelled 2週間以内 is 3 days
// after a 2026-12-07 base and is consistent (the weekly report's
// first reading of it as an error was itself wrong; see the
// register). A month-based label （Nか月以内) cannot be mapped to an
// exact day count, so it is reported as unverifiable rather than
// passed in silence. Only date+label pairs on one line are examined;
// the label is the deadline context by construction.
// ---------------------------------------------------------------------------

const DEADLINE_LABEL_DEFINED_RE = /(\d+)\s*(日|週間)\s*(以内|前|後)/g;
const DEADLINE_LABEL_MONTH_RE = /(\d+)\s*(?:か月|ヶ月)\s*(?:以内|前|後)/g;

function dayNumber(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) / 86400000;
}

/** A month-day without a year ("1月9日", "12月16日"). The year is
 * the nearest one on or after the JST today that holds the date
 * (2026-12-09 advice §1A); a line whose wording places the date
 * in the past （昨年/去年/前回/過去/でした/だった/行きました/
 * 行った) cannot be resolved that way and is indeterminate. */
const YEARLESS_DATE_RE = /(\d{1,2})月(\d{1,2})日/g;
const PAST_CONTEXT_RE = /(昨年|去年|前回|過去|でした|だった|行きました|行った)/;

function resolveYearlessDate(month: number, day: number, now: Date | undefined): number | null {
  if (!now) return null;
  const [todayYear, todayMonth, todayDay] = jstCalendarDay(now);
  const today = dayNumber(todayYear, todayMonth, todayDay);
  for (const year of [todayYear, todayYear + 1]) {
    if (dayNumber(year, month, day) >= today) return year;
  }
  return todayYear + 1;
}

function checkDeadlineLabels(
  lines: readonly string[],
  now: Date,
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  const [baseYear, baseMonth, baseDay] = jstCalendarDay(now);
  const base = dayNumber(baseYear, baseMonth, baseDay);
  let examined = 0;
  const reported = new Set<string>();
  for (const line of lines) {
    const dates: { year: number; month: number; day: number; index: number }[] = [];
    for (const pattern of FULL_DATE_RES) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(line)) !== null) {
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        if (month < 1 || month > 12 || day < 1 || day > 31) continue;
        dates.push({ year, month, day, index: match.index });
      }
    }
    if (dates.length === 0) continue;
    const labels: { text: string; n: number; unit: "日" | "週間"; suffix: string; index: number }[] = [];
    DEADLINE_LABEL_DEFINED_RE.lastIndex = 0;
    let labelMatch: RegExpExecArray | null;
    while ((labelMatch = DEADLINE_LABEL_DEFINED_RE.exec(line)) !== null) {
      labels.push({
        text: labelMatch[0].replace(/\s/g, ""),
        n: Number(labelMatch[1]),
        unit: labelMatch[2] as "日" | "週間",
        suffix: labelMatch[3],
        index: labelMatch.index,
      });
    }
    const monthLabels: { text: string; index: number }[] = [];
    DEADLINE_LABEL_MONTH_RE.lastIndex = 0;
    while ((labelMatch = DEADLINE_LABEL_MONTH_RE.exec(line)) !== null) {
      monthLabels.push({ text: labelMatch[0].replace(/\s/g, ""), index: labelMatch.index });
    }
    if (labels.length === 0 && monthLabels.length === 0) continue;
    for (const date of dates) {
      const nearest = <T extends { index: number }>(items: readonly T[]): T | null => {
        let best: T | null = null;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const item of items) {
          const distance = Math.abs(item.index - date.index);
          if (distance < bestDistance) {
            best = item;
            bestDistance = distance;
          }
        }
        return best;
      };
      const defined = nearest(labels);
      const monthly = nearest(monthLabels);
      // A date pairs with its nearest label of either family.
      const useMonthly = monthly !== null && (defined === null || Math.abs(monthly.index - date.index) < Math.abs(defined.index - date.index));
      const key = `${date.year}-${date.month}-${date.day}`;
      if (useMonthly && monthly) {
        examined += 1;
        const dedupe = `${key}|${monthly.text}`;
        if (!reported.has(dedupe)) {
          reported.add(dedupe);
          violations.push({
            code: "DEADLINE_LABEL_UNVERIFIABLE",
            detail: { year: date.year, month: date.month, day: date.day, label: monthly.text },
          });
        }
        continue;
      }
      if (!defined) continue;
      examined += 1;
      const diff = dayNumber(date.year, date.month, date.day) - base;
      const span = defined.unit === "週間" ? defined.n * 7 : defined.n;
      const consistent =
        defined.suffix === "以内"
          ? diff >= 0 && diff <= span
          : defined.suffix === "前"
            ? diff === -span
            : diff === span;
      const dedupe = `${key}|${defined.text}`;
      if (!consistent && !reported.has(dedupe)) {
        reported.add(dedupe);
        violations.push({
          code: "DEADLINE_LABEL_MISMATCH",
          detail: {
            year: date.year,
            month: date.month,
            day: date.day,
            label: defined.text,
            daysFromBase: diff,
          },
        });
      }
    }
  }
  return examined;
}

/** D1 (§107 form B, 2026-12-09 — shadow only): the same
 * date+label judgment, but over the REQUEST text. The enforced
 * check above reads only the answer, so a request that itself
 * mislabels its deadline ("2026年12月16日（1週間以内）" is 8
 * days after a 2026-12-08 base) was invisible: examined was 0
 * while the defect sat in the request. This check never touches
 * the enforced item — it reports under its own code, and a
 * month-based label is indeterminate (the same reason the
 * enforced check reports it unverifiable, counted here instead
 * of raised). Year-less request dates resolve like answer dates. */
function checkRequestDeadlineLabels(
  requestText: string | undefined,
  now: Date | undefined,
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  if (!requestText || !now) return { examined: 0, indeterminate: 0 };
  const [baseYear, baseMonth, baseDay] = jstCalendarDay(now);
  const base = dayNumber(baseYear, baseMonth, baseDay);
  let examined = 0;
  let indeterminate = 0;
  const reported = new Set<string>();
  for (const line of requestText.split("\n")) {
    const mentions = datedMentionsInLine(line, now);
    indeterminate += mentions.indeterminate;
    if (mentions.dates.length === 0) continue;
    const labels: { text: string; n: number; unit: "日" | "週間"; suffix: string; index: number }[] = [];
    DEADLINE_LABEL_DEFINED_RE.lastIndex = 0;
    let labelMatch: RegExpExecArray | null;
    while ((labelMatch = DEADLINE_LABEL_DEFINED_RE.exec(line)) !== null) {
      labels.push({
        text: labelMatch[0].replace(/\s/g, ""),
        n: Number(labelMatch[1]),
        unit: labelMatch[2] as "日" | "週間",
        suffix: labelMatch[3],
        index: labelMatch.index,
      });
    }
    const monthLabels: { text: string; index: number }[] = [];
    DEADLINE_LABEL_MONTH_RE.lastIndex = 0;
    while ((labelMatch = DEADLINE_LABEL_MONTH_RE.exec(line)) !== null) {
      monthLabels.push({ text: labelMatch[0].replace(/\s/g, ""), index: labelMatch.index });
    }
    if (labels.length === 0 && monthLabels.length === 0) continue;
    for (const date of mentions.dates) {
      const nearest = <T extends { index: number }>(items: readonly T[]): T | null => {
        let best: T | null = null;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const item of items) {
          const distance = Math.abs(item.index - date.index);
          if (distance < bestDistance) {
            best = item;
            bestDistance = distance;
          }
        }
        return best;
      };
      const defined = nearest(labels);
      const monthly = nearest(monthLabels);
      const useMonthly = monthly !== null && (defined === null || Math.abs(monthly.index - date.index) < Math.abs(defined.index - date.index));
      const key = `${date.year}-${date.month}-${date.day}`;
      if (useMonthly && monthly) {
        indeterminate += 1;
        continue;
      }
      if (!defined) continue;
      examined += 1;
      const diff = dayNumber(date.year, date.month, date.day) - base;
      const span = defined.unit === "週間" ? defined.n * 7 : defined.n;
      const consistent =
        defined.suffix === "以内"
          ? diff >= 0 && diff <= span
          : defined.suffix === "前"
            ? diff === -span
            : diff === span;
      const dedupe = `${key}|${defined.text}`;
      if (!consistent && !reported.has(dedupe)) {
        reported.add(dedupe);
        violations.push({
          code: "REQUEST_DEADLINE_LABEL_MISMATCH",
          detail: {
            year: date.year,
            month: date.month,
            day: date.day,
            label: defined.text,
            daysFromBase: diff,
            ...(date.yearEstimated ? { yearSource: "estimated" } : {}),
          },
        });
      }
    }
  }
  return { examined, indeterminate };
}

// ---------------------------------------------------------------------------
// §109 (2026-12-08, external design advice, §107 round 5; refined
// 2026-12-09 to the round-5 advice): the daily patrol's outing-plan
// answer carried defect classes the audit could not see — a weekday
// that did not match its date, a weekday itinerary against a weekend
// request, leg times that did not add up to the stated total, an
// average speed inconsistent with the legs' own distance and
// duration, and an unassigned family role presented as fact. The
// checks below are detection-only and SHADOW-ONLY by construction:
// their codes belong to new items pinned to shadow (see
// SHADOW_PINNED_AUDIT_ITEMS), so they resolve to shadow under
// every env and can never alter or annotate an answer until their
// items are approved and unpinned. The prose-total branch (c) in
// checkTotals above is the same round's fix for the shape hole —
// it reuses TOTAL_SUM_MISMATCH, which already belongs to
// formula-figures (shadow in production). The two diagnosed gaps
// that are NOT weekday/date/leg/speed/prose/role live near the
// checks they shadow: checkRequestDeadlineLabels (D1, after
// checkDeadlineLabels) and checkRoundTripLimits (D2, after
// checkLimitConstraints).
// ---------------------------------------------------------------------------

const WEEKDAY_KANJI: readonly string[] = ["日", "月", "火", "水", "木", "金", "土"];
const WEEKDAY_NAMES: readonly string[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** The weekday of a calendar date, computed as a pure calendar day
 * (no timezone involved — the date is the claim, not an instant). */
function weekdayOfDate(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

interface DatedMention {
  year: number;
  month: number;
  day: number;
  index: number;
  end: number;
  /** The year was estimated from a year-less date (2026-12-09
   * advice §1A): the nearest year on or after the JST today. */
  yearEstimated?: boolean;
}

function datesInLine(line: string): DatedMention[] {
  const dates: DatedMention[] = [];
  for (const pattern of FULL_DATE_RES) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(line)) !== null) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      if (month < 1 || month > 12 || day < 1 || day > 31) continue;
      dates.push({ year, month, day, index: match.index, end: match.index + match[0].length });
    }
  }
  return dates.sort((a, b) => a.index - b.index);
}

/** Full dates plus year-less dates in one line. A year-less date
 * resolves to the nearest year on or after the JST today
 * (resolveYearlessDate); when the line's wording places it in
 * the past, or no base date was supplied, it is indeterminate
 * instead of guessed. Full dates already covered by datesInLine
 * are not re-read as year-less (their month-day would match the
 * year-less pattern inside "2026年12月16日" — the overlap is
 * skipped by position). */
function datedMentionsInLine(
  line: string,
  now: Date | undefined,
): { dates: DatedMention[]; indeterminate: number } {
  const dates = datesInLine(line);
  let indeterminate = 0;
  const pastContext = PAST_CONTEXT_RE.test(line);
  YEARLESS_DATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = YEARLESS_DATE_RE.exec(line)) !== null) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    // Inside a full date ("2026年12月16日" holds "12月16日").
    if (dates.some((date) => match.index >= date.index && match.index < date.end)) continue;
    const year = pastContext ? null : resolveYearlessDate(month, day, now);
    if (year === null) {
      indeterminate += 1;
      continue;
    }
    dates.push({ year, month, day, index: match.index, end: match.index + match[0].length, yearEstimated: true });
  }
  return { dates: dates.sort((a, b) => a.index - b.index), indeterminate };
}

/** 1. A date carrying a weekday label must agree with the calendar
 * (DATE_WEEKDAY_MISMATCH): every date+weekday pair in the answer
 * is examined. Only the label directly AFTER its date counts, and
 * only 、（（ or whitespace may sit between them (2026-12-09
 * advice §1A) — that is what keeps a premise table's unit cell
 * ("2026年12月16日 | 日") from reading as a Sunday label, the
 * false positive the §107 form-B run showed. A weekday token
 * stands alone as a label — the 日 in 行程日/実施日 is a field
 * name, not a Sunday, and 土 in 土産物 is a souvenir, not a
 * Saturday; "土日" and "平日" are day-type phrases, not weekday
 * labels, so their kanji never pair with a date. The calendar
 * is computed with Date.UTC (no TZ dependence), and a year-less
 * date resolves to the nearest year on or after the JST today,
 * recorded as estimated; a past-context year-less date is
 * indeterminate. */
function checkDateWeekdays(
  lines: readonly string[],
  now: Date | undefined,
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  let examined = 0;
  let indeterminate = 0;
  const reported = new Set<string>();
  const weekdayRe = /([日月火水木金土])(曜日)?/g;
  // Characters that may follow a weekday label (曜 is the start
  // of 土曜; の/に/は let "水曜日に出発" count; the rest are
  // separators or the line end).
  const labelFollowChars = new Set(["曜", "）", ")", "、", "，", ",", " ", "　", "。", ".", "｜", "|", "・", "の", "に", "は"]);
  for (const line of lines) {
    const mentions = datedMentionsInLine(line, now);
    indeterminate += mentions.indeterminate;
    if (mentions.dates.length === 0) continue;
    const tokens: { kanji: string; index: number; end: number }[] = [];
    weekdayRe.lastIndex = 0;
    let tokenMatch: RegExpExecArray | null;
    while ((tokenMatch = weekdayRe.exec(line)) !== null) {
      const kanji = tokenMatch[1];
      const index = tokenMatch.index;
      const end = index + tokenMatch[0].length;
      // Part of a compound day-type phrase, not a weekday label:
      // the kanji is followed by 日 (土日) or preceded by another
      // weekday kanji (土日's 日) or by 平 (平日).
      const before = index > 0 ? line[index - 1] : "";
      const after = end < line.length ? line[end] : "";
      if (after === "日" || WEEKDAY_KANJI.includes(before) || before === "平") continue;
      // Part of another word (土産物's 土): a bare kanji must be
      // followed by a label ending or a separator.
      if (after !== "" && !labelFollowChars.has(after)) continue;
      tokens.push({ kanji, index, end });
    }
    for (const date of mentions.dates) {
      for (const token of tokens) {
        // Directly after the date, separated only by 、（（ or
        // whitespace — nothing else (no pipe, no other word).
        // The entry point normalises 、/， to a half-width comma
        // first, so "," is the form the gap actually takes.
        if (token.index < date.end) continue;
        const gap = line.slice(date.end, token.index);
        if (!/^[、，,（( 　]*$/.test(gap)) continue;
        examined += 1;
        const actual = weekdayOfDate(date.year, date.month, date.day);
        const stated = WEEKDAY_KANJI.indexOf(token.kanji);
        const key = `${date.year}-${date.month}-${date.day}|${token.kanji}`;
        if (stated !== actual && !reported.has(key)) {
          reported.add(key);
          violations.push({
            code: "DATE_WEEKDAY_MISMATCH",
            detail: {
              year: date.year,
              month: date.month,
              day: date.day,
              statedWeekday: WEEKDAY_NAMES[stated],
              actualWeekday: WEEKDAY_NAMES[actual],
              ...(date.yearEstimated ? { yearSource: "estimated" } : {}),
            },
          });
        }
        break;
      }
    }
  }
  return { examined, indeterminate };
}

/** Standalone weekday labels in a line (for the day-type check's
 * weekday-only lines): the same compound guards as the
 * date+weekday check, but a label followed by に/の/は also
 * counts ("土曜日に出発" names Saturday). */
function weekdayLabelsInLine(line: string): { kanji: string; index: number }[] {
  const labels: { kanji: string; index: number }[] = [];
  const weekdayRe = /([日月火水木金土])(曜日)?/g;
  const followChars = new Set(["曜", "）", ")", "、", "，", ",", " ", "　", "。", ".", "｜", "|", "・", "の", "に", "は"]);
  weekdayRe.lastIndex = 0;
  let tokenMatch: RegExpExecArray | null;
  while ((tokenMatch = weekdayRe.exec(line)) !== null) {
    const kanji = tokenMatch[1];
    const index = tokenMatch.index;
    const end = index + tokenMatch[0].length;
    const before = index > 0 ? line[index - 1] : "";
    const after = end < line.length ? line[end] : "";
    if (after === "日" || WEEKDAY_KANJI.includes(before) || before === "平") continue;
    if (after !== "" && !followChars.has(after)) continue;
    labels.push({ kanji, index });
  }
  return labels;
}

type DayTypeConstraint =
  | { kind: "weekend" }
  | { kind: "weekday" }
  | { kind: "weekday-of-week"; day: number };

/** The request's day-type constraint, if it states one. Only
 * "週末・土日・平日・特定の曜日" read as the itinerary's day type
 * count; "週末までに" (a deadline), "週末以外" and "週末は避けて"
 * (avoidances), and "週末明け" do not constrain the itinerary
 * day (2026-12-09 advice §1B). A request that constrains both
 * ways, or not at all, yields no judgment. */
function dayTypeConstraintOf(requestText: string): DayTypeConstraint | null {
  const kinds = new Set<string>();
  let specific: number | null = null;
  const compoundRe = /(週末|土日|平日)(?:は)?(までに|まで|を避けて|以外|でも|明け)?/g;
  let match: RegExpExecArray | null;
  while ((match = compoundRe.exec(requestText)) !== null) {
    if (match[2]) continue;
    kinds.add(match[1] === "平日" ? "weekday" : "weekend");
  }
  // A single named weekday (土曜日に / 日曜の …) constrains the
  // itinerary to that day — only when no compound fired, so a
  // "土日" request is never re-read as a single Saturday.
  if (kinds.size === 0) {
    const weekdayRe = /([日月火水木金土])曜日?(?:に|の|は)/g;
    while ((match = weekdayRe.exec(requestText)) !== null) {
      const before = match.index > 0 ? requestText[match.index - 1] : "";
      const kanji = match[1];
      if (WEEKDAY_KANJI.includes(before) || before === "平") continue;
      specific = WEEKDAY_KANJI.indexOf(kanji);
      kinds.add("specific");
    }
  }
  if (kinds.size !== 1) return null;
  if (kinds.has("weekend")) return { kind: "weekend" };
  if (kinds.has("weekday")) return { kind: "weekday" };
  return specific === null ? null : { kind: "weekday-of-week", day: specific };
}

const ITINERARY_CONTEXT_RE = /(行程|スケジュール|日程|実施日|日付|出発|旅行|プラン|当日)/;
const NON_ITINERARY_CONTEXT_RE = /(予約|期限|締切|申込|受付|〆切|キャンセル|請求|支払|作成日|前日準備)/;

/** 2. The request's day type against the itinerary's dates
 * (PLAN_DAYTYPE_MISMATCH, 2026-12-09 advice §1B): itinerary
 * dates are taken from itinerary headings and 日付/実施日 fields
 * only — a reservation deadline, a creation date, or a
 * prior-day-preparation line is not an itinerary date. The check
 * needs the request text and a base date, like the other
 * date-dependent checks, so it only runs when the caller supplies
 * both; a date with no weekday label is still judged (its weekday
 * comes from the calendar), and a weekday with no date is judged
 * on its own. Neither a date nor a weekday means no judgment.
 * A year-less itinerary date resolves like an answer date. */
function checkPlanDayTypes(
  lines: readonly string[],
  requestText: string | undefined,
  now: Date | undefined,
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  if (!requestText || !now) return { examined: 0, indeterminate: 0 };
  const constraint = dayTypeConstraintOf(requestText);
  if (!constraint) return { examined: 0, indeterminate: 0 };
  let examined = 0;
  let indeterminate = 0;
  const reported = new Set<string>();
  const judge = (weekday: number, key: string, date: DatedMention | null): void => {
    const consistent =
      constraint.kind === "weekend"
        ? weekday === 0 || weekday === 6
        : constraint.kind === "weekday"
          ? weekday >= 1 && weekday <= 5
          : weekday === constraint.day;
    if (!consistent && !reported.has(key)) {
      reported.add(key);
      violations.push({
        code: "PLAN_DAYTYPE_MISMATCH",
        detail: {
          ...(date
            ? {
              year: date.year,
              month: date.month,
              day: date.day,
              ...(date.yearEstimated ? { yearSource: "estimated" } : {}),
            }
            : {}),
          weekday: WEEKDAY_NAMES[weekday],
          constraint: constraint.kind === "weekday-of-week" ? WEEKDAY_NAMES[constraint.day] : constraint.kind,
        },
      });
    }
  };
  for (const line of lines) {
    if (NON_ITINERARY_CONTEXT_RE.test(line)) continue;
    const isItinerary = ITINERARY_CONTEXT_RE.test(line) || /^\s*#{1,6}\s/.test(line);
    if (!isItinerary) continue;
    const mentions = datedMentionsInLine(line, now);
    indeterminate += mentions.indeterminate;
    for (const date of mentions.dates) {
      examined += 1;
      judge(weekdayOfDate(date.year, date.month, date.day), `${date.year}-${date.month}-${date.day}`, date);
    }
    if (mentions.dates.length === 0) {
      for (const label of weekdayLabelsInLine(line)) {
        examined += 1;
        judge(WEEKDAY_KANJI.indexOf(label.kanji), `weekday|${label.kanji}`, null);
      }
    }
  }
  return { examined, indeterminate };
}

interface DisplayedDuration {
  hours: number;
  halfWidthHours: number;
}

/** A duration as written: "1.0h", "2.3時間", "1時間30分", "90分".
 * The half-width is half the displayed precision (1.0h → ±0.05h),
 * widened to ±5% when the figure carries 約 — the interval
 * reading the design fixes for the patrol's legs. */
function parseDisplayedDuration(text: string): DisplayedDuration | null {
  const hourMinute = /約?\s*(\d[\d,]*\.?\d*)\s*時間\s*(\d[\d,]*\.?\d*)\s*分/.exec(text);
  if (hourMinute) {
    const hours = Number(hourMinute[1].replace(/,/g, "")) + Number(hourMinute[2].replace(/,/g, "")) / 60;
    const approx = hourMinute[0].startsWith("約");
    const half = 0.5 / 60;
    return { hours, halfWidthHours: approx ? Math.max(half, hours * 0.05) : half };
  }
  const hour = /約?\s*(\d[\d,]*\.?\d*)\s*(?:時間|h\b)/.exec(text);
  if (hour) {
    const raw = hour[1];
    const value = Number(raw.replace(/,/g, ""));
    const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
    const half = 0.5 * 10 ** -decimals;
    const approx = hour[0].startsWith("約");
    return { hours: value, halfWidthHours: approx ? Math.max(half, value * 0.05) : half };
  }
  const minute = /約?\s*(\d[\d,]*\.?\d*)\s*分/.exec(text);
  if (minute) {
    const value = Number(minute[1].replace(/,/g, "")) / 60;
    const approx = minute[0].startsWith("約");
    const half = 0.5 / 60;
    return { hours: value, halfWidthHours: approx ? Math.max(half, value * 0.05) : half };
  }
  return null;
}

interface DisplayedDistance {
  km: number;
  halfWidthKm: number;
}

function parseDisplayedDistance(text: string): DisplayedDistance | null {
  const match = /約?\s*(\d[\d,]*\.?\d*)\s*(?:km|キロメートル|キロ)/.exec(text);
  if (!match) return null;
  const raw = match[1];
  const value = Number(raw.replace(/,/g, ""));
  const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
  const half = 0.5 * 10 ** -decimals;
  const approx = match[0].startsWith("約");
  return { km: value, halfWidthKm: approx ? Math.max(half, value * 0.05) : half };
}

const LEG_LABELS: readonly { label: string; leg: LegKind }[] = [
  { label: "往路", leg: "outbound" },
  { label: "復路", leg: "return" },
  { label: "片道", leg: "oneway" },
];

/** Leg positions in one line: the duration in the segment after a
 * leg label belongs to that leg (a line may carry both legs). */
function legSegments(line: string): { leg: LegKind; segment: string }[] {
  const positions: { leg: LegKind; index: number }[] = [];
  for (const { label, leg } of LEG_LABELS) {
    let from = 0;
    let found: number;
    while ((found = line.indexOf(label, from)) !== -1) {
      positions.push({ leg, index: found });
      from = found + label.length;
    }
  }
  positions.sort((a, b) => a.index - b.index);
  return positions.map((position, i) => ({
    leg: position.leg,
    segment: line.slice(position.index, i + 1 < positions.length ? positions[i + 1].index : line.length),
  }));
}

/** Stated totals: a 合計 figure, read from the figure after 合計.
 * A total whose own line says it includes a break or a stay
 * （休憩を含む合計) is not comparable with the driving legs and
 * is not judged — it is indeterminate, not agreement. */
function statedTotals<T>(
  lines: readonly string[],
  parse: (text: string) => T | null,
  valueOf: (parsed: T) => number,
): { values: number[]; indeterminate: number } {
  const values: number[] = [];
  let indeterminate = 0;
  for (const line of lines) {
    const totalIndex = line.indexOf("合計");
    if (totalIndex === -1) continue;
    const parsed = parse(line.slice(totalIndex));
    if (!parsed) continue;
    if (/休憩|滞在|観光|食事|見学|含む|込み/.test(line)) {
      indeterminate += 1;
      continue;
    }
    const value = valueOf(parsed);
    if (!values.includes(value)) values.push(value);
  }
  return { values, indeterminate };
}

function legValues<T>(
  lines: readonly string[],
  parse: (text: string) => T | null,
): Map<LegKind, T> {
  const legs = new Map<LegKind, T>();
  for (const line of lines) {
    for (const { leg, segment } of legSegments(line)) {
      if (legs.has(leg)) continue;
      const value = parse(segment);
      if (value) legs.set(leg, value);
    }
  }
  return legs;
}

/** 3. The legs against the stated total (LEG_SUM_MISMATCH,
 * 2026-12-09 advice §2): displayed values are summed as written
 * and compared against the stated total with ONE tolerance on
 * the total — time max(10 minutes, 10% of the total), distance
 * max(5km, 10% of the total). Accumulating a per-leg 約 allowance
 * would swallow the 0.3h gap this check exists to catch, so the
 * tolerance is applied to the total once. Only driving legs of
 * one kind are summed; a one-way leg is doubled. A total that
 * mixes breaks or stays, legs of mixed kinds, or several distinct
 * stated totals are indeterminate, not agreement. */
function checkLegSums(
  lines: readonly string[],
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  let examined = 0;
  let indeterminate = 0;
  const reported = new Set<string>();
  const durationLegs = legValues(lines, parseDisplayedDuration);
  const distanceLegs = legValues(lines, parseDisplayedDistance);
  const sumOf = <T>(
    legs: Map<LegKind, T>,
    valueOf: (parsed: T) => number,
  ): { sum: number; relation: string } | "mixed" | null => {
    const outbound = legs.get("outbound");
    const returning = legs.get("return");
    const oneway = legs.get("oneway");
    if (outbound !== undefined && returning !== undefined && oneway === undefined) {
      return { sum: valueOf(outbound) + valueOf(returning), relation: "round-trip" };
    }
    if (oneway !== undefined && outbound === undefined && returning === undefined) {
      return { sum: valueOf(oneway) * 2, relation: "oneway" };
    }
    if (legs.size === 0) return null;
    return "mixed";
  };
  const compare = (
    dimension: "time" | "distance",
    legSum: { sum: number; relation: string } | "mixed" | null,
    totals: { values: number[]; indeterminate: number },
    toleranceOf: (total: number) => number,
    detailOf: (legSum: number, total: number) => Record<string, string | number>,
  ): void => {
    indeterminate += totals.indeterminate;
    if (legSum === "mixed") {
      indeterminate += 1;
      return;
    }
    if (!legSum) return;
    if (totals.values.length > 1) {
      indeterminate += totals.values.length;
      return;
    }
    for (const total of totals.values) {
      examined += 1;
      if (Math.abs(legSum.sum - total) <= toleranceOf(total)) continue;
      const key = `${dimension}|${legSum.sum}|${total}`;
      if (reported.has(key)) continue;
      reported.add(key);
      violations.push({
        code: "LEG_SUM_MISMATCH",
        detail: { dimension, relation: legSum.relation, ...detailOf(legSum.sum, total) },
      });
    }
  };
  const timeTotals = statedTotals(lines, parseDisplayedDuration, (parsed) => parsed.hours);
  const timeLegs = sumOf(durationLegs, (parsed) => parsed.hours);
  compare("time", timeLegs, timeTotals, (total) => Math.max(10 / 60, total * 0.1), (sum, total) => ({
    legSumHours: roundForDetail(sum),
    statedTotalHours: roundForDetail(total),
  }));
  const distanceTotals = statedTotals(lines, parseDisplayedDistance, (parsed) => parsed.km);
  const distanceLegSum = sumOf(distanceLegs, (parsed) => parsed.km);
  compare("distance", distanceLegSum, distanceTotals, (total) => Math.max(5, total * 0.1), (sum, total) => ({
    legSumKm: roundForDetail(sum),
    statedTotalKm: roundForDetail(total),
  }));
  return { examined, indeterminate };
}

/** 4. A leg's distance ÷ duration against the stated average
 * speed (SPEED_INCONSISTENT, 2026-12-09 advice §2): the implied
 * speed from the displayed values is compared with the stated
 * average at a relative 10% — 70km ÷ 1.0h is 70km/h against a
 * stated 60km/h (17% off, fires), while 70km ÷ 1.2h is about
 * 58km/h (3% off, consistent). Only when the stated average is
 * a single figure; several distinct stated speeds, or a stated
 * speed with no leg carrying both distance and duration, are
 * indeterminate. One violation per stated speed at most,
 * however many legs contradict it. */
function checkSpeedConsistency(
  lines: readonly string[],
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  const statedSpeeds: number[] = [];
  for (const line of lines) {
    if (!/(平均|時速)/.test(line)) continue;
    const match = /(?:平均速度|平均時速|時速|平均)\s*(?:は)?\s*約?\s*(\d[\d,]*\.?\d*)\s*(?:km\/h|km|キロ)/.exec(line);
    if (!match) continue;
    const value = Number(match[1].replace(/,/g, ""));
    if (!statedSpeeds.includes(value)) statedSpeeds.push(value);
  }
  if (statedSpeeds.length === 0) return { examined: 0, indeterminate: 0 };
  if (statedSpeeds.length > 1) {
    return { examined: 0, indeterminate: statedSpeeds.length };
  }
  const legs = new Map<LegKind, { distance: DisplayedDistance; duration: DisplayedDuration }>();
  for (const line of lines) {
    for (const { leg, segment } of legSegments(line)) {
      if (legs.has(leg)) continue;
      const distance = parseDisplayedDistance(segment);
      const duration = parseDisplayedDuration(segment);
      if (distance && duration && duration.hours > 0) {
        legs.set(leg, { distance, duration });
      }
    }
  }
  if (legs.size === 0) {
    return { examined: 0, indeterminate: statedSpeeds.length };
  }
  const stated = statedSpeeds[0];
  let examined = 0;
  const reported = new Set<number>();
  for (const [leg, { distance, duration }] of legs) {
    examined += 1;
    const implied = distance.km / duration.hours;
    if (Math.abs(implied - stated) / stated <= 0.1) continue;
    if (reported.has(stated)) continue;
    reported.add(stated);
    violations.push({
      code: "SPEED_INCONSISTENT",
      detail: {
        leg,
        impliedKmh: roundForDetail(implied),
        statedKmh: roundForDetail(stated),
      },
    });
    break;
  }
  return { examined, indeterminate: 0 };
}

const ROLE_FORMS: readonly { forms: readonly string[]; stem: string }[] = [
  { forms: ["運転担当", "運転手", "ドライバー", "運転"], stem: "drive" },
  { forms: ["予約担当", "予約"], stem: "reserve" },
  { forms: ["会計担当", "会計"], stem: "accounting" },
];
const FAMILY_WORDS: readonly string[] = [
  "大人A", "大人B", "大人C", "大人1", "大人2", "お父さん", "お母さん", "おじいちゃん", "おばあちゃん",
  "祖父", "祖母", "長男", "長女", "パパ", "ママ", "父", "母", "夫", "妻",
  "兄", "姉", "弟", "妹", "子ども", "子供",
];

interface RoleFamilyPair {
  stem: string;
  family: string;
}

function roleStemOf(form: string): string | null {
  for (const entry of ROLE_FORMS) {
    if (entry.forms.includes(form)) return entry.stem;
  }
  return null;
}

/** (role, family) pairs in one line, in the structural shapes an
 * itinerary uses: "運転担当：大人A", "大人A（運転）", "大人Aが
 * 運転する", "運転担当は大人A", and a table row whose cells carry
 * the role in one column and the family in another. A bare role
 * word with no family word (運転担当：要相談) is no pair. */
function roleFamilyPairsInLine(line: string): RoleFamilyPair[] {
  const pairs: RoleFamilyPair[] = [];
  const push = (stem: string, family: string) => {
    if (!pairs.some((pair) => pair.stem === stem && pair.family === family)) pairs.push({ stem, family });
  };
  const roleForms = ROLE_FORMS.flatMap((entry) => entry.forms).sort((a, b) => b.length - a.length);
  const familyForms = [...FAMILY_WORDS].sort((a, b) => b.length - a.length);
  const escape = (form: string): string => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const roleAlt = roleForms.map(escape).join("|");
  const familyAlt = familyForms.map(escape).join("|");
  const patterns: { re: RegExp; roleFirst: boolean }[] = [
    { re: new RegExp(`(${roleAlt})\\s*[：:]\\s*(${familyAlt})`, "g"), roleFirst: true },
    { re: new RegExp(`(${familyAlt})\\s*[（(]\\s*(${roleAlt})`, "g"), roleFirst: false },
    { re: new RegExp(`(${familyAlt})\\s*が\\s*(${roleAlt})`, "g"), roleFirst: false },
    { re: new RegExp(`(${roleAlt})\\s*は\\s*(${familyAlt})`, "g"), roleFirst: true },
  ];
  for (const { re, roleFirst } of patterns) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(line)) !== null) {
      const roleForm = roleFirst ? match[1] : match[2];
      const family = roleFirst ? match[2] : match[1];
      const stem = roleStemOf(roleForm);
      if (stem) push(stem, family);
    }
  }
  if (/^\s*\|/.test(line)) {
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    const roleRe = new RegExp(`(${roleAlt})`);
    const familyRe = new RegExp(`(${familyAlt})`);
    for (let roleCell = 0; roleCell < cells.length; roleCell += 1) {
      const roleMatch = roleRe.exec(cells[roleCell]);
      if (!roleMatch) continue;
      const stem = roleStemOf(roleMatch[1]);
      if (!stem) continue;
      for (let familyCell = 0; familyCell < cells.length; familyCell += 1) {
        if (familyCell === roleCell) continue;
        const familyMatch = familyRe.exec(cells[familyCell]);
        if (familyMatch) push(stem, familyMatch[1]);
      }
    }
  }
  return pairs;
}

function roleFamilyPairsInText(text: string): RoleFamilyPair[] {
  const pairs: RoleFamilyPair[] = [];
  for (const line of text.split("\n")) {
    for (const pair of roleFamilyPairsInLine(line)) {
      if (!pairs.some((kept) => kept.stem === pair.stem && kept.family === pair.family)) pairs.push(pair);
    }
  }
  return pairs;
}

/** Pairs stated in an assumption section （仮置き/仮定/前提) — the
 * plan labelled the assignment as undecided, so the same pair in
 * the itinerary is excused. */
function roleFamilyPairsInAssumptionLines(lines: readonly string[]): RoleFamilyPair[] {
  const pairs: RoleFamilyPair[] = [];
  let inAssumptionSection = false;
  for (const line of lines) {
    if (/^\s*#{1,6}\s/.test(line)) {
      inAssumptionSection = /(仮置き|仮定|前提)/.test(line);
    }
    const isAssumptionLine = inAssumptionSection || /(仮置き|仮定|前提|想定)/.test(line);
    if (!isAssumptionLine) continue;
    for (const pair of roleFamilyPairsInLine(line)) {
      if (!pairs.some((kept) => kept.stem === pair.stem && kept.family === pair.family)) pairs.push(pair);
    }
  }
  return pairs;
}

/** 5. A role assigned to a specific family member the request did
 * not name (UNSPECIFIED_ROLE_ASSIGNMENT, 2026-12-09 advice §5):
 * the itinerary itself is read, not the assumption section's
 * presence. Excused when the request specified the same pair,
 * when the pair's own line carries 仮/例/案, when an assumption
 * section states the same pair — and a rotation ("大人2人で交代")
 * is not an assignment at all. A pair on a 仮/例/案 line is
 * indeterminate: it was seen, but its tentativeness means the
 * assignment cannot be judged from the itinerary alone. */
function checkRoleAssignments(
  lines: readonly string[],
  requestText: string | undefined,
  violations: OriginBusinessPlanningAuditViolation[],
): { examined: number; indeterminate: number } {
  const requestedPairs = requestText ? roleFamilyPairsInText(requestText) : [];
  const assumptionPairs = roleFamilyPairsInAssumptionLines(lines);
  let examined = 0;
  let indeterminate = 0;
  const reported = new Set<string>();
  for (const line of lines) {
    const pairs = roleFamilyPairsInLine(line);
    for (const pair of pairs) {
      examined += 1;
      const key = `${pair.stem}|${pair.family}`;
      if (reported.has(key)) continue;
      if (line.includes("仮") || line.includes("例") || line.includes("案")) {
        indeterminate += 1;
        continue;
      }
      if (line.includes("交代")) continue;
      if (requestedPairs.some((requested) => requested.stem === pair.stem && requested.family === pair.family)) continue;
      if (assumptionPairs.some((assumed) => assumed.stem === pair.stem && assumed.family === pair.family)) continue;
      reported.add(key);
      violations.push({
        code: "UNSPECIFIED_ROLE_ASSIGNMENT",
        detail: { role: pair.stem, assignee: pair.family },
      });
    }
  }
  return { examined, indeterminate };
}

// ---------------------------------------------------------------------------
// 8. Required parts / assumption labelling / owner & deadline. Presence is
// a deterministic heading-and-keyword match against the part vocabulary
// owned by OriginBusinessPlanning (the same lists the instruction renders
// as its checklist); it signals coverage, not substantive quality.
// ---------------------------------------------------------------------------

const PART_ALIASES: Record<string, readonly string[]> = {
  "目的とゴール": ["目的とゴール", "目的", "ゴール", "目標"],
  "対象": ["対象", "ターゲット", "ペルソナ", "ICP"],
  "提供価値": ["提供価値", "価値提案", "提供する価値"],
  "市場・競合の見立て": ["市場・競合の見立て", "市場", "競合"],
  "施策とチャネル": ["施策とチャネル", "施策", "チャネル", "獲得手段", "集客"],
  "数値の逆算": ["数値の逆算", "逆算", "必要な数値", "計算根拠", "数値の分解"],
  "KPIと計測方法": ["KPIと計測方法", "KPI", "計測", "測定"],
  "リスクと代替案": ["リスクと代替案", "リスク", "代替案"],
  "次の一手": ["次の一手", "次にやること", "次のステップ", "次のアクション"],
  // outing-plan parts (§107 DR-P90, 2026-12-07).
  "目的地": ["目的地", "行き先"],
  "行程表": ["行程表", "行程", "スケジュール", "タイムスケジュール", "日程表"],
  "費用の内訳": ["費用の内訳", "費用", "内訳", "料金内訳"],
  "子どもへの配慮": ["子どもへの配慮", "子供への配慮", "子連れ", "子ども向け", "子供向け"],
  "確認事項": ["確認事項", "確認が必要なこと", "要確認"],
};

// An owner counts only in assignment form ("担当：…", "担当は…"), never as
// a general noun mention ("担当者のフォローアップ"). Markdown emphasis
// between the keyword and its colon ("**担当**：…", the shape every
// round-3 execution plan used) is still the assignment form; without
// the emphasis allowance the round-3 BP-2 answer was a false positive.
const OWNER_ASSIGNMENT_RE = /(?:担当(?:者)?[\s*＊]*[：:]|担当は|責任者[\s*＊]*(?:[：:]|は)|を担当|担当部署)/;
const DEADLINE_RE = /(?:期限|締切|デッドライン|\d{1,2}月\d{1,2}日|\d+\s*(?:週間|か月|ヶ月|日)以内|(?:月末|週末|年末|年度末)まで)/;

// §107 DR-P90 (2026-12-07, external design advice A-3): an owner also
// counts in table form — a column headed 担当/担当者/役割/責任者 whose
// data cells carry concrete values. The assignment-form rule above
// is unchanged (a general noun mention still never counts), and a
// column whose cells are all 未定/未割当/TBD does not count either:
// the plan has named the slot, not the owner. The Q3 answer this
// fixes assigned every action in a table （父・母・家族全員） with no
// assignment-form wording anywhere, so the gate reported
// 担当の記載がありません against an answer full of owners.
const OWNER_TABLE_HEADER_RE = /^(?:担当者?|役割|責任者)(?:（[^）]*）|\([^)]*\))?$/;
const OWNER_TABLE_EMPTY_RE = /^(?:未定|未割当|未決定|TBD|-|―|—|–|なし|未|×|ー)$/i;

function isSeparatorRow(row: readonly string[]): boolean {
  return row.length > 0 && row.every((cell) => /^:?-+:?$/.test(cell));
}

function hasOwnerTable(lines: readonly string[]): boolean {
  for (const table of parseTables(lines)) {
    for (let r = 0; r < table.rows.length; r += 1) {
      const row = table.rows[r];
      for (let c = 0; c < row.length; c += 1) {
        const header = row[c].replace(/[\s*＊]/g, "");
        if (!OWNER_TABLE_HEADER_RE.test(header)) continue;
        for (let d = r + 1; d < table.rows.length; d += 1) {
          const dataRow = table.rows[d];
          if (isSeparatorRow(dataRow)) continue;
          const cell = (dataRow[c] ?? "").replace(/[\s*＊]/g, "");
          if (cell && !OWNER_TABLE_EMPTY_RE.test(cell) && !OWNER_TABLE_HEADER_RE.test(cell)) return true;
        }
      }
    }
  }
  return false;
}

function checkParts(
  kind: OriginBusinessPlanningKind,
  text: string,
  lines: readonly string[],
  violations: OriginBusinessPlanningAuditViolation[],
): { present: number; required: number } {
  const parts = ORIGIN_BUSINESS_PLANNING_REQUIRED_PARTS[kind];
  const sections = parts.filter((part) => part !== "仮置き");
  let present = 0;
  for (const part of sections) {
    const aliases = PART_ALIASES[part] ?? [part];
    if (aliases.some((alias) => text.includes(alias))) {
      present += 1;
    } else {
      violations.push({ code: "REQUIRED_PART_MISSING", detail: { part } });
    }
  }
  if (parts.includes("仮置き") && !/(?:仮置き|仮定)/.test(text)) {
    violations.push({ code: "ASSUMPTION_LABELLING_MISSING", detail: { part: "仮置き" } });
  }
  if (ORIGIN_BUSINESS_PLANNING_EXECUTION_PLAN_KINDS.has(kind)) {
    if (!OWNER_ASSIGNMENT_RE.test(text) && !hasOwnerTable(lines)) violations.push({ code: "OWNER_MISSING", detail: {} });
    if (!DEADLINE_RE.test(text)) violations.push({ code: "DEADLINE_MISSING", detail: {} });
  }
  return { present, required: sections.length };
}

// ---------------------------------------------------------------------------
// 9. Premise-table checks: the premise table （前提表） is located by its
// header （指標 / 値 / 単位 / 種別 / 根拠）, in pipe form or in the
// degraded space-separated form one round-5 answer used, and its rows
// are re-checked three ways (formula vs value, input-fact fidelity
// against the request, estimate vs goal). See the file header for why
// these are detection-only.
// ---------------------------------------------------------------------------

type PremiseKindClass = "input" | "computed" | "estimate" | "assumption" | "other";

interface PremiseValue {
  /** The number as written in the value cell, before unit scaling. */
  raw: number;
  /** Unit-normalised value (yen scaled, % as a ratio). */
  value: number;
  dimension: Dimension;
}

interface PremiseRow {
  name: string;
  kindClass: PremiseKindClass;
  basis: string;
  value: PremiseValue | null;
}

function classifyPremiseKind(kindCell: string): PremiseKindClass {
  if (kindCell.includes("入力事実")) return "input";
  if (kindCell.includes("計算結果")) return "computed";
  if (kindCell.includes("推定")) return "estimate";
  if (kindCell.includes("仮置き") || kindCell.includes("仮定")) return "assumption";
  return "other";
}

const PREMISE_VALUE_RE = /(\d[\d,]*\.?\d*)\s*(億円|万円|千円|円|億|万|％|%|件|社|人|校|名|店舗|回)?/;

/** A row's value is the first figure of its value cell, denominated by
 * the unit the value cell or the unit cell states ("800,000" + 円,
 * "100" + 万円, "50% (0.5)" + %). */
function parsePremiseValue(valueCell: string, unitCell: string): PremiseValue | null {
  const combined = `${valueCell.replace(/\*/g, "")} ${unitCell.replace(/\*/g, "")}`;
  const match = combined.match(PREMISE_VALUE_RE);
  if (!match) return null;
  const raw = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(raw)) return null;
  const unit = match[2];
  if (unit && unit in YEN_UNIT_VALUES) return { raw, value: raw * YEN_UNIT_VALUES[unit], dimension: "yen" };
  if (unit === "%" || unit === "％") return { raw, value: raw / 100, dimension: "ratio" };
  if (unit && (COUNT_UNITS.has(unit) || unit === "店")) return { raw, value: raw, dimension: "count" };
  return { raw, value: raw, dimension: "plain" };
}

interface PremiseColumns {
  name: number;
  value: number;
  unit: number;
  kind: number;
  basis: number;
}

function premiseColumnsOf(headerCells: readonly string[]): PremiseColumns | null {
  const find = (needle: string) => headerCells.findIndex((cell) => cell.includes(needle));
  const name = find("指標");
  const kind = find("種別");
  const value = find("値");
  if (name < 0 || kind < 0 || value < 0) return null;
  return { name, value, unit: find("単位"), kind, basis: find("根拠") };
}

function premiseRowFromCells(cells: readonly string[], columns: PremiseColumns): PremiseRow | null {
  const cell = (index: number) => (index >= 0 ? (cells[index] ?? "").trim() : "");
  const name = cell(columns.name).replace(/\*/g, "").trim();
  if (!name) return null;
  return {
    name,
    kindClass: classifyPremiseKind(cell(columns.kind)),
    basis: cell(columns.basis),
    value: parsePremiseValue(cell(columns.value), cell(columns.unit)),
  };
}

const TABLE_SEPARATOR_CELL_RE = /^:?-*:?$/;

function parsePremiseRows(lines: readonly string[]): PremiseRow[] {
  // Pipe form: the table whose header carries 指標 and 種別.
  for (const table of parseTables(lines)) {
    if (table.rows.length < 2) continue;
    const columns = premiseColumnsOf(table.rows[0]);
    if (!columns) continue;
    const rows: PremiseRow[] = [];
    for (const cells of table.rows.slice(1)) {
      if (cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell.trim()))) continue;
      const row = premiseRowFromCells(cells, columns);
      if (row) rows.push(row);
    }
    if (rows.length > 0) return rows;
  }
  // Degraded form (round 5 BP-5): no pipes and no heading — a header
  // line whose fields are separated by runs of spaces, followed by
  // rows in the same shape whose 種別 field classifies.
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*\|/.test(lines[i])) continue;
    const fields = lines[i].split(/\s{2,}/).map((field) => field.trim()).filter((field) => field.length > 0);
    if (fields.length < 5) continue;
    const columns = premiseColumnsOf(fields);
    if (!columns) continue;
    const rows: PremiseRow[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const rowFields = lines[j].split(/\s{2,}/).map((field) => field.trim()).filter((field) => field.length > 0);
      if (rowFields.length < 5) break;
      const row = premiseRowFromCells(rowFields, columns);
      if (!row || row.kindClass === "other") break;
      rows.push(row);
    }
    if (rows.length > 0) return rows;
  }
  return [];
}

// --- Arithmetic over a basis cell -----------------------------------------

interface EvaluatedExpression {
  value: number;
  dimension: Dimension;
}

type ExpressionToken =
  | { type: "num"; value: number; dimension: Dimension }
  | { type: "op"; op: "×" | "÷" | "+" | "-" }
  | { type: "open" }
  | { type: "close" };

const EXPRESSION_NUMBER_RE = /^(\d[\d,]*\.?\d*)\s*(億円|万円|千円|円|億|万|％|%|件|社|人|校|名|店舗|回)?/;

function readExpressionNumber(
  text: string,
  start: number,
): { value: number; dimension: Dimension; length: number } | null {
  const match = text.slice(start).match(EXPRESSION_NUMBER_RE);
  if (!match) return null;
  const raw = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(raw)) return null;
  const unit = match[2];
  let value = raw;
  let dimension: Dimension = "plain";
  if (unit && unit in YEN_UNIT_VALUES) {
    value = raw * YEN_UNIT_VALUES[unit];
    dimension = "yen";
  } else if (unit === "%" || unit === "％") {
    value = raw / 100;
    dimension = "ratio";
  } else if (unit && (COUNT_UNITS.has(unit) || unit === "店")) {
    dimension = "count";
  }
  return { value, dimension, length: match[0].length };
}

/** Tokenises a string that must be nothing but numbers, units,
 * operators and parentheses; any other character rejects it, so prose
 * is never mistaken for a formula. */
function tokenizeNumericExpression(text: string): ExpressionToken[] | null {
  const tokens: ExpressionToken[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === " " || ch === "　" || ch === "\t") { i += 1; continue; }
    if (ch === "(" || ch === "（") { tokens.push({ type: "open" }); i += 1; continue; }
    if (ch === ")" || ch === "）") { tokens.push({ type: "close" }); i += 1; continue; }
    if (ch === "×" || ch === "✕" || ch === "*") { tokens.push({ type: "op", op: "×" }); i += 1; continue; }
    if (ch === "÷" || ch === "/") { tokens.push({ type: "op", op: "÷" }); i += 1; continue; }
    if (ch === "+") { tokens.push({ type: "op", op: "+" }); i += 1; continue; }
    if (ch === "-" || ch === "−" || ch === "－") { tokens.push({ type: "op", op: "-" }); i += 1; continue; }
    if (ch >= "0" && ch <= "9") {
      const number = readExpressionNumber(text, i);
      if (!number) return null;
      tokens.push({ type: "num", value: number.value, dimension: number.dimension });
      i += number.length;
      continue;
    }
    return null;
  }
  return tokens;
}

function sumDimension(a: Dimension, b: Dimension): Dimension | null {
  if (a === b) return a;
  if (a === "plain") return b;
  if (b === "plain") return a;
  return null;
}

function evaluateExpressionTokens(tokens: readonly ExpressionToken[]): EvaluatedExpression | null {
  let pos = 0;
  const peek = () => tokens[pos];
  function parseFactor(): EvaluatedExpression | null {
    const token = peek();
    if (!token) return null;
    if (token.type === "num") {
      pos += 1;
      return { value: token.value, dimension: token.dimension };
    }
    if (token.type === "open") {
      pos += 1;
      const inner = parseExpression();
      if (!inner || peek()?.type !== "close") return null;
      pos += 1;
      return inner;
    }
    return null;
  }
  function parseTerm(): EvaluatedExpression | null {
    let left = parseFactor();
    if (!left) return null;
    for (;;) {
      const token = peek();
      if (!token || token.type !== "op" || (token.op !== "×" && token.op !== "÷")) return left;
      pos += 1;
      const right = parseFactor();
      if (!right) return null;
      if (token.op === "÷") {
        if (right.value === 0) return null;
        left = { value: left.value / right.value, dimension: divideDimension(left.dimension, right.dimension) };
      } else {
        left = { value: left.value * right.value, dimension: multiplyDimension(left.dimension, right.dimension) };
      }
    }
  }
  function parseExpression(): EvaluatedExpression | null {
    let left = parseTerm();
    if (!left) return null;
    for (;;) {
      const token = peek();
      if (!token || token.type !== "op" || (token.op !== "+" && token.op !== "-")) return left;
      pos += 1;
      const right = parseTerm();
      if (!right) return null;
      const dimension = sumDimension(left.dimension, right.dimension);
      if (dimension === null) return null;
      left = { value: token.op === "+" ? left.value + right.value : left.value - right.value, dimension };
    }
  }
  const result = parseExpression();
  if (!result || pos !== tokens.length || !Number.isFinite(result.value)) return null;
  return result;
}

function evaluatePureNumericExpression(text: string): EvaluatedExpression | null {
  const tokens = tokenizeNumericExpression(text);
  if (!tokens || tokens.length === 0) return null;
  return evaluateExpressionTokens(tokens);
}

/** Rows are referenced from other rows' basis cells by name; the
 * registered keys are the full name and the name with a trailing
 * parenthesised qualifier stripped ("受注単価（平均）" → "受注単価",
 * "商談数（計算結果）" → "商談数"). Longest keys win at scan time. */
function buildPremiseNameIndex(rows: readonly PremiseRow[]): Map<string, PremiseRow> {
  const entries: [string, PremiseRow][] = [];
  for (const row of rows) {
    if (!row.value) continue;
    entries.push([row.name, row]);
    const stripped = row.name.replace(/[（(][^）)]*[）)]$/, "").trim();
    if (stripped && stripped !== row.name) entries.push([stripped, row]);
  }
  entries.sort((a, b) => b[0].length - a[0].length);
  const index = new Map<string, PremiseRow>();
  for (const [key, row] of entries) if (!index.has(key)) index.set(key, row);
  return index;
}

/** Scans a basis cell that names its operands ("商談目標 ÷ 0.30",
 * "受注目標 ÷ 商談→受注 コンバージョン率 (0.5)") into an evaluable
 * expression. A parenthesised group counts only when its content is a
 * self-contained numeric expression. An operand that directly follows
 * another operand is an annotation — the rate restated in parentheses,
 * or the worked example "(200 ÷ 0.5)" — never a second operand, and an
 * operator counts only between operands. */
function scanPremiseBasis(basis: string, nameIndex: Map<string, PremiseRow>): EvaluatedExpression | null {
  const items: ExpressionToken[] = [];
  let i = 0;
  while (i < basis.length) {
    const ch = basis[i];
    if (ch === " " || ch === "　" || ch === "\t") { i += 1; continue; }
    if (ch === "(" || ch === "（") {
      let depth = 0;
      let j = i;
      for (; j < basis.length; j += 1) {
        if (basis[j] === "(" || basis[j] === "（") depth += 1;
        else if (basis[j] === ")" || basis[j] === "）") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (j >= basis.length) return null;
      const inner = evaluatePureNumericExpression(basis.slice(i + 1, j));
      if (inner) items.push({ type: "num", value: inner.value, dimension: inner.dimension });
      i = j + 1;
      continue;
    }
    if (ch === "×" || ch === "✕" || ch === "*") { items.push({ type: "op", op: "×" }); i += 1; continue; }
    if (ch === "÷") { items.push({ type: "op", op: "÷" }); i += 1; continue; }
    if (ch === "+") { items.push({ type: "op", op: "+" }); i += 1; continue; }
    if (ch >= "0" && ch <= "9") {
      const number = readExpressionNumber(basis, i);
      if (!number) return null;
      items.push({ type: "num", value: number.value, dimension: number.dimension });
      i += number.length;
      continue;
    }
    let matched = false;
    for (const [name, row] of nameIndex) {
      if (row.value && basis.startsWith(name, i)) {
        items.push({ type: "num", value: row.value.value, dimension: row.value.dimension });
        i += name.length;
        matched = true;
        break;
      }
    }
    if (!matched) i += 1;
  }
  const reduced: ExpressionToken[] = [];
  for (const item of items) {
    const last = reduced[reduced.length - 1];
    if (item.type === "op") {
      if (last && last.type === "num") reduced.push(item);
    } else if (item.type === "num") {
      if (!last || last.type === "op") reduced.push(item);
    }
  }
  if (reduced.length > 0 && reduced[reduced.length - 1].type === "op") reduced.pop();
  if (!reduced.some((item) => item.type === "op")) return null;
  return evaluateExpressionTokens(reduced);
}

/** The arithmetic a row's basis states, when it states any: a literal
 * formula written after "=" ("… = 3,400 ÷ 0.02") wins; otherwise the
 * basis is scanned for named operands. A bare number after "=" is the
 * result restated, not a formula, and is skipped. */
function evaluatePremiseBasis(row: PremiseRow, nameIndex: Map<string, PremiseRow>): EvaluatedExpression | null {
  const basis = row.basis;
  if (!basis || basis === "-") return null;
  if (/[=＝]/.test(basis)) {
    for (const segment of basis.split(/[=＝]/).slice(1)) {
      const trimmed = segment.trim();
      if (!/\d/.test(trimmed) || !/[×÷+*/]/.test(trimmed)) continue;
      const evaluated = evaluatePureNumericExpression(trimmed);
      if (evaluated) return evaluated;
    }
  }
  return scanPremiseBasis(basis, nameIndex);
}

function checkPremiseFormulas(
  rows: readonly PremiseRow[],
  nameIndex: Map<string, PremiseRow>,
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  let checked = 0;
  for (const row of rows) {
    if (!row.value) continue;
    const evaluated = evaluatePremiseBasis(row, nameIndex);
    if (!evaluated) continue;
    checked += 1;
    // A formula written without units is denominated in the value
    // cell's own unit, so it is compared with the figure as written;
    // a dimensioned formula is compared after unit normalisation.
    const stated = evaluated.dimension === "plain" ? row.value.raw : row.value.value;
    const statedToken: NumToken = { value: row.value.value, dimension: row.value.dimension, start: 0, end: 0 };
    const agrees =
      evaluated.dimension === "plain"
        ? numbersAgree(evaluated.value, stated)
        : formulaResultsAgree(evaluated.value, stated, statedToken);
    if (!agrees) {
      violations.push({
        code: "PREMISE_FORMULA_MISMATCH",
        detail: { computed: roundForDetail(evaluated.value), stated: roundForDetail(stated), dimension: evaluated.dimension },
      });
    }
  }
  return checked;
}

// --- Input-fact fidelity ----------------------------------------------------

function checkPremiseInputFacts(
  rows: readonly PremiseRow[],
  requestText: string,
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  const briefTokens: NumToken[] = [];
  for (const line of normalizeAuditText(requestText).split("\n")) briefTokens.push(...tokenizeLine(line));
  let checked = 0;
  for (const row of rows) {
    if (row.kindClass !== "input" || !row.value) continue;
    checked += 1;
    const stated = row.value;
    const compatible = briefTokens.filter(
      (token) => stated.dimension === token.dimension || stated.dimension === "plain" || token.dimension === "plain",
    );
    if (compatible.some((token) => numbersAgree(stated.value, token.value))) continue;
    // A digit slip (10x / 1/10 against a figure the request did state)
    // is the round-5 BP-5 shape; it is reported with the brief's own
    // figure so the shadow log shows the size of the slip.
    const shifted = compatible.find((token) => {
      if (token.value === 0) return false;
      const ratio = stated.value / token.value;
      return numbersAgree(ratio, 10) || numbersAgree(ratio, 0.1);
    });
    if (shifted) {
      violations.push({
        code: "PREMISE_INPUT_FACT_MISMATCH",
        detail: {
          stated: roundForDetail(stated.value),
          briefValue: roundForDetail(shifted.value),
          factor: roundForDetail(stated.value / shifted.value),
          dimension: stated.dimension,
        },
      });
    } else {
      violations.push({
        code: "PREMISE_INPUT_FACT_MISMATCH",
        detail: { stated: roundForDetail(stated.value), dimension: stated.dimension },
      });
    }
  }
  return checked;
}

// --- Estimate vs goal -------------------------------------------------------

function checkPremiseEstimateGoal(
  rows: readonly PremiseRow[],
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  const markets = rows.filter(
    (row) =>
      row.value?.dimension === "yen" &&
      row.name.includes("市場規模") &&
      (row.kindClass === "estimate" || row.name.includes("推定")),
  );
  const goals = rows.filter(
    (row) =>
      row.value?.dimension === "yen" &&
      row.name.includes("売上") &&
      (row.name.includes("目標") || row.name.includes("ゴール")) &&
      row.kindClass !== "estimate",
  );
  let checked = 0;
  for (const market of markets) {
    for (const goal of goals) {
      if (!market.value || !goal.value) continue;
      checked += 1;
      if (goal.value.value > market.value.value && !numbersAgree(goal.value.value, market.value.value)) {
        violations.push({
          code: "PREMISE_ESTIMATE_GOAL_MISMATCH",
          detail: {
            marketEstimate: roundForDetail(market.value.value),
            goalAmount: roundForDetail(goal.value.value),
          },
        });
      }
    }
  }
  return checked;
}

function checkPremiseTable(
  lines: readonly string[],
  requestText: string | undefined,
  violations: OriginBusinessPlanningAuditViolation[],
): { formulas: number; inputFacts: number; estimateGoals: number } {
  const rows = parsePremiseRows(lines);
  if (rows.length === 0) return { formulas: 0, inputFacts: 0, estimateGoals: 0 };
  const nameIndex = buildPremiseNameIndex(rows);
  return {
    formulas: checkPremiseFormulas(rows, nameIndex, violations),
    inputFacts: requestText ? checkPremiseInputFacts(rows, requestText, violations) : 0,
    estimateGoals: checkPremiseEstimateGoal(rows, violations),
  };
}

// ---------------------------------------------------------------------------
// 12. Monotonicity (direction sanity over funnel stage/rate pairs).
//
// Two surfaces, one rule: with a conversion rate below 1 between two
// funnel stages, the downstream count must be strictly smaller than the
// upstream count.
//
// - Premise table (direction "backcast"): the upstream stage's row is
//   derived by dividing the downstream count by the rate, so its value
//   must exceed the downstream row's value. The connecting rate comes
//   from a rate row named for the pair ("SQL→商談転換率"), or from a
//   sub-1 literal divisor stated in the upstream row's basis — the
//   second source is what lets the check fire when the basis is prose
//   the premise-formula scanner cannot evaluate (detection 9 silent).
//   Sensitivity rows are excluded: a sensitivity figure is the same
//   chain under a varied premise, not the stage's count (its value may
//   legitimately exceed the next stage's — round 5 BP-7).
// - Body (direction "forward"): the stated-rate pairs and stage counts
//   the funnel check already extracts. A pair is reported only when
//   detection 4 did not already flag it, so the new code measures
//   exactly the additive reach (a product inside the agreement band
//   whose direction is still inverted).
//
// Equal counts never fire: a stage pair stated at the same count (a
// 100%-ish handoff written without a rate, or a rounded small chain)
// is not a direction defect this check can prove.
// ---------------------------------------------------------------------------

/** Funnel stages in flow order, as premise-table rows name them. */
const FUNNEL_STAGE_ORDER = ["リーチ", "リード", "MQL", "SQL", "商談", "受注"] as const;

/** One premise row per funnel stage: the first count row whose name
 * carries the stage, excluding rate rows (name carries 率 or →) and
 * sensitivity rows (name carries 感度）. */
function premiseStageCountRows(rows: readonly PremiseRow[]): { stage: string; row: PremiseRow; count: number }[] {
  const found: { stage: string; row: PremiseRow; count: number }[] = [];
  for (const stage of FUNNEL_STAGE_ORDER) {
    const row = rows.find(
      (candidate) =>
        candidate.value?.dimension === "count" &&
        candidate.name.includes(stage) &&
        !candidate.name.includes("感度") &&
        !candidate.name.includes("→") &&
        !candidate.name.includes("率"),
    );
    if (row?.value) found.push({ stage, row, count: row.value.value });
  }
  return found;
}

/** The sub-1 rate a rate row assigns to the flow upstream → downstream
 * ("SQL→商談転換率" at 30%, or a plain decimal 0.30), or null. */
function premisePairRate(rows: readonly PremiseRow[], upstream: string, downstream: string): number | null {
  const pair = `${upstream}→${downstream}`;
  for (const row of rows) {
    if (!row.value || !row.name.includes(pair)) continue;
    if (!/(率|コンバージョン)/.test(row.name)) continue;
    if (row.value.dimension !== "ratio" && row.value.dimension !== "plain") continue;
    if (row.value.value > 0 && row.value.value < 1) return row.value.value;
  }
  return null;
}

/** The sub-1 rate an upstream row's basis divides by, when the divisor
 * is stated as a literal after the division sign ("商談目標 ÷ 0.30",
 * "= 34 ÷ 0.50", the "(0.5)" annotation after a rate name). An integer
 * divisor is a count, not a rate, and never qualifies. */
function premiseBasisDivisorRate(row: PremiseRow): number | null {
  const divAt = row.basis.search(/[÷/]/);
  if (divAt < 0) return null;
  const rest = row.basis.slice(divAt + 1);
  const percent = rest.match(/(\d+\.?\d*)\s*[%％]/);
  if (percent) {
    const rate = Number(percent[1]) / 100;
    if (rate > 0 && rate < 1) return rate;
  }
  for (const match of rest.matchAll(/\d+\.\d+/g)) {
    const value = Number(match[0]);
    if (value > 0 && value < 1) return value;
  }
  return null;
}

function checkMonotonicity(
  text: string,
  lines: readonly string[],
  violations: OriginBusinessPlanningAuditViolation[],
): number {
  let pairs = 0;
  const firedPairs = new Set<string>();
  const fire = (stageFrom: string, stageTo: string, rate: number, stageFromCount: number, stageToCount: number, direction: "backcast" | "forward") => {
    const key = `${stageFrom}->${stageTo}`;
    if (firedPairs.has(key)) return;
    firedPairs.add(key);
    violations.push({
      code: "MONOTONICITY_MISMATCH",
      detail: {
        stageFrom,
        stageTo,
        rate: roundForDetail(rate),
        stageFromCount,
        stageToCount,
        direction,
      },
    });
  };

  // Premise-table pairs: adjacent stages among the rows present.
  const rows = parsePremiseRows(lines);
  const stageRows = premiseStageCountRows(rows);
  for (let i = 0; i + 1 < stageRows.length; i += 1) {
    const upstream = stageRows[i];
    const downstream = stageRows[i + 1];
    if (!upstream || !downstream) continue;
    const rate = premisePairRate(rows, upstream.stage, downstream.stage) ?? premiseBasisDivisorRate(upstream.row);
    if (rate === null) continue;
    pairs += 1;
    if (downstream.count > upstream.count) {
      fire(upstream.stage, downstream.stage, rate, upstream.count, downstream.count, "backcast");
    }
  }

  // Body pairs: the funnel check's own extractions, additive only.
  const counts = extractStageCounts(text);
  for (const { from, to, rate } of extractStatedRates(lines)) {
    if (rate >= 1) continue;
    const input = counts.get(from);
    const output = counts.get(to);
    if (input === undefined || output === undefined) continue;
    pairs += 1;
    if (output <= input) continue;
    const alreadyFlagged = violations.some(
      (violation) => violation.code === "FUNNEL_RATE_MISMATCH" && violation.detail.stageFrom === from && violation.detail.stageTo === to,
    );
    if (alreadyFlagged) continue;
    fire(from, to, rate, input, output, "forward");
  }
  return pairs;
}

// ---------------------------------------------------------------------------
// Entry points.
// ---------------------------------------------------------------------------

export function auditOriginBusinessPlanningAnswer(
  profile: OriginBusinessPlanningProfile,
  answerText: string,
  options?: { now?: Date; requestText?: string },
): OriginBusinessPlanningAuditResult {
  const text = normalizeAuditText(answerText);
  const lines = text.split("\n");
  const violations: OriginBusinessPlanningAuditViolation[] = [];
  const formulas = checkFormulas(lines, violations);
  const proseTotalSkips: ProseTotalSkip[] = [];
  const totals = checkTotals(lines, text, violations, proseTotalSkips);
  const breakdowns = checkBreakdowns(text, violations);
  const funnelRates = checkFunnel(text, lines, violations);
  const shares = checkPopulationShares(text, violations);
  const currencyMixes = checkCurrencyMix(text, violations);
  const deadlineDates = options?.now ? checkPastDeadlines(lines, options.now, violations) : 0;
  const limitConstraints = checkLimitConstraints(lines, violations);
  const deadlineLabels = options?.now ? checkDeadlineLabels(lines, options.now, violations) : 0;
  const premise = checkPremiseTable(lines, options?.requestText, violations);
  const monotonicityPairs = checkMonotonicity(text, lines, violations);
  const dateWeekdays = checkDateWeekdays(lines, options?.now, violations);
  const dayConstraints = checkPlanDayTypes(lines, options?.requestText, options?.now, violations);
  const legSums = checkLegSums(lines, violations);
  const speedChecks = checkSpeedConsistency(lines, violations);
  const roleAssignments = checkRoleAssignments(lines, options?.requestText, violations);
  const requestDeadlineLabels = checkRequestDeadlineLabels(options?.requestText, options?.now, violations);
  const roundTripLimits = checkRoundTripLimits(lines, violations);
  const parts = checkParts(profile.kind, text, lines, violations);
  return {
    kind: profile.kind,
    violations,
    checks: {
      formulas,
      totals,
      breakdowns,
      funnelRates,
      shares,
      currencyMixes,
      deadlineDates,
      limitConstraints,
      deadlineLabels,
      premiseFormulas: premise.formulas,
      premiseInputFacts: premise.inputFacts,
      premiseEstimateGoals: premise.estimateGoals,
      monotonicityPairs,
      dateWeekdays: dateWeekdays.examined,
      dayConstraints: dayConstraints.examined,
      legSums: legSums.examined,
      speedChecks: speedChecks.examined,
      roleAssignments: roleAssignments.examined,
      requestDeadlineLabels: requestDeadlineLabels.examined,
      roundTripLimits: roundTripLimits.examined,
      dateWeekdayIndeterminate: dateWeekdays.indeterminate,
      dayConstraintIndeterminate: dayConstraints.indeterminate,
      legSumIndeterminate: legSums.indeterminate,
      speedIndeterminate: speedChecks.indeterminate,
      roleIndeterminate: roleAssignments.indeterminate,
      requestDeadlineLabelIndeterminate: requestDeadlineLabels.indeterminate,
      roundTripLimitIndeterminate: roundTripLimits.indeterminate,
      partsPresent: parts.present,
      partsRequired: parts.required,
    },
    proseTotalSkips,
  };
}

/**
 * Shared shadow-log emission: the stage-1 log line, used verbatim by
 * both the shadow hook below and the gate's shadow branch, so the two
 * paths can never drift apart.
 */
function emitOriginBusinessPlanningAuditShadowLog(
  logger: (message: string, fields: Record<string, unknown>) => void,
  requestId: string,
  result: OriginBusinessPlanningAuditResult,
): void {
  logger("[origin-chat] business planning audit (shadow)", {
    requestId,
    kind: result.kind,
    violationCount: result.violations.length,
    violationCodes: [...new Set(result.violations.map((violation) => violation.code))],
    missingParts: result.violations
      .filter((violation) => violation.code === "REQUIRED_PART_MISSING")
      .map((violation) => String(violation.detail.part)),
    checks: result.checks,
  });
}

/**
 * Shadow-mode hook for the chat routers: audits a finished planning
 * answer and records the outcome in the server log, in the same
 * structured style as the routers' other observability lines. The
 * delivered answer is never read back or altered, the audit is isolated
 * in a try/catch so it cannot affect delivery, and the log fields carry
 * codes, counts, and fixed part names only — no answer text.
 */
export function logOriginBusinessPlanningAuditShadow(input: {
  requestId: string;
  profile: OriginBusinessPlanningProfile | null;
  answerText: string;
  requestText?: string;
  /** The classification input text: when the profile is null
   * but the text is a near-miss, the minimal fallback's two
   * items are audited and logged instead of nothing running
   * (§107 expansion §4-③). */
  fallbackText?: string;
  /** Base date for the date-dependent checks (deadline labels,
   * past deadlines). The streaming router passes it (§107
   * follow-up F1, 2026-12-07): without it those checks silently
   * never run on the streaming path, which defeated even the
   * shadow log's sizing purpose there. */
  now?: Date;
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): OriginBusinessPlanningAuditResult | null {
  let profile = input.profile;
  let minimal = false;
  if (!profile && input.fallbackText && detectOriginPlanningNearMiss(input.fallbackText)) {
    profile = { kind: "outing-plan", figures: {}, backcast: null };
    minimal = true;
  }
  if (!profile) return null;
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  try {
    const rawResult = auditOriginBusinessPlanningAnswer(profile, input.answerText, {
      now: input.now,
      requestText: input.requestText,
    });
    const result: OriginBusinessPlanningAuditResult = minimal
      ? {
          ...rawResult,
          violations: rawResult.violations.filter(
            (violation) =>
              violation.code === "DISTANCE_LIMIT_EXCEEDED" ||
              violation.code === "DEADLINE_LABEL_MISMATCH" ||
              violation.code === "DEADLINE_LABEL_UNVERIFIABLE",
          ),
        }
      : rawResult;
    emitOriginBusinessPlanningAuditShadowLog(logger, input.requestId, result);
    if (minimal) {
      logger("[origin-chat] business planning audit (shadow, minimal fallback)", {
        requestId: input.requestId,
        violationCodes: [...new Set(result.violations.map((violation) => violation.code))],
      });
    }
    return result;
  } catch (error) {
    logger("[origin-chat] business planning audit (shadow) failed", {
      requestId: input.requestId,
      auditError: error instanceof Error ? error.name : "UnknownError",
    });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Stage 2: enforcement. Selected by ORIGIN_BUSINESS_PLANNING_AUDIT_MODE
// (default shadow), with per-item overrides (see the file header for
// the per-item approval contract). Enforcement applies deterministic
// formula fixes verified by re-audit, and a plain-language disclosure
// note for everything that cannot be corrected safely — in both
// cases only for violations whose item resolves to enforce.
// ---------------------------------------------------------------------------

export type OriginBusinessPlanningAuditMode = "shadow" | "enforce";

export function resolveOriginBusinessPlanningAuditMode(
  env: NodeJS.ProcessEnv | undefined,
): OriginBusinessPlanningAuditMode {
  return env?.ORIGIN_BUSINESS_PLANNING_AUDIT_MODE === "enforce" ? "enforce" : "shadow";
}

/** Check items: the unit of stage-2 approval. Every violation code
 * belongs to exactly one item; a code in no item resolves to shadow
 * unconditionally, so a newly added check can never be enforced
 * before its item is registered and approved. */
export type OriginBusinessPlanningAuditItem =
  | "formula-figures"
  | "mixed-currency"
  | "deadline-past"
  | "deadline-label"
  | "distance"
  | "structure"
  | "monotonicity"
  | "date-weekday"
  | "day-type"
  | "leg-sum"
  | "speed"
  | "role-assignment"
  | "request-deadline-label"
  | "round-trip-limit";

const ORIGIN_BUSINESS_PLANNING_AUDIT_ITEM_BY_CODE:
  Readonly<Partial<Record<OriginBusinessPlanningAuditViolationCode, OriginBusinessPlanningAuditItem>>> = {
    FORMULA_RESULT_MISMATCH: "formula-figures",
    TOTAL_SUM_MISMATCH: "formula-figures",
    BREAKDOWN_SUM_MISMATCH: "formula-figures",
    FUNNEL_RATE_MISMATCH: "formula-figures",
    POPULATION_SHARE_MISMATCH: "formula-figures",
    PREMISE_FORMULA_MISMATCH: "formula-figures",
    PREMISE_INPUT_FACT_MISMATCH: "formula-figures",
    PREMISE_ESTIMATE_GOAL_MISMATCH: "formula-figures",
    MIXED_CURRENCY: "mixed-currency",
    DEADLINE_PAST: "deadline-past",
    DEADLINE_LABEL_MISMATCH: "deadline-label",
    DEADLINE_LABEL_UNVERIFIABLE: "deadline-label",
    DISTANCE_LIMIT_EXCEEDED: "distance",
    REQUIRED_PART_MISSING: "structure",
    ASSUMPTION_LABELLING_MISSING: "structure",
    OWNER_MISSING: "structure",
    DEADLINE_MISSING: "structure",
    MONOTONICITY_MISMATCH: "monotonicity",
    DATE_WEEKDAY_MISMATCH: "date-weekday",
    PLAN_DAYTYPE_MISMATCH: "day-type",
    LEG_SUM_MISMATCH: "leg-sum",
    SPEED_INCONSISTENT: "speed",
    UNSPECIFIED_ROLE_ASSIGNMENT: "role-assignment",
    REQUEST_DEADLINE_LABEL_MISMATCH: "request-deadline-label",
    ROUND_TRIP_LIMIT_EXCEEDED: "round-trip-limit",
  };

/** Per-item env switches. Only items with a switch can be set
 * independently; the rest follow the global mode until a switch is
 * added together with the item's approval. */
const ORIGIN_BUSINESS_PLANNING_AUDIT_ITEM_ENV:
  Readonly<Partial<Record<OriginBusinessPlanningAuditItem, string>>> = {
    "deadline-label": "ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE",
    distance: "ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE",
  };

/** Items pinned to shadow by construction: monotonicity, and
 * every §109-family item (2026-12-09 advice §4/§6) — a new check
 * enters in shadow and is enforced only after its item is
 * approved, which means adding an env switch for it AND removing
 * it from this set. Until then no env, global or per-item, can
 * enforce these codes. */
const SHADOW_PINNED_AUDIT_ITEMS: ReadonlySet<OriginBusinessPlanningAuditItem> = new Set([
  "monotonicity",
  "date-weekday",
  "day-type",
  "leg-sum",
  "speed",
  "role-assignment",
  "request-deadline-label",
  "round-trip-limit",
]);

/** The effective stage-2 mode for one check item: the item's own
 * explicit switch wins over the global mode; a switch set to an
 * invalid value fails closed to shadow for that item; the
 * monotonicity and §109-family items are pinned to shadow by
 * construction (see SHADOW_PINNED_AUDIT_ITEMS). */
export function resolveOriginBusinessPlanningAuditItemMode(
  env: NodeJS.ProcessEnv | undefined,
  item: OriginBusinessPlanningAuditItem,
): OriginBusinessPlanningAuditMode {
  if (SHADOW_PINNED_AUDIT_ITEMS.has(item)) return "shadow";
  const envName = ORIGIN_BUSINESS_PLANNING_AUDIT_ITEM_ENV[item];
  const raw = envName ? env?.[envName] : undefined;
  if (raw === "enforce") return "enforce";
  if (raw === "shadow") return "shadow";
  if (raw !== undefined) return "shadow";
  return resolveOriginBusinessPlanningAuditMode(env);
}

/** The effective stage-2 mode for one violation: codes belonging
 * to no registered item are always shadow. */
export function resolveOriginBusinessPlanningAuditViolationMode(
  env: NodeJS.ProcessEnv | undefined,
  code: OriginBusinessPlanningAuditViolationCode,
): OriginBusinessPlanningAuditMode {
  const item = ORIGIN_BUSINESS_PLANNING_AUDIT_ITEM_BY_CODE[code];
  if (!item) return "shadow";
  return resolveOriginBusinessPlanningAuditItemMode(env, item);
}

/** True when stage 2 will act on at least one item under this env
 * (the global switch or any per-item switch is enforce). The
 * streaming router uses this to decide whether an answer must be
 * buffered for the gate at all. */
export function originBusinessPlanningAuditEnforcementActive(
  env: NodeJS.ProcessEnv | undefined,
): boolean {
  if (resolveOriginBusinessPlanningAuditMode(env) === "enforce") return true;
  return (Object.keys(ORIGIN_BUSINESS_PLANNING_AUDIT_ITEM_ENV) as OriginBusinessPlanningAuditItem[])
    .some((item) => resolveOriginBusinessPlanningAuditItemMode(env, item) === "enforce");
}

/** Normalisation that never changes a line's length (full-width digits
 * and punctuation map one character to one character; the thousand
 * separator space-joining of normalizeAuditText is deliberately not
 * applied), so token spans computed on the result are valid spans of
 * the original line. */
function lengthPreservingNormalize(line: string): string {
  return line
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/％/g, "%")
    .replace(/[，、]/g, ",")
    .replace(/．/g, ".");
}

interface FormulaFixCandidate {
  lineIndex: number;
  start: number;
  end: number;
  replacement: string;
  violationKey: string;
}

function violationKey(violation: OriginBusinessPlanningAuditViolation): string {
  return `${violation.code}|${JSON.stringify(violation.detail)}`;
}

const SCALED_YEN_UNITS = new Set(["千円", "万円", "億円", "億", "万"]);
const BEFORE_FORMULA_GAPS = new Set(["", "（", "(", "：", ":", "=", "＝", "≈"]);
const RANGE_SUFFIX_RE = /^(?:以上|以下|未満|超|〜|~)/;

function formatFixedNumber(rendered: number, originalNumberText: string): string {
  let text =
    Math.abs(rendered - Math.round(rendered)) < 1e-9
      ? String(Math.round(rendered))
      : String(Math.round(rendered * 100) / 100);
  if (originalNumberText.includes(",")) {
    const [intPart, ...rest] = text.split(".");
    const grouped = String(Number(intPart)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    text = rest.length > 0 ? `${grouped}.${rest.join(".")}` : grouped;
  }
  return text;
}

/**
 * Finds the formula mismatches of the original audit that can be
 * corrected deterministically: the line carries exactly one formula,
 * its stated result sits immediately next to the formula (an explicit
 * "= N" after it, or the value the formula's parenthesis explains), the
 * audit flagged the same computed/stated pair, and the recomputed value
 * can be rendered in the stated value's own unit without guessing a
 * scale. Anything else is left for the disclosure note.
 */
function findFormulaFixCandidates(
  answerText: string,
  violations: readonly OriginBusinessPlanningAuditViolation[],
): FormulaFixCandidate[] {
  const formulaViolations = violations.filter((violation) => violation.code === "FORMULA_RESULT_MISMATCH");
  if (formulaViolations.length === 0) return [];
  const candidates: FormulaFixCandidate[] = [];
  const lines = answerText.split("\n");
  lines.forEach((originalLine, lineIndex) => {
    const line = lengthPreservingNormalize(originalLine);
    const tokens = tokenizeLine(line);
    if (tokens.length < 2) return;
    const expressions = findFormulas(line, tokens);
    if (expressions.length !== 1) return;
    const expr = expressions[0];
    const consumed = new Set<NumToken>(expr.tokens);
    // Resolution provenance: an explicit "= N" after the formula is
    // unambiguous; the closest-token fallback only counts when that
    // token directly precedes the formula (the value its parenthesis
    // explains, or "result = formula" order).
    let stated: NumToken | null = null;
    for (const token of tokens) {
      if (token.start < expr.end || consumed.has(token)) continue;
      const between = line.slice(expr.end, token.start).replace(/[\s*＊]/g, "");
      if (between === "=" || between === "＝" || between === "≈") stated = token;
      break;
    }
    if (!stated) {
      const closest = resolveStatedResult(line, expr, tokens, consumed);
      if (!closest || closest.end > expr.start) return;
      const gap = line.slice(closest.end, expr.start).replace(/[\s*＊]/g, "");
      if (!BEFORE_FORMULA_GAPS.has(gap)) return;
      stated = closest;
    }
    if (formulaResultsAgree(expr.computed, stated.value, stated)) return;
    const matched = formulaViolations.find(
      (violation) =>
        violation.detail.computed === roundForDetail(expr.computed) &&
        violation.detail.stated === roundForDetail(stated.value),
    );
    if (!matched) return;
    // The recomputed value must be renderable in the stated unit
    // without inventing a scale: a percent is replaced only by a rate,
    // a scaled yen unit (万円・億円) only by a value the formula itself
    // denominated in yen, and range/comparison suffixes (以上・〜)
    // change the claim's shape, so those are never rewritten.
    if (expr.computed < 0) return;
    if (stated.dimension === "ratio" && expr.computed > 1) return;
    if (!dimensionAccepts(expr.dimension, stated.dimension)) return;
    if (RANGE_SUFFIX_RE.test(originalLine.slice(stated.end))) return;
    const span = line.slice(stated.start, stated.end);
    const spanMatch = span.match(/^(\d[\d,]*\.?\d*)\s*(.*)$/);
    if (!spanMatch) return;
    const numberText = spanMatch[1];
    const unitText = spanMatch[2];
    if (SCALED_YEN_UNITS.has(unitText) && expr.dimension !== "yen") return;
    if (unitText === "円" && expr.dimension !== "yen" && expr.dimension !== "plain") return;
    let rendered: number;
    if (unitText === "%") rendered = expr.computed * 100;
    else if (unitText in YEN_UNIT_VALUES) rendered = expr.computed / YEN_UNIT_VALUES[unitText];
    else rendered = expr.computed;
    if (!Number.isFinite(rendered)) return;
    const suffix = originalLine.slice(stated.start, stated.end).slice(numberText.length);
    candidates.push({
      lineIndex,
      start: stated.start,
      end: stated.end,
      replacement: `${formatFixedNumber(rendered, numberText)}${suffix}`,
      violationKey: violationKey(matched),
    });
  });
  return candidates;
}

function applyFormulaFixCandidates(answerText: string, candidates: readonly FormulaFixCandidate[]): string {
  const lines = answerText.split("\n");
  for (const candidate of candidates) {
    const line = lines[candidate.lineIndex];
    lines[candidate.lineIndex] =
      line.slice(0, candidate.start) + candidate.replacement + line.slice(candidate.end);
  }
  return lines.join("\n");
}

/** A fix set is kept only when the re-audit of the corrected text is a
 * sub-multiset of the original violations minus the fixed ones: every
 * fixed violation is gone and no new violation appeared anywhere
 * (a corrected figure can feed another detector, e.g. a funnel input). */
function formulaFixesAreSafe(
  before: readonly OriginBusinessPlanningAuditViolation[],
  candidates: readonly FormulaFixCandidate[],
  after: readonly OriginBusinessPlanningAuditViolation[],
): boolean {
  const allowed = new Map<string, number>();
  for (const violation of before) {
    allowed.set(violationKey(violation), (allowed.get(violationKey(violation)) ?? 0) + 1);
  }
  for (const candidate of candidates) {
    const count = allowed.get(candidate.violationKey) ?? 0;
    if (count <= 0) return false;
    allowed.set(candidate.violationKey, count - 1);
  }
  for (const violation of after) {
    const count = allowed.get(violationKey(violation)) ?? 0;
    if (count <= 0) return false;
    allowed.set(violationKey(violation), count - 1);
  }
  return true;
}

const NUMERIC_VIOLATION_CODES: readonly OriginBusinessPlanningAuditViolationCode[] = [
  "FORMULA_RESULT_MISMATCH",
  "TOTAL_SUM_MISMATCH",
  "BREAKDOWN_SUM_MISMATCH",
  "FUNNEL_RATE_MISMATCH",
  "POPULATION_SHARE_MISMATCH",
  "PREMISE_FORMULA_MISMATCH",
  "PREMISE_INPUT_FACT_MISMATCH",
  "PREMISE_ESTIMATE_GOAL_MISMATCH",
];

function buildAuditDisclosureNote(
  remaining: readonly OriginBusinessPlanningAuditViolation[],
  fixedCount: number,
  language: "ja" | "en",
  options?: {
    /** Minimal-fallback notes (§107 expansion §4-③) are
     * headed as a quick check, distinct from the full audit's
     * note: the request never classified, so only the two
     * kind-independent items ran. */
    minimal?: boolean;
  },
): { text: string; codes: OriginBusinessPlanningAuditViolationCode[] } | null {
  const sentences: { codes: OriginBusinessPlanningAuditViolationCode[]; text: string }[] = [];
  const present = (code: OriginBusinessPlanningAuditViolationCode) =>
    remaining.some((violation) => violation.code === code);
  if (fixedCount > 0) {
    sentences.push({
      codes: [],
      text:
        language === "ja"
          ? "数値の一部を、回答に記載された計算式に合わせて修正しました。"
          : "Some figures were corrected to match the calculations stated in the answer.",
    });
  }
  const numericPresent = NUMERIC_VIOLATION_CODES.filter(present);
  if (numericPresent.length > 0) {
    sentences.push({
      codes: numericPresent,
      text:
        language === "ja"
          ? "計算の記載と結果が一致していない数値があります。お使いになる前に、数値を確認してください。"
          : "Some figures do not match the calculations stated for them. Please check the numbers before using them.",
    });
  }
  if (present("MIXED_CURRENCY")) {
    sentences.push({
      codes: ["MIXED_CURRENCY"],
      text:
        language === "ja"
          ? "円とドルの金額が混ざっています。換算の前提が書かれていないため、そのままでは金額を比べられません。"
          : "Yen and dollar amounts are mixed, and no conversion basis is stated, so the amounts cannot be compared as they are.",
    });
  }
  if (present("DISTANCE_LIMIT_EXCEEDED")) {
    sentences.push({
      codes: ["DISTANCE_LIMIT_EXCEEDED"],
      text:
        language === "ja"
          ? "距離や時間の上限と、内訳の合計が一致していません（上限を超えています）。お使いになる前に、数値を確認してください。"
          : "A stated distance or duration limit is exceeded by the sum of its breakdown. Please check the figures before using them.",
    });
  }
  const labelMismatches = remaining.filter((violation) => violation.code === "DEADLINE_LABEL_MISMATCH");
  if (labelMismatches.length > 0) {
    // Specific, not generic (§107 F3, on the external design): name
    // the date, the label it carries, and where the date actually
    // falls from the base day, and ask the reader to go by the
    // date. The tone is a confirmation request, not an assertion —
    // the label itself is never rewritten here (that step needs
    // its own approval).
    const examples = labelMismatches.slice(0, 2).map((violation) => {
      const month = Number(violation.detail.month);
      const day = Number(violation.detail.day);
      const label = String(violation.detail.label ?? "");
      const diff = Number(violation.detail.daysFromBase);
      if (language === "ja") {
        const actual = diff > 0 ? `基準日から${diff}日後` : diff < 0 ? `基準日から${-diff}日前` : "基準日当日";
        return `『${month}月${day}日』は『${label}』ではなく、${actual}にあたります`;
      }
      const actual = diff > 0 ? `${diff} day${diff === 1 ? "" : "s"} after the base date`
        : diff < 0 ? `${-diff} day${diff === -1 ? "" : "s"} before the base date`
        : "the base date itself";
      return `'${month}/${day}' falls ${actual}, not '${label}'`;
    });
    const suffix = labelMismatches.length > examples.length ? (language === "ja" ? "など" : ", and others") : "";
    sentences.push({
      codes: ["DEADLINE_LABEL_MISMATCH"],
      text:
        language === "ja"
          ? `注意：期限の日付と目安の表示が合っていない可能性があります（${examples.join("、")}${suffix}）。日付を基準にご確認ください。`
          : `Note: a deadline date may not match the label stated for it (${examples.join("; ")}${suffix}). Please go by the dates themselves.`,
    });
  }
  if (present("DEADLINE_LABEL_UNVERIFIABLE")) {
    sentences.push({
      codes: ["DEADLINE_LABEL_UNVERIFIABLE"],
      text:
        language === "ja"
          ? "期限の目安の表示（「1か月以内」など）が、日付と照らして確認できないものがあります。"
          : "Some deadline labels (such as \"within 1 month\") cannot be verified against their dates.",
    });
  }
  const pastDeadlines = remaining.filter((violation) => violation.code === "DEADLINE_PAST");
  if (pastDeadlines.length > 0) {
    const dates = pastDeadlines
      .map((violation) => ({
        year: Number(violation.detail.year),
        month: Number(violation.detail.month),
        day: Number(violation.detail.day),
      }))
      .sort((a, b) => a.year - b.year || a.month - b.month || a.day - b.day);
    const shown = dates.slice(0, 2).map((date) =>
      language === "ja"
        ? `${date.year}年${date.month}月${date.day}日`
        : `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`,
    );
    const suffix = dates.length > shown.length ? (language === "ja" ? " など" : ", and others") : "";
    sentences.push({
      codes: ["DEADLINE_PAST"],
      text:
        language === "ja"
          ? `期限として、すでに過ぎた日付（${shown.join("、")}${suffix}）が含まれています。`
          : `A deadline date that has already passed (${shown.join(", ")}${suffix}) is included.`,
    });
  }
  const missingParts = [
    ...new Set(
      remaining
        .filter((violation) => violation.code === "REQUIRED_PART_MISSING")
        .map((violation) => String(violation.detail.part)),
    ),
  ];
  if (missingParts.length > 0) {
    sentences.push({
      codes: ["REQUIRED_PART_MISSING"],
      text:
        language === "ja"
          ? `この回答には${missingParts.map((part) => `「${part}」`).join("")}の項目が含まれていません。`
          : `This answer does not include the following required sections: ${missingParts.join(", ")}.`,
    });
  }
  if (present("ASSUMPTION_LABELLING_MISSING")) {
    sentences.push({
      codes: ["ASSUMPTION_LABELLING_MISSING"],
      text:
        language === "ja"
          ? "数値の一部は仮置き（仮定）ですが、その表示がありません。"
          : "Some figures are assumptions, but they are not labelled as such.",
    });
  }
  if (present("OWNER_MISSING")) {
    sentences.push({
      codes: ["OWNER_MISSING"],
      text: language === "ja" ? "担当の記載がありません。" : "No owner is assigned in the plan.",
    });
  }
  if (present("DEADLINE_MISSING")) {
    sentences.push({
      codes: ["DEADLINE_MISSING"],
      text: language === "ja" ? "期限の記載がありません。" : "No deadline is stated in the plan.",
    });
  }
  if (sentences.length === 0) return null;
  const header = options?.minimal
    ? language === "ja"
      ? "**簡易チェックで気づいた点**"
      : "**Points from a quick check**"
    : language === "ja"
      ? "**自動チェックで気づいた点**"
      : "**Points found by an automatic check**";
  return {
    text: `\n\n---\n\n${header}\n${sentences.map((sentence) => `- ${sentence.text}`).join("\n")}`,
    codes: sentences.flatMap((sentence) => sentence.codes),
  };
}

export interface OriginBusinessPlanningAuditGateOutcome {
  /** The GLOBAL stage-2 mode selected by env. Per-item overrides
   * (§107 F3) can still make the gate act on individual items
   * while this reads "shadow"; notedCodes and fixedCount report
   * what was actually enforced. */
  mode: OriginBusinessPlanningAuditMode;
  /** The text to deliver: the original when nothing was enforced,
   * the corrected and/or note-appended text when at least one
   * item resolved to enforce. */
  answerText: string;
  result: OriginBusinessPlanningAuditResult | null;
  fixedCount: number;
  notedCodes: readonly OriginBusinessPlanningAuditViolationCode[];
  remainingViolations: readonly OriginBusinessPlanningAuditViolation[];
  /** True when the gate ran as the minimal fallback (§107
   * expansion §4-③): the request classified as null but was a
   * near-miss, so only the distance and deadline-label items
   * were eligible and the note is headed as a quick check. */
  minimal: boolean;
}

/**
 * Router-facing gate. When no violation's item resolves to enforce
 * it reproduces the stage-1 behaviour exactly (audit + log, text
 * untouched). Otherwise it applies the deterministic formula fixes
 * that survive a full re-audit — for enforced items only — and
 * appends the disclosure note for the enforced remainder; violations
 * whose item stays in shadow are logged in the result but never
 * fixed or noted. The gate is isolated in a try/catch: any audit
 * failure delivers the original text, exactly as in shadow mode.
 */
export function applyOriginBusinessPlanningAuditGate(input: {
  requestId: string;
  profile: OriginBusinessPlanningProfile | null;
  answerText: string;
  requestText?: string;
  /** The classification input text, used only when profile is
   * null: a near-miss there activates the minimal fallback
   * (§107 expansion §4-③) instead of the gate staying silent. */
  fallbackText?: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  language?: "ja" | "en";
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): OriginBusinessPlanningAuditGateOutcome {
  const mode = resolveOriginBusinessPlanningAuditMode(input.env);
  const unchanged: OriginBusinessPlanningAuditGateOutcome = {
    mode,
    answerText: input.answerText,
    result: null,
    fixedCount: 0,
    notedCodes: [],
    remainingViolations: [],
    minimal: false,
  };
  // Minimal fallback (§107 expansion §4-③, Claude design
  // 2026-12-07): a request that classified as null but hit at
  // least two personal-plan signal groups is a near-miss, not
  // a clean non-planning request. Run the audit against a
  // synthetic profile and keep ONLY the two kind-independent
  // items (distance, deadline label) eligible below, so the
  // approved enforcement reaches the shapes classification
  // still misses — with the note headed as a quick check.
  let profile = input.profile;
  let minimal = false;
  if (!profile && input.fallbackText && detectOriginPlanningNearMiss(input.fallbackText)) {
    profile = { kind: "outing-plan", figures: {}, backcast: null };
    minimal = true;
  }
  if (!profile) return unchanged;
  // Sales-analysis scope (coordinator ruling, 2026-11-30, slice 1):
  // the kind ships instruction-only via the answer quality policy.
  // The audit gate's scope is deliberately NOT widened to it in this
  // slice — no shadow result, no fixes, no notes for sales answers —
  // until the coordinator widens the gate from measured instruction
  // compliance. Removing this guard is the one-line widening step.
  if (profile.kind === "sales-analysis") return unchanged;
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  try {
    const rawResult = auditOriginBusinessPlanningAnswer(profile, input.answerText, {
      now: input.now,
      requestText: input.requestText,
    });
    const result: OriginBusinessPlanningAuditResult = minimal
      ? {
          ...rawResult,
          violations: rawResult.violations.filter(
            (violation) =>
              violation.code === "DISTANCE_LIMIT_EXCEEDED" ||
              violation.code === "DEADLINE_LABEL_MISMATCH" ||
              violation.code === "DEADLINE_LABEL_UNVERIFIABLE",
          ),
        }
      : rawResult;
    // Stage 2 acts per check item (§107 F3): a violation is fixed
    // or noted only when its item resolves to enforce under this
    // env. When nothing resolves to enforce the gate is exactly
    // the stage-1 shadow hook — log only, text untouched.
    const itemModeOf = (violation: OriginBusinessPlanningAuditViolation) =>
      resolveOriginBusinessPlanningAuditViolationMode(input.env, violation.code);
    const enforcedViolations = result.violations.filter((violation) => itemModeOf(violation) === "enforce");
    if (enforcedViolations.length === 0) {
      emitOriginBusinessPlanningAuditShadowLog(logger, input.requestId, result);
      return { ...unchanged, result, remainingViolations: result.violations, minimal };
    }
    let answerText = input.answerText;
    let remaining: readonly OriginBusinessPlanningAuditViolation[] = result.violations;
    let fixedCount = 0;
    const candidates = findFormulaFixCandidates(input.answerText, enforcedViolations);
    if (candidates.length > 0) {
      const fixedText = applyFormulaFixCandidates(input.answerText, candidates);
      const after = auditOriginBusinessPlanningAnswer(profile, fixedText, {
        now: input.now,
        requestText: input.requestText,
      });
      if (formulaFixesAreSafe(result.violations, candidates, after.violations)) {
        answerText = fixedText;
        remaining = after.violations;
        fixedCount = candidates.length;
      }
    }
    const note = buildAuditDisclosureNote(
      remaining.filter((violation) => itemModeOf(violation) === "enforce"),
      fixedCount,
      input.language ?? "ja",
      { minimal },
    );
    if (note) answerText += note.text;
    logger("[origin-chat] business planning audit (enforce)", {
      requestId: input.requestId,
      kind: result.kind,
      mode,
      minimal,
      itemModes: {
        "deadline-label": resolveOriginBusinessPlanningAuditItemMode(input.env, "deadline-label"),
        distance: resolveOriginBusinessPlanningAuditItemMode(input.env, "distance"),
      },
      fixedCount,
      notedCodes: note?.codes ?? [],
      remainingViolationCount: remaining.length,
      remainingViolationCodes: [...new Set(remaining.map((violation) => violation.code))],
      checks: result.checks,
    });
    return {
      mode,
      answerText,
      result,
      fixedCount,
      notedCodes: note?.codes ?? [],
      remainingViolations: remaining,
      minimal,
    };
  } catch (error) {
    logger("[origin-chat] business planning audit (gate) failed", {
      requestId: input.requestId,
      auditError: error instanceof Error ? error.name : "UnknownError",
    });
    return unchanged;
  }
}

// ---------------------------------------------------------------------------
// General numeric consistency (DR-P20, 2026-12-01): the planning audit
// above never runs on a plain calculation answer (its arming requires a
// business-planning classification), and its checks are all internal to
// the answer (formulas, sums, premise tables). The production incident
// behind this section was a consumption-tax answer whose conclusion was
// right (220万円) while its breakdown table was uniformly one digit
// small (200,000 / 20,000 / 220,000円) — internally consistent, so no
// internal check can see it. The two checks below anchor the answer to
// the two external references a calculation answer always has: the
// figures the request itself stated, and the answer's own conclusion
// restating its table's total.
//
// - BASE_FIGURE_REQUEST_MISMATCH: when the request states exactly one
//   yen figure and the answer's breakdown table carries a base row
//   (税抜・本体・元金・定価), the row's value must equal the request's
//   figure after unit conversion. This is decisive, not a suspicion:
//   the request is the ground truth for its own base amount.
// - TOTAL_PROSE_MISMATCH: a prose line that names the table total's
//   label (e.g. 税込 for a 税込合計 row) and restates a yen figure with
//   the total's own significant digits but a different value has
//   restated the total at a different magnitude. Pairing by label and
//   by significant digits keeps unrelated figures on the same line
//   (the base amount next to the total) out of the comparison.
//
// Both checks are detection-only: which side is wrong is decidable
// here (the request's figure and the recomputation agree against the
// table), but no fixer is attached; arming (shadow logging first, on
// calculation-shaped answers) is a separate routing decision.
// ---------------------------------------------------------------------------

export type OriginGeneralNumericViolationCode = "BASE_FIGURE_REQUEST_MISMATCH" | "TOTAL_PROSE_MISMATCH";

export interface OriginGeneralNumericViolation {
  code: OriginGeneralNumericViolationCode;
  detail: Readonly<Record<string, string | number>>;
}

const TOTAL_ROW_LABEL = /(合計|総額|総計)/;
const BASE_ROW_LABEL = /(税抜|本体|元金|定価)/;

/** The significant digits of a yen value: 2,200,000 and 220,000 are both "22". */
function significantDigits(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";
  const digits = String(Math.round(Math.abs(value)));
  return digits.replace(/0+$/, "") || "0";
}

function yenTokensIn(text: string): NumToken[] {
  return tokenizeLine(text.replace(/\*/g, "")).filter((token) => token.dimension === "yen");
}

function lastYenTokenInRow(row: readonly string[]): NumToken | null {
  for (let c = row.length - 1; c >= 0; c--) {
    const tokens = yenTokensIn(row[c]);
    if (tokens.length > 0) return tokens[tokens.length - 1];
  }
  return null;
}

export interface OriginGeneralNumericConsistencyResult {
  violations: readonly OriginGeneralNumericViolation[];
}

export function checkOriginGeneralNumericConsistency(input: {
  requestText: string;
  answerText: string;
}): OriginGeneralNumericConsistencyResult {
  const violations: OriginGeneralNumericViolation[] = [];
  const request = normalizeAuditText(input.requestText);
  const answer = normalizeAuditText(input.answerText);
  const answerLines = answer.split("\n");
  const tables = parseTables(answerLines);
  const tableLineIndexes = new Set<number>();
  for (const table of tables) {
    for (let i = table.startLine; i <= table.endLine; i++) tableLineIndexes.add(i);
  }

  // The request's yen figures: exactly one is an unambiguous base.
  const requestYen = yenTokensIn(request.replace(/\n/g, " "));
  const requestBase = requestYen.length === 1 ? requestYen[0].value : null;

  for (const table of tables) {
    let totalRow: { label: string; value: number } | null = null;
    for (const row of table.rows) {
      if (row.length < 2) continue;
      const label = row[0];
      const value = lastYenTokenInRow(row);
      if (value === null) continue;
      if (TOTAL_ROW_LABEL.test(label)) totalRow = { label, value: value.value };
      if (requestBase !== null && BASE_ROW_LABEL.test(label) && !numbersAgree(requestBase, value.value)) {
        violations.push({
          code: "BASE_FIGURE_REQUEST_MISMATCH",
          detail: { requestYen: requestBase, rowYen: value.value, rowLabel: label },
        });
      }
    }
    if (totalRow !== null) {
      const keywords = [totalRow.label, totalRow.label.replace(/合計|総額|総計/g, "")].filter(
        (keyword) => keyword.length > 0,
      );
      const totalDigits = significantDigits(totalRow.value);
      answerLines.forEach((line, index) => {
        if (tableLineIndexes.has(index)) return;
        if (!keywords.some((keyword) => line.includes(keyword))) return;
        for (const token of yenTokensIn(line)) {
          if (significantDigits(token.value) === totalDigits && !numbersAgree(totalRow.value, token.value)) {
            violations.push({
              code: "TOTAL_PROSE_MISMATCH",
              detail: { tableTotalYen: totalRow.value, proseYen: token.value, rowLabel: totalRow.label },
            });
          }
        }
      });
    }
  }

  return { violations };
}

/**
 * Shadow hook for the chat routers (DR-P20 arming, coordinator ruling
 * 2026-12-01): runs the general numeric consistency checks on a
 * finished answer and records firings in the server log. The entry
 * condition is structural — the checks themselves only fire on an
 * answer carrying a breakdown table with a base or total row — so no
 * intent classification gates this hook, and it runs on every chat
 * route. Log-only: the delivered answer is never read back or
 * altered, the hook is isolated in a try/catch so it cannot affect
 * delivery, and the log fields carry codes and numbers only — never
 * answer text (the row label stays in the violation detail for
 * offline measurement, out of the log line). Only firings are
 * logged; a clean answer produces no line. The gate below enforces
 * BASE_FIGURE_REQUEST_MISMATCH with a disclosure note (revised
 * ruling, 2026-12-01); TOTAL_PROSE_MISMATCH stays a shadow-only
 * signal regardless, and this hook remains the record for any
 * delivery path the gate did not process.
 */
function emitOriginGeneralNumericShadowLog(
  logger: (message: string, fields: Record<string, unknown>) => void,
  requestId: string,
  result: OriginGeneralNumericConsistencyResult,
): void {
  if (result.violations.length === 0) return;
  logger("[origin-chat] general numeric consistency (shadow)", {
    requestId,
    violationCount: result.violations.length,
    violationCodes: [...new Set(result.violations.map((violation) => violation.code))],
    baseFigureMismatches: result.violations
      .filter((violation) => violation.code === "BASE_FIGURE_REQUEST_MISMATCH")
      .map((violation) => ({ requestYen: violation.detail.requestYen, rowYen: violation.detail.rowYen })),
    totalProseMismatches: result.violations
      .filter((violation) => violation.code === "TOTAL_PROSE_MISMATCH")
      .map((violation) => ({ tableTotalYen: violation.detail.tableTotalYen, proseYen: violation.detail.proseYen })),
  });
}

export function logOriginGeneralNumericConsistencyShadow(input: {
  requestId: string;
  requestText: string;
  answerText: string;
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): OriginGeneralNumericConsistencyResult | null {
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  try {
    const result = checkOriginGeneralNumericConsistency({
      requestText: input.requestText,
      answerText: input.answerText,
    });
    emitOriginGeneralNumericShadowLog(logger, input.requestId, result);
    return result;
  } catch (error) {
    logger("[origin-chat] general numeric consistency (shadow) failed", {
      requestId: input.requestId,
      auditError: error instanceof Error ? error.name : "UnknownError",
    });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Enforcement for BASE_FIGURE_REQUEST_MISMATCH (DR-P20, coordinator
// ruling revised 2026-12-01: the owner directed a thorough resolution,
// so this code enforces from the start rather than after a shadow
// phase). The anchor is the request's own amount — ground truth — and
// the firing condition (exactly one yen figure in the request, a
// labelled base row that disagrees) leaves structurally almost no
// room for a false positive. The correction form is the planning
// audit's disclosure note: the figures themselves are NOT rewritten
// (recomputing the rest of the breakdown — the tax, the total — is
// not deterministic from the base row alone), and the note states
// concretely which row differs from the request's amount, by how
// much. TOTAL_PROSE_MISMATCH never enforces: it stays the shadow
// signal above.
// ---------------------------------------------------------------------------

function formatYenForNote(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function buildBaseFigureNote(
  violations: readonly OriginGeneralNumericViolation[],
  language: "ja" | "en",
): string | null {
  const base = violations.filter((violation) => violation.code === "BASE_FIGURE_REQUEST_MISMATCH");
  if (base.length === 0) return null;
  const header = language === "ja" ? "**自動チェックで気づいた点**" : "**Points found by an automatic check**";
  const lines = base.map((violation) => {
    const requestYen = Number(violation.detail.requestYen);
    const rowYen = Number(violation.detail.rowYen);
    const label = String(violation.detail.rowLabel ?? "");
    const diff = Math.abs(requestYen - rowYen);
    return language === "ja"
      ? `- 表の「${label}」の金額は${formatYenForNote(rowYen)}円ですが、ご依頼の金額は${formatYenForNote(requestYen)}円で、${formatYenForNote(diff)}円異なっています。`
      : `- The table's "${label}" row states ¥${formatYenForNote(rowYen)}, but the amount in your request is ¥${formatYenForNote(requestYen)} — a difference of ¥${formatYenForNote(diff)}.`;
  });
  return `\n\n---\n\n${header}\n${lines.join("\n")}`;
}

export interface OriginGeneralNumericGateOutcome {
  /** The text to deliver: the original, plus the disclosure note
   * when a base-figure mismatch was found. */
  answerText: string;
  result: OriginGeneralNumericConsistencyResult | null;
  notedCodes: readonly OriginGeneralNumericViolationCode[];
}

/**
 * Router-facing gate: runs the consistency checks, records every
 * firing through the shadow log line, and appends the disclosure
 * note for base-figure mismatches. Isolated in a try/catch — a
 * checker failure delivers the original text, exactly as the shadow
 * hook would have left it.
 */
export function applyOriginGeneralNumericConsistencyGate(input: {
  requestId: string;
  requestText: string;
  answerText: string;
  language?: "ja" | "en";
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): OriginGeneralNumericGateOutcome {
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  const unchanged: OriginGeneralNumericGateOutcome = { answerText: input.answerText, result: null, notedCodes: [] };
  try {
    const result = checkOriginGeneralNumericConsistency({
      requestText: input.requestText,
      answerText: input.answerText,
    });
    emitOriginGeneralNumericShadowLog(logger, input.requestId, result);
    const note = buildBaseFigureNote(result.violations, input.language ?? "ja");
    if (note === null) return { answerText: input.answerText, result, notedCodes: [] };
    logger("[origin-chat] general numeric consistency (enforce)", {
      requestId: input.requestId,
      notedCodes: ["BASE_FIGURE_REQUEST_MISMATCH"],
      baseFigureMismatchCount: result.violations.filter(
        (violation) => violation.code === "BASE_FIGURE_REQUEST_MISMATCH",
      ).length,
    });
    return { answerText: `${input.answerText}${note}`, result, notedCodes: ["BASE_FIGURE_REQUEST_MISMATCH"] };
  } catch (error) {
    logger("[origin-chat] general numeric consistency (gate) failed", {
      requestId: input.requestId,
      auditError: error instanceof Error ? error.name : "UnknownError",
    });
    return unchanged;
  }
}

/**
 * Streaming-router arming heuristic for the gate above: whether a
 * request could produce the answer shape the base-figure check
 * anchors — exactly one yen figure in the request (the check's own
 * precondition) plus a rate or tax/calculation marker. This decides
 * only whether the streamed answer is buffered so the gate can run
 * before release; the check itself stays purely structural, and an
 * unarmed answer is still gate-checked at completion (the note then
 * rides a final delta, and TOTAL_PROSE is logged either way).
 */
export function originGeneralNumericGateMayArm(requestText: string): boolean {
  const normalized = normalizeAuditText(requestText);
  if (yenTokensIn(normalized.replace(/\n/g, " ")).length !== 1) return false;
  return /%|消費税|税込|税抜|計算/.test(normalized);
}

// ---------------------------------------------------------------------------
// Prose quantitative claims (DR-P25, 2026-12-01): quantitative
// assertions about the world — a multiplier, a percentage change —
// stated in an answer's prose with nothing behind them. The
// production shape (f13acc6c): a sales-advice answer asserted
// 「既存顧客は新規獲得コストが約3倍高い」 — subject and predicate
// inverted against the folklore it half-remembered, the figure
// unsourced, on the direct path with an empty evidence set. The
// numeric audits above anchor on the request's own figures and on
// tables; a free-floating ratio in prose has no anchor and passed
// every layer. This checker is detection-only (shadow): it records
// the class so its size can be measured before any enforcement is
// considered. A claim is NOT flagged when the sentence itself
// carries its backing or its framing: a citation marker or a named
// attribution （〜によると／〜の調査では), a hearsay hedge
// （と言われている／という説がある — attributed folklore is not an
// assertion), an explicit assumption label （仮定／前提／想定 — the
// planning discipline's own marker), a conditional/scenario frame
// （仮に／もし／場合), or a restatement of a figure the request
// itself supplied. Tables and code fences are other checkers'
// territory and are skipped.
// ---------------------------------------------------------------------------

export type OriginProseQuantitativeClaimKind = "multiplier" | "percent-change";

export interface OriginProseQuantitativeClaimViolation {
  code: "UNSOURCED_QUANTITATIVE_CLAIM";
  detail: {
    kind: OriginProseQuantitativeClaimKind;
    value: number;
    /** The offending sentence, for offline measurement only — the
     * shadow log line never carries answer text. */
    sentence: string;
  };
}

export interface OriginProseQuantitativeClaimsResult {
  violations: readonly OriginProseQuantitativeClaimViolation[];
}

const PROSE_MULTIPLIER_PATTERN = /(\d+(?:\.\d+)?)\s*倍/g;
const PROSE_PERCENT_CHANGE_PATTERN =
  /(\d+(?:\.\d+)?)\s*(?:%|％|パーセント)\s*(?:ポイント)?\s*(?:の)?\s*(?:増加|減少|上昇|低下|改善|悪化|向上|増|減)/g;
const PROSE_CLAIM_BACKING_PATTERN =
  /\[\s*S?\d+\s*\]|https?:\/\/|出典|によると|の調査|のデータ|の統計|の発表/;
const PROSE_CLAIM_HEDGE_PATTERN = /と言われ|とされる|という説|俗説|通説/;
const PROSE_CLAIM_ASSUMPTION_PATTERN = /仮定|前提として|想定では|想定する|シナリオ/;
const PROSE_CLAIM_CONDITIONAL_PATTERN = /仮に|もし|の場合|ならば/;

function proseClaimSentences(answerText: string): string[] {
  const sentences: string[] = [];
  let inFence = false;
  for (const rawLine of answerText.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (line.startsWith("|")) continue;
    const stripped = line.replace(/^[-*・]\s*/, "").replace(/\*\*/g, "");
    if (!stripped) continue;
    for (const part of stripped.split(/(?<=[。！？])/)) {
      const sentence = part.trim();
      if (!sentence) continue;
      // A citation marker that rides immediately after the sentence
      // terminator ("…でした。[S1](url)") backs the sentence it
      // follows; keep it attached instead of splitting it away.
      if (/^\[\s*S?\d+\s*\]\(/.test(sentence) && sentences.length > 0) {
        sentences[sentences.length - 1] += sentence;
        continue;
      }
      sentences.push(sentence);
    }
  }
  return sentences;
}

function requestQuantitativeValues(requestText: string): {
  multipliers: Set<number>;
  percents: Set<number>;
  numbers: Set<number>;
} {
  const normalized = normalizeAuditText(requestText);
  const multipliers = new Set<number>();
  const percents = new Set<number>();
  const numbers = new Set<number>();
  for (const match of normalized.matchAll(PROSE_MULTIPLIER_PATTERN)) {
    multipliers.add(Number(match[1]));
  }
  PROSE_MULTIPLIER_PATTERN.lastIndex = 0;
  for (const match of normalized.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|％|パーセント)/g)) {
    percents.add(Number(match[1]));
  }
  for (const match of normalized.matchAll(/\d+(?:\.\d+)?/g)) {
    numbers.add(Number(match[0]));
  }
  return { multipliers, percents, numbers };
}

/**
 * A multiplier stated as arithmetic on a figure the request itself
 * supplied — 「100円の3倍で300円」 — is a derivation, not a claim
 * about the world. The production assertion （コストが約3倍高い)
 * carries no numeric base and is untouched by this exemption.
 */
function multiplierIsDerived(sentence: string, matchIndex: number, requestNumbers: Set<number>): boolean {
  const prefix = sentence.slice(0, matchIndex);
  const base = prefix.match(/(\d+(?:\.\d+)?)\s*(?:円|個|人|件|台|本|枚|倍)?\s*の\s*$/);
  return base !== null && requestNumbers.has(Number(base[1]));
}

export function checkOriginProseQuantitativeClaims(input: {
  requestText: string;
  answerText: string;
}): OriginProseQuantitativeClaimsResult {
  const violations: OriginProseQuantitativeClaimViolation[] = [];
  const answer = normalizeAuditText(input.answerText);
  const requestValues = requestQuantitativeValues(input.requestText);
  for (const sentence of proseClaimSentences(answer)) {
    if (PROSE_CLAIM_BACKING_PATTERN.test(sentence)) continue;
    if (PROSE_CLAIM_HEDGE_PATTERN.test(sentence)) continue;
    if (PROSE_CLAIM_ASSUMPTION_PATTERN.test(sentence)) continue;
    if (PROSE_CLAIM_CONDITIONAL_PATTERN.test(sentence)) continue;
    if (/[？?]$/.test(sentence)) continue;
    for (const match of sentence.matchAll(PROSE_MULTIPLIER_PATTERN)) {
      const value = Number(match[1]);
      if (requestValues.multipliers.has(value)) continue;
      if (multiplierIsDerived(sentence, match.index ?? 0, requestValues.numbers)) continue;
      violations.push({
        code: "UNSOURCED_QUANTITATIVE_CLAIM",
        detail: { kind: "multiplier", value, sentence },
      });
    }
    PROSE_MULTIPLIER_PATTERN.lastIndex = 0;
    for (const match of sentence.matchAll(PROSE_PERCENT_CHANGE_PATTERN)) {
      const value = Number(match[1]);
      if (requestValues.percents.has(value)) continue;
      violations.push({
        code: "UNSOURCED_QUANTITATIVE_CLAIM",
        detail: { kind: "percent-change", value, sentence },
      });
    }
    PROSE_PERCENT_CHANGE_PATTERN.lastIndex = 0;
  }
  return { violations };
}

/**
 * Shadow hook for the chat routers (DR-P25): records unsourced
 * quantitative claims in a finished answer. Log-only, isolated in a
 * try/catch, and the log fields carry codes, kinds and values only —
 * never answer text. Only firings are logged.
 */
export function logOriginProseQuantitativeClaimsShadow(input: {
  requestId: string;
  requestText: string;
  answerText: string;
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): OriginProseQuantitativeClaimsResult | null {
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  try {
    const result = checkOriginProseQuantitativeClaims({
      requestText: input.requestText,
      answerText: input.answerText,
    });
    if (result.violations.length > 0) {
      logger("[origin-chat] prose quantitative claims (shadow)", {
        requestId: input.requestId,
        violationCount: result.violations.length,
        violationCodes: ["UNSOURCED_QUANTITATIVE_CLAIM"],
        claims: result.violations.map((violation) => ({
          kind: violation.detail.kind,
          value: violation.detail.value,
        })),
      });
    }
    return result;
  } catch (error) {
    logger("[origin-chat] prose quantitative claims (shadow) failed", {
      requestId: input.requestId,
      auditError: error instanceof Error ? error.name : "UnknownError",
    });
    return null;
  }
}

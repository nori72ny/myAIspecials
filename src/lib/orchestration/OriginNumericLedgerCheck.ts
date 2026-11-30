/**
 * Numeric ledger check — Numeric Analysis Engine Phase 1 Wave 2,
 * design §7.2 (~/workspace/origin-fix/NUMERIC_PHASE1_DETAIL_DESIGN_
 * 2026-11-29.md).
 *
 * The document route's numbers are kept in a ledger: every figure
 * has a value, a unit and a provenance — stated in the input
 * ("input"), computed by a self-checked primitive ("primitive"), or
 * explicitly assumed ("assumption"). This module checks a finished
 * answer against the ledger:
 *
 * - A unit-bearing number in the answer that matches no ledger
 *   entry, and cannot be reconstructed from ledger entries THROUGH
 *   THE PRIMITIVES (pairwise sums / differences of money entries,
 *   share percents against the total or against another entry), is
 *   reported. Reconstruction never uses
 *   ad-hoc arithmetic in this module — it calls
 *   originNumericPrimitives, whose results are self-checked.
 * - A number in a sentence that explicitly marks an assumption
 *   (仮置き / 仮定 / 想定) is exempt: an openly stated assumption is
 *   not an unsourced figure.
 * - Ledger entries of provenance "primitive" can only be built
 *   from a primitive outcome that passed its self-checks
 *   (ledgerEntryFromPrimitiveOutcome returns null otherwise).
 *
 * Shadow only: the logger records counts and codes, never the text,
 * and never alters delivery. Enforce is a separate per-detector
 * decision (coordinator ruling 2026-11-29).
 */

import {
  numericSharePercent,
  type NumericPrimitiveOutcome,
} from "../../search/originNumericPrimitives.js";

export type NumericLedgerUnit = "yen" | "percent";

export type NumericLedgerProvenance = "input" | "primitive" | "assumption";

export interface NumericLedgerEntry {
  id: string;
  label: string;
  value: number;
  unit: NumericLedgerUnit;
  provenance: NumericLedgerProvenance;
  /** Set when provenance is "primitive": the primitive that produced it. */
  primitiveName?: string;
}

export interface NumericLedgerViolation {
  code: "LEDGER_VALUE_NOT_IN_LEDGER";
  raw: string;
  value: number;
  unit: NumericLedgerUnit;
}

export interface NumericLedgerCheckResult {
  violations: NumericLedgerViolation[];
  checkedCount: number;
  ledgerSize: number;
}

const MAX_LEDGER_ENTRIES = 60;

/* ------------------------------------------------------------------ */
/* Extraction (unit-bearing tokens only; bare counts are not figures)  */
/* ------------------------------------------------------------------ */

interface ExtractedFigure {
  raw: string;
  value: number;
  unit: NumericLedgerUnit;
  sentence: string;
}

// Figure extraction runs on user-provided text, so the numeric token is
// never matched with a quantified regex (any quantified number pattern is
// a polynomial-ReDoS hazard here — CodeQL js/polynomial-redos). Instead,
// unit tokens are located with a literal alternation and the number is
// read by a linear backward scan over [0-9,.] characters.
const UNIT_PATTERN = /(億円|万円|円|%|％)/g;
const NUMERIC_SPAN_CHAR = /[0-9,.]/;
const WHITESPACE_CHAR = /\s/;

function extractFigures(text: string): ExtractedFigure[] {
  const normalized = text.normalize("NFKC");
  const sentences = normalized.split(/(?<=[。！？\n])/);
  const figures: ExtractedFigure[] = [];
  for (const sentence of sentences) {
    for (const match of sentence.matchAll(UNIT_PATTERN)) {
      const unitToken = match[1];
      const unitStart = match.index;
      // Skip whitespace before the unit, then scan the numeric span back.
      let start = unitStart;
      while (start > 0 && WHITESPACE_CHAR.test(sentence[start - 1])) start -= 1;
      const numberEnd = start;
      while (start > 0 && NUMERIC_SPAN_CHAR.test(sentence[start - 1])) start -= 1;
      const rawNumber = sentence.slice(start, numberEnd);
      if (!/\d/.test(rawNumber)) continue;
      if (rawNumber.indexOf(".") !== rawNumber.lastIndexOf(".")) continue;
      const base = Number(rawNumber.replace(/,/g, ""));
      if (!Number.isFinite(base)) continue;
      const raw = sentence.slice(start, unitStart + unitToken.length);
      if (unitToken === "%" || unitToken === "％") {
        figures.push({ raw, value: base, unit: "percent", sentence });
      } else {
        const multiplier = unitToken === "億円" ? 100000000 : unitToken === "万円" ? 10000 : 1;
        figures.push({ raw, value: base * multiplier, unit: "yen", sentence });
      }
    }
  }
  return figures;
}

/* ------------------------------------------------------------------ */
/* Ledger construction                                                 */
/* ------------------------------------------------------------------ */

/** Ledger entries for the figures stated in the input texts. */
export function buildNumericLedgerFromInputTexts(texts: readonly string[]): NumericLedgerEntry[] {
  const entries: NumericLedgerEntry[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const figure of extractFigures(text)) {
      const key = `${figure.unit}:${figure.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        id: `L${entries.length + 1}`,
        label: figure.raw,
        value: figure.value,
        unit: figure.unit,
        provenance: "input",
      });
      if (entries.length >= MAX_LEDGER_ENTRIES) return entries;
    }
  }
  return entries;
}

/**
 * A "primitive" ledger entry can only be built from a primitive
 * outcome that passed its self-checks. A failed outcome yields null:
 * an unchecked number never enters the ledger.
 */
export function ledgerEntryFromPrimitiveOutcome(input: {
  id: string;
  label: string;
  unit: NumericLedgerUnit;
  primitiveName: string;
  outcome: NumericPrimitiveOutcome<number>;
}): NumericLedgerEntry | null {
  if (!input.outcome.ok) return null;
  return {
    id: input.id,
    label: input.label,
    value: input.outcome.value,
    unit: input.unit,
    provenance: "primitive",
    primitiveName: input.primitiveName,
  };
}

/* ------------------------------------------------------------------ */
/* Reconstruction through the primitives                               */
/* ------------------------------------------------------------------ */

function derivedValues(entries: readonly NumericLedgerEntry[]): { value: number; unit: NumericLedgerUnit }[] {
  const derived: { value: number; unit: NumericLedgerUnit }[] = [];
  const money = entries.filter((e) => e.unit === "yen").map((e) => e.value);
  for (let i = 0; i < money.length; i += 1) {
    for (let j = 0; j < money.length; j += 1) {
      if (i === j) continue;
      derived.push({ value: money[i] + money[j], unit: "yen" });
      if (money[i] - money[j] > 0) derived.push({ value: money[i] - money[j], unit: "yen" });
    }
  }
  const total = money.reduce((a, v) => a + v, 0);
  if (total > 0) {
    for (const value of money) {
      const share = numericSharePercent(value, total);
      if (share.ok) derived.push({ value: share.value, unit: "percent" });
    }
  }
  // Pairwise ratios (a margin is a difference over a base figure, a
  // rate is one figure over another): any share of one ledger figure
  // in another, through the share primitive.
  for (let i = 0; i < money.length; i += 1) {
    for (let j = 0; j < money.length; j += 1) {
      if (i === j || money[j] <= 0) continue;
      const share = numericSharePercent(money[i], money[j]);
      if (share.ok) derived.push({ value: share.value, unit: "percent" });
      const diffShare = numericSharePercent(money[j] - money[i], money[j]);
      if (diffShare.ok) derived.push({ value: diffShare.value, unit: "percent" });
    }
  }
  return derived;
}

function agrees(candidate: number, reference: number, unit: NumericLedgerUnit): boolean {
  if (candidate === reference) return true;
  if (unit === "yen") {
    // Display rounding: to the yen, or to 万円 / 億円 presentations.
    if (Math.round(candidate) === Math.round(reference)) return true;
    if (Math.round(candidate / 10000) === Math.round(reference / 10000) && Math.abs(candidate - reference) <= 5000) return true;
    return Math.abs(candidate - reference) <= Math.max(1, Math.abs(reference) * 0.005);
  }
  // Percent: one-decimal display rounding, plus a small band.
  if (Math.round(candidate * 10) === Math.round(reference * 10)) return true;
  return Math.abs(candidate - reference) <= 0.05;
}

const ASSUMPTION_MARKERS = /(仮置き|仮定|想定|仮に)/;

export function checkAnswerAgainstNumericLedger(input: {
  answerText: string;
  ledger: readonly NumericLedgerEntry[];
}): NumericLedgerCheckResult {
  const figures = extractFigures(input.answerText);
  const derived = derivedValues(input.ledger);
  const violations: NumericLedgerViolation[] = [];
  let checkedCount = 0;
  for (const figure of figures) {
    if (ASSUMPTION_MARKERS.test(figure.sentence)) continue;
    checkedCount += 1;
    const inLedger = input.ledger.some((e) => e.unit === figure.unit && agrees(figure.value, e.value, figure.unit));
    const reconstructible = derived.some((d) => d.unit === figure.unit && agrees(figure.value, d.value, figure.unit));
    if (!inLedger && !reconstructible) {
      violations.push({ code: "LEDGER_VALUE_NOT_IN_LEDGER", raw: figure.raw, value: figure.value, unit: figure.unit });
    }
  }
  return { violations, checkedCount, ledgerSize: input.ledger.length };
}

/**
 * Shadow observation for the document/business route: build the
 * ledger from the request text (the figures the user stated) and
 * check the pre-gate answer against it. Logs counts and codes only;
 * never logs text and never alters delivery.
 */
export function logOriginNumericLedgerShadow(input: {
  requestId: string;
  answerText: string;
  requestText: string;
}): NumericLedgerCheckResult {
  const ledger = buildNumericLedgerFromInputTexts([input.requestText]);
  const result = checkAnswerAgainstNumericLedger({ answerText: input.answerText, ledger });
  console.info("[origin-numeric-ledger-shadow]", JSON.stringify({
    requestId: input.requestId,
    ledgerSize: result.ledgerSize,
    checkedCount: result.checkedCount,
    violationCount: result.violations.length,
    codes: result.violations.map((v) => v.code),
  }));
  return result;
}

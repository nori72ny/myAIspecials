/**
 * Deterministic arithmetic check for confirmation-code expected values.
 *
 * External re-inspection (ChatGPT, 2026-12-27) found answers whose
 * confirmation code inserts items (1, 100, 2), (1, 50, 1) but states the
 * expected total as 300 instead of 250. The quality guard does not check
 * arithmetic, so this standalone checker recomputes per-order totals from
 * literal INSERT tuples and compares them with every stated expected
 * tuple list. It never rewrites the answer; it only reports mismatches.
 */

export interface ExpectedValueMismatch {
  code: "expected-total-arithmetic-mismatch";
  orderId: number;
  statedTotal: number;
  computedTotal: number;
}

export interface ExpectedValueCheckResult {
  /** True when at least one INSERT/expected pair could be checked. */
  checked: boolean;
  mismatches: ExpectedValueMismatch[];
}

const INSERT_ITEMS =
  /INSERT\s+INTO\s+items\s+VALUES\s+([^;\n]+)/gi;
const INSERT_ORDERS =
  /INSERT\s+INTO\s+orders\s+VALUES\s+([^;\n]+)/gi;
const TUPLE = /\(\s*(-?\d+(?:\.\d+)?)\s*(?:,\s*(-?\d+(?:\.\d+)?|None|null|NULL)\s*)?(?:,\s*(-?\d+(?:\.\d+)?)\s*)?\)/g;
// Bracket segments are matched broadly and validated in code below:
// a single nested-quantifier regex for the whole tuple list caused
// exponential backtracking (CodeQL, PR #1954).
const EXPECTED_LIST = /\[[^\[\]]*\]/g;

function parseTuples(segment: string): Array<Array<number | null>> {
  const tuples: Array<Array<number | null>> = [];
  for (const match of segment.matchAll(TUPLE)) {
    const cells = [match[1], match[2], match[3]]
      .filter((cell) => cell !== undefined)
      .map((cell) =>
        cell === "None" || cell === "null" || cell === "NULL"
          ? null
          : Number(cell),
      );
    tuples.push(cells);
  }
  return tuples;
}

/** Computed total per order id from literal item inserts (price * qty). */
export function computeInsertedOrderTotals(
  answer: string,
): Map<number, number> | null {
  const totals = new Map<number, number>();
  let sawItems = false;
  // Process inserts and deletes in textual order: a confirmation snippet
  // may DELETE all items and re-insert a smaller fixture (E-05-k5 shape);
  // summing every insert would then fabricate a mismatch.
  const events = [
    ...[...answer.matchAll(INSERT_ITEMS)].map((match) => ({
      index: match.index,
      segment: match[1] as string | null,
    })),
    ...[...answer.matchAll(/DELETE\s+FROM\s+items\b/gi)].map((match) => ({
      index: match.index,
      segment: null,
    })),
  ].sort((a, b) => a.index - b.index);
  for (const event of events) {
    if (event.segment === null) {
      for (const orderId of totals.keys()) totals.set(orderId, 0);
      continue;
    }
    for (const tuple of parseTuples(event.segment)) {
      if (tuple.length !== 3 || tuple.some((cell) => cell === null)) {
        return null; // non-literal shape: abstain rather than guess
      }
      const [orderId, price, qty] = tuple as [number, number, number];
      totals.set(orderId, (totals.get(orderId) ?? 0) + price * qty);
      sawItems = true;
    }
  }
  if (!sawItems) return null;
  for (const match of answer.matchAll(INSERT_ORDERS)) {
    for (const tuple of parseTuples(match[1])) {
      if (tuple.length >= 1 && tuple[0] !== null && !totals.has(tuple[0])) {
        totals.set(tuple[0], 0);
      }
    }
  }
  return totals;
}

export function checkExpectedTotals(
  answer: string,
): ExpectedValueCheckResult {
  const totals = computeInsertedOrderTotals(answer);
  if (!totals) return { checked: false, mismatches: [] };
  const mismatches: ExpectedValueMismatch[] = [];
  let checked = false;
  for (const match of answer.matchAll(EXPECTED_LIST)) {
    const stated = parseTuples(match[0]);
    // Every "(" must start a fully parsed tuple and nothing but
    // commas/whitespace may remain, otherwise this bracket segment
    // is not an expected-value list (e.g. [(1, 'Alice'), ...]).
    const opens = (match[0].match(/\(/g) ?? []).length;
    const residue = match[0]
      .replace(TUPLE, "")
      .replace(/[\[\],\s]/g, "");
    if (opens !== stated.length || residue !== "") continue;
    // Only treat lists whose ids all exist in the inserts as expectations.
    if (
      stated.length === 0 ||
      stated.some(
        (tuple) =>
          tuple.length !== 2 || tuple[0] === null || !totals.has(tuple[0]),
      )
    ) {
      continue;
    }
    checked = true;
    for (const [orderId, statedTotal] of stated as Array<
      [number, number | null]
    >) {
      const computedTotal = totals.get(orderId) ?? 0;
      // 0 and None are the known COALESCE boundary pair; neither is an
      // arithmetic error by itself.
      if (statedTotal === null && computedTotal === 0) continue;
      if (statedTotal === null || Math.abs(statedTotal - computedTotal) > 1e-9) {
        mismatches.push({
          code: "expected-total-arithmetic-mismatch",
          orderId,
          statedTotal: statedTotal ?? Number.NaN,
          computedTotal,
        });
      }
    }
  }
  return { checked, mismatches };
}

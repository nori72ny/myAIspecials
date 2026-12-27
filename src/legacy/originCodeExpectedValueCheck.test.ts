import { describe, expect, it } from "vitest";
import { checkExpectedTotals } from "./originCodeExpectedValueCheck.js";

const base = (expected: string) => `
db.execute('INSERT INTO orders VALUES (1), (2)')
db.execute('INSERT INTO items VALUES (1, 100.0, 2), (1, 50.0, 1)')
# 期待値: ${expected}
`;

describe("checkExpectedTotals", () => {
  it("flags the real 300-vs-250 arithmetic error (E-05-k2/k3/k6 shape)", () => {
    const result = checkExpectedTotals(base("[(1, 300.0), (2, 0.0)]"));
    expect(result.checked).toBe(true);
    expect(result.mismatches).toEqual([
      {
        code: "expected-total-arithmetic-mismatch",
        orderId: 1,
        statedTotal: 300,
        computedTotal: 250,
      },
    ]);
  });

  it("accepts the correct 250 total (E-05-k1/k4 shape)", () => {
    const result = checkExpectedTotals(base("[(1, 250.0), (2, 0)]"));
    expect(result.checked).toBe(true);
    expect(result.mismatches).toEqual([]);
  });

  it("treats None for a detail-less order as the COALESCE boundary, not arithmetic", () => {
    const result = checkExpectedTotals(base("[(1, 250.0), (2, None)]"));
    expect(result.mismatches).toEqual([]);
  });

  it("flags every wrong alternative list", () => {
    const result = checkExpectedTotals(
      base("[(1, 300.0), (2, 0)] または [(1, 300.0), (2, None)]"),
    );
    expect(result.mismatches).toHaveLength(2);
    expect(result.mismatches.every((m) => m.computedTotal === 250)).toBe(true);
  });

  it("honours DELETE then re-insert fixtures (E-05-k5 shape)", () => {
    const answer = `
db.execute('INSERT INTO orders VALUES (1), (2)')
db.execute('INSERT INTO items VALUES (1, 100, 2), (1, 50, 1), (2, 10, 5)')
db.execute('DELETE FROM items')
db.execute('INSERT INTO items VALUES (1, 100, 2)')
# 期待値: [(1, 200.0), (2, 0)]
`;
    const result = checkExpectedTotals(answer);
    expect(result.checked).toBe(true);
    expect(result.mismatches).toEqual([]);
  });

  it("abstains when there are no literal item inserts", () => {
    const result = checkExpectedTotals("期待値: [(1, 300.0)]");
    expect(result).toEqual({ checked: false, mismatches: [] });
  });

  it("ignores bracket segments with non-tuple residue", () => {
    const result = checkExpectedTotals(
      base("[(1, 250.0), (2, 0)]") + "\nnote: [(1, 999.0), broken]",
    );
    expect(result.mismatches).toEqual([]);
  });

  it("ignores tuple lists that are not expectations for inserted orders", () => {
    const result = checkExpectedTotals(
      base("[(1, 250.0), (2, 0)]") + "\nusers: [(1, 'Alice'), (2, 'Bob')]",
    );
    expect(result.mismatches).toEqual([]);
  });
});

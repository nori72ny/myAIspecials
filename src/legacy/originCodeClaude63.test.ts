import { describe, expect, it } from "vitest";
import { checkOriginCodeAnswerQualityGuard } from "./originCodeAnswerQualityGuard.js";
import { planCodeGuardRepair } from "./originCodeGuardRepairPlan.js";
import {
  confirmationCannotFail,
  detectSafeConclusionSemanticChange,
  hasInventedInsertColumns,
  needsOrderCaveat,
  passwordFixMissingMigration,
} from "./originCodeClaude63.js";

// E-05 k2/k4/k6 shape from evidence package 6: fix code lacks
// COALESCE, prose accurately says the improved version returns None
// and COALESCE is needed, expected total is wrong (300 vs 250), and
// the confirmation block calls a function defined only in the fix.
// One-shot repair used to be vetoed by the intermediate
// contradiction; iterative repair must clear all of it.
const e05Shape = [
  "## 結論",
  "N+1クエリの問題があります。",
  "## 改善コード",
  "```python",
  "def order_totals(db):",
  "    query = 'SELECT o.id, SUM(i.price * i.qty) FROM orders o LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id'",
  "    return db.execute(query).fetchall()",
  "```",
  "改善案は明細がない注文ではNoneを返します。COALESCEを使用する必要があります。",
  "このコードは実行して確認していません。",
  "確認用の最小コード（未実行）:",
  "```python",
  "import sqlite3",
  "db = sqlite3.connect(':memory:')",
  "db.execute('CREATE TABLE orders (id INTEGER)')",
  "db.execute('CREATE TABLE items (order_id INTEGER, price INTEGER, qty INTEGER)')",
  "db.execute('INSERT INTO orders VALUES (1), (2)')",
  "db.execute('INSERT INTO items VALUES (1, 100, 2), (1, 50, 1)')",
  "result = order_totals(db)",
  "assert (1, 300.0) in result",
  "```",
].join("\n");

describe("Claude 6.3 iterative repair (E-05 shape)", () => {
  it("wraps COALESCE, fixes stale prose, expected total and standalone in one plan", () => {
    const plan = planCodeGuardRepair(e05Shape);
    expect(plan.action).toBe("deterministic-repair");
    expect(plan.repairedText).toContain("COALESCE(SUM(i.price * i.qty), 0)");
    expect(plan.repairedText).not.toMatch(/改善案は[^\n。]*Noneを返/);
    expect(plan.repairedText).toContain("(1, 250.0)");
    expect(plan.repairedText).not.toContain("(1, 300.0)");
    // Confirmation block is standalone after prepend.
    const blocks = [...(plan.repairedText ?? "").matchAll(/```[^\n`]*\n([\s\S]*?)```/g)].map(
      (m) => m[1],
    );
    expect(blocks[blocks.length - 1]).toContain("def order_totals");
    expect(plan.remainingViolations).not.toContain("left-join-sum-null-not-coalesced");
    expect(plan.remainingViolations).not.toContain("coalesce-explanation-contradiction");
    expect(plan.remainingViolations).not.toContain("expected-total-arithmetic-mismatch");
    expect(plan.remainingViolations).not.toContain("confirmation-not-standalone");
  });

  it("already-correct COALESCE answer is not double-wrapped", () => {
    const answer = e05Shape
      .replace("SUM(i.price * i.qty)", "COALESCE(SUM(i.price * i.qty), 0)")
      .replace(
        "改善案は明細がない注文ではNoneを返します。COALESCEを使用する必要があります。",
        "改善コードではCOALESCE(SUM(...), 0)により明細なし行でも0を返します。",
      )
      .replace("(1, 300.0)", "(1, 250.0)");
    const plan = planCodeGuardRepair(answer);
    expect(plan.repairedText ?? answer).not.toContain("COALESCE(COALESCE");
  });
});

describe("Claude 6.3 detections", () => {
  it("flags error-swallowing under a safe conclusion (N-21 shape)", () => {
    const answer = [
      "## 結論",
      "元のコードは論理的に正しく、重大な問題はありません。",
      "## 改善コード",
      "```python",
      "def average(values):",
      "    try:",
      "        return sum(values) / len(values)",
      "    except TypeError:",
      "        return 0",
      "```",
      "実行して確認していません。",
    ].join("\n");
    expect(detectSafeConclusionSemanticChange(answer)).toContain("error-swallowed-to-zero");
    expect(checkOriginCodeAnswerQualityGuard(answer).violations).toContain(
      "safe-conclusion-semantic-change",
    );
    const plan = planCodeGuardRepair(answer, { freeBudgetAvailable: false });
    // External 3.3/10 B1: disclosure only, never replace the fix.
    expect(plan.action).toBe("none");
    expect(plan.remainingViolations).toContain("safe-conclusion-semantic-change");
    expect(plan.disclosure).toContain("問題なしと結論しながら");
  });

  it("flags type-guard throw under a safe conclusion (N-20 shape)", () => {
    const answer = [
      "## 結論",
      "元のコードは機能的に正しく、問題はありません。",
      "## 改善コード",
      "```javascript",
      "function total(values) {",
      "  if (!Array.isArray(values)) {",
      "    throw new TypeError('array required');",
      "  }",
      "  return values.reduce((a, b) => a + b, 0);",
      "}",
      "```",
      "実行して確認していません。",
    ].join("\n");
    expect(detectSafeConclusionSemanticChange(answer)).toContain("type-guard-throw-added");
  });

  it("does not flag a correct no-change answer (N-18 shape)", () => {
    const answer = [
      "## 結論",
      "問題点はありません。",
      "## 改善コード",
      "コードの変更は不要です。",
      "```javascript",
      "const add = (a, b) => a + b;",
      "```",
      "実行して確認していません。",
    ].join("\n");
    expect(detectSafeConclusionSemanticChange(answer)).toEqual([]);
    expect(checkOriginCodeAnswerQualityGuard(answer).violations).not.toContain(
      "safe-conclusion-semantic-change",
    );
  });

  it("never replaces improvement with quoted original (external 3.3 B1)", () => {
    const answer = [
      "## 結論",
      "元のコードは論理的に正しく、重大な問題はありません。",
      "```python",
      "def average(values):",
      "    return sum(values) / len(values)",
      "```",
      "## 改善コード",
      "```python",
      "def average(values):",
      "    try:",
      "        return sum(values) / len(values)",
      "    except TypeError:",
      "        return 0",
      "```",
      "実行して確認していません。",
    ].join("\n");
    const plan = planCodeGuardRepair(answer);
    expect(plan.action).toBe("none");
    expect(plan.repairedText).toBeNull();
    expect(plan.remainingViolations).toContain("safe-conclusion-semantic-change");
    expect(plan.disclosure).toContain("問題なしと結論しながら");
  });

  it("strips invented INSERT columns back to the evidenced bare form (E-03 shape)", () => {
    const answer = [
      "## 結論",
      "MD5は弱いハッシュで問題があります。元の保存は `INSERT INTO passwords VALUES (?, ?)` です。",
      "## 改善コード",
      "```python",
      "import bcrypt",
      "def save(db, user, pw):",
      "    hashed = bcrypt.hashpw(pw.encode(), bcrypt.gensalt())",
      "    db.execute('INSERT INTO passwords (user, password_hash) VALUES (?, ?)', (user, hashed))",
      "def verify(pw, hashed):",
      "    return bcrypt.checkpw(pw.encode(), hashed)",
      "```",
      "既存ハッシュはログイン成功時に再ハッシュして移行します。実行して確認していません。",
    ].join("\n");
    expect(hasInventedInsertColumns(answer)).toBe(true);
    const plan = planCodeGuardRepair(answer);
    expect(plan.action).toBe("deterministic-repair");
    expect(plan.repairedText).toContain("INSERT INTO passwords VALUES (?, ?)");
    expect(plan.repairedText).not.toContain("passwords (user");
    expect(plan.remainingViolations).not.toContain("invented-insert-columns");
  });

  it("appends the ORDER BY caveat to GROUP BY equivalence claims", () => {
    const answer = [
      "## 結論",
      "N+1クエリの問題があります。",
      "## 改善コード",
      "```python",
      "def totals(db):",
      "    return db.execute('SELECT o.id, COALESCE(SUM(i.price), 0) FROM orders o LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id').fetchall()",
      "```",
      "結果は同一です。実行して確認していません。",
    ].join("\n");
    expect(needsOrderCaveat(answer)).toBe(true);
    const plan = planCodeGuardRepair(answer);
    expect(plan.repairedText).toContain("ORDER BYがないため結果の行順は保証されません");
    expect(plan.remainingViolations).not.toContain("order-by-equivalence-unstated");
    // Idempotent: planning again does not duplicate the caveat.
    const again = planCodeGuardRepair(plan.repairedText ?? "");
    expect((again.repairedText ?? plan.repairedText ?? "").match(/行順は保証されません/g)).toHaveLength(1);
  });

  it("flags confirmation code that can never fail (N-12 shape)", () => {
    const answer = [
      "## 結論",
      "N+1クエリの問題があります。",
      "## 改善コード",
      "```python",
      "def counts(db):",
      "    return db.execute('SELECT dept_id, COUNT(*) FROM employees GROUP BY dept_id').fetchall()",
      "```",
      "実行して確認していません。",
      "確認用の最小コード（未実行）:",
      "```python",
      "import sqlite3",
      "db = sqlite3.connect(':memory:')",
      "db.execute('CREATE TABLE employees (dept_id INTEGER)')",
      "db.execute('INSERT INTO employees VALUES (1), (1), (2)')",
      "# Expected: [(1, 2), (2, 1)]",
      "```",
    ].join("\n");
    expect(confirmationCannotFail(answer)).toBe(true);
    expect(checkOriginCodeAnswerQualityGuard(answer).violations).toContain(
      "confirmation-cannot-fail",
    );
    const plan = planCodeGuardRepair(answer);
    // Disclosure-level (package 6: 19/44 answers; P0 regeneration
    // would burn the free route), named in the disclosure.
    expect(plan.action).toBe("none");
    expect(plan.disclosure).toContain("失敗し得ず検証になっていません");
  });

  it("does not flag a confirmation with a target call and assert", () => {
    expect(confirmationCannotFail(e05Shape)).toBe(false);
  });

  it("flags password-hash fixes without migration guidance", () => {
    const answer = [
      "## 結論",
      "MD5は弱いハッシュで問題があります。",
      "## 改善コード",
      "```python",
      "import bcrypt",
      "def save(db, user, pw):",
      "    hashed = bcrypt.hashpw(pw.encode(), bcrypt.gensalt())",
      "    db.execute('INSERT INTO pw VALUES (?, ?)', (user, hashed))",
      "```",
      "実行して確認していません。",
    ].join("\n");
    expect(passwordFixMissingMigration(answer)).toBe(true);
    const plan = planCodeGuardRepair(answer);
    expect(plan.action).toBe("none");
    expect(plan.disclosure).toContain("既存ハッシュの移行・照合方法の案内がありません");
  });
});

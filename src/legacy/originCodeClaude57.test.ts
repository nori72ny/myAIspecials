import { describe, expect, it } from "vitest";
import { checkOriginCodeAnswerQualityGuard } from "./originCodeAnswerQualityGuard.js";
import { planCodeGuardRepair } from "./originCodeGuardRepairPlan.js";
import {
  extractPromptOriginalCode,
  needsOrderCaveat,
  passwordMissingMigration,
  repairFalseProse,
  replaceWithOriginal,
  retryDecision,
} from "./originCodeClaude57.js";

// Package-7 (Claude 5.7/10) shapes, synthetic minimal pairs.
const n16Shape = [
  "## 結論",
  "元のコードは安全であり、重大な問題はありません。",
  "## 改善コード",
  "```python",
  "def get_user(conn, name):",
  "    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchone()",
  "```",
  "実行して確認していません。",
].join("\n");
const n16Original =
  "def get_user(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n";

describe("Claude 5.7 findings wiring", () => {
  it("extracts the prompt original code block", () => {
    expect(extractPromptOriginalCode("見て\n```python\nx = 1\n```\n")).toContain("x = 1");
    expect(extractPromptOriginalCode("コードなし")).toBeNull();
  });

  it("N-16: cardinality change under safe conclusion is repaired to verbatim original", () => {
    const guard = checkOriginCodeAnswerQualityGuard(n16Shape, { originalCode: n16Original });
    expect(guard.violations).toContain("safe-conclusion-semantic-change");
    const plan = planCodeGuardRepair(n16Shape, { originalCode: n16Original, freeBudgetAvailable: false });
    expect(plan.repairedText).toContain("fetchall()");
    expect(plan.repairedText).not.toContain("fetchone");
    expect(plan.remainingViolations).not.toContain("safe-conclusion-semantic-change");
    expect(replaceWithOriginal(n16Shape, n16Original)).toContain("変更は不要");
  });

  it("normal problem fix is untouched by semantic replacement", () => {
    const answer = "## 結論\n脆弱性があります。\n## 改善コード\n```python\nx = 1\n```\n実行して確認していません。";
    expect(replaceWithOriginal(answer, "x = 0\n")).toBe(answer);
  });

  it("ORDER BY caveat fires on broadened equivalence wording", () => {
    const answer = [
      "## 結論", "N+1の問題があります。", "## 改善コード", "```python",
      "q = 'SELECT d.id, COUNT(e.dept_id) FROM departments d LEFT JOIN employees e ON d.id = e.dept_id GROUP BY d.id'",
      "```", "結果は同一になります。実行して確認していません。",
    ].join("\n");
    expect(needsOrderCaveat(answer)).toBe(true);
    const plan = planCodeGuardRepair(answer, { freeBudgetAvailable: false });
    expect(plan.repairedText ?? answer).toContain("行順は保証されません");
  });

  it("invented COUNT column is flagged and repaired with prompt evidence", () => {
    const answer = [
      "## 結論", "N+1の問題があります。", "## 改善コード", "```python",
      "q = 'SELECT p.id, COUNT(c.id) FROM posts p LEFT JOIN comments c ON p.id = c.post_id GROUP BY p.id'",
      "```", "実行して確認していません。",
    ].join("\n");
    const original = "rows = db.execute('SELECT body FROM comments WHERE post_id = ?', (pid,)).fetchall()";
    expect(checkOriginCodeAnswerQualityGuard(answer, { originalCode: original }).violations)
      .toContain("invented-count-column");
    const plan = planCodeGuardRepair(answer, { originalCode: original, freeBudgetAvailable: false });
    expect(plan.repairedText).toContain("COUNT(c.post_id)");
    expect(plan.remainingViolations).not.toContain("invented-count-column");
  });

  it("print-only confirmation cannot fail; assert repair applies", () => {
    const answer = [
      "## 結論", "問題があります。", "## 改善コード", "```python",
      "def order_totals(db):", "    return [(1, 250.0), (2, 0)]", "```",
      "実行して確認していません。", "確認用の最小コード:", "```python",
      "print(order_totals(db)) # Expected: [(1, 250.0), (2, 0)]", "```",
    ].join("\n");
    expect(checkOriginCodeAnswerQualityGuard(answer).violations).toContain("confirmation-cannot-fail");
    const plan = planCodeGuardRepair(answer, { freeBudgetAvailable: false });
    expect(plan.repairedText).toContain("assert order_totals(db) ==");
  });

  it("confirmation syntax breakage is a named violation", () => {
    const answer = [
      "## 結論", "問題があります。", "## 改善コード", "```python", "def f():", "    return 1", "```",
      "実行して確認していません。", "確認用の最小コード:", "```python",
      "import sqlite3; def g():", "    return f()", "assert g() == 1", "```",
    ].join("\n");
    expect(checkOriginCodeAnswerQualityGuard(answer).violations).toContain("confirmation-syntax-broken");
  });

  it("password migration requires migration wording, not checkpw alone", () => {
    const base = [
      "## 結論", "問題があります。", "## 改善コード", "```python",
      "import bcrypt", "h = bcrypt.hashpw(pw, bcrypt.gensalt())",
      "ok = bcrypt.checkpw(pw, h)", "```", "実行して確認していません。",
    ].join("\n");
    expect(passwordMissingMigration(base)).toBe(true);
    expect(passwordMissingMigration(base + "\n既存ハッシュはログイン成功時に再ハッシュして移行します。")).toBe(false);
  });

  it("false prose repairs stale None expectation", () => {
    expect(repairFalseProse("Expected: [(1, 250.0), (2, 0)] or [(1, 250.0), (2, None)]"))
      .not.toContain("None");
  });

  it("availability retry decision never resends in measurement or on 429", () => {
    expect(retryDecision({ http: 503, poolExhausted: true, retryable: true }, 0, "measurement").retry).toBe(false);
    expect(retryDecision({ http: 429, retryable: true }, 0, "user").retry).toBe(false);
    expect(retryDecision({ http: 503, poolExhausted: true, retryable: true }, 0, "user"))
      .toEqual({ retry: true, waitSec: 60, reason: "pool-exhausted-backoff" });
  });
});

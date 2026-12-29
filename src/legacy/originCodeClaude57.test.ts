import { describe, expect, it } from "vitest";
import { checkOriginCodeAnswerQualityGuard } from "./originCodeAnswerQualityGuard.js";
import { planCodeGuardRepair } from "./originCodeGuardRepairPlan.js";
import {
  confirmationIssues,
  detectSemanticChange,
  extractPromptOriginalCode,
  hasInventedCountColumn,
  needsOrderCaveat,
  passwordMissingMigration,
  repairFalseProse,
  repairInventedCountColumn,
  repairPrintOnlyConfirmation,
  replaceWithOriginal,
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

  // PR #1969 pre-publish external inspection (4.3/10) + F1-F8 audit.
  it("C1: multi-arg print is never repaired into an always-passing assert", () => {
    const multi = 'print("total:", total([1, 2]))  # Expected: [3]';
    expect(repairPrintOnlyConfirmation(multi)).toBe(multi);
    expect(repairPrintOnlyConfirmation("print(f()) # Expected: 3")).toBe("assert f() == 3");
    expect(repairPrintOnlyConfirmation("print(g()) # 期待値: (1, 0)")).toBe("assert g() == (1, 0)");
  });

  it("C2/C3: safe phrase outside conclusion / defect stated never replaces the fix", () => {
    const mixed = [
      "## 結論", "欠陥があります。引数の受け渡しに問題はありません。",
      "## 改善コード", "```python",
      "def f(c):", "    try:", "        return c.execute('select 1').fetchone()",
      "    except TypeError:", "        return 0", "```",
      "実行して確認していません。",
    ].join("\n");
    expect(detectSemanticChange(mixed, "x.fetchall()")).toEqual([]);
    expect(replaceWithOriginal(mixed, "x = 0\n")).toBe(mixed);
    const negated = mixed.replace("欠陥があります。引数の受け渡しに問題はありません。",
      "問題はありませんとは言えません。");
    expect(detectSemanticChange(negated, "x.fetchall()")).toEqual([]);
  });

  it("C4/F1: evidenced COUNT(c.id) untouched; non-id COUNT flagged, not rewritten", () => {
    const ans = "## 改善コード\n```sql\nSELECT p.id, COUNT(c.id) FROM posts p LEFT JOIN comments c ON c.post_id = p.id GROUP BY p.id\n```\n";
    const evidenced = "SELECT p.id, c.id FROM posts p LEFT JOIN comments c ON c.post_id = p.id";
    expect(repairInventedCountColumn(ans, evidenced)).toBe(ans);
    expect(hasInventedCountColumn(ans, evidenced)).toBe(false);
    const schema = "-- comments(id, post_id, body)\nSELECT body FROM comments";
    expect(repairInventedCountColumn(ans, schema)).toBe(ans);
    const invented = "SELECT p.id FROM posts p LEFT JOIN comments c ON c.post_id = p.id";
    expect(repairInventedCountColumn(ans, invented)).toContain("COUNT(c.post_id)");
    const nonId = ans.replace("COUNT(c.id)", "COUNT(p.published_at)");
    expect(repairInventedCountColumn(nonId, invented)).toBe(nonId);
    expect(hasInventedCountColumn(nonId, invented)).toBe(true);
  });

  it("F2/F3: first code block wins; empty conclusion never emits a bare 。", () => {
    const prompt = "```python\ndef f(x):\n    return x + 1\n```\n例:\n```text\n" + "A".repeat(200) + "\n```";
    expect(extractPromptOriginalCode(prompt)).toContain("def f");
    const a = "## 結論\n\n## 改善コード\n```python\ndef g(c):\n    return c.execute('select 1').fetchone()\n```\n";
    const safe = a.replace("## 結論\n", "## 結論\n問題はありません。\n");
    expect(replaceWithOriginal(safe, "def g(c):\n    return c.execute('select 1').fetchall()\n"))
      .not.toContain("## 結論\n。");
  });

  it("F5: migration code counts, INSERT/save and negated prose do not", () => {
    const mig = "## 改善コード\n```python\ndef login(db, u, p):\n    if bcrypt.checkpw(p, old):\n        db.execute('UPDATE pw SET hash = ?', (bcrypt.hashpw(p, bcrypt.gensalt()),))\n```\n";
    expect(passwordMissingMigration(mig)).toBe(false);
    const ins = mig.replace("UPDATE pw SET hash = ?", "INSERT INTO pw VALUES (?)");
    expect(passwordMissingMigration(ins)).toBe(true);
    expect(passwordMissingMigration(ins + "\n移行は不要です。")).toBe(true);
  });

  it("F7/F8: arrow target detected; subquery ORDER BY does not suppress caveat", () => {
    const a = "## 改善コード\n```js\nconst sortNumbers = (xs) => [...xs].sort((x, y) => x - y);\n```\n## 確認\n```js\nconsole.log(sortNumbers([2, 1]));\n```\n";
    expect(confirmationIssues(a)).toContain("undefined-target:sortNumbers");
    const sub = "結果は同一です。\n## 改善コード\n```sql\nSELECT dept, COUNT(*) FROM (SELECT * FROM e ORDER BY id) GROUP BY dept\n```\n";
    expect(needsOrderCaveat(sub)).toBe(true);
    const outer = "結果は同一です。\n## 改善コード\n```sql\nSELECT dept, COUNT(*) FROM e GROUP BY dept ORDER BY dept\n```\n";
    expect(needsOrderCaveat(outer)).toBe(false);
  });

  // Second offline audit of PR #1969 (2026-12-29, G1-G9).
  it("G1/G7: bare id evidences no other alias; unevidenced JOIN key not rewritten", () => {
    expect(hasInventedCountColumn("COUNT(c.id)", "SELECT id FROM departments")).toBe(true);
    expect(hasInventedCountColumn("COUNT(c.post_id)", "SELECT body FROM comments WHERE post_id = ?")).toBe(false);
    const ans = "SELECT COUNT(c.id) FROM posts p JOIN comments c ON c.post_id = p.id";
    expect(repairInventedCountColumn(ans, "SELECT body FROM comments")).toBe(ans);
    expect(hasInventedCountColumn("COUNT(c.user_id)", "print(foo(user_id, total))")).toBe(true);
  });

  it("G2/G6: negated defect keeps safe verdict; tuple except / double-quoted typeof detected", () => {
    const a = "## 結論\n問題はありません。脆弱性はありません。\n## 改善コード\n```python\ndef g(c):\n    return c.execute('select 1').fetchone()\n```\n";
    expect(detectSemanticChange(a, "x.fetchall()")).toContain("return-cardinality");
    const mixed = a.replace("脆弱性はありません。", "脆弱性はありませんが、欠陥があります。");
    expect(detectSemanticChange(mixed, "x.fetchall()")).toEqual([]);
    const tup = "## 結論\n問題はありません。\n## 改善コード\n```python\ndef g():\n    try:\n        return h()\n    except (TypeError, ValueError):\n        return 0\n```\n";
    expect(detectSemanticChange(tup)).toContain("error-swallowed");
    const dq = '## 結論\n問題はありません。\n## 改善コード\n```js\nconst g = (xs) => xs.filter((x) => typeof x !== "number");\n```\n';
    expect(detectSemanticChange(dq)).toContain("element-type-guard");
  });

  it("G3/G4/G10: literal print untouched; import/function-expression definitions count", () => {
    expect(repairPrintOnlyConfirmation("print(3) # Expected: 3")).toBe("print(3) # Expected: 3");
    const imp = "## 改善コード\n```python\ndef f():\n    return 1\n```\n## 確認\n```python\nfrom mod import f\nassert f() == 1\n```\n";
    expect(confirmationIssues(imp)).toEqual([]);
    const fe = "## 改善コード\n```js\nconst f = (x) => x + 1;\n```\n## 確認\n```js\nconst f = function (x) { return x + 1; };\nconsole.assert(f(1) === 2);\n```\n";
    expect(confirmationIssues(fe)).toEqual([]);
  });

  it("G5/G8/G9: lowercase SQL extracted; subquery ORDER BY after GROUP BY; negated migration", () => {
    expect(extractPromptOriginalCode("```sql\nselect id from users where name = ?\n```"))
      .toContain("select id");
    const sub = "結果は同一です。\n## 改善コード\n```sql\nSELECT dept, COUNT(*) FROM e GROUP BY dept HAVING COUNT(*) IN (SELECT n FROM t ORDER BY n)\n```\n";
    expect(needsOrderCaveat(sub)).toBe(true);
    const mig = "## 改善コード\n```python\nh = bcrypt.hashpw(pw, bcrypt.gensalt())\n```\n既存ハッシュの移行はできません。\n";
    expect(passwordMissingMigration(mig)).toBe(true);
  });
});

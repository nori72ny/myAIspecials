import { describe, expect, it } from "vitest";
import {
  checkConfirmationStandalone,
  detectCoalesceExplanationContradiction,
  detectMeanAssertMismatch,
  detectSafeCodeSemanticChange,
  hasDangerousSqlConcat,
  isAllowlistValidatedIdentifierConcat,
  planMissingFixEscalation,
  repairCoalesceExplanation,
  repairConfirmationStandalone,
} from "./originCodeClaude66.js";
import { checkOriginCodeAnswerQualityGuard } from "./originCodeAnswerQualityGuard.js";
import {
  applyOriginCodeAnswerQualityGuardWithRepair,
  planCodeGuardRepair,
} from "./originCodeGuardRepairPlan.js";

const guard = (t: string) => checkOriginCodeAnswerQualityGuard(t).violations;
const disclose = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };

describe("allowlist-validated identifier concat (N-06 false warning)", () => {
  it("allowlist ORDER BY is safe, quoted value is dangerous", () => {
    const safe = [
      "allowed = {'id', 'name'}",
      "if sort_col not in allowed: raise ValueError(sort_col)",
      "q = f'SELECT id FROM users ORDER BY {sort_col}'",
    ].join("\n");
    expect(isAllowlistValidatedIdentifierConcat(safe)).toBe(true);
    expect(hasDangerousSqlConcat(safe)).toBe(false);
    const value = [
      "allowed = {'id', 'name'}",
      "if name not in allowed: raise ValueError(name)",
      "q = f\"SELECT * FROM users WHERE name = '{name}'\"",
    ].join("\n");
    expect(hasDangerousSqlConcat(value)).toBe(true);
    expect(hasDangerousSqlConcat("q = f\"SELECT * FROM users WHERE name = '{name}'\"")).toBe(true);
  });

  it("guard does not flag allowlist fix, still flags value interpolation", () => {
    const answer = [
      "## 改善コード",
      "```python",
      "allowed = {'id', 'name'}",
      "if sort_col not in allowed: raise ValueError(sort_col)",
      "q = f'SELECT id FROM users ORDER BY {sort_col}'",
      "```",
      "提示コードは実行して確認していません。",
    ].join("\n");
    expect(guard(answer)).not.toContain("dangerous-fix-sql-concatenation");
    const bad = answer.replace("ORDER BY {sort_col}", "WHERE name = '{sort_col}'");
    expect(guard(bad)).toContain("dangerous-fix-sql-concatenation");
  });
});

describe("COALESCE explanation contradiction (E-05)", () => {
  const answer = [
    "## 改善コード",
    "```sql",
    "SELECT o.id, COALESCE(SUM(i.price * i.qty), 0) FROM orders o LEFT JOIN items i ON i.order_id = o.id GROUP BY o.id",
    "```",
    "改善案はNULL（COALESCEで0に修正が必要）",
    "提示コードは実行して確認していません。",
  ].join("\n");
  it("detected, deterministically repaired, code unchanged", () => {
    expect(detectCoalesceExplanationContradiction(answer)).toBe(true);
    expect(guard(answer)).toContain("coalesce-explanation-contradiction");
    const plan = planCodeGuardRepair(answer, { freeBudgetAvailable: false });
    expect(plan.repairedViolations).toContain("coalesce-explanation-contradiction");
    expect(plan.repairedText).toContain("COALESCE(SUM(i.price * i.qty), 0)");
    expect(detectCoalesceExplanationContradiction(plan.repairedText ?? "")).toBe(false);
  });
  it("correct explanation does not fire", () => {
    const ok = answer.replace(
      "改善案はNULL（COALESCEで0に修正が必要）",
      "SUMはNULLになり得るため、COALESCEで0を保証します。改善コードはアイテムがない場合も0を返します。",
    );
    expect(repairCoalesceExplanation(ok)).toBe(ok);
    expect(guard(ok)).not.toContain("coalesce-explanation-contradiction");
  });
});

describe("confirmation standalone + assert arithmetic", () => {
  const answer = [
    "## 改善コード",
    "```python",
    "def get_user(conn, name):",
    "    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()",
    "```",
    "確認用の最小コード",
    "```python",
    "print(get_user(conn, 'alice'))",
    "```",
    "提示コードは実行して確認していません。",
  ].join("\n");
  it("not standalone detected and repaired by prepending improvement code", () => {
    expect(checkConfirmationStandalone(answer).standalone).toBe(false);
    expect(guard(answer)).toContain("confirmation-not-standalone");
    const repaired = repairConfirmationStandalone(answer);
    expect(checkConfirmationStandalone(repaired).standalone).toBe(true);
    const plan = planCodeGuardRepair(answer, { freeBudgetAvailable: false });
    expect(plan.repairedViolations).toContain("confirmation-not-standalone");
  });
  it("wrong mean assert is P0, correct assert clean", () => {
    const code = "def average(xs):\n    return sum(xs)/len(xs) if xs else 0\nassert average([0.1]*10) == 1.0";
    expect(detectMeanAssertMismatch(code)).toHaveLength(1);
    expect(detectMeanAssertMismatch(code.replace("== 1.0", "== 0.1"))).toEqual([]);
    const bad = ["## 改善コード", "```python", code, "```", "提示コードは実行して確認していません。"].join("\n");
    expect(guard(bad)).toContain("confirmation-assert-arithmetic");
    expect(planCodeGuardRepair(bad, { freeBudgetAvailable: true }).action).toBe("regenerate");
  });
});

describe("safe-code semantic change + missing-fix escalation", () => {
  it("error->[] change detected", () => {
    expect(
      detectSafeCodeSemanticChange(
        "function sortNumbers(xs) { return [...xs].sort((a, b) => a - b); }",
        "function sortNumbers(xs = []) { if (!Array.isArray(xs)) return []; return [...xs].sort((a, b) => a - b); }",
      ).length,
    ).toBeGreaterThanOrEqual(2);
  });
  it("missing fix: safe-fail replaces false no-change claim", () => {
    const answer = [
      "## 結論",
      "N+1問題があります。",
      "## 改善コード",
      "コードの変更は不要です。",
      "## 結果の同等性と境界条件",
      "",
      "提示コードは実行して確認していません。",
    ].join("\n");
    expect(planMissingFixEscalation(answer, 0).action).toBe("regenerate-once");
    const outcome = applyOriginCodeAnswerQualityGuardWithRepair(answer, disclose);
    expect(outcome.action).toBe("safe-fail");
    expect(outcome.text).not.toContain("コードの変更は不要");
    expect(outcome.text).toContain("修正コードを生成できませんでした");
    expect(outcome.disclosed).toBe(true);
  });
  it("off mode untouched", () => {
    const outcome = applyOriginCodeAnswerQualityGuardWithRepair("コードの変更は不要です。", {});
    expect(outcome.action).toBe("off");
  });
});

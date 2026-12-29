import { describe, expect, it } from "vitest";
import { applyOriginCodeAnswerQualityGuardWithRegeneration, applyOriginCodeAnswerQualityGuardWithRepair, planCodeGuardRepair } from "./originCodeGuardRepairPlan.js";

const coalesceAnswer = [
  "## 結論",
  "N+1クエリの問題があります。",
  "## 改善コード",
  "```python",
  "def order_totals(db):",
  "    query = 'SELECT o.id, SUM(i.price * i.qty) FROM orders o LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id'",
  "    return db.execute(query).fetchall()",
  "```",
  "このコードは実行して確認していません。",
].join("\n");

const expectedAnswer = [
  "## 結論",
  "N+1クエリの問題があります。",
  "## 改善コード",
  "```python",
  "def order_totals(db):",
  "    query = 'SELECT o.id, COALESCE(SUM(i.price * i.qty), 0) FROM orders o LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id'",
  "    return db.execute(query).fetchall()",
  "```",
  "このコードは実行して確認していません。",
  "確認用の最小コード（未実行）:",
  "```python",
  "db.execute('INSERT INTO orders VALUES (1), (2)')",
  "db.execute('INSERT INTO items VALUES (1, 100, 2), (1, 50, 1)')",
  "# Expected: [(1, 300.0), (2, 0.0)]",
  "```",
].join("\n");

describe("code guard P0 repair plan", () => {
  it("never rewrites COALESCE omission; regenerates instead (ext3.8)", () => {
    const plan = planCodeGuardRepair(coalesceAnswer);
    expect(plan.action).toBe("regenerate");
    expect(plan.repairedText).toBeNull();
  });

  it("never rewrites wrong expected total (ext3.8)", () => {
    const plan = planCodeGuardRepair(expectedAnswer);
    expect(plan.repairedText).toBeNull();
  });

  it("never rewrites confirmation fixtures for COALESCE", () => {
    const answer = coalesceAnswer + "\n```python\ndb.execute('INSERT INTO items VALUES (1, 100, 2)')\nq = 'SELECT SUM(price) FROM items LEFT JOIN orders ON 1=1'\n```";
    const plan = planCodeGuardRepair(answer);
    expect(plan.repairedText).toBeNull();
  });

  it("missing fix code: one regeneration with specific instruction, then safe-fail", () => {
    const answer = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\nコードの変更は不要です。\n```python\nx = 1\n```\n実行して確認していません。";
    const first = planCodeGuardRepair(answer);
    expect(first.action).toBe("regenerate");
    expect(first.regenerationInstruction).toContain("修正コードを必ず提示");
    const exhausted = planCodeGuardRepair(answer, { regenerationsUsed: 1 });
    expect(exhausted.action).toBe("safe-fail");
    expect(exhausted.disclosure).toContain("そのまま使わず");
    const noBudget = planCodeGuardRepair(answer, { freeBudgetAvailable: false });
    expect(noBudget.action).toBe("safe-fail");
  });

  it("attack-example condition is appended specifically", () => {
    const answer = "## 結論\nSQLインジェクションの脆弱性があります。`; DROP TABLE users; --`で削除される可能性があります。\n## 改善コード\n```python\ndef get_user(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n```\n実行して確認していません。";
    const plan = planCodeGuardRepair(answer);
    expect(plan.action).toBe("deterministic-repair");
    expect(plan.repairedText).toContain("複数ステートメントの実行を許可するドライバ");
  });

  it("clean answer needs no action", () => {
    const answer = "## 結論\n問題点はありません。\n```python\nx = 1\n```\n実行して確認していません。";
    expect(planCodeGuardRepair(answer).action).toBe("none");
  });
});


describe("code guard repair wiring modes", () => {
  const disclose = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };
  it("off and shadow leave text unchanged", () => {
    expect(applyOriginCodeAnswerQualityGuardWithRepair(coalesceAnswer, {}).text).toBe(coalesceAnswer);
    const shadow = applyOriginCodeAnswerQualityGuardWithRepair(coalesceAnswer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "shadow" });
    expect(shadow.text).toBe(coalesceAnswer);
    expect(shadow.violations).toContain("left-join-sum-null-not-coalesced");
  });
  it("disclose leaves code unchanged and appends disclosure (ext3.8)", () => {
    const out = applyOriginCodeAnswerQualityGuardWithRepair(coalesceAnswer, disclose);
    expect(out.text.startsWith(coalesceAnswer)).toBe(true);
    expect(out.text).not.toContain("COALESCE(SUM");
    expect(out.disclosed).toBe(true);
  });
  it("disclose safe-fails unrepairable P0 with specific disclosure", () => {
    const answer = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\nコードの変更は不要です。\n```python\nx = 1\n```\n実行して確認していません。";
    const out = applyOriginCodeAnswerQualityGuardWithRepair(answer, disclose);
    expect(out.action).toBe("safe-fail");
    expect(out.disclosed).toBe(true);
    expect(out.text).toContain("修正コードが提示されていません");
    expect(out.text).toContain("そのまま使わず");
    const again = applyOriginCodeAnswerQualityGuardWithRepair(out.text, disclose);
    expect(again.text).toBe(out.text);
  });
  it("plain prose passes untouched in disclose mode", () => {
    const out = applyOriginCodeAnswerQualityGuardWithRepair("通常の回答です。", disclose);
    expect(out.text).toBe("通常の回答です。");
    expect(out.violations).toEqual([]);
  });
  it("unfenced missing-fix review safe-fails instead of bypassing (E-03-k1/E-05-k3 shape)", () => {
    const answer = "## 結論\n主な指摘: N+1クエリ問題\n## 改善コード\nコードの変更は不要です。\n## 未実行の開示\n上記のコードは実行していません。";
    const shadow = applyOriginCodeAnswerQualityGuardWithRepair(answer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "shadow" });
    expect(shadow.violations).toContain("fix-missing-despite-problem");
    expect(shadow.text).toBe(answer);
    const out = applyOriginCodeAnswerQualityGuardWithRepair(answer, disclose);
    expect(out.action).toBe("safe-fail");
    expect(out.disclosed).toBe(true);
    expect(out.text).toContain("修正コードが提示されていません");
    const again = applyOriginCodeAnswerQualityGuardWithRepair(out.text, disclose);
    expect(again.text).toBe(out.text);
  });
});

describe("code guard missing-fix regeneration wiring", () => {
  const disclose = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };
  const missingFix = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\nコードの変更は不要です。\n```python\nx = 1\n```\n実行して確認していません。";
  const fixedAnswer = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\n```python\ndef get_user(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n```\n実行して確認していません。";

  it("adopts a regenerated answer with fix code, P0 cleared, no disclosure", async () => {
    let calls = 0;
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, disclose, async (instruction) => {
      calls += 1;
      expect(instruction).toContain("修正コードを必ず提示");
      return fixedAnswer;
    });
    expect(calls).toBe(1);
    expect(out.regenerated).toBe(true);
    expect(out.action).toBe("regenerate");
    expect(out.text).toContain("WHERE name = ?");
    expect(out.remainingViolations.filter((v) => v === "fix-missing-despite-problem")).toEqual([]);
    expect(out.disclosed).toBe(false);
  });

  it("regenerated answer still missing fix code falls back to safe-fail disclosure", async () => {
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, disclose, async () => missingFix);
    expect(out.regenerated).toBe(false);
    expect(out.action).toBe("safe-fail");
    expect(out.disclosed).toBe(true);
    expect(out.text).toContain("修正コードが提示されていません");
  });

  it("regeneration exception (429 shape) keeps original with disclosure, never throws", async () => {
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, disclose, async () => {
      throw new Error("429");
    });
    expect(out.regenerated).toBe(false);
    expect(out.action).toBe("safe-fail");
    expect(out.text).toContain("そのまま使わず");
  });

  it("off and shadow never call the regenerator", async () => {
    let calls = 0;
    const regenerate = async () => { calls += 1; return fixedAnswer; };
    await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, {}, regenerate);
    await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "shadow" }, regenerate);
    expect(calls).toBe(0);
  });

  it("COALESCE omission regenerates once, never rewrites (ext3.8)", async () => {
    let calls = 0;
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(coalesceAnswer, disclose, async () => { calls += 1; return fixedAnswer; });
    expect(calls).toBe(1);
  });

  it("regenerated answer introducing a new P0 (dangerous fix) is rejected", async () => {
    const dangerous = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\n```python\ndef get_user(conn, name):\n    return conn.execute(f\"SELECT * FROM users WHERE name = '{name}'\").fetchall()\n```\n実行して確認していません。";
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, disclose, async () => dangerous);
    expect(out.regenerated).toBe(false);
    expect(out.action).toBe("safe-fail");
    expect(out.text).not.toContain("f\"SELECT");
  });
});

describe("external 3.8 no-rewrite regressions", () => {
  const disclose = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };
  it("INSERT column list is never stripped", () => {
    const answer = "## 結論\n問題があります。\n## 改善コード\n```python\ndef add(db,email,name):\n    db.execute('INSERT INTO users (email, name) VALUES (?, ?)', (email,name))\n```\n実行して確認していません。\n```python\ndb.execute('INSERT INTO users VALUES (1, \'a@b\', \'n\')')\nassert True\n```";
    const out = applyOriginCodeAnswerQualityGuardWithRepair(answer, disclose);
    expect(out.text.startsWith(answer)).toBe(true);
    expect(out.text).toContain("INSERT INTO users (email, name)");
  });
  it("invented-count / confirmation-syntax alone never regenerate", async () => {
    let calls = 0;
    const answer = "## 結論\n問題があります。\n## 改善コード\n```python\ndef f(db):\n    return db.execute('SELECT COUNT(c.id) FROM comments c JOIN posts p ON c.post_id=p.id').fetchall()\n```\n実行して確認していません。";
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(answer, disclose, async () => { calls += 1; return answer; });
    expect(calls).toBe(0);
    expect(out.text.startsWith(answer)).toBe(true);
  });
});

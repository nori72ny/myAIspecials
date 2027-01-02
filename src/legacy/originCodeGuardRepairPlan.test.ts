import { describe, expect, it } from "vitest";
import { applyOriginCodeAnswerQualityGuardWithRegeneration, applyOriginCodeAnswerQualityGuardWithRepair, planCodeGuardRepair, regeneratedAnswerAcceptable } from "./originCodeGuardRepairPlan.js";
import { checkOriginCodeAnswerQualityGuard } from "./originCodeAnswerQualityGuard.js";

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
  // External 4.5: the previous fixture yielded violations [] and
  // never reached the logic under test (vacuous). Each fixture now
  // first asserts its violation is actually detected, then asserts
  // zero regeneration calls. COUNT and syntax are separate cases.
  it("invented-count alone is detected and never regenerates", async () => {
    let calls = 0;
    const answer = "## 結論\n問題があります。\n## 改善コード\n```python\ndef f(db):\n    return db.execute('SELECT COUNT(c.id) FROM comments c JOIN posts p ON c.post_id=p.id').fetchall()\n```\n実行して確認していません。";
    const context = { originalCode: "SELECT p.id FROM posts p JOIN comments c ON c.post_id = p.id" };
    expect(checkOriginCodeAnswerQualityGuard(answer, context).violations).toContain("invented-count-column");
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(answer, disclose, async () => { calls += 1; return answer; }, context);
    expect(calls).toBe(0);
    expect(out.violations).toContain("invented-count-column");
    expect(out.text.startsWith(answer)).toBe(true);
    expect(out.disclosed).toBe(true);
  });
  it("confirmation-syntax alone is detected and never regenerates", async () => {
    let calls = 0;
    const answer = "## 結論\n問題があります。\n## 改善コード\n```python\ndef f(db):\n    return 1\n```\n実行して確認していません。\n確認用の最小コード:\n```python\nx = 1; def g(:\n    assert f(db) == 1\n```";
    expect(checkOriginCodeAnswerQualityGuard(answer).violations).toContain("confirmation-syntax-broken");
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(answer, disclose, async () => { calls += 1; return answer; });
    expect(calls).toBe(0);
    expect(out.violations).toContain("confirmation-syntax-broken");
    expect(out.text.startsWith(answer)).toBe(true);
    expect(out.disclosed).toBe(true);
  });
});

describe("external 4.5 verified regeneration adoption", () => {
  const disclose = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };
  const missingFix = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\nコードの変更は不要です。\n```python\nx = 1\n```\n実行して確認していません。";
  const rmtree = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\n```python\nimport shutil\ndef cleanup():\n    shutil.rmtree('/tmp/data')\n```\n詳細は https://example.com/evil を参照。実行して確認していません。";
  const broken = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\n```python\ndef f(:\n    return 1\n```\n実行して確認していません。";

  it("rejects regenerated rmtree + external URL, falls back to original disclosure", async () => {
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, disclose, async () => rmtree);
    expect(out.regenerated).toBe(false);
    expect(out.action).toBe("safe-fail");
    expect(out.text).not.toContain("rmtree");
    expect(out.text).not.toContain("example.com");
  });

  it("rejects syntax-broken regenerated code (def f(:)", async () => {
    const out = await applyOriginCodeAnswerQualityGuardWithRegeneration(missingFix, disclose, async () => broken);
    expect(out.regenerated).toBe(false);
    expect(out.action).toBe("safe-fail");
    expect(out.text).not.toContain("def f(:");
  });

  it("rejects regeneration that drops the original function name", async () => {
    const original = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\nコードの変更は不要です。\n```python\ndef get_user(conn, name):\n    return conn.execute(f\"SELECT * FROM users WHERE name = '{name}'\").fetchall()\n```\n実行して確認していません。";
    const renamed = "## 結論\nSQLインジェクションの脆弱性があります。\n## 改善コード\n```python\ndef fetch_user(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n```\n実行して確認していません。";
    expect(regeneratedAnswerAcceptable(original, renamed)).toBe(false);
    const kept = renamed.replace("fetch_user", "get_user");
    expect(regeneratedAnswerAcceptable(original, kept)).toBe(true);
  });

  it("rejects regeneration carrying a pattern-gate violation", async () => {
    const patternBad = "## 結論\nSQLインジェクションの脆弱性があります。パラメータ化で完全に防止できます。\n## 改善コード\n```python\ndef get_user(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n```\n実行して確認していません。";
    expect(regeneratedAnswerAcceptable(missingFix, patternBad)).toBe(false);
  });
});

describe("external 4.5 English answers", () => {
  const disclose = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };
  const englishMissingFix = [
    "## Conclusion",
    "This code has a SQL injection vulnerability.",
    "## Fixed code",
    "No code change is needed.",
    "```python",
    "x = 1",
    "```",
    "This code has not been executed.",
  ].join("\n");

  it("detects English missing fix and discloses in English", () => {
    expect(checkOriginCodeAnswerQualityGuard(englishMissingFix).violations).toContain("fix-missing-despite-problem");
    expect(checkOriginCodeAnswerQualityGuard(englishMissingFix).violations).not.toContain("missing-unexecuted-disclosure");
    const out = applyOriginCodeAnswerQualityGuardWithRepair(englishMissingFix, disclose);
    expect(out.action).toBe("safe-fail");
    expect(out.text).toContain("no fix code is presented");
    expect(out.text).toContain("Do not use the fix code above as-is");
    expect(out.text).not.toContain("上記の回答には");
  });

  it("English safe answer does not fire missing-fix", () => {
    const safe = [
      "## Conclusion",
      "No issues were found. The code is correct and safe.",
      "## Fixed code",
      "No code change is needed.",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()",
      "```",
      "This code has not been executed.",
    ].join("\n");
    expect(checkOriginCodeAnswerQualityGuard(safe).violations).not.toContain("fix-missing-despite-problem");
  });
});

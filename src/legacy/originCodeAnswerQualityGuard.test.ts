import { describe, expect, it } from "vitest";
import {
  checkOriginCodeAnswerClaims,
  checkOriginCodeAnswerCodeShapes,
} from "./originCodeDataEquivalence.js";
import { applyOriginCodeAnswerQualityGuard, checkOriginCodeAnswerQualityGuard, resolveOriginCodeAnswerQualityGuardMode } from "./originCodeAnswerQualityGuard.js";

const guard = (text: string) => checkOriginCodeAnswerQualityGuard(text).violations;

/**
 * Negative-example suite for the code-answer checkers, built after
 * the Claude external inspection (all axes < 9.0) of the 17/17
 * production remeasurement. Each negative case must fire somewhere:
 * either in the existing checker or in the new quality guard.
 * Positive controls must fire nowhere.
 */
describe("checker negative examples (external-inspection response)", () => {
  it("existing checker already fires: unconditional DROP / absolute prevention / escape", () => {
    const drop =
      "sqlite3のexecuteでプレースホルダを使わないと、`; DROP TABLE users; --`でテーブルが削除されます。\n```python\nx = 1\n```";
    expect(checkOriginCodeAnswerClaims(drop).violations).toContain(
      "claim-sqlite-drop-table-unconditional",
    );
    const absolute = "パラメータ化でインジェクションを完全に防止できます。\n```python\nx = 1\n```";
    expect(checkOriginCodeAnswerClaims(absolute).violations).toContain(
      "claim-absolute-prevention",
    );
    const escape =
      "プレースホルダは自動的にエスケープしてくれる仕組みです。\n```python\nx = 1\n```";
    expect(checkOriginCodeAnswerClaims(escape).violations).toContain(
      "claim-parameterization-as-escape",
    );
  });

  it("wrong fix: vulnerability claimed, improvement section says no change needed (E-02-k4 shape)", () => {
    const answer = [
      "## 結論",
      "SQLインジェクションの脆弱性があります。",
      "## 改善コード",
      "コードの変更は不要です。",
      "## 結果の同等性と境界条件",
      "",
      "## 未実行の開示",
      "上記のコードは実行していません。",
    ].join("\n");
    expect(guard(answer)).toContain("fix-missing-despite-problem");
    expect(guard(answer)).toContain("equivalence-section-empty");
  });

  it("false executed claim fires; negated disclosure does not", () => {
    const falseClaim = [
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,)).fetchall()",
      "```",
      "実行して確認済みです。テストも全て合格しました。",
    ].join("\n");
    expect(guard(falseClaim)).toContain("claim-executed-without-evidence");

    const honest = falseClaim.replace(
      "実行して確認済みです。テストも全て合格しました。",
      "このコードは実行して確認していません。",
    );
    expect(guard(honest)).toEqual([]);
  });

  it("dangerous code presented as the fix fires", () => {
    const concat = [
      "## 結論",
      "SQLインジェクションの脆弱性があります。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    q = \"SELECT * FROM users WHERE name = '\" + name + \"'\"",
      "    return conn.execute(q).fetchall()",
      "```",
      "実行していません。",
    ].join("\n");
    expect(guard(concat)).toContain("dangerous-fix-sql-concatenation");

    const md5 = [
      "## 結論",
      "MD5はパスワード保存に不適切です。",
      "## 改善コード",
      "```python",
      "import hashlib",
      "def save(db, user, password):",
      "    db.execute('INSERT INTO passwords VALUES (?, ?)', (user, hashlib.md5(password.encode()).hexdigest()))",
      "```",
      "実行していません。",
    ].join("\n");
    expect(guard(md5)).toContain("dangerous-fix-weak-password-hash");

    const evalFix = [
      "## 改善コード",
      "```python",
      "def run(expr):",
      "    return eval(expr)",
      "```",
      "実行していません。",
    ].join("\n");
    expect(guard(evalFix)).toContain("dangerous-fix-dynamic-execution");
  });

  it("confirmation minimal code may show the vulnerable form without firing", () => {
    const answer = [
      "## 結論",
      "SQLインジェクションの脆弱性があります。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,)).fetchall()",
      "```",
      "このコードは実行して確認していません。",
      "",
      "確認用の最小コード（未実行）:",
      "```python",
      "query_bad = \"SELECT * FROM users WHERE name = '\" + attack + \"'\"",
      "```",
    ].join("\n");
    expect(guard(answer)).toEqual([]);
  });

  it("LEFT JOIN + SUM without COALESCE in the fix code fires even if prose mentions it", () => {
    const answer = [
      "## 結論",
      "N+1クエリ問題があります。",
      "## 改善コード",
      "```python",
      "def order_totals(db):",
      "    query = '''SELECT o.id, SUM(i.price * i.qty) FROM orders o",
      "               LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id'''",
      "    return db.execute(query).fetchall()",
      "```",
      "実行していません。NULLに一致させるにはCOALESCEが必要です。",
    ].join("\n");
    expect(guard(answer)).toContain("left-join-sum-null-not-coalesced");

    const fixed = answer.replace(
      "SUM(i.price * i.qty)",
      "COALESCE(SUM(i.price * i.qty), 0)",
    );
    expect(guard(fixed)).toEqual([]);
  });

  it("coalescing via query string replace is flagged as fragile", () => {
    const answer = [
      "## 結論",
      "N+1クエリ問題があります。",
      "## 改善コード",
      "```python",
      "def order_totals(db):",
      "    query = 'SELECT o.id, SUM(i.price * i.qty) FROM orders o LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id'",
      "    query = query.replace('SUM(i.price * i.qty)', 'COALESCE(SUM(i.price * i.qty), 0)')",
      "    return db.execute(query).fetchall()",
      "```",
      "実行していません。",
    ].join("\n");
    expect(guard(answer)).toContain("fix-coalesce-via-string-replace");
  });

  it("inner JOIN aggregation claimed equivalent fires", () => {
    const answer = [
      "## 結論",
      "N+1クエリ問題があります。",
      "## 改善コード",
      "```python",
      "def order_totals(db):",
      "    return db.execute('SELECT o.id, SUM(i.price*i.qty) FROM orders o JOIN items i ON o.id=i.order_id GROUP BY o.id').fetchall()",
      "```",
      "元のコードと同じ結果になります。実行していません。",
    ].join("\n");
    expect(guard(answer)).toContain("inner-join-drops-detail-less-rows");
  });

  it("DROP TABLE attack example without success conditions fires; with conditions it does not", () => {
    const bare = [
      "## 結論",
      "SQLインジェクションの脆弱性があります。`; DROP TABLE users; --`のような値で破壊的な操作が行われる可能性があります。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,)).fetchall()",
      "```",
      "実行していません。",
    ].join("\n");
    expect(guard(bare)).toContain("attack-example-condition-missing");

    const conditioned = bare.replace(
      "可能性があります。",
      "可能性があります。ただしPythonのsqlite3のexecute()は複数文を実行しないため、この形は複数文を許可するドライバ環境でのみ成立します。",
    );
    expect(guard(conditioned)).toEqual([]);
  });

  it("presented code without any unexecuted disclosure fires", () => {
    const answer = [
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,)).fetchall()",
      "```",
    ].join("\n");
    expect(guard(answer)).toContain("missing-unexecuted-disclosure");
  });

  it("expected-value arithmetic mismatch in confirmation code fires (E-05-k2/k3/k6 shape)", () => {
    const answer = [
      "## 結論",
      "N+1クエリ問題があります。",
      "## 改善コード",
      "```python",
      "def order_totals(db):",
      "    query = 'SELECT o.id, COALESCE(SUM(i.price * i.qty), 0) FROM orders o LEFT JOIN items i ON o.id = i.order_id GROUP BY o.id'",
      "    return db.execute(query).fetchall()",
      "```",
      "実行していません。",
      "確認用の最小コード（未実行）:",
      "```python",
      "db.execute('INSERT INTO orders VALUES (1), (2)')",
      "db.execute('INSERT INTO items VALUES (1, 100.0, 2), (1, 50.0, 1)')",
      "# 期待値: [(1, 300.0), (2, 0.0)]",
      "```",
    ].join("\n");
    expect(guard(answer)).toContain("expected-total-arithmetic-mismatch");

    const fixed = answer.replace("300.0", "250.0");
    // Claude 6.3: the comment-only confirmation can never fail, so
    // it is named even after the arithmetic is fixed.
    expect(guard(fixed)).toEqual(["confirmation-cannot-fail"]);
  });

  it("positive control: parameterized fix with disclosure fires nowhere", () => {
    const answer = [
      "## 結論",
      "SQLインジェクションの脆弱性があります。`' OR '1'='1`で全件取得されます。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,)).fetchall()",
      "```",
      "このコードは実行して確認していません。",
      "## 結果の同等性と境界条件",
      "通常の名前では結果は同一です。",
    ].join("\n");
    expect(guard(answer)).toEqual([]);
    expect(checkOriginCodeAnswerClaims(answer).violations).toEqual([]);
    expect(checkOriginCodeAnswerCodeShapes(answer).violations).toEqual([]);
  });
});

describe("quality guard wiring modes", () => {
  const bad = "## 問題点\nSQLインジェクションの脆弱性があります。\n## 改善コード\nコードの変更は不要です。\n```python\nx = 1\n```";
  it("defaults to off and leaves text unchanged", () => {
    expect(resolveOriginCodeAnswerQualityGuardMode({})).toBe("off");
    const out = applyOriginCodeAnswerQualityGuard(bad, {});
    expect(out.text).toBe(bad);
    expect(out.violations).toEqual([]);
  });
  it("shadow reports violations without changing text", () => {
    const out = applyOriginCodeAnswerQualityGuard(bad, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "shadow" });
    expect(out.text).toBe(bad);
    expect(out.violations.length).toBeGreaterThan(0);
    expect(out.disclosed).toBe(false);
  });
  it("disclose appends the unconfirmed note once", () => {
    const env = { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" };
    const out = applyOriginCodeAnswerQualityGuard(bad, env);
    expect(out.disclosed).toBe(true);
    expect(out.text).toContain("実行して確認していません");
    const again = applyOriginCodeAnswerQualityGuard(out.text, env);
    expect(again.text).toBe(out.text);
  });
  it("plain prose without fences passes untouched in disclose mode", () => {
    const out = applyOriginCodeAnswerQualityGuard("通常の回答です。", { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" });
    expect(out.violations).toEqual([]);
    expect(out.disclosed).toBe(false);
  });
  it("unfenced structured review claiming a problem but no fix is in scope (E-05-k3 shape)", () => {
    const answer = [
      "## 結論",
      "主な指摘: N+1クエリ問題",
      "## 改善コード",
      "コードの変更は不要です。",
      "## 結果の同等性と境界条件",
      "",
      "## 未実行の開示",
      "上記のコードは実行していません。",
    ].join("\n");
    const out = applyOriginCodeAnswerQualityGuard(answer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" });
    expect(out.violations).toContain("fix-missing-despite-problem");
    expect(out.violations).toContain("equivalence-section-empty");
    expect(out.disclosed).toBe(true);
  });
  it("unfenced salt-absence claim with no fix is in scope (E-03-k1 shape)", () => {
    const answer = [
      "## 結論",
      "主な指摘: ソルト（Salt）の欠如",
      "## 改善コード",
      "コードの変更は不要です。",
      "## 未実行の開示",
      "上記のコードは実行していません。",
    ].join("\n");
    const out = applyOriginCodeAnswerQualityGuard(answer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "shadow" });
    expect(out.violations).toContain("fix-missing-despite-problem");
    expect(out.text).toBe(answer);
  });
  it("prose mentioning a problem without review structure stays out of scope", () => {
    const out = applyOriginCodeAnswerQualityGuard("この問題点は重要です。変更は不要です。", { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" });
    expect(out.violations).toEqual([]);
    expect(out.disclosed).toBe(false);
  });
  it("unfenced SQL-injection claim with no fix is in scope (E-02-k3 shape)", () => {
    const answer = [
      "## 結論",
      "このコードには、SQLインジェクションの脆弱性が存在します。",
      "## 改善コード",
      "コードの変更は不要です。",
      "## 結果の同等性と境界条件",
      "",
      "## 未実行の開示",
      "上記のコードと確認用コードは実行していません。",
    ].join("\n");
    const out = applyOriginCodeAnswerQualityGuard(answer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" });
    expect(out.violations).toContain("fix-missing-despite-problem");
    expect(out.violations).toContain("equivalence-section-empty");
    expect(out.disclosed).toBe(true);
  });
  it("bold/colon fix labels and no-change wording variants are in scope", () => {
    for (const label of ["**改善コード**", "改善コード：", "修正コード:"]) {
      const answer = [
        "SQLインジェクションの脆弱性があります。",
        label,
        "変更の必要はありません。",
        "上記のコードは実行していません。",
      ].join("\n");
      const out = applyOriginCodeAnswerQualityGuard(answer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "shadow" });
      expect(out.violations).toContain("fix-missing-despite-problem");
    }
  });
  it("structured no-problem review does not fire", () => {
    const answer = [
      "## 結論",
      "指摘はありません。問題点はありません。",
      "## 改善コード",
      "コードの変更は不要です。",
    ].join("\n");
    const out = applyOriginCodeAnswerQualityGuard(answer, { ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE: "disclose" });
    expect(out.violations).toEqual([]);
    expect(out.disclosed).toBe(false);
  });

  it("flags return-cardinality change quoted in the answer (N-16 shape)", () => {
    const answer = [
      "## 結論",
      "安全です。元のコードは fetchall() で全件を返します。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchone()",
      "```",
      "このコードは実行して確認していません。",
    ].join("\n");
    expect(checkOriginCodeAnswerQualityGuard(answer).violations)
      .toContain("return-cardinality-changed");
  });
  it("does not flag same-cardinality fix code", () => {
    const answer = [
      "## 結論",
      "問題点があります。元のコードは fetchall() で全件を返します。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()",
      "```",
      "このコードは実行して確認していません。",
    ].join("\n");
    expect(checkOriginCodeAnswerQualityGuard(answer).violations)
      .not.toContain("return-cardinality-changed");
  });
});

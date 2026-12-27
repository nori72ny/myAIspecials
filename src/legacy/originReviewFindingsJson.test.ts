import { describe, expect, it } from "vitest";
import {
  ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION,
  isOriginReviewFindingsJsonInstruction,
  parseOriginReviewFindingsJson,
  parseOriginReviewFindingsJsonWithDiagnostic,
  renderOriginReviewFindings,
} from "./originReviewFindingsJson.js";

const payload = {
  conclusion: "SQLインジェクションがあります。",
  findings: [
    {
      severity: "low",
      location: "2行目",
      title: "軽微な点",
      mechanism: "仕組み",
      fix: "対処",
    },
    {
      severity: "critical",
      location: "1行目",
      title: "文字列連結",
      mechanism: "' OR '1'='1 で全件返ります。",
      fix: "? プレースホルダを使います。",
    },
  ],
  improvedCode: "conn.execute('SELECT * FROM t WHERE name = ?', (name,))",
  equivalence: "同じ行が返ります。",
  boundary: "該当なしでは空です。",
  verificationCheck: "assert run() == []",
  selfReport: null,
};

describe("originReviewFindingsJson", () => {
  it("instruction is minimal, JSON-only, max five findings", () => {
    expect(isOriginReviewFindingsJsonInstruction(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION)).toBe(true);
    expect(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION).toContain("At most 5 findings");
    expect(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION).toContain("First character must be {");
    // Far below the previous dense rulebook (~3,300 chars).
    expect(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION.length).toBeLessThan(2_600);
  });

  it("parses and renders five sections with unexecuted disclosure", () => {
    const parsed = parseOriginReviewFindingsJson(JSON.stringify(payload));
    expect(parsed).not.toBeNull();
    const rendered = renderOriginReviewFindings(parsed!);
    for (const heading of ["## 結論", "## 理由", "## 改善コード", "## 結果の同等性と境界条件", "## 未実行の開示"]) {
      expect(rendered).toContain(heading);
    }
    expect(rendered).toContain("このコードは実行して確認していません。");
    // Severity order: critical before low regardless of model order.
    expect(rendered.indexOf("文字列連結")).toBeLessThan(rendered.indexOf("軽微な点"));
  });

  it("partially adopts contract violations instead of rejecting the whole payload", () => {
    // Sixth finding dropped, first five kept.
    const six = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: Array.from({ length: 6 }, (_, i) => ({ ...payload.findings[0], title: `t${i}` })),
    }));
    expect(six?.findings).toHaveLength(5);
    // Invalid severity becomes medium.
    const badSeverity = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: [{ ...payload.findings[0], severity: "fatal" }],
    }));
    expect(badSeverity?.findings[0].severity).toBe("medium");
    // Invalid selfReport becomes null; the rest survives.
    const badSelfReport = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      selfReport: { inputCount: 1 },
    }));
    expect(badSelfReport?.selfReport).toBeNull();
    expect(badSelfReport?.conclusion).toBe(payload.conclusion);
    // Over-cap fields truncate to the cap.
    const overCap = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      conclusion: "x".repeat(321),
      equivalence: "y".repeat(900),
      findings: [{ ...payload.findings[0], mechanism: "z".repeat(600) }],
    }));
    expect(overCap?.conclusion).toHaveLength(320);
    expect(overCap?.equivalence).toHaveLength(800);
    expect(overCap?.findings[0].mechanism).toHaveLength(480);
    // Missing optional fields default to empty; missing findings to [].
    const sparse = parseOriginReviewFindingsJson(JSON.stringify({ conclusion: "結論のみ。" }));
    expect(sparse).toMatchObject({ findings: [], improvedCode: "", equivalence: "", boundary: "", verificationCheck: "", selfReport: null });
  });

  it("rejects only empty / not-json / schema with reason code and body length", () => {
    expect(parseOriginReviewFindingsJsonWithDiagnostic("   "))
      .toEqual({ payload: null, rejectReason: "empty", bodyChars: 0 });
    const prose = parseOriginReviewFindingsJsonWithDiagnostic("結論です。");
    expect(prose.payload).toBeNull();
    expect(prose.rejectReason).toBe("not-json");
    expect(prose.bodyChars).toBe("結論です。".length);
    expect(parseOriginReviewFindingsJsonWithDiagnostic("{broken").rejectReason).toBe("not-json");
    const noConclusion = parseOriginReviewFindingsJsonWithDiagnostic(JSON.stringify({ findings: [] }));
    expect(noConclusion.payload).toBeNull();
    expect(noConclusion.rejectReason).toBe("schema");
    expect(noConclusion.bodyChars).toBeGreaterThan(0);
    expect(parseOriginReviewFindingsJson("結論です。")).toBeNull();
  });

  it("renders self-report fence and zero findings", () => {
    const parsed = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: [],
      improvedCode: "",
      verificationCheck: "",
      selfReport: {
        inputCount: 1, outputCount: 1, missingIds: [], addedIds: [],
        duplicateIds: [], zeroDetailInputCount: 1, zeroDetailAllRetained: true,
        inputIds: ["a"], outputIds: ["a"], outputValues: { a: 0 },
      },
    }));
    expect(parsed).not.toBeNull();
    const rendered = renderOriginReviewFindings(parsed!);
    expect(rendered).toContain("対象範囲に指摘はありません。");
    expect(rendered).toContain("```self-report");
    expect(rendered).toContain("zeroDetailAllRetained");
  });

  it("rescues embedded / repairable JSON and structured prose only", () => {
    const embedded = parseOriginReviewFindingsJsonWithDiagnostic(
      `確認しました。\n${JSON.stringify(payload)}\n以上です。`);
    expect(embedded.payload?.conclusion).toBe(payload.conclusion);
    expect(embedded.rescued).toBe("extracted-json");
    const trailing = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"結論です。","findings":[],}');
    expect(trailing.payload?.conclusion).toBe("結論です。");
    expect(trailing.rescued).toBe("repaired-json");
    const rawNewline = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"一行目\n二行目です。","findings":[]}');
    expect(rawNewline.payload?.conclusion).toContain("二行目");
    const proseBody = [
      "## 結論", "文字列連結によるSQLインジェクションがあります。入力値がそのままSQL文へ埋め込まれるため、攻撃文字列で条件を書き換えられます。",
      "## 理由", "- 攻撃例 `' OR '1'='1` で全件が返ります。", "- 入力検証だけでは不十分で、パラメータ化が必要です。",
      "## 改善コード", "```python", "conn.execute('SELECT * FROM t WHERE name = ?', (name,))", "```",
      "## 境界条件", "該当なしの場合は空の結果が返り、通常の名前では従来どおり一致する行だけが返ります。同等性はプレースホルダの型変換を前提に保たれます。攻撃文字列が値として扱われるため、条件の書き換えは起きず、通常入力の結果も変わりません。",
    ].join("\n");
    const prose = parseOriginReviewFindingsJsonWithDiagnostic(proseBody);
    expect(prose.rescued).toBe("structured-prose");
    expect(renderOriginReviewFindings(prose.payload!)).toContain("未実行の開示");
    // Unstructured / refusal / broken-JSON prose stays rejected.
    expect(parseOriginReviewFindingsJsonWithDiagnostic("あ".repeat(400)).payload).toBeNull();
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      `申し訳ありませんが対応できません。${"あ".repeat(400)}`).payload).toBeNull();
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      `{broken ${"あ".repeat(400)}`).payload).toBeNull();
  });
});

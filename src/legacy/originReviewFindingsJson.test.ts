import { describe, expect, it } from "vitest";
import {
  ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION,
  isOriginReviewFindingsJsonInstruction,
  parseOriginReviewFindingsJson,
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

  it("rejects prose, over-cap findings, bad severity, incomplete self-report", () => {
    expect(parseOriginReviewFindingsJson("結論です。")).toBeNull();
    expect(parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: Array.from({ length: 6 }, (_, i) => ({ ...payload.findings[0], title: `t${i}` })),
    }))).toBeNull();
    expect(parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: [{ ...payload.findings[0], severity: "fatal" }],
    }))).toBeNull();
    expect(parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      selfReport: { inputCount: 1 },
    }))).toBeNull();
    expect(parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      conclusion: "x".repeat(321),
    }))).toBeNull();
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
});

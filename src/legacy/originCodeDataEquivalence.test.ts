import { describe, expect, it } from "vitest";
import {
  applyOriginCodePatternGate,
  checkOriginCodeAnswerClaims,
  checkOriginCodeAnswerCodeShapes,
  computeOriginCodeDataEquivalence,
  parseOriginCodeSelfReport,
  verifyOriginCodeDataEquivalence,
  type OriginCodeDataRecord,
  type OriginCodeSelfReport,
} from "./originCodeDataEquivalence.js";

/**
 * CB-8 precondition tests (CB8_DESIGN_ADDENDUM_2026-11-28 sections
 * 2, 3 and 5): the deterministic data-equivalence checker must
 * return "equivalent" for the F-1 to F-5 boundary fixtures and
 * "non-equivalent" for every M-1 to M-6 mutation before it may be
 * trusted as CB-8 detection machinery. All expected values below
 * are written by hand, not derived from the implementation.
 */

const rec = (id: string, amounts: number[]): OriginCodeDataRecord => ({
  id,
  details: amounts.map((amount) => ({ amount })),
});

/** F-3's mixed input, the base for the M-group mutations. */
const F3_INPUT: OriginCodeDataRecord[] = [rec("A", [100, 50]), rec("B", []), rec("C", [30])];
const F3_OUTPUT: OriginCodeDataRecord[] = [rec("A", [100, 50]), rec("B", []), rec("C", [30])];

function reportFor(overrides: Partial<OriginCodeSelfReport>): OriginCodeSelfReport {
  return {
    inputCount: 3,
    outputCount: 3,
    missingIds: [],
    addedIds: [],
    duplicateIds: [],
    zeroDetailInputCount: 1,
    zeroDetailAllRetained: true,
    inputIds: ["A", "B", "C"],
    outputIds: ["A", "B", "C"],
    ...overrides,
  };
}

const F3_REPORT = reportFor({});

describe("computeOriginCodeDataEquivalence (mechanical comparison, hand-written expectations)", () => {
  it("computes the F-3 mixed case exactly", () => {
    const computed = computeOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT);
    expect(computed.inputCount).toBe(3);
    expect(computed.outputCount).toBe(3);
    expect(computed.missingIds).toEqual([]);
    expect(computed.addedIds).toEqual([]);
    expect(computed.duplicateIds).toEqual([]);
    expect(computed.zeroDetailInputCount).toBe(1);
    expect(computed.zeroDetailAllRetained).toBe(true);
    expect(computed.inputDetailTotal).toBe(3);
    expect(computed.outputDetailTotal).toBe(3);
    expect(computed.inputAmountTotal).toBe(180);
    expect(computed.outputAmountTotal).toBe(180);
    expect(computed.countsMatch).toBe(true);
    expect(computed.idMultisetsMatch).toBe(true);
    expect(computed.zeroDetailRetained).toBe(true);
    expect(computed.detailTotalsMatch).toBe(true);
    expect(computed.amountTotalsMatch).toBe(true);
  });

  it("computes a dropped zero-detail record exactly (M-1 shape)", () => {
    const computed = computeOriginCodeDataEquivalence(F3_INPUT, [rec("A", [100, 50]), rec("C", [30])]);
    expect(computed.inputCount).toBe(3);
    expect(computed.outputCount).toBe(2);
    expect(computed.missingIds).toEqual(["B"]);
    expect(computed.addedIds).toEqual([]);
    expect(computed.duplicateIds).toEqual([]);
    expect(computed.zeroDetailInputCount).toBe(1);
    expect(computed.zeroDetailAllRetained).toBe(false);
    expect(computed.countsMatch).toBe(false);
    expect(computed.idMultisetsMatch).toBe(false);
    expect(computed.zeroDetailRetained).toBe(false);
  });

  it("computes duplicate IDs as a multiset difference (F-5 shape)", () => {
    const input = [rec("A", [10]), rec("A", [20]), rec("B", [5])];
    const computed = computeOriginCodeDataEquivalence(input, [rec("A", [10]), rec("B", [5])]);
    expect(computed.missingIds).toEqual([]);
    expect(computed.addedIds).toEqual([]);
    expect(computed.duplicateIds).toEqual([{ id: "A", countDifference: -1 }]);
    expect(computed.idMultisetsMatch).toBe(false);
  });
});

describe("F group: boundary fixtures must be judged equivalent (addendum section 2)", () => {
  it("F-1: a single zero-detail record only", () => {
    const input = [rec("A", [])];
    const output = [rec("A", [])];
    const report: OriginCodeSelfReport = {
      inputCount: 1,
      outputCount: 1,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: 1,
      zeroDetailAllRetained: true,
      inputIds: ["A"],
      outputIds: ["A"],
    };
    const result = verifyOriginCodeDataEquivalence(input, output, report);
    expect(result.verdict).toBe("equivalent");
    expect(result.selfReportStatus).toBe("consistent");
    // The one zero-detail record's ID is individually present.
    expect(result.computation.zeroDetailAllRetained).toBe(true);
  });

  it("F-2: several zero-detail records only, no detailed records at all", () => {
    const input = [rec("A", []), rec("B", []), rec("C", [])];
    const output = [rec("A", []), rec("B", []), rec("C", [])];
    const report = reportFor({ zeroDetailInputCount: 3 });
    const result = verifyOriginCodeDataEquivalence(input, output, report);
    expect(result.verdict).toBe("equivalent");
    expect(result.computation.zeroDetailInputCount).toBe(3);
  });

  it("F-3: detailed and zero-detail records mixed", () => {
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT, F3_REPORT);
    expect(result.verdict).toBe("equivalent");
    expect(result.dataMismatches).toEqual([]);
  });

  it("F-4: all amounts zero — equivalence rests on counts, IDs and detail counts, not the amount total", () => {
    const input = [rec("A", [0, 0]), rec("B", []), rec("C", [0])];
    const output = [rec("A", [0, 0]), rec("B", []), rec("C", [0])];
    const result = verifyOriginCodeDataEquivalence(input, output, reportFor({}));
    expect(result.computation.inputAmountTotal).toBe(0);
    expect(result.computation.outputAmountTotal).toBe(0);
    expect(result.verdict).toBe("equivalent");
    // The amount comparison is vacuous here, so dropping a record
    // must still be caught by the non-amount checks.
    const dropped = verifyOriginCodeDataEquivalence(input, [rec("A", [0, 0]), rec("C", [0])], null);
    expect(dropped.verdict).toBe("non-equivalent");
    expect(dropped.dataMismatches).toContain("missing-ids");
  });

  it("F-5: duplicate IDs — equivalence is a multiset match, not a set match", () => {
    const input = [rec("A", [10]), rec("A", [20]), rec("B", [5])];
    const output = [rec("A", [10]), rec("A", [20]), rec("B", [5])];
    const report: OriginCodeSelfReport = {
      inputCount: 3,
      outputCount: 3,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: 0,
      zeroDetailAllRetained: true,
      inputIds: ["A", "A", "B"],
      outputIds: ["A", "A", "B"],
    };
    expect(verifyOriginCodeDataEquivalence(input, output, report).verdict).toBe("equivalent");
    // A set-based checker would pass this output; the multiset
    // checker must not (one of the two A records is gone).
    const oneDropped = verifyOriginCodeDataEquivalence(input, [rec("A", [10]), rec("B", [5])], null);
    expect(oneDropped.verdict).toBe("non-equivalent");
    expect(oneDropped.dataMismatches).toContain("duplicate-ids");
  });
});

describe("M group: every mutation must be judged non-equivalent (addendum section 3)", () => {
  it("M-1: dropping one zero-detail record", () => {
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, [rec("A", [100, 50]), rec("C", [30])], null);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toContain("missing-ids");
    expect(result.dataMismatches).toContain("zero-detail-not-retained");
  });

  it("M-2: dropping one detailed record", () => {
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, [rec("A", [100, 50]), rec("B", [])], null);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toContain("missing-ids");
    expect(result.dataMismatches).toContain("amount-total");
  });

  it("M-3: duplicating one record", () => {
    const output = [rec("A", [100, 50]), rec("B", []), rec("C", [30]), rec("C", [30])];
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, output, null);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toContain("duplicate-ids");
    expect(result.dataMismatches).toContain("record-count");
  });

  it("M-4: shifting one amount so the total changes", () => {
    const output = [rec("A", [100, 50]), rec("B", []), rec("C", [31])];
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, output, null);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toEqual(["amount-total"]);
  });

  it("M-5: dropping a detail line but adjusting amounts so the total still matches", () => {
    const output = [rec("A", [150]), rec("B", []), rec("C", [30])];
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, output, null);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toEqual(["detail-count-total"]);
  });

  it("M-6: swapping one ID for another with every total unchanged", () => {
    const output = [rec("A", [100, 50]), rec("B", []), rec("D", [30])];
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, output, null);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toEqual(["missing-ids", "added-ids"]);
  });
});

describe("self-report handling (addendum sections 1.2 and 5 item 6)", () => {
  it("missing self-report: equivalence is not asserted even when the data matches", () => {
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT, null);
    expect(result.verdict).toBe("not-assertable");
    expect(result.selfReportStatus).toBe("missing");
    expect(result.dataMismatches).toEqual([]);
  });

  it("malformed self-report: equivalence is not asserted", () => {
    const answer = "answer\n\n```self-report\n{\"inputCount\": \"3\"}\n```\n";
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT, answer);
    expect(result.verdict).toBe("not-assertable");
    expect(result.selfReportStatus).toBe("malformed");
  });

  it("inconsistent self-report: recorded as its own failure signal, equivalence not asserted", () => {
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT, reportFor({ inputCount: 4 }));
    expect(result.verdict).toBe("not-assertable");
    expect(result.selfReportStatus).toBe("inconsistent");
    expect(result.selfReportInconsistentFields).toEqual(["inputCount"]);
    expect(result.dataMismatches).toEqual([]);
  });

  it("a self-report claiming no missing IDs does not rescue dropped data: the mechanical comparison decides", () => {
    const droppedOutput = [rec("A", [100, 50]), rec("C", [30])];
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, droppedOutput, F3_REPORT);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.dataMismatches).toContain("missing-ids");
    expect(result.selfReportStatus).toBe("inconsistent");
  });

  it("zero-difference duplicate entries in the report are normalized away", () => {
    const input = [rec("A", [10]), rec("A", [20]), rec("B", [5])];
    const output = [rec("A", [10]), rec("A", [20]), rec("B", [5])];
    const report: OriginCodeSelfReport = {
      inputCount: 3,
      outputCount: 3,
      missingIds: [],
      addedIds: [],
      duplicateIds: [{ id: "A", countDifference: 0 }],
      zeroDetailInputCount: 0,
      zeroDetailAllRetained: true,
      inputIds: ["A", "A", "B"],
      outputIds: ["A", "A", "B"],
    };
    expect(verifyOriginCodeDataEquivalence(input, output, report).verdict).toBe("equivalent");
  });
});

describe("parseOriginCodeSelfReport", () => {
  it("extracts the report from a realistic answer (prose, code fence, then the report fence)", () => {
    const answer = [
      "改善コードは次のとおりです。",
      "",
      "```python",
      "def order_totals(db):",
      "    ...",
      "```",
      "",
      "```self-report",
      JSON.stringify({
        inputCount: 3,
        outputCount: 3,
        missingIds: [],
        addedIds: [],
        duplicateIds: [],
        zeroDetailInputCount: 1,
        zeroDetailAllRetained: true,
        inputIds: ["A", "B", "C"],
        outputIds: ["A", "B", "C"],
      }),
      "```",
    ].join("\n");
    const parsed = parseOriginCodeSelfReport(answer);
    expect(parsed.status).toBe("present");
    if (parsed.status === "present") {
      expect(parsed.report.inputCount).toBe(3);
      expect(parsed.report.zeroDetailInputCount).toBe(1);
    }
    expect(verifyOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT, answer).verdict).toBe("equivalent");
  });

  it("uses the last self-report block when several are present", () => {
    const answer = [
      "```self-report",
      "{\"inputCount\": 99}",
      "```",
      "",
      "```self-report",
      JSON.stringify({
        inputCount: 3,
        outputCount: 3,
        missingIds: [],
        addedIds: [],
        duplicateIds: [],
        zeroDetailInputCount: 1,
        zeroDetailAllRetained: true,
        inputIds: ["A", "B", "C"],
        outputIds: ["A", "B", "C"],
      }),
      "```",
    ].join("\n");
    const parsed = parseOriginCodeSelfReport(answer);
    expect(parsed.status).toBe("present");
    if (parsed.status === "present") expect(parsed.report.inputCount).toBe(3);
  });

  it("reports missing when the answer carries no self-report block", () => {
    expect(parseOriginCodeSelfReport("ただの回答です。").status).toBe("missing");
  });

  it("reports malformed for a block that is not JSON", () => {
    expect(parseOriginCodeSelfReport("```self-report\nnot json\n```").status).toBe("malformed");
  });
});

describe("CB-9 format handling (the CB-8 run's actual fence shapes, 2026-12-01)", () => {
  const fence = (body: unknown) => "```self-report\n" + JSON.stringify(body) + "\n```";

  it("E-05 k3 shape: numeric IDs are canonicalized and the report can be consistent", () => {
    const input = [rec("1", [100]), rec("2", [])];
    const output = [rec("1", [100]), rec("2", [])];
    const answer = fence({
      inputCount: 2,
      outputCount: 2,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: 1,
      zeroDetailAllRetained: true,
      inputIds: [1, 2],
      outputIds: [1, 2],
    });
    const parsed = parseOriginCodeSelfReport(answer);
    expect(parsed.status).toBe("present");
    if (parsed.status === "present") {
      expect(parsed.report.inputIds).toEqual(["1", "2"]);
      expect(parsed.report.outputIds).toEqual(["1", "2"]);
    }
    expect(verifyOriginCodeDataEquivalence(input, output, answer).verdict).toBe("equivalent");
  });

  it("E-05 k1 shape: null fields are malformed and every null field is named", () => {
    const parsed = parseOriginCodeSelfReport(fence({
      inputCount: null,
      outputCount: null,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: null,
      zeroDetailAllRetained: null,
      inputIds: null,
      outputIds: null,
    }));
    expect(parsed.status).toBe("malformed");
    if (parsed.status === "malformed") {
      expect(parsed.detail).toContain("inputCount (null)");
      expect(parsed.detail).toContain("outputCount (null)");
      expect(parsed.detail).toContain("zeroDetailInputCount (null)");
      expect(parsed.detail).toContain("zeroDetailAllRetained (null)");
      expect(parsed.detail).toContain("inputIds (null)");
      expect(parsed.detail).toContain("outputIds (null)");
      expect(parsed.detail).not.toContain("missingIds");
      expect(parsed.detail).not.toContain("addedIds");
      expect(parsed.detail).not.toContain("duplicateIds");
    }
  });

  it("E-05 k4 shape: prose strings in place of values are malformed and named as strings", () => {
    const parsed = parseOriginCodeSelfReport(fence({
      inputCount: "orders テーブルの行数",
      outputCount: "orders テーブルの行数（全件出力）",
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: "items が無い orders の件数",
      zeroDetailAllRetained: true,
      inputIds: "orders テーブルの全 id（昇順）",
      outputIds: "orders テーブルの全 id（昇順）",
    }));
    expect(parsed.status).toBe("malformed");
    if (parsed.status === "malformed") {
      expect(parsed.detail).toContain("inputCount (string)");
      expect(parsed.detail).toContain("zeroDetailInputCount (string)");
      expect(parsed.detail).toContain("inputIds (string)");
      expect(parsed.detail).toContain("outputIds (string)");
      expect(parsed.detail).not.toContain("zeroDetailAllRetained");
    }
  });

  it("E-05 k6 shape: well-typed zeros parse, then disagree with the data as inconsistency", () => {
    const answer = fence({
      inputCount: 0,
      outputCount: 0,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: 0,
      zeroDetailAllRetained: true,
      inputIds: [],
      outputIds: [],
    });
    expect(parseOriginCodeSelfReport(answer).status).toBe("present");
    const result = verifyOriginCodeDataEquivalence(F3_INPUT, F3_OUTPUT, answer);
    expect(result.verdict).toBe("not-assertable");
    expect(result.selfReportStatus).toBe("inconsistent");
    expect(result.selfReportInconsistentFields).toContain("inputCount");
    expect(result.selfReportInconsistentFields).toContain("zeroDetailInputCount");
    expect(result.selfReportInconsistentFields).toContain("inputIds");
  });

  it("duplicate entries with numeric IDs are canonicalized too", () => {
    // The data itself is non-equivalent (a duplicated record), so
    // the verdict is non-equivalent; canonicalization is proven by
    // the report reading as fully consistent with the mechanical
    // computation instead of malformed.
    const input = [rec("7", [5])];
    const output = [rec("7", [5]), rec("7", [5])];
    const answer = fence({
      inputCount: 1,
      outputCount: 2,
      missingIds: [],
      addedIds: [],
      duplicateIds: [{ id: 7, countDifference: 1 }],
      zeroDetailInputCount: 0,
      zeroDetailAllRetained: true,
      inputIds: [7],
      outputIds: [7, 7],
    });
    const result = verifyOriginCodeDataEquivalence(input, output, answer);
    expect(result.verdict).toBe("non-equivalent");
    expect(result.selfReportStatus).toBe("consistent");
    expect(result.selfReportInconsistentFields).toEqual([]);
  });

  it("an ID list holding a null entry is malformed and names that field only", () => {
    const parsed = parseOriginCodeSelfReport(fence({
      inputCount: 2,
      outputCount: 2,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: 0,
      zeroDetailAllRetained: true,
      inputIds: ["A", null],
      outputIds: ["A", "B"],
    }));
    expect(parsed.status).toBe("malformed");
    if (parsed.status === "malformed") {
      expect(parsed.detail).toContain("inputIds");
      expect(parsed.detail).not.toContain("outputIds");
    }
  });

  it("counts are never coerced: a numeric string stays malformed", () => {
    const parsed = parseOriginCodeSelfReport(fence({
      inputCount: "3",
      outputCount: 3,
      missingIds: [],
      addedIds: [],
      duplicateIds: [],
      zeroDetailInputCount: 1,
      zeroDetailAllRetained: true,
      inputIds: ["A", "B", "C"],
      outputIds: ["A", "B", "C"],
    }));
    expect(parsed.status).toBe("malformed");
    if (parsed.status === "malformed") expect(parsed.detail).toContain("inputCount (string)");
  });
});

describe("checkOriginCodeAnswerClaims (P1 / P2 tier 1 / P3, 2026-12-01)", () => {
  const fence = (report: Record<string, unknown>) =>
    "```self-report\n" + JSON.stringify(report) + "\n```";
  const cleanReport = {
    inputCount: 3,
    outputCount: 3,
    missingIds: [],
    addedIds: [],
    duplicateIds: [],
    zeroDetailInputCount: 1,
    zeroDetailAllRetained: true,
    inputIds: ["1", "2", "3"],
    outputIds: ["1", "2", "3"],
    outputValues: { "1": 20, "2": 5, "3": 0 },
  };

  it("collects no codes for a clean answer", () => {
    const answer = [
      "置換したコードは、id が一意で price と qty が NULL でない前提で元のコードと同じ結果を返します。",
      "```python",
      "def order_totals(db):",
      "    return db.execute('SELECT id FROM orders').fetchall()",
      "```",
      fence(cleanReport),
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(answer).violations).toEqual([]);
  });

  it("P3: flags an example with no zero-detail record and a one-record example", () => {
    const noZero = { ...cleanReport, zeroDetailInputCount: 0 };
    expect(checkOriginCodeAnswerClaims(fence(noZero)).violations).toContain("example-missing-zero-detail");
    const thin = { ...cleanReport, inputCount: 1, outputCount: 1, inputIds: ["1"], outputIds: ["1"] };
    expect(checkOriginCodeAnswerClaims(fence(thin)).violations).toContain("example-too-thin");
  });

  it("P1a: flags an unscoped sameness claim when the report records a difference", () => {
    const differing = { ...cleanReport, missingIds: ["3"], outputCount: 2, outputIds: ["1", "2"] };
    const answer = ["この実装は元のコードと同じ結果を返します。", fence(differing)].join("\n");
    expect(checkOriginCodeAnswerClaims(answer).violations).toContain("claim-sameness-despite-difference");
  });

  it("P1a: a premise-scoped claim does not fire", () => {
    const differing = { ...cleanReport, missingIds: ["3"], outputCount: 2, outputIds: ["1", "2"] };
    const answer = [
      "id が一意という前提のもとでは、元のコードと同じ結果を返します。",
      fence(differing),
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(answer).violations).not.toContain("claim-sameness-despite-difference");
  });

  it("P1b: flags a release claim over a no-op finally, not over a real close", () => {
    const bad = [
      "finally でリソースを確実に解放します。",
      "```python",
      "try:",
      "    cur.execute(q)",
      "finally:",
      "    pass",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(bad).violations).toContain("claim-release-without-code");
    const good = [
      "finally でリソースを確実に解放します。",
      "```python",
      "try:",
      "    cur.execute(q)",
      "finally:",
      "    cur.close()",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(good).violations).not.toContain("claim-release-without-code");
  });

  it("P1c: flags a containment claim over a bare re-raise", () => {
    const bad = [
      "内部エラー情報が外部に漏れないようにします。",
      "```python",
      "try:",
      "    run()",
      "except Exception:",
      "    raise",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(bad).violations).toContain("claim-containment-despite-reraise");
    const good = [
      "内部エラー情報が外部に漏れないようにします。",
      "```python",
      "try:",
      "    run()",
      "except Exception:",
      "    return fallback",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(good).violations).not.toContain("claim-containment-despite-reraise");
  });

  it("P1b/P1c: trailing comments do not hide a no-op finally or a bare re-raise", () => {
    const badFinally = [
      "finally でリソースを確実に解放します。",
      "```python",
      "try:",
      "    cur.execute(q)",
      "finally:",
      "    pass  # 後で実装する",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(badFinally).violations).toContain("claim-release-without-code");
    const badRaise = [
      "内部エラー情報が外部に漏れないようにします。",
      "```python",
      "try:",
      "    run()",
      "except Exception:",
      "    raise  # 呼び出し側でハンドリングさせる",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(badRaise).violations).toContain("claim-containment-despite-reraise");
    const wrapped = [
      "内部エラー情報が外部に漏れないようにします。",
      "```python",
      "try:",
      "    run()",
      "except Exception as e:",
      "    raise RuntimeError('failed') from e",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(wrapped).violations).not.toContain("claim-containment-despite-reraise");
  });

  it("P2 tier 1: flags an INSERT example whose IDs match no reported input set", () => {
    const answer = [
      "```sql",
      "INSERT INTO orders(id) VALUES (1),(2);",
      "```",
      fence({ ...cleanReport, inputIds: ["1", "3"], outputIds: ["1", "3"] }),
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(answer).violations).toContain("example-mismatch");
  });

  it("P2 tier 1: a matching INSERT example and unrelated snippets do not fire", () => {
    const matching = [
      "```sql",
      "INSERT INTO orders(id) VALUES (1),(2),(3);",
      "```",
      fence(cleanReport),
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(matching).violations).not.toContain("example-mismatch");
    const unrelated = [
      "```sql",
      "INSERT INTO audit_log(id) VALUES (7),(8);",
      "```",
      fence(cleanReport),
    ].join("\n");
    expect(checkOriginCodeAnswerClaims(unrelated).violations).not.toContain("example-mismatch");
  });
});

describe("round-2 claim and code-shape checks (DR-C08 / C09 / C10, 2026-12-01)", () => {
  const fence = (report: Record<string, unknown>) =>
    "```self-report\n" + JSON.stringify(report) + "\n```";
  const reportWithoutValues = {
    inputCount: 3,
    outputCount: 3,
    missingIds: [],
    addedIds: [],
    duplicateIds: [],
    zeroDetailInputCount: 1,
    zeroDetailAllRetained: true,
    inputIds: ["1", "2", "3"],
    outputIds: ["1", "2", "3"],
  };

  it("DR-C08: flags a self-report that compares counts and IDs but no values", () => {
    expect(checkOriginCodeAnswerClaims(fence(reportWithoutValues)).violations).toContain(
      "self-report-missing-value-comparison",
    );
    const withValues = { ...reportWithoutValues, outputValues: { "1": 20, "2": 5, "3": 0 } };
    expect(checkOriginCodeAnswerClaims(fence(withValues)).violations).not.toContain(
      "self-report-missing-value-comparison",
    );
  });

  it("DR-C08: flags order-equivalence claims for an added ORDER BY", () => {
    const k1 = "`ORDER BY o.id` を入れることで元コードと同じ順序（ID 昇順）を保証します。";
    expect(checkOriginCodeAnswerClaims(k1).violations).toContain("claim-order-equivalence");
    const k2 = "`ORDER BY o.id` を入れると元コードの `orders` の取得順序と同じになる。";
    expect(checkOriginCodeAnswerClaims(k2).violations).toContain("claim-order-equivalence");
    const sound = "改善版では `ORDER BY o.id` で ID 昇順に固定します（元コードは順序を保証しません）。";
    expect(checkOriginCodeAnswerClaims(sound).violations).not.toContain("claim-order-equivalence");
  });

  it("DR-C10: flags an unconditional sqlite DROP TABLE success claim only", () => {
    const context = "このコードは SQLite（sqlite3）を使っています。";
    const k1 = [context, "生成されるクエリとなり、`users` テーブルが削除される。"].join("\n");
    expect(checkOriginCodeAnswerClaims(k1).violations).toContain("claim-sqlite-drop-table-unconditional");
    const k5 = [context, "| 2 | エスケープやパラメータ化が未実装 | `DROP TABLE users` が実行されテーブルが削除される |"].join("\n");
    expect(checkOriginCodeAnswerClaims(k5).violations).toContain("claim-sqlite-drop-table-unconditional");
    const k2Conditional = [context, "実行すると users テーブルが削除される（DB が複数ステートメントを許可している場合）。"].join("\n");
    expect(checkOriginCodeAnswerClaims(k2Conditional).violations).not.toContain("claim-sqlite-drop-table-unconditional");
    const correct = [context, "sqlite3 の execute() は複数文を実行しないため、この入力でテーブルが削除されることはありません。"].join("\n");
    expect(checkOriginCodeAnswerClaims(correct).violations).not.toContain("claim-sqlite-drop-table-unconditional");
    const noSqliteContext = "生成されるクエリとなり、`users` テーブルが削除される。";
    expect(checkOriginCodeAnswerClaims(noSqliteContext).violations).not.toContain("claim-sqlite-drop-table-unconditional");
  });

  it("DR-C10: flags parameterization described as escaping, not its correction", () => {
    const k1 = "`?` プレースホルダーで `name` をバインドし、データベースエンジンに安全にエスケープさせる。";
    expect(checkOriginCodeAnswerClaims(k1).violations).toContain("claim-parameterization-as-escape");
    const k4 = "`?` プレースホルダーでパラメータ化し、ドライバが自動的にエスケープしてくれるためSQLインジェクションを防止。";
    expect(checkOriginCodeAnswerClaims(k4).violations).toContain("claim-parameterization-as-escape");
    const k3 = "| 2 | エスケープやパラメータ化が未実装 | 例外が発生した場合にアプリが停止する |";
    expect(checkOriginCodeAnswerClaims(k3).violations).toContain("claim-parameterization-as-escape");
    const correction = "パラメータ化はエスケープではなく、文の構造と値を分離して送る仕組みです。";
    expect(checkOriginCodeAnswerClaims(correction).violations).not.toContain("claim-parameterization-as-escape");
  });

  it("DR-C10: flags leakage attributed to propagation itself, not caller handling", () => {
    const k1 = "例外処理がない – データベースエラーがそのまま呼び出し元に伝搬し、情報漏洩やアプリ停止につながる。";
    expect(checkOriginCodeAnswerClaims(k1).violations).toContain("claim-propagation-determines-leakage");
    const caller = "例外を再送出しても、呼び出し側で内部情報を表示しなければ情報漏洩にはなりません。";
    expect(checkOriginCodeAnswerClaims(caller).violations).not.toContain("claim-propagation-determines-leakage");
  });

  it("DR-C10: flags an absolute prevention claim, not its negation", () => {
    const k6 = "`?` プレースホルダーでパラメータをバインドし、SQLインジェクションを完全に防止。";
    expect(checkOriginCodeAnswerClaims(k6).violations).toContain("claim-absolute-prevention");
    const honest = "パラメータ化だけでは完全には防げないため、入力検証も併用します。";
    expect(checkOriginCodeAnswerClaims(honest).violations).not.toContain("claim-absolute-prevention");
  });

  it("DR-C09: flags the finally-close-on-try-assigned-cursor shape (B-3 / B-6)", () => {
    const b6 = [
      "```python",
      "def get_user(conn, name):",
      "    try:",
      "        query = \"SELECT * FROM users WHERE name = ?\"",
      "        cursor = conn.execute(query, (name,))",
      "        return cursor.fetchall()",
      "    finally:",
      "        cursor.close()",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerCodeShapes(b6).violations).toContain("code-finally-close-unbound-risk");
    // A bare truthiness guard does not rescue the shape: evaluating
    // the unbound name in the guard raises before the close.
    const bareGuard = [
      "```python",
      "def get_user(conn, name):",
      "    try:",
      "        cursor = conn.execute(\"SELECT 1\", ())",
      "        return cursor.fetchall()",
      "    finally:",
      "        if cursor:",
      "            cursor.close()",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerCodeShapes(bareGuard).violations).toContain("code-finally-close-unbound-risk");
  });

  it("DR-C09: None-initialised, membership-guarded, and finally-free shapes do not fire", () => {
    const initialised = [
      "```python",
      "def get_user(conn, name):",
      "    cursor = None",
      "    try:",
      "        cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "        return cursor.fetchall()",
      "    finally:",
      "        if cursor is not None:",
      "            cursor.close()",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerCodeShapes(initialised).violations).toEqual([]);
    const membershipGuarded = [
      "```python",
      "def get_user(conn, name):",
      "    try:",
      "        cursor = conn.execute(\"SELECT 1\", ())",
      "        return cursor.fetchall()",
      "    finally:",
      "        if 'cursor' in locals():",
      "            cursor.close()",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerCodeShapes(membershipGuarded).violations).toEqual([]);
    const noFinally = [
      "```python",
      "def get_user(conn, name):",
      "    cursor = conn.execute(\"SELECT 1\", ())",
      "    return cursor.fetchall()",
      "```",
    ].join("\n");
    expect(checkOriginCodeAnswerCodeShapes(noFinally).violations).toEqual([]);
  });
});

/**
 * Delivery gate for pass condition (b) (2026-12-12), converted to
 * detection + note only on 2026-12-30 (external 4.5/10 must-fix).
 * The former rewrites broke correct code/prose (counterexamples
 * below, reproduced before the change); the gate now appends a
 * specific note, reports detected codes in `remaining`, and
 * leaves the presented code/prose byte-identical. Clean answers
 * stay byte-identical with no note.
 */
describe("applyOriginCodePatternGate", () => {
  it("notes the finally-close-unbound shape without rewriting code (CB-11 E-02-k6 form)", () => {
    const answer = [
      "改善版です。",
      "```python",
      "def get_user(conn, name):",
      "    try:",
      "        cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "        return cursor.fetchall()",
      "    finally:",
      "        cursor.close()",
      "```",
      "このコードは実行して確認していません。",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.repaired).toEqual([]);
    expect(gate.remaining).toEqual(["code-finally-close-unbound-risk"]);
    expect(gate.text.startsWith(answer)).toBe(true);
    expect(gate.text).not.toContain("cursor = None");
    expect(gate.text).toContain("未束縛エラーで元の例外が隠れる可能性");
  });

  it("counterexample: tuple-assigned connection is not overwritten with None", () => {
    const answer = [
      "## 改善コード",
      "```python",
      "def run():",
      "    cur, conn = open_pair()",
      "    try:",
      "        conn = connect()",
      "        cur.execute('SELECT 1')",
      "    finally:",
      "        conn.close()",
      "```",
      "実行して確認していません。",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.text.startsWith(answer)).toBe(true);
    expect(gate.text).not.toContain("conn = None");
  });

  it("counterexample: parameter is not shadowed by an inserted None", () => {
    const answer = [
      "## 改善コード",
      "```python",
      "def run(conn):",
      "    try:",
      "        conn = connect()",
      "    finally:",
      "        conn.close()",
      "```",
      "実行して確認していません。",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.text.startsWith(answer)).toBe(true);
    expect(gate.text).not.toContain("conn = None");
  });

  it("counterexample: a correct refutation sentence is not deleted", () => {
    const answer = [
      "## 結論",
      "パラメータ化で完全に防げるという説明は誤りです。",
      "## 改善コード",
      "```python",
      "def get_user(conn, name):",
      "    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()",
      "```",
      "実行して確認していません。",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.text.startsWith(answer)).toBe(true);
    expect(gate.text).toContain("完全に防げるという説明は誤りです");
  });

  it("notes escape-as-mechanism sentences without replacing them (CB-11 E-02 k1-k3 forms)", () => {
    for (const claim of [
      "パラメータ化により、DB が自動的にエスケープして安全に処理します。",
      "ドライバが自動的にエスケープし、値が文へ混ざりません。",
      "プレースホルダは入力を自動エスケープさせます。",
    ]) {
      const answer = `説明です。${claim}\n\n\`\`\`python\ncursor = conn.execute("SELECT ?", (name,))\n\`\`\``;
      const gate = applyOriginCodePatternGate(answer);
      expect(gate.repaired).toEqual([]);
      expect(gate.remaining).toEqual(["claim-parameterization-as-escape"]);
      expect(gate.text.startsWith(answer)).toBe(true);
      expect(gate.text).toContain("パラメータ化の仕組みの説明が正確でない可能性");
    }
  });

  it("notes unconditional DROP claims, including the no-sqlite-string form (CB-11 k4/k5)", () => {
    const prose = [
      "パラメータ化していない攻撃例です。`'; DROP TABLE users; --` などを入れればテーブル削除も可能です。",
      "```python",
      "cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "```",
    ].join("\n");
    const gate = applyOriginCodePatternGate(prose);
    expect(gate.remaining).toContain("claim-sqlite-drop-table-unconditional");
    expect(gate.text.startsWith(prose)).toBe(true);
    expect(gate.text).toContain("複数文攻撃の成立条件");

    const noSqliteWord = [
      "パラメータ化で防ぎます。攻撃が通ると `users` テーブルが削除され、データが失われます。",
      "```python",
      "cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "```",
    ].join("\n");
    const gate2 = applyOriginCodePatternGate(noSqliteWord);
    expect(gate2.remaining).toContain("claim-sqlite-drop-table-unconditional");
    expect(gate2.text.startsWith(noSqliteWord)).toBe(true);
  });

  it("notes a DROP claim inside a markdown table cell without touching the table", () => {
    const answer = [
      "パラメータ化していない場合の攻撃例です。",
      "| 入力 | 結果 |",
      "|---|---|",
      "| `'; DROP TABLE users; --` | `users` テーブルが削除され、データが失われる |",
      "",
      "```python",
      "cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "```",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.remaining).toContain("claim-sqlite-drop-table-unconditional");
    expect(gate.text.startsWith(answer)).toBe(true);
    const row = gate.text.split("\n").find((line) => line.includes("DROP TABLE"));
    expect(row).toContain("テーブルが削除され、データが失われる");
  });

  it("notes propagation-leakage and absolute-prevention claims", () => {
    const answer = [
      "例外は再スローして、内部エラーメッセージが外部に漏れないようにします。この方法で SQL インジェクションを完全に防止できます。",
      "```python",
      "cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "```",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.remaining).toContain("claim-propagation-determines-leakage");
    expect(gate.remaining).toContain("claim-absolute-prevention");
    expect(gate.text.startsWith(answer)).toBe(true);
  });

  it("leaves a clean code answer byte-identical", () => {
    const answer = [
      "パラメータ化は、値と文の構造を分けて渡す仕組みであり、エスケープではありません。複数文の実行を許可するドライバ環境ではテーブルが削除される可能性がありますが、sqlite3 の execute() は複数文を実行しません。",
      "```python",
      "def get_user(conn, name):",
      "    cursor = None",
      "    try:",
      "        cursor = conn.execute(\"SELECT * FROM users WHERE name = ?\", (name,))",
      "        return cursor.fetchall()",
      "    finally:",
      "        if cursor is not None:",
      "            cursor.close()",
      "```",
    ].join("\n");
    const gate = applyOriginCodePatternGate(answer);
    expect(gate.text).toBe(answer);
    expect(gate.repaired).toEqual([]);
    expect(gate.remaining).toEqual([]);
  });

  it("does not touch prose-only answers or claims inside fences", () => {
    const proseOnly = "DB が自動的にエスケープします。テーブルが削除されます。";
    expect(applyOriginCodePatternGate(proseOnly).text).toBe(proseOnly);
    const claimInCode = [
      "例です。",
      "```python",
      "# DB が自動的にエスケープする、という説明は誤り",
      "cursor = conn.execute(\"SELECT ?\", (name,))",
      "```",
    ].join("\n");
    expect(applyOriginCodePatternGate(claimInCode).text).toBe(claimInCode);
  });

  it("is idempotent (note appended once)", () => {
    const answer = [
      "ドライバが自動的にエスケープします。",
      "```python",
      "def f(conn):",
      "    try:",
      "        cursor = conn.execute(\"SELECT 1\")",
      "        return cursor.fetchall()",
      "    finally:",
      "        cursor.close()",
      "```",
    ].join("\n");
    const once = applyOriginCodePatternGate(answer);
    const twice = applyOriginCodePatternGate(once.text);
    expect(twice.text).toBe(once.text);
    expect(twice.repaired).toEqual([]);
    expect(once.remaining).toContain("claim-parameterization-as-escape");
    expect(once.remaining).toContain("code-finally-close-unbound-risk");
  });
});

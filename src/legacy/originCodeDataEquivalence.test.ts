import { describe, expect, it } from "vitest";
import {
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

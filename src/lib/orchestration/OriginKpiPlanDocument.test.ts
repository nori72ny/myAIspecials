import { describe, expect, it } from "vitest";
import { buildKpiPlanDocument } from "./OriginKpiPlanDocument.js";
import { KPI_PLAN_DOCUMENT_FIXTURES } from "./OriginKpiPlanDocument.fixtures.js";
import { extractNumericTokens } from "../../artifacts/proposalDeckSelfCheckV1.js";

// The fixtures' expected figures were computed by hand (arithmetic is
// shown in the fixtures file), so these tests pin the builder to
// independent values. The hard rules under test, per the canon:
// arithmetic diff zero, zero fabrication, every placeholder labelled.

// Method constants that may appear as literals inside formula cells
// (premise-table canon: a formula may contain constants that are not
// figures of the plan — the percent conversion 100, the stall
// multiplier 1.5, the sensitivity delta 0.1, and the coverage display
// precision of 2 decimal places).
const METHOD_CONSTANTS = new Set([0.1, 1.5, 2, 100]);

function recordByName(
  doc: ReturnType<typeof buildKpiPlanDocument> & object,
  name: string,
) {
  if (!("document" in doc)) return undefined;
  return doc.document.premises.find((record) => record.name === name);
}

describe("buildKpiPlanDocument — fixtures", () => {
  for (const fixture of KPI_PLAN_DOCUMENT_FIXTURES) {
    it(`${fixture.id}: ${fixture.title}`, () => {
      const result = buildKpiPlanDocument(fixture.input);
      if (fixture.expectation === "not-created") {
        expect(result.ok).toBe(false);
        if (result.ok === false) expect(result.reason).toBe(fixture.expectedReason);
        return;
      }
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const doc = result.document;

      // Document shape: every required part of the plan is present.
      expect(doc.kind).toBe("kpi-achievement-plan");
      expect(doc.sections.map((section) => section.id)).toEqual([
        "goal",
        "current",
        "gap",
        "backcast",
        "actions",
        "schedule",
        "risks",
      ]);

      // Hand-computed figures, pinned through the premise records.
      for (const [name, expected] of Object.entries(fixture.expectedFigures)) {
        const record = recordByName(result, name);
        expect(record, `premise record ${name}`).toBeDefined();
        expect(record?.value, `premise ${name}`).toBe(expected);
      }

      // Undetermined honesty: underivable figures are records with a
      // null value and a stated reason — never invented numbers.
      for (const name of fixture.expectedUndetermined) {
        const record = recordByName(result, name);
        expect(record, `premise record ${name}`).toBeDefined();
        expect(record?.kind, `premise ${name} kind`).toBe("undetermined");
        expect(record?.value, `premise ${name} value`).toBeNull();
        expect(record?.source).toContain("未確定");
      }

      // Verification: every builder check passed (diffs are zero by
      // construction of the fixture expectations above).
      expect(doc.checks.every((check) => check.passed)).toBe(true);
      expect(doc.checks.map((check) => check.name)).toEqual([
        "engine-verified",
        "record-gap-identity",
        "assumption-labelling",
        "undetermined-honesty",
      ]);

      // Rendered document: required fragments present, forbidden
      // fragments (fabrication shapes) absent.
      for (const fragment of fixture.mustInclude) {
        expect(doc.markdown, `must include: ${fragment}`).toContain(fragment);
      }
      for (const fragment of fixture.mustNotInclude) {
        expect(doc.markdown, `must not include: ${fragment}`).not.toContain(fragment);
      }
    });
  }
});

describe("buildKpiPlanDocument — numeric grounding", () => {
  for (const fixture of KPI_PLAN_DOCUMENT_FIXTURES) {
    if (fixture.expectation !== "created") continue;
    it(`${fixture.id}: every number in the document is a premise value or a method constant`, () => {
      const result = buildKpiPlanDocument(fixture.input);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const doc = result.document;

      const allowed = new Set<number>(METHOD_CONSTANTS);
      for (const record of doc.premises) {
        if (record.value !== null) {
          allowed.add(record.value);
          allowed.add(Math.abs(record.value));
        }
      }
      // Caller-supplied labels (the document date and the period
      // label) are strings, not figures; remove them before scanning
      // so their digits are not mistaken for computed values.
      const body = doc.markdown
        .replaceAll(fixture.input.date, "")
        .replaceAll(fixture.input.periodLabel, "");
      const tokens = extractNumericTokens(body).map((token) => Number(token));
      expect(tokens.length).toBeGreaterThan(0);
      for (const token of tokens) {
        expect(allowed.has(token), `ungrounded number ${token} in ${fixture.id}`).toBe(true);
      }
    });
  }
});

describe("buildKpiPlanDocument — assumption labelling", () => {
  it("labels the provisional grade weights as 仮置き（仮定）at the point of use and in the assumptions list", () => {
    const fixture = KPI_PLAN_DOCUMENT_FIXTURES[0];
    const result = buildKpiPlanDocument(fixture.input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = result.document;
    for (const grade of ["A", "B", "C"] as const) {
      const record = recordByName(result, `確度換算率（${grade}）`);
      expect(record?.kind).toBe("assumption");
      expect(record?.source).toContain("仮置き");
    }
    expect(doc.assumptions.some((line) => line.includes("確度換算率は暫定値（仮置き）"))).toBe(true);
    // The premise table itself carries the label in the 種別 column.
    expect(doc.markdown).toContain("仮置き（仮定）");
  });

  it("treats caller-supplied grade weights as input facts, not assumptions", () => {
    const fixture = KPI_PLAN_DOCUMENT_FIXTURES[0];
    const result = buildKpiPlanDocument({
      ...fixture.input,
      sales: { ...fixture.input.sales, gradeWeights: { A: 0.8, B: 0.5, C: 0.3 } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = recordByName(result, "確度換算率（A）");
    expect(record?.kind).toBe("input");
    expect(record?.value).toBe(0.8);
    expect(result.document.assumptions.some((line) => line.includes("確度換算率は暫定値"))).toBe(false);
  });

  it("names actions whose owner or deadline is missing as 未確定 instead of inventing them", () => {
    const fixture = KPI_PLAN_DOCUMENT_FIXTURES[0];
    const result = buildKpiPlanDocument(fixture.input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = result.document;
    expect(doc.assumptions).toContain("施策「W社の確度付け」の担当は未確定です。");
    const actions = doc.sections.find((section) => section.id === "actions");
    const bullet = actions?.bullets.find((b) => b.lead === "W社の確度付け");
    expect(bullet?.detail).toContain("担当：未確定");
    expect(bullet?.detail).toContain("期限：来週中");
  });
});

describe("buildKpiPlanDocument — fail-closed behaviour", () => {
  it("refuses an invalid deal amount with the engine's reason code", () => {
    const result = buildKpiPlanDocument({
      periodLabel: "今期",
      date: "2026-11-30",
      sales: {
        targetRevenueYen: 10_000_000,
        deals: [{ id: "x", amountYen: -1 }],
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.reason).toBe("INVALID_DEAL_AMOUNT");
  });

  it("builds an honest document for a target with no deals at all", () => {
    const result = buildKpiPlanDocument({
      periodLabel: "来期",
      date: "2026-11-30",
      sales: { targetRevenueYen: 10_000_000, achievedRevenueYen: 3_000_000, deals: [] },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = result.document;
    // Gap is the full remainder; the backcast cannot fix an order
    // count without an average deal size, so it stays undetermined.
    expect(recordByName(result, "ギャップ")?.value).toBe(7_000_000);
    expect(recordByName(result, "必要追加受注数")?.kind).toBe("undetermined");
    expect(doc.markdown).toContain("施策は未提供です");
  });
});

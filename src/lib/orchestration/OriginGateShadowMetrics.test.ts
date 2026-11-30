/**
 * ゲート shadow 集計ハーネス（2026-11-30）。
 *
 * 4ゲート（チャット数値監査／前提表レコード／デッキ数値照合／デッキ
 * 仕上げ）の shadow 検出を、真値つき固定ケースで測り、検出率・誤検出
 * 率をゲート別に集計する。物差し（合格条件）は結果を見る前に
 * `~/workspace/origin-fix/GATE_SHADOW_METRICS_DESIGN_2026-11-30.md`
 * §3（G3 の minor の扱いは §3.5 追補）で固定済み：
 *   - 誤検出ゼロ（陰性ケースで違反0件）
 *   - 検出率100%（宣言範囲の植え付け欠陥は全件検出）
 *   - 被覆条件（全コードに陽性最低1件、陰性最低5件）を満たさない
 *     ゲートは「測定不能」で、合格とは言わない。
 * 集計結果は origin-fix へ JSON／MD で書き出す（書き出し失敗は測定
 * 自体の失敗にしない）。enforce 切替はオーナー承認事項で範囲外。
 */
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  auditOriginBusinessPlanningAnswer,
  type OriginBusinessPlanningAuditViolationCode,
} from "./OriginBusinessPlanningAudit.js";
import {
  resolveOriginBusinessPlanning,
  type OriginBusinessPlanningProfile,
} from "./OriginBusinessPlanning.js";
import { ORIGIN_BUSINESS_PLANNING_MEASURED_ANSWERS } from "./OriginBusinessPlanningAudit.fixtures.js";
import {
  checkOriginPremiseRecords,
  type OriginPremiseRecordsViolationCode,
} from "./OriginBusinessPlanningPremiseRecords.js";
import {
  checkProposalDeckNumericGrounding,
  type ProposalDeckNumericGroundingViolationCode,
} from "../../artifacts/proposalDeckNumericGroundingV1.js";
import { checkProposalDeckFinishGate } from "../../artifacts/proposalDeckFinishGateV1.js";
import { REMEASUREMENT_DECK_DRAFTS } from "../../artifacts/proposalDeckNumericGroundingV1.fixtures.js";
import { DOCUMENT_INSPECTION_FIXTURE_CASES } from "../../artifacts/documentInspectionFixturesV1.js";
import {
  GATE1_CASES,
  GATE2_CASES,
  GATE3_CASES,
  GATE3_SAMPLE_IDS,
  GATE4_CASES,
} from "./OriginGateShadowMetrics.fixtures.js";

/** G1 の過去期限チェック用の固定日時（実行日に依らず再現可能にする）。 */
const GATE1_NOW = new Date("2026-11-30T00:00:00+09:00");
/** G3 の基準日（再測定コーパス自身の基準日）。 */
const GATE3_REFERENCE_DATE = new Date("2026-11-25T00:00:00+09:00");

interface GateStats {
  gate: string;
  declaredCodes: readonly string[];
  coveredCodes: readonly string[];
  uncoveredCodes: readonly string[];
  positiveCases: number;
  expectedDefects: number;
  detectedDefects: number;
  detectionRate: number | null;
  missed: { caseId: string; code: string }[];
  negativeCases: number;
  falsePositiveCases: number;
  falsePositiveRate: number | null;
  falsePositiveDetails: { caseId: string; codes: string[] }[];
  overDetections: { caseId: string; codes: string[] }[];
  verdict: "合格" | "不合格" | "測定不能";
}

function verdictOf(input: {
  uncoveredCodes: readonly string[];
  negativeCases: number;
  missed: readonly unknown[];
  falsePositiveCases: number;
}): GateStats["verdict"] {
  if (input.uncoveredCodes.length > 0 || input.negativeCases < 5) return "測定不能";
  if (input.missed.length > 0 || input.falsePositiveCases > 0) return "不合格";
  return "合格";
}

// ---------------------------------------------------------------------------
// G1
// ---------------------------------------------------------------------------

const GATE1_DECLARED: readonly OriginBusinessPlanningAuditViolationCode[] = [
  "FORMULA_RESULT_MISMATCH",
  "TOTAL_SUM_MISMATCH",
  "BREAKDOWN_SUM_MISMATCH",
  "FUNNEL_RATE_MISMATCH",
  "POPULATION_SHARE_MISMATCH",
  "MIXED_CURRENCY",
  "DEADLINE_PAST",
  "REQUIRED_PART_MISSING",
  "ASSUMPTION_LABELLING_MISSING",
  "OWNER_MISSING",
  "DEADLINE_MISSING",
  "PREMISE_FORMULA_MISMATCH",
  "PREMISE_INPUT_FACT_MISMATCH",
  "PREMISE_ESTIMATE_GOAL_MISMATCH",
  "MONOTONICITY_MISMATCH",
];

function runGate1(): GateStats {
  let expectedDefects = 0;
  let detectedDefects = 0;
  const missed: GateStats["missed"] = [];
  const overDetections: GateStats["overDetections"] = [];
  const falsePositiveDetails: GateStats["falsePositiveDetails"] = [];
  const covered = new Set<string>();
  let positiveCases = 0;
  let negativeCases = 0;

  for (const testCase of GATE1_CASES) {
    let profile: OriginBusinessPlanningProfile;
    let answerText: string;
    let requestText = testCase.requestText;
    if (testCase.measured) {
      const fixture = ORIGIN_BUSINESS_PLANNING_MEASURED_ANSWERS.find(
        (entry) => entry.round === testCase.measured!.round && entry.id === testCase.measured!.id,
      );
      if (!fixture) throw new Error(`measured fixture ${testCase.id} missing`);
      const resolved = resolveOriginBusinessPlanning(fixture.prompt);
      if (!resolved) throw new Error(`profile for ${testCase.id} not resolved`);
      profile = resolved;
      answerText = fixture.answerText;
      if (testCase.measured.round === "round5") requestText = fixture.prompt;
    } else {
      profile = { kind: testCase.syntheticKind!, figures: {}, backcast: null };
      answerText = testCase.answerText!;
    }
    const result = auditOriginBusinessPlanningAnswer(profile, answerText, {
      now: GATE1_NOW,
      requestText,
    });
    const codes = result.violations.map((violation) => violation.code as string);
    if (testCase.kind === "positive") {
      positiveCases += 1;
      for (const code of testCase.expectedCodes) covered.add(code);
      expectedDefects += testCase.expectedCodes.length;
      for (const code of testCase.expectedCodes) {
        if (codes.includes(code)) detectedDefects += 1;
        else missed.push({ caseId: testCase.id, code });
      }
      const extra = codes.filter((code) => !testCase.expectedCodes.includes(code));
      if (extra.length > 0) overDetections.push({ caseId: testCase.id, codes: [...new Set(extra)] });
    } else {
      negativeCases += 1;
      if (codes.length > 0) falsePositiveDetails.push({ caseId: testCase.id, codes });
    }
  }
  const uncoveredCodes = GATE1_DECLARED.filter((code) => !covered.has(code));
  return {
    gate: "G1 チャット数値監査",
    declaredCodes: GATE1_DECLARED,
    coveredCodes: [...covered],
    uncoveredCodes,
    positiveCases,
    expectedDefects,
    detectedDefects,
    detectionRate: expectedDefects === 0 ? null : detectedDefects / expectedDefects,
    missed,
    negativeCases,
    falsePositiveCases: falsePositiveDetails.length,
    falsePositiveRate: negativeCases === 0 ? null : falsePositiveDetails.length / negativeCases,
    falsePositiveDetails,
    overDetections,
    verdict: verdictOf({
      uncoveredCodes,
      negativeCases,
      missed,
      falsePositiveCases: falsePositiveDetails.length,
    }),
  };
}

// ---------------------------------------------------------------------------
// G2
// ---------------------------------------------------------------------------

const GATE2_DECLARED: readonly OriginPremiseRecordsViolationCode[] = [
  "RECORD_FORMULA_MISMATCH",
  "RECORD_INPUT_FACT_MISMATCH",
  "RECORD_ESTIMATE_GOAL_MISMATCH",
  "RECORD_UNIT_PERIOD_MISMATCH",
];

function runGate2(): GateStats {
  let expectedDefects = 0;
  let detectedDefects = 0;
  const missed: GateStats["missed"] = [];
  const overDetections: GateStats["overDetections"] = [];
  const falsePositiveDetails: GateStats["falsePositiveDetails"] = [];
  const covered = new Set<string>();
  let positiveCases = 0;
  let negativeCases = 0;

  for (const testCase of GATE2_CASES) {
    const result = checkOriginPremiseRecords({
      answerText: testCase.answerText,
      sourceTexts: testCase.sourceTexts,
    });
    const codes = result.violations.map((violation) => violation.code as string);
    if (testCase.kind === "positive") {
      positiveCases += 1;
      for (const code of testCase.expectedCodes) covered.add(code);
      expectedDefects += testCase.expectedCodes.length;
      for (const code of testCase.expectedCodes) {
        if (codes.includes(code)) detectedDefects += 1;
        else missed.push({ caseId: testCase.id, code });
      }
      const extra = codes.filter((code) => !testCase.expectedCodes.includes(code));
      if (extra.length > 0) overDetections.push({ caseId: testCase.id, codes: [...new Set(extra)] });
    } else {
      negativeCases += 1;
      if (codes.length > 0) falsePositiveDetails.push({ caseId: testCase.id, codes });
    }
  }
  const uncoveredCodes = GATE2_DECLARED.filter((code) => !covered.has(code));
  return {
    gate: "G2 前提表レコード",
    declaredCodes: GATE2_DECLARED,
    coveredCodes: [...covered],
    uncoveredCodes,
    positiveCases,
    expectedDefects,
    detectedDefects,
    detectionRate: expectedDefects === 0 ? null : detectedDefects / expectedDefects,
    missed,
    negativeCases,
    falsePositiveCases: falsePositiveDetails.length,
    falsePositiveRate: negativeCases === 0 ? null : falsePositiveDetails.length / negativeCases,
    falsePositiveDetails,
    overDetections,
    verdict: verdictOf({
      uncoveredCodes,
      negativeCases,
      missed,
      falsePositiveCases: falsePositiveDetails.length,
    }),
  };
}

// ---------------------------------------------------------------------------
// G3（major が主指標、minor は参考指標。設計書 §3.5 追補）
// ---------------------------------------------------------------------------

const GATE3_MAJOR: readonly ProposalDeckNumericGroundingViolationCode[] = [
  "NUMERIC_FORMULA_MISMATCH",
  "NUMERIC_NOT_GROUNDED",
];
const GATE3_DECLARED: readonly string[] = [...GATE3_MAJOR, "SOURCE_NUMERIC_MISSING"];

function segmentsOf(text: string) {
  return text.split("\n").map((line, index) => ({ path: `draft[${index}]`, text: line }));
}

function runGate3(): GateStats & {
  strictNegativeCases: number;
  strictFalsePositiveCases: number;
  minorExpected: number;
  minorDetected: number;
} {
  let expectedDefects = 0;
  let detectedDefects = 0;
  let minorExpected = 0;
  let minorDetected = 0;
  const missed: GateStats["missed"] = [];
  const overDetections: GateStats["overDetections"] = [];
  const covered = new Set<string>();
  let positiveCases = 0;

  // 陰性は2層：strict（全違反ゼロ）と major（major のみゼロ）。
  let strictNegativeCases = 0;
  let strictFalsePositiveCases = 0;
  const majorFalsePositiveDetails: GateStats["falsePositiveDetails"] = [];

  const checkNegative = (
    caseId: string,
    violations: readonly { code: string }[],
    strictness: "zero" | "zero-major",
  ) => {
    const majorCodes = violations.filter((v) => GATE3_MAJOR.includes(v.code as never)).map((v) => v.code);
    if (majorCodes.length > 0) majorFalsePositiveDetails.push({ caseId, codes: majorCodes });
    if (strictness === "zero") {
      strictNegativeCases += 1;
      if (violations.length > 0) strictFalsePositiveCases += 1;
    }
  };

  for (const testCase of GATE3_CASES) {
    let violations: readonly { code: string }[];
    if (testCase.fixture === "draft") {
      const fixture = DOCUMENT_INSPECTION_FIXTURE_CASES.find((entry) => entry.id === testCase.fixtureId);
      if (!fixture) throw new Error(`DG-0 fixture ${testCase.id} missing`);
      violations = checkProposalDeckNumericGrounding({
        deckSegments: segmentsOf(REMEASUREMENT_DECK_DRAFTS[testCase.fixtureId!]),
        sourceTexts: [fixture.requestText, fixture.materialsText],
        referenceDate: GATE3_REFERENCE_DATE,
      });
    } else {
      violations = checkProposalDeckNumericGrounding({
        deckSegments: segmentsOf(testCase.deckText!),
        sourceTexts: testCase.sourceTexts ?? [],
        referenceDate: GATE3_REFERENCE_DATE,
      });
    }
    const codes = violations.map((violation) => violation.code);
    if (testCase.kind === "positive") {
      positiveCases += 1;
      for (const code of testCase.expectedMajorCodes) covered.add(code);
      for (const code of testCase.expectedMinorCodes) covered.add(code);
      expectedDefects += testCase.expectedMajorCodes.length;
      for (const code of testCase.expectedMajorCodes) {
        if (codes.includes(code)) detectedDefects += 1;
        else missed.push({ caseId: testCase.id, code });
      }
      minorExpected += testCase.expectedMinorCodes.length;
      for (const code of testCase.expectedMinorCodes) {
        if (codes.includes(code)) minorDetected += 1;
        else missed.push({ caseId: testCase.id, code });
      }
      const expectedAll = [...testCase.expectedMajorCodes, ...testCase.expectedMinorCodes];
      const extra = codes.filter((code) => !expectedAll.includes(code));
      if (extra.length > 0) overDetections.push({ caseId: testCase.id, codes: [...new Set(extra)] });
    } else {
      checkNegative(testCase.id, violations, testCase.strictness ?? "zero");
    }
  }
  // DG-0 サンプル回答6件（zero-major の陰性）。
  for (const id of GATE3_SAMPLE_IDS) {
    const fixture = DOCUMENT_INSPECTION_FIXTURE_CASES.find((entry) => entry.id === id);
    if (!fixture) throw new Error(`DG-0 sample ${id} missing`);
    const violations = checkProposalDeckNumericGrounding({
      deckSegments: segmentsOf(fixture.sampleAnswer),
      sourceTexts: [fixture.requestText, fixture.materialsText],
      referenceDate: GATE3_REFERENCE_DATE,
    });
    checkNegative(`G3-SAMPLE-${id}`, violations, "zero-major");
  }

  const majorNegativeCases = strictNegativeCases + 1 + GATE3_SAMPLE_IDS.length; // strict + S-3 + samples
  const uncoveredCodes = GATE3_DECLARED.filter((code) => !covered.has(code));
  return {
    gate: "G3 デッキ数値照合",
    declaredCodes: GATE3_DECLARED,
    coveredCodes: [...covered],
    uncoveredCodes,
    positiveCases,
    expectedDefects,
    detectedDefects,
    detectionRate: expectedDefects === 0 ? null : detectedDefects / expectedDefects,
    missed,
    negativeCases: majorNegativeCases,
    falsePositiveCases: majorFalsePositiveDetails.length,
    falsePositiveRate:
      majorNegativeCases === 0 ? null : majorFalsePositiveDetails.length / majorNegativeCases,
    falsePositiveDetails: majorFalsePositiveDetails,
    overDetections,
    verdict: verdictOf({
      uncoveredCodes,
      negativeCases: majorNegativeCases,
      missed,
      falsePositiveCases: majorFalsePositiveDetails.length,
    }),
    strictNegativeCases,
    strictFalsePositiveCases,
    minorExpected,
    minorDetected,
  };
}

// ---------------------------------------------------------------------------
// G4
// ---------------------------------------------------------------------------

const GATE4_DECLARED: readonly string[] = [
  "TEMPLATE_TEXT_REMAINING",
  "GRAMMAR_POLITENESS_DUPLICATION",
  "SCHEDULE_COUNT_MISMATCH",
  "PRODUCT_RESULT_MISMATCH",
  "ASSUMPTION_NOT_LABELED",
];

function runGate4(): GateStats {
  let expectedDefects = 0;
  let detectedDefects = 0;
  const missed: GateStats["missed"] = [];
  const overDetections: GateStats["overDetections"] = [];
  const falsePositiveDetails: GateStats["falsePositiveDetails"] = [];
  const covered = new Set<string>();
  let positiveCases = 0;
  let negativeCases = 0;

  for (const testCase of GATE4_CASES) {
    const violations = checkProposalDeckFinishGate({ deckSegments: testCase.segments });
    const codes = violations.map((violation) => violation.code as string);
    if (testCase.kind === "positive") {
      positiveCases += 1;
      for (const code of testCase.expectedCodes) covered.add(code);
      expectedDefects += testCase.expectedCodes.length;
      for (const code of testCase.expectedCodes) {
        if (codes.includes(code)) detectedDefects += 1;
        else missed.push({ caseId: testCase.id, code });
      }
      const extra = codes.filter((code) => !testCase.expectedCodes.includes(code));
      if (extra.length > 0) overDetections.push({ caseId: testCase.id, codes: [...new Set(extra)] });
    } else {
      negativeCases += 1;
      if (codes.length > 0) falsePositiveDetails.push({ caseId: testCase.id, codes });
    }
  }
  const uncoveredCodes = GATE4_DECLARED.filter((code) => !covered.has(code));
  return {
    gate: "G4 デッキ仕上げ",
    declaredCodes: GATE4_DECLARED,
    coveredCodes: [...covered],
    uncoveredCodes,
    positiveCases,
    expectedDefects,
    detectedDefects,
    detectionRate: expectedDefects === 0 ? null : detectedDefects / expectedDefects,
    missed,
    negativeCases,
    falsePositiveCases: falsePositiveDetails.length,
    falsePositiveRate: negativeCases === 0 ? null : falsePositiveDetails.length / negativeCases,
    falsePositiveDetails,
    overDetections,
    verdict: verdictOf({
      uncoveredCodes,
      negativeCases,
      missed,
      falsePositiveCases: falsePositiveDetails.length,
    }),
  };
}

// ---------------------------------------------------------------------------
// 集計と報告
// ---------------------------------------------------------------------------

let cached: { g1: GateStats; g2: GateStats; g3: ReturnType<typeof runGate3>; g4: GateStats } | null =
  null;

function computeAll() {
  if (cached) return cached;
  const g1 = runGate1();
  const g2 = runGate2();
  const g3 = runGate3();
  const g4 = runGate4();
  cached = { g1, g2, g3, g4 };

  const payload = {
    measuredAt: "2026-11-30",
    base: "main eefb5894",
    yardstick:
      "~/workspace/origin-fix/GATE_SHADOW_METRICS_DESIGN_2026-11-30.md §3 (G3 minor は §3.5)",
    gates: [g1, g2, g3, g4],
  };
  try {
    // 結果の置き場所はリポジトリの外（~/workspace/origin-fix）。候補を
    // 順に試し、実在するディレクトリへ書く（CI 等で存在しなければ
    // 書き出しだけを諦め、集計と判定はコンソールと assert で残る）。
    let urlCandidate = "";
    try {
      urlCandidate = fileURLToPath(new URL("../../../../origin-fix/", import.meta.url));
    } catch {
      urlCandidate = "";
    }
    const candidates = [urlCandidate, `${process.cwd()}/../origin-fix/`].filter(Boolean);
    const dir = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
    writeFileSync(
      `${dir}GATE_SHADOW_METRICS_RESULT_2026-11-30.json`,
      JSON.stringify(payload, null, 2),
      "utf8",
    );
    const pct = (rate: number | null) => (rate === null ? "—" : `${(rate * 100).toFixed(1)}%`);
    const lines = [
      "# ゲート shadow 集計結果（2026-11-30、基点 main eefb5894）",
      "",
      "| ゲート | 判定 | 検出率 | 誤検出率 | 陽性/期待欠陥 | 陰性/FP |",
      "|---|---|---|---|---|---|",
      ...[g1, g2, g3, g4].map(
        (g) =>
          `| ${g.gate} | ${g.verdict} | ${pct(g.detectionRate)} | ${pct(g.falsePositiveRate)} | ${g.positiveCases}件/${g.expectedDefects}件 | ${g.negativeCases}件/${g.falsePositiveCases}件 |`,
      ),
      "",
      `G3 参考：minor（SOURCE_NUMERIC_MISSING）検出 ${g3.minorDetected}/${g3.minorExpected}、strict 陰性 ${g3.strictNegativeCases}件中 FP ${g3.strictFalsePositiveCases}件。`,
      "",
    ];
    for (const g of [g1, g2, g3, g4]) {
      lines.push(`## ${g.gate}：${g.verdict}`);
      lines.push(`- 未被覆コード：${g.uncoveredCodes.length ? g.uncoveredCodes.join(", ") : "なし"}`);
      lines.push(
        `- 落とした欠陥：${g.missed.length ? g.missed.map((m) => `${m.caseId}:${m.code}`).join(", ") : "なし"}`,
      );
      lines.push(
        `- 誤検出ケース：${g.falsePositiveDetails.length ? g.falsePositiveDetails.map((f) => `${f.caseId}(${f.codes.join("/")})`).join(", ") : "なし"}`,
      );
      lines.push(
        `- 過剰検出（参考）：${g.overDetections.length ? g.overDetections.map((o) => `${o.caseId}(${o.codes.join("/")})`).join(", ") : "なし"}`,
      );
      lines.push("");
    }
    writeFileSync(`${dir}GATE_SHADOW_METRICS_RESULT_2026-11-30.md`, lines.join("\n"), "utf8");
  } catch {
    // 結果ファイルの書き出しは測定の付随物。失敗しても集計は続ける。
  }
  return cached;
}

describe("gate shadow metrics (yardstick fixed 2026-11-30 before measurement)", () => {
  it("G1 チャット数値監査：誤検出ゼロ・検出率100%・被覆充足", () => {
    const g = computeAll().g1;
    expect(g.uncoveredCodes, JSON.stringify(g)).toEqual([]);
    expect(g.missed, JSON.stringify(g.missed)).toEqual([]);
    expect(g.falsePositiveDetails, JSON.stringify(g.falsePositiveDetails)).toEqual([]);
    expect(g.verdict).toBe("合格");
  });

  it("G2 前提表レコード：誤検出ゼロ・検出率100%・被覆充足", () => {
    const g = computeAll().g2;
    expect(g.uncoveredCodes, JSON.stringify(g)).toEqual([]);
    expect(g.missed, JSON.stringify(g.missed)).toEqual([]);
    expect(g.falsePositiveDetails, JSON.stringify(g.falsePositiveDetails)).toEqual([]);
    expect(g.verdict).toBe("合格");
  });

  it("G3 デッキ数値照合：major 誤検出ゼロ・検出率100%・被覆充足", () => {
    const g = computeAll().g3;
    expect(g.uncoveredCodes, JSON.stringify(g)).toEqual([]);
    expect(g.missed, JSON.stringify(g.missed)).toEqual([]);
    expect(g.falsePositiveDetails, JSON.stringify(g.falsePositiveDetails)).toEqual([]);
    expect(g.verdict).toBe("合格");
  });

  it("G4 デッキ仕上げ：誤検出ゼロ・検出率100%・被覆充足", () => {
    const g = computeAll().g4;
    expect(g.uncoveredCodes, JSON.stringify(g)).toEqual([]);
    expect(g.missed, JSON.stringify(g.missed)).toEqual([]);
    expect(g.falsePositiveDetails, JSON.stringify(g.falsePositiveDetails)).toEqual([]);
    expect(g.verdict).toBe("合格");
  });
});

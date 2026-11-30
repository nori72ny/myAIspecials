import {
  computeSalesKpiTree,
  detectStalledDeals,
  SALES_GRADE_WEIGHTS_PROVISIONAL,
  type SalesKpiReason,
  type SalesKpiInput,
  type SalesKpiTree,
} from "./OriginSalesKpi.js";
import type { OriginPremiseRecord } from "./OriginBusinessPlanningPremiseRecords.js";

// KPI achievement plan document type (Phase C of the analysis/proposal
// strengthening, ANALYSIS_PROPOSAL_STRENGTHENING_2026-11-30 §1.5).
//
// Until now the KPI plan existed only as a chat answer shape: the
// campaign-plan / sales-analysis kinds of OriginBusinessPlanning carry
// the content in prose, computed by the model under instruction. This
// module is the DOCUMENT type: a deterministic builder that turns a
// structured sales input into a plan document — 目標 / 現状 / ギャップ /
// 必要行動量（逆算） / 施策 / 期限 / リスクと代替案 — whose every figure
// comes from the sales KPI engine (OriginSalesKpi) and from nowhere
// else.
//
// Discipline (the same as the engine and the premise-table canon):
//  - The builder computes nothing itself. Every number in the document
//    is a premise record first; sections and the Markdown rendering
//    only ever format record values. New arithmetic in the document
//    layer is a defect, not a feature.
//  - Premise records reuse the premise-table shape
//    (OriginPremiseRecord: 指標 / 値 / 単位 / 対象期間 / 種別 / 根拠）
//    with kinds 入力事実 (input) / 目標 (goal) / 計算結果 (formula) /
//    仮置き（仮定） (assumption) / 未確定 (undetermined). A figure the
//    engine could not derive is an undetermined record naming what is
//    missing — never a plausible-looking invention.
//  - Provisional placeholders (the grade weights, the 45-day stall
//    fallback) are assumption records, labelled 仮置き（仮定）at the
//    point of use and repeated in the document's assumptions list.
//  - Fail-closed: when the engine refuses (reason code) or its own
//    self-verification diffs are not exactly zero, no document is
//    built. The builder re-verifies the record set (gap identity,
//    assumption labelling, undetermined honesty) and refuses on any
//    failure.
//  - Pure functions only: no I/O, no clock (the date is an input), no
//    randomness, no model call. Cost $0, nothing retained.
//
// Connection status: this builder is NOT yet wired to the chat routers
// or the artifact API. Its Markdown output is shaped to be handed to
// artifactGeneratorV12 as an ArtifactRequest content (markdown / docx)
// once the 統括 wires a route; the ProposalDeck (PPTX) pipeline is a
// different document family and is deliberately not reused here.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface KpiPlanAction {
  title: string;
  detail?: string;
  /** 担当 (a role name is enough). Absent = 未確定, never invented. */
  owner?: string;
  /** 期限 as supplied (calendar date or relative). Absent = 未確定. */
  deadline?: string;
  /** Deal this action targets, when it is about one pipeline deal. */
  relatedDealId?: string;
}

export interface KpiPlanRisk {
  /** The condition that breaks a premise. */
  condition: string;
  impact: string;
  /** The switch when the premise breaks. */
  alternative: string;
}

export interface KpiPlanDocumentInput {
  title?: string;
  /** 対象期間 label, carried into every premise record's period cell. */
  periodLabel: string;
  /** Document date as supplied by the caller (the builder has no clock). */
  date: string;
  presenter?: string;
  sales: SalesKpiInput;
  actions?: readonly KpiPlanAction[];
  risks?: readonly KpiPlanRisk[];
}

export type KpiPlanDocumentSectionId =
  | "goal"
  | "current"
  | "gap"
  | "backcast"
  | "actions"
  | "schedule"
  | "risks";

export interface KpiPlanDocumentBullet {
  lead: string;
  detail: string;
}

export interface KpiPlanDocumentSection {
  id: KpiPlanDocumentSectionId;
  /** Topic label （題目）, not a claim. */
  topic: string;
  /** The section headline as a conclusion sentence, deck-canon style. */
  message: string;
  bullets: readonly KpiPlanDocumentBullet[];
}

export interface KpiPlanDocumentCheck {
  name:
    | "engine-verified"
    | "record-gap-identity"
    | "assumption-labelling"
    | "undetermined-honesty";
  passed: boolean;
  detail: string;
}

export interface KpiPlanDocument {
  kind: "kpi-achievement-plan";
  title: string;
  subtitle: string;
  periodLabel: string;
  date: string;
  presenter?: string;
  /** One-paragraph headline verdict, built only from record values. */
  verdict: string;
  premises: readonly OriginPremiseRecord[];
  sections: readonly KpiPlanDocumentSection[];
  /** Every placeholder / provisional premise, stated in plain words. */
  assumptions: readonly string[];
  checks: readonly KpiPlanDocumentCheck[];
  /** The document rendered as Markdown (artifact-generator ready). */
  markdown: string;
}

export type KpiPlanDocumentBuild =
  | { ok: true; document: KpiPlanDocument }
  | {
      ok: false;
      reason: SalesKpiReason | "ENGINE_UNVERIFIED" | "DOCUMENT_VERIFICATION_FAILED";
      failedChecks?: readonly string[];
    };

// ---------------------------------------------------------------------------
// Formatting — display only. Values arrive from the engine or the
// premise records; nothing here derives a new figure. (Coverage is the
// single display rounding: the record stores the value rounded to two
// decimals and its formula cell says so, so the printed figure and the
// record can never drift apart.)
// ---------------------------------------------------------------------------

function formatYen(value: number): string {
  return `${value.toLocaleString("ja-JP")}円`;
}

function formatCount(value: number): string {
  return `${value.toLocaleString("ja-JP")}件`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const PREMISE_KIND_LABEL: Record<OriginPremiseRecord["kind"], string> = {
  input: "入力事実",
  goal: "目標",
  formula: "計算結果",
  estimate: "見積り",
  assumption: "仮置き（仮定）",
  undetermined: "未確定",
  other: "その他",
};

// ---------------------------------------------------------------------------
// Premise records
// ---------------------------------------------------------------------------

interface RecordDraft {
  name: string;
  value: number | null;
  unit: string;
  dimension: OriginPremiseRecord["dimension"];
  kind: OriginPremiseRecord["kind"];
  formula?: string;
  source?: string;
  /** For an undetermined record: what is missing, in plain words. */
  missing?: string;
}

function buildPremiseRecords(
  input: KpiPlanDocumentInput,
  tree: SalesKpiTree,
  stallThresholdDays: number,
  stallThresholdIsFallback: boolean,
  stalledCount: number,
): OriginPremiseRecord[] {
  const period = input.periodLabel;
  const drafts: RecordDraft[] = [];
  const push = (draft: RecordDraft) => drafts.push(draft);
  const undetermined = (
    name: string,
    unit: string,
    dimension: OriginPremiseRecord["dimension"],
    missing: string,
  ) => push({ name, value: null, unit, dimension, kind: "undetermined", missing });

  push({
    name: "売上目標",
    value: tree.targetRevenueYen,
    unit: "円",
    dimension: "yen",
    kind: "goal",
    source: "依頼で指定",
  });

  if (tree.achievedRevenueYen !== null) {
    push({
      name: "売上実績",
      value: tree.achievedRevenueYen,
      unit: "円",
      dimension: "yen",
      kind: "input",
      source: "依頼で指定",
    });
  } else {
    undetermined("売上実績", "円", "yen", "対象期間の実績金額が未提供です");
  }

  if (tree.achievementRatePercent !== null) {
    push({
      name: "達成率",
      value: tree.achievementRatePercent,
      unit: "%",
      dimension: "ratio",
      kind: "formula",
      formula: "売上実績 ÷ 売上目標 × 100",
    });
  } else {
    undetermined("達成率", "%", "ratio", "売上実績が未提供です");
  }

  push({
    name: "案件数",
    value: tree.dealCount,
    unit: "件",
    dimension: "count",
    kind: "formula",
    formula: "案件明細の件数",
  });
  push({
    name: "パイプライン金額",
    value: tree.pipelineRawYen,
    unit: "円",
    dimension: "yen",
    kind: "formula",
    formula: "案件金額の合計",
  });
  push({
    name: "パイプライン金額（確度加重）",
    value: tree.pipelineWeightedYen,
    unit: "円",
    dimension: "yen",
    kind: "formula",
    formula: "案件金額 × 確度の合計（確度は案件ごとの確率・確度換算率・段階率）",
  });
  push({
    name: "確度の根拠がない案件数",
    value: tree.unweightedDealCount,
    unit: "件",
    dimension: "count",
    kind: "formula",
    formula: "確率・確度・段階の根拠がない案件の件数",
  });

  if (tree.gapYen !== null) {
    push({
      name: "ギャップ",
      value: tree.gapYen,
      unit: "円",
      dimension: "yen",
      kind: "formula",
      formula: "売上目標 − 売上実績 − パイプライン金額（確度加重）",
    });
  } else {
    undetermined("ギャップ", "円", "yen", "売上実績が未提供です");
  }

  if (tree.averageDealYen !== null) {
    push({
      name: "平均案件金額",
      value: tree.averageDealYen,
      unit: "円",
      dimension: "yen",
      kind: "formula",
      formula: "パイプライン金額 ÷ 案件数",
    });
  } else {
    undetermined("平均案件金額", "円", "yen", "案件明細が未提供です");
  }

  if (tree.requiredAdditionalOrders !== null) {
    push({
      name: "必要追加受注数",
      value: tree.requiredAdditionalOrders,
      unit: "件",
      dimension: "count",
      kind: "formula",
      formula:
        tree.gapYen !== null && tree.gapYen <= 0
          ? "ギャップが解消済みのため0"
          : "ギャップ ÷ 平均案件金額（切り上げ）",
    });
  } else {
    undetermined(
      "必要追加受注数",
      "件",
      "count",
      tree.achievedRevenueYen === null ? "売上実績が未提供です" : "案件明細が未提供です",
    );
  }

  const winRate = input.sales.winRate;
  if (typeof winRate === "number" && winRate > 0 && winRate <= 1) {
    push({
      name: "成約率",
      value: round1(winRate * 100),
      unit: "%",
      dimension: "ratio",
      kind: "input",
      source: "依頼で指定（受注数 ÷ 商談数）",
    });
  } else {
    undetermined("成約率", "%", "ratio", "成約率（受注数 ÷ 商談数）が未提供です");
  }

  if (tree.requiredAdditionalMeetings !== null) {
    push({
      name: "必要追加商談数",
      value: tree.requiredAdditionalMeetings,
      unit: "件",
      dimension: "count",
      kind: "formula",
      formula:
        tree.requiredAdditionalOrders === 0
          ? "必要追加受注数が0のため0"
          : "必要追加受注数 ÷ 成約率（切り上げ）",
    });
  } else {
    undetermined(
      "必要追加商談数",
      "件",
      "count",
      tree.requiredAdditionalOrders === null ? "必要追加受注数が未確定です" : "成約率が未提供です",
    );
  }

  if (tree.coverageRaw !== null) {
    push({
      name: "カバレッジ（パイプライン金額）",
      value: round2(tree.coverageRaw),
      unit: "倍",
      dimension: "ratio",
      kind: "formula",
      formula: "（売上実績 ＋ パイプライン金額）÷ 売上目標（小数第2位まで表示）",
    });
  } else {
    undetermined("カバレッジ（パイプライン金額）", "倍", "ratio", "売上実績が未提供です");
  }

  if (tree.coverageWeighted !== null) {
    push({
      name: "カバレッジ（確度加重）",
      value: round2(tree.coverageWeighted),
      unit: "倍",
      dimension: "ratio",
      kind: "formula",
      formula: "（売上実績 ＋ パイプライン金額（確度加重））÷ 売上目標（小数第2位まで表示）",
    });
  } else {
    undetermined("カバレッジ（確度加重）", "倍", "ratio", "売上実績が未提供です");
  }

  const cycle = input.sales.averageCycleDays;
  if (typeof cycle === "number" && Number.isFinite(cycle) && cycle > 0) {
    push({
      name: "平均営業サイクル",
      value: cycle,
      unit: "日",
      dimension: "plain",
      kind: "input",
      source: "依頼で指定",
    });
  } else {
    undetermined("平均営業サイクル", "日", "plain", "平均営業サイクルが未提供です");
  }

  if (tree.velocityYenPerDay !== null) {
    push({
      name: "見込み消化速度",
      value: tree.velocityYenPerDay,
      unit: "円/日",
      dimension: "yen",
      kind: "formula",
      formula: "パイプライン金額（確度加重）÷ 平均営業サイクル",
    });
  } else {
    undetermined("見込み消化速度", "円/日", "yen", "平均営業サイクルが未提供です");
  }

  if (stallThresholdIsFallback) {
    push({
      name: "停滞判定の閾値",
      value: stallThresholdDays,
      unit: "日",
      dimension: "plain",
      kind: "assumption",
      source: "平均営業サイクルが未提供のための暫定値（仮置き）",
    });
  } else {
    push({
      name: "停滞判定の閾値",
      value: stallThresholdDays,
      unit: "日",
      dimension: "plain",
      kind: "formula",
      formula: "平均営業サイクル × 1.5",
    });
  }
  push({
    name: "停滞案件数",
    value: stalledCount,
    unit: "件",
    dimension: "count",
    kind: "formula",
    formula: "最終活動からの日数が停滞判定の閾値を超えた案件の件数",
  });

  // Grade weights: caller-supplied rates are input facts; the default
  // table is a provisional placeholder and is labelled as such.
  const weights = input.sales.gradeWeights ?? SALES_GRADE_WEIGHTS_PROVISIONAL;
  const weightsKind: OriginPremiseRecord["kind"] = input.sales.gradeWeights ? "input" : "assumption";
  const weightsSource = input.sales.gradeWeights
    ? "依頼で指定"
    : "暫定値（仮置き）。実績が貯まったら較正します";
  for (const grade of ["A", "B", "C"] as const) {
    push({
      name: `確度換算率（${grade}）`,
      value: weights[grade],
      unit: "",
      dimension: "ratio",
      kind: weightsKind,
      source: weightsSource,
    });
  }

  if (tree.gradeSensitivity) {
    const s = tree.gradeSensitivity;
    push({
      name: "パイプライン金額（確度加重）（確度換算率 −0.1）",
      value: s.weightedYenAtMinus,
      unit: "円",
      dimension: "yen",
      kind: "formula",
      formula: "確度換算率を一律0.1下げて再計算",
    });
    push({
      name: "パイプライン金額（確度加重）（確度換算率 ＋0.1）",
      value: s.weightedYenAtPlus,
      unit: "円",
      dimension: "yen",
      kind: "formula",
      formula: "確度換算率を一律0.1上げて再計算",
    });
    if (s.gapYenAtMinus !== null) {
      push({
        name: "ギャップ（確度換算率 −0.1）",
        value: s.gapYenAtMinus,
        unit: "円",
        dimension: "yen",
        kind: "formula",
        formula: "売上目標 − 売上実績 − パイプライン金額（確度加重）（確度換算率 −0.1）",
      });
    }
    if (s.gapYenAtPlus !== null) {
      push({
        name: "ギャップ（確度換算率 ＋0.1）",
        value: s.gapYenAtPlus,
        unit: "円",
        dimension: "yen",
        kind: "formula",
        formula: "売上目標 − 売上実績 − パイプライン金額（確度加重）（確度換算率 ＋0.1）",
      });
    }
  }

  return drafts.map((draft) => ({
    name: draft.name,
    rawValue: draft.value,
    value: draft.value,
    dimension: draft.dimension,
    unit: draft.unit,
    period,
    kind: draft.kind,
    formula: draft.formula ?? "",
    source:
      draft.kind === "undetermined"
        ? `未確定：${draft.missing ?? "根拠が不足しています"}`
        : draft.source ?? "",
  }));
}

// ---------------------------------------------------------------------------
// Sections and verdict — prose assembled from record values only.
// ---------------------------------------------------------------------------

function recordValue(records: readonly OriginPremiseRecord[], name: string): number | null {
  const record = records.find((r) => r.name === name);
  return record ? record.value : null;
}

/** Coverage display, matching the premise table's two-decimal form. */
function formatCoverage(records: readonly OriginPremiseRecord[], name: string): string {
  const value = recordValue(records, name);
  return value === null ? "未確定" : value.toFixed(2);
}

function buildSections(
  input: KpiPlanDocumentInput,
  tree: SalesKpiTree,
  records: readonly OriginPremiseRecord[],
  stalledNames: readonly string[],
  stallThresholdDays: number,
): KpiPlanDocumentSection[] {
  const sections: KpiPlanDocumentSection[] = [];
  const target = tree.targetRevenueYen;

  sections.push({
    id: "goal",
    topic: "目標",
    message: `${input.periodLabel}の売上目標は${formatYen(target)}です。`,
    bullets: [
      { lead: "売上目標", detail: formatYen(target) },
      { lead: "対象期間", detail: input.periodLabel },
    ],
  });

  const currentBullets: KpiPlanDocumentBullet[] = [];
  if (tree.achievedRevenueYen !== null) {
    currentBullets.push({ lead: "売上実績", detail: formatYen(tree.achievedRevenueYen) });
    currentBullets.push({ lead: "達成率", detail: `${tree.achievementRatePercent}%` });
  } else {
    currentBullets.push({ lead: "売上実績", detail: "未確定（実績金額が未提供です）" });
  }
  currentBullets.push({
    lead: "パイプライン",
    detail: `${formatCount(tree.dealCount)}で${formatYen(tree.pipelineRawYen)}、確度加重では${formatYen(tree.pipelineWeightedYen)}です`,
  });
  if (tree.coverageWeighted !== null) {
    currentBullets.push({
      lead: "カバレッジ（確度加重）",
      detail: `${formatCoverage(records, "カバレッジ（確度加重）")}倍です`,
    });
  }
  if (tree.unweightedDealCount > 0) {
    currentBullets.push({
      lead: "確度の根拠がない案件",
      detail: `${formatCount(tree.unweightedDealCount)}あり、確度加重の見込みには含まれていません`,
    });
  }
  sections.push({
    id: "current",
    topic: "現状",
    message:
      tree.achievementRatePercent !== null
        ? `達成率は${tree.achievementRatePercent}%で、確度加重の見込みまで含めたカバレッジは${formatCoverage(records, "カバレッジ（確度加重）")}倍です。`
        : "実績が未提供のため、達成率は未確定です。",
    bullets: currentBullets,
  });

  sections.push({
    id: "gap",
    topic: "ギャップ",
    message:
      tree.gapYen === null
        ? "実績が未提供のため、ギャップは未確定です。"
        : tree.gapYen > 0
          ? `目標まで${formatYen(tree.gapYen)}不足しています。`
          : `確度加重の見込みの時点で、目標を${formatYen(-tree.gapYen)}上回っています。`,
    bullets: [
      {
        lead: "ギャップ",
        detail:
          tree.gapYen === null
            ? "未確定（売上実績が未提供です）"
            : `${formatYen(tree.gapYen)}（売上目標 − 売上実績 − パイプライン金額（確度加重））`,
      },
      ...(tree.gradeSensitivity && tree.gapYen !== null
        ? [
            {
              lead: "確度換算率の感度",
              detail: `換算率が一律0.1下がると${formatYen(tree.gradeSensitivity.gapYenAtMinus ?? 0)}、0.1上がると${formatYen(tree.gradeSensitivity.gapYenAtPlus ?? 0)}になります`,
            },
          ]
        : []),
    ],
  });

  const backcastBullets: KpiPlanDocumentBullet[] = [];
  if (tree.requiredAdditionalOrders !== null) {
    backcastBullets.push({
      lead: "必要追加受注数",
      detail: `${formatCount(tree.requiredAdditionalOrders)}（平均案件金額${formatYen(tree.averageDealYen ?? 0)}で逆算）`,
    });
  } else {
    backcastBullets.push({ lead: "必要追加受注数", detail: "未確定（逆算に必要な数値が不足しています）" });
  }
  if (tree.requiredAdditionalMeetings !== null) {
    backcastBullets.push({
      lead: "必要追加商談数",
      detail: `${formatCount(tree.requiredAdditionalMeetings)}（成約率${recordValue(records, "成約率")}%で逆算）`,
    });
  } else {
    backcastBullets.push({
      lead: "必要追加商談数",
      detail: "未確定（成約率が未提供のため、商談数までは逆算できません）",
    });
  }
  if (tree.velocityYenPerDay !== null) {
    backcastBullets.push({
      lead: "見込み消化速度",
      detail: `1日あたり${formatYen(tree.velocityYenPerDay)}です`,
    });
  }
  sections.push({
    id: "backcast",
    topic: "必要行動量（逆算）",
    message:
      tree.gapYen !== null && tree.gapYen <= 0
        ? "ギャップは解消済みで、追加の受注は不要です。"
        : tree.requiredAdditionalOrders !== null && tree.requiredAdditionalMeetings !== null
          ? `不足分を埋めるには受注があと${formatCount(tree.requiredAdditionalOrders)}、商談が${formatCount(tree.requiredAdditionalMeetings)}必要です。`
          : tree.requiredAdditionalOrders !== null
            ? `不足分を埋めるには受注があと${formatCount(tree.requiredAdditionalOrders)}必要です。商談数は成約率が未提供のため未確定です。`
            : "不足分を埋める行動量は、必要な数値が不足しているため未確定です。",
    bullets: backcastBullets,
  });

  const actions = (input.actions ?? []).filter((action) => action.title.trim() !== "");
  const actionBullets: KpiPlanDocumentBullet[] = actions.map((action) => {
    const dealName = action.relatedDealId
      ? input.sales.deals.find((deal) => deal.id === action.relatedDealId)?.name
      : undefined;
    const parts = [
      action.detail,
      dealName ? `対象案件：${dealName}` : undefined,
      `担当：${action.owner ?? "未確定"}`,
      `期限：${action.deadline ?? "未確定"}`,
    ].filter((part): part is string => typeof part === "string" && part !== "");
    return { lead: action.title, detail: parts.join("。") };
  });
  if (tree.unweightedDealCount > 0) {
    actionBullets.push({
      lead: "確度の根拠付け",
      detail: `根拠のない案件${formatCount(tree.unweightedDealCount)}に確率・確度・段階を設定し、確度加重の見込みへ載せます`,
    });
  }
  if (stalledNames.length > 0) {
    actionBullets.push({
      lead: "停滞案件の再始動",
      detail: `閾値${stallThresholdDays}日を超えた案件が${formatCount(stalledNames.length)}あります（${stalledNames.join("、")}）。次回アクションと期限を決めます`,
    });
  }
  if (actionBullets.length === 0) {
    actionBullets.push({ lead: "施策", detail: "未確定（プランの施策が未提供です）" });
  }
  sections.push({
    id: "actions",
    topic: "施策",
    message:
      actions.length > 0
        ? "打ち手には担当と期限を付けて進めます。"
        : "施策は未提供です。数値から決まる対応だけを示します。",
    bullets: actionBullets,
  });

  const scheduleBullets: KpiPlanDocumentBullet[] = actions.map((action) => ({
    lead: action.title,
    detail: `期限：${action.deadline ?? "未確定"}（担当：${action.owner ?? "未確定"}）`,
  }));
  if (stalledNames.length > 0) {
    scheduleBullets.push({
      lead: "停滞案件の確認",
      detail: `停滞判定の閾値${stallThresholdDays}日を超えた案件（${stalledNames.join("、")}）の次回アクションを先に決めます`,
    });
  }
  if (scheduleBullets.length === 0) {
    scheduleBullets.push({ lead: "期限", detail: "未確定（期限つきの施策が未提供です）" });
  }
  sections.push({
    id: "schedule",
    topic: "期限",
    message: `対象期間は${input.periodLabel}で、期限は施策ごとに固定します。`,
    bullets: scheduleBullets,
  });

  const riskBullets: KpiPlanDocumentBullet[] = (input.risks ?? []).map((risk) => ({
    lead: risk.condition,
    detail: `影響：${risk.impact}。代替案：${risk.alternative}`,
  }));
  if (tree.gradeSensitivity) {
    const s = tree.gradeSensitivity;
    riskBullets.push({
      lead: "確度換算率（仮置き）の感度",
      detail:
        s.gapYenAtMinus !== null && s.gapYenAtPlus !== null
          ? `換算率が一律0.1下がるとギャップは${formatYen(s.gapYenAtMinus)}に、0.1上がると${formatYen(s.gapYenAtPlus)}になります`
          : `換算率が一律0.1下がると加重見込みは${formatYen(s.weightedYenAtMinus)}に、0.1上がると${formatYen(s.weightedYenAtPlus)}になります`,
    });
  }
  if (riskBullets.length === 0) {
    riskBullets.push({ lead: "リスク", detail: "未確定（リスクと代替案が未提供です）" });
  }
  sections.push({
    id: "risks",
    topic: "リスクと代替案",
    message: "前提が崩れた場合の影響と、切り替え先を先に決めておきます。",
    bullets: riskBullets,
  });

  return sections;
}

function buildVerdict(
  input: KpiPlanDocumentInput,
  tree: SalesKpiTree,
): string {
  if (tree.achievedRevenueYen === null) {
    return `実績が未提供のため、達成見通しは未確定です。目標${formatYen(tree.targetRevenueYen)}に対し、確度加重の見込みは${formatYen(tree.pipelineWeightedYen)}です。`;
  }
  if (tree.gapYen !== null && tree.gapYen > 0) {
    return tree.requiredAdditionalOrders !== null
      ? `${input.periodLabel}の目標${formatYen(tree.targetRevenueYen)}まで${formatYen(tree.gapYen)}不足しています。あと受注${formatCount(tree.requiredAdditionalOrders)}が必要です。`
      : `${input.periodLabel}の目標${formatYen(tree.targetRevenueYen)}まで${formatYen(tree.gapYen)}不足しています。`;
  }
  return `確度加重の見込みで目標を達成できる見通しです（余裕${formatYen(-(tree.gapYen ?? 0))}）。`;
}

function buildAssumptions(
  input: KpiPlanDocumentInput,
  tree: SalesKpiTree,
  records: readonly OriginPremiseRecord[],
  stallThresholdIsFallback: boolean,
): string[] {
  const assumptions: string[] = [];
  if (!input.sales.gradeWeights) {
    assumptions.push(
      `確度換算率は暫定値（仮置き）です：A=${SALES_GRADE_WEIGHTS_PROVISIONAL.A}、B=${SALES_GRADE_WEIGHTS_PROVISIONAL.B}、C=${SALES_GRADE_WEIGHTS_PROVISIONAL.C}。実績が貯まったら較正します。`,
    );
  }
  if (stallThresholdIsFallback) {
    assumptions.push("停滞判定の閾値45日は、平均営業サイクルが未提供のための暫定値（仮置き）です。");
  }
  if (tree.unweightedDealCount > 0) {
    assumptions.push(
      `確度・確率・段階の根拠がない案件が${formatCount(tree.unweightedDealCount)}あり、確度加重の見込みには含まれていません。`,
    );
  }
  for (const record of records) {
    if (record.kind === "undetermined") {
      assumptions.push(`「${record.name}」は未確定です。${record.source.replace(/^未確定：/, "")}`);
    }
  }
  for (const action of input.actions ?? []) {
    if (action.title.trim() === "") continue;
    if (!action.owner) assumptions.push(`施策「${action.title}」の担当は未確定です。`);
    if (!action.deadline) assumptions.push(`施策「${action.title}」の期限は未確定です。`);
  }
  return assumptions;
}

// ---------------------------------------------------------------------------
// Markdown rendering — formats the structured document only.
// ---------------------------------------------------------------------------

function formatRecordValue(record: OriginPremiseRecord): string {
  if (record.value === null) return "未確定";
  if (record.unit === "円" || record.unit === "円/日") return record.value.toLocaleString("ja-JP");
  if (record.unit === "倍") return record.value.toFixed(2);
  return String(record.value);
}

function renderMarkdown(doc: Omit<KpiPlanDocument, "markdown">): string {
  const lines: string[] = [];
  lines.push(`# ${doc.title}`);
  lines.push(doc.subtitle);
  lines.push(
    `対象期間：${doc.periodLabel}　作成日：${doc.date}${doc.presenter ? `　作成：${doc.presenter}` : ""}`,
  );
  lines.push("");
  lines.push("## 要点");
  lines.push(doc.verdict);
  lines.push("");
  lines.push("## 前提表");
  lines.push("| 指標 | 値 | 単位 | 対象期間 | 種別 | 根拠 |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const record of doc.premises) {
    const basis = record.formula !== "" ? record.formula : record.source;
    lines.push(
      `| ${record.name} | ${formatRecordValue(record)} | ${record.unit === "" ? "—" : record.unit} | ${record.period} | ${PREMISE_KIND_LABEL[record.kind]} | ${basis} |`,
    );
  }
  for (const section of doc.sections) {
    lines.push("");
    lines.push(`## ${section.topic}`);
    lines.push(section.message);
    for (const bullet of section.bullets) {
      lines.push(`- **${bullet.lead}**：${bullet.detail}`);
    }
  }
  lines.push("");
  lines.push("## 仮置き・未確定事項");
  if (doc.assumptions.length === 0) {
    lines.push("- 仮置き・未確定事項はありません");
  } else {
    for (const assumption of doc.assumptions) lines.push(`- ${assumption}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

export function buildKpiPlanDocument(input: KpiPlanDocumentInput): KpiPlanDocumentBuild {
  const computation = computeSalesKpiTree(input.sales);
  if (computation.ok === false) {
    return { ok: false, reason: computation.reason };
  }
  const { tree } = computation;
  if (!computation.verified || computation.checks.some((check) => check.diffYen !== 0)) {
    return { ok: false, reason: "ENGINE_UNVERIFIED" };
  }

  const stall = detectStalledDeals(input.sales.deals, {
    averageCycleDays: input.sales.averageCycleDays,
  });
  const stallThresholdIsFallback = stall.thresholdBasis === "fallback-45-days";
  const stalledNames = stall.stalled.map((deal) => deal.name ?? deal.id);

  const records = buildPremiseRecords(
    input,
    tree,
    stall.thresholdDays,
    stallThresholdIsFallback,
    stall.stalled.length,
  );
  const sections = buildSections(input, tree, records, stalledNames, stall.thresholdDays);
  const verdict = buildVerdict(input, tree);
  const assumptions = buildAssumptions(input, tree, records, stallThresholdIsFallback);

  // Document-level re-verification over the record set (a second path,
  // independent of how the sections were assembled).
  const checks: KpiPlanDocumentCheck[] = [];
  checks.push({
    name: "engine-verified",
    passed: computation.checks.every((check) => check.diffYen === 0),
    detail: `KPIエンジンの自己検証${computation.checks.length}件の差分がすべて0`,
  });
  const gapFromRecords =
    tree.achievedRevenueYen === null
      ? null
      : (recordValue(records, "売上目標") ?? 0)
        - (recordValue(records, "売上実績") ?? 0)
        - (recordValue(records, "パイプライン金額（確度加重）") ?? 0);
  checks.push({
    name: "record-gap-identity",
    passed: gapFromRecords === null || gapFromRecords === tree.gapYen,
    detail:
      gapFromRecords === null
        ? "実績が未確定のため恒等式は適用外"
        : `前提表の値から再計算したギャップとエンジンの値の差分は${gapFromRecords - (tree.gapYen ?? 0)}円`,
  });
  const assumptionRecordsOk =
    !tree.gradeWeightsProvisional
    || (["A", "B", "C"] as const).every((grade) =>
      records.some(
        (record) => record.name === `確度換算率（${grade}）` && record.kind === "assumption",
      ));
  checks.push({
    name: "assumption-labelling",
    passed: assumptionRecordsOk,
    detail: tree.gradeWeightsProvisional
      ? "暫定の確度換算率は3件とも仮置き（仮定）の前提レコードとして明示"
      : "暫定の確度換算率は使われていない",
  });
  const undeterminedOk =
    (tree.achievedRevenueYen !== null
      || records.some((r) => r.name === "売上実績" && r.kind === "undetermined"))
    && (tree.gapYen !== null || records.some((r) => r.name === "ギャップ" && r.kind === "undetermined"))
    && (tree.requiredAdditionalMeetings !== null
      || records.some((r) => r.name === "必要追加商談数" && r.kind === "undetermined"));
  checks.push({
    name: "undetermined-honesty",
    passed: undeterminedOk,
    detail: "エンジンが導出できなかった数値はすべて未確定レコードになっている",
  });

  const failedChecks = checks.filter((check) => !check.passed).map((check) => check.name);
  if (failedChecks.length > 0) {
    return { ok: false, reason: "DOCUMENT_VERIFICATION_FAILED", failedChecks };
  }

  const subtitle =
    tree.achievementRatePercent !== null
      ? `目標${formatYen(tree.targetRevenueYen)}／達成率${tree.achievementRatePercent}%`
      : `目標${formatYen(tree.targetRevenueYen)}／達成率は未確定`;
  const withoutMarkdown: Omit<KpiPlanDocument, "markdown"> = {
    kind: "kpi-achievement-plan",
    title: input.title ?? `${input.periodLabel} KPI達成プラン`,
    subtitle,
    periodLabel: input.periodLabel,
    date: input.date,
    ...(input.presenter ? { presenter: input.presenter } : {}),
    verdict,
    premises: records,
    sections,
    assumptions,
    checks,
  };
  return { ok: true, document: { ...withoutMarkdown, markdown: renderMarkdown(withoutMarkdown) } };
}

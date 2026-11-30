import type { KpiPlanDocumentInput } from "./OriginKpiPlanDocument.js";

// Fixed briefs for the KPI achievement plan document type (Phase C).
//
// Every expected figure below was derived by hand from the fixture
// inputs (the arithmetic is shown in comments), so the tests pin the
// builder to independent values, not to itself. All data is fictional
// sample data (no real or personal data), matching the canon's audit
// rule. Dates and deadlines avoid digits where a figure could be
// confused with a computed value; the numeric-grounding test strips
// the caller-supplied date / period label before comparing tokens.

export interface KpiPlanDocumentFixture {
  id: string;
  title: string;
  input: KpiPlanDocumentInput;
  expectation: "created" | "not-created";
  /** Engine / builder reason when expectation is "not-created". */
  expectedReason?: string;
  /** Hand-computed premise values (record name -> value). */
  expectedFigures: Readonly<Record<string, number>>;
  /** Record names that must be undetermined (value null). */
  expectedUndetermined: readonly string[];
  /** Fragments the rendered Markdown must contain. */
  mustInclude: readonly string[];
  /** Fragments the rendered Markdown must never contain. */
  mustNotInclude: readonly string[];
  note: string;
}

// KP-1 hand computation:
//   raw pipeline = 8,000,000 + 6,000,000 + 5,000,000 + 4,000,000 + 3,000,000
//                = 26,000,000
//   weighted     = 8,000,000*0.7 (A) + 6,000,000*0.45 (B) + 5,000,000*0.6 (確率)
//                + 0 (W社, 根拠なし) + 3,000,000*0.2 (C)
//                = 5,600,000 + 2,700,000 + 3,000,000 + 0 + 600,000 = 11,900,000
//   achievement  = 24,000,000 / 60,000,000 = 40.0%
//   gap          = 60,000,000 - 24,000,000 - 11,900,000 = 24,100,000
//   average deal = 26,000,000 / 5 = 5,200,000
//   orders       = ceil(24,100,000 / 5,200,000) = ceil(4.63...) = 5
//   meetings     = ceil(5 / 0.25) = 20
//   coverage raw = (24,000,000 + 26,000,000) / 60,000,000 = 0.8333 -> 0.83
//   coverage wtd = (24,000,000 + 11,900,000) / 60,000,000 = 0.5983 -> 0.60
//   velocity     = 11,900,000 / 40 = 297,500
//   stall        = threshold round(40 * 1.5) = 60 days; V社 70 days -> stalled
//   sensitivity  = grade deals only, +/-0.1:
//     minus weighted = 8,000,000*0.6 + 6,000,000*0.35 + 3,000,000*0.1 + 3,000,000
//                    = 4,800,000 + 2,100,000 + 300,000 + 3,000,000 = 10,200,000
//     plus  weighted = 8,000,000*0.8 + 6,000,000*0.55 + 3,000,000*0.3 + 3,000,000
//                    = 6,400,000 + 3,300,000 + 900,000 + 3,000,000 = 13,600,000
//     gap at minus = 60,000,000 - 24,000,000 - 10,200,000 = 25,800,000
//     gap at plus  = 60,000,000 - 24,000,000 - 13,600,000 = 22,400,000
const KP1_INPUT: KpiPlanDocumentInput = {
  periodLabel: "今四半期",
  date: "2026-11-30",
  presenter: "営業責任者",
  sales: {
    targetRevenueYen: 60_000_000,
    achievedRevenueYen: 24_000_000,
    averageCycleDays: 40,
    winRate: 0.25,
    deals: [
      { id: "d-x", name: "X社", amountYen: 8_000_000, grade: "A", lastActivityDaysAgo: 10 },
      { id: "d-y", name: "Y社", amountYen: 6_000_000, grade: "B", lastActivityDaysAgo: 20 },
      { id: "d-z", name: "Z社", amountYen: 5_000_000, probabilityPercent: 60, lastActivityDaysAgo: 5 },
      { id: "d-w", name: "W社", amountYen: 4_000_000, lastActivityDaysAgo: 15 },
      { id: "d-v", name: "V社", amountYen: 3_000_000, grade: "C", lastActivityDaysAgo: 70 },
    ],
  },
  actions: [
    {
      title: "新規商談の創出",
      detail: "不足分の受注に必要な商談を積み増します",
      owner: "営業責任者",
      deadline: "月末まで",
    },
    {
      title: "W社の確度付け",
      detail: "確度の根拠がないW社の状況を確認します",
      deadline: "来週中",
    },
  ],
  risks: [
    {
      condition: "確度換算率が暫定値のまま",
      impact: "見込みが上下にぶれます",
      alternative: "実績の確度で較正し直します",
    },
  ],
};

// KP-2 hand computation (same deals as the engine's own test fixture):
//   raw = 10,500,000; weighted = 5,200,000 (see OriginSalesKpi.test.ts)
//   achievement = 4,000,000 / 9,000,000 = 44.4%
//   gap = 9,000,000 - 4,000,000 - 5,200,000 = -200,000 (解消済み)
//   orders = 0; meetings = 0
//   coverage raw = 14,500,000 / 9,000,000 = 1.6111 -> 1.61
//   coverage wtd = 9,200,000 / 9,000,000 = 1.0222 -> 1.02
//   velocity = 5,200,000 / 40 = 130,000
const KP2_INPUT: KpiPlanDocumentInput = {
  periodLabel: "今月",
  date: "2026-11-30",
  sales: {
    targetRevenueYen: 9_000_000,
    achievedRevenueYen: 4_000_000,
    averageCycleDays: 40,
    winRate: 0.25,
    deals: [
      { id: "a", name: "A社", amountYen: 3_000_000, grade: "A" },
      { id: "b", name: "B社", amountYen: 2_000_000, grade: "B" },
      { id: "c", name: "C社", amountYen: 1_000_000, grade: "C" },
      { id: "d", name: "D社", amountYen: 4_000_000, probabilityPercent: 50 },
      { id: "e", name: "E社", amountYen: 500_000 },
    ],
  },
};

// KP-3 hand computation:
//   raw = 2,000,000 + 1,500,000 = 3,500,000
//   weighted = 2,000,000*0.45 (B) + 0 (Q社, 根拠なし) = 900,000
//   achieved / win rate / cycle are not supplied, so achievement rate,
//   gap, coverages, required orders, required meetings and velocity
//   are all undetermined. Stall threshold falls back to 45 days
//   (provisional), and neither deal carries activity data, so the
//   stalled count is 0 with both deals excluded from stall detection.
const KP3_INPUT: KpiPlanDocumentInput = {
  periodLabel: "来期",
  date: "2026-11-30",
  sales: {
    targetRevenueYen: 30_000_000,
    deals: [
      { id: "p", name: "P社", amountYen: 2_000_000, grade: "B" },
      { id: "q", name: "Q社", amountYen: 1_500_000 },
    ],
  },
};

export const KPI_PLAN_DOCUMENT_FIXTURES: readonly KpiPlanDocumentFixture[] = [
  {
    id: "KP-1",
    title: "四半期の売上達成プラン（ギャップあり・停滞案件あり）",
    input: KP1_INPUT,
    expectation: "created",
    expectedFigures: {
      "売上目標": 60_000_000,
      "売上実績": 24_000_000,
      "達成率": 40.0,
      "案件数": 5,
      "パイプライン金額": 26_000_000,
      "パイプライン金額（確度加重）": 11_900_000,
      "確度の根拠がない案件数": 1,
      "ギャップ": 24_100_000,
      "平均案件金額": 5_200_000,
      "必要追加受注数": 5,
      "成約率": 25,
      "必要追加商談数": 20,
      "カバレッジ（パイプライン金額）": 0.83,
      "カバレッジ（確度加重）": 0.6,
      "平均営業サイクル": 40,
      "見込み消化速度": 297_500,
      "停滞判定の閾値": 60,
      "停滞案件数": 1,
      "確度換算率（A）": 0.7,
      "確度換算率（B）": 0.45,
      "確度換算率（C）": 0.2,
      "パイプライン金額（確度加重）（確度換算率 −0.1）": 10_200_000,
      "パイプライン金額（確度加重）（確度換算率 ＋0.1）": 13_600_000,
      "ギャップ（確度換算率 −0.1）": 25_800_000,
      "ギャップ（確度換算率 ＋0.1）": 22_400_000,
    },
    expectedUndetermined: [],
    mustInclude: [
      "## 前提表",
      "## 目標",
      "## 現状",
      "## ギャップ",
      "## 必要行動量（逆算）",
      "## 施策",
      "## 期限",
      "## リスクと代替案",
      "## 仮置き・未確定事項",
      "60,000,000",
      "24,100,000",
      "仮置き（仮定）",
      "担当：営業責任者",
      "期限：月末まで",
      "担当：未確定",
      "V社",
      "停滞案件の再始動",
    ],
    mustNotInclude: ["未確定（売上実績", "達成率は未確定"],
    note: "標準ケース。ギャップが開いており、逆算・感度・停滞がすべて決定的に出る。",
  },
  {
    id: "KP-2",
    title: "ギャップ解消済みのプラン",
    input: KP2_INPUT,
    expectation: "created",
    expectedFigures: {
      "売上目標": 9_000_000,
      "売上実績": 4_000_000,
      "達成率": 44.4,
      "パイプライン金額": 10_500_000,
      "パイプライン金額（確度加重）": 5_200_000,
      "ギャップ": -200_000,
      "必要追加受注数": 0,
      "必要追加商談数": 0,
      "カバレッジ（確度加重）": 1.02,
      "見込み消化速度": 130_000,
    },
    expectedUndetermined: [],
    mustInclude: [
      "確度加重の見込みで目標を達成できる見通しです",
      "ギャップは解消済みで、追加の受注は不要です",
      "200,000",
    ],
    mustNotInclude: ["不足しています"],
    note: "加重見込みで目標を超えるケース。不足の文言が出ないことを固定する。",
  },
  {
    id: "KP-3",
    title: "素材不足（実績・成約率・サイクルなし）",
    input: KP3_INPUT,
    expectation: "created",
    expectedFigures: {
      "売上目標": 30_000_000,
      "パイプライン金額": 3_500_000,
      "パイプライン金額（確度加重）": 900_000,
      "確度の根拠がない案件数": 1,
      "停滞判定の閾値": 45,
      "停滞案件数": 0,
    },
    expectedUndetermined: [
      "売上実績",
      "達成率",
      "ギャップ",
      "必要追加受注数",
      "成約率",
      "必要追加商談数",
      "カバレッジ（パイプライン金額）",
      "カバレッジ（確度加重）",
      "平均営業サイクル",
      "見込み消化速度",
    ],
    mustInclude: [
      "達成見通しは未確定です",
      "暫定値（仮置き）",
      "「ギャップ」は未確定です",
      "未確定（成約率が未提供のため、商談数までは逆算できません）",
    ],
    mustNotInclude: ["達成率は4", "ギャップは2"],
    note: "不足素材ケース。導出できない数値はすべて未確定になり、捏造が出ないことを固定する。",
  },
  {
    id: "KP-4",
    title: "目標なし（作成不可）",
    input: {
      periodLabel: "今期",
      date: "2026-11-30",
      sales: { targetRevenueYen: 0, deals: [] },
    },
    expectation: "not-created",
    expectedReason: "TARGET_MISSING",
    expectedFigures: {},
    expectedUndetermined: [],
    mustInclude: [],
    mustNotInclude: [],
    note: "目標が無い入力はエンジンの理由コードのまま作成を拒否する。",
  },
];

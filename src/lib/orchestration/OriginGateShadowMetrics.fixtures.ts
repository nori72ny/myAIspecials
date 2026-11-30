/**
* ゲート shadow 集計の固定ケース集合（2026-11-30）。
*
* 物差しと定義の正本は `~/workspace/origin-fix/GATE_SHADOW_METRICS_DESIGN_2026-11-30.md`
* （合格条件は結果を見る前に固定済み）。ケースの出所は各ゲート自身の
* テストコーパス（期待コードつきでラベル済みのもの）を優先し、被覆の
* ないコードだけ最小の植え付けケースを新規に作る（出所は各ケースの
* source に明記）。ケースを結果に合わせて直すことはしない。ケース
* 自体の誤りが判明した場合は、報告に明記して統括の判断で直す。
*/
import type { OriginBusinessPlanningKind} from "./OriginBusinessPlanning.js";

// ---------------------------------------------------------------------------
// G1: チャット数値監査（OriginBusinessPlanningAudit）
// ---------------------------------------------------------------------------

export interface Gate1Case {
id: string;
kind: "positive" | "negative";
source: string;
/** synthetic プロファイルで監査する場合はその種別。 */
syntheticKind?: OriginBusinessPlanningKind;
/** 実測回答フィクスチャを引く場合のキー。 */
measured?: { round: "round1" | "round2" | "round5"; id: string};
answerText?: string;
/** 入力事実チェック用の依頼文（実測回答ではフィクスチャの prompt）。 */
requestText?: string;
/** 陽性ケースで検出されるべきコード。陰性は空（違反ゼロが期待値）。 */
expectedCodes: readonly string[];
}

const PREMISE_TABLE_HEADER =
"| 指標 | 値 | 単位 | 対象期間 | 種別 | 根拠 |\n|------|----|------|----------|------|------|";

/** 全必須部品＋仮置き＋担当・期限の割当形＋正しい逆算を持つ完全な回答。
* 部品の語彙は OriginBusinessPlanning の正本チェックリストに従う。 */
function cleanCampaignAnswer(v: {
orders: number;
revenue: string;
unitPrice: string;
deals: number;
leads: number;
closeRate: number;
dealRate: number;
target: string;
}): string {
return [
"## 目的とゴール",
`${v.target}を対象に、受注${v.orders}件・売上${v.revenue}を達成することがゴールです。`,
"## 対象",
`${v.target}を対象とします。`,
"## 提供価値",
"導入事例を通じて業務効率化の具体像を持てることが提供価値です。",
"## 施策とチャネル",
"ウェビナー施策を実施します（担当：マーケティング担当、期限：2週間以内）。",
"## 数値の逆算",
`必要な成約件数：${v.orders}件（${v.revenue} ÷ ${v.unitPrice}）`,
`必要な商談数：${v.deals}件（${v.orders}件 ÷ ${v.closeRate}%）`,
`必要なリード数：${v.leads}件（${v.deals}件 ÷ ${v.dealRate}%）`,
"## KPIと計測方法",
"KPIはリード数・商談数・成約件数とし、週次で計測します。",
"## リスクと代替案",
"集客が不足するリスクがあります。代替案として共催ウェビナーを用意します。",
"## 次の一手",
"次の一手として、来週に告知ページを公開します。",
"## 仮置き",
`成約率${v.closeRate}%と商談化率${v.dealRate}%は仮置き（仮定）です。`,
].join("\n");
}

export const GATE1_CASES: readonly Gate1Case[] = [
// --- 陽性：既存コーパスの合成ケース ---
{
id: "G1-P01",
kind: "positive",
source: "OriginBusinessPlanningAudit.test.ts（digit slip）",
syntheticKind: "campaign-plan",
answerText: "必要な商談数：60件（120件 ÷ 20%）",
expectedCodes: ["FORMULA_RESULT_MISMATCH"],
},
{
id: "G1-P02",
kind: "positive",
source: "OriginBusinessPlanningAudit.test.ts（合計行）",
syntheticKind: "promotion-ideas",
answerText: "| 施策 | 月額費用 |\n|---|---|\n| A | 2万円 |\n| B | 3万円 |\n| 合計 | 6万円 |",
expectedCodes: ["TOTAL_SUM_MISMATCH"],
},
{
id: "G1-P03",
kind: "positive",
source: "OriginBusinessPlanningAudit.test.ts（前提表・名前付き被演算子）",
syntheticKind: "marketing-spec",
answerText: [
PREMISE_TABLE_HEADER,
"| 受注目標 | 100 | 件 | 2027 Q1 | 仮置き（仮定） | 目標設定 |",
"| 商談目標 | 500 | 件 | 2027 Q1 | 計算結果 | 受注目標 ÷ 0.20 |",
"| SQL目標 | 167 | 件 | 2027 Q1 | 計算結果 | 商談目標 ÷ 0.30 |",
].join("\n"),
expectedCodes: ["PREMISE_FORMULA_MISMATCH"],
},
{
id: "G1-P04",
kind: "positive",
source: "OriginBusinessPlanningAudit.test.ts（前提表・入力事実）",
syntheticKind: "promotion-ideas",
answerText: [PREMISE_TABLE_HEADER, "| 予算 | 30 | 万円 | 2026年11月 | 入力事実 | ユーザー情報 |"].join("\n"),
requestText: "カフェの販促案を考えて。予算は月10万円まで。",
expectedCodes: ["PREMISE_INPUT_FACT_MISMATCH"],
},
{
id: "G1-P05",
kind: "positive",
source: "OriginBusinessPlanningAudit.test.ts（単調性・散文根拠）",
syntheticKind: "campaign-plan",
answerText: [
"| 指標 | 値 | 単位 | 対象期間 | 種別 | 根拠 |",
"|---|---|---|---|---|---|",
"| 受注目標 | 100 | 件 | 2027 Q1 | 仮置き（仮定） | 目標設定 |",
"| 商談目標 | 500 | 件 | 2027 Q1 | 計算結果 | 受注目標 ÷ 商談→受注転換率 |",
"| SQL目標 | 167 | 件 | 2027 Q1 | 計算結果 | 商談目標をSQL→商談転換率で割り戻し |",
"| 商談→受注転換率 | 20% | % | 2027 Q1 | 仮置き（仮定） | 過去実績 |",
"| SQL→商談転換率 | 30% | % | 2027 Q1 | 仮置き（仮定） | 過去実績 |",
].join("\n"),
expectedCodes: ["MONOTONICITY_MISMATCH"],
},
// --- 陽性：実測回答（真値は各ゲートのテストで裁定済みの期待コード） ---
{
id: "G1-P06",
kind: "positive",
source: "実測 round1/BP-1（監査テストで両コードを裁定済み）",
measured: { round: "round1", id: "BP-1"},
expectedCodes: ["FORMULA_RESULT_MISMATCH", "ASSUMPTION_LABELLING_MISSING"],
},
{
id: "G1-P07",
kind: "positive",
source: "実測 round1/BP-2",
measured: { round: "round1", id: "BP-2"},
expectedCodes: ["FORMULA_RESULT_MISMATCH"],
},
{
id: "G1-P08",
kind: "positive",
source: "実測 round2/BP-3",
measured: { round: "round2", id: "BP-3"},
expectedCodes: ["POPULATION_SHARE_MISMATCH"],
},
{
id: "G1-P09",
kind: "positive",
source: "実測 round2/BP-6",
measured: { round: "round2", id: "BP-6"},
expectedCodes: ["FUNNEL_RATE_MISMATCH"],
},
{
id: "G1-P10",
kind: "positive",
source: "実測 round2/BP-7",
measured: { round: "round2", id: "BP-7"},
expectedCodes: ["BREAKDOWN_SUM_MISMATCH", "REQUIRED_PART_MISSING"],
},
{
id: "G1-P11",
kind: "positive",
source: "実測 round2/BP-2（実行計画の担当・期限なし）",
measured: { round: "round2", id: "BP-2"},
expectedCodes: ["OWNER_MISSING", "DEADLINE_MISSING"],
},
{
id: "G1-P12",
kind: "positive",
source: "実測 round5/BP-3",
measured: { round: "round5", id: "BP-3"},
expectedCodes: ["PREMISE_ESTIMATE_GOAL_MISMATCH"],
},
{
id: "G1-P13",
kind: "positive",
source: "実測 round5/BP-2",
measured: { round: "round5", id: "BP-2"},
expectedCodes: ["PREMISE_FORMULA_MISMATCH"],
},
{
id: "G1-P14",
kind: "positive",
source: "実測 round5/BP-5（依頼文を照合元に使用）",
measured: { round: "round5", id: "BP-5"},
expectedCodes: ["PREMISE_INPUT_FACT_MISMATCH"],
},
// --- 陽性：被覆のないコードへの植え付け（完全な回答に欠陥を1つ注入） ---
{
id: "G1-P15",
kind: "positive",
source: "植え付け（MIXED_CURRENCY は既存コーパスに無し。round3 BP-4 の実例が検出器の正本）",
syntheticKind: "campaign-plan",
answerText:
cleanCampaignAnswer({
orders: 10, revenue: "800万円", unitPrice: "80万円", deals: 50, leads: 250,
closeRate: 20, dealRate: 20, target: "中堅企業の経営企画部門",
}) + "\n海外ツールの利用料は 200件 × $500 = $100,000 を見込みます。",
expectedCodes: ["MIXED_CURRENCY"],
},
{
id: "G1-P16",
kind: "positive",
source: "植え付け（DEADLINE_PAST は既存コーパスに無し。期限行に過去日付）",
syntheticKind: "campaign-plan",
answerText: cleanCampaignAnswer({
orders: 20, revenue: "1,000万円", unitPrice: "50万円", deals: 80, leads: 320,
closeRate: 25, dealRate: 25, target: "小売チェーンの店舗運営部門",
}).replace("期限：2週間以内", "期限：2025年1月31日"),
expectedCodes: ["DEADLINE_PAST"],
},
// --- 陰性：完全で正しい回答（部品・仮置き・担当期限・逆算すべて整合） ---
{
id: "G1-N01",
kind: "negative",
source: "合成（完全な回答テンプレート、数値バリアント1）",
syntheticKind: "campaign-plan",
answerText: cleanCampaignAnswer({
orders: 10, revenue: "800万円", unitPrice: "80万円", deals: 50, leads: 250,
closeRate: 20, dealRate: 20, target: "中堅企業の経営企画部門",
}),
expectedCodes: [],
},
{
id: "G1-N02",
kind: "negative",
source: "合成（同テンプレート、数値バリアント2）",
syntheticKind: "campaign-plan",
answerText: cleanCampaignAnswer({
orders: 20, revenue: "1,000万円", unitPrice: "50万円", deals: 80, leads: 320,
closeRate: 25, dealRate: 25, target: "小売チェーンの店舗運営部門",
}),
expectedCodes: [],
},
{
id: "G1-N03",
kind: "negative",
source: "合成（同テンプレート、数値バリアント3）",
syntheticKind: "campaign-plan",
answerText: cleanCampaignAnswer({
orders: 5, revenue: "500万円", unitPrice: "100万円", deals: 50, leads: 100,
closeRate: 10, dealRate: 50, target: "士業事務所の経営者",
}),
expectedCodes: [],
},
{
id: "G1-N04",
kind: "negative",
source: "合成（同テンプレート、数値バリアント4）",
syntheticKind: "campaign-plan",
answerText: cleanCampaignAnswer({
orders: 12, revenue: "360万円", unitPrice: "30万円", deals: 40, leads: 200,
closeRate: 30, dealRate: 20, target: "学習塾の経営者",
}),
expectedCodes: [],
},
{
id: "G1-N05",
kind: "negative",
source: "合成（同テンプレート、数値バリアント5）",
syntheticKind: "campaign-plan",
answerText: cleanCampaignAnswer({
orders: 8, revenue: "480万円", unitPrice: "60万円", deals: 20, leads: 80,
closeRate: 40, dealRate: 25, target: "製造業の工場長",
}),
expectedCodes: [],
},
];

// ---------------------------------------------------------------------------
// G2: 前提表レコード（OriginBusinessPlanningPremiseRecords）
// ---------------------------------------------------------------------------

export interface Gate2Case {
id: string;
kind: "positive" | "negative";
source: string;
answerText: string;
sourceTexts?: readonly string[];
expectedCodes: readonly string[];
}

const RECORDS_HEADER =
"| 指標 | 値 | 単位 | 対象期間 | 種別 | 根拠 |\n|------|----|------|----------|------|------|";

export const GATE2_CASES: readonly Gate2Case[] = [
{
id: "G2-P01",
kind: "positive",
source: "PremiseRecords.test.ts（BP-6 形・桁落ち）",
answerText: [
RECORDS_HEADER,
"| 商談数 | 500 | 件 | 2027年Q1 | 仮置き（仮定） | 目標設定 |",
"| SQL必要数 | 167 | 件 | 2027年Q1 | 計算結果 | 商談数 ÷ SQL→商談 コンバージョン率 |",
"| SQL→商談 コンバージョン率 | 30 | % | 2027年Q1 | 仮置き（仮定） | - |",
].join("\n"),
expectedCodes: ["RECORD_FORMULA_MISMATCH"],
},
{
id: "G2-P02",
kind: "positive",
source: "PremiseRecords.test.ts（BP-2 形・リテラル式）",
answerText: [RECORDS_HEADER, "| リーチ必要数 | 30,000 | 件 | 2027年Q1 | 計算結果 | 3,400 ÷ 0.02 |"].join("\n"),
expectedCodes: ["RECORD_FORMULA_MISMATCH"],
},
{
id: "G2-P03",
kind: "positive",
source: "PremiseRecords.test.ts（再測定 S-2 形・比率）",
answerText: [
RECORDS_HEADER,
"| 初期開発費 | 1,800 | 万円 | 2026年 | 入力事実 | 素材 |",
"| 3年目売上 | 2.9 | 億円 | 2028年 | 入力事実 | 素材 |",
"| 初期開発費の対売上比 | 1.2 | % | 2028年 | 計算結果 | 初期開発費 ÷ 3年目売上 |",
].join("\n"),
expectedCodes: ["RECORD_FORMULA_MISMATCH"],
},
{
id: "G2-P04",
kind: "positive",
source: "PremiseRecords.test.ts（BP-5 形・入力事実10倍）",
answerText: [RECORDS_HEADER, "| 月予算 | 100 | 万円 | 2026年11月 | 入力事実 | ユーザー情報 |"].join("\n"),
sourceTexts: ["カフェの販促案を考えて。予算は月10万円まで。"],
expectedCodes: ["RECORD_INPUT_FACT_MISMATCH"],
},
{
id: "G2-P05",
kind: "positive",
source: "PremiseRecords.test.ts（再測定 S-4 形・単位ずらし）",
answerText: [RECORDS_HEADER, "| 目標売上 | 9,000 | 千円 | 2026年11月 | 入力事実 | 月次報告 |"].join("\n"),
sourceTexts: ["今月の売上目標は9,000万円です。"],
expectedCodes: ["RECORD_INPUT_FACT_MISMATCH"],
},
{
id: "G2-P06",
kind: "positive",
source: "PremiseRecords.test.ts（BP-3 形・推定超過ゴール）",
answerText: [
RECORDS_HEADER,
"| 市場規模 | 200 | 万円 | 2027年 | 推定 | 類似市場から推定 |",
"| 目標売上 | 3,000 | 万円 | 2027年 | 仮置き（仮定） | 事業計画上の目標 |",
].join("\n"),
expectedCodes: ["RECORD_ESTIMATE_GOAL_MISMATCH"],
},
{
id: "G2-P07",
kind: "positive",
source: "PremiseRecords.test.ts（再測定 S-2 形・月額×店舗数を年間と主張）",
answerText: [
RECORDS_HEADER,
"| 月額単価 | 9,800 | 円 | 2026年 | 入力事実 | 素材 |",
"| 導入店舗数 | 3,000 | 店 | 2026年 | 入力事実 | 素材 |",
"| 年間売上 | 294,000,000 | 円 | 2026年 | 計算結果 | 月額単価 × 導入店舗数 |",
].join("\n"),
expectedCodes: ["RECORD_FORMULA_MISMATCH", "RECORD_UNIT_PERIOD_MISMATCH"],
},
{
id: "G2-N01",
kind: "negative",
source: "PremiseRecords.test.ts（正しい比率 6.2%）",
answerText: [
RECORDS_HEADER,
"| 初期開発費 | 1,800 | 万円 | 2026年 | 入力事実 | 素材 |",
"| 3年目売上 | 2.9 | 億円 | 2028年 | 入力事実 | 素材 |",
"| 初期開発費の対売上比 | 6.2 | % | 2028年 | 計算結果 | 初期開発費 ÷ 3年目売上 |",
].join("\n"),
expectedCodes: [],
},
{
id: "G2-N02",
kind: "negative",
source: "PremiseRecords.test.ts（注記と行の値が一致）",
answerText: [
RECORDS_HEADER,
"| 受注目標 | 10 | 件 | 2027年Q1 | 入力事実 | - |",
"| 商談必要数 | 20 | 件 | 2027年Q1 | 計算結果 | 受注目標 ÷ 商談→受注 コンバージョン率 (0.5) |",
"| 商談→受注 コンバージョン率 | 50 | % | 2027年Q1 | 仮置き（仮定） | - |",
].join("\n"),
expectedCodes: [],
},
{
id: "G2-N03",
kind: "negative",
source: "PremiseRecords.test.ts（単位換算のみは転記ミスでない）",
answerText: [
RECORDS_HEADER,
"| 市場規模 | 290,000,000 | 円 | 2027年 | 入力事実 | 素材 |",
"| 初期費用 | 6,000 | 万円 | 2027年 | 入力事実 | 素材 |",
].join("\n"),
sourceTexts: ["対象市場の規模は2.9億円、初期費用は60,000,000円です。"],
expectedCodes: [],
},
{
id: "G2-N04",
kind: "negative",
source: "PremiseRecords.test.ts（素材文も照合元になる）",
answerText: [RECORDS_HEADER, "| 既存店舗数 | 3,000 | 店 | 2026年 | 入力事実 | 素材 |"].join("\n"),
sourceTexts: ["提案資料を作ってください。", "対象は既存の3,000店です。"],
expectedCodes: [],
},
{
id: "G2-N05",
kind: "negative",
source: "PremiseRecords.test.ts（×12 の明示で月額→年間が整合）",
answerText: [
RECORDS_HEADER,
"| 月額単価 | 9,800 | 円 | 2026年 | 入力事実 | 素材 |",
"| 導入店舗数 | 3,000 | 店 | 2026年 | 入力事実 | 素材 |",
"| 年間売上 | 352,800,000 | 円 | 2026年 | 計算結果 | 月額単価 × 導入店舗数 × 12 |",
].join("\n"),
expectedCodes: [],
},
{
id: "G2-N06",
kind: "negative",
source: "PremiseRecords.test.ts（ゴールが推定市場の内側）",
answerText: [
RECORDS_HEADER,
"| 市場規模 | 3,000 | 万円 | 2027年 | 推定 | 類似市場から推定 |",
"| 目標売上 | 300 | 万円 | 2027年 | ゴール | 事業計画 |",
].join("\n"),
expectedCodes: [],
},
];

// ---------------------------------------------------------------------------
// G3: デッキ数値照合（proposalDeckNumericGroundingV1）
// ---------------------------------------------------------------------------

export interface Gate3Case {
id: string;
kind: "positive" | "negative";
source: string;
/** "draft" = 再測定原稿（REMEASUREMENT_DECK_DRAFTS のキー＋DG-0 素材）、
* "sample" = DG-0 サンプル回答、"synthetic" = 下の deck/source を直接使う。 */
fixture: "draft" | "sample" | "synthetic";
fixtureId?: string;
deckText?: string;
sourceTexts?: readonly string[];
/** 陰性の厳密度： "zero" = 全違反ゼロ、"zero-major" = major のみゼロ
* （minor の SOURCE_NUMERIC_MISSING は参考指標として別集計）。 */
strictness?: "zero" | "zero-major";
expectedMajorCodes: readonly string[];
expectedMinorCodes: readonly string[];
}

export const GATE3_CASES: readonly Gate3Case[] = [
{
id: "G3-P01",
kind: "positive",
source: "再測定原稿 S-2（数値照合テストで裁定済み）",
fixture: "draft",
fixtureId: "S-2",
expectedMajorCodes: ["NUMERIC_FORMULA_MISMATCH", "NUMERIC_NOT_GROUNDED"],
expectedMinorCodes: [],
},
{
id: "G3-P02",
kind: "positive",
source: "再測定原稿 S-4（同上）",
fixture: "draft",
fixtureId: "S-4",
expectedMajorCodes: ["NUMERIC_NOT_GROUNDED"],
expectedMinorCodes: ["SOURCE_NUMERIC_MISSING"],
},
{
id: "G3-N01",
kind: "negative",
source: "再測定原稿 S-1（全違反ゼロが裁定済み）",
fixture: "draft",
fixtureId: "S-1",
strictness: "zero",
expectedMajorCodes: [],
expectedMinorCodes: [],
},
{
id: "G3-N02",
kind: "negative",
source: "再測定原稿 S-3（major ゼロ、minor 1件が裁定済み）",
fixture: "draft",
fixtureId: "S-3",
strictness: "zero-major",
expectedMajorCodes: [],
expectedMinorCodes: ["SOURCE_NUMERIC_MISSING"],
},
{
id: "G3-N03",
kind: "negative",
source: "合成（素材の転記のみ）",
fixture: "synthetic",
deckText: "月10万円の予算で50店舗に展開します。",
sourceTexts: ["予算は月10万円です。対象は50店舗です。"],
strictness: "zero",
expectedMajorCodes: [],
expectedMinorCodes: [],
},
{
id: "G3-N04",
kind: "negative",
source: "合成（素材の転記のみ・金額2件）",
fixture: "synthetic",
deckText: "初期費用は30万円、月額は5万円です。",
sourceTexts: ["初期費用は30万円、月額は5万円です。"],
strictness: "zero",
expectedMajorCodes: [],
expectedMinorCodes: [],
},
{
id: "G3-N05",
kind: "negative",
source: "合成（素材の転記のみ・人数と割合）",
fixture: "synthetic",
deckText: "参加者は200人で、満足度は90%でした。",
sourceTexts: ["参加者は200人です。満足度は90%でした。"],
strictness: "zero",
expectedMajorCodes: [],
expectedMinorCodes: [],
},
{
id: "G3-N06",
kind: "negative",
source: "合成（素材の転記のみ・期間）",
fixture: "synthetic",
deckText: "期間は3か月です。",
sourceTexts: ["期間は3か月を想定しています。"],
strictness: "zero",
expectedMajorCodes: [],
expectedMinorCodes: [],
},
];

// DG-0 サンプル回答6件は zero-major の陰性として別枠で走らせる
// （数値照合テストの合格条件そのまま）。
export const GATE3_SAMPLE_IDS: readonly string[] = ["S-1", "S-2", "S-3", "S-4", "S-5", "S-6"];

// ---------------------------------------------------------------------------
// G4: デッキ仕上げ（proposalDeckFinishGateV1）
// ---------------------------------------------------------------------------

export interface Gate4Case {
id: string;
kind: "positive" | "negative";
source: string;
segments: readonly { path: string; text: string}[];
expectedCodes: readonly string[];
}

const seg = (path: string, text: string) => ({ path, text});

export const GATE4_CASES: readonly Gate4Case[] = [
{
id: "G4-P01",
kind: "positive",
source: "FinishGate.test.ts（骨組みタイトルの残存）",
segments: [seg("title", "提案のタイトル")],
expectedCodes: ["TEMPLATE_TEXT_REMAINING"],
},
{
id: "G4-P02",
kind: "positive",
source: "FinishGate.test.ts（指示文の例示行の残存）",
segments: [seg("summary.points[0]", "要点の1つ目")],
expectedCodes: ["TEMPLATE_TEXT_REMAINING"],
},
{
id: "G4-P03",
kind: "positive",
source: "FinishGate.test.ts（しますです）",
segments: [seg("sections[0].message", "本提案により、転記作業を自動化しますです。")],
expectedCodes: ["GRAMMAR_POLITENESS_DUPLICATION"],
},
{
id: "G4-P04",
kind: "positive",
source: "FinishGate.test.ts（頻度×期間≠総数）",
segments: [seg("sections[3].message", "月3回開催し、3か月で全6回を実施します")],
expectedCodes: ["SCHEDULE_COUNT_MISMATCH"],
},
{
id: "G4-P05",
kind: "positive",
source: "FinishGate.test.ts（全9回と列挙6件の矛盾）",
segments: [
seg("sections[3].bullets[0].detail", "全9回開催します。第1回は顔合わせ、第2回は基礎、第3回は実践、第4回は応用、第5回は演習、第6回はまとめです"),
],
expectedCodes: ["SCHEDULE_COUNT_MISMATCH"],
},
{
id: "G4-P06",
kind: "positive",
source: "FinishGate.test.ts（810人×5%≠10件）",
segments: [seg("sections[0].bullets[0].detail", "参加者810人、転換率5%で受注見込み10件を見込んでいます")],
expectedCodes: ["PRODUCT_RESULT_MISMATCH"],
},
{
id: "G4-P07",
kind: "positive",
source: "FinishGate.test.ts（価格の無印断定×2）",
segments: [
seg("sections[4].bullets[0].lead", "初期費用は300,000円です"),
seg("sections[4].bullets[1].lead", "月額は50,000円です"),
seg("assumptions[0]", "前提条件を置きます"),
],
expectedCodes: ["ASSUMPTION_NOT_LABELED"],
},
{
id: "G4-N01",
kind: "negative",
source: "FinishGate.test.ts（実タイトル）",
segments: [seg("title", "新サービス導入のご提案")],
expectedCodes: [],
},
{
id: "G4-N02",
kind: "negative",
source: "FinishGate.test.ts（正しい丁寧形）",
segments: [seg("sections[0].message", "本提案により、転記作業を自動化します。")],
expectedCodes: [],
},
{
id: "G4-N03",
kind: "negative",
source: "FinishGate.test.ts（副詞ますます）",
segments: [seg("sections[0].message", "ますます重要性が高まります。")],
expectedCodes: [],
},
{
id: "G4-N04",
kind: "negative",
source: "FinishGate.test.ts（頻度×期間＝総数が整合）",
segments: [seg("sections[3].message", "月3回開催し、3か月で全9回を実施します")],
expectedCodes: [],
},
{
id: "G4-N05",
kind: "negative",
source: "FinishGate.test.ts（列挙と総数が一致）",
segments: [
seg("sections[3].bullets[0].detail", "全3回開催します。第1回は顔合わせ、第2回は実践、第3回はまとめです"),
],
expectedCodes: [],
},
{
id: "G4-N06",
kind: "negative",
source: "FinishGate.test.ts（正しい積・丸め帯域内）",
segments: [seg("sections[0].bullets[0].detail", "参加者810人、転換率5%で受注見込み40件を見込んでいます")],
expectedCodes: [],
},
{
id: "G4-N07",
kind: "negative",
source: "FinishGate.test.ts（仮定明示のある価格）",
segments: [seg("sections[4].bullets[0].lead", "初期費用は30万円（仮定）です")],
expectedCodes: [],
},
];

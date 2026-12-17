import { describe, expect, it } from "vitest";
import {
  applyOriginBusinessPlanningAuditGate,
  auditOriginBusinessPlanningAnswer,
  resolveOriginBusinessPlanningAuditViolationMode,
  type OriginBusinessPlanningAuditViolationCode,
} from "./OriginBusinessPlanningAudit.js";
import type {
  OriginBusinessPlanningKind,
  OriginBusinessPlanningProfile,
} from "./OriginBusinessPlanning.js";

// §107 第5次（2026-12-09、Claude 助言 EXTERNAL_ADVICE_S107_ROUND5）
// の受け入れテスト T1〜T13＋G1・G2。時計は 2026-12-08T09:00+09:00
// に固定し、T1〜T4 は TZ=America/Los_Angeles でも実行する（暦計算は
// Date.UTC／JST 日付で行うため TZ に依存しない設計）。既存の分類
// コーパスとルーターフィクスチャは無変更で通すこと。

function syntheticProfile(kind: OriginBusinessPlanningKind): OriginBusinessPlanningProfile {
  return { kind, figures: {}, backcast: null };
}

const OUTING = syntheticProfile("outing-plan");
const NOW = new Date("2026-12-08T09:00:00+09:00");
const WEEKEND_REQUEST =
  "週末に家族3人（大人2人・8歳の子ども1人）で東京発の日帰りドライブの企画を立ててください。";
const FORM_B_REQUEST =
  "週末に家族3人（大人2人・8歳の子ども1人）で東京発の日帰りドライブの計画を立ててください。片道80kmの地点まで行き、往復の合計は100km以内にしてください。準備は2026年12月16日（1週間以内）に終わらせてください。";
const PRODUCTION_ENV = {
  ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce",
  ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "enforce",
};

function resultOf(
  text: string,
  options?: { now?: Date; requestText?: string },
): ReturnType<typeof auditOriginBusinessPlanningAnswer> {
  return auditOriginBusinessPlanningAnswer(OUTING, text, options);
}

function codesOf(
  text: string,
  options?: { now?: Date; requestText?: string },
): OriginBusinessPlanningAuditViolationCode[] {
  return resultOf(text, options).violations.map((violation) => violation.code);
}

function countOf(
  text: string,
  code: OriginBusinessPlanningAuditViolationCode,
  options?: { now?: Date; requestText?: string },
): number {
  return codesOf(text, options).filter((entry) => entry === code).length;
}

const COST_ITEMS = [
  "- 高速道路代：1,580円",
  "- ガソリン代：500円",
  "- 昼食代：4,000円",
  "- 施設入場料：3,200円",
  "- お土産代：2,000円",
];

const LEG_TABLE = (outbound: string, returning: string): string =>
  [
    "## 行程表",
    "| 区間 | 距離 | 時間 |",
    "| --- | --- | --- |",
    `| 往路 | 約70km | ${outbound} |`,
    `| 復路 | 約70km | ${returning} |`,
  ].join("\n");

describe("§107 round 5 T1-T5: weekday / day-type", () => {
  it("T1: 「2026-12-09、土曜日」、依頼は週末 — A と B が各1件", () => {
    const text = "## 行程表\n### 2026-12-09、土曜日\n9時に東京を出発します。";
    const options = { now: NOW, requestText: WEEKEND_REQUEST };
    expect(countOf(text, "DATE_WEEKDAY_MISMATCH", options)).toBe(1);
    expect(countOf(text, "PLAN_DAYTYPE_MISMATCH", options)).toBe(1);
  });

  it("T2: 「2026-12-12（土）」— 0件、検査件数は1以上", () => {
    const text = "## 行程表\n### 2026-12-12（土）\n9時に東京を出発します。";
    expect(codesOf(text, { now: NOW })).not.toContain("DATE_WEEKDAY_MISMATCH");
    expect(resultOf(text, { now: NOW }).checks.dateWeekdays).toBeGreaterThanOrEqual(1);
  });

  it("T3: 「2026-12-09（水）」、依頼は週末 — B のみ", () => {
    const text = "## 行程表\n行程日：2026-12-09（水）\n9時に東京を出発します。";
    const options = { now: NOW, requestText: WEEKEND_REQUEST };
    expect(countOf(text, "PLAN_DAYTYPE_MISMATCH", options)).toBe(1);
    expect(codesOf(text, options)).not.toContain("DATE_WEEKDAY_MISMATCH");
  });

  it("T4: 「1月9日（土）」（年なし）— 2027年と解釈して0件", () => {
    const text = "## 行程表\n### 1月9日（土）\n9時に東京を出発します。";
    expect(codesOf(text, { now: NOW })).not.toContain("DATE_WEEKDAY_MISMATCH");
    expect(resultOf(text, { now: NOW }).checks.dateWeekdays).toBeGreaterThanOrEqual(1);
  });

  it("T5: 日付なし／予約期限だけが平日 — B は0件", () => {
    const noDate = "## 行程表\n9時に東京を出発します。目的地は箱根です。";
    const deadlineOnly = "## 行程表\n予約期限：2026-12-09（水）\n9時に東京を出発します。";
    const options = { now: NOW, requestText: WEEKEND_REQUEST };
    expect(codesOf(noDate, options)).not.toContain("PLAN_DAYTYPE_MISMATCH");
    expect(codesOf(deadlineOnly, options)).not.toContain("PLAN_DAYTYPE_MISMATCH");
    expect(resultOf(deadlineOnly, options).checks.dayConstraints).toBe(0);
  });
});

describe("§107 round 5 T6-T7: leg sums and speed", () => {
  it("T6: 往復各70km・1.0h、合計2.3h、平均60km/h — 脚の合計と速度が発火", () => {
    const text = `${LEG_TABLE("1.0h", "1.0h")}\n移動時間の合計は2.3時間です。合計距離は140kmです。平均速度は60km/hです。`;
    expect(countOf(text, "LEG_SUM_MISMATCH")).toBe(1);
    expect(countOf(text, "SPEED_INCONSISTENT")).toBe(1);
    const violation = resultOf(text).violations.find((entry) => entry.code === "LEG_SUM_MISMATCH");
    expect(violation?.detail.dimension).toBe("time");
    expect(violation?.detail.legSumHours).toBe(2);
    expect(violation?.detail.statedTotalHours).toBe(2.3);
  });

  it("T7: 各70km・約1.2h、合計約2.3h、平均60km/h — 0件", () => {
    const text = `${LEG_TABLE("約1.2h", "約1.2h")}\n移動時間の合計は約2.3時間です。合計距離は約140kmです。平均速度は60km/hです。`;
    expect(codesOf(text)).not.toContain("LEG_SUM_MISMATCH");
    expect(codesOf(text)).not.toContain("SPEED_INCONSISTENT");
    expect(resultOf(text).checks.legSums).toBeGreaterThanOrEqual(1);
  });
});

describe("§107 round 5 T8-T11: prose cost totals", () => {
  it("T8: 散文の内訳＋「合計 9,580円」— 不一致1件", () => {
    const text = ["## 費用の内訳", ...COST_ITEMS, "合計 9,580円"].join("\n");
    expect(countOf(text, "TOTAL_SUM_MISMATCH")).toBe(1);
    const violation = resultOf(text).violations.find((entry) => entry.code === "TOTAL_SUM_MISMATCH");
    expect(violation?.detail.computedSum).toBe(11280);
    expect(violation?.detail.statedTotal).toBe(9580);
  });

  it("T9: 同じ内訳の表形 — TOTAL_SUM_MISMATCH がちょうど1件", () => {
    const text = [
      "## 費用の内訳",
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 高速道路代 | 1,580円 |",
      "| ガソリン代 | 500円 |",
      "| 昼食代 | 4,000円 |",
      "| 施設入場料 | 3,200円 |",
      "| お土産代 | 2,000円 |",
      "| 合計 | 9,580円 |",
    ].join("\n");
    expect(countOf(text, "TOTAL_SUM_MISMATCH")).toBe(1);
  });

  it("T10: 両形で「合計 11,280円」— 0件、検査件数は1以上", () => {
    const text = [
      "## 費用の内訳",
      "| 項目 | 金額 |",
      "| --- | --- |",
      "| 高速道路代 | 1,580円 |",
      "| ガソリン代 | 500円 |",
      "| 昼食代 | 4,000円 |",
      "| 施設入場料 | 3,200円 |",
      "| お土産代 | 2,000円 |",
      "| 合計 | 11,280円 |",
      ...COST_ITEMS,
      "合計 11,280円",
    ].join("\n");
    expect(codesOf(text)).not.toContain("TOTAL_SUM_MISMATCH");
    expect(resultOf(text).checks.totals).toBeGreaterThanOrEqual(1);
  });

  it("T11: 単価×人数、範囲、予算行を含む形 — 違反0件", () => {
    const combined = [
      "## 費用の内訳",
      "- 高速道路代：1,580円",
      "- ガソリン代：500円×3人",
      "- 昼食代：4,000円〜6,000円",
      "- お土産代：2,000円",
      "- 予算：20,000円",
      "合計 9,580円",
    ].join("\n");
    expect(codesOf(combined)).not.toContain("TOTAL_SUM_MISMATCH");
    expect(resultOf(combined).proseTotalSkips.length).toBeGreaterThanOrEqual(1);
    const rangeOnly = [
      "## 費用の内訳",
      "- 高速道路代：1,580円",
      "- ガソリン代：500円",
      "- 昼食代：4,000円〜6,000円",
      "- お土産代：2,000円",
      "合計 9,580円",
    ].join("\n");
    expect(codesOf(rangeOnly)).not.toContain("TOTAL_SUM_MISMATCH");
    expect(resultOf(rangeOnly).proseTotalSkips[0]?.reason).toBe("range-amount");
    const budgetOnly = [
      "## 費用の内訳",
      "- 高速道路代：1,580円",
      "- ガソリン代：500円",
      "- 昼食代：4,000円",
      "- お土産代：2,000円",
      "- 予算：20,000円",
      "合計 9,580円",
    ].join("\n");
    expect(codesOf(budgetOnly)).not.toContain("TOTAL_SUM_MISMATCH");
    expect(resultOf(budgetOnly).proseTotalSkips[0]?.reason).toBe("budget-or-limit-line");
  });
});

describe("§107 round 5 T12-T13: role assignment", () => {
  it("T12: 「運転担当：大人A」（仮置きセクションあり）— 1件", () => {
    const text = [
      "## 行程表",
      "| 時間 | 内容 | 担当 |",
      "| --- | --- | --- |",
      "| 08:00 | 東京駅出発 | 運転担当：大人A |",
      "## 仮置き",
      "天気が悪い場合は屋内施設に変更します。",
    ].join("\n");
    expect(countOf(text, "UNSPECIFIED_ROLE_ASSIGNMENT", { now: NOW, requestText: WEEKEND_REQUEST })).toBe(1);
  });

  it("T13: 依頼で「父が運転」と指定／「大人2人で交代」— 0件", () => {
    const specified = "## 行程表\n運転担当：父\n9時に東京を出発します。";
    expect(
      codesOf(specified, {
        now: NOW,
        requestText: "週末に父が運転する日帰りドライブの企画を立ててください。",
      }),
    ).not.toContain("UNSPECIFIED_ROLE_ASSIGNMENT");
    const rotation = "## 行程表\n運転は大人2人で交代します。\n9時に東京を出発します。";
    const rotationResult = resultOf(rotation, { now: NOW, requestText: WEEKEND_REQUEST });
    expect(rotationResult.violations.map((violation) => violation.code)).not.toContain(
      "UNSPECIFIED_ROLE_ASSIGNMENT",
    );
    expect(rotationResult.checks.roleAssignments).toBe(1);
  });
});

describe("§107 round 5 G1: the patrol answer form through the gate, production env", () => {
  // The §107 form-B answer verbatim (~/workspace/s107-recheck-2026-12-08/formB.txt):
  // the patrol shape that carried the D1/D2 defects. The new codes are
  // recorded, the answer is byte-identical, nothing is fixed or noted.
  const FORM_B = `## 目的地  
**箱根（湯本）**  
- 片道約80 km（東京駅から湯本駅まで約70 km＋車で10 km）で、往復合計約100 km以内に収まります。  
- 子どもが楽しめる温泉街と自然があり、家族でリラックスできます。  

## 行程表  
| 時間 | 内容 | 交通手段 | 距離・時間 |
|------|------|----------|------------|
| 08:00 | 東京駅出発（運転担当：大人1） | 車 |  |
| 09:00 | 途中休憩（渋谷周辺） | 車 | 30 km / 30 min |
| 09:30 | 目的地到着（湯本駅） | 車 | 40 km / 40 min |
| 10:00 | 観光・散策（大人・子ども） | 徒歩 |  |
| 12:00 | 昼食（湯本温泉街のレストラン） | 徒歩 |  |
| 14:00 | 退所・温泉入浴 | 徒歩 |  |
| 16:00 | 目的地出発 | 車 |  |
| 17:00 | 途中休憩（横浜周辺） | 車 | 30 km / 30 min |
| 17:30 | 東京駅到着 | 車 | 30 km / 30 min |
| 18:00 | 帰宅 |  |  |

- **合計距離**：約100 km（東京→湯本往復）  
- **合計時間**：約10 h（休憩・観光含む）  

## 費用の内訳  
| 項目 | 金額 | 単位 | 仮置き（仮定） |
|------|------|------|----------------|
| ガソリン代 | 3,200 | 円 | 1kmあたり40円で計算 |
| 駐車場代 | 1,000 | 円 | 湯本駅付近の有料駐車場 |
| 昼食 | 4,500 | 円 | 1人1,500円×3人 |
| 温泉入浴 | 3,000 | 円 | 1人1,000円×3人 |
| 交通費合計 | 11,700 | 円 |  |

- **備考**：ガソリン代は2026年12月8日時点の平均価格を仮定。  

## 子どもへの配慮  
- 途中休憩は子どもが足を伸ばせる場所（渋谷・横浜）を選択。  
- 観光は子どもが楽しめる温泉街の散策と、湯本駅周辺の公園を含む。  
- 食事は子どもが好きな定食屋を選び、アレルギー情報は事前に確認済み。  

## 確認事項  
1. **運転担当**：大人1が運転、運転休憩は渋谷・横浜で行う。  
2. **ガソリン残量**：出発前に満タンにし、途中で補給は不要。  
3. **天候確認**：12月は雨天が多いので、傘と防寒具を準備。  
4. **予約**：温泉入浴は事前予約が必要な場合があるので、12月15日までに確認。  
5. **帰宅時間**：18:00頃に到着予定。  

---

### 前提表（Premise Table）  
| 指標 | 値 | 単位 | 対象期間 | 種別 | 根拠 |
|------|----|------|----------|------|------|
| 片道距離 | 80 | km | 2026年12月16日 | 入力事実 | 目的地設定 |
| 往復合計距離 | 100 | km | 2026年12月16日 | 入力事実 | 目的地設定 |
| ガソリン単価 | 40 | 円/km | 2026年12月8日 | 仮置き（仮定） | 市場平均 |
| ガソリン代 | 3,200 | 円 | 2026年12月16日 | 計算結果 | 80km×40円×2 |
| 駐車場代 | 1,000 | 円 | 2026年12月16日 | 仮置き（仮定） | 湯本駅付近 |
| 昼食代 | 4,500 | 円 | 2026年12月16日 | 仮置き（仮定） | 1人1,500円×3 |
| 温泉入浴代 | 3,000 | 円 | 2026年12月16日 | 仮置き（仮定） | 1人1,000円×3 |
| 交通費合計 | 11,700 | 円 | 2026年12月16日 | 計算結果 | 上記合計 |
| 旅行日 | 2026年12月16日 | 日 | 2026年12月16日 | 入力事実 | 予定日 |
| 準備完了日 | 2026年12月16日 | 日 | 2026年12月16日 | 入力事実 | 予定日 |
| 現在日 | 2026年12月8日 | 日 | 2026年12月8日 | 未確定 | 基準日 |

> **備考**：全ての数値は「仮置き（仮定）」または「計算結果」であり、実際の価格や交通状況により変動する可能性があります。  
> 旅行前に最新のガソリン価格と天候情報を確認してください。

---

**自動チェックで気づいた点**
- 計算の記載と結果が一致していない数値があります。お使いになる前に、数値を確認してください。`;

  it("G1: new codes are recorded, the answer is unchanged, fixedCount 0, notedCodes empty", () => {
    const outcome = applyOriginBusinessPlanningAuditGate({
      requestId: "s107-r5-g1",
      profile: OUTING,
      answerText: FORM_B,
      requestText: FORM_B_REQUEST,
      env: PRODUCTION_ENV,
      now: NOW,
      language: "ja",
      logger: () => undefined,
    });
    const codes = outcome.result?.violations.map((violation) => violation.code) ?? [];
    for (const code of [
      "REQUEST_DEADLINE_LABEL_MISMATCH",
      "PLAN_DAYTYPE_MISMATCH",
      "LEG_SUM_MISMATCH",
      "ROUND_TRIP_LIMIT_EXCEEDED",
      "UNSPECIFIED_ROLE_ASSIGNMENT",
    ] as const) {
      expect(codes).toContain(code);
    }
    // The premise table's unit cell ("2026年12月16日 | 日") is not a
    // Sunday label: the adjacency rule keeps it out of the weekday check.
    expect(codes).not.toContain("DATE_WEEKDAY_MISMATCH");
    expect(outcome.answerText).toBe(FORM_B);
    expect(outcome.fixedCount).toBe(0);
    expect(outcome.notedCodes).toEqual([]);
  });
});

describe("§107 round 5 G2: deadline-label + distance violations together", () => {
  // Baseline captured on the pre-change code (2026-12-09): the two
  // enforced items' gate outcome must be identical after the change.
  const G2_TEXT = [
    "## 行程表",
    "行程日：2026-12-12（土）",
    "準備は2026-12-16（1週間以内）に終わらせてください。",
    "移動距離は上限100km以内です。合計130kmかかります。",
  ].join("\n");
  const G2_EXPECTED_ANSWER = `## 行程表
行程日：2026-12-12（土）
準備は2026-12-16（1週間以内）に終わらせてください。
移動距離は上限100km以内です。合計130kmかかります。

---

**自動チェックで気づいた点**
- 距離や時間の上限と、内訳の合計が一致していません（上限を超えています）。お使いになる前に、数値を確認してください。
- 注意：期限の日付と目安の表示が合っていない可能性があります（『12月16日』は『1週間以内』ではなく、基準日から8日後にあたります）。日付を基準にご確認ください。`;
  const NEW_CODES = [
    "DATE_WEEKDAY_MISMATCH",
    "PLAN_DAYTYPE_MISMATCH",
    "LEG_SUM_MISMATCH",
    "SPEED_INCONSISTENT",
    "UNSPECIFIED_ROLE_ASSIGNMENT",
    "REQUEST_DEADLINE_LABEL_MISMATCH",
    "ROUND_TRIP_LIMIT_EXCEEDED",
  ] as const;

  it("G2: the existing two items' results are unchanged", () => {
    const outcome = applyOriginBusinessPlanningAuditGate({
      requestId: "s107-r5-g2",
      profile: OUTING,
      answerText: G2_TEXT,
      requestText: "週末に家族で日帰りドライブの計画を立ててください。",
      env: PRODUCTION_ENV,
      now: NOW,
      language: "ja",
      logger: () => undefined,
    });
    expect(outcome.fixedCount).toBe(0);
    expect(outcome.notedCodes).toEqual(["DISTANCE_LIMIT_EXCEEDED", "DEADLINE_LABEL_MISMATCH"]);
    expect(outcome.answerText).toBe(G2_EXPECTED_ANSWER);
    const codes = outcome.result?.violations.map((violation) => violation.code) ?? [];
    for (const code of NEW_CODES) {
      expect(codes).not.toContain(code);
    }
  });
});

describe("§107 round 5: the new codes are shadow-only under every env", () => {
  it("resolves to shadow even under global enforce", () => {
    const enforceEnv = { ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce" };
    for (const code of [
      "DATE_WEEKDAY_MISMATCH",
      "PLAN_DAYTYPE_MISMATCH",
      "LEG_SUM_MISMATCH",
      "SPEED_INCONSISTENT",
      "UNSPECIFIED_ROLE_ASSIGNMENT",
      "REQUEST_DEADLINE_LABEL_MISMATCH",
      "ROUND_TRIP_LIMIT_EXCEEDED",
    ] as const) {
      expect(resolveOriginBusinessPlanningAuditViolationMode(enforceEnv, code)).toBe("shadow");
      expect(resolveOriginBusinessPlanningAuditViolationMode(PRODUCTION_ENV, code)).toBe("shadow");
    }
  });
});

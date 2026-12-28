import { describe, expect, it } from "vitest";
import {
  appendFailureToLog,
  breakdownSumsToTotal,
  buildChatFailureLogEntry,
  cleanWeeklyQualityAnswer,
  weeklyQualityCleanupMayArm,
} from "./originWeeklyQuality.js";

const Q3 = [
  "家族3人・予算3万円のドライブ企画です。",
  "- ガソリン・高速：6,000円",
  "- 食事：7,000円",
  "- 入場料：8,000円",
  "- 駐車場：3,000円",
  "- お土産：6,000円",
  "合計：30,000円",
  "未実行の開示：上記のコードは実行していません。",
  "自動チェックで、合計や内訳など、確認したい点が本文に見当たりませんでした。",
].join("\n");

describe("weekly quality cleanup (2026-12-28 major 2)", () => {
  it("removes the unrelated disclosure and the false auto-check note", () => {
    const result = cleanWeeklyQualityAnswer({ requestText: "家族3人で予算3万円のドライブ企画を立てて", answerText: Q3 });
    expect(result.text).not.toContain("未実行の開示");
    expect(result.text).not.toContain("見当たりません");
    expect(result.text).toContain("合計：30,000円");
    expect([...result.removed].sort()).toEqual(["false-auto-check-note-removed", "unrelated-code-disclosure-removed"]);
  });

  it("keeps the not-executed disclosure on code answers", () => {
    const answer = "## 改善コード\n```python\nprint(1)\n```\n## 未実行の開示\n上記のコードは実行していません。";
    const result = cleanWeeklyQualityAnswer({ requestText: "このコードをレビューして", answerText: answer });
    expect(result.text).toBe(answer);
    expect(result.removed).toEqual([]);
  });

  it("keeps the auto-check note when the breakdown does not sum to the total", () => {
    const answer = "- A：6,000円\n- B：7,000円\n合計：30,000円\n自動チェックで、合計や内訳など、確認したい点が本文に見当たりませんでした。";
    expect(breakdownSumsToTotal(answer)).toBe(false);
    const result = cleanWeeklyQualityAnswer({ requestText: "予算の内訳を出して", answerText: answer });
    expect(result.text).toContain("見当たりません");
  });

  it("arms streaming buffering only for budget/planning requests", () => {
    expect(weeklyQualityCleanupMayArm("家族3人で予算3万円のドライブ企画を立てて")).toBe(true);
    expect(weeklyQualityCleanupMayArm("東京スカイツリーの高さは？出典も教えて")).toBe(false);
    expect(weeklyQualityCleanupMayArm("予算計算のコードを書いて")).toBe(false);
  });
});

describe("persistent failure log entry (2026-12-28 major 1)", () => {
  it("persists across later sends without duplication", () => {
    const entry = buildChatFailureLogEntry({ id: "a-1", code: "PROVIDER_TIMEOUT" });
    expect(entry.deliveryState).toBe("error");
    expect(entry.retryable).toBe(true);
    expect(entry.content).toContain("もう一度");
    const log = appendFailureToLog([{ id: "u-1" }], entry);
    const afterNextSend = [...log, { id: "u-2" }, { id: "a-2" }];
    expect(afterNextSend.some((m) => m.id === "a-1")).toBe(true);
    expect(appendFailureToLog(log, entry)).toHaveLength(log.length);
  });

  it("uses the caller-localized plain reason when given", () => {
    const entry = buildChatFailureLogEntry({ id: "a-2", code: null, content: "通信が切れてしまい、回答を受け取れませんでした。" });
    expect(entry.content).toContain("通信が切れて");
  });

  it("unknown failure code gets a plain reason, never the generic-only error", () => {
    const entry = buildChatFailureLogEntry({ id: "a-9", code: null });
    expect(entry.content).toContain("入力した内容は残っています");
    expect(entry.content).not.toBe("エラーが発生しました。再度お試しください。");
  });
});

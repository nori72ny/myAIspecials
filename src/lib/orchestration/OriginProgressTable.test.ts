import { describe, expect, it } from "vitest";
import {
  analyzeProgressTable,
  PROGRESS_STALL_THRESHOLD_DAYS_PROVISIONAL,
  type ProgressItemInput,
} from "./OriginProgressTable.js";

// Hand-computed fixtures: every expected figure below was derived by
// hand from the fixture inputs (day counts are plain calendar
// differences against the fixed "today", 2026-11-30), so the tests
// pin the model to independent values, not to itself.

const TODAY = "2026-11-30";

const ITEMS: ProgressItemInput[] = [
  // a: due today, updated yesterday -> stall 1, overdue 0, due today.
  { id: "a", title: "資料作成", owner: "田中", dueDate: "2026-11-30", status: "in-progress", nextAction: "見積を確認", lastUpdatedDate: "2026-11-29" },
  // b: due 2026-11-25 (5 days over), updated 2026-11-20 (10 days ago) -> stalled + overdue.
  { id: "b", title: "契約手続き", owner: "佐藤", dueDate: "2026-11-25", status: "in-progress", nextAction: "先方へ連絡", lastUpdatedDate: "2026-11-20" },
  // c: updated 2026-11-23 -> stall exactly 7 = threshold -> NOT stalled. Due in the future.
  { id: "c", title: "棚卸し", owner: "田中", dueDate: "2026-12-10", status: "not-started", nextAction: "着手準備", lastUpdatedDate: "2026-11-23" },
  // d: updated 2026-11-22 -> stall 8 > threshold -> stalled. Due 2026-11-23 -> 7 days over.
  { id: "d", title: "承認申請", owner: "鈴木", dueDate: "2026-11-23", status: "on-hold", nextAction: "承認待ちの確認", lastUpdatedDate: "2026-11-22" },
  // e: completed long ago and past its due date -> terminal: never stalled, never overdue.
  { id: "e", title: "請求書発行", owner: "田中", dueDate: "2026-11-01", status: "completed", lastUpdatedDate: "2026-10-01" },
  // f: cancelled with nothing else -> only the always-required columns are missing.
  { id: "f", title: "中止した企画", status: "cancelled" },
  // g: open item with no usable fields at all -> every field missing, nothing derivable.
  { id: "g", title: "未定の作業", status: "in-progress" },
  // h: open item whose dates are present but malformed -> invalid, not missing.
  { id: "h", title: "日付が壊れた作業", owner: "高橋", dueDate: "2026-13-40", status: "in-progress", nextAction: "再送する", lastUpdatedDate: "not-a-date" },
];

describe("analyzeProgressTable", () => {
  it("computes per-item stall/overdue figures with exact hand-computed values", () => {
    const result = analyzeProgressTable(ITEMS, { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(result.items.map((item) => [item.id, item]));

    const a = byId.get("a")!;
    expect(a.stallDays).toBe(1); // 11-30 minus 11-29
    expect(a.isStalled).toBe(false);
    expect(a.overdueDays).toBe(0); // due today
    expect(a.isOverdue).toBe(false);
    expect(a.isDueToday).toBe(true);
    expect(a.missingFields).toEqual([]);
    expect(a.invalidFields).toEqual([]);

    const b = byId.get("b")!;
    expect(b.stallDays).toBe(10); // 11-30 minus 11-20
    expect(b.isStalled).toBe(true);
    expect(b.overdueDays).toBe(5); // 11-30 minus 11-25
    expect(b.isOverdue).toBe(true);

    const c = byId.get("c")!;
    expect(c.stallDays).toBe(7); // exactly the threshold
    expect(c.isStalled).toBe(false);
    expect(c.overdueDays).toBeNull(); // due date is in the future
    expect(c.isOverdue).toBe(false);
    expect(c.isDueToday).toBe(false);

    const d = byId.get("d")!;
    expect(d.stallDays).toBe(8); // threshold + 1
    expect(d.isStalled).toBe(true);
    expect(d.overdueDays).toBe(7); // 11-30 minus 11-23
    expect(d.isOverdue).toBe(true);

    const e = byId.get("e")!;
    expect(e.stallDays).toBeNull(); // terminal: not applicable
    expect(e.overdueDays).toBeNull();
    expect(e.isStalled).toBe(false);
    expect(e.isOverdue).toBe(false);
    // nextAction is not required for terminal items.
    expect(e.missingFields).toEqual([]);

    const f = byId.get("f")!;
    expect(f.missingFields).toEqual(["owner", "dueDate"]);
    expect(f.stallDays).toBeNull();
    expect(f.overdueDays).toBeNull();

    const g = byId.get("g")!;
    expect(g.missingFields).toEqual(["owner", "dueDate", "nextAction", "lastUpdatedDate"]);
    expect(g.stallDays).toBeNull();
    expect(g.overdueDays).toBeNull();
    expect(g.isStalled).toBe(false);
    expect(g.isOverdue).toBe(false);

    const h = byId.get("h")!;
    expect(h.missingFields).toEqual([]);
    expect(h.invalidFields).toEqual(["dueDate", "lastUpdatedDate"]);
    expect(h.dueDate).toBeNull();
    expect(h.lastUpdatedDate).toBeNull();
    expect(h.stallDays).toBeNull();
    expect(h.overdueDays).toBeNull();
  });

  it("aggregates by status and extracts the stalled / overdue lists, worst first", () => {
    const result = analyzeProgressTable(ITEMS, { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { summary } = result;
    expect(summary.asOfDate).toBe(TODAY);
    expect(summary.totalCount).toBe(8);
    expect(summary.countsByStatus).toEqual({
      "not-started": 1, // c
      "in-progress": 4, // a, b, g, h
      "on-hold": 1, // d
      completed: 1, // e
      cancelled: 1, // f
    });
    expect(summary.openCount).toBe(6); // all but e, f
    expect(summary.stalledCount).toBe(2); // b, d
    expect(summary.overdueCount).toBe(2); // b, d
    expect(summary.stalledAndOverdueCount).toBe(2);
    expect(summary.dueTodayCount).toBe(1); // a
    expect(summary.stallUnknownCount).toBe(2); // g, h (f is terminal, excluded)
    expect(summary.overdueUnknownCount).toBe(2); // g, h
    expect(summary.itemsWithMissingFieldsCount).toBe(2); // f, g
    expect(summary.itemsWithInvalidFieldsCount).toBe(1); // h
    expect(summary.stallThresholdDays).toBe(PROGRESS_STALL_THRESHOLD_DAYS_PROVISIONAL);
    expect(summary.stallThresholdProvisional).toBe(true);

    // Stalled: stall days descending -> b (10) before d (8).
    expect(result.stalledItems.map((item) => item.id)).toEqual(["b", "d"]);
    // Overdue: overdue days descending -> d (7) before b (5).
    expect(result.overdueItems.map((item) => item.id)).toEqual(["d", "b"]);

    // Self-verification: every check diff is exactly zero.
    expect(result.verified).toBe(true);
    for (const check of result.checks) expect(check.diff, check.name).toBe(0);
  });

  it("pins the stall threshold boundary: at the threshold is not stalled, one day past it is", () => {
    const result = analyzeProgressTable([
      { id: "at", title: "閾値ちょうど", status: "in-progress", lastUpdatedDate: "2026-11-23" }, // 7 days
      { id: "past", title: "閾値超え", status: "in-progress", lastUpdatedDate: "2026-11-22" }, // 8 days
    ], { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items[0].stallDays).toBe(7);
    expect(result.items[0].isStalled).toBe(false);
    expect(result.items[1].stallDays).toBe(8);
    expect(result.items[1].isStalled).toBe(true);
    expect(result.summary.stalledCount).toBe(1);
  });

  it("pins the due-date boundary: due today is 0 days over, due yesterday is 1 day over", () => {
    const result = analyzeProgressTable([
      { id: "today", title: "本日期限", status: "in-progress", dueDate: "2026-11-30" },
      { id: "yesterday", title: "昨日期限", status: "in-progress", dueDate: "2026-11-29" },
      { id: "tomorrow", title: "明日期限", status: "in-progress", dueDate: "2026-12-01" },
    ], { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items[0].overdueDays).toBe(0);
    expect(result.items[0].isOverdue).toBe(false);
    expect(result.items[0].isDueToday).toBe(true);
    expect(result.items[1].overdueDays).toBe(1);
    expect(result.items[1].isOverdue).toBe(true);
    expect(result.items[2].overdueDays).toBeNull();
    expect(result.items[2].isOverdue).toBe(false);
    expect(result.summary.dueTodayCount).toBe(1);
    expect(result.summary.overdueCount).toBe(1);
  });

  it("handles an empty table", () => {
    const result = analyzeProgressTable([], { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.totalCount).toBe(0);
    expect(result.summary.countsByStatus).toEqual({
      "not-started": 0, "in-progress": 0, "on-hold": 0, completed: 0, cancelled: 0,
    });
    expect(result.summary.openCount).toBe(0);
    expect(result.summary.stalledCount).toBe(0);
    expect(result.summary.overdueCount).toBe(0);
    expect(result.items).toEqual([]);
    expect(result.stalledItems).toEqual([]);
    expect(result.overdueItems).toEqual([]);
    expect(result.verified).toBe(true);
  });

  it("honours a stall threshold override and stops labelling it provisional", () => {
    const items: ProgressItemInput[] = [
      { id: "s10", title: "停滞10日", status: "in-progress", lastUpdatedDate: "2026-11-20" }, // stall 10
      { id: "s11", title: "停滞11日", status: "in-progress", lastUpdatedDate: "2026-11-19" }, // stall 11
    ];
    const result = analyzeProgressTable(items, { today: TODAY, stallThresholdDays: 10 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.stallThresholdDays).toBe(10);
    expect(result.summary.stallThresholdProvisional).toBe(false);
    expect(result.items[0].isStalled).toBe(false); // 10 does not exceed 10
    expect(result.items[1].isStalled).toBe(true); // 11 exceeds 10
    expect(result.summary.stalledCount).toBe(1);
  });

  it("falls back to the provisional default when the override is unusable", () => {
    for (const bad of [-1, 2.5, Number.NaN]) {
      const result = analyzeProgressTable([], { today: TODAY, stallThresholdDays: bad });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.summary.stallThresholdDays).toBe(PROGRESS_STALL_THRESHOLD_DAYS_PROVISIONAL);
      expect(result.summary.stallThresholdProvisional).toBe(true);
    }
  });

  it("orders equal-severity list entries by id so output is deterministic", () => {
    const result = analyzeProgressTable([
      { id: "z2", title: "同点2", status: "in-progress", lastUpdatedDate: "2026-11-20", dueDate: "2026-11-20" },
      { id: "z1", title: "同点1", status: "in-progress", lastUpdatedDate: "2026-11-20", dueDate: "2026-11-20" },
    ], { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stalledItems.map((item) => item.id)).toEqual(["z1", "z2"]);
    expect(result.overdueItems.map((item) => item.id)).toEqual(["z1", "z2"]);
  });

  it("clamps a future last-update date to zero stall days instead of going negative", () => {
    const result = analyzeProgressTable([
      { id: "future", title: "未来の更新日", status: "in-progress", lastUpdatedDate: "2026-12-05" },
    ], { today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items[0].stallDays).toBe(0);
    expect(result.items[0].isStalled).toBe(false);
  });

  it("treats real leap dates as valid and impossible dates as invalid", () => {
    const leap = analyzeProgressTable([
      { id: "leap", title: "うるう日", status: "in-progress", dueDate: "2024-02-29" },
    ], { today: "2024-03-01" });
    expect(leap.ok).toBe(true);
    if (!leap.ok) return;
    expect(leap.items[0].overdueDays).toBe(1); // 2024-03-01 minus 2024-02-29
    expect(leap.items[0].invalidFields).toEqual([]);

    const impossible = analyzeProgressTable([
      { id: "bad", title: "存在しない日", status: "in-progress", dueDate: "2026-02-29" },
    ], { today: TODAY });
    expect(impossible.ok).toBe(true);
    if (!impossible.ok) return;
    expect(impossible.items[0].invalidFields).toEqual(["dueDate"]);
    expect(impossible.items[0].overdueDays).toBeNull();
  });

  it("returns reason codes for structurally unusable input instead of throwing", () => {
    expect(analyzeProgressTable([], { today: "2026-02-30" })).toEqual({ ok: false, reason: "INVALID_AS_OF_DATE" });
    expect(analyzeProgressTable([], { today: "" })).toEqual({ ok: false, reason: "INVALID_AS_OF_DATE" });
    expect(analyzeProgressTable([], { today: "11/30/2026" })).toEqual({ ok: false, reason: "INVALID_AS_OF_DATE" });
    expect(
      analyzeProgressTable([{ id: " ", title: "x", status: "in-progress" }], { today: TODAY }),
    ).toEqual({ ok: false, reason: "ITEM_ID_MISSING" });
    expect(
      analyzeProgressTable([{ id: "x", title: " ", status: "in-progress" }], { today: TODAY }),
    ).toEqual({ ok: false, reason: "ITEM_TITLE_MISSING" });
    expect(
      analyzeProgressTable([{ id: "x", title: "x", status: "doing" as ProgressItemInput["status"] }], { today: TODAY }),
    ).toEqual({ ok: false, reason: "ITEM_STATUS_INVALID" });
  });
});

import { describe, expect, it } from "vitest";
import {
  classifyOriginReviewOutcome,
  findOriginReviewEmptyBodyStage,
  sanitizeOriginReviewStageRecord,
} from "./originReviewStageTrace.js";
import type { OriginReviewStageRecord } from "./originReviewStageTrace.js";

describe("originReviewStageTrace", () => {
  it("drops body and prompt fields, keeps only stage facts", () => {
    const record = sanitizeOriginReviewStageRecord({
      executionId: "exec-1",
      stage: "unit",
      ok: true,
      count: 3,
      bodyLength: 575,
      finishReason: "stop",
      body: "secret code body",
      prompt: "secret prompt",
    });
    expect(record).toEqual({
      executionId: "exec-1",
      stage: "unit",
      ok: true,
      count: 3,
      bodyLength: 575,
      finishReason: "stop",
    });
    expect(JSON.stringify(record)).not.toContain("secret");
  });

  it("rejects unknown stage and unsafe execution id", () => {
    expect(
      sanitizeOriginReviewStageRecord({
        executionId: "exec 1; drop",
        stage: "unit",
        ok: true,
      }),
    ).toBeNull();
    expect(
      sanitizeOriginReviewStageRecord({
        executionId: "exec-1",
        stage: "elsewhere",
        ok: true,
      }),
    ).toBeNull();
  });

  it("pinpoints the stage where the body became empty", () => {
    const rec = (
      stage: OriginReviewStageRecord["stage"],
      bodyLength: number,
    ): OriginReviewStageRecord => ({
      executionId: "exec-1",
      stage,
      ok: bodyLength > 0,
      count: 1,
      bodyLength,
    });
    expect(
      findOriginReviewEmptyBodyStage([
        rec("intake", 387),
        rec("split", 387),
        rec("unit", 575),
        rec("aggregate", 0),
        rec("respond", 0),
      ]),
    ).toBe("aggregate");
    expect(
      findOriginReviewEmptyBodyStage([rec("intake", 10), rec("display", 20)]),
    ).toBeNull();
  });

  it("classifies the four outcomes; whitespace body is failure", () => {
    expect(
      classifyOriginReviewOutcome({
        body: "  \n ",
        findingsCount: 0,
        unverifiedRangeCount: 0,
        nothingReviewed: false,
      }),
    ).toBe("failed");
    expect(
      classifyOriginReviewOutcome({
        body: "指摘なし",
        findingsCount: 0,
        unverifiedRangeCount: 1,
        nothingReviewed: false,
      }),
    ).toBe("partially-unverified");
    expect(
      classifyOriginReviewOutcome({
        body: "指摘なし",
        findingsCount: 0,
        unverifiedRangeCount: 0,
        nothingReviewed: false,
      }),
    ).toBe("no-findings");
    expect(
      classifyOriginReviewOutcome({
        body: "- [high] L1",
        findingsCount: 1,
        unverifiedRangeCount: 0,
        nothingReviewed: false,
      }),
    ).toBe("findings");
    expect(
      classifyOriginReviewOutcome({
        body: "レビュー失敗",
        findingsCount: 0,
        unverifiedRangeCount: 2,
        nothingReviewed: true,
      }),
    ).toBe("failed");
  });
});

import { describe, expect, it } from "vitest";
import {
  ORIGIN_SPLIT_REVIEW_BUDGET,
  ORIGIN_SPLIT_REVIEW_INSTRUCTION,
  buildOriginSplitReviewBatchPrompt,
  buildOriginSplitReviewPlan,
  decideOriginSplitReview,
  estimateOriginSplitReviewTokens,
  estimateOriginSplitReviewWorstCaseNeurons,
  renderOriginSplitReview,
  runOriginSplitReview,
} from "./originSplitReview.js";
import type { OriginSplitReviewUnitRunner } from "./originSplitReview.js";
import {
  aggregateReviewResults,
  buildSplitReviewPlan,
} from "./originSplitReviewPlanner.js";
import type { SplitReviewPlan } from "./originSplitReviewPlanner.js";

function fn(name: string, lines = 12): string {
  const body = Array.from(
    { length: lines },
    (_, i) => `  const v${i} = input + ${i} * 12345; // padding padding`,
  ).join("\n");
  return `export function ${name}(input: number): number {\n${body}\n  return input;\n}`;
}

function smallPlan(count: number): SplitReviewPlan {
  const code = Array.from({ length: count }, (_, i) => fn(`f${i}`)).join("\n\n");
  const plan = buildSplitReviewPlan(code, {
    maxInputTokens: 320,
    instructionTokens: 50,
    framingTokensPerChunk: 10,
    maxFindingsPerBatch: 5,
  });
  expect(plan.batches.length).toBeGreaterThanOrEqual(count);
  return plan;
}

const okBody = (line: number, kind = "bug"): string =>
  JSON.stringify({
    findings: [
      {
        location: { startLine: line, endLine: line },
        kind,
        severity: "high",
        evidence: `line ${line} evidence`,
      },
    ],
  });
const emptyFindings = JSON.stringify({ findings: [] });

describe("originSplitReview budgets and gate", () => {
  it("fixes §4 budget constants and keeps the instruction inside budget", () => {
    expect(ORIGIN_SPLIT_REVIEW_BUDGET.maxInputTokensPerBatch).toBe(2_000);
    expect(ORIGIN_SPLIT_REVIEW_BUDGET.maxOutputTokensPerBatch).toBe(1_024);
    expect(ORIGIN_SPLIT_REVIEW_BUDGET.maxBatchesPerRequest).toBe(6);
    expect(ORIGIN_SPLIT_REVIEW_BUDGET.maxConcurrency).toBe(2);
    expect(
      estimateOriginSplitReviewTokens(ORIGIN_SPLIT_REVIEW_INSTRUCTION),
    ).toBeLessThanOrEqual(ORIGIN_SPLIT_REVIEW_BUDGET.instructionTokenBudget);
  });

  it("worst-case neuron estimate stays bounded for a full plan", () => {
    const plan = smallPlan(8);
    const neurons = estimateOriginSplitReviewWorstCaseNeurons(plan);
    expect(neurons).toBeGreaterThan(0);
    expect(neurons).toBeLessThanOrEqual(280);
    expect(neurons).toBeLessThan(ORIGIN_SPLIT_REVIEW_BUDGET.neuronStopLinePerDay);
  });

  it("gate refuses disabled, non-review, no-code and single-small (E-05 shape)", () => {
    const small = "def order_totals(rows):\n    return sum(r[1] for r in rows)";
    const plan = buildOriginSplitReviewPlan(small);
    const base = { enabled: true, classification: "review", code: small, plan };
    expect(decideOriginSplitReview({ ...base, enabled: false }).reason).toBe("disabled");
    expect(decideOriginSplitReview({ ...base, classification: "chat" }).reason).toBe(
      "not-review-classification",
    );
    expect(decideOriginSplitReview({ ...base, code: "  " }).reason).toBe("no-code");
    expect(decideOriginSplitReview(base)).toEqual({
      useSplit: false,
      reason: "single-small-batch",
    });
  });

  it("gate accepts a large multi-function review and refuses a non-viable plan", () => {
    const code = Array.from({ length: 6 }, (_, i) => fn(`big${i}`, 40)).join("\n\n");
    const plan = buildOriginSplitReviewPlan(code);
    expect(plan.batches.length).toBeGreaterThanOrEqual(2);
    expect(
      decideOriginSplitReview({ enabled: true, classification: "security", code, plan }),
    ).toEqual({ useSplit: true, reason: "split" });
    const broken = buildSplitReviewPlan(code, {
      maxInputTokens: 100,
      instructionTokens: 500,
    });
    expect(
      decideOriginSplitReview({ enabled: true, classification: "review", code, plan: broken })
        .reason,
    ).toBe("plan-not-viable");
  });

  it("batch prompt carries original line numbers and only its own chunks", () => {
    const plan = smallPlan(3);
    const prompt = buildOriginSplitReviewBatchPrompt(plan.batches[1]!);
    const chunk = plan.batches[1]!.chunks[0]!;
    expect(prompt).toContain(`L${chunk.startLine}:`);
    expect(prompt).toContain(chunk.name);
    expect(prompt).not.toContain(plan.batches[0]!.chunks[0]!.name);
  });
});

describe("originSplitReview execution contract", () => {
  it("complete: all units ok, findings aggregated, render claims full review", async () => {
    const plan = smallPlan(3);
    const runner: OriginSplitReviewUnitRunner = async (batch) => ({
      kind: "body",
      body: okBody(batch.chunks[0]!.startLine),
    });
    const { aggregate, units } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("complete");
    expect(aggregate.unreviewedRanges).toEqual([]);
    expect(aggregate.finalCount).toBe(plan.batches.length);
    expect(units.every((u) => u.attempts === 1 && !u.finalErrorCode)).toBe(true);
    const rendered = renderOriginSplitReview(aggregate);
    expect(rendered).toContain("レビュー完了");
    expect(rendered).not.toContain("未確認の範囲");
  });

  it("partial: one unit failure is isolated and its range disclosed", async () => {
    const plan = smallPlan(3);
    const runner: OriginSplitReviewUnitRunner = async (batch) =>
      batch.id === plan.batches[1]!.id
        ? { kind: "error", errorCode: "UPSTREAM_500", retryable: false }
        : { kind: "body", body: okBody(batch.chunks[0]!.startLine) };
    const { aggregate } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("partial");
    expect(aggregate.finalCount).toBe(plan.batches.length - 1);
    expect(aggregate.unreviewedRanges.length).toBeGreaterThan(0);
    expect(aggregate.unreviewedRanges[0]!.reasonCode).toBe("UPSTREAM_500");
    const rendered = renderOriginSplitReview(aggregate);
    expect(rendered).toContain("部分レビュー");
    expect(rendered).toContain("未確認の範囲");
    expect(rendered).not.toContain("UPSTREAM_500");
    expect(rendered).not.toContain("レビュー完了");
  });

  it("failed: all units fail, render is non-empty and never claims no problems", async () => {
    const plan = smallPlan(2);
    const runner: OriginSplitReviewUnitRunner = async () => ({
      kind: "error",
      errorCode: "UPSTREAM_500",
      retryable: false,
    });
    const { aggregate } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("failed");
    expect(aggregate.reviewedChunkCount).toBe(0);
    const rendered = renderOriginSplitReview(aggregate);
    expect(rendered.trim().length).toBeGreaterThan(0);
    expect(rendered).toContain("レビュー失敗");
    expect(rendered).toContain("「問題なし」とは言えません");
    expect(rendered).not.toContain("対象範囲に指摘はありません");
  });

  it("empty body retries once per unit, then succeeds", async () => {
    const plan = smallPlan(2);
    const runner: OriginSplitReviewUnitRunner = async (batch, attempt) =>
      attempt === 1
        ? { kind: "body", body: "   " }
        : { kind: "body", body: okBody(batch.chunks[0]!.startLine) };
    const { aggregate, units } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("complete");
    expect(units.every((u) => u.attempts === 2)).toBe(true);
  });

  it("persistently empty body fails the unit as EMPTY_BODY, disclosed", async () => {
    const plan = smallPlan(2);
    const runner: OriginSplitReviewUnitRunner = async (batch) =>
      batch.id === plan.batches[0]!.id
        ? { kind: "body", body: "" }
        : { kind: "body", body: emptyFindings };
    const { aggregate, units } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("partial");
    expect(units[0]).toMatchObject({ attempts: 2, finalErrorCode: "EMPTY_BODY" });
    expect(renderOriginSplitReview(aggregate)).toContain("回答が空だったため");
  });

  it("contract violation and non-JSON are not retried and discard only that unit", async () => {
    const plan = smallPlan(3);
    const runner: OriginSplitReviewUnitRunner = async (batch) => {
      if (batch.id === plan.batches[0]!.id) return { kind: "body", body: "not json" };
      if (batch.id === plan.batches[1]!.id) {
        return {
          kind: "body",
          body: JSON.stringify({ findings: [{ kind: "x", severity: "high" }] }),
        };
      }
      return { kind: "body", body: okBody(batch.chunks[0]!.startLine) };
    };
    const { aggregate, units } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("partial");
    expect(units[0]).toMatchObject({ attempts: 1, finalErrorCode: "CONTRACT_VIOLATION" });
    expect(units[1]).toMatchObject({ attempts: 1, finalErrorCode: "CONTRACT_VIOLATION" });
    expect(aggregate.finalCount).toBe(plan.batches.length - 2);
  });

  it("transient errors and runner exceptions retry once", async () => {
    const plan = smallPlan(2);
    const runner: OriginSplitReviewUnitRunner = async (batch, attempt) => {
      if (attempt === 2) return { kind: "body", body: emptyFindings };
      if (batch.id === plan.batches[0]!.id) throw new Error("boom");
      return { kind: "error", errorCode: "TIMEOUT", retryable: true };
    };
    const { aggregate, units } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("complete");
    expect(units.every((u) => u.attempts === 2)).toBe(true);
    expect(renderOriginSplitReview(aggregate)).toContain("対象範囲に指摘はありません");
  });

  it("429 is not retried and stops not-yet-started units unsent", async () => {
    const plan = smallPlan(4);
    const sent: string[] = [];
    const runner: OriginSplitReviewUnitRunner = async (batch) => {
      sent.push(batch.id);
      if (batch.id === plan.batches[0]!.id) {
        return { kind: "error", errorCode: "429" };
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { kind: "body", body: emptyFindings };
    };
    const { aggregate, units } = await runOriginSplitReview(plan, runner);
    expect(sent).not.toContain(plan.batches[2]!.id);
    expect(sent).not.toContain(plan.batches[3]!.id);
    expect(units[0]).toMatchObject({ attempts: 1, finalErrorCode: "RATE_LIMITED" });
    expect(units[2]!.attempts).toBe(0);
    expect(aggregate.status).toBe("partial");
    expect(
      aggregate.unreviewedRanges.some((r) => r.reasonCode === "RATE_LIMITED"),
    ).toBe(true);
  });

  it("batch limit refuses excess units unsent and discloses them plainly", async () => {
    const plan = smallPlan(8);
    const sent: string[] = [];
    const runner: OriginSplitReviewUnitRunner = async (batch) => {
      sent.push(batch.id);
      return { kind: "body", body: emptyFindings };
    };
    const { aggregate } = await runOriginSplitReview(plan, runner);
    expect(sent.length).toBe(ORIGIN_SPLIT_REVIEW_BUDGET.maxBatchesPerRequest);
    expect(aggregate.status).toBe("partial");
    expect(
      aggregate.unreviewedRanges.some((r) => r.reasonCode === "BATCH_LIMIT_EXCEEDED"),
    ).toBe(true);
    const rendered = renderOriginSplitReview(aggregate);
    expect(rendered).toContain("コードを分けて送ると確認できます");
    expect(rendered).not.toContain("BATCH_LIMIT_EXCEEDED");
  });

  it("time budget refuses units unsent instead of truncating silently", async () => {
    const plan = smallPlan(2);
    let calls = 0;
    const runner: OriginSplitReviewUnitRunner = async () => {
      calls += 1;
      return { kind: "body", body: emptyFindings };
    };
    const now = 1_000_000;
    const { aggregate, units } = await runOriginSplitReview(plan, runner, {
      now: () => now,
      startedAtMs: now - ORIGIN_SPLIT_REVIEW_BUDGET.generationDeadlineMs + 5_000,
    });
    expect(calls).toBe(0);
    expect(aggregate.status).toBe("failed");
    expect(units.every((u) => u.finalErrorCode === "TIME_BUDGET_EXHAUSTED")).toBe(true);
  });

  it("passes a bounded per-unit timeout and caps concurrency at 2", async () => {
    const plan = smallPlan(5);
    let active = 0;
    let maxActive = 0;
    const timeouts: number[] = [];
    const runner: OriginSplitReviewUnitRunner = async (_batch, _attempt, timeoutMs) => {
      timeouts.push(timeoutMs);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { kind: "body", body: emptyFindings };
    };
    const { aggregate } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("complete");
    expect(maxActive).toBeLessThanOrEqual(2);
    for (const timeoutMs of timeouts) {
      expect(timeoutMs).toBeGreaterThanOrEqual(
        ORIGIN_SPLIT_REVIEW_BUDGET.minBatchTimeoutMs,
      );
      expect(timeoutMs).toBeLessThanOrEqual(
        ORIGIN_SPLIT_REVIEW_BUDGET.maxBatchTimeoutMs,
      );
    }
  });

  it("zero findings under partial never reads as no problems", async () => {
    const plan = smallPlan(2);
    const runner: OriginSplitReviewUnitRunner = async (batch) =>
      batch.id === plan.batches[0]!.id
        ? { kind: "body", body: emptyFindings }
        : { kind: "error", errorCode: "UPSTREAM_500", retryable: false };
    const { aggregate } = await runOriginSplitReview(plan, runner);
    expect(aggregate.status).toBe("partial");
    expect(aggregate.finalCount).toBe(0);
    const rendered = renderOriginSplitReview(aggregate);
    expect(rendered).toContain("「問題なし」とは言えません");
    expect(rendered).not.toContain("対象範囲に指摘はありません");
  });
});

describe("originSplitReviewPlanner aggregation guard", () => {
  it("an empty plan never aggregates to complete", () => {
    const plan = buildSplitReviewPlan("", {
      maxInputTokens: 2_000,
      instructionTokens: 100,
    });
    const aggregate = aggregateReviewResults(plan, []);
    expect(aggregate.status).not.toBe("complete");
    expect(renderOriginSplitReview(aggregate)).not.toContain("レビュー完了");
  });

  it("an unknown outcome downgrades an otherwise complete aggregation", () => {
    const plan = smallPlan(1);
    const outcomes = plan.batches.map((batch) => ({
      batchId: batch.id,
      status: "ok" as const,
      output: { findings: [] },
    }));
    expect(aggregateReviewResults(plan, outcomes).status).toBe("complete");
    const withUnknown = [
      ...outcomes,
      { batchId: "batch-999", status: "ok" as const, output: { findings: [] } },
    ];
    expect(aggregateReviewResults(plan, withUnknown).status).not.toBe("complete");
  });
});

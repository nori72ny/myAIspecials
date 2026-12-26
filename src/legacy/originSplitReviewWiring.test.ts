import { describe, expect, it, vi } from "vitest";
import {
  decideOriginSplitReviewWiring,
  extractOriginSplitReviewCode,
  resolveOriginSplitReviewMode,
  tryOriginSplitReview,
} from "./originSplitReviewWiring.js";
import { ORIGIN_SPLIT_REVIEW_BUDGET } from "./originSplitReview.js";
import { ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS } from "./originProviderClient.js";

function largeCode(functions = 14): string {
  const parts: string[] = [];
  for (let i = 0; i < functions; i += 1) {
    const body = Array.from(
      { length: 18 },
      (_, j) => `  const v${j} = input + ${j} * ${i + 1}; // step ${j} of handler ${i}`,
    ).join("\n");
    parts.push(`function handler${i}(input) {\n${body}\n  return v0;\n}`);
  }
  return parts.join("\n\n");
}

const largeMessage = `このコードをレビューして\n\n\`\`\`js\n${largeCode()}\n\`\`\``;
const emptyFindings = { kind: "body" as const, body: '{"findings":[]}' };

describe("originSplitReviewWiring", () => {
  it("unit budget sent by the executor equals the planner budget", () => {
    expect(ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS)
      .toBe(ORIGIN_SPLIT_REVIEW_BUDGET.maxOutputTokensPerBatch);
  });

  it("switch is exact-match and defaults OFF", () => {
    expect(resolveOriginSplitReviewMode({})).toBe("off");
    expect(resolveOriginSplitReviewMode({ ORIGIN_SPLIT_REVIEW_MODE: "on" })).toBe("off");
    expect(resolveOriginSplitReviewMode({ ORIGIN_SPLIT_REVIEW_MODE: "shadow" })).toBe("shadow");
    expect(resolveOriginSplitReviewMode({ ORIGIN_SPLIT_REVIEW_MODE: "enforce" })).toBe("enforce");
  });

  it("extracts only fenced code, never guesses prose", () => {
    expect(extractOriginSplitReviewCode("function a() {}")).toBe("");
    expect(extractOriginSplitReviewCode("前\n```js\nconst a = 1;\n```\n後")).toBe("const a = 1;");
  });

  it("off / shadow / non-review / small code never split and never call the runner", async () => {
    const runner = vi.fn(async () => emptyFindings);
    for (const input of [
      { mode: "off" as const, classification: "review", message: largeMessage },
      { mode: "shadow" as const, classification: "review", message: largeMessage },
      { mode: "enforce" as const, classification: "chat", message: largeMessage },
      {
        mode: "enforce" as const,
        classification: "review",
        message: "レビューして\n```py\ndef f(x):\n    return x + 1\n```",
      },
    ]) {
      const result = await tryOriginSplitReview({
        ...input,
        dayNeuronEstimate: 0,
        runner,
      });
      expect(result.decision.useSplit).toBe(false);
      expect(result.text).toBeUndefined();
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it("neuron pre-flight fails closed on unknown or over-line balance", () => {
    const base = { mode: "enforce" as const, classification: "security", message: largeMessage };
    expect(decideOriginSplitReviewWiring(base).reason).toBe("neuron-stop-line");
    expect(
      decideOriginSplitReviewWiring({ ...base, dayNeuronEstimate: 7_900 }).reason,
    ).toBe("neuron-stop-line");
    const ok = decideOriginSplitReviewWiring({ ...base, dayNeuronEstimate: 0 });
    expect(ok.useSplit).toBe(true);
    expect(ok.batchCount).toBeGreaterThanOrEqual(2);
    expect(ok.worstCaseNeurons).toBeGreaterThan(0);
    expect(ok.worstCaseNeurons).toBeLessThanOrEqual(6 * 46);
  });

  it("enforce runs units and renders complete only when every unit succeeds", async () => {
    const runner = vi.fn(
      async (_prompt: string, _timeoutMs: number) => emptyFindings,
    );
    const result = await tryOriginSplitReview({
      mode: "enforce",
      classification: "review",
      message: largeMessage,
      dayNeuronEstimate: 0,
      runner,
    });
    expect(result.status).toBe("complete");
    expect(result.text).toContain("レビュー完了");
    expect(runner.mock.calls.length).toBe(result.decision.batchCount);
    // Unit prompts carry original line numbers and the minimal instruction.
    expect(runner.mock.calls[0][0]).toContain("L1:");
    expect(runner.mock.calls[0][1]).toBeGreaterThanOrEqual(12_000);
    expect(runner.mock.calls[0][1]).toBeLessThanOrEqual(35_000);
  });

  it("a 429 unit stops unstarted units and renders partial/failed with disclosure", async () => {
    let calls = 0;
    const runner = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? emptyFindings
        : { kind: "error" as const, errorCode: "429" };
    });
    const result = await tryOriginSplitReview({
      mode: "enforce",
      classification: "review",
      message: largeMessage,
      dayNeuronEstimate: 0,
      runner,
    });
    expect(result.status).not.toBe("complete");
    expect(result.text).toContain("未確認の範囲");
    expect(result.text).not.toContain("レビュー完了");
    expect(result.units?.length).toBe(result.decision.batchCount);
  });

  it("a throwing runner becomes a unit failure, never an exception", async () => {
    const runner = vi.fn(async () => {
      throw Object.assign(new Error("boom"), { code: "PROVIDER_TIMEOUT" });
    });
    const result = await tryOriginSplitReview({
      mode: "enforce",
      classification: "review",
      message: largeMessage,
      dayNeuronEstimate: 0,
      runner,
    });
    expect(result.status).toBe("failed");
    expect(result.text).toContain("レビュー失敗");
  });
});

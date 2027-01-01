import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ORIGIN_DETAIL_REQUEST_BUDGET_TOKENS,
  ORIGIN_REVIEW_SECURITY_COMPLETION_BUDGET_TOKENS,
  ORIGIN_SYNTHESIS_RICH_SOURCE_BUDGET_TOKENS,
  originCompletionTokenBudget,
  originExplicitDetailRequested,
  originRequestCompletionBudget,
  OriginProviderError,
  type OriginFetch,
  type OriginProviderExecutionRequest,
  type OriginProviderExecutionResult,
} from "./originProviderClient";
import { executeOriginGroqProvider, executeOriginGroqProviderStream } from "./originGroqProviderClient";
import { executeOriginCloudflareProvider, resetOriginCloudflareRouteStateForTests } from "./originCloudflareProviderClient";
import {
  executeOriginProviderWithFailover,
  resetOriginProviderFailoverCircuitForTests,
} from "./originProviderFailover";
import {
  buildOriginCloudflareRoutePlan,
  buildOriginGroqRoutePlan,
  ORIGIN_OPENROUTER_FREE_MODEL,
  type OriginExecutionPlan,
} from "../lib/orchestration/OriginExecutionPolicy";
import { ORIGIN_CLOUDFLARE_FREE_MODEL } from "../lib/orchestration/OriginCloudflareFreeModelCatalog";
import { ORIGIN_GROQ_FREE_MODEL_ID } from "../lib/orchestration/OriginGroqFreeModelCatalog";

// Answer-length package (2026-11-29): the audit found the visible
// answer body was clipped by five separate mechanisms — the "test"
// keyword trap in the budget table, unbounded reasoning spend on
// the Groq direct-chat path, no truncation signal on the Groq
// route, no continuation on the production routes, and flat
// budgets for detail requests and rich-source synthesis. Each
// describe below pins one mechanism's correction.

// Synthetic test fixture only; not a real credential (kept clearly fake on purpose).
const groqFixtureValue = "synthetic-groq-api-key-for-tests-only";
const NOW_MS = Date.parse("2026-12-14T12:00:00.000Z");

const primaryPlan: OriginExecutionPlan = {
  providerId: "openrouter-free",
  providerLabel: "ORIGIN 無料AI",
  modelId: ORIGIN_OPENROUTER_FREE_MODEL,
  taskType: "review",
  freeOnly: true,
  estimatedCostUsd: 0,
  timeoutMs: 30_000,
  requiresOwnerApproval: false,
  reason: "test",
  providerDataPolicy: { allowProviderFallbacks: false, dataCollection: "deny", requireZeroDataRetention: true },
  modelEvidence: { providerId: "openrouter-free", verifiedAt: "2026-11-05T09:30:00.000Z", reviewAfter: "2026-11-15T09:30:00.000Z", sourceUrl: "https://openrouter.ai/google/gemma-4-31b-it:free" },
};

function requestWith(taskType: OriginExecutionPlan["taskType"], content: string, extra: Partial<OriginProviderExecutionRequest> = {}): OriginProviderExecutionRequest {
  return {
    plan: { ...primaryPlan, taskType },
    messages: [{ role: "user", content }],
    systemInstruction: "安全に回答してください。",
    ...extra,
  };
}

describe("answer-length budgets (items 2, 3, 6)", () => {
  it("budgets the 'test' task type in the 4,096 band, not the 2,400 default (item 2)", () => {
    expect(originCompletionTokenBudget("test")).toBe(4_096);
    expect(originRequestCompletionBudget(requestWith("test", "確認してください"))).toBe(4_096);
  });

  it("detects an explicit detail request on the latest user message only (item 3)", () => {
    expect(originExplicitDetailRequested([{ role: "user", content: "詳しく教えてください" }])).toBe(true);
    expect(originExplicitDetailRequested([{ role: "user", content: "詳細を教えてください" }])).toBe(true);
    expect(originExplicitDetailRequested([{ role: "user", content: "くわしく説明して" }])).toBe(true);
    expect(originExplicitDetailRequested([{ role: "user", content: "教えてください" }])).toBe(false);
    // A detail request on an earlier turn does not leak into the next one.
    expect(originExplicitDetailRequested([
      { role: "user", content: "詳しく教えてください" },
      { role: "assistant", content: "承知しました。" },
      { role: "user", content: "ありがとう" },
    ])).toBe(false);
  });

  it("pins genuine review/security to the dedicated 2,048 ceiling, detail request included (E-05 timeout fix)", () => {
    expect(ORIGIN_REVIEW_SECURITY_COMPLETION_BUDGET_TOKENS).toBe(2_048);
    for (const taskType of ["review", "security"] as const) {
      expect(originCompletionTokenBudget(taskType)).toBe(2_048);
      expect(originRequestCompletionBudget(requestWith(taskType, "次のPythonコードをレビューしてください。\n```python\ndef f():\n    return 1\n```"))).toBe(2_048);
      // The ceiling holds even on an explicit detail request, or
      // the 90s-timeout shape (HTTP 504) returns.
      expect(originRequestCompletionBudget(requestWith(taskType, "詳しくレビューしてください。\n```python\ndef f():\n    return 1\n```"))).toBe(2_048);
      // 2026-12-31: an ordinary question carrying only the default
      // "review" label returns to the ordinary 4,096 band.
      expect(originRequestCompletionBudget(requestWith(taskType, "1たす1は何ですか？短く答えてください"))).toBe(4_096);
      // 2027-01-01 (Claude reinspection, 4,096 timeout exposure):
      // the ordinary band is a ceiling, not a target, and an
      // explicit detail request must not lift a non-genuine
      // review/security label to the 6,144 detail band.
      expect(originRequestCompletionBudget(requestWith(taskType, "詳しく教えてください"))).toBe(4_096);
    }
  });

  it("raises explanation/comparison types to 6,144 only on an explicit detail request (item 3)", () => {
    for (const taskType of ["research", "ux", "architecture"] as const) {
      expect(originRequestCompletionBudget(requestWith(taskType, "詳しく教えてください"))).toBe(ORIGIN_DETAIL_REQUEST_BUDGET_TOKENS);
      expect(originRequestCompletionBudget(requestWith(taskType, "教えてください"))).toBe(4_096);
    }
    // Short factual types stay put even when detail is asked for.
    expect(originRequestCompletionBudget(requestWith("current-information", "詳しく教えてください"))).toBe(4_096);
    expect(originRequestCompletionBudget(requestWith("test", "詳しく教えてください"))).toBe(4_096);
    // Already-higher bands are untouched.
    expect(originRequestCompletionBudget(requestWith("implementation", "詳しく教えてください"))).toBe(6_144);
  });

  it("floors the synthesis budget at 6,144 from six sources up, and only there (item 6)", () => {
    expect(originRequestCompletionBudget(requestWith("research", "統合プロンプト", { synthesisSourceCount: 5 }))).toBe(4_096);
    expect(originRequestCompletionBudget(requestWith("research", "統合プロンプト", { synthesisSourceCount: 6 }))).toBe(ORIGIN_SYNTHESIS_RICH_SOURCE_BUDGET_TOKENS);
    expect(originRequestCompletionBudget(requestWith("research", "統合プロンプト", { synthesisSourceCount: 12 }))).toBe(ORIGIN_SYNTHESIS_RICH_SOURCE_BUDGET_TOKENS);
    // The detail keyword rule never reads a synthesis prompt: the
    // built prompt may quote the user's 詳しく without raising a
    // thin packet's budget.
    expect(originRequestCompletionBudget(requestWith("research", "詳しく統合してください", { synthesisSourceCount: 3 }))).toBe(4_096);
    // Required-tool budgets are never rewritten by either rule.
    expect(originRequestCompletionBudget(requestWith("research", "詳しく教えてください", {
      requiredTool: { name: "lookup", description: "test", parameters: {} },
      synthesisSourceCount: 9,
    }))).toBe(8_192);
  });
});

// ---------------------------------------------------------------------------
// Groq route: reasoning bound (item 1), truncation flag (item 4),
// raised budgets at the send (items 3, 6).
// ---------------------------------------------------------------------------

const groqEnv = { GROQ_API_KEY: groqFixtureValue } as NodeJS.ProcessEnv;

function groqPlan(taskType: OriginExecutionPlan["taskType"] = "review"): OriginExecutionPlan {
  const result = buildOriginGroqRoutePlan({ ...primaryPlan, taskType }, { nowMs: NOW_MS });
  if (!result.ok) throw new Error("groq route plan must build inside the evidence window");
  return result.plan;
}

function groqJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function groqSuccessBody(content = "第3経路の回答です。", finishReason = "stop"): Record<string, unknown> {
  return {
    model: ORIGIN_GROQ_FREE_MODEL_ID,
    choices: [{ message: { content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
  };
}

async function captureGroqBody(groqRequest: OriginProviderExecutionRequest, body: unknown = groqSuccessBody()) {
  const fetchMock = vi.fn(async () => groqJson(body)) as unknown as OriginFetch;
  const result = await executeOriginGroqProvider(groqRequest, groqEnv, fetchMock, { nowMs: NOW_MS });
  const calls = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls;
  expect(calls).toHaveLength(1);
  return {
    result,
    body: JSON.parse(String((calls[0] as [string, RequestInit])[1].body)) as { max_tokens: number; reasoning_effort?: string },
  };
}

describe("Groq direct-chat reasoning bound and truncation flag (items 1, 4)", () => {
  const chatRequest: OriginProviderExecutionRequest = {
    plan: groqPlan(),
    messages: [{ role: "user", content: "確認してください" }],
    systemInstruction: "安全に回答してください。",
    groqSystemInstruction: "経路3専用の短縮指示です。",
  };

  it("sends reasoning_effort low to gpt-oss on a direct chat dispatch (item 1)", async () => {
    const { body } = await captureGroqBody(chatRequest);
    expect(body.reasoning_effort).toBe("low");
  });

  it("keeps the unbounded shape for non-chat dispatches: synthesis sends no reasoning_effort (item 1)", async () => {
    const { body } = await captureGroqBody({
      plan: groqPlan("research"),
      messages: [{ role: "user", content: "統合プロンプト" }],
      systemInstruction: "安全に回答してください。",
      synthesisSourceCount: 3,
    });
    expect(body.reasoning_effort).toBeUndefined();
  });

  it("applies the detail raise and the synthesis floor at the send (items 3, 6)", async () => {
    // chatRequest is review: the dedicated 2,048 ceiling holds at
    // the send even on an explicit detail request (E-05 timeout fix).
    const reviewDetail = await captureGroqBody({ ...chatRequest, messages: [{ role: "user", content: "詳しくレビューしてください。\n```python\ndef f():\n    return 1\n```" }] });
    expect(reviewDetail.body.max_tokens).toBe(2_048);
    const detail = await captureGroqBody({
      plan: groqPlan("research"),
      messages: [{ role: "user", content: "詳しく教えてください" }],
      systemInstruction: "安全に回答してください。",
    });
    expect(detail.body.max_tokens).toBe(6_144);
    const richSynthesis = await captureGroqBody({
      plan: groqPlan("research"),
      messages: [{ role: "user", content: "統合プロンプト" }],
      systemInstruction: "安全に回答してください。",
      synthesisSourceCount: 6,
    });
    expect(richSynthesis.body.max_tokens).toBe(6_144);
    const thinSynthesis = await captureGroqBody({
      plan: groqPlan("research"),
      messages: [{ role: "user", content: "統合プロンプト" }],
      systemInstruction: "安全に回答してください。",
      synthesisSourceCount: 5,
    });
    expect(thinSynthesis.body.max_tokens).toBe(4_096);
  });

  it("flags a length finish as truncated and leaves a stop finish unflagged (item 4, blocking)", async () => {
    const cut = await captureGroqBody(chatRequest, groqSuccessBody("途中で切れた回答です。", "length"));
    expect(cut.result.truncated).toBe(true);
    expect(cut.result.text).toBe("途中で切れた回答です。");
    const complete = await captureGroqBody(chatRequest, groqSuccessBody("完了した回答です。", "stop"));
    expect(complete.result.truncated).toBeUndefined();
  });

  it("flags a length finish as truncated on the streaming attempt too (item 4, streaming)", async () => {
    const streamOf = (finishReason: string) => new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ model: ORIGIN_GROQ_FREE_MODEL_ID, choices: [{ delta: { content: "第3経路の回答です。" }, finish_reason: null }] })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ model: ORIGIN_GROQ_FREE_MODEL_ID, choices: [{ delta: {}, finish_reason: finishReason }], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    const runStream = async (finishReason: string) => {
      const fetchMock = vi.fn(async () => new Response(streamOf(finishReason), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }));
      return executeOriginGroqProviderStream(chatRequest, { onDelta: () => undefined }, groqEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    };
    await expect(runStream("length")).resolves.toMatchObject({ truncated: true });
    const stopped = await runStream("stop");
    expect(stopped.truncated).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Cloudflare route: raised budgets at the send (items 3, 6). The
// plan-proof machinery is replicated from the route's own test
// fixtures (synthetic account and tokens).
// ---------------------------------------------------------------------------

const CF_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const CF_PROOF_TOKEN = "cf-proof-token-for-tests-only-0001";
const CF_AI_TOKEN = "cf-ai-token-for-tests-only-0002";
const cfEnabledEnv = {
  ORIGIN_CF_FAILOVER_ENABLED: "true",
  CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT_ID,
  ORIGIN_CF_PROOF_TOKEN: CF_PROOF_TOKEN,
  ORIGIN_CF_AI_TOKEN: CF_AI_TOKEN,
} as NodeJS.ProcessEnv;

function cloudflareJson(result: unknown) {
  return new Response(JSON.stringify({
    success: true,
    result,
    ...(Array.isArray(result) ? {
      result_info: { count: result.length, page: 1, per_page: 20, total_count: result.length },
    } : {}),
    errors: [],
    messages: [],
  }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function cfFullFetch(inference: () => Promise<Response>) {
  return vi.fn(async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes("/ai/run/")) return inference();
    if (target.includes("/workers/account-settings")) return cloudflareJson({ default_usage_model: "bundled" });
    if (target.includes("/subscriptions")) return cloudflareJson([]);
    if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
    throw new Error(`unexpected URL: ${target}`);
  });
}

describe("Cloudflare raised budgets at the send (items 3, 6)", () => {
  beforeEach(() => {
    resetOriginCloudflareRouteStateForTests();
  });

  const cfPlan = (taskType: OriginExecutionPlan["taskType"]): OriginExecutionPlan => {
    const result = buildOriginCloudflareRoutePlan({ ...primaryPlan, taskType }, { nowMs: NOW_MS });
    if (!result.ok) throw new Error("cloudflare route plan must build inside the evidence window");
    return result.plan;
  };

  const captureCfMaxTokens = async (cfRequest: OriginProviderExecutionRequest) => {
    const fetchMock = cfFullFetch(async () => cloudflareJson({
      response: "第2経路の回答です。",
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    }));
    await executeOriginCloudflareProvider(cfRequest, cfEnabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
    const inferenceCall = calls.find((call) => String(call[0]).includes("/ai/run/"));
    return (JSON.parse(String(inferenceCall?.[1]?.body)) as { max_tokens: number }).max_tokens;
  };

  it("sends the dedicated 2,048 review ceiling with or without a detail request (E-05 timeout fix)", async () => {
    await expect(captureCfMaxTokens({
      plan: cfPlan("review"),
      messages: [{ role: "user", content: "詳しくレビューしてください。\n```python\ndef f():\n    return 1\n```" }],
      systemInstruction: "安全に回答してください。",
    })).resolves.toBe(2_048);
    await expect(captureCfMaxTokens({
      plan: cfPlan("review"),
      messages: [{ role: "user", content: "詳しくレビューしてください。\n```python\ndef f():\n    return 1\n```" }],
      systemInstruction: "安全に回答してください。",
    })).resolves.toBe(2_048);
    await expect(captureCfMaxTokens({
      plan: cfPlan("security"),
      messages: [{ role: "user", content: "詳しくレビューしてください。\n```python\ndef f():\n    return 1\n```" }],
      systemInstruction: "安全に回答してください。",
    })).resolves.toBe(2_048);
  });

  it("sends 6,144 for a rich-source synthesis and 4,096 for a thin one (item 6)", async () => {
    await expect(captureCfMaxTokens({
      plan: cfPlan("research"),
      messages: [{ role: "user", content: "統合プロンプト" }],
      systemInstruction: "安全に回答してください。",
      synthesisSourceCount: 6,
    })).resolves.toBe(6_144);
    await expect(captureCfMaxTokens({
      plan: cfPlan("research"),
      messages: [{ role: "user", content: "統合プロンプト" }],
      systemInstruction: "安全に回答してください。",
      synthesisSourceCount: 5,
    })).resolves.toBe(4_096);
  });
});

// ---------------------------------------------------------------------------
// Failover continuation (item 5): one bounded continuation on the
// serving production route, direct chat only.
// ---------------------------------------------------------------------------

describe("truncated direct-chat continuation (item 5)", () => {
  beforeEach(() => {
    resetOriginProviderFailoverCircuitForTests();
  });

  const cfEnv = { ORIGIN_CF_FAILOVER_ENABLED: "true" } as NodeJS.ProcessEnv;
  const groqFirstEnv = {
    ORIGIN_CF_FAILOVER_ENABLED: "true",
    GROQ_API_KEY: groqFixtureValue,
    ORIGIN_GROQ_FIRST_ENABLED: "true",
  } as NodeJS.ProcessEnv;

  const chatRequest: OriginProviderExecutionRequest = {
    plan: primaryPlan,
    messages: [{ role: "user", content: "確認してください" }],
    systemInstruction: "安全に回答してください。",
    groqSystemInstruction: "経路3専用の短縮指示です。",
  };

  function cloudflareResult(text: string, truncated: boolean, transportRequestCount = 4): OriginProviderExecutionResult {
    return {
      text,
      ...(truncated ? { truncated: true } : {}),
      transportRequestCount,
      actualCostUsd: 0,
      providerDataPolicy: primaryPlan.providerDataPolicy,
      routingEvidence: {
        requestedModel: ORIGIN_CLOUDFLARE_FREE_MODEL,
        servedModel: ORIGIN_CLOUDFLARE_FREE_MODEL,
        strategy: "verified-free-failover",
        provider: "Cloudflare",
        attempt: 2,
        fallbackUsed: true,
        neurons: 36,
      },
      usage: { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000, costUsd: 0 },
    };
  }

  function groqResult(text: string, truncated: boolean): OriginProviderExecutionResult {
    return {
      text,
      ...(truncated ? { truncated: true } : {}),
      transportRequestCount: 1,
      actualCostUsd: 0,
      providerDataPolicy: primaryPlan.providerDataPolicy,
      routingEvidence: {
        requestedModel: ORIGIN_GROQ_FREE_MODEL_ID,
        servedModel: ORIGIN_GROQ_FREE_MODEL_ID,
        strategy: "verified-free-failover",
        provider: "Groq",
        attempt: 3,
        fallbackUsed: true,
      },
      usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160, costUsd: 0 },
    };
  }

  it("continues a truncated Cloudflare answer once, on the same route, and clears the flag", async () => {
    const seen: OriginProviderExecutionRequest[] = [];
    const cloudflareExecute = vi.fn(async (routeRequest: OriginProviderExecutionRequest) => {
      seen.push(routeRequest);
      return seen.length === 1
        ? cloudflareResult("前半の回答です。途中で", true)
        : cloudflareResult("後半の回答です。", false, 2);
    });
    const result = await executeOriginProviderWithFailover(chatRequest, cfEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute,
    });
    expect(cloudflareExecute).toHaveBeenCalledTimes(2);
    // The continuation request appends the partial as an assistant
    // turn and the standing continuation instruction as the next
    // user turn (the PKG-2 shape).
    const continuationMessages = seen[1].messages;
    expect(continuationMessages[continuationMessages.length - 2]).toEqual({ role: "assistant", content: "前半の回答です。途中で" });
    expect(continuationMessages[continuationMessages.length - 1]).toEqual({
      role: "user",
      content: "直前の回答が出力上限で途切れました。途切れた箇所から最後まで不足部分だけを続けてください。",
    });
    expect(result.text).toBe("前半の回答です。途中で\n\n後半の回答です。");
    expect(result.truncated).toBeUndefined();
    // Transport and usage account for both sends honestly.
    expect(result.transportRequestCount).toBe(6);
    expect(result.usage).toEqual({ promptTokens: 2000, completionTokens: 2000, totalTokens: 4000, costUsd: 0 });
    const succeeded = result.attempts?.find((attempt) => attempt.outcome === "succeeded");
    expect(succeeded?.transportRequestCount).toBe(6);
  });

  it("merges an overlapping continuation without duplicating the seam", async () => {
    const overlap = "これは本当に共通の繰り返しフレーズです。";
    let calls = 0;
    const cloudflareExecute = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? cloudflareResult(`導入の説明です。${overlap}`, true)
        : cloudflareResult(`${overlap}続きの本文です。`, false, 2);
    });
    const result = await executeOriginProviderWithFailover(chatRequest, cfEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute,
    });
    expect(result.text).toBe(`導入の説明です。${overlap}続きの本文です。`);
    expect(result.truncated).toBeUndefined();
  });

  it("keeps the flag when the continuation is cut again", async () => {
    let calls = 0;
    const cloudflareExecute = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? cloudflareResult("前半の回答です。途中で", true)
        : cloudflareResult("まだ途中で", true, 2);
    });
    const result = await executeOriginProviderWithFailover(chatRequest, cfEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute,
    });
    expect(cloudflareExecute).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("前半の回答です。途中で\n\nまだ途中で");
    expect(result.truncated).toBe(true);
  });

  it("returns the flagged partial untouched when the continuation cannot run", async () => {
    let calls = 0;
    const cloudflareExecute = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return cloudflareResult("前半の回答です。途中で", true);
      // The TPM-gate shape: the route refuses before sending because
      // the enlarged input no longer fits. Any failure is contained
      // the same way.
      throw new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true);
    });
    const result = await executeOriginProviderWithFailover(chatRequest, cfEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute,
    });
    expect(cloudflareExecute).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("前半の回答です。途中で");
    expect(result.truncated).toBe(true);
    expect(result.transportRequestCount).toBe(4);
  });

  it("never continues a non-chat dispatch (synthesis shape: no route-3 substitute instruction)", async () => {
    const cloudflareExecute = vi.fn(async () => cloudflareResult("統合の部分回答です。", true));
    const synthesisRequest: OriginProviderExecutionRequest = {
      plan: { ...primaryPlan, taskType: "research" },
      messages: [{ role: "user", content: "統合プロンプト" }],
      systemInstruction: "安全に回答してください。",
      synthesisSourceCount: 8,
    };
    const result = await executeOriginProviderWithFailover(synthesisRequest, cfEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute,
    });
    expect(cloudflareExecute).toHaveBeenCalledTimes(1);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe("統合の部分回答です。");
  });

  it("never continues a completed answer", async () => {
    const cloudflareExecute = vi.fn(async () => cloudflareResult("完了した回答です。", false));
    const result = await executeOriginProviderWithFailover(chatRequest, cfEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute,
    });
    expect(cloudflareExecute).toHaveBeenCalledTimes(1);
    expect(result.truncated).toBeUndefined();
  });

  it("continues a truncated Groq answer on the Groq route in Groq-first order", async () => {
    let calls = 0;
    const groqExecute = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? groqResult("前半の回答です。途中で", true) : groqResult("後半の回答です。", false);
    });
    const cloudflareExecute = vi.fn(async () => cloudflareResult("第2経路の回答です。", false));
    const result = await executeOriginProviderWithFailover(chatRequest, groqFirstEnv, fetch, {
      nowMs: NOW_MS, cloudflareExecute, groqExecute,
    });
    expect(groqExecute).toHaveBeenCalledTimes(2);
    expect(cloudflareExecute).not.toHaveBeenCalled();
    expect(result.text).toBe("前半の回答です。途中で\n\n後半の回答です。");
    expect(result.truncated).toBeUndefined();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyOriginCloudflareUpstreamErrorCode,
  executeOriginCloudflareProvider,
  executeOriginCloudflareProviderStream,
  ORIGIN_CF_CAPACITY_COOLDOWN_MS,
  ORIGIN_CF_PLAN_PROOF_CACHE_TTL_MS,
  OriginCloudflarePreflightError,
  resetOriginCloudflareRouteStateForTests,
  verifyOriginCloudflareWorkersFreePlan,
  type OriginCloudflareCredentials,
} from "./originCloudflareProviderClient";
import { OriginProviderError, type OriginFetch, type OriginProviderExecutionRequest } from "./originProviderClient";
import {
  ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
  ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID,
  type OriginExecutionPlan,
} from "../lib/orchestration/OriginExecutionPolicy";
import { getOriginCapacityLedgerSnapshot, originCapacityBudgetDayKey, resetOriginCapacityLedgerForTests } from "./originProviderCapacityLedger";
import { DEFAULT_ORIGIN_CLOUDFLARE_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginCloudflareFreeModelCatalog";

const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const PROOF_TOKEN = "synthetic-proof-token-0123456789";
const AI_TOKEN = "synthetic-ai-token-0123456789";
const NOW_MS = Date.parse("2026-12-30T12:00:00.000Z");

const enabledEnv = {
  ORIGIN_CF_FAILOVER_ENABLED: "true",
  CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
  ORIGIN_CF_PROOF_TOKEN: PROOF_TOKEN,
  ORIGIN_CF_AI_TOKEN: AI_TOKEN,
} as NodeJS.ProcessEnv;

const credentials: OriginCloudflareCredentials = { accountId: ACCOUNT_ID, proofToken: PROOF_TOKEN, aiToken: AI_TOKEN };

const catalogEntry = DEFAULT_ORIGIN_CLOUDFLARE_FREE_MODEL_CATALOG[0];
const plan: OriginExecutionPlan = {
  providerId: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID,
  providerLabel: "ORIGIN 無料AI",
  modelId: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
  taskType: "review",
  freeOnly: true,
  estimatedCostUsd: 0,
  timeoutMs: 30_000,
  requiresOwnerApproval: false,
  reason: "test",
  providerDataPolicy: { allowProviderFallbacks: false, dataCollection: "deny", requireZeroDataRetention: true },
  modelEvidence: {
    providerId: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID,
    verifiedAt: catalogEntry.verifiedAt,
    reviewAfter: catalogEntry.reviewAfter,
    sourceUrl: catalogEntry.sourceUrl,
  },
};
const request: OriginProviderExecutionRequest = {
  plan,
  messages: [{ role: "user", content: "確認してください" }],
  systemInstruction: "安全に回答してください。",
};

function cloudflareJson(result: unknown, status = 200, errors: Array<{ code?: number; message?: string }> = []) {
  return new Response(JSON.stringify({
    success: status >= 200 && status < 300 && errors.length === 0,
    result,
    ...(Array.isArray(result) ? {
      result_info: { count: result.length, page: 1, per_page: 20, total_count: result.length },
    } : {}),
    errors,
    messages: [],
  }), { status, headers: { "Content-Type": "application/json" } });
}

function freeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    state: "Trial",
    price: 0,
    rate_plan: {
      id: "free",
      public_name: "Workers Free",
      scope: "workers",
      sets: ["workers"],
      externally_managed: false,
      is_contract: false,
    },
    ...overrides,
  };
}

function proofFetch(subscriptions: unknown[] = []) {
  return vi.fn(async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes("/workers/account-settings")) return cloudflareJson({ default_usage_model: "bundled" });
    if (target.includes("/subscriptions")) return cloudflareJson(subscriptions);
    if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
    throw new Error(`unexpected proof URL: ${target}`);
  });
}

function rawJson(body: string, status = 200) {
  return new Response(body, { status, headers: { "Content-Type": "application/json" } });
}

// Verbatim payloads measured on the real account (2026-11-07, diag1/diag2):
// the settings endpoint is not offered (401/10023) and the subscriptions read
// is empty with no count/total_count fields, only next_page.
const REAL_SETTINGS_401_BODY = "{\"result\": null, \"success\": false, \"errors\": [{\"code\": 10023, \"message\": \"You do not have access to this feature. Please ensure it is enabled. If you are an Enterprise user, reach out to your account team.\"}], \"messages\": []}";
const REAL_SUBSCRIPTIONS_EMPTY_BODY = "{\"errors\":[],\"messages\":[],\"result\":[],\"result_info\":{\"page\":1,\"per_page\":25,\"next_page\":false},\"success\":true}";

function proofFetchWithSettings(settingsResult: unknown, subscriptions: unknown[] = []) {
  return vi.fn(async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes("/workers/account-settings")) return cloudflareJson(settingsResult);
    if (target.includes("/subscriptions")) return cloudflareJson(subscriptions);
    if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
    throw new Error(`unexpected proof URL: ${target}`);
  });
}

describe("verifyOriginCloudflareWorkersFreePlan", () => {
  it("accepts a bundled account with no subscriptions", async () => {
    const transport = { count: 0 };
    await expect(verifyOriginCloudflareWorkersFreePlan(proofFetch() as unknown as OriginFetch, credentials, transport)).resolves.toEqual({ ok: true });
    expect(transport.count).toBe(3);
  });

  it("accepts an explicitly free Workers subscription at exact $0", async () => {
    const transport = { count: 0 };
    await expect(verifyOriginCloudflareWorkersFreePlan(proofFetch([freeSubscription()]) as unknown as OriginFetch, credentials, transport)).resolves.toEqual({ ok: true });
  });

  it.each(["standard", "unbound"])("rejects a paid Workers usage model (%s)", async (usageModel) => {
    const fetchMock = vi.fn(async () => cloudflareJson({ default_usage_model: usageModel }));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts a missing usage model when an explicitly free Workers subscription proves the plan", async () => {
    const transport = { count: 0 };
    const fetchMock = proofFetchWithSettings({}, [freeSubscription()]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, transport)).resolves.toEqual({ ok: true });
    expect(transport.count).toBe(3);
  });

  // v2: a complete subscriptions read with zero rows is positive proof on its
  // own (Billing Read shows no billing contract exists), so a missing usage
  // model no longer blocks an otherwise empty read. This replaces the pre-v2
  // expectation that an empty read failed closed.
  it("accepts a missing usage model when a complete subscriptions read returns no rows", async () => {
    const transport = { count: 0 };
    const fetchMock = proofFetchWithSettings({}, []);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, transport)).resolves.toEqual({ ok: true });
    expect(transport.count).toBe(3);
  });

  it("accepts the verbatim real-account payloads: settings 401/10023 and an empty count-less subscriptions read", async () => {
    const transport = { count: 0 };
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/workers/account-settings")) return rawJson(REAL_SETTINGS_401_BODY, 401);
      if (target.includes("/subscriptions")) return rawJson(REAL_SUBSCRIPTIONS_EMPTY_BODY);
      if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
      throw new Error(`unexpected proof URL: ${target}`);
    });
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, transport)).resolves.toEqual({ ok: true });
    expect(transport.count).toBe(3);
  });

  it("treats a network failure on the advisory settings read as neutral", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/workers/account-settings")) throw new Error("network unreachable");
      if (target.includes("/subscriptions")) return rawJson(REAL_SUBSCRIPTIONS_EMPTY_BODY);
      if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
      throw new Error(`unexpected proof URL: ${target}`);
    });
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 })).resolves.toEqual({ ok: true });
  });

  it("still rejects a paid Workers subscription when the settings read failed", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/workers/account-settings")) return rawJson(REAL_SETTINGS_401_BODY, 401);
      if (target.includes("/subscriptions")) return cloudflareJson([freeSubscription({ state: "Paid", price: 5 })]);
      if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
      throw new Error(`unexpected proof URL: ${target}`);
    });
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
  });

  it("fails closed when billing read is denied even if the settings read failed first", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(rawJson(REAL_SETTINGS_401_BODY, 401))
      .mockResolvedValueOnce(cloudflareJson(null, 403));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_BILLING_READ_REQUIRED" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed when a count-less subscriptions read still has a next page", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(rawJson(REAL_SETTINGS_401_BODY, 401))
      .mockResolvedValueOnce(rawJson("{\"errors\":[],\"messages\":[],\"result\":[],\"result_info\":{\"page\":1,\"per_page\":25,\"next_page\":true},\"success\":true}"));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_BILLING_READ_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed when only one of the pagination count fields is present", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(cloudflareJson({ default_usage_model: "bundled" }))
      .mockResolvedValueOnce(rawJson("{\"success\":true,\"result\":[],\"result_info\":{\"count\":0,\"page\":1,\"per_page\":25},\"errors\":[],\"messages\":[]}"));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_BILLING_READ_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the usage model is missing and only a non-Workers free subscription exists", async () => {
    const other = {
      state: "Trial",
      price: 0,
      rate_plan: { id: "r2_free", public_name: "R2 Free", scope: "r2", sets: ["r2"], externally_managed: false, is_contract: false },
    };
    const fetchMock = proofFetchWithSettings({}, [other]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PLAN_UNVERIFIED" });
  });

  it("fails closed on a non-empty unknown usage model", async () => {
    const fetchMock = vi.fn(async () => cloudflareJson({ default_usage_model: "something-else" }));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PLAN_UNVERIFIED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the subscriptions response is paginated", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(cloudflareJson({ default_usage_model: "bundled" }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: [],
        result_info: { count: 20, page: 1, per_page: 20, total_count: 21 },
        errors: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_BILLING_READ_INCOMPLETE" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails closed when billing read is denied", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(cloudflareJson({ default_usage_model: "bundled" }))
      .mockResolvedValueOnce(cloudflareJson(null, 403));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_BILLING_READ_REQUIRED" });
  });

  it("rejects a paid subscription even when its state claims a free plan", async () => {
    const fetchMock = proofFetch([freeSubscription({ state: "Paid", price: 5 })]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
  });

  it("fails closed when an active Workers subscription omits its billed price", async () => {
    const row = freeSubscription();
    delete (row as Record<string, unknown>).price;
    const fetchMock = proofFetch([row]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
  });

  it("rejects a nominal free Workers plan with a nonzero billed price", async () => {
    const fetchMock = proofFetch([freeSubscription({ price: 0.01 })]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
  });

  it("fails closed when external management is not explicitly excluded", async () => {
    const row = freeSubscription();
    delete ((row.rate_plan as unknown) as Record<string, unknown>).externally_managed;
    const fetchMock = proofFetch([row]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
  });

  it("fails closed on an unrecognized subscription state", async () => {
    const fetchMock = proofFetch([freeSubscription({ state: "SomethingNew" })]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_BILLING_SUBSCRIPTION_UNVERIFIED" });
  });

  // v2: the row itself is still ignored (its product identity is explicit and
  // it passes the strict checks), but a non-empty read with no proven free
  // Workers row no longer satisfies the positive proof — the pre-v2 version of
  // this test let the "bundled" usage model substitute for a Workers row.
  it("fails closed when the only subscription is a non-Workers one, even with a bundled usage model", async () => {
    const other = {
      state: "Trial",
      price: 0,
      rate_plan: { id: "r2_free", public_name: "R2 Free", scope: "r2", sets: ["r2"], externally_managed: false, is_contract: false },
    };
    const fetchMock = proofFetch([other]);
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_PLAN_UNVERIFIED" });
  });

  it("rejects a model that requires a paid plan", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(cloudflareJson({ default_usage_model: "bundled" }))
      .mockResolvedValueOnce(cloudflareJson([]))
      .mockResolvedValueOnce(cloudflareJson(null, 403, [{ code: 5035 }]));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("fails closed when the model schema read lacks permission", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(cloudflareJson({ default_usage_model: "bundled" }))
      .mockResolvedValueOnce(cloudflareJson([]))
      .mockResolvedValueOnce(cloudflareJson(null, 403));
    await expect(verifyOriginCloudflareWorkersFreePlan(fetchMock as unknown as OriginFetch, credentials, { count: 0 }))
      .resolves.toEqual({ ok: false, reason: "CLOUDFLARE_WORKERS_AI_PERMISSION_REQUIRED" });
  });
});

describe("classifyOriginCloudflareUpstreamErrorCode", () => {
  it("classifies only the exact pool-exhaustion and temporary-capacity codes", () => {
    expect(classifyOriginCloudflareUpstreamErrorCode(3036)).toBe("pool-exhausted");
    expect(classifyOriginCloudflareUpstreamErrorCode(4006)).toBe("pool-exhausted");
    expect(classifyOriginCloudflareUpstreamErrorCode("4006")).toBe("pool-exhausted");
    expect(classifyOriginCloudflareUpstreamErrorCode(3040)).toBe("temporary-capacity");
    expect(classifyOriginCloudflareUpstreamErrorCode("3040")).toBe("temporary-capacity");
  });

  it("never classifies lookalike, textual, or missing codes", () => {
    expect(classifyOriginCloudflareUpstreamErrorCode(40060)).toBeNull();
    expect(classifyOriginCloudflareUpstreamErrorCode("04006")).toBeNull();
    expect(classifyOriginCloudflareUpstreamErrorCode(10023)).toBeNull();
    expect(classifyOriginCloudflareUpstreamErrorCode("rate_limit_exceeded")).toBeNull();
    expect(classifyOriginCloudflareUpstreamErrorCode("daily allocation used up")).toBeNull();
    expect(classifyOriginCloudflareUpstreamErrorCode(undefined)).toBeNull();
    expect(classifyOriginCloudflareUpstreamErrorCode(null)).toBeNull();
  });
});

describe("executeOriginCloudflareProvider", () => {
  beforeEach(() => {
    resetOriginCloudflareRouteStateForTests();
  });

  function fullFetch(inference: () => Promise<Response>, subscriptions: unknown[] = []) {
    const proof = proofFetch(subscriptions);
    return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      if (String(url).includes("/ai/run/")) return inference();
      return proof(url as string);
    });
  }

  it("skips the route before any network call when the flag is unset", async () => {
    const fetchMock = vi.fn();
    await expect(executeOriginCloudflareProvider(request, {} as NodeJS.ProcessEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "not-enabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the route before any network call when tokens are missing", async () => {
    const fetchMock = vi.fn();
    const env = { ORIGIN_CF_FAILOVER_ENABLED: "true", CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID } as NodeJS.ProcessEnv;
    await expect(executeOriginCloudflareProvider(request, env, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "not-configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the route when the evidence catalog is stale", async () => {
    const staleCatalog = [{
      ...catalogEntry,
      verifiedAt: "2026-10-01T00:00:00.000Z",
      reviewAfter: "2026-10-11T00:00:00.000Z",
    }];
    const fetchMock = vi.fn();
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { catalog: staleCatalog, nowMs: NOW_MS }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "evidence-stale" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks inference when the plan proof detects a paid plan", async () => {
    const fetchMock = vi.fn(async () => cloudflareJson({ default_usage_model: "standard" }));
    const error = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OriginCloudflarePreflightError);
    expect(error).toMatchObject({ reason: "plan-proof-failed", proofReason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never fails over a required-tool request", async () => {
    const fetchMock = vi.fn();
    const toolRequest: OriginProviderExecutionRequest = {
      ...request,
      requiredTool: { name: "emit_result", description: "test", parameters: { type: "object" } },
    };
    await expect(executeOriginCloudflareProvider(toolRequest, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_POLICY_VIOLATION" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("proves the free plan, runs only the fixed model, and returns verified zero-cost evidence", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100_000, completion_tokens: 50_000 },
    }));
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.text).toBe("確認結果です。");
    expect(result.actualCostUsd).toBe(0);
    expect(result.usage).toEqual({ promptTokens: 100_000, completionTokens: 50_000, totalTokens: 150_000, costUsd: 0 });
    expect(result.routingEvidence).toEqual({
      requestedModel: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
      servedModel: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
      strategy: "verified-free-failover",
      provider: "Cloudflare",
      attempt: 2,
      fallbackUsed: true,
      neurons: 2273,
    });
    expect(result.transportRequestCount).toBe(4);
    const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
    expect(calls.map((call) => String(call[0]))).toEqual([
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/account-settings`,
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/subscriptions`,
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/models/schema?model=${encodeURIComponent(ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL)}`,
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL}`,
    ]);
    for (const call of calls.slice(0, 3)) {
      expect((call[1] as RequestInit).headers).toEqual(expect.objectContaining({ Authorization: `Bearer ${PROOF_TOKEN}` }));
      expect((call[1] as RequestInit).method).toBe("GET");
    }
    const inferenceInit = calls[3][1] as RequestInit;
    expect(inferenceInit.headers).toEqual(expect.objectContaining({ Authorization: `Bearer ${AI_TOKEN}` }));
    const inferenceBody = JSON.parse(String(inferenceInit.body)) as { messages: Array<{ role: string; content: string }>; max_tokens: number };
    expect(inferenceBody.messages[0]).toEqual({ role: "system", content: "安全に回答してください。" });
    expect(inferenceBody.messages[1]).toEqual({ role: "user", content: "確認してください" });
    // Ordinary question carrying the default "review" label (no
    // supplied material, no review ask): ordinary 4,096 band, not
    // the genuine findings route's 2,048 ceiling (2026-12-31 fix).
    expect(inferenceBody.max_tokens).toBe(4096);
    // Non-findings bodies keep exactly the pre-suppression shape.
    expect(Object.keys(inferenceBody).sort()).toEqual(["max_tokens", "messages", "temperature"]);
  });

  it("floors the completion budget for marked analyzer chunk calls only (AGENT_BASEL_BUDGET_FLOOR_DESIGN_2026-11-27)", async () => {
    // taskType "test" is the Basel classification shape. Its band
    // rose 2,400 → 4,096 with the 2026-11-29 answer-length package,
    // but it still sits under the 4,800 analyzer floor, so the
    // floor's raising behavior is pinned here unchanged. This route
    // is bound by the same plan budget as route 3 and has no
    // reasoning-effort bound, so the shared analyzer floor applies
    // here too.
    const testPlan: OriginExecutionPlan = { ...plan, taskType: "test" };
    const captureMaxTokens = async (chunkRequest: OriginProviderExecutionRequest) => {
      const fetchMock = fullFetch(async () => cloudflareJson({
        response: "分類結果です。",
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }));
      await executeOriginCloudflareProvider(chunkRequest, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
      const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
      // The plan proof is cached between executes, so the inference
      // call is located by its URL, not by position.
      const inferenceCall = calls.find((call) => String(call[0]).includes("/ai/run/"));
      const inferenceInit = inferenceCall?.[1] as RequestInit;
      return (JSON.parse(String(inferenceInit.body)) as { max_tokens: number }).max_tokens;
    };
    await expect(captureMaxTokens({ ...request, plan: testPlan })).resolves.toBe(4096);
    await expect(captureMaxTokens({ ...request, plan: testPlan, analyzerChunkRequest: true })).resolves.toBe(4800);
  });

  it("records the result's Neurons in the capacity ledger's tracked estimate (capacity D-0)", async () => {
    resetOriginCapacityLedgerForTests();
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100_000, completion_tokens: 50_000 },
    }));
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.routingEvidence.neurons).toBe(2273);
    const ledger = getOriginCapacityLedgerSnapshot();
    expect(ledger.cloudflareNeurons).toEqual({
      budgetDay: originCapacityBudgetDayKey(Date.now()),
      trackedEstimateNeurons: 2273,
      source: "estimated",
    });
  });

  it("sends the route-2 deduplicated instruction when the request carries one", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 90_000, completion_tokens: 40_000 },
    }));
    const dedupedRequest: OriginProviderExecutionRequest = {
      ...request,
      cloudflareSystemInstruction: "経路2向けに重複を除いた指示です。",
    };
    const result = await executeOriginCloudflareProvider(dedupedRequest, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.text).toBe("確認結果です。");
    const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
    const inferenceBody = JSON.parse(String(calls[3][1]?.body)) as { messages: Array<{ role: string; content: string }> };
    expect(inferenceBody.messages[0]).toEqual({ role: "system", content: "経路2向けに重複を除いた指示です。" });
    expect(inferenceBody.messages[1]).toEqual({ role: "user", content: "確認してください" });
  });

  it("renders findings-JSON deterministically, adopts plain prose, rejects broken/empty (E-05 + 2027-01-01 structural fallback)", async () => {
    const { ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION } = await import("./originReviewFindingsJson.js");
    const jsonRequest: OriginProviderExecutionRequest = {
      ...request,
      messages: [{ role: "user", content: "次のPythonコードをレビューしてください。\n```python\ndef f():\n    return 1\n```" }],
      cloudflareSystemInstruction: ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION,
    };
    const payload = JSON.stringify({
      conclusion: "問題があります。",
      findings: [{ severity: "high", location: "1行目", title: "連結", mechanism: "注入できます。", fix: "? を使います。" }],
      improvedCode: "conn.execute(q, (name,))",
      equivalence: "同じです。",
      boundary: "空でも同じです。",
      verificationCheck: "",
      selfReport: null,
    });
    const okFetch = fullFetch(async () => cloudflareJson({
      response: payload,
      usage: { prompt_tokens: 800, completion_tokens: 300 },
    }));
    const result = await executeOriginCloudflareProvider(jsonRequest, enabledEnv, okFetch as unknown as OriginFetch, { nowMs: NOW_MS });
    // Thinking suppression rides only on the findings-JSON route.
    const okCalls = okFetch.mock.calls as Array<[string, RequestInit?]>;
    const okInference = okCalls.find((call) => String(call[0]).includes("/ai/run/"));
    const okBody = JSON.parse(String(okInference?.[1]?.body)) as Record<string, unknown>;
    expect(okBody.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(okBody.max_tokens).toBe(2048);
    expect(result.text).toContain("## 結論");
    expect(result.text).toContain("## 未実行の開示");
    expect(result.text).not.toContain('"conclusion"');
    // Structural fallback (2027-01-01): plain prose on the findings
    // route is the ordinary answer, never a not-json 502, and the
    // adoption is recorded with detail + body length only.
    const proseFetch = fullFetch(async () => cloudflareJson({
      response: "結論です。",
      usage: { prompt_tokens: 800, completion_tokens: 20 },
    }));
    const proseResult = await executeOriginCloudflareProvider(jsonRequest, enabledEnv, proseFetch as unknown as OriginFetch, { nowMs: NOW_MS });
    // Short review-cue prose is labelled unstructured explicitly.
    expect(proseResult.text).toContain("結論です。");
    expect(proseResult.text).toContain("構造化された指摘形式では取得できなかったため");
    expect(proseResult.findingsJsonPlainTextFallback).toEqual({
      detail: "no-object",
      responseBodyChars: "結論です。".length,
      unstructured: false,
    });
    // Longer unstructured prose (300-6,000 chars) adopts the same way.
    const longProse = "このコードは入力をそのまま連結しています。".repeat(20);
    const longProseFetch = fullFetch(async () => cloudflareJson({
      response: longProse,
      usage: { prompt_tokens: 800, completion_tokens: 200 },
    }));
    const longProseResult = await executeOriginCloudflareProvider(jsonRequest, enabledEnv, longProseFetch as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(longProseResult.text).toContain(longProse);
    expect(longProseResult.text).toContain("指摘の件数・重要度は集計できません");
    expect(longProseResult.findingsJsonPlainTextFallback?.detail).toBe("prose-unstructured");
    expect(longProseResult.findingsJsonPlainTextFallback?.unstructured).toBe(true);
    // Broken JSON keeps rejecting exactly as before, including
    // attempted JSON after prose and refusal wording inside JSON.
    for (const broken of [
      "{broken",
      '結果です {"severity": "high", "title": "文字列連結", "mechanism": ',
      '結果です {"conclusion": "x", "findings": [',
      'エラーが発生します {"conclusion": ',
      JSON.stringify({ findings: [] }),
      "申し訳ありませんが対応できません。",
    ]) {
      const brokenFetch = fullFetch(async () => cloudflareJson({
        response: broken,
        usage: { prompt_tokens: 800, completion_tokens: 20 },
      }));
      const brokenError = await executeOriginCloudflareProvider(jsonRequest, enabledEnv, brokenFetch as unknown as OriginFetch, { nowMs: NOW_MS })
        .catch((caught: unknown) => caught) as OriginProviderError;
      expect(brokenError.code).toBe("PROVIDER_INVALID_RESPONSE");
      expect(brokenError.diagnostic?.findingsJsonRejectReason).not.toBe("empty");
      expect(brokenError.diagnostic?.emptyResponseShape).toBeUndefined();
    }
    // Partial adoption: over-cap conclusion, sixth finding, bad
    // severity and invalid selfReport still render an answer.
    const partialFetch = fullFetch(async () => cloudflareJson({
      response: JSON.stringify({
        conclusion: "問".repeat(400),
        findings: Array.from({ length: 6 }, (_, i) => ({
          severity: i === 0 ? "fatal" : "high", location: "1行目", title: `指摘${i}`,
          mechanism: "仕組み", fix: "対処",
        })),
        selfReport: { inputCount: 1 },
      }),
      usage: { prompt_tokens: 800, completion_tokens: 575 },
    }));
    const partial = await executeOriginCloudflareProvider(jsonRequest, enabledEnv, partialFetch as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(partial.text).toContain("## 結論");
    expect(partial.text).toContain("指摘4");
    expect(partial.text).not.toContain("指摘5");
    // The over-cap sixth finding is disclosed, not silently dropped.
    expect(partial.text).toContain("指摘1件を表示できていません");
    // Truly empty body on the findings route: reason "empty".
    const emptyFetch = fullFetch(async () => cloudflareJson({
      choices: [{ message: { content: "" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 800, completion_tokens: 575 },
    }));
    const emptyError = await executeOriginCloudflareProvider(jsonRequest, enabledEnv, emptyFetch as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught) as OriginProviderError;
    expect(emptyError.diagnostic).toMatchObject({
      findingsJsonRejectReason: "empty",
      responseBodyChars: 0,
      emptyResponseShape: "content-empty",
    });
  });

  it("returns a short plain answer instead of rejecting it as not-json (2026-12-31 502 fix)", async () => {
    const { ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION } = await import("./originReviewFindingsJson.js");
    // Production shape: ordinary question classified "review", the
    // model answers in a few plain characters with finish stop.
    // Even if a marker-carrying instruction reaches this executor,
    // the answer must be returned, not rejected as not-json.
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "2です。",
      usage: { prompt_tokens: 671, completion_tokens: 4 },
    }));
    const result = await executeOriginCloudflareProvider(
      {
        ...request,
        messages: [{ role: "user", content: "1たす1は何ですか？短く答えてください" }],
        cloudflareSystemInstruction: ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION,
      },
      enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS },
    );
    expect(result.text).toBe("2です。");
    const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
    const inference = calls.find((call) => String(call[0]).includes("/ai/run/"));
    const body = JSON.parse(String(inference?.[1]?.body)) as {
      max_tokens: number;
      chat_template_kwargs?: unknown;
      messages: Array<{ role: string; content: string }>;
    };
    // Ordinary shape restored: 4,096 band, no thinking suppression,
    // and the findings instruction is not sent to the model.
    expect(body.max_tokens).toBe(4096);
    expect(body.chat_template_kwargs).toBeUndefined();
    expect(body.messages[0].content).toBe(request.systemInstruction);
  });

  it("split-review unit: 1,024 cap, thinking off, raw unit JSON returned unparsed", async () => {
    const { ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION } = await import("./originReviewFindingsJson.js");
    const unitBody = JSON.stringify({ findings: [{ severity: "high", location: "L3", title: "x" }] });
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: unitBody,
      usage: { prompt_tokens: 900, completion_tokens: 120 },
    }));
    const result = await executeOriginCloudflareProvider(
      {
        ...request,
        messages: [{ role: "user", content: "詳しくレビューして" }],
        // Even with the single-batch findings instruction present, a
        // marked unit must bypass that parse/render entirely.
        cloudflareSystemInstruction: ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION,
        splitReviewUnitRequest: true,
      },
      enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS },
    );
    expect(result.text).toBe(unitBody);
    const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
    const inference = calls.find((call) => String(call[0]).includes("/ai/run/"));
    const body = JSON.parse(String(inference?.[1]?.body)) as Record<string, unknown>;
    expect(body.max_tokens).toBe(1024);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    // 2027-01-01 (Claude reinspection): the findings-marker fallback
    // must not swap a split unit's own instruction out for
    // systemInstruction.
    const sentMessages = body.messages as Array<{ role: string; content: string }>;
    expect(sentMessages[0].content).toBe(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION);
  });

  it("flags the result as truncated when completion tokens reach the requested budget", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100, completion_tokens: 4096 },
    }));
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.truncated).toBe(true);
    const calls = fetchMock.mock.calls as Array<[string, RequestInit?]>;
    const inferenceBody = JSON.parse(String(calls[3][1]?.body)) as { max_tokens: number };
    expect(inferenceBody.max_tokens).toBe(4096);
  });

  it("does not flag truncation when completion tokens stay below the requested budget", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100, completion_tokens: 4095 },
    }));
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.truncated).toBeUndefined();
  });

  it("does not flag truncation when the provider omits usage (undetectable)", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
    }));
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.truncated).toBeUndefined();
  });

  it("reuses a positive plan proof within the TTL and re-verifies after it expires", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    }));
    const first = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(first.transportRequestCount).toBe(4);
    // Within the TTL the three proof reads are skipped; only inference is sent.
    const second = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + 30_000 });
    expect(second.transportRequestCount).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    // After the TTL the proof is verified from scratch again.
    const third = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + ORIGIN_CF_PLAN_PROOF_CACHE_TTL_MS + 1 });
    expect(third.transportRequestCount).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it("never caches a failed plan proof, so a corrected account passes on the next execution", async () => {
    let settingsModel = "standard";
    const proof = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/workers/account-settings")) return cloudflareJson({ default_usage_model: settingsModel });
      if (target.includes("/subscriptions")) return cloudflareJson([]);
      if (target.includes("/ai/models/schema")) return cloudflareJson({ input: {}, output: {} });
      throw new Error(`unexpected proof URL: ${target}`);
    });
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("/ai/run/")) {
        return cloudflareJson({ response: "確認結果です。", usage: { prompt_tokens: 100, completion_tokens: 50 } });
      }
      return proof(url as string);
    });
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ reason: "plan-proof-failed", proofReason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" });
    settingsModel = "bundled";
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + 1_000 });
    expect(result.text).toBe("確認結果です。");
    expect(result.transportRequestCount).toBe(4);
  });

  it("re-verifies from scratch when the proof token rotates within the TTL", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    }));
    await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    const rotatedEnv = { ...enabledEnv, ORIGIN_CF_PROOF_TOKEN: "synthetic-proof-token-9876543210" } as NodeJS.ProcessEnv;
    const result = await executeOriginCloudflareProvider(request, rotatedEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + 1_000 });
    expect(result.transportRequestCount).toBe(4);
  });

  it("shares one in-flight plan proof between concurrent executions", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      response: "確認結果です。",
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    }));
    const [first, second] = await Promise.all([
      executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }),
      executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }),
    ]);
    expect(first.text).toBe("確認結果です。");
    expect(second.text).toBe("確認結果です。");
    const proofCalls = (fetchMock.mock.calls as Array<[string]>).filter(([url]) => !String(url).includes("/ai/run/"));
    expect(proofCalls).toHaveLength(3);
  });

  it("maps an inference 429 to PROVIDER_RATE_LIMITED", async () => {
    const fetchMock = fullFetch(async () => new Response("rate limited", { status: 429 }));
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED", status: 429, retryable: false, diagnostic: { transportRequestCount: 4 } });
  });

  it("keeps the raw Workers AI error code in the diagnostic without the upstream message text", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson(null, 429, [{ code: 10023, message: "upstream sentence mentioning synthetic-secret-material" }]));
    const error = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught) as OriginProviderError;
    expect(error).toBeInstanceOf(OriginProviderError);
    expect(error.code).toBe("PROVIDER_RATE_LIMITED");
    expect(error.diagnostic?.upstreamStatus).toBe(429);
    expect(error.diagnostic?.upstreamErrorCode).toBe("10023");
    expect(JSON.stringify(error.diagnostic)).not.toContain("synthetic-secret-material");
    expect(JSON.stringify(error.diagnostic)).not.toContain("upstream sentence");
  });

  it("maps a free-allocation exhaustion envelope to PROVIDER_RATE_LIMITED", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson(null, 200, [{ code: 4006, message: "Free plan daily Neurons allocation exceeded" }]));
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
  });

  it("rejects an empty inference response", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({ response: "   " }));
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_INVALID_RESPONSE" });
  });

  it("records finish/usage/limit/shape breakdown on an empty length-limited response without body text", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({
      choices: [{ message: { content: "" }, finish_reason: "length" }],
      usage: { prompt_tokens: 120, completion_tokens: 2560, total_tokens: 2680, completion_tokens_details: { reasoning_tokens: 2500 } },
    }));
    const error = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught) as OriginProviderError;
    expect(error.code).toBe("PROVIDER_INVALID_RESPONSE");
    expect(error.diagnostic).toMatchObject({
      finishReason: "length",
      usagePromptTokens: 120,
      usageCompletionTokens: 2560,
      usageReasoningTokens: 2500,
      completionLimitReached: true,
      emptyResponseShape: "content-empty",
    });
  });

  it("records response-empty shape and no limit flag when usage is absent", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson({ response: "   " }));
    const error = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught) as OriginProviderError;
    expect(error.diagnostic).toMatchObject({ emptyResponseShape: "response-empty", completionLimitReached: false, usageCompletionTokens: 0 });
    expect(error.diagnostic?.finishReason).toBeUndefined();
  });

  it("never leaks tokens or upstream bodies into errors", async () => {
    const fetchMock = fullFetch(async () => new Response(`failure body mentioning ${PROOF_TOKEN} and ${AI_TOKEN}`, { status: 500 }));
    const error = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught) as OriginProviderError;
    expect(error).toBeInstanceOf(OriginProviderError);
    expect(error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(String(error)).not.toContain(PROOF_TOKEN);
    expect(String(error)).not.toContain(AI_TOKEN);
    expect(JSON.stringify(error.diagnostic ?? {})).not.toContain(PROOF_TOKEN);
    expect(JSON.stringify(error.diagnostic ?? {})).not.toContain(AI_TOKEN);
  });

  it("stops the route for the rest of the UTC day after a 4006 pool-exhaustion failure", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson(null, 429, [{ code: 4006, message: "Account limited" }]));
    const first = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS })
      .catch((caught: unknown) => caught) as OriginProviderError;
    expect(first).toBeInstanceOf(OriginProviderError);
    expect(first.code).toBe("PROVIDER_RATE_LIMITED");
    expect(first.diagnostic?.upstreamErrorCode).toBe("4006");
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Same UTC day, one minute before midnight: skipped before any network
    // call — not even the plan-proof reads are paid again.
    const lateSameDay = Date.parse("2026-12-30T23:59:00.000Z");
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: lateSameDay }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "pool-exhausted" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("releases the pool-exhaustion stop at the UTC day boundary", async () => {
    let inferenceCalls = 0;
    const fetchMock = fullFetch(async () => {
      inferenceCalls += 1;
      if (inferenceCalls === 1) return cloudflareJson(null, 429, [{ code: 3036, message: "Account limited" }]);
      return cloudflareJson({
        response: "回復後の確認結果です。",
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      });
    });
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    const nextUtcDay = Date.parse("2026-12-31T00:00:00.000Z");
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: nextUtcDay });
    expect(result.text).toBe("回復後の確認結果です。");
    expect(inferenceCalls).toBe(2);
  });

  it("backs off only briefly after a 3040 temporary-capacity failure, never for the day", async () => {
    let inferenceCalls = 0;
    const fetchMock = fullFetch(async () => {
      inferenceCalls += 1;
      if (inferenceCalls === 1) return cloudflareJson(null, 429, [{ code: 3040, message: "Out of capacity" }]);
      return cloudflareJson({
        response: "容量回復後の結果です。",
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      });
    });
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED", diagnostic: { upstreamErrorCode: "3040" } });
    const callsAfterFailure = fetchMock.mock.calls.length;

    // Inside the short cooldown the route is skipped before any network call.
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + ORIGIN_CF_CAPACITY_COOLDOWN_MS - 1 }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "capacity-cooldown" });
    expect(fetchMock.mock.calls.length).toBe(callsAfterFailure);

    // After the cooldown the route runs again on the same UTC day — a 3040 is
    // never mistaken for the day-long pool stop.
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + ORIGIN_CF_CAPACITY_COOLDOWN_MS });
    expect(result.text).toBe("容量回復後の結果です。");
    expect(inferenceCalls).toBe(2);
  });

  it("does not stop the route after a 429 whose code is not a classified one", async () => {
    let inferenceCalls = 0;
    const fetchMock = fullFetch(async () => {
      inferenceCalls += 1;
      if (inferenceCalls === 1) return cloudflareJson(null, 429, [{ code: 10023, message: "unrelated failure" }]);
      return cloudflareJson({
        response: "再試行後の結果です。",
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      });
    });
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    const result = await executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS });
    expect(result.text).toBe("再試行後の結果です。");
    expect(inferenceCalls).toBe(2);
  });

  it("prefers the pool-exhaustion stop when an envelope carries both classified codes", async () => {
    const fetchMock = fullFetch(async () => cloudflareJson(null, 429, [
      { code: 3040, message: "Out of capacity" },
      { code: 4006, message: "Account limited" },
    ]));
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await expect(executeOriginCloudflareProvider(request, enabledEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS + ORIGIN_CF_CAPACITY_COOLDOWN_MS + 1 }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "pool-exhausted" });
  });
});

describe("executeOriginCloudflareProviderStream", () => {
  beforeEach(() => {
    resetOriginCloudflareRouteStateForTests();
  });

  const streamEncoder = new TextEncoder();
  function sseResponse(parts: string[], status = 200) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(streamEncoder.encode(part));
        controller.close();
      },
    });
    return new Response(body, { status, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
  }
  const cfEvent = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

  function streamFetch(inference: (init?: RequestInit) => Promise<Response>) {
    const proof = proofFetch();
    return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("/ai/run/")) return inference(init);
      return proof(url as string);
    });
  }

  it("forwards each fragment as it arrives in incremental release mode and returns the joined text", async () => {
    const fetchMock = streamFetch(async (init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.stream).toBe(true);
      expect(body.max_tokens).toBe(4096);
      expect(Object.keys(body).sort()).toEqual(["max_tokens", "messages", "stream", "temperature"]);
      return sseResponse([
        cfEvent({ response: "第2" }),
        cfEvent({ response: "経路の" }),
        cfEvent({ response: "回答です。" }),
        cfEvent({ usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } }),
        "data: [DONE]\n\n",
      ]);
    });
    const deltas: string[] = [];
    const result = await executeOriginCloudflareProviderStream(
      { ...request, streamRelease: "incremental" },
      { onDelta: (text) => deltas.push(text) },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    );
    // Progressive display: the genuine fragments arrive in order, never one
    // held-back full-text release at the end.
    expect(deltas).toEqual(["第2", "経路の", "回答です。"]);
    expect(result.text).toBe("第2経路の回答です。");
    expect(result.transportRequestCount).toBe(4);
    expect(result.routingEvidence).toEqual(expect.objectContaining({ provider: "Cloudflare", attempt: 2, fallbackUsed: true }));
    expect(result.usage).toEqual({ promptTokens: 100, completionTokens: 50, totalTokens: 150, costUsd: 0 });
  });

  it("releases the first fragment before the stream completes in incremental release mode", async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller; },
    });
    const fetchMock = streamFetch(async () => new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    }));
    const deltas: string[] = [];
    const pending = executeOriginCloudflareProviderStream(
      { ...request, streamRelease: "incremental" },
      { onDelta: (text) => deltas.push(text) },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    );
    // The plan proof runs first (3 reads + the inference send); wait until
    // the inference request has actually been made and its stream is open.
    await vi.waitFor(() => { expect(streamController).toBeDefined(); });
    streamController!.enqueue(streamEncoder.encode(cfEvent({ response: "最初の" })));
    await new Promise((resolve) => setTimeout(resolve, 25));
    // The stream is still open (generation in progress), yet the first
    // fragment has already been released for display.
    expect(deltas).toEqual(["最初の"]);
    streamController!.enqueue(streamEncoder.encode(cfEvent({ response: "断片です。" })));
    streamController!.enqueue(streamEncoder.encode("data: [DONE]\n\n"));
    streamController!.close();
    const result = await pending;
    expect(result.text).toBe("最初の断片です。");
    expect(deltas).toEqual(["最初の", "断片です。"]);
  });

  it("holds all text until the stream terminates in hold mode and releases it once", async () => {
    const fetchMock = streamFetch(async () => sseResponse([
      cfEvent({ response: "保持" }),
      cfEvent({ response: "対象の回答" }),
      "data: [DONE]\n\n",
    ]));
    const deltas: string[] = [];
    const result = await executeOriginCloudflareProviderStream(
      request,
      { onDelta: (text) => deltas.push(text) },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    );
    expect(deltas).toEqual(["保持対象の回答"]);
    expect(result.text).toBe("保持対象の回答");
  });

  it("fails closed when the stream ends without DONE, even in incremental release mode", async () => {
    const fetchMock = streamFetch(async () => sseResponse([
      cfEvent({ response: "未完の回答" }),
    ]));
    const deltas: string[] = [];
    await expect(executeOriginCloudflareProviderStream(
      { ...request, streamRelease: "incremental" },
      { onDelta: (text) => deltas.push(text) },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    )).rejects.toMatchObject({ code: "PROVIDER_INVALID_RESPONSE", diagnostic: { transportRequestCount: 4 } });
    // The fragment was shown provisionally, but the execution failed closed:
    // no result is returned, so downstream admission discards it.
    expect(deltas).toEqual(["未完の回答"]);
  });

  it("classifies a pool-exhaustion HTTP failure like the blocking executor and stops the route", async () => {
    const fetchMock = streamFetch(async () => cloudflareJson(null, 429, [{ code: 3036, message: "Account limited" }]));
    await expect(executeOriginCloudflareProviderStream(
      { ...request, streamRelease: "incremental" },
      { onDelta: () => undefined },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    )).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED", diagnostic: { transportRequestCount: 4 } });
    // The classified failure recorded the day-long pool stop, so the next
    // streaming execution skips the route before any network call.
    const callsBefore = fetchMock.mock.calls.length;
    await expect(executeOriginCloudflareProviderStream(
      request,
      { onDelta: () => undefined },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    )).rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "pool-exhausted" });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("suppresses thinking only on the findings-JSON stream route", async () => {
    const { ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION } = await import("./originReviewFindingsJson.js");
    const payload = JSON.stringify({
      conclusion: "問題があります。",
      findings: [],
      improvedCode: "",
      equivalence: "同じです。",
      boundary: "空でも同じです。",
      verificationCheck: "",
      selfReport: null,
    });
    const fetchMock = streamFetch(async (init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
      expect(body.stream).toBe(true);
      return sseResponse([
        cfEvent({ response: payload }),
        cfEvent({ usage: { prompt_tokens: 800, completion_tokens: 100, total_tokens: 900 } }),
        "data: [DONE]\n\n",
      ]);
    });
    const deltas: string[] = [];
    const result = await executeOriginCloudflareProviderStream(
      { ...request, messages: [{ role: "user", content: "次のPythonコードをレビューしてください。\n```python\ndef f():\n    return 1\n```" }], cloudflareSystemInstruction: ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION },
      { onDelta: (text) => deltas.push(text) },
      enabledEnv,
      fetchMock as unknown as OriginFetch,
      { nowMs: NOW_MS },
    );
    expect(result.text).toContain("## 結論");
    expect(deltas.join("")).not.toContain('"conclusion"');
  });

  it("adopts plain prose on the findings stream route and records it; broken JSON still rejects", async () => {
    const { ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION } = await import("./originReviewFindingsJson.js");
    const jsonRequest = { ...request, messages: [{ role: "user" as const, content: "次のPythonコードをレビューしてください。\n```python\ndef f():\n    return 1\n```" }], cloudflareSystemInstruction: ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION };
    const proseFetch = streamFetch(async () => sseResponse([
      cfEvent({ response: "問題は見つかりませんでした。" }),
      cfEvent({ usage: { prompt_tokens: 800, completion_tokens: 30, total_tokens: 830 } }),
      "data: [DONE]\n\n",
    ]));
    const deltas: string[] = [];
    const result = await executeOriginCloudflareProviderStream(
      jsonRequest,
      { onDelta: (text) => deltas.push(text) },
      enabledEnv,
      proseFetch as unknown as OriginFetch,
      { nowMs: NOW_MS },
    );
    expect(result.text).toBe("問題は見つかりませんでした。");
    expect(deltas).toEqual(["問題は見つかりませんでした。"]);
    expect(result.findingsJsonPlainTextFallback).toEqual({
      detail: "no-object",
      responseBodyChars: "問題は見つかりませんでした。".length,
      unstructured: false,
    });
    const brokenFetch = streamFetch(async () => sseResponse([
      cfEvent({ response: "{broken" }),
      "data: [DONE]\n\n",
    ]));
    await expect(executeOriginCloudflareProviderStream(
      jsonRequest,
      { onDelta: () => undefined },
      enabledEnv,
      brokenFetch as unknown as OriginFetch,
      { nowMs: NOW_MS },
    )).rejects.toMatchObject({
      code: "PROVIDER_INVALID_RESPONSE",
      diagnostic: { findingsJsonRejectReason: "not-json", findingsJsonRejectDetail: "broken-json" },
    });
  });

  it("skips the route before any network call when the flag is unset", async () => {
    const fetchMock = vi.fn();
    await expect(executeOriginCloudflareProviderStream(request, { onDelta: () => undefined }, {} as NodeJS.ProcessEnv, fetchMock as unknown as OriginFetch, { nowMs: NOW_MS }))
      .rejects.toMatchObject({ name: "OriginCloudflarePreflightError", reason: "not-enabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

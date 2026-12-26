import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { originCloudflareRouteSystemInstruction, originGroqRouteSystemInstruction } from "./originChatResponsePolicy";
import { OriginProviderError, type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

const evidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const catalogNow = () => Date.parse(evidence.verifiedAt) + 1;
const result = (text: string): OriginProviderExecutionResult => ({
  text,
  actualCostUsd: 0,
  providerDataPolicy: { allowProviderFallbacks: false, dataCollection: "deny", requireZeroDataRetention: true },
  routingEvidence: {
    requestedModel: evidence.modelId,
    servedModel: evidence.modelId,
    strategy: "adaptive-primary",
    provider: "OpenRouter",
    attempt: 1,
    fallbackUsed: false,
  },
  usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6, costUsd: 0 },
});

function appWith(streamExecute: OriginProviderStreamExecutor) {
  const app = express();
  app.use(express.json());
  app.use(createOriginStreamingChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-key" },
    streamExecute,
    catalogNow,
    createRequestId: () => "origin-stream-test",
  }));
  app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
  return app;
}

describe("createOriginStreamingChatRouter", () => {
  it("forwards provider deltas directly without post-completion artificial splitting", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("first");
      handlers.onDelta(" second");
      return result("first second");
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "短い案内文を作ってください" }] });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(response.headers["x-origin-stream-source"]).toBe("upstream");
    expect(response.headers["x-origin-stream-protocol"]).toBe("origin-verified-sse-v1");
    expect(response.headers["x-origin-free-only"]).toBe("true");
    expect(response.headers["x-origin-cost-evidence"]).toBe("NOT_MEASURED");
    expect(response.headers["x-origin-cost-usd"]).toBeUndefined();
    expect(response.headers["x-origin-billing-tier"]).toBeUndefined();
    expect(response.headers["x-origin-model-id"]).toBe(evidence.modelId);
    expect(response.text).toContain(`data: {"type":"delta","text":"first"}`);
    expect(response.text).toContain(`data: {"type":"delta","text":" second"}`);
    expect(response.text).toContain(`data: {"type":"complete","modelId":"${evidence.modelId}","servedModel":"${evidence.modelId}","costEvidenceStatus":"NOT_MEASURED","fallbackUsed":false}`);
    expect(response.text).toMatch(/data: \[DONE\]\s*$/);
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it("streams with the assistant-turn value redacted from the provider payload (S-1b)", async () => {
    let seenMessages: unknown;
    const streamExecute = vi.fn(async (providerRequest, handlers) => {
      seenMessages = (providerRequest as { messages?: unknown }).messages;
      handlers.onDelta("回答");
      return result("回答");
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [
        { role: "user", content: "問い合わせメールの下書きを作ってください" },
        { role: "assistant", content: "下書きです。連絡先は nori@sample.co.jp です。" },
        { role: "user", content: "もう少し短くしてください" },
      ] });
    expect(response.status).toBe(200);
    expect(streamExecute).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(seenMessages)).not.toContain("nori@sample.co.jp");
    expect(JSON.stringify(seenMessages)).not.toContain("sample.co.jp");
  });

  it("delegates plain date / weekday questions to the non-streaming router's deterministic date branch (Q11-01)", async () => {
    // Regression pin for the 2026-11-29 production failure: the
    // arithmetic shapes delegated, but 「今日は何曜日？」 did not, so
    // the streamed model answered it from the runtime's UTC date
    // (Saturday Nov 28) while JST was already Sunday Nov 29. Every
    // enumerated date shape must delegate; the deterministic branch
    // downstream answers from the shared Asia/Tokyo civil date.
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("回答");
      return result("回答");
    }) as unknown as OriginProviderStreamExecutor;
    const app = appWith(streamExecute);
    for (const content of [
      "今日は何曜日ですか？",
      "今日は何月何日ですか？",
      "明日は何曜日ですか？",
      "2026年12月25日は何曜日ですか？",
      "What day of the week is it today?",
    ]) {
      const response = await request(app)
        .post("/api/chat")
        .set("Accept", "text/event-stream")
        .send({ messages: [{ role: "user", content }] });
      expect(response.status, content).toBe(418);
      expect(response.body, content).toEqual({ delegated: true });
    }
    expect(streamExecute).not.toHaveBeenCalled();
  });

  it("delegates a blocked screen to the non-streaming router instead of streaming (S-1b)", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("回答");
      return result("回答");
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "Authorization: Bearer synthetic_token_value_123456" }] });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });

  it("requests incremental release for ordinary chat and hold-until-verified when review is required", async () => {
    const seenReleases: unknown[] = [];
    const streamExecute = vi.fn(async (providerRequest, handlers) => {
      seenReleases.push((providerRequest as { streamRelease?: unknown }).streamRelease);
      handlers.onDelta("回答");
      return result("回答");
    }) as unknown as OriginProviderStreamExecutor;
    const app = appWith(streamExecute);

    const ordinary = await request(app)
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "短い案内文を作ってください" }] });
    expect(ordinary.status).toBe(200);

    const reviewRequired = await request(app)
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "契約書のチェックポイントを教えてください" }] });
    expect(reviewRequired.status).toBe(200);

    // Ordinary responses render progressively; a response the review policy
    // flags (here: a consequential contract question) keeps the original
    // release-after-verification behavior.
    expect(seenReleases).toEqual(["incremental", "hold-until-verified"]);
    expect(streamExecute).toHaveBeenCalledTimes(2);
  });

  it("passes the coherent multi-turn context window to the streaming provider", async () => {
    const streamExecute = vi.fn(async (providerRequest, handlers) => {
      expect(providerRequest.messages).toEqual([
        { role: "user", content: "合言葉は ORIGIN-CONTEXT-42 です。" },
        { role: "assistant", content: "覚えました。" },
        { role: "user", content: "さきほどの合言葉を答えてください。" },
      ]);
      // Route-3 activation wiring: the compact Groq substitute rides along on the
      // request while the standard instruction stays full-size for routes 1 and 2.
      expect(providerRequest.groqSystemInstruction).toBe(originGroqRouteSystemInstruction());
      expect(providerRequest.groqSystemInstruction?.length).toBeLessThanOrEqual(9_350); // I-4: compact budget 3,800 (INTENT_I4_DESIGN_2026-11-21); CB-4: raised to 4,800 (CODEBENCH_CB4_DESIGN_2026-11-23); CB-5: raised to 5,600 (CODEBENCH_CB5_DESIGN_2026-11-23); CB-6: raised to 6,000 (CODEBENCH_CB6_DESIGN_2026-11-25); CB-7: raised to 6,200 (CODE_E05_E02_DIAGNOSIS_2026-11-26); V-1: raised to 6,700 (CODE_CB7_CONFIRM_DIAGNOSIS_2026-11-27); CB-9: raised to 7,700 (CB-8 residual defects, 2026-12-01); DR-C05/C06: raised to 8,600 (external-evaluation follow-up, 2026-12-01); DR-C05/C06 detail: raised to 9,350 (external-evaluation teachings, 2026-12-01)
      expect(providerRequest.systemInstruction.length).toBeGreaterThan(9_000);
      expect(providerRequest.systemInstruction).not.toContain("Business planning & marketing protocol");
      // Route-2 wiring: the deduplicated variant rides along for the
      // Cloudflare executor while the standard instruction stays full-size.
      expect(providerRequest.cloudflareSystemInstruction).toBe(originCloudflareRouteSystemInstruction(providerRequest.systemInstruction, providerRequest.plan.taskType));
      expect(providerRequest.cloudflareSystemInstruction?.length).toBeLessThan(providerRequest.systemInstruction.length);
      handlers.onDelta("ORIGIN-CONTEXT-42");
      return result("ORIGIN-CONTEXT-42");
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [
        { role: "user", content: "合言葉は ORIGIN-CONTEXT-42 です。" },
        { role: "assistant", content: "覚えました。" },
        { role: "user", content: "さきほどの合言葉を答えてください。" },
      ] });
    expect(response.status).toBe(200);
    expect(response.text).toContain(`data: {"type":"delta","text":"ORIGIN-CONTEXT-42"}`);
    expect(response.text).toMatch(/data: \[DONE\]\s*$/);
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it("carries the compact planning playbook on the route-3 instruction for a planning request", async () => {
    const streamExecute = vi.fn(async (providerRequest, handlers) => {
      // Routes 1 and 2 receive the full planning protocol via the quality policy.
      expect(providerRequest.systemInstruction).toContain("Business planning & marketing protocol");
      expect(providerRequest.systemInstruction).toContain("Required parts for this kind");
      // Route 3 receives the compact playbook appended to the unchanged base
      // substitute — the mandatory parts the round-2 measurement (all seven
      // briefs served by route 3) found missing on every brief.
      expect(providerRequest.groqSystemInstruction?.startsWith(originGroqRouteSystemInstruction())).toBe(true);
      expect(providerRequest.groqSystemInstruction).toContain("Business planning rules for this request (kind: campaign-plan)");
      expect(providerRequest.groqSystemInstruction).toContain("受注 120件");
      expect(providerRequest.groqSystemInstruction).toContain("商談 600件");
      expect(providerRequest.groqSystemInstruction).toContain("Ownership and deadlines");
      handlers.onDelta("計画です");
      return result("計画です");
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "今年度の売上目標は6,000万円、平均単価は50万円、成約率は20%です。必要な商談数とリード数を逆算して、達成計画を立てて。" }] });

    expect(response.status).toBe(200);
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it("keeps task-specific clarification guidance when the user answers with a short choice", async () => {
    const streamExecute = vi.fn(async (providerRequest, handlers) => {
      expect(providerRequest.systemInstruction).toContain("Requirement clarification mode (adaptive");
      expect(providerRequest.systemInstruction).toContain("user-workflows");
      expect(providerRequest.systemInstruction).toContain("storage-sharing");
      expect(providerRequest.systemInstruction).toContain("Never ask the same requirement twice");
      handlers.onDelta("確認を続けます");
      return result("確認を続けます");
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [
        { role: "user", content: "ウェブアプリで売上を管理できるようにしてください" },
        { role: "assistant", content: "簡易版と複数人利用版のどちらにしますか？ 1. 簡易版 2. 複数人利用版" },
        { role: "user", content: "1" },
      ] });

    expect(response.status).toBe(200);
    expect(response.text).toContain('"type":"complete"');
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["supplied pricing transformation", "この文章を200字以内に短くして。『新サービスは10月開始予定で、詳細料金は来週確定します。』"],
    ["hypothetical freshness failure", "最新の為替レートを検索できない状態だと仮定します。1ドルが何円か断定せず、安全な次の行動を示してください。"],
    ["stable pricing concept", "価格弾力性の意味を実務向けに説明してください。"],
  ])("keeps %s on the upstream streaming path", async (_label, prompt) => {
    const streamExecute = vi.fn(async (providerRequest, handlers) => {
      expect(providerRequest.systemInstruction).toContain("For complex multi-part requests, use as many distinct points as needed");
      expect(providerRequest.systemInstruction).toContain("Distinguish user-provided claims explicitly");
      handlers.onDelta("streamed");
      return result("streamed");
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: prompt }] });
    expect(response.status).toBe(200);
    expect(response.text).toContain('"type":"complete"');
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["cloudflare", "@cf/google/gemma-4-26b-a4b-it", "Cloudflare", 2],
    ["groq", "openai/gpt-oss-120b", "Groq", 3],
  ])("carries verified %s fallback evidence verbatim into the complete event", async (_route, servedModel, provider, attempt) => {
    // Mirrors the failover executor: the fallback route's fully verified
    // text is delivered as a single delta and the result carries that
    // route's own routing evidence (fallbackUsed: true).
    const fallbackResult: OriginProviderExecutionResult = {
      text: "フォールバック経由の検証済み回答",
      actualCostUsd: 0,
      providerDataPolicy: { allowProviderFallbacks: false, dataCollection: "deny", requireZeroDataRetention: true },
      routingEvidence: {
        requestedModel: servedModel,
        servedModel,
        strategy: "verified-free-failover",
        provider,
        attempt,
        fallbackUsed: true,
      },
      usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6, costUsd: 0 },
    };
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta(fallbackResult.text);
      return fallbackResult;
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "短い案内文を作ってください" }] });

    expect(response.status).toBe(200);
    expect(response.headers["x-origin-stream-protocol"]).toBe("origin-verified-sse-v1");
    expect(response.text).toContain(`data: {"type":"delta","text":"フォールバック経由の検証済み回答"}`);
    expect(response.text).toContain(`data: {"type":"complete","modelId":"${evidence.modelId}","servedModel":"${servedModel}","costEvidenceStatus":"NOT_MEASURED","fallbackUsed":true}`);
    expect(response.text).toMatch(/data: \[DONE\]\s*$/);
  });

  it("marks the complete event truncated for a length-limited partial answer (PKG-2)", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("途中で終わる回答");
      return { ...result("途中で終わる回答"), truncated: true };
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "短い案内文を作ってください" }] });

    expect(response.status).toBe(200);
    // The completion proof stays fully valid; only the truncated flag is
    // added, so the client keeps the partial text and shows the incomplete
    // notice instead of discarding the answer as a failure.
    expect(response.text).toContain(`data: {"type":"complete","modelId":"${evidence.modelId}","servedModel":"${evidence.modelId}","costEvidenceStatus":"NOT_MEASURED","fallbackUsed":false,"truncated":true}`);
    expect(response.text).toMatch(/data: \[DONE\]\s*$/);
  });

  it("ends a failed partial stream without a completion proof or DONE", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("unverified partial");
      throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "private detail", 502, false);
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "文章を作ってください" }] });
    expect(response.status).toBe(200);
    expect(response.text).toContain(`data: {"type":"delta","text":"unverified partial"}`);
    expect(response.text).toContain(`data: {"type":"error"}`);
    expect(response.text).not.toContain('"type":"complete"');
    expect(response.text).not.toContain("[DONE]");
  });

  it("returns a safe JSON failure when the upstream fails before the first delta", async () => {
    const streamExecute = vi.fn(async () => {
      throw new OriginProviderError("PROVIDER_UNAVAILABLE", "private upstream body", 503, true, undefined, { upstreamErrorType: "private-diagnostic" });
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "文章を作ってください" }] });
    expect(response.status).toBe(503);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toMatchObject({ code: "PROVIDER_UNAVAILABLE", retryable: true, retryAttempted: false, requestId: "origin-stream-test" });
    expect(JSON.stringify(response.body)).not.toContain("private-");
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it("includes the sanitized per-route failure diagnostic in the pre-stream JSON failure", async () => {
    const streamExecute = vi.fn(async () => {
      throw new OriginProviderError("PROVIDER_RATE_LIMITED", "private upstream body", 429, false, 120, {
        upstreamStatus: 429,
        upstreamErrorCode: "10023",
        transportRequestCount: 4,
        failoverAttempts: [
          { providerId: "openrouter-free", modelId: "google/gemma-4-31b-it:free", outcome: "availability-error", errorCode: "PROVIDER_RATE_LIMITED", upstreamStatus: 429, transportRequestCount: 1 },
          { providerId: "cloudflare-workers-ai-free", modelId: "@cf/google/gemma-4-26b-a4b-it", outcome: "availability-error", errorCode: "PROVIDER_RATE_LIMITED", upstreamStatus: 429, upstreamErrorCode: "10023", transportRequestCount: 4 },
        ],
      });
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "文章を作ってください" }] });
    expect(response.status).toBe(429);
    expect(response.body.diagnostic).toEqual({
      upstreamStatus: 429,
      upstreamErrorCode: "10023",
      transportRequestCount: 4,
      failoverAttempts: [
        { providerId: "openrouter-free", modelId: "google/gemma-4-31b-it:free", outcome: "availability-error", errorCode: "PROVIDER_RATE_LIMITED", upstreamStatus: 429, transportRequestCount: 1 },
        { providerId: "cloudflare-workers-ai-free", modelId: "@cf/google/gemma-4-26b-a4b-it", outcome: "availability-error", errorCode: "PROVIDER_RATE_LIMITED", upstreamStatus: 429, upstreamErrorCode: "10023", transportRequestCount: 4 },
      ],
    });
    expect(JSON.stringify(response.body)).not.toContain("private");
  });

  it.each([
    ["capability question", "あなたは何ができるのですか？"],
    ["current information with a modifier", "今日のAIニュースを教えてください"],
    ["explicit research", "候補サービスを調査して、公開情報の出典を探してください"],
  ])("delegates %s to the legacy grounded/local fail-closed path", async (_label, prompt) => {
    const streamExecute = vi.fn() as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: prompt }] });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });

  // R-PR-9b: current-officeholder questions are a high-risk category
  // and now route to grounded research even without a freshness marker,
  // so they delegate like the explicit-research shapes above instead of
  // reaching the streaming path.
  it("delegates a current-officeholder question to the grounded path (R-PR-9b)", async () => {
    const streamExecute = vi.fn() as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "日本の内閣総理大臣は誰ですか？" }] });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });

  // S-PR-1 output-side assertion gate: a volatile-fact question with no
  // freshness marker reaches this router directly. An answer asserting a
  // stale value in current form must never reach the client — the buffered
  // deltas are replaced by the could-not-confirm form. (The specimen is a
  // volatile statistic that still takes the direct path; the original
  // officeholder specimen is delegated since R-PR-9b, see above.)
  it("replaces an ungrounded current assertion on a volatile-fact question (S-PR-1)", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("現在の有効求人倍率は");
      handlers.onDelta("1.25倍です。");
      return result("現在の有効求人倍率は1.25倍です。");
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "有効求人倍率はいくつですか？" }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("現在の情報は確認できなかったため");
    expect(response.text).not.toContain("1.25");
    expect(response.text).toContain(`"type":"complete"`);
    expect(streamExecute).toHaveBeenCalledTimes(1);
  });

  it("flushes buffered deltas unchanged when the answer makes no current assertion (S-PR-1)", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("日本の内閣総理大臣は");
      handlers.onDelta("国会で指名され、天皇に任命されます。");
      return result("日本の内閣総理大臣は国会で指名され、天皇に任命されます。");
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "日本の内閣総理大臣はどうやって決まりますか？" }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain(`data: {"type":"delta","text":"日本の内閣総理大臣は"}`);
    expect(response.text).toContain(`data: {"type":"delta","text":"国会で指名され、天皇に任命されます。"}`);
    expect(response.text).not.toContain("確認できなかったため");
  });

  it("logs stage timing on completion: first delta, served route, per-attempt durations", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const streamExecute = vi.fn(async (_providerRequest, handlers) => {
        handlers.onDelta("回答");
        return {
          ...result("回答"),
          routingEvidence: {
            requestedModel: evidence.modelId,
            servedModel: "@cf/google/gemma-4-26b-a4b-it",
            strategy: "adaptive-primary",
            provider: "Cloudflare",
            attempt: 2,
            fallbackUsed: true,
          },
          attempts: [
            { providerId: "openrouter-free", modelId: evidence.modelId, outcome: "availability-error", errorCode: "PROVIDER_UNAVAILABLE", durationMs: 120 },
            { providerId: "cloudflare-workers-ai-free", modelId: "@cf/google/gemma-4-26b-a4b-it", outcome: "succeeded", durationMs: 1500 },
          ],
        } as OriginProviderExecutionResult;
      }) as unknown as OriginProviderStreamExecutor;
      const response = await request(appWith(streamExecute))
        .post("/api/chat")
        .set("Accept", "text/event-stream")
        .send({ messages: [{ role: "user", content: "短い案内文を作ってください" }] });

      expect(response.status).toBe(200);
      const completed = infoSpy.mock.calls
        .filter((call) => call[0] === "[origin-chat] upstream stream completed")
        .map((call) => call[1] as Record<string, unknown>);
      expect(completed).toHaveLength(1);
      expect(typeof completed[0].firstDeltaMs).toBe("number");
      expect(completed[0].firstDeltaMs as number).toBeGreaterThanOrEqual(0);
      expect(completed[0].firstDeltaMs as number).toBeLessThanOrEqual(completed[0].durationMs as number);
      expect(completed[0].servedModel).toBe("@cf/google/gemma-4-26b-a4b-it");
      expect(completed[0].fallbackUsed).toBe(true);
      expect(completed[0].routeAttempts).toEqual([
        { providerId: "openrouter-free", outcome: "availability-error", durationMs: 120 },
        { providerId: "cloudflare-workers-ai-free", outcome: "succeeded", durationMs: 1500 },
      ]);
    } finally {
      infoSpy.mockRestore();
    }
  });
});

import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";

/**
 * Rate-limit outer guard on POST /api/chat (CodeQL js/missing-rate-limiting):
 * the router carries an express-rate-limit guard in the same style as the
 * agent router's outer guard — sustained ceiling of 60 requests per minute
 * per IP, answering with the shared 429 contract (CHAT_RATE_LIMITED +
 * Retry-After) that the client already renders as a recoverable wait.
 */
const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;

const executeMock = vi.fn().mockResolvedValue({
  text: "安全な確認結果です。",
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
});
const researchMock = vi.fn().mockResolvedValue({ ok: false, sources: [] });

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute: executeMock as unknown as OriginChatExecutor,
    research: researchMock as unknown as OriginResearchExecutor,
    researchSynthesis: null,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-rate-limit-test",
  }));
  return app;
}

async function ask(app: express.Express) {
  return request(app)
    .post("/api/chat")
    .send({ messages: [{ role: "user", content: "短い案内文を読みやすく整えてください" }] });
}

describe("createOriginChatRouter rate-limit guard", () => {
  it("lets a normal chat request through", async () => {
    const response = await ask(createApp());
    expect(response.status).toBe(200);
    expect(response.body.content).toBe("安全な確認結果です。");
  });

  it("answers 429 with the shared CHAT_RATE_LIMITED contract once the per-minute ceiling is exceeded", async () => {
    const app = createApp();
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const response = await ask(app);
      expect(response.status).toBe(200);
    }
    const limited = await ask(app);
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("CHAT_RATE_LIMITED");
    expect(limited.body.retryable).toBe(true);
    expect(limited.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(limited.body.retryAfterMs).toBe(limited.body.retryAfterSeconds * 1_000);
    expect(limited.headers["retry-after"]).toBe(String(limited.body.retryAfterSeconds));
  });
});

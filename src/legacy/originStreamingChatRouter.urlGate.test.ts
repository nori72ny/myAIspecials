import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

/**
 * DR-P09 streaming wiring (defect register §8): a streamed answer
 * cannot be corrected after its deltas are emitted, so for the
 * URL-risk question classes (institutional / procedural — the
 * production Q14-03 shape) the answer is buffered and any URL the
 * user did not supply is stripped before release. Ordinary questions
 * keep progressive streaming and are delivered verbatim.
 */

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
    createRequestId: () => "origin-stream-url-gate-test",
  }));
  app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
  return app;
}

const FABRICATED_LINK_ANSWER =
  "マイナンバーカードの申請は、[専用ポータル](https://koza.mae-japan.jp/apply)からオンラインで行えます。市区町村の窓口でも受け付けています。";

describe("DR-P09 unverified-URL gate (streaming router)", () => {
  it("buffers a procedural answer and releases it with the invented link stripped", async () => {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta(FABRICATED_LINK_ANSWER);
      return result(FABRICATED_LINK_ANSWER);
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "マイナンバーカードの申請方法を教えてください" }] });

    expect(response.status).toBe(200);
    expect(response.text).not.toContain("koza.mae-japan.jp");
    expect(response.text).not.toContain("https://koza");
    expect(response.text).toContain("専用ポータル");
    expect(response.text).toContain("市区町村の窓口でも受け付けています");
  });

  it("keeps progressive delivery for a non-risk question (answer delivered verbatim)", async () => {
    const answer = "光合成は、植物が光のエネルギーを使って二酸化炭素と水から糖を作る仕組みです。";
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta(answer);
      return result(answer);
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "光合成の仕組みを教えてください" }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("光合成は、植物が光のエネルギーを使って");
  });
});

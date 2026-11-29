import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

/**
 * DR-P10 streaming wiring (defect register §9): stage 1 puts the
 * length floor into the instruction; stage 2 runs one silent
 * expansion generation when a detail answer lands far below the
 * floor, and the addition is delivered as a final delta (plain
 * streaming) so the delivered body equals the merged answer.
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

const SHORT_ANSWER = "光合成は、植物が光のエネルギーを使って二酸化炭素と水から糖を作る仕組みです。葉緑体の中で行われ、酸素が副産物として放出されます。";
const EXPANSION = "光合成は明反応と暗反応の二段階で進みます。明反応では水が分解されてATPとNADPHが作られ、暗反応（カルビン回路）でそれらを使って二酸化炭素が固定されます。";

function appWith(streamExecute: OriginProviderStreamExecutor) {
  const app = express();
  app.use(express.json());
  app.use(createOriginStreamingChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-key" },
    streamExecute,
    catalogNow,
    createRequestId: () => "origin-stream-detail-expansion-test",
  }));
  app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
  return app;
}

describe("DR-P10 detail expansion (streaming router)", () => {
  it("appends the expansion as a final delta for a far-too-short detail answer", async () => {
    let calls = 0;
    const streamExecute = vi.fn(async (providerRequest: { messages: readonly { content: string }[]; systemInstruction: string }, handlers: { onDelta: (text: string) => void }) => {
      calls += 1;
      const last = providerRequest.messages[providerRequest.messages.length - 1]?.content ?? "";
      if (last.includes("短すぎます")) return result(EXPANSION);
      expect(providerRequest.systemInstruction).toContain("1,200文字以上");
      handlers.onDelta(SHORT_ANSWER);
      return result(SHORT_ANSWER);
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "光合成の仕組みを詳しく教えてください" }] });

    expect(response.status).toBe(200);
    expect(calls).toBe(2);
    expect(response.text).toContain("光合成は、植物が光のエネルギーを使って");
    expect(response.text).toContain("カルビン回路");
  });

  it("does not expand a short answer when detail was not requested", async () => {
    let calls = 0;
    const streamExecute = vi.fn(async (_providerRequest: unknown, handlers: { onDelta: (text: string) => void }) => {
      calls += 1;
      handlers.onDelta(SHORT_ANSWER);
      return result(SHORT_ANSWER);
    }) as unknown as OriginProviderStreamExecutor;

    const response = await request(appWith(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "光合成の仕組みを教えてください" }] });

    expect(response.status).toBe(200);
    expect(calls).toBe(1);
  });
});

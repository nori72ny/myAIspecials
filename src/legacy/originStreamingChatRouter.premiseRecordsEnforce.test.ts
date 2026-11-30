import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { ORIGIN_BUSINESS_PLANNING_MEASURED_ANSWERS } from "../lib/orchestration/OriginBusinessPlanningAudit.fixtures";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

// Wiring test for the premise-records gate's enforcement mode on the
// SSE path: with ORIGIN_BUSINESS_PLANNING_PREMISE_RECORDS_MODE=enforce,
// a planning answer is buffered until completion, its misstated
// premise-table formula cell is corrected deterministically, and the
// corrected text — not the raw stream — is what the client receives.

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

const bp7 = ORIGIN_BUSINESS_PLANNING_MEASURED_ANSWERS.find((entry) => entry.round === "round2" && entry.id === "BP-7");
if (!bp7) throw new Error("round2 BP-7 fixture missing");

// Premise table built from BP-7's own figures, so the input-fact rows
// match the request text; only the 商談数 formula cell is wrong
// (120 ÷ 20% = 600, stated 50).
const ANSWER_WITH_PREMISE_SLIP = [
  "達成計画の前提表です。",
  "| 指標 | 値 | 単位 | 対象期間 | 種別 | 根拠 |",
  "|------|----|------|----------|------|------|",
  "| 目標売上 | 6,000 | 万円 | 2027年 | 入力事実 | ユーザー指定 |",
  "| 平均単価 | 50 | 万円 | 2027年 | 入力事実 | ユーザー指定 |",
  "| 成約件数 | 120 | 件 | 2027年 | 計算結果 | 目標売上 ÷ 平均単価 |",
  "| 成約率 | 20 | % | 2027年 | 仮置き（仮定） | - |",
  "| 商談数 | 50 | 件 | 2027年 | 計算結果 | 成約件数 ÷ 成約率 |",
].join("\n");

function appWith(streamExecute: OriginProviderStreamExecutor, env: NodeJS.ProcessEnv) {
  const app = express();
  app.use(express.json());
  app.use(createOriginStreamingChatRouter({
    env,
    streamExecute,
    catalogNow,
    createRequestId: () => "origin-stream-premise-enforce-test",
  }));
  app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
  return app;
}

function streamingExecutor(): OriginProviderStreamExecutor {
  return vi.fn(async (_providerRequest, handlers) => {
    handlers.onDelta("達成計画の前提表です。\n");
    handlers.onDelta(ANSWER_WITH_PREMISE_SLIP.slice("達成計画の前提表です。\n".length));
    return result(ANSWER_WITH_PREMISE_SLIP);
  }) as unknown as OriginProviderStreamExecutor;
}

describe("premise-records gate enforcement mode (streaming router)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("delivers the corrected table and logs the enforce outcome", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(appWith(streamingExecutor(), {
      OPENROUTER_API_KEY: "synthetic-key",
      ORIGIN_BUSINESS_PLANNING_PREMISE_RECORDS_MODE: "enforce",
    }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: bp7.prompt }] });

    expect(response.status).toBe(200);
    // The raw misstated cell never reaches the client; the corrected cell does.
    expect(response.text).toContain("| 商談数 | 600 | 件 |");
    expect(response.text).not.toContain("| 商談数 | 50 | 件 |");
    const enforceCall = infoSpy.mock.calls.find(([message]) => String(message).includes("business planning premise records (enforce)"));
    expect(enforceCall).toBeDefined();
    const fields = enforceCall?.[1] as { fixedCount?: number };
    expect(fields.fixedCount).toBe(1);
    // The shadow line is not emitted for the same answer (no double count).
    const shadowCall = infoSpy.mock.calls.find(([message]) => String(message).includes("business planning premise records (shadow)"));
    expect(shadowCall).toBeUndefined();
  });

  it("without the env switch the same answer streams unchanged (shadow default)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(appWith(streamingExecutor(), {
      OPENROUTER_API_KEY: "synthetic-key",
    }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: bp7.prompt }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("| 商談数 | 50 | 件 |");
  });
});

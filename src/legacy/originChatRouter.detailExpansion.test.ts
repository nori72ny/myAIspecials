import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";
import { originDetailExpansionRequired } from "./originProviderClient";
import { originDetailLengthInstruction } from "./originChatResponsePolicy";

/**
 * DR-P10 (defect register §9; production Q14-01 on 2fbb00d7): an
 * explicit 「詳しく」 raised only the completion cap (#1600), so a
 * photosynthesis explainer finished at ~450–500 characters. Stage 1
 * turns the request into a length floor in the instruction; stage 2
 * runs ONE expansion generation when the finished answer is still
 * far below that floor.
 */

const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const FIXED_NOW = Date.parse("2026-11-29T00:00:00.000Z");

const SHORT_ANSWER = "光合成は、植物が光のエネルギーを使って二酸化炭素と水から糖を作る仕組みです。葉緑体の中で行われ、酸素が副産物として放出されます。";
const EXPANSION = "光合成は明反応と暗反応の二段階で進みます。明反応では水が分解されてATPとNADPHが作られ、暗反応（カルビン回路）でそれらを使って二酸化炭素が固定されます。光の強さや二酸化炭素濃度、温度が速度を左右する点にも注意が必要です。";
const LONG_ANSWER = `${SHORT_ANSWER}${"光合成の詳しい説明が続きます。".repeat(60)}`;

function executionResult(text: string) {
  return {
    text,
    transportRequestCount: 1,
    actualCostUsd: 0 as const,
    providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
    routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
  };
}

function createApp(firstAnswer: string) {
  const execute = vi.fn(async (providerRequest: { messages: readonly { content: string }[] }) => {
    const last = providerRequest.messages[providerRequest.messages.length - 1]?.content ?? "";
    if (last.includes("短すぎます")) return executionResult(EXPANSION);
    return executionResult(firstAnswer);
  }) as unknown as OriginChatExecutor;
  const research: OriginResearchExecutor = vi.fn().mockResolvedValue({ ok: false, sources: [], failure: { stage: "web-search", code: "NO_RESULTS" } });
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute,
    research,
    researchSynthesis: null,
    now: () => FIXED_NOW,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-detail-expansion-test",
  }));
  return { app, execute: execute as unknown as ReturnType<typeof vi.fn> };
}

describe("DR-P10 detail length (non-streaming router)", () => {
  it("stage 1: the instruction carries the length floor for a detail request", async () => {
    const { app, execute } = createApp(LONG_ANSWER);
    const response = await request(app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "光合成の仕組みを詳しく教えてください" }] });
    expect(response.status).toBe(200);
    const firstCall = execute.mock.calls[0]?.[0] as { systemInstruction: string };
    expect(firstCall.systemInstruction).toContain("1,200文字以上");
    // Stage 2 does not fire for an answer already above the trigger.
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("stage 2: a far-too-short detail answer is expanded once and merged", async () => {
    const { app, execute } = createApp(SHORT_ANSWER);
    const response = await request(app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "光合成の仕組みを詳しく教えてください" }] });
    expect(response.status).toBe(200);
    expect(execute).toHaveBeenCalledTimes(2);
    const content = String(response.body.content ?? "");
    expect(content).toContain("光合成は、植物が光のエネルギーを使って");
    expect(content).toContain("カルビン回路");
  });

  it("does not expand when detail was not requested", async () => {
    const { app, execute } = createApp(SHORT_ANSWER);
    const response = await request(app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "光合成の仕組みを教えてください" }] });
    expect(response.status).toBe(200);
    expect(execute).toHaveBeenCalledTimes(1);
    const firstCall = execute.mock.calls[0]?.[0] as { systemInstruction: string };
    expect(firstCall.systemInstruction).not.toContain("詳しい説明の指定");
  });
});

describe("DR-P10 units", () => {
  it("originDetailExpansionRequired fires only on the narrow trigger", () => {
    const detailMessages = [{ role: "user" as const, content: "光合成を詳しく教えて" }];
    const plainMessages = [{ role: "user" as const, content: "光合成を教えて" }];
    expect(originDetailExpansionRequired("review", detailMessages, SHORT_ANSWER)).toBe(true);
    expect(originDetailExpansionRequired("review", detailMessages, LONG_ANSWER)).toBe(false);
    expect(originDetailExpansionRequired("review", plainMessages, SHORT_ANSWER)).toBe(false);
    expect(originDetailExpansionRequired("implementation", detailMessages, SHORT_ANSWER)).toBe(false);
    // A brevity / length instruction wins over the detail keyword —
    // including when the keyword sits inside supplied material to
    // rewrite (the supplied-pricing transformation shape).
    const shortenMessages = [{ role: "user" as const, content: "この文章を200字以内に短くして。『詳細料金は来週確定します。』" }];
    expect(originDetailExpansionRequired("review", shortenMessages, SHORT_ANSWER)).toBe(false);
  });

  it("the instruction states the floor and the user's own specification wins", () => {
    const instruction = originDetailLengthInstruction("ja");
    expect(instruction).toContain("1,200文字以上");
    expect(instruction).toContain("そちらを優先");
  });
});

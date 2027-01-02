import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { buildOriginStableFactAnswer, ORIGIN_STABLE_FACTS } from "../search/originStableFacts";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";
import { requiresOriginGroundedResearch } from "./originChatResponsePolicy";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

/**
 * Stable-fact table wiring (STABLE_FACTS_AND_ESTAT_DESIGN_
 * 2026-11-28 §1.6): with the rollout switch ON, the questions the
 * research route refused in production （消費税率・日銀政策金利）
 * are answered from the bundled table — no research, no model —
 * while shadow mode only records the match and an expired entry
 * falls back to research.
 */
const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
// 2026-11-29 12:00 JST — both entries current.
const NOW = Date.parse("2026-11-29T03:00:00.000Z");
// 2027-01-26 12:00 JST — the successor BOJ entry's review deadline has passed.
const AFTER_BOJ_REVIEW = Date.parse("2027-01-26T03:00:00.000Z");

const executeMock = vi.fn().mockResolvedValue({
  text: "モデル側の回答です。",
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
});
const researchMock = vi.fn().mockResolvedValue({ ok: false, sources: [] });

const taxFact = ORIGIN_STABLE_FACTS.find((fact) => fact.id === "consumption-tax-rate")!;
const bojFact = ORIGIN_STABLE_FACTS.find((fact) => fact.id === "boj-policy-rate")!;

let savedMode: string | undefined;
beforeEach(() => {
  savedMode = process.env.ORIGIN_STABLE_FACT_TABLE_MODE;
});
afterEach(() => {
  if (savedMode === undefined) delete process.env.ORIGIN_STABLE_FACT_TABLE_MODE;
  else process.env.ORIGIN_STABLE_FACT_TABLE_MODE = savedMode;
  vi.restoreAllMocks();
});

function setMode(mode: "off" | "shadow" | "on" | undefined) {
  if (mode === undefined) delete process.env.ORIGIN_STABLE_FACT_TABLE_MODE;
  else process.env.ORIGIN_STABLE_FACT_TABLE_MODE = mode;
}

function createApp(mode: "off" | "shadow" | "on" | undefined, now: number = NOW) {
  setMode(mode);
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key", ...(mode ? { ORIGIN_STABLE_FACT_TABLE_MODE: mode } : {}) },
    execute: executeMock as unknown as OriginChatExecutor,
    research: researchMock as unknown as OriginResearchExecutor,
    researchSynthesis: null,
    now: () => now,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-stable-fact-test",
  }));
  return app;
}

async function ask(app: express.Express, content: string) {
  return request(app)
    .post("/api/chat")
    .send({ messages: [{ role: "user", content }] });
}

describe("stable-fact branch — mode on", () => {
  it("answers the consumption tax question from the table: no research, no model", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp("on"), "日本の消費税率は？");
    expect(response.status).toBe(200);
    expect(response.body.content).toBe(buildOriginStableFactAnswer(taxFact));
    expect(response.body.routing.answerMode).toBe("stable-fact");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("answers the BOJ policy rate question from the table", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp("on"), "日銀の政策金利は何%ですか");
    expect(response.status).toBe(200);
    expect(response.body.content).toBe(buildOriginStableFactAnswer(bojFact));
    expect(response.body.content).toContain("1.25%");
    expect(response.body.routing.answerMode).toBe("stable-fact");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("exempts table questions from the grounded-research determination", () => {
    setMode("on");
    expect(requiresOriginGroundedResearch("日本の消費税率は？")).toBe(false);
    expect(requiresOriginGroundedResearch("日銀の政策金利は何%ですか")).toBe(false);
  });

  it("an expired entry falls back: no table answer for the BOJ rate after its review deadline", async () => {
    researchMock.mockClear();
    const response = await ask(createApp("on", AFTER_BOJ_REVIEW), "日銀の政策金利は何%ですか");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).not.toBe("stable-fact");
    expect(response.body.content).not.toBe(buildOriginStableFactAnswer(bojFact));
  });

  it("near-misses keep their routes with the switch on", async () => {
    researchMock.mockClear();
    const history = await ask(createApp("on"), "消費税率の歴史は？");
    expect(history.body.routing.answerMode).not.toBe("stable-fact");
    const calculation = await ask(createApp("on"), "200万円の消費税10%込みの金額は？");
    expect(calculation.body.routing.answerMode).toBe("deterministic-calculation");
  });
});

describe("stable-fact branch — explicit shadow records and does not serve", () => {
  it("logs the would-hit record and keeps the legacy route", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await ask(createApp("shadow"), "日本の消費税率は？");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).not.toBe("stable-fact");
    const shadowCall = info.mock.calls.find(
      (call) => call[0] === "[origin-chat] stable fact table (shadow)",
    );
    expect(shadowCall).toBeDefined();
    expect(shadowCall?.[1]).toMatchObject({
      rule: "stable-fact-table",
      factId: "consumption-tax-rate",
      outcome: "would-hit",
    });
  });

  it("keeps the grounded determination in shadow", () => {
    setMode("shadow");
    expect(requiresOriginGroundedResearch("日本の消費税率は？")).toBe(true);
  });
});

describe("stable-fact branch — default on (Preview parity, 2026-12-20)", () => {
  it("answers the Skytree height with 634m and official evidence, no model/search", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp(undefined), "東京スカイツリーの高さは？");
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("**634m**");
    expect(response.body.content).toContain("https://www.tokyo-skytree.jp/about/outline/");
    expect(response.body.routing.answerMode).toBe("stable-fact");
    expect(response.body.answer.evidence[0].sourceUrl).toBe("https://www.tokyo-skytree.jp/about/outline/");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });
});

describe("streaming router delegation — mode on", () => {
  it("delegates a stable-fact question to the non-streaming router (which serves the table)", async () => {
    setMode("on");
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("ストリーミング側の回答です。");
      return executeMock();
    });
    const app = express();
    app.use(express.json());
    app.use(createOriginStreamingChatRouter({
      env: { OPENROUTER_API_KEY: "synthetic-test-key", ORIGIN_STABLE_FACT_TABLE_MODE: "on" },
      streamExecute: streamExecute as unknown as OriginProviderStreamExecutor,
      now: () => NOW,
      catalogNow: () => verifiedCatalogTime,
      createRequestId: () => "origin-stable-fact-stream-test",
    }));
    app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
    const response = await request(app)
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "日銀の政策金利は何%ですか" }] });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });
});

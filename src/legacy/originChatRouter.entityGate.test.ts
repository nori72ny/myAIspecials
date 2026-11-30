import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";
import type { OriginEntityResolution } from "../search/originEntityGate";

/**
 * Entity gate wiring (2026-11-29 fabrication defect): asked for the
 * biography of a non-existent person, production answered on the
 * direct generative path and delivered an invented biography.
 * Pre-fix trace (probe, 2026-11-29): requiresOriginGroundedResearch
 * = false, the model executor ran (answerMode "direct"), research
 * never ran. These tests pin the fixed routing: an unconfirmable
 * entity gets the fixed template with NO model call and NO search;
 * a confirmed entity is promoted to the grounded path; the switch
 * rolls the behavior back (off) or observes it (shadow).
 */
const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const NOW = Date.parse("2026-11-29T03:00:00.000Z");
const FABRICATED = "架空の人物ですが、山田フェイク太郎は東京大学を卒業し、ベンチャー企業を創業して資金調達に成功した実業家です。";

const executeMock = vi.fn().mockResolvedValue({
  text: FABRICATED,
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
});
const researchMock = vi.fn().mockResolvedValue({ ok: false, sources: [] });

function createApp(env: NodeJS.ProcessEnv, resolveExistence: (detection: { kind: "person" | "company"; name: string }) => Promise<OriginEntityResolution>) {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env,
    execute: executeMock as unknown as OriginChatExecutor,
    research: researchMock as unknown as OriginResearchExecutor,
    researchSynthesis: null,
    entityGate: { resolveExistence },
    now: () => NOW,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-entity-gate-test",
  }));
  return app;
}

async function ask(app: express.Express, content: string) {
  return request(app).post("/api/chat").send({ messages: [{ role: "user", content }] });
}

const unconfirmable = async (): Promise<OriginEntityResolution> => ({ status: "unconfirmable", source: null });
const confirmed = async (): Promise<OriginEntityResolution> => ({ status: "confirmed", source: "wikipedia" });

describe("entity gate — the production defect, fixed", () => {
  it("an unconfirmable person's biography is the fixed template: no model, no search", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, unconfirmable), "山田フェイク太郎の経歴を教えてください");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("entity-gate-unconfirmed");
    expect(response.body.content).toContain("確認できませんでした");
    expect(response.body.content).toContain("Wikipedia");
    expect(response.body.content).not.toContain("東京大学");
    expect(response.body.content).not.toContain("実在しません");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("an unconfirmable company gets the same treatment", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, unconfirmable), "フェイク商事という会社の沿革を教えてください");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("entity-gate-unconfirmed");
    expect(response.body.content).toContain("確認できませんでした");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("a confirmed entity is promoted to the grounded path (research runs, direct generation does not answer)", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, confirmed), "夏目漱石の経歴を教えてください");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).not.toBe("entity-gate-unconfirmed");
    expect(response.body.routing.answerMode).not.toBe("direct");
    expect(researchMock).toHaveBeenCalled();
    // The research double returns no sources, so the grounded path
    // abstains; the fabricated direct answer must not appear.
    expect(response.body.content).not.toContain("架空の人物ですが");
  });
});

describe("entity gate — declared-fictional subject (DR-P15)", () => {
  // Production 08b75941: the user-declared non-existent person's
  // biography bypassed the gate (detector miss on the quoted frame)
  // and the model invented a biography as "creative work". With the
  // detector fixed, the same phrasing takes the unconfirmable path:
  // fixed template, no model call, no invented biography.
  it("a declared non-existent person's biography is the fixed template: no model, no search", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, unconfirmable), "実在しない人物『高橋ゼロン』の経歴を教えてください");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("entity-gate-unconfirmed");
    expect(response.body.content).toContain("確認できませんでした");
    expect(response.body.content).toContain("高橋ゼロン");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });
});

describe("entity gate — switch behavior", () => {
  it("off restores the legacy routing (rollback)", async () => {
    executeMock.mockClear();
    const response = await ask(
      createApp({ OPENROUTER_API_KEY: "synthetic-test-key", ORIGIN_ENTITY_GATE_MODE: "off" }, unconfirmable),
      "山田フェイク太郎の経歴を教えてください",
    );
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("direct");
    expect(executeMock).toHaveBeenCalled();
  });

  it("shadow observes but never changes routing", async () => {
    executeMock.mockClear();
    const response = await ask(
      createApp({ OPENROUTER_API_KEY: "synthetic-test-key", ORIGIN_ENTITY_GATE_MODE: "shadow" }, unconfirmable),
      "山田フェイク太郎の経歴を教えてください",
    );
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("direct");
    expect(executeMock).toHaveBeenCalled();
  });

  it("a non-entity question is untouched in enforce mode", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask(createApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, unconfirmable), "美味しいカレーの作り方を教えて");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).not.toBe("entity-gate-unconfirmed");
  });
});

describe("entity gate — streaming router delegation", () => {
  function streamApp(env: NodeJS.ProcessEnv) {
    const streamExecute = vi.fn(async (_providerRequest, handlers) => {
      handlers.onDelta("回答");
      return {
        text: "回答",
        actualCostUsd: 0 as const,
        providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
        routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0 as const },
      };
    }) as unknown as OriginProviderStreamExecutor;
    const app = express();
    app.use(express.json());
    app.use(createOriginStreamingChatRouter({
      env,
      streamExecute,
      catalogNow: () => verifiedCatalogTime,
      createRequestId: () => "origin-entity-gate-stream-test",
    }));
    app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
    return { app, streamExecute };
  }

  it("delegates an entity attribute question to the non-streaming router in enforce mode", async () => {
    const { app, streamExecute } = streamApp({ OPENROUTER_API_KEY: "synthetic-test-key" });
    const response = await request(app)
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "山田フェイク太郎の経歴を教えてください" }] });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });

  it("does not delegate when the switch is off", async () => {
    const { app, streamExecute } = streamApp({ OPENROUTER_API_KEY: "synthetic-test-key", ORIGIN_ENTITY_GATE_MODE: "off" });
    const response = await request(app)
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "山田フェイク太郎の経歴を教えてください" }] });
    expect(response.status).toBe(200);
    expect(streamExecute).toHaveBeenCalled();
  });
});

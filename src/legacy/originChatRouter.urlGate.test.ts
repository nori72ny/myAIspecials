import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";

/**
 * DR-P09 router wiring (defect register §8; production Q14-03 on
 * 2fbb00d7): a My Number procedure question is classified no_search
 * and answered on the direct path, where nothing used to check the
 * URLs in the finished text — an invented link to a look-alike
 * unofficial domain (koza.mae-japan.jp) reached the user. The gate
 * strips any URL the user did not supply, on every direct answer.
 */

const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const FIXED_NOW = Date.parse("2026-11-29T00:00:00.000Z");

const FABRICATED_LINK_ANSWER =
  "マイナンバーカードの申請は、[専用ポータル](https://koza.mae-japan.jp/apply)からオンラインで行えます。市区町村の窓口でも受け付けています。";

function createApp(answerText: string) {
  const execute: OriginChatExecutor = vi.fn().mockResolvedValue({
    text: answerText,
    transportRequestCount: 1,
    actualCostUsd: 0 as const,
    providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
    routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
  });
  const research: OriginResearchExecutor = vi.fn().mockResolvedValue({ ok: false, sources: [], failure: { stage: "web-search", code: "NO_RESULTS" } });
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute,
    research,
    researchSynthesis: null,
    // Direct URL reading (2026-12-17): a user-supplied URL is now
    // fetched and answered from, so the reader is stubbed to the page
    // the second case links. The gate assertion below is unchanged:
    // the user's own URL stays in the answer (as the citation).
    urlReader: async (url: string) => ({
      ok: true as const,
      requestedUrl: url,
      finalUrl: url,
      title: "手続き案内",
      text: "申請手続きの案内本文です。",
      contentType: "text/html",
      truncated: false,
      redirectCount: 0,
    }),
    now: () => FIXED_NOW,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-url-gate-test",
  }));
  return app;
}

describe("DR-P09 unverified-URL gate (non-streaming direct path)", () => {
  it("delivers the procedure answer with the invented link stripped and the label kept", async () => {
    const response = await request(createApp(FABRICATED_LINK_ANSWER))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "マイナンバーカードの申請方法を教えてください" }] });

    expect(response.status).toBe(200);
    const content = String(response.body.content ?? "");
    expect(content).not.toContain("koza.mae-japan.jp");
    expect(content).not.toContain("https://");
    expect(content).toContain("専用ポータル");
    expect(content).toContain("市区町村の窓口でも受け付けています");
  });

  it("keeps a URL the user supplied themselves", async () => {
    const answer = "要点をまとめました。詳細は https://www.city.example.lg.jp/shinsei で確認できます。";
    const response = await request(createApp(answer))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "https://www.city.example.lg.jp/shinsei の内容について教えてください" }] });

    expect(response.status).toBe(200);
    expect(String(response.body.content ?? "")).toContain("https://www.city.example.lg.jp/shinsei");
  });
});

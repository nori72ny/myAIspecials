import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { researchMock } = vi.hoisted(() => ({ researchMock: vi.fn() }));
vi.mock("./originResearchSource.js", () => ({ researchCurrentInformation: researchMock }));

import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginResearchRouter, type OriginResearchSynthesisExecutor } from "./originResearchRouter.js";

/**
 * Synthesis triage stage 1, shadow half, router wiring
 * (SYNTHESIS_RELIABILITY_DESIGN_2026-11-27 §8.2 / §9 PR-B): the
 * verdict is recorded on routing before the synthesis dispatch
 * and changes nothing about delivery — the synthesis answer is
 * delivered exactly as before, and the switch removes the
 * record without touching the answer.
 */
const verifiedCatalogTime = Date.parse(DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0].verifiedAt) + 1;

const synthesisExecutionResult = {
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
};

const gasolineSources = [
  { title: "石油製品価格調査", url: "https://enecho.meti.go.jp/statistics/petroleum", excerpt: "資源エネルギー庁が2026年11月16日に公表した調査では、レギュラーガソリンの全国平均価格は170.0円でした。", domain: "enecho.meti.go.jp", rank: 1, sourceType: "web-search" as const, evidenceLevel: "page-verified" as const, retrievedAt: "2026-11-28T00:00:00.000Z", freshness: "recent" as const, revisionTimestamp: "2026-11-16T00:00:00.000Z" },
  { title: "ガソリン価格ニュース", url: "https://news.example/gasoline", excerpt: "ガソリン価格の全国平均は、2026年11月16日時点で170.0円となっています。", domain: "news.example", rank: 2, sourceType: "web-search" as const, evidenceLevel: "snippet" as const, retrievedAt: "2026-11-28T00:00:00.000Z", freshness: "recent" as const },
];

const gasolineQuery = "レギュラーガソリンの最新の価格を教えてください";

const synthesisText = [
  "## 結論",
  "",
  "レギュラーガソリンの全国平均価格は170.0円です。[S1](https://enecho.meti.go.jp/statistics/petroleum)",
  "別の資料でも170.0円とされています。[S2](https://news.example/gasoline)",
  "",
  "出典",
  "- 石油製品価格調査（enecho.meti.go.jp）[S1](https://enecho.meti.go.jp/statistics/petroleum)",
  "- ガソリン価格ニュース（news.example）[S2](https://news.example/gasoline)",
].join("\n");

function buildApp(env: NodeJS.ProcessEnv, synthesis: unknown) {
  const app = express();
  app.use(express.json());
  app.use(createOriginResearchRouter({
    env,
    researchSynthesis: synthesis as OriginResearchSynthesisExecutor,
    catalogNow: () => verifiedCatalogTime,
  }));
  return app;
}

describe("originResearchRouter synthesis triage shadow", () => {
  beforeEach(() => { researchMock.mockReset(); });

  it("records would-triage on routing and still delivers the synthesis answer", async () => {
    researchMock.mockResolvedValue({ ok: true, searchProvider: "Tavily", sources: gasolineSources });
    const synthesis = vi.fn().mockResolvedValue({ ...synthesisExecutionResult, text: synthesisText });
    const app = buildApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, synthesis);
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: gasolineQuery }] });
    expect(response.status).toBe(200);
    expect(synthesis).toHaveBeenCalledTimes(1);
    // Delivery is unchanged: the synthesis text, not a template.
    expect(response.body.content).toContain("## 結論");
    expect(response.body.routing.synthesisStatus).toBe("citation-validated");
    expect(response.body.routing.synthesisTriageShadow).toMatchObject({
      mode: "shadow",
      wouldTriage: true,
      answerType: "price_money",
      missReasons: [],
      voteStatus: "confirmed",
      resolution: "vote",
    });
  });

  it("records the verdict on the fallback routing when synthesis fails (§8.5 floor)", async () => {
    researchMock.mockResolvedValue({ ok: true, searchProvider: "Tavily", sources: gasolineSources });
    const synthesis = vi.fn().mockRejectedValue(new Error("provider down"));
    const app = buildApp({ OPENROUTER_API_KEY: "synthetic-test-key" }, synthesis);
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: gasolineQuery }] });
    expect(response.status).toBe(200);
    expect(response.body.research.synthesis.status).toBe("provider-failed");
    expect(response.body.routing.synthesisTriageShadow).toMatchObject({
      wouldTriage: true,
      missReasons: [],
    });
  });

  it("omits the record when the switch is off, with the same delivery", async () => {
    researchMock.mockResolvedValue({ ok: true, searchProvider: "Tavily", sources: gasolineSources });
    const synthesis = vi.fn().mockResolvedValue({ ...synthesisExecutionResult, text: synthesisText });
    const app = buildApp(
      { OPENROUTER_API_KEY: "synthetic-test-key", ORIGIN_SYNTHESIS_TRIAGE_MODE: "off" },
      synthesis,
    );
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: gasolineQuery }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("## 結論");
    expect(response.body.routing.synthesisTriageShadow).toBeUndefined();
  });
});

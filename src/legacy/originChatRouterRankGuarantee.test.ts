import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog.js";
import {
  createOriginChatRouter,
  type OriginChatExecutor,
  type OriginResearchExecutor,
} from "./originChatRouter.js";
import { OriginProviderError } from "./originProviderClient.js";

/**
 * 2027-01-02 re-inspection (ChatGPT, 4.8/10, one major defect,
 * regressing from 7.7): Q1「日本で一番大きい湖は？面積の大きい
 * 順に」landed on the sources-only excerpt list (五大湖・桧原湖・
 * 氷底湖 mixed in, no rank form, no direct answer) when the
 * synthesis provider failed (PROVIDER_RATE_LIMITED). A
 * rank-order question's final answer must be in rank form —
 * the confirmed range as a rank list, or a rank-form
 * abstention — never the excerpt list. These tests pin that
 * guarantee at the router's final assembly.
 */
const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const defaultExecutionResult = {
  text: "安全な確認結果です。",
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
};

function lakeSource(title: string, excerpt: string, rank: number) {
  return {
    title,
    url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    excerpt,
    sourceType: "encyclopedia",
    domain: "ja.wikipedia.org",
    rank,
    evidenceLevel: "page-verified",
    retrievedAt: "2027-01-02T08:36:00.000Z",
    freshness: "recent",
  };
}

// Q1 production pool shape (2027-01-02 measurement): out-of-scope
// lakes first, then 琵琶湖 / サロマ湖.
const q1Sources = () => [
  lakeSource("五大湖", "スペリオル湖：五大 湖 のうち面積が最大でチェコの国土よりも広く、北海道本島の面積より 大きい 。", 1),
  lakeSource("桧原湖", "この崩壊で生まれた湖沼では同 湖 が最大であり 日本 で 最も 大きい 火山性の堰止 湖 でもある。", 2),
  lakeSource("氷底湖", "2010年の時点で分かっている氷底 湖 の内、 一番 大きい のは南極大陸にあるボストーク 湖 である。", 3),
  lakeSource("琵琶湖", "琵琶湖（びわこ）は、滋賀県にある 日本 最大の面積と貯水量を持つ 湖 。", 4),
  lakeSource("サロマ湖", "面積は約152平方キロメートルで、北海道内で最も大きな湖であり、琵琶湖、霞ヶ浦に次いで日本で3番目に大きく、汽水湖では日本最大である。", 5),
];

function createApp(
  research: OriginResearchExecutor,
  researchSynthesis: OriginChatExecutor | null,
) {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute: (async () => defaultExecutionResult) as unknown as OriginChatExecutor,
    research,
    researchSynthesis,
    now: (() => { let current = 1_000; return () => { current += 25; return current; }; })(),
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-test-rank",
  }));
  return app;
}

const researchWith = (sources: ReturnType<typeof lakeSource>[]) =>
  vi.fn().mockResolvedValue({
    ok: true,
    searchProvider: "Wikipedia",
    sources,
  }) as unknown as OriginResearchExecutor;

const Q1 = "日本で一番大きい湖は？面積の大きい順に教えてください。調査してください。";

describe("rank-order final-answer guarantee (2027-01-02 re-inspection 4.8/10)", () => {
  it("Q1 shape: synthesis provider failure lands on the rank list, never the excerpt list", async () => {
    const synthesisMock = vi.fn().mockRejectedValue(
      new OriginProviderError("PROVIDER_RATE_LIMITED", "内部詳細", 429, false),
    ) as unknown as OriginChatExecutor;
    const response = await request(createApp(researchWith(q1Sources()), synthesisMock))
      .post("/api/chat").send({ messages: [{ role: "user", content: Q1 }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("- 1位 琵琶湖");
    expect(response.body.content).toContain("- 2位 霞ヶ浦");
    expect(response.body.content).toContain("- 3位 サロマ湖");
    expect(response.body.content).not.toContain("要約した回答を作成できなかったため");
    expect(response.body.content).not.toContain("五大湖");
    expect(response.body.content).not.toContain("桧原湖");
    expect(response.body.content).not.toContain("氷底湖");
  });

  it("no rank stated in the pool: rank-form abstention, never the excerpt list", async () => {
    const synthesisMock = vi.fn().mockRejectedValue(
      new OriginProviderError("PROVIDER_UNAVAILABLE", "内部詳細", 503, false),
    ) as unknown as OriginChatExecutor;
    const response = await request(createApp(
      researchWith(q1Sources().slice(0, 3)),
      synthesisMock,
    )).post("/api/chat").send({ messages: [{ role: "user", content: Q1 }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("順位の形で確認できた項目がありませんでした");
    expect(response.body.content).toContain("1位以降の順位は、取得した出典では確認できませんでした");
    expect(response.body.content).not.toContain("要約した回答を作成できなかったため");
    expect(response.body.content).not.toContain("五大湖");
    expect(response.body.content).not.toContain("スペリオル湖");
  });

  it("a synthesis draft without rank form is not adopted for a rank-order question", async () => {
    const synthesisText = [
      "琵琶湖は滋賀県にある日本最大の面積と貯水量を持つ湖です。[S4](https://ja.wikipedia.org/wiki/%E7%90%B5%E7%90%B6%E6%B9%96)",
      "サロマ湖は北海道にある湖です。[S5](https://ja.wikipedia.org/wiki/%E3%82%B5%E3%83%AD%E3%83%9E%E6%B9%96)",
    ].join("\n");
    const synthesisMock = vi.fn().mockResolvedValue({
      ...defaultExecutionResult,
      text: synthesisText,
    }) as unknown as OriginChatExecutor;
    const response = await request(createApp(researchWith(q1Sources()), synthesisMock))
      .post("/api/chat").send({ messages: [{ role: "user", content: Q1 }] });
    expect(response.status).toBe(200);
    expect(response.body.content).not.toBe(synthesisText);
    expect(response.body.content).toContain("- 1位 琵琶湖");
    expect(response.body.content).not.toContain("要約した回答を作成できなかったため");
  });
});

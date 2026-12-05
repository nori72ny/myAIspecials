import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "../search/originSearchProviderCatalog";
import { OriginSearchTtlCache } from "../search/originSearchCache";
import { buildGroundedResearchAbstainAnswer } from "../research/groundedResearchOutcome";
import type { OriginSearchFetch } from "../search/originSearchProviders";
import { createOriginChatRouter, type OriginChatExecutor } from "./originChatRouter";

const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const SEARCH_NOW = Date.parse("2026-11-07T12:00:00.000Z");
// Behaviour tests anchor to the 2026-11-07 evidence window (see
// originSearchGrounding.test.ts): the shared gdelt/wikipedia/tavily
// entries are pinned to that window so fixture dates stay meaningful
// across evidence refreshes.
const TEST_CATALOG = DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG.map((entry) =>
  entry.providerId === "gdelt" || entry.providerId === "wikipedia" || entry.providerId === "tavily"
    ? { ...entry, verifiedAt: "2026-11-07T00:00:00.000Z", reviewAfter: "2026-12-07T00:00:00.000Z" }
    : entry);


const defaultExecutionResult = {
  text: "安全な確認結果です。",
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
};

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

interface RecordedCall {
  url: string;
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal };
}

function routedFetch(routes: Array<{ match: string; respond: (call: RecordedCall) => unknown }>) {
  const calls: RecordedCall[] = [];
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    const call: RecordedCall = { url, init };
    calls.push(call);
    for (const route of routes) {
      if (url.includes(route.match)) return jsonResponse(route.respond(call));
    }
    throw new Error(`unexpected URL: ${url}`);
  };
  return { fetchImpl, calls };
}

const JMA_AREA_TABLE = {
  offices: {
    "130000": { name: "東京都", enName: "Tokyo", officeName: "気象庁", parent: "010300", children: ["130010", "130020"] },
  },
  class10s: {
    "130010": { name: "東京地方", enName: "Tokyo Region", parent: "130000", children: ["130011"] },
    "130020": { name: "伊豆諸島北部", enName: "Northern Izu Islands", parent: "130000", children: ["130021"] },
  },
  class15s: {},
  class20s: {},
};

const JMA_ROUTES = [
  { match: "bosai/common/const/area.json", respond: () => JMA_AREA_TABLE },
  {
    match: "bosai/forecast/data/forecast/130000.json",
    respond: () => ([
      {
        publishingOffice: "気象庁",
        reportDatetime: "2026-11-27T17:00:00+09:00",
        timeSeries: [
          {
            timeDefines: ["2026-11-27T17:00:00+09:00", "2026-11-28T00:00:00+09:00"],
            areas: [
              { area: { name: "東京地方", code: "130010" }, weatherCodes: ["111", "313"], weathers: ["晴れ　夜 くもり", "雨　昼前　から　くもり"] },
            ],
          },
          {
            timeDefines: ["2026-11-27T18:00:00+09:00", "2026-11-28T00:00:00+09:00", "2026-11-28T06:00:00+09:00"],
            areas: [
              { area: { name: "東京地方", code: "130010" }, pops: ["20", "90", "60"] },
            ],
          },
          {
            timeDefines: ["2026-11-28T00:00:00+09:00", "2026-11-28T09:00:00+09:00"],
            areas: [
              { area: { name: "東京", code: "44132" }, temps: ["10", "20"] },
            ],
          },
        ],
      },
    ]),
  },
  {
    match: "bosai/forecast/data/overview_forecast/130000.json",
    respond: () => ({
      publishingOffice: "気象庁",
      reportDatetime: "2026-11-27T16:38:00+09:00",
      targetArea: "東京都",
      headlineText: "",
      text: " 東京地方は、晴れています。",
    }),
  },
];

// The JMA evidence window opens 2026-11-27 (owner adoption); the
// weather tests run the search clock inside that window.
const JMA_SEARCH_NOW = Date.parse("2026-11-27T12:00:00.000Z");

function createSearchApp(options: {
  execute: OriginChatExecutor;
  fetchImpl: OriginSearchFetch;
  searchEnv?: NodeJS.ProcessEnv;
  searchNow?: number;
  researchSynthesis?: OriginChatExecutor | null;
}) {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute: options.execute,
    researchSynthesis: options.researchSynthesis ?? null,
    now: (() => { let current = 1_000; return () => { current += 25; return current; }; })(),
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-test-trace",
    searchGrounding: {
      env: options.searchEnv ?? { TAVILY_API_KEY: "tvly-test-key" },
      fetchImpl: options.fetchImpl,
      now: () => options.searchNow ?? SEARCH_NOW,
      counter: new OriginSearchUsageCounter(),
      cache: new OriginSearchTtlCache(),
      catalog: TEST_CATALOG,
    },
  }));
  return app;
}

describe("createOriginChatRouter with search grounding (default research composition)", () => {
  let executeMock: ReturnType<typeof vi.fn>;
  let execute: OriginChatExecutor;
  beforeEach(() => {
    executeMock = vi.fn().mockResolvedValue(defaultExecutionResult);
    execute = executeMock as OriginChatExecutor;
  });

  it("answers a weather question with live JMA data instead of the not-connected message", async () => {
    const { fetchImpl } = routedFetch(JMA_ROUTES);
    const response = await request(createSearchApp({ execute, fetchImpl, searchNow: JMA_SEARCH_NOW }))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "今日の東京の天気は？" }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("東京");
    expect(response.body.content).toContain("気象庁");
    expect(response.body.content).not.toContain("接続されていません");
    expect(response.body.routing.answerMode).toBe("weather");
    expect(response.body.routing.weatherProvider).toBe("JMA");
    expect(response.body.answer.evidence).toHaveLength(1);
    expect(response.body.answer.evidence[0].sourceUrl).toBe("https://www.jma.go.jp/bosai/forecast/");
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("answers honestly when the weather provider cannot be reached", async () => {
    const failingFetch: OriginSearchFetch = async () => {
      throw new Error("network down");
    };
    const response = await request(createSearchApp({ execute, fetchImpl: failingFetch, searchNow: JMA_SEARCH_NOW }))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "今日の東京の天気は？" }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toBe("最新の天気情報を取得しようとしましたが、取得できませんでした。");
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("returns the §2.5 honest failure when news sources are all stale", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.gdeltproject.org",
        respond: () => ({
          articles: [
            { url: "https://www3.nhk.or.jp/news/html/old.html", title: "古いニュース", domain: "nhk.or.jp", seendate: "20261001T000000Z" },
          ],
        }),
      },
    ]);
    const response = await request(createSearchApp({ execute, fetchImpl, searchEnv: {} }))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "昨日から今日にかけて、日本に関する主要なニュースを3つ教えてください" }] });
    expect(response.status).toBe(200);
    // Tier-T4 hold text (N-1): the concrete reason (sources existed but
    // were all stale) replaces the former fixed template.
    expect(response.body.content).toBe(buildGroundedResearchAbstainAnswer({
      query: "昨日から今日にかけて、日本に関する主要なニュースを3つ教えてください",
      language: "ja",
      reason: "no-fresh-sources",
    }));
    expect(response.body.routing.researchTier).toBe("T4");
    expect(response.body.routing.researchOutcome).toBe("ABSTAIN");
    expect(response.body.routing.researchAbstainReason).toBe("no-fresh-sources");
    expect(response.body.answer.limitations.join("")).toContain("鮮度条件");
    expect(response.body.answer.evidence).toEqual([]);
    expect(response.body.routing.answerMode).toBe("research");
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("grounds a fresh_general answer through Tavily into the synthesis path with grounding metadata", async () => {
    const longExcerpt = (core: string) => `${core}${" 補足の説明テキスト。".repeat(30)}`;
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            {
              title: "ChatGPT 最新モデル GPT-5.1 - OpenAI",
              url: "https://openai.com/news/gpt-51",
              content: longExcerpt("GPT-5.1が公開された。"),
              score: 0.9,
              published_date: "2026-11-05T00:00:00.000Z",
            },
            {
              title: "ChatGPT 最新モデル GPT-5.1 解説 - ITmedia",
              url: "https://www.itmedia.co.jp/news/gpt51",
              content: longExcerpt("2026年10月に公開されたGPT-5.1の解説記事。"),
              score: 0.8,
              published_date: "2026-11-01T00:00:00.000Z",
            },
          ],
        }),
      },
      { match: "api.tavily.com/extract", respond: () => ({ results: [], failed_results: [] }) },
      { match: "wikipedia.org", respond: () => ({ pages: [] }) },
    ]);
    const synthesis = vi.fn().mockResolvedValue({
      ...defaultExecutionResult,
      text: "現在の最新モデルはGPT-5.1です。[S1](https://openai.com/news/gpt-51)\n2026年10月に公開されました。[S2](https://www.itmedia.co.jp/news/gpt51)",
    });
    const response = await request(createSearchApp({
      execute,
      fetchImpl,
      researchSynthesis: synthesis as unknown as OriginChatExecutor,
    }))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "ChatGPT の最新モデルの名前と主な特徴を教えてください" }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("GPT-5.1");
    expect(response.body.routing.answerMode).toBe("research");
    expect(response.body.routing.researchProvider).toBe("Tavily");
    expect(response.body.routing.searchGrounding).toEqual(expect.objectContaining({
      questionType: "fresh_general",
      freshnessVerified: true,
      verifiedFreshSourceCount: 2,
    }));
    expect(response.body.answer.evidence).toHaveLength(2);
    expect(synthesis).toHaveBeenCalledTimes(1);
  });

  // Regression (2026-11-07 production benchmark Q8): the minimum-wage
  // question previously bypassed grounded research entirely — the chat
  // gate required a 最新/今日/現在 prefix plus a listed target noun, and
  // 最低賃金 matched neither — so the model asserted the 2024 values with
  // no sources. It must now take the research path via the classifier.
  // Presentation note (PKG-9 search-dump fix): this app disables the
  // synthesis stage, so the response is the fallback. The fallback cites
  // the retrieved official source without reproducing its text — grounded
  // values reach the answer body only through a citation-validated
  // synthesis (see the GPT-5.1 case above). What this regression pins is
  // the routing: research path, official evidence, no model execution.
  // K-06 案A revision (SOURCES_ONLY_FALLBACK_DIAGNOSIS_2026-11-25): the
  // deterministic reconstruction now stands between the non-adopted
  // synthesis and the sources-only template, so the official source's
  // own sentence reaches the body as a quoted, cited source statement
  // (「…」 [S1](url)) under a lead that says these are the sources'
  // statements — still never as the answer's own voice, which is the
  // PKG-9 substance. The failure lead no longer appears here.
  it("grounds the minimum-wage policy question instead of answering from memory", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            {
              title: "地域別最低賃金の改定について - 厚生労働省",
              url: "https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/roudoukijun/minimumichiran/",
              content: "令和8年度の地域別最低賃金は、全国加重平均1,177円、東京都は1,280円となり、2026年10月1日から発効しました。",
              score: 0.95,
              published_date: "2026-10-01T00:00:00.000Z",
            },
          ],
        }),
      },
      { match: "api.tavily.com/extract", respond: () => ({ results: [], failed_results: [] }) },
    ]);
    const response = await request(createSearchApp({ execute, fetchImpl }))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "現在の最低賃金（全国平均と東京都）と、いつの改定のものか教えてください" }] });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("research");
    expect(response.body.routing.searchGrounding).toEqual(expect.objectContaining({
      questionType: "policy",
    }));
    expect(response.body.content).not.toContain("確認できた範囲と出典の一覧をお伝えします");
    expect(response.body.routing.researchReconstruction).toBe("packet-sentences");
    expect(response.body.content).toContain("mhlw.go.jp");
    // K-06 案A: the retrieved figures reach the user as the official
    // source's own verbatim statement, quoted and cited to that
    // source — the answer still does not state them from memory or
    // in its own voice (the R-1 / PKG-9 substance, preserved).
    expect(response.body.content).toContain("「令和8年度の地域別最低賃金は、全国加重平均1,177円、東京都は1,280円となり、2026年10月1日から発効しました。」 [S1](https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/roudoukijun/minimumichiran/)");
    expect(response.body.answer.evidence).toHaveLength(1);
    expect(executeMock).not.toHaveBeenCalled();
  });
});

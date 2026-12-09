import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "../search/originSearchProviderCatalog";
import { OriginSearchTtlCache } from "../search/originSearchCache";
import type { OriginSearchFetch } from "../search/originSearchProviders";
import { createOriginChatRouter, type OriginChatExecutor } from "./originChatRouter";

/**
 * Session genre for comparisons (register §100, second design
 * §4, adopted 2026-12-07): a genre-less comparison in a NEW
 * session is answered with a confirmation question — the
 * coordinator's acceptance ruling counts the correct
 * confirmation as the right answer (the 2026-11-29 measurement
 * definition applied to genre). In a CONTINUING session the
 * genre is inherited and stated at the head of the answer. A
 * topic-change marker breaks the inheritance.
 */
const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const SEARCH_NOW = Date.parse("2026-11-07T12:00:00.000Z");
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

const ARTICLE = {
  title: "福利厚生サービス大手3社の違いを比較｜料金・特徴も解説",
  url: "https://media.example.jp/welfare-service-compare",
  content:
  "福利厚生サービスの大手3社、ベネフィット・ワン、リロクラブ、イーウェルの違いを解説します。料金体系や特徴の違いを比較します。本記事では、ベネフィット・ワン、リロクラブ、えらべる倶楽部を取り上げ、各社の料金体系と特徴を整理します。",
  score: 0.9,
};

const COMPANY_PAGES: Record<string, { title: string; url: string; content: string }> = {
  "ベネフィット・ワン": {
    title: "福利厚生サービス「ベネフィット・ステーション」｜ベネフィット・ワン",
    url: "https://www.benefit-one.co.jp/service/",
    content:
    "ベネフィット・ワンの福利厚生サービス「ベネフィット・ステーション」の料金は、会員1人あたり月額1,000円から。特徴は、旅行・レジャーを中心とした140万件以上のメニューと、導入企業1万社超の実績です。",
  },
  "リロクラブ": {
    title: "福利厚生倶楽部｜リロクラブ",
    url: "https://www.reloclub.jp/service/",
    content:
    "リロクラブの福利厚生倶楽部の料金は、従業員1人あたり月額500円から。特徴は、中小企業向けの導入しやすい価格設定と、全国提携施設の多さです。",
  },
  "えらべる倶楽部": {
    title: "えらべる倶楽部｜JTBベネフィット",
    url: "https://www.jtb-benefit.co.jp/service/",
    content:
    "JTBベネフィットのえらべる倶楽部の料金は、会員1人あたり月額800円から。特徴は、JTBグループの旅行商品に強いラインアップと、育児・介護支援メニューです。",
  },
};

const COMPANY_QUERY_FORMS: Record<string, string[]> = {
  "ベネフィット・ワン": ["ベネフィット・ワン", "ベネフィット・ステーション"],
  "リロクラブ": ["リロクラブ", "ライフサポート倶楽部", "福利厚生倶楽部"],
  "えらべる倶楽部": ["えらべる倶楽部", "JTBベネフィット"],
};

function createApp() {
  const searchedQueries: string[] = [];
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    if (url.includes("api.tavily.com/search")) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
      const query = body.query ?? "";
      searchedQueries.push(query);
      for (const [company, page] of Object.entries(COMPANY_PAGES)) {
        const forms = COMPANY_QUERY_FORMS[company] ?? [company];
        if (forms.some((form) => query.includes(form))) return jsonResponse({ results: [page] });
      }
      if (query.includes("福利厚生")) return jsonResponse({ results: [ARTICLE] });
      return jsonResponse({ results: [] });
    }
    if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
    if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: [] });
    throw new Error(`unexpected URL: ${url}`);
  };
  const execute = vi.fn().mockResolvedValue(defaultExecutionResult) as unknown as OriginChatExecutor;
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
        env: { OPENROUTER_API_KEY: "synthetic-test-key" },
        execute,
        researchSynthesis: null,
        now: (() => { let current = 1_000; return () => { current += 25; return current; }; })(),
        catalogNow: () => verifiedCatalogTime,
        createRequestId: () => "origin-test-trace",
        searchGrounding: {
          env: { TAVILY_API_KEY: "tvly-test-key" },
          fetchImpl,
          now: () => SEARCH_NOW,
          counter: new OriginSearchUsageCounter(),
          cache: new OriginSearchTtlCache(),
          catalog: TEST_CATALOG,
        },
      }));
  return { app, searchedQueries };
}

describe("comparison session genre (register §100, second design §4)", () => {
  it("asks which field, without searching, for a genre-less comparison in a new session", async () => {
    const { app, searchedQueries } = createApp();
    const response = await request(app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "大手3社の違い" }] });
    expect(response.status).toBe(200);
    const content = response.body.content as string;
    expect(content).toContain("どの分野の会社を比較しますか");
    expect(content).not.toContain("| 会社 | 料金 | 特徴 |");
    expect(searchedQueries).toEqual([]);
  });

  it("inherits the session genre in a continuing session and states the interpretation", async () => {
    const { app } = createApp();
    const response = await request(app)
      .post("/api/chat")
      .send({
        messages: [
          { role: "user", content: "福利厚生サービスの主要3社の料金と特徴を比較してください" },
          { role: "assistant", content: "取得した出典の記述から、料金と特徴を比較します。" },
          { role: "user", content: "大手3社の違い" },
        ],
      });
    expect(response.status).toBe(200);
    const content = response.body.content as string;
    expect(content.startsWith("福利厚生サービスの大手各社として比較します。")).toBe(true);
    expect(content).toContain("| 会社 | 料金 | 特徴 |");
    expect(content).toContain("ベネフィット・ワン");
    // Eighth design: the catalog's verified record (the
    // official 学トク／得々プラン fees) is the primary source
    // and outranks the fixture page's 1,000円 statement.
    expect(content).toContain("1,050円");
    expect(content).toContain("940円");
  });

  it("does not inherit across a topic-change marker", async () => {
    const { app, searchedQueries } = createApp();
    const response = await request(app)
      .post("/api/chat")
      .send({
        messages: [
          { role: "user", content: "福利厚生サービスの主要3社の料金と特徴を比較してください" },
          { role: "assistant", content: "取得した出典の記述から、料金と特徴を比較します。" },
          { role: "user", content: "話は変わって、大手3社の違いは？" },
        ],
      });
    expect(response.status).toBe(200);
    const content = response.body.content as string;
    expect(content).toContain("どの分野の会社を比較しますか");
    expect(searchedQueries).toEqual([]);
  });
});

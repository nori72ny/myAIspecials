import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "../search/originSearchProviderCatalog";
import { OriginSearchTtlCache } from "../search/originSearchCache";
import type { OriginSearchFetch } from "../search/originSearchProviders";
import { createOriginChatRouter, type OriginChatExecutor } from "./originChatRouter";

// Register §100 follow-up (external design adopted 2026-12-07):
// the chat answer for a comparison is the deterministic
// comparison table built from the per-company route's evidence —
// even when the synthesis stage produces nothing adoptable, the
// answer is a three-company comparison, never the sources-only
// landing that production showed. Design change 2026-12-07
// (production re-measurement 1/5, ChatGPT diagnosis P3/P4): the
// table is also the FINAL answer — the synthesis stage does not
// run for a comparison, so an adopted synthesis can no longer
// replace the table, rewrite a fee, or drop the source list.
// Eighth design (2026-12-09): for catalog companies the
// VERIFIED record (originComparisonCatalog) is the primary
// source — Benefit-One's cell shows the official verified
// plans (学トクプラン 1,050円／得々プラン 940円) rather than
// this fixture page's 1,000円 statement, and Relo Club's cell
// shows the verified official "数百円から" rather than the
// fixture's 500円. JTB Benefit has no verified price, so its
// live 800円 statement still fills the cell.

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
  title: "福利厚生サービスのおすすめ比較｜料金と特徴を徹底解説",
  url: "https://media.example.jp/welfare-service-compare",
  content:
  "福利厚生サービスの導入を検討する企業向けに、主要サービスの料金と特徴を比較します。本記事では、ベネフィット・ワン、リロクラブ、えらべる倶楽部を取り上げ、各社の料金体系と特徴を整理します。",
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

// Per-company queries are built from each company's primary
// form — its service name for registry companies (second design
// §1: the corpus speaks in service names) — so the fixture
// dispatches on any of a company's forms.
const COMPANY_QUERY_FORMS: Record<string, string[]> = {
  "ベネフィット・ワン": ["ベネフィット・ワン", "ベネフィット・ステーション"],
  "リロクラブ": ["リロクラブ", "ライフサポート倶楽部", "福利厚生倶楽部"],
  "えらべる倶楽部": ["えらべる倶楽部", "JTBベネフィット"],
};

function makeFetch() {
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    if (url.includes("api.tavily.com/search")) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
      const query = body.query ?? "";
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
  return { fetchImpl };
}

function createApp(options: { execute: OriginChatExecutor; researchSynthesis?: OriginChatExecutor | null; research?: Parameters<typeof createOriginChatRouter>[0]["research"] }) {
  const { fetchImpl } = makeFetch();
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
        env: { OPENROUTER_API_KEY: "synthetic-test-key" },
        execute: options.execute,
        researchSynthesis: options.researchSynthesis ?? null,
        ...(options.research ? { research: options.research } : {}),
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
  return app;
}

const QUESTION = "福利厚生サービスの主要3社の料金と特徴を比較してください";

describe("comparison table chat landing (register §100 follow-up)", () => {
    let executeMock: ReturnType<typeof vi.fn>;
    let execute: OriginChatExecutor;
    beforeEach(() => {
        executeMock = vi.fn().mockResolvedValue(defaultExecutionResult);
        execute = executeMock as OriginChatExecutor;
      });

    it("answers with the deterministic three-company table when synthesis is disabled", async () => {
        const response = await request(createApp({ execute }))
        .post("/api/chat")
        .send({ messages: [{ role: "user", content: QUESTION }] });
        expect(response.status).toBe(200);
        const content = response.body.content as string;
        // A real comparison: the markdown table with all three
        // companies and their sourced fees.
        expect(content).toContain("| 会社 | 料金 | 特徴 |");
        expect(content).toContain("ベネフィット・ワン");
        expect(content).toContain("1,050円");
        expect(content).toContain("940円");
        expect(content).toContain("リロクラブ");
        expect(content).toContain("数百円から");
        expect(content).toContain("えらべる倶楽部");
        expect(content).toContain("月額800円");
        // Never the sources-only landing of the production failure.
        expect(content).not.toContain("要約した答えは作れませんでした");
        expect(content).not.toContain("要約した回答を作成できなかったため");
        expect(response.body.routing.answerMode).toBe("research");
      });

    it("keeps the deterministic table even when a synthesis would be adopted", async () => {
    // Design change 2026-12-07 (production re-measurement 1/5,
    // ChatGPT diagnosis P3/P4): for a comparison the table is the
    // final answer, so the synthesis stage does not run at all —
    // the mock must never be called, and the table (with its
    // programmatic source list) is delivered even though the
    // mock would have produced a good cited synthesis.
    const synthesis = vi.fn(async (request: { messages?: { content?: string }[] }) => {
      const promptText = (request.messages ?? []).map((message) => message.content ?? "").join("\n");
      const idFor = (urlPart: string) => {
        const match = new RegExp(`<source id="(S\\d+)"[^>]*>\\s*title_json: [^\\n]*\\nurl_json: "[^"]*${urlPart}`).exec(promptText);
        return match?.[1] ?? "S1";
      };
      const benefit = idFor("benefit-one.co.jp");
      const relo = idFor("reloclub.jp");
      const eraberu = idFor("jtb-benefit.co.jp");
      return {
        ...defaultExecutionResult,
        text: [
          `ベネフィット・ワンの料金は会員1人あたり月額1,000円からで、旅行・レジャーを中心とした140万件以上のメニューが特徴です。[${benefit}](https://www.benefit-one.co.jp/service/)`,
          `リロクラブの料金は従業員1人あたり月額500円からで、全国提携施設の多さが特徴です。[${relo}](https://www.reloclub.jp/service/)`,
          `えらべる倶楽部の料金は会員1人あたり月額800円からで、JTBグループの旅行商品に強いラインアップが特徴です。[${eraberu}](https://www.jtb-benefit.co.jp/service/)`,
        ].join("\n"),
      };
    });
    const response = await request(createApp({
      execute,
      researchSynthesis: synthesis as unknown as OriginChatExecutor,
    }))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: QUESTION }] });
    expect(response.status).toBe(200);
    expect(synthesis).not.toHaveBeenCalled();
    const content = response.body.content as string;
    expect(content).toContain("| 会社 | 料金 | 特徴 |");
    expect(content).toContain("1,050円");
    expect(content).toContain("数百円から");
    expect(content).toContain("月額800円");
    // The table's own programmatic source list is present.
    expect(content).toContain("## 出典");
    expect(content).not.toContain("要約した答えは作れませんでした");
  });

  it("records every comparison stage log and passes the final gate", async () => {
    // ChatGPT diagnosis §6 (register §100): the eight stages
    // are recorded — routing, extraction, search, fee
    // extraction, table determination, synthesis, sources, and
    // the final gate — so a future production miss can be
    // attributed to the stage that dropped it. The grounding
    // stages (extraction/search) are asserted in the replay
    // tests; this test pins the six chat-side stages.
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const synthesis = vi.fn().mockResolvedValue(defaultExecutionResult);
      const response = await request(createApp({
        execute,
        researchSynthesis: synthesis as unknown as OriginChatExecutor,
      }))
        .post("/api/chat")
        .send({ messages: [{ role: "user", content: QUESTION }] });
      expect(response.status).toBe(200);
      const calls = infoSpy.mock.calls.map((call) => [String(call[0]), call[1]] as const);
      const find = (tag: string) => calls.find(([label]) => label === tag)?.[1] as Record<string, unknown> | undefined;
      const routing = find("[origin-chat] comparison routing");
      expect(routing?.questionType).toBe("comparison");
      expect(routing?.route).toBe("grounded");
      expect(routing?.reason).toBe("comparison-promoted");
      const extraction = find("[origin-chat] comparison fee extraction");
      // Canonical registry names (second design §1): the company
      // the corpus calls えらべる倶楽部 is JTBベネフィット.
      expect(new Set((extraction?.rows as { name: string; priceKind: string }[] | undefined)?.map((row) => row.name)))
        .toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "JTBベネフィット"]));
      expect(find("[origin-chat] comparison table determined")?.rows).toBe(3);
      // Eighth design: four sources are cited — the two
      // verified records (Benefit-One, Relo Club) plus Relo's
      // live page (its feature has no verified record) and
      // JTB's live page.
      expect((find("[origin-chat] comparison sources")?.sources as { id: string }[] | undefined)?.length).toBe(4);
      const gate = find("[origin-chat] comparison final gate");
      expect(gate?.ok).toBe(true);
      expect(gate?.reason).toBe("ok");
      expect(find("[origin-chat] comparison synthesis skipped")?.reason).toBe("comparison-table-final");
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("falls back to the partial answer when the final gate fails", async () => {
    // ChatGPT diagnosis P3/P4 (§6-⑧): a comparison whose table
    // fails the final display gate is not delivered as a
    // completed comparison. Eighth design (2026-12-09): the
    // unit of success is the CELL — the gate now fails only
    // when nothing at all could be confirmed (a malformed
    // cell is voided in place instead). The company here is
    // JTBベネフィット: it IS in the catalog but carries no
    // verified price or feature (its service ended in 2023),
    // and its only page states neither a fee nor a feature,
    // so no cell is valued, the gate fails (no-cited-sources),
    // and the partial answer is delivered with the per-company
    // failure note appended.
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const response = await request(createApp({
        execute,
        research: async () => ({
          ok: true,
          sources: [{
            title: COMPANY_PAGES["えらべる倶楽部"].title,
            url: COMPANY_PAGES["えらべる倶楽部"].url,
            excerpt: "JTBベネフィットは福利厚生サービスを提供する会社です。詳しくは公式サイトをご覧ください。",
            evidenceLevel: "page-verified" as const,
            retrievedAt: "2026-11-07T12:00:00.000Z",
            freshness: "recent" as const,
          }],
          comparison: {
            requestedCount: 1,
            genre: "福利厚生サービス",
            entities: [{ name: "JTBベネフィット", key: "JTBベネフィット" }],
            entitySourceUrls: { "JTBベネフィット": [COMPANY_PAGES["えらべる倶楽部"].url] },
          },
        }),
      }))
        .post("/api/chat")
        .send({ messages: [{ role: "user", content: QUESTION }] });
      expect(response.status).toBe(200);
      const content = response.body.content as string;
      expect(content).not.toContain("| 会社 | 料金 | 特徴 |");
      expect(content).toContain("JTBベネフィット");
      const gate = infoSpy.mock.calls
        .map((call) => [String(call[0]), call[1]] as const)
        .find(([label]) => label === "[origin-chat] comparison final gate")?.[1] as Record<string, unknown> | undefined;
      expect(gate?.ok).toBe(false);
      expect(gate?.reason).toBe("no-cited-sources");
      expect(gate?.fallback).toBe("partial-answer");
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("answers with the table when the synthesis stage fails outright", async () => {
        const failingSynthesis = vi.fn().mockRejectedValue(new Error("provider unavailable"));
        const response = await request(createApp({
              execute,
              researchSynthesis: failingSynthesis as unknown as OriginChatExecutor,
            }))
        .post("/api/chat")
        .send({ messages: [{ role: "user", content: QUESTION }] });
        expect(response.status).toBe(200);
        const content = response.body.content as string;
        expect(content).toContain("| 会社 | 料金 | 特徴 |");
        expect(content).toContain("1,050円");
        expect(content).not.toContain("要約した答えは作れませんでした");
      });
  });

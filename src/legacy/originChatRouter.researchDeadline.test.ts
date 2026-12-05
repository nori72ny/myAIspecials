import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import {
  createOriginChatRouter,
  raceOriginResearchRetrieval,
  ORIGIN_RESEARCH_DEADLINE_MS,
  ORIGIN_RESEARCH_DEADLINE_NOTE_JA,
  ORIGIN_RESEARCH_RETRIEVAL_BUDGET_MS,
  ORIGIN_RESEARCH_SYNTHESIS_FALLBACK_BUDGET_MS,
  type OriginChatExecutor,
  type OriginResearchExecutor,
  type OriginResearchSynthesisExecutor,
} from "./originChatRouter";
import type { OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginResearchResult, OriginResearchSource } from "./originResearchSource";

// Research-latency design (RESEARCH_LATENCY_DESIGN_MEMO_2026-11-30,
// coordinator-approved): the grounded stage runs against one 35s
// hard deadline — retrieval 8s, synthesis first attempt 12s, the
// validation retry Groq-only / 8s / only with 10s+ left, and a 5s
// reserve always kept. These tests pin the allocation plumbing at
// the router: the windows the executors receive, the retry gates,
// the synthesis block when only the reserve is left, and the
// deadline note on the sources floor.

const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;

const executionResult = {
  text: "安全な確認結果です。",
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
};

const sources: OriginResearchSource[] = [
  {
    title: "内閣総理大臣 高市 早苗 - 首相官邸ホームページ",
    url: "https://www.kantei.go.jp/jp/104/actions/index.html",
    excerpt: "抜粋マーカー1 ナビゲーション ホーム 政策 広告バナー",
    sourceType: "web-search",
    domain: "kantei.go.jp",
    rank: 1,
    evidenceLevel: "page-verified",
    retrievedAt: "2026-11-14T03:00:00.000Z",
    freshness: "recent",
  },
  {
    title: "高市総理大臣 記者会見の概要",
    url: "https://www.nhk.or.jp/politics/articles/1.html",
    excerpt: "抜粋マーカー2 サイドバー おすすめ記事 フッター案内",
    sourceType: "web-search",
    domain: "nhk.or.jp",
    rank: 2,
    evidenceLevel: "page-verified",
    retrievedAt: "2026-11-14T03:00:00.000Z",
    freshness: "recent",
  },
  {
    title: "内閣総理大臣の一覧",
    url: "https://ja.wikipedia.org/wiki/pm-list",
    excerpt: "抜粋マーカー3 目次 編集リンク",
    sourceType: "encyclopedia",
    domain: "ja.wikipedia.org",
    rank: 3,
    evidenceLevel: "snippet",
    retrievedAt: "2026-11-14T03:00:00.000Z",
    freshness: "recent",
  },
  {
    title: "首相動静",
    url: "https://www.jiji.com/jc/article?k=1",
    excerpt: "抜粋マーカー4 会員登録のご案内",
    sourceType: "web-search",
    domain: "jiji.com",
    rank: 4,
    evidenceLevel: "snippet",
    retrievedAt: "2026-11-14T03:00:00.000Z",
    freshness: "recent",
  },
];

const FAILING_TEXT = [
  "内閣総理大臣は高市早苗氏です [S1](https://www.kantei.go.jp/jp/104/actions/index.html)",
  "補足文その1です",
  "記者会見も行われました [S2](https://www.nhk.or.jp/politics/articles/1.html)",
  "補足文その2です",
  "補足文その3です",
  "補足文その4です",
].join("\n");

const VALID_TEXT = [
  "首相官邸のページでは高市早苗が内閣総理大臣として示されています [S1](https://www.kantei.go.jp/jp/104/actions/index.html)",
  "記者会見も行われました [S2](https://www.nhk.or.jp/politics/articles/1.html)",
].join("\n");

function createApp(options: {
  research: OriginResearchExecutor;
  researchSynthesis: OriginResearchSynthesisExecutor;
  now: () => number;
}) {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute: vi.fn().mockResolvedValue(executionResult) as unknown as OriginChatExecutor,
    research: options.research,
    researchSynthesis: options.researchSynthesis,
    now: options.now,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-deadline-test",
  }));
  return app;
}

const QUESTION = "今日の公開情報を調査してください";

describe("raceOriginResearchRetrieval", () => {
  it("returns the result when retrieval settles inside its budget", async () => {
    const result = { ok: true, sources: [] } as unknown as OriginResearchResult;
    const outcome = await raceOriginResearchRetrieval(Promise.resolve(result), 1_000);
    expect(outcome).toEqual({ kind: "result", result });
  });

  it("reports the error kind when retrieval rejects", async () => {
    const outcome = await raceOriginResearchRetrieval(Promise.reject(new Error("boom")), 1_000);
    expect(outcome).toEqual({ kind: "error" });
  });

  it("times out when retrieval outlives its budget", async () => {
    const outcome = await raceOriginResearchRetrieval(new Promise<OriginResearchResult>(() => undefined), 30);
    expect(outcome).toEqual({ kind: "timeout" });
  });

  it("times out immediately on a non-positive budget without waiting", async () => {
    const outcome = await raceOriginResearchRetrieval(new Promise<OriginResearchResult>(() => undefined), 0);
    expect(outcome).toEqual({ kind: "timeout" });
  });
});

describe("research deadline allocation (chat router)", () => {
  it("gives the synthesis first attempt a 12s shared window and adopts a verified answer", async () => {
    const clock = 1_000_000;
    const seenOptions: unknown[] = [];
    const researchSynthesis = vi.fn(async (_request: unknown, failoverOptions?: unknown) => {
      seenOptions.push(failoverOptions);
      return { ...executionResult, text: VALID_TEXT } as OriginProviderExecutionResult;
    });
    const research = vi.fn().mockResolvedValue({ ok: true, searchProvider: "Tavily", sources }) as unknown as OriginResearchExecutor;
    const app = createApp({ research, researchSynthesis: researchSynthesis as unknown as OriginResearchSynthesisExecutor, now: () => clock });
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: QUESTION }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("高市早苗");
    expect(response.body.content.startsWith(ORIGIN_RESEARCH_DEADLINE_NOTE_JA)).toBe(false);
    expect(seenOptions).toHaveLength(1);
    const options = seenOptions[0] as { totalBudgetWindow?: { totalBudgetMs: number }; fallbackTotalBudgetMs?: number; groqOnly?: boolean };
    expect(options.totalBudgetWindow?.totalBudgetMs).toBe(12_000);
    expect(options.groqOnly).toBeUndefined();
    // 2026-12-05, §94: the synthesis executor also carries the
    // fallback total window the failover applies ONLY once Groq has
    // proven unavailable — 25s, still inside the 35s deadline
    // (retrieval 8s + 25s is 33s, with the 5s reserve kept by the
    // remaining − reserve cap).
    expect(ORIGIN_RESEARCH_SYNTHESIS_FALLBACK_BUDGET_MS).toBe(25_000);
    expect(options.fallbackTotalBudgetMs).toBe(25_000);
    expect(ORIGIN_RESEARCH_RETRIEVAL_BUDGET_MS + ORIGIN_RESEARCH_SYNTHESIS_FALLBACK_BUDGET_MS)
      .toBeLessThanOrEqual(ORIGIN_RESEARCH_DEADLINE_MS);
  });

  it("runs the validation retry Groq-only inside an 8s window", async () => {
    const clock = 1_000_000;
    const seenOptions: unknown[] = [];
    let call = 0;
    const researchSynthesis = vi.fn(async (_request: unknown, failoverOptions?: unknown) => {
      seenOptions.push(failoverOptions);
      call += 1;
      return { ...executionResult, text: call === 1 ? FAILING_TEXT : VALID_TEXT } as OriginProviderExecutionResult;
    });
    const research = vi.fn().mockResolvedValue({ ok: true, searchProvider: "Tavily", sources }) as unknown as OriginResearchExecutor;
    const app = createApp({ research, researchSynthesis: researchSynthesis as unknown as OriginResearchSynthesisExecutor, now: () => clock });
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: QUESTION }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("高市早苗");
    expect(seenOptions).toHaveLength(2);
    const retryOptions = seenOptions[1] as { totalBudgetWindow?: { totalBudgetMs: number }; groqOnly?: boolean };
    expect(retryOptions.groqOnly).toBe(true);
    expect(retryOptions.totalBudgetWindow?.totalBudgetMs).toBe(8_000);
  });

  it("does not start the validation retry when less than 10s remains", async () => {
    let clock = 1_000_000;
    const researchSynthesis = vi.fn(async () => ({ ...executionResult, text: FAILING_TEXT }) as OriginProviderExecutionResult);
    const research = vi.fn(async () => {
      clock += 26_000;
      return { ok: true, searchProvider: "Tavily", sources };
    }) as unknown as OriginResearchExecutor;
    const app = createApp({ research, researchSynthesis: researchSynthesis as unknown as OriginResearchSynthesisExecutor, now: () => clock });
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: QUESTION }] });
    expect(response.status).toBe(200);
    // The first attempt ran (9s were left, more than the reserve),
    // but the retry gate (deadline − 10s) kept the second attempt
    // from starting, and the landing is the sources floor.
    expect(researchSynthesis).toHaveBeenCalledTimes(1);
    expect(response.body.routing.synthesisRetrySkipped).toBe("time-budget");
  });

  it("skips synthesis entirely when only the reserve is left and lands on the sources floor with the deadline note", async () => {
    let clock = 1_000_000;
    const researchSynthesis = vi.fn(async () => ({ ...executionResult, text: VALID_TEXT }) as OriginProviderExecutionResult);
    const research = vi.fn(async () => {
      clock += 31_000;
      return { ok: true, searchProvider: "Tavily", sources };
    }) as unknown as OriginResearchExecutor;
    const app = createApp({ research, researchSynthesis: researchSynthesis as unknown as OriginResearchSynthesisExecutor, now: () => clock });
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: QUESTION }] });
    expect(response.status).toBe(200);
    expect(researchSynthesis).not.toHaveBeenCalled();
    expect(response.body.content.startsWith(ORIGIN_RESEARCH_DEADLINE_NOTE_JA)).toBe(true);
    expect(response.body.routing.synthesisFailureCode).toBe("RESEARCH_DEADLINE");
  });

  it("keeps a verified answer note-free even when it lands late inside the deadline", async () => {
    let clock = 1_000_000;
    const researchSynthesis = vi.fn(async () => ({ ...executionResult, text: VALID_TEXT }) as OriginProviderExecutionResult);
    const research = vi.fn(async () => {
      clock += 26_000;
      return { ok: true, searchProvider: "Tavily", sources };
    }) as unknown as OriginResearchExecutor;
    const app = createApp({ research, researchSynthesis: researchSynthesis as unknown as OriginResearchSynthesisExecutor, now: () => clock });
    const response = await request(app).post("/api/chat").send({ messages: [{ role: "user", content: QUESTION }] });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("高市早苗");
    expect(response.body.content.startsWith(ORIGIN_RESEARCH_DEADLINE_NOTE_JA)).toBe(false);
  });
});

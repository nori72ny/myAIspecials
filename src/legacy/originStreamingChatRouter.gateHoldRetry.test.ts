import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";
import type { OriginResearchExecutor } from "./originChatRouter";
import type { OriginResearchResult, OriginResearchSource } from "./originResearchSource";

// DR-P37 wiring tests (streaming router): the publication gate is
// armed on the buffered path, so a whole-answer hold is decided
// before anything is emitted. The gate-hold research retry runs at
// that point: a sourced research answer that passes the same gate
// is emitted instead of the hold text; every other outcome emits
// the hold text exactly as before.

const evidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const catalogNow = () => Date.parse(evidence.verifiedAt) + 1;
const result = (text: string): OriginProviderExecutionResult => ({
  text,
  actualCostUsd: 0,
  providerDataPolicy: { allowProviderFallbacks: false, dataCollection: "deny", requireZeroDataRetention: true },
  routingEvidence: {
    requestedModel: evidence.modelId,
    servedModel: evidence.modelId,
    strategy: "adaptive-primary",
    provider: "OpenRouter",
    attempt: 1,
    fallbackUsed: false,
  },
  usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6, costUsd: 0 },
});

const LICENSE_QUESTION = "国際運転免許証（国外運転免許証）の有効期間はどれくらいですか？";
const FABRICATED_LAW_ANSWER = "国外運転免許証法は2020年4月1日から施行されました。有効期間は発給日から1年間です。";

const LICENSE_SOURCES: OriginResearchSource[] = [
  {
    title: "国外運転免許証について - 警察庁",
    url: "https://www.npa.go.jp/policies/application/license_foreign/index.html",
    excerpt: "国外運転免許証の有効期間は、発給の日から起算して1年です。",
    sourceType: "web-search",
    domain: "npa.go.jp",
    rank: 1,
    evidenceLevel: "page-verified",
    retrievedAt: "2026-12-01T00:00:00.000Z",
    freshness: "recent",
  },
];

function streamingExecutor(text: string): OriginProviderStreamExecutor {
  return vi.fn(async (_providerRequest, handlers) => {
    handlers.onDelta(text);
    return result(text);
  }) as unknown as OriginProviderStreamExecutor;
}

function appWith(streamExecute: OriginProviderStreamExecutor, research: OriginResearchExecutor) {
  const app = express();
  app.use(express.json());
  app.use(createOriginStreamingChatRouter({
    env: {
      OPENROUTER_API_KEY: "<redacted>",
      ORIGIN_PUBLICATION_GATE_MODE: "enforce",
    },
    streamExecute,
    research,
    catalogNow,
    createRequestId: () => "origin-stream-gate-hold-retry-test",
  }));
  app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
  return app;
}

const researchReturning = (researchResult: OriginResearchResult) =>
  vi.fn(async () => researchResult) as unknown as OriginResearchExecutor & ReturnType<typeof vi.fn>;

describe("publication gate hold research retry (DR-P37, streaming router)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("emits the sourced research answer instead of the hold text", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: true, sources: LICENSE_SOURCES });
    const response = await request(appWith(streamingExecutor(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(research).toHaveBeenCalledTimes(1);
    expect(response.text).toContain("警察庁");
    expect(response.text).not.toContain("推測で回答しません");
    expect(response.text).not.toContain("国外運転免許証法は2020年");
    // The retry's record rides the structured log (the stream's
    // completion event carries no gate fields by design).
    const retryCall = infoSpy.mock.calls.find(([message]) => String(message).includes("publication gate research retry"));
    expect(retryCall).toBeDefined();
    const fields = retryCall?.[1] as Record<string, unknown>;
    expect(fields.adopted).toBe(true);
    expect(fields.outcome).toBe("adopted");
    expect(fields.sourceCount).toBe(1);
  });

  it("emits the hold text when the research attempt fails", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: false, sources: [], failure: { stage: "web-search", code: "NO_RESULTS" } });
    const response = await request(appWith(streamingExecutor(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(research).toHaveBeenCalledTimes(1);
    expect(response.text).toContain("推測で回答しません");
    const retryCall = infoSpy.mock.calls.find(([message]) => String(message).includes("publication gate research retry"));
    expect(retryCall).toBeDefined();
    const fields = retryCall?.[1] as Record<string, unknown>;
    expect(fields.adopted).toBe(false);
    expect(fields.outcome).toBe("research-failed");
    expect(fields.failureCode).toBe("NO_RESULTS");
  });

  it("does not retry an unmarked follow-up to a previous answer", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    // Same regression as the non-streaming router (full-suite
    // failure 2026-12-03): an unmarked refinement pill must never
    // call research, even when the gate holds its direct answer.
    const research = researchReturning({ ok: true, sources: LICENSE_SOURCES });
    const response = await request(appWith(streamingExecutor(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({
        messages: [
          { role: "user", content: "コーヒーを美味しく淹れるコツを3つ教えて" },
          { role: "assistant", content: "コツは3つあります。第一に水温、第二に粉の量、第三に抽出時間です。" },
          {
            role: "user",
            content:
              "直前の回答に、私の依頼に直接使える具体例を追加し、その例が結論や提案にどうつながるかまで示してください。仮定や例示は明示し、重要な条件を落とさず、架空の事例を実績として扱わないでください。",
          },
        ],
      });

    expect(response.status).toBe(200);
    expect(research).not.toHaveBeenCalled();
    expect(response.text).toContain("推測で回答しません");
    const retryCall = infoSpy.mock.calls.find(([message]) => String(message).includes("publication gate research retry"));
    expect(retryCall).toBeUndefined();
  });
});

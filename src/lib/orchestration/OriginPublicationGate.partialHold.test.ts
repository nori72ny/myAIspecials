import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "./OriginFreeModelCatalog";
import { applyOriginPublicationGate } from "./OriginPublicationGate";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "../../legacy/originChatRouter";

// DR-P13 (2026-11-30): the publication gate's whole-answer hold
// converted a detailed follow-up answer into a tier-T4 abstention
// when a single sentence carried an evidence-required claim shape.
// Enforcement is now sentence-level first: only the firing sentences
// are removed, the remainder is re-scanned under the same firing
// rules, and the whole-answer hold remains the fallback whenever a
// residue would stay or the remainder is insubstantial. The safety
// property is unchanged — an unverified evidence-required claim is
// never published.
const ENFORCE_ENV = { ORIGIN_PUBLICATION_GATE_MODE: "enforce" } as NodeJS.ProcessEnv;
const NOW = Date.parse("2026-11-30T03:00:00Z");

function gate(answerText: string, env: NodeJS.ProcessEnv = ENFORCE_ENV) {
  return applyOriginPublicationGate({
    requestId: "partial-hold-test",
    answerText,
    query: "詳しく教えてください",
    language: "ja",
    env,
    nowMs: NOW,
    logger: () => {},
  });
}

describe("publication gate partial hold (DR-P13)", () => {
  it("removes only the firing sentence and delivers the verified remainder", () => {
    const outcome = gate([
      "富士山は静岡県と山梨県にまたがる活火山で、標高は3,776m、日本で最も高い山です。",
      "2013年にはユネスコの世界文化遺産に登録されました。",
      "6歳以上の子ども連れで五合目まで訪れる家族も多くいます。",
      "登山シーズンは例年7月上旬から9月上旬です。",
      "山頂の気温は夏でも低く、防寒具が欠かせません。",
    ].join("\n"));
    expect(outcome.held).toBe(false);
    expect(outcome.partialHold).toEqual({ removedSentences: 1 });
    expect(outcome.answerText).toContain("標高は3,776m");
    expect(outcome.answerText).toContain("防寒具が欠かせません");
    expect(outcome.answerText).not.toContain("6歳以上");
    expect(outcome.landing).toBeNull();
  });

  it("keeps the whole-answer hold when the remainder would be a single residue sentence", () => {
    const outcome = gate("デジタル資産保護法は2021年4月1日から施行されました。登録手数料は16,000円です。");
    expect(outcome.held).toBe(true);
    expect(outcome.partialHold).toBeUndefined();
    expect(outcome.landing?.tier).toBe("T4");
  });

  it("keeps the whole-answer hold when every sentence fires", () => {
    const outcome = gate([
      "満18歳未満の方は対象外です。",
      "満65歳以上の方が利用できます。",
      "20歳から加入できます。",
    ].join("\n"));
    expect(outcome.held).toBe(true);
  });

  it("an unverified statute name anywhere keeps the whole-answer hold (premise poisoning)", () => {
    // Even a single fabricated-statute sentence excludes the partial
    // hold: the rest of the answer may rest on the invented law.
    const outcome = gate([
      "この手続きは行政手続法に基づいて行われます。",
      "デジタル資産保護法は2021年4月1日から施行されました。",
      "申請の際は本人確認書類をご用意ください。",
      "詳しくは公式の案内をご確認ください。",
    ].join("\n"));
    expect(outcome.held).toBe(true);
    expect(outcome.partialHold).toBeUndefined();
  });

  it("keeps the whole-answer hold when the firing claim repeats (the answer's core)", () => {
    const outcome = gate([
      "要点は次の通りです。",
      "10年有効のパスポートは満20歳以上で取得できます。",
      "申請窓口は市区町村のパスポートセンターです。",
      "原則として満20歳以上の日本国籍を有する者が対象です。",
      "詳しくは公式の案内をご確認ください。",
    ].join("\n"));
    expect(outcome.held).toBe(true);
    expect(outcome.partialHold).toBeUndefined();
  });

  it("shadow mode never alters the text", () => {
    const text = "満18歳未満の方は対象外です。詳しくは公式の案内をご確認ください。追加の説明文です。";
    const outcome = gate(text, {} as NodeJS.ProcessEnv);
    expect(outcome.held).toBe(false);
    expect(outcome.partialHold).toBeUndefined();
    expect(outcome.answerText).toBe(text);
  });
});

describe("DR-P13 router level: the Fuji follow-up", () => {
  const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
  const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
  const DETAILED_FUJI_ANSWER = [
    "富士山は静岡県と山梨県にまたがる活火山で、標高は3,776m、日本で最も高い山です。",
    "2013年にはユネスコの世界文化遺産に登録されました。",
    "登山シーズンは例年7月上旬から9月上旬で、五合目から山頂までは約5〜7時間かかります。",
    "6歳以上の子ども連れで五合目まで訪れる家族も多くいます。",
    "山頂の気温は夏でも低く、防寒具が欠かせません。",
  ].join("\n");

  function createApp(execute: OriginChatExecutor) {
    const app = express();
    app.use(express.json());
    const research: OriginResearchExecutor = async () => ({ ok: false, sources: [], failure: { stage: "web-search", code: "NO_RESULTS" } });
    app.use(createOriginChatRouter({
      env: { OPENROUTER_API_KEY: "synthetic-test-key", ORIGIN_PUBLICATION_GATE_MODE: "enforce" },
      execute,
      research,
      researchSynthesis: null,
      catalogNow: () => verifiedCatalogTime,
      createRequestId: () => "origin-p13-test",
    }));
    return app;
  }

  function executorWith(text: string): OriginChatExecutor {
    return vi.fn(async () => ({
      text,
      transportRequestCount: 1,
      actualCostUsd: 0 as const,
      providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
      routingEvidence: { requestedModel: verifiedEvidence.modelId, servedModel: verifiedEvidence.modelId, strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
    })) as unknown as OriginChatExecutor;
  }

  it("a detailed follow-up answer is delivered minus its one firing sentence — not as a T4 abstention", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await request(createApp(executorWith(DETAILED_FUJI_ANSWER)))
      .post("/api/chat")
      .send({
        messages: [
          { role: "user", content: "富士山の高さは？" },
          { role: "assistant", content: "富士山の高さは3,776mです。" },
          { role: "user", content: "詳しく教えてください" },
        ],
      });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("direct");
    expect(response.body.routing.researchTier).toBeUndefined();
    expect(response.body.content).toContain("標高は3,776m");
    expect(response.body.content).toContain("世界文化遺産に登録されました");
    expect(response.body.content).not.toContain("6歳以上");
  });
});

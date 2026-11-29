import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { parseOriginLocationContext, parseOriginLocationFailure } from "./originChatValidation";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

/**
 * Location phase 1 router wiring (owner-approved 2026-11-29):
 * - a whole-question directions / flight ask is answered by the
 *   deterministic directions branch with a Google Maps / Flights
 *   link — no research, no model;
 * - a location-dependent research question carries the validated
 *   place name into the research query;
 * - without a valid locationContext every route is unchanged.
 */
const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;
const NOW = Date.parse("2026-11-29T03:00:00.000Z");

const executeMock = vi.fn().mockResolvedValue({
  text: "モデル側の回答です。",
  transportRequestCount: 1,
  actualCostUsd: 0 as const,
  providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
  routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
});
const researchMock = vi.fn().mockResolvedValue({ ok: false, sources: [] });

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-test-key" },
    execute: executeMock as unknown as OriginChatExecutor,
    research: researchMock as unknown as OriginResearchExecutor,
    researchSynthesis: null,
    now: () => NOW,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-location-test",
  }));
  return app;
}

async function ask(content: string, extra: Record<string, unknown> = {}) {
  return request(createApp())
    .post("/api/chat")
    .send({ messages: [{ role: "user", content }], ...extra });
}

const LOCATION = { latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" };

describe("deterministic directions branch", () => {
  it("answers ここから長野駅まで車での行き方 with a Maps link from the current location: no research, no model", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask("ここから長野駅まで車での行き方を教えて", { locationContext: LOCATION });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-link");
    expect(response.body.content).toContain("現在地から長野駅への行き方です（車）");
    expect(response.body.content).toContain("https://www.google.com/maps/dir/?api=1&origin=35.681%2C139.767");
    expect(response.body.content).toContain("travelmode=driving");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("answers a stated-origin directions ask without any location context", async () => {
    const response = await ask("東京駅から長野駅への行き方を教えて");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-link");
    expect(response.body.content).toContain("東京駅から長野駅への行き方です");
  });

  it("answers an implied-origin directions ask with an origin-less link when no location is attached", async () => {
    const response = await ask("羽田空港への行き方");
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-link");
    expect(response.body.content).toContain("端末の現在地が使われます");
    expect(response.body.content).not.toContain("origin=");
  });

  it("answers a flight ask with a Google Flights link from the location place name", async () => {
    const response = await ask("福岡への飛行機を教えて", { locationContext: LOCATION });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-flight-link");
    expect(response.body.content).toContain("東京都千代田区から福岡への飛行機の検索です");
    expect(response.body.content).toContain("https://www.google.com/travel/flights?q=");
  });

  it("does not hijack a flight ask with no origin anywhere (existing route kept)", async () => {
    executeMock.mockClear();
    const response = await ask("福岡への飛行機を教えて");
    expect(response.body.routing?.answerMode).not.toBe("directions-flight-link");
  });

  it("does not hijack non-directions questions", async () => {
    const response = await ask("200万円の消費税10%込みの金額は？", { locationContext: LOCATION });
    expect(response.body.routing.answerMode).toBe("deterministic-calculation");
  });
});

describe("acquisition failure marker (Q13-01)", () => {
  it("answers a directions ask with the failure stated and per-mode links, no model", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask("ここから東京駅への行き方", { locationFailure: { reason: "denied" } });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-link");
    expect(response.body.content).toContain("位置情報の許可がないため、現在地は使えませんでした。");
    expect(response.body.content).toContain("リンクには出発地が含まれていないため");
    expect(response.body.content).toContain("travelmode=driving");
    expect(response.body.content).toContain("travelmode=bicycling");
    expect(response.body.content).not.toContain("端末の現在地が使われます");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("answers a flight ask with the failure and the missing departure place, no model", async () => {
    executeMock.mockClear();
    const response = await ask("福岡への飛行機を教えて", { locationFailure: { reason: "timeout" } });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-location-unavailable");
    expect(response.body.content).toContain("現在地の取得に時間がかかったため、今回は使いませんでした。");
    expect(response.body.content).toContain("飛行機の検索には出発地の地名が必要です");
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("answers a current-location weather ask with the failure instead of asking for a region", async () => {
    const response = await ask("今いる場所の天気", { locationFailure: { reason: "denied" } });
    expect(response.status).toBe(200);
    expect(response.body.content).toContain("位置情報の許可がないため、現在地は使えませんでした。");
    expect(response.body.content).toContain("地名を入れて聞いていただければ、その地域の天気をお調べします。");
    expect(response.body.content).not.toContain("どの地域の天気をお調べしますか？");
  });

  it("answers a nearby ask with the failure instead of a place-less search", async () => {
    executeMock.mockClear();
    researchMock.mockClear();
    const response = await ask("近くのコンビニを教えて", { locationFailure: { reason: "unsupported" } });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("location-unavailable");
    expect(response.body.content).toContain("この端末やブラウザでは、位置情報を取得できません。");
    expect(response.body.content).toContain("地名を入れて聞いていただければ、その地域で調べられます。");
    expect(executeMock).not.toHaveBeenCalled();
    expect(researchMock).not.toHaveBeenCalled();
  });

  it("keeps the plain no-location behaviour when no failure marker is attached (toggle off)", async () => {
    const response = await ask("今いる場所の天気");
    expect(response.body.content).toBe("どの地域の天気をお調べしますか？");
  });

  it("ignores a malformed failure marker", async () => {
    const response = await ask("羽田空港への行き方", { locationFailure: { reason: "exploded" } });
    expect(response.status).toBe(200);
    expect(response.body.routing.answerMode).toBe("directions-link");
    expect(response.body.content).toContain("端末の現在地が使われます");
  });
});

describe("location-aware research query", () => {
  it("adds the place name to a nearby research question, and only to it", async () => {
    researchMock.mockClear();
    await ask("近くのコンビニの営業時間を検索して", { locationContext: LOCATION });
    expect(researchMock).toHaveBeenCalled();
    const query = (researchMock.mock.calls[0] as unknown[])[0];
    expect(query).toBe("近くのコンビニの営業時間を検索して（現在地：東京都千代田区）");
  });

  it("leaves the query byte-identical without a location context", async () => {
    researchMock.mockClear();
    await ask("近くのコンビニの営業時間を検索して");
    expect(researchMock).toHaveBeenCalled();
    expect((researchMock.mock.calls[0] as unknown[])[0]).toBe("近くのコンビニの営業時間を検索して");
  });
});

describe("streaming router delegation", () => {
  function createStreamingApp(streamExecute: OriginProviderStreamExecutor) {
    const app = express();
    app.use(express.json());
    app.use(createOriginStreamingChatRouter({
      env: { OPENROUTER_API_KEY: "synthetic-test-key" },
      streamExecute,
      catalogNow: () => verifiedCatalogTime,
      createRequestId: () => "origin-location-stream-test",
    }));
    app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
    return app;
  }

  const streamExecuteMock = () => vi.fn(async (_providerRequest, handlers) => {
    handlers.onDelta("回答");
    return {
      text: "回答",
      actualCostUsd: 0 as const,
      providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
      routingEvidence: { requestedModel: "google/gemma-4-31b-it:free", servedModel: "google/gemma-4-31b-it:free", strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0 as const },
    };
  }) as unknown as OriginProviderStreamExecutor;

  it("delegates a directions question to the non-streaming router", async () => {
    const streamExecute = streamExecuteMock();
    const response = await request(createStreamingApp(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "ここから長野駅まで車での行き方を教えて" }], locationContext: LOCATION });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });

  it("does not delegate a flight ask with no origin anywhere (the branch would not fire)", async () => {
    const streamExecute = streamExecuteMock();
    const response = await request(createStreamingApp(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "福岡への飛行機を教えて" }] });
    expect(response.status).not.toBe(418);
    expect(streamExecute).toHaveBeenCalled();
  });

  it("delegates a flight ask with an acquisition failure on record (Q13-01: the branch now answers)", async () => {
    const streamExecute = streamExecuteMock();
    const response = await request(createStreamingApp(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "福岡への飛行機を教えて" }], locationFailure: { reason: "denied" } });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });

  it("delegates a nearby ask with an acquisition failure on record (Q13-01)", async () => {
    const streamExecute = streamExecuteMock();
    const response = await request(createStreamingApp(streamExecute))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: "近くのコンビニを教えて" }], locationFailure: { reason: "unsupported" } });
    expect(response.status).toBe(418);
    expect(response.body).toEqual({ delegated: true });
    expect(streamExecute).not.toHaveBeenCalled();
  });
});

describe("parseOriginLocationContext", () => {
  it("accepts and re-rounds a valid context", () => {
    expect(parseOriginLocationContext({ latitude: 35.68149, longitude: 139.76712, placeName: " 東京都千代田区 " }))
      .toEqual({ latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" });
  });

  it("rejects out-of-range, non-numeric, and non-object values", () => {
    expect(parseOriginLocationContext(null)).toBeNull();
    expect(parseOriginLocationContext("35.681,139.767")).toBeNull();
    expect(parseOriginLocationContext({ latitude: 91, longitude: 139 })).toBeNull();
    expect(parseOriginLocationContext({ latitude: 35, longitude: 181 })).toBeNull();
    expect(parseOriginLocationContext({ latitude: "35.681", longitude: 139.767 })).toBeNull();
    expect(parseOriginLocationContext({ latitude: Number.NaN, longitude: 139 })).toBeNull();
  });

  it("drops an unusable place name but keeps valid coordinates", () => {
    expect(parseOriginLocationContext({ latitude: 35.681, longitude: 139.767, placeName: "user@example.com" }))
      .toEqual({ latitude: 35.681, longitude: 139.767, placeName: null });
    expect(parseOriginLocationContext({ latitude: 35.681, longitude: 139.767 }))
      .toEqual({ latitude: 35.681, longitude: 139.767, placeName: null });
  });
});

describe("parseOriginLocationFailure", () => {
  it("accepts exactly the four typed reason codes", () => {
    expect(parseOriginLocationFailure({ reason: "denied" })).toBe("denied");
    expect(parseOriginLocationFailure({ reason: "unsupported" })).toBe("unsupported");
    expect(parseOriginLocationFailure({ reason: "timeout" })).toBe("timeout");
    expect(parseOriginLocationFailure({ reason: "unavailable" })).toBe("unavailable");
  });

  it("rejects anything else as an absent marker", () => {
    expect(parseOriginLocationFailure(null)).toBeNull();
    expect(parseOriginLocationFailure(undefined)).toBeNull();
    expect(parseOriginLocationFailure("denied")).toBeNull();
    expect(parseOriginLocationFailure({})).toBeNull();
    expect(parseOriginLocationFailure({ reason: "exploded" })).toBeNull();
    expect(parseOriginLocationFailure({ reason: 1 })).toBeNull();
    expect(parseOriginLocationFailure([{ reason: "denied" }])).toBeNull();
  });
});

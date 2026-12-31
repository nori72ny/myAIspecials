import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginChatRouter, type OriginChatExecutor } from "./originChatRouter";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

// Wiring test for the DR-P20 general numeric consistency gate
// (enforce for BASE_FIGURE_REQUEST_MISMATCH, coordinator's revised
// ruling 2026-12-01): a plain calculation answer — no
// business-planning classification — whose breakdown table
// contradicts the request's own amount gets the concrete disclosure
// note on both chat routes; a correct answer is delivered untouched.
// TOTAL_PROSE_MISMATCH is only ever logged, never noted.
//
// The gate cases use a request the deterministic calculation parser
// does not claim: it asks for the amount AND its breakdown table,
// so it is not a whole-question calculation and reaches the model
// route the gate guards (2026-12-31: the previous phrasing,
// 「…の金額を計算してください」, became a deterministic tax answer
// when request wrappers started being stripped, so the model route
// — and this gate — never ran). That phrasing is pinned separately
// below as a deterministic-answer case.

const evidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const catalogNow = () => Date.parse(evidence.verifiedAt) + 1;

const TAX_REQUEST = "200万円の消費税10%込みの金額と、その内訳を表で示してください";
const DETERMINISTIC_TAX_REQUEST = "200万円の消費税10%込みの金額を計算してください";
const BREAKDOWN_REQUEST = "200万円の内訳を表で示してください";
const INCIDENT_ANSWER = [
  "200万円に消費税10%を加えた税込金額は、220万円です。",
  "",
  "| 項目 | 金額 |",
  "| --- | --- |",
  "| 税抜き金額 | 200,000円 |",
  "| 消費税額 | 20,000円 |",
  "| 税込合計 | 220,000円 |",
].join("\n");
const CORRECT_ANSWER = [
  "200万円に消費税10%を加えた税込金額は、220万円です。",
  "",
  "| 項目 | 金額 |",
  "| --- | --- |",
  "| 税抜き金額 | 2,000,000円 |",
  "| 消費税額 | 200,000円 |",
  "| 税込合計 | 2,200,000円 |",
].join("\n");
const NOTE_MARKER = "自動チェックで気づいた点";
const NOTE_DETAIL = "表の「税抜き金額」の金額は200,000円ですが、ご依頼の金額は2,000,000円で、1,800,000円異なっています。";

const result = (text: string): OriginProviderExecutionResult => ({
  text,
  transportRequestCount: 1,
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

function shadowCalls(infoSpy: ReturnType<typeof vi.spyOn>) {
  return infoSpy.mock.calls.filter(([message]) => String(message).includes("general numeric consistency (shadow)"));
}

function streamingApp(answer: string) {
  const streamExecute = vi.fn(async (_providerRequest, handlers) => {
    handlers.onDelta(answer);
    return result(answer);
  }) as unknown as OriginProviderStreamExecutor;
  const app = express();
  app.use(express.json());
  app.use(createOriginStreamingChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-key" },
    streamExecute,
    catalogNow,
    createRequestId: () => "origin-gnc-stream-test",
  }));
  return app;
}

function jsonApp(answer: string) {
  const execute = vi.fn(async () => result(answer));
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env: { OPENROUTER_API_KEY: "synthetic-key" },
    execute: execute as unknown as OriginChatExecutor,
    research: async () => ({ ok: false, sources: [], failure: { stage: "web-search", code: "NO_RESULTS" } }),
    researchSynthesis: null,
    now: (() => { let current = 1_000; return () => { current += 25; return current; }; })(),
    catalogNow,
    createRequestId: () => "origin-gnc-json-test",
  }));
  return { app, execute };
}

describe("general numeric consistency gate (DR-P20)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("streaming route (armed): appends the concrete note to the incident answer and logs both codes", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(streamingApp(INCIDENT_ANSWER))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: TAX_REQUEST }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("200,000円");
    expect(response.text).toContain(NOTE_MARKER);
    expect(response.text).toContain(NOTE_DETAIL);
    const calls = shadowCalls(infoSpy);
    expect(calls.length).toBe(1);
    const fields = calls[0]?.[1] as { violationCodes?: string[] };
    expect(fields.violationCodes).toContain("BASE_FIGURE_REQUEST_MISMATCH");
    expect(fields.violationCodes).toContain("TOTAL_PROSE_MISMATCH");
  });

  it("streaming route (unarmed): the note still lands as a final delta", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(streamingApp(INCIDENT_ANSWER))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: BREAKDOWN_REQUEST }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain(NOTE_MARKER);
    expect(response.text).toContain(NOTE_DETAIL);
  });

  it("streaming route: no note and no log line for the correct answer", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(streamingApp(CORRECT_ANSWER))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: TAX_REQUEST }] });

    expect(response.status).toBe(200);
    expect(response.text).not.toContain(NOTE_MARKER);
    expect(shadowCalls(infoSpy).length).toBe(0);
  });

  it("JSON route: delivers the incident answer with the note appended", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(jsonApp(INCIDENT_ANSWER).app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: TAX_REQUEST }] });

    expect(response.status).toBe(200);
    expect(response.body.content.startsWith(INCIDENT_ANSWER)).toBe(true);
    expect(response.body.content).toContain(NOTE_MARKER);
    expect(response.body.content).toContain(NOTE_DETAIL);
    const calls = shadowCalls(infoSpy);
    expect(calls.length).toBe(1);
    const fields = calls[0]?.[1] as { violationCodes?: string[] };
    expect(fields.violationCodes).toContain("BASE_FIGURE_REQUEST_MISMATCH");
    expect(fields.violationCodes).toContain("TOTAL_PROSE_MISMATCH");
  });

  it("JSON route: the correct answer is delivered exactly as generated", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(jsonApp(CORRECT_ANSWER).app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: TAX_REQUEST }] });

    expect(response.status).toBe(200);
    expect(response.body.content).toBe(CORRECT_ANSWER);
  });

  it("JSON route: the whole-question tax phrasing is answered deterministically, model untouched", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const { app, execute } = jsonApp(INCIDENT_ANSWER);
    const response = await request(app)
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: DETERMINISTIC_TAX_REQUEST }] });

    expect(response.status).toBe(200);
    expect(response.body.content).toBe("200万円の消費税10%込みの金額は、2,200,000円（220万円）です。");
    expect(response.body.content).not.toContain(NOTE_MARKER);
    expect(execute).not.toHaveBeenCalled();
    expect(shadowCalls(infoSpy).length).toBe(0);
  });
});

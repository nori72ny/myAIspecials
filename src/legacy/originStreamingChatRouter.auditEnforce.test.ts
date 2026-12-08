import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { ORIGIN_BUSINESS_PLANNING_MEASURED_ANSWERS } from "../lib/orchestration/OriginBusinessPlanningAudit.fixtures";
import { createOriginStreamingChatRouter } from "./originStreamingChatRouter";
import { type OriginProviderExecutionResult } from "./originProviderClient";
import type { OriginProviderStreamExecutor } from "./originProviderStreamClient";

// Wiring test for the numeric audit gate's enforcement mode on the
// SSE path: with ORIGIN_BUSINESS_PLANNING_AUDIT_MODE=enforce, a
// planning answer is buffered until completion, its misstated formula
// result is corrected deterministically, and the corrected text — not
// the raw stream — is what the client receives.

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

const bp7 = ORIGIN_BUSINESS_PLANNING_MEASURED_ANSWERS.find((entry) => entry.round === "round2" && entry.id === "BP-7");
if (!bp7) throw new Error("round2 BP-7 fixture missing");

const ANSWER_WITH_FORMULA_SLIP = "必要な商談数：60件（120件 ÷ 20%）\n必要な成約件数：120件";

function appWith(streamExecute: OriginProviderStreamExecutor, env: NodeJS.ProcessEnv) {
  const app = express();
  app.use(express.json());
  app.use(createOriginStreamingChatRouter({
    env,
    streamExecute,
    catalogNow,
    createRequestId: () => "origin-stream-audit-enforce-test",
  }));
  app.post("/api/chat", (_req, res) => res.status(418).json({ delegated: true }));
  return app;
}

function streamingExecutor(): OriginProviderStreamExecutor {
  return vi.fn(async (_providerRequest, handlers) => {
    handlers.onDelta("必要な商談数：60件（120件 ÷ ");
    handlers.onDelta("20%）\n必要な成約件数：120件");
    return result(ANSWER_WITH_FORMULA_SLIP);
  }) as unknown as OriginProviderStreamExecutor;
}

describe("numeric audit gate enforcement mode (streaming router)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("delivers the corrected text and logs the enforce outcome", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(appWith(streamingExecutor(), {
      OPENROUTER_API_KEY: "synthetic-key",
      ORIGIN_BUSINESS_PLANNING_AUDIT_MODE: "enforce",
    }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: bp7.prompt }] });

    expect(response.status).toBe(200);
    // The raw misstated figure never reaches the client; the corrected
    // figure and the fix disclosure do.
    expect(response.text).toContain("必要な商談数：600件");
    expect(response.text).not.toContain("必要な商談数：60件");
    expect(response.text).toContain("数値の一部を、回答に記載された計算式に合わせて修正しました。");
    const enforceCall = infoSpy.mock.calls.find(([message]) => String(message).includes("business planning audit (enforce)"));
    expect(enforceCall).toBeDefined();
    const fields = enforceCall?.[1] as { fixedCount?: number };
    expect(fields.fixedCount).toBe(1);
    // The shadow line is not emitted for the same answer (no double count).
    const shadowCall = infoSpy.mock.calls.find(([message]) => String(message).includes("business planning audit (shadow)"));
    expect(shadowCall).toBeUndefined();
  });

  it("without the env switch the same answer streams unchanged (shadow default)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await request(appWith(streamingExecutor(), { OPENROUTER_API_KEY: "synthetic-key" }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: bp7.prompt }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("必要な商談数：60件");
    expect(response.text).not.toContain("自動チェックで気づいた点");
  });

  it("buffers and appends the deadline-label note under the per-item switch alone (§107 F3)", async () => {
    // The §107 production miss lived on this path: the gate was
    // not even armed without the global switch. The answer's date
    // is 30 days out under a one-week label, so the mismatch holds
    // on any run date.
    vi.spyOn(console, "info").mockImplementation(() => {});
    const target = new Date(Date.now() + 30 * 86400000);
    const answer = `準備は${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日（1週間以内）に終わらせます。`;
    const deadlineExecutor = vi.fn(async (_providerRequest: unknown, handlers: { onDelta: (delta: string) => void }) => {
      handlers.onDelta(answer);
      return result(answer);
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(deadlineExecutor, {
      OPENROUTER_API_KEY: "synthetic-key",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce",
    }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: bp7.prompt }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("期限の日付と目安の表示が合っていない可能性があります");
    expect(response.text).toContain("日付を基準にご確認ください。");
  });

  it("fires the regular note for the production re-check question shape (§107 expansion stage 1)", async () => {
    // The 2026-12-07 production re-check question verbatim in
    // shape: no personal signal, but activity + intent +
    // constraint figures now classify it as an outing plan, so
    // the gate runs through the normal (non-minimal) path. The
    // deadline is 30 days out under a one-week label, so the
    // mismatch holds on any run date and any timezone's day
    // boundary (an 8-day margin flipped on the JST day count
    // in the PR #1717 CI run).
    vi.spyOn(console, "info").mockImplementation(() => {});
    const target = new Date(Date.now() + 30 * 86400000);
    const dateText = `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日`;
    const question = `日帰りドライブの計画を立ててください。目的地は片道80km程度で、合計100km以内に収めてください。準備の期限は${dateText}（1週間以内）です。`;
    const answer = [
      "## 日帰りドライブ計画",
      "",
      "走行は合計100km以内に収めます。",
      "往路は80km、復路は80kmを予定しています。",
      `準備は${dateText}（1週間以内）に終わらせます。`,
    ].join("\n");
    const executor = vi.fn(async (_providerRequest: unknown, handlers: { onDelta: (delta: string) => void }) => {
      handlers.onDelta(answer);
      return result(answer);
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(executor, {
      OPENROUTER_API_KEY: "synthetic-key",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "enforce",
    }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: question }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("自動チェックで気づいた点");
    expect(response.text).not.toContain("簡易チェックで気づいた点");
    expect(response.text).toContain("期限の日付と目安の表示が合っていない可能性があります");
    expect(response.text).toContain("距離や時間の上限と、内訳の合計が一致していません");
  });

  it("fires the quick-check note for a near-miss shape with no intent word (§107 expansion §4-③)", async () => {
    // Personal + activity + constraint, but no plan-intent
    // word: classification stays null, so only the minimal
    // fallback can note — headed as a quick check.
    vi.spyOn(console, "info").mockImplementation(() => {});
    const target = new Date(Date.now() + 30 * 86400000);
    const dateText = `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日`;
    const question = `家族で日帰りドライブに行きたいです。片道80kmくらい走って、合計100km以内に収めたいです。準備は${dateText}（1週間以内）に終わらせたいです。`;
    const answer = [
      "## ドライブ案",
      "",
      "走行は合計100km以内に収めます。",
      "往路は80km、復路は80kmを予定しています。",
      `準備は${dateText}（1週間以内）に終わらせます。`,
    ].join("\n");
    const executor = vi.fn(async (_providerRequest: unknown, handlers: { onDelta: (delta: string) => void }) => {
      handlers.onDelta(answer);
      return result(answer);
    }) as unknown as OriginProviderStreamExecutor;
    const response = await request(appWith(executor, {
      OPENROUTER_API_KEY: "synthetic-key",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DEADLINE_LABEL_MODE: "enforce",
      ORIGIN_BUSINESS_PLANNING_AUDIT_DISTANCE_MODE: "enforce",
    }))
      .post("/api/chat")
      .set("Accept", "text/event-stream")
      .send({ messages: [{ role: "user", content: question }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain("簡易チェックで気づいた点");
    expect(response.text).toContain("期限の日付と目安の表示が合っていない可能性があります");
    expect(response.text).toContain("距離や時間の上限と、内訳の合計が一致していません");
  });
});

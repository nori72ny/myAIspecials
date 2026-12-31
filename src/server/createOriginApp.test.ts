import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ORIGIN_DISABLED_PROVIDER_ROUTES } from "../legacy/originLegacyProviderBoundaryGuard";
import { createOriginApp } from "./createOriginApp";

const originalOpenRouterKey = process.env.OPENROUTER_API_KEY;
const originalGeminiKey = process.env.GEMINI_API_KEY;
const originalAiStudioEnabled = process.env.ORIGIN_AI_STUDIO_RUNTIME_ENABLED;
const originalAiStudioKey = process.env.ORIGIN_AI_STUDIO_API_KEY;
const originalAiStudioApproval = process.env.ORIGIN_AI_STUDIO_OWNER_APPROVED;

describe("createOriginApp provider isolation", () => {
  let fetchSpy = vi.fn();

  beforeEach(() => {
    delete process.env.OPENROUTER_API_KEY;
    process.env.GEMINI_API_KEY = "synthetic-gemini-key-that-must-remain-unused";
    process.env.ORIGIN_AI_STUDIO_RUNTIME_ENABLED = "true";
    process.env.ORIGIN_AI_STUDIO_API_KEY = "synthetic-origin-value-that-must-remain-unused";
    process.env.ORIGIN_AI_STUDIO_OWNER_APPROVED = "true";
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;

    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    if (originalAiStudioEnabled === undefined) delete process.env.ORIGIN_AI_STUDIO_RUNTIME_ENABLED;
    else process.env.ORIGIN_AI_STUDIO_RUNTIME_ENABLED = originalAiStudioEnabled;

    if (originalAiStudioKey === undefined) delete process.env.ORIGIN_AI_STUDIO_API_KEY;
    else process.env.ORIGIN_AI_STUDIO_API_KEY = originalAiStudioKey;

    if (originalAiStudioApproval === undefined) delete process.env.ORIGIN_AI_STUDIO_OWNER_APPROVED;
    else process.env.ORIGIN_AI_STUDIO_OWNER_APPROVED = originalAiStudioApproval;
  });

  it.each(ORIGIN_DISABLED_PROVIDER_ROUTES)(
    "blocks $testPath at the Personal release boundary",
    async ({ testPath }) => {
      const privateValue = "private value that must not be parsed, echoed, or transmitted";
      const response = await request(createOriginApp()).post(testPath).send({
        prompt: privateValue,
        objective: privateValue,
        input: privateValue,
      });

      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        code: "ORIGIN_PROVIDER_PATH_DISABLED",
        message: "このAI実行経路はORIGINの安全・無料実行ポリシーへ未移行のため停止しています。",
        retryable: false,
        requestId: expect.stringMatching(/^origin-/),
      });
      expect(JSON.stringify(response.body)).not.toContain(privateValue);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("routes generate-image to the new fail-closed raster boundary instead of the retired legacy handler", async () => {
    const response = await request(createOriginApp()).post("/api/generate-image").send({
      prompt: "静かな湖の画像を作ってください",
    });

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      code: "RASTER_GENERATION_DISABLED_ZERO_COST_POLICY",
      freeOnly: true,
      paidFallbackUsed: false,
      secretDelivery: "server-only",
    });
    expect(response.body.code).not.toBe("ORIGIN_PROVIDER_PATH_DISABLED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not use the configured Gemini key as fallback for authoritative chat", async () => {
    const response = await request(createOriginApp()).post("/api/chat").send({
      messages: [{ role: "user", content: "文章を安全に整理してください" }],
    });

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("FREE_PROVIDER_NOT_CONFIGURED");
    expect(JSON.stringify(response.body)).not.toContain(process.env.GEMINI_API_KEY);
    expect(JSON.stringify(response.body)).not.toContain(process.env.ORIGIN_AI_STUDIO_API_KEY);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks unsupported chat methods before the legacy chat handler", async () => {
    const response = await request(createOriginApp()).get("/api/chat");

    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe("POST");
    expect(response.body.code).toBe("METHOD_NOT_ALLOWED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    "/api/strategic",
    "/api/evolution",
    "/api/v1/missions/test-mission",
  ])("does not expose retired legacy or Mission Engine route %s", async (path) => {
    const response = await request(createOriginApp()).get(path);

    expect(response.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports the normalized Vercel deployment SHA ahead of an explicit fallback", async () => {
    const response = await request(createOriginApp({
      ORIGIN_RELEASE_SHA: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      VERCEL_GIT_COMMIT_SHA: "D128F5DCC826D4DFAE83F7B004F38AF1DAD9BC14",
    })).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      service: "acos-2",
      releaseSha: "d128f5dcc826d4dfae83f7b004f38af1dad9bc14",
      voiceOutputEnabled: false,
      voiceTranscribeEnabled: false,
      codeTaskRoutingMode: "off",
      freeOnly: true,
      paidFallbackEnabled: false,
      secretDelivery: "server-only",
      costUsd: 0,
    });
  });

  it("reports voiceOutputEnabled only when the exact switch value is set", async () => {
    const enabled = await request(createOriginApp({
      ORIGIN_VOICE_OUTPUT_ENABLED: "true",
    })).get("/api/health");
    const truthy = await request(createOriginApp({
      ORIGIN_VOICE_OUTPUT_ENABLED: "1",
    })).get("/api/health");

    expect(enabled.body.voiceOutputEnabled).toBe(true);
    expect(truthy.body.voiceOutputEnabled).toBe(false);
  });

  it("reports voiceTranscribeEnabled only when the exact switch value is set", async () => {
    const enabled = await request(createOriginApp({
      ORIGIN_VOICE_TRANSCRIBE_ENABLED: "true",
    })).get("/api/health");
    const truthy = await request(createOriginApp({
      ORIGIN_VOICE_TRANSCRIBE_ENABLED: "1",
    })).get("/api/health");

    expect(enabled.body.voiceTranscribeEnabled).toBe(true);
    expect(truthy.body.voiceTranscribeEnabled).toBe(false);
  });

  it("reports codeTaskRoutingMode only for the exact switch values", async () => {
    const shadow = await request(createOriginApp({
      ORIGIN_CODE_TASK_ROUTING_MODE: "shadow",
    })).get("/api/health");
    const enforce = await request(createOriginApp({
      ORIGIN_CODE_TASK_ROUTING_MODE: "enforce",
    })).get("/api/health");
    const inexact = await request(createOriginApp({
      ORIGIN_CODE_TASK_ROUTING_MODE: "SHADOW",
    })).get("/api/health");
    const unset = await request(createOriginApp({})).get("/api/health");

    expect(shadow.body.codeTaskRoutingMode).toBe("shadow");
    expect(enforce.body.codeTaskRoutingMode).toBe("enforce");
    // The resolver is exact-match: a differently-cased value and an
    // unset switch both resolve to "off", which is exactly what an
    // observation window needs to tell a delivery failure apart
    // from a live shadow.
    expect(inexact.body.codeTaskRoutingMode).toBe("off");
    expect(unset.body.codeTaskRoutingMode).toBe("off");
  });

  it("keeps the local health path aligned with the production API health path", async () => {
    const env = {
      VERCEL_GIT_COMMIT_SHA: "cccccccccccccccccccccccccccccccccccccccc",
    };
    const localResponse = await request(createOriginApp(env)).get("/health");
    const productionResponse = await request(createOriginApp(env)).get("/api/health");

    expect(localResponse.body).toEqual(productionResponse.body);
  });

  it.each(["/api", "/api/unknown", "/api/unknown/nested"])(
    "returns a JSON fail-closed response for unknown API route %s",
    async (path) => {
      const response = await request(createOriginApp()).get(path);

      expect(response.status).toBe(404);
      expect(response.headers["content-type"]).toMatch(/^application\/json/);
      expect(response.body).toEqual({
        code: "ORIGIN_API_ROUTE_NOT_FOUND",
        message: "指定されたAPIは利用できません。",
        retryable: false,
        requestId: expect.stringMatching(/^origin-/),
      });
    },
  );

  it("uses the explicit fallback outside Vercel and rejects malformed values", async () => {
    const fallbackResponse = await request(createOriginApp({
      ORIGIN_RELEASE_SHA: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    })).get("/health");
    const malformedResponse = await request(createOriginApp({
      ORIGIN_RELEASE_SHA: "main",
    })).get("/health");

    expect(fallbackResponse.body.releaseSha).toBe(
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );
    expect(malformedResponse.body.releaseSha).toBe("unknown");
  });

  it("sets strict production security headers and removes Express fingerprinting", async () => {
    const response = await request(createOriginApp({ NODE_ENV: "production" }))
      .get("/api/health");

    expect(response.status).toBe(200);
    expect(response.headers["x-powered-by"]).toBeUndefined();
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBeUndefined();
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["strict-transport-security"]).toBe(
      "max-age=63072000; includeSubDomains; preload",
    );
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(response.headers["content-security-policy"]).not.toContain("frame-ancestors *");
    expect(response.headers["content-security-policy"]).toContain("object-src 'none'");
    expect(response.headers["content-security-policy"]).toContain("base-uri 'self'");
    expect(response.headers["content-security-policy"]).not.toContain("'unsafe-eval'");
  });

  it("isolates executable artifact CSP without relaxing the parent production policy", async () => {
    const app = createOriginApp({ NODE_ENV: "production" });
    app.get("/origin-artifact-sandbox.html", (_request, response) => {
      response.status(200).send("isolated artifact runtime");
    });
    const parent = await request(app).get("/api/health");
    const sandbox = await request(app).get("/origin-artifact-sandbox.html");

    expect(parent.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(parent.headers["content-security-policy"]).not.toContain("script-src 'unsafe-inline'");
    expect(parent.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(sandbox.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(sandbox.headers["content-security-policy"]).toContain("script-src 'unsafe-inline'");
    expect(sandbox.headers["content-security-policy"]).toContain("connect-src 'none'");
    expect(sandbox.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
  });

  it("accepts only JSON requests on the public chat endpoint", async () => {
    const response = await request(createOriginApp())
      .post("/api/chat")
      .type("text")
      .send("plain text");

    expect(response.status).toBe(415);
    expect(response.body.code).toBe("UNSUPPORTED_MEDIA_TYPE");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks cross-origin chat submission before parsing or provider execution", async () => {
    const response = await request(createOriginApp())
      .post("/api/chat")
      .set("Origin", "https://attacker.example")
      .send({ messages: [{ role: "user", content: "送信しないでください" }] });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks cross-origin research queries before any provider execution", async () => {
    const response = await request(createOriginApp())
      .post("/api/research/v1.1/query")
      .set("Origin", "https://attacker.example")
      .send({ query: "東京の天気を調べてください" });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks cross-origin artifact generation before any rendering work", async () => {
    const response = await request(createOriginApp())
      .post("/api/artifacts/v1.2/generate")
      .set("Origin", "https://attacker.example")
      .send({ type: "markdown", title: "t", content: "c" });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects non-JSON artifact generation like other consuming routes", async () => {
    const response = await request(createOriginApp())
      .post("/api/artifacts/v1.2/generate")
      .set("Content-Type", "text/plain")
      .send("type=markdown");

    expect(response.status).toBe(415);
    expect(response.body.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("keeps same-origin artifact generation working", async () => {
    const app = createOriginApp();
    const generated = await request(app)
      .post("/api/artifacts/v1.2/generate")
      .send({ type: "markdown", title: "t", content: "c" });
    expect(generated.status).toBe(200);
    expect(generated.headers["x-origin-artifact-verified"]).toBe("true");

  });

  it("blocks cross-origin agent v3 plan requests before capability issuance", async () => {
    const response = await request(createOriginApp())
      .post("/api/agent/v3/plan")
      .set("Origin", "https://attacker.example")
      .send({ goal: "Create a sales report." });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects non-JSON agent v3 requests like other consuming routes", async () => {
    const response = await request(createOriginApp())
      .post("/api/agent/v3/plan")
      .set("Content-Type", "text/plain")
      .send("goal=report");

    expect(response.status).toBe(415);
    expect(response.body.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("keeps no-Origin agent v3 requests reaching the handler unchanged", async () => {
    const response = await request(createOriginApp())
      .post("/api/agent/v3/plan")
      .send({ goal: "Create a sales report." });

    // No capability secret is configured in this suite, so reaching the
    // handler is the fail-closed 503, exactly as before the Origin gate.
    expect(response.status).toBe(503);
    expect(response.body.code).toBe("AGENT_APPROVAL_NOT_CONFIGURED");
  });

  it("rate limits repeated legacy agent requests before the approval handler", async () => {
    const app = createOriginApp();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await request(app).post("/api/agent/approval").send({});
      expect(response.status).toBe(503);
      expect(response.body.code).toBe("AGENT_APPROVAL_NOT_CONFIGURED");
    }

    const limited = await request(app).post("/api/agent/approval").send({});
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("CHAT_RATE_LIMITED");
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns a sanitized error for malformed JSON", async () => {
    const response = await request(createOriginApp())
      .post("/api/chat")
      .set("Content-Type", "application/json")
      .send('{"messages":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: "INVALID_JSON_BODY",
      message: "JSONリクエストの形式が正しくありません。",
      retryable: false,
      requestId: expect.stringMatching(/^origin-/),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects request bodies larger than the public API limit", async () => {
    const response = await request(createOriginApp())
      .post("/api/chat")
      .send({
        messages: [{ role: "user", content: "x".repeat(70_000) }],
      });

    expect(response.status).toBe(413);
    expect(response.body.code).toBe("REQUEST_BODY_TOO_LARGE");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("shares the builder burst limit across publish and delete before authentication", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const app = createOriginApp({
        ORIGIN_AGENT_APPROVAL_SECRET: "x".repeat(40),
        POSTGRES_URL: "postgresql://unused:unused@127.0.0.1:1/unused",
      });
      const publicationPath = `/api/builder/v1.3.1/publications/site-${"a".repeat(22)}`;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const response = attempt % 2 === 0
          ? await request(app).post("/api/builder/v1.3.1/publish").send({})
          : await request(app).delete(publicationPath);
        expect(response.status).toBe(401);
      }
      for (const response of [
        await request(app).delete(publicationPath),
        await request(app).post("/api/builder/v1.3.1/publish").send({}),
      ]) {
        expect(response.status).toBe(429);
        expect(response.headers["retry-after"]).toBeDefined();
      }
      expect((await request(app).get("/api/builder/v1.3.1/status")).status).toBe(200);
      clock.mockReturnValue(1_800_000_001_000);
      expect((await request(app).delete(publicationPath)).status).toBe(401);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it("rate limits repeated raster status reads without any provider or billing API fan-out", async () => {
    const app = createOriginApp({
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      CLOUDFLARE_API_TOKEN: "synthetic-test-token-that-is-never-used",
    });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await request(app).get("/api/creative/v1.5/raster/status");
      expect(response.status).toBe(503);
      expect(response.body.reason).toBe("STATUS_NOT_LIVE_VERIFIED");
    }
    const limited = await request(app).get("/api/creative/v1.5/raster/status");
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rate limits repeated chat requests before provider execution", async () => {
    const app = createOriginApp();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await request(app).post("/api/chat").send({
        messages: [{ role: "user", content: `安全な確認 ${attempt}` }],
      });
      expect(response.status).toBe(503);
    }

    const limited = await request(app).post("/api/chat").send({
      messages: [{ role: "user", content: "上限確認" }],
    });

    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("CHAT_RATE_LIMITED");
    expect(limited.body.requestId).toMatch(/^origin-/);
    expect(limited.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(limited.body.retryAfterMs).toBeGreaterThanOrEqual(1000);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rate limits repeated agent v3 approval requests before the approval handler", async () => {
    const secret = "x".repeat(40);
    const app = createOriginApp({ ORIGIN_AGENT_APPROVAL_SECRET: secret });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await request(app).post("/api/agent/v3/approval")
        .set("Authorization", `Bearer ${secret}`)
        .send({ runId: "run-rate-limit-check", planToken: "not-a-real-plan-token" });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe("INVALID_TOOL");
    }

    const limited = await request(app).post("/api/agent/v3/approval")
      .set("Authorization", `Bearer ${secret}`)
      .send({ runId: "run-rate-limit-check", planToken: "not-a-real-plan-token" });

    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("CHAT_RATE_LIMITED");
    expect(limited.body.requestId).toMatch(/^origin-/);
    expect(limited.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(limited.body.retryAfterMs).toBeGreaterThanOrEqual(1000);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("lets a normal agent v3 plan and approval attempt reach the handlers", async () => {
    const secret = "x".repeat(40);
    const app = createOriginApp({ ORIGIN_AGENT_APPROVAL_SECRET: secret });
    const plan = await request(app).post("/api/agent/v3/plan").send({ goal: "Create a sales report." });
    expect(plan.status).toBe(201);

    const approval = await request(app).post("/api/agent/v3/approval")
      .set("Authorization", `Bearer ${secret}`)
      .send({ runId: plan.body.runId, planToken: plan.body.planToken, toolName: plan.body.selectedTool, params: plan.body.params });
    // This app has no database configured, so the approval handler itself
    // reports the replay-protection store as unavailable. The point is that
    // the request passed the rate limiter and reached the handler (no 429).
    expect(approval.status).toBe(503);
    expect(approval.body.code).toBe("AGENT_REPLAY_PROTECTION_UNAVAILABLE");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

});

describe("createOriginApp Orin panel AI news outlet (expansion design §8.4)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns RSS headlines for the fixed server-side query only", async () => {
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<item><title>生成AIの新モデルを発表 - ITmedia</title><link>https://news.google.com/rss/articles/AAA</link><pubDate>Wed, 25 Nov 2026 03:30:00 GMT</pubDate><source url="https://www.itmedia.co.jp">ITmedia</source></item>
<item><title>AI regulation &amp; policy update - Reuters</title><link>https://news.google.com/rss/articles/BBB</link><pubDate>Wed, 25 Nov 2026 01:00:00 GMT</pubDate><source url="https://www.reuters.com">Reuters</source></item>
</channel></rss>`;
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => new Response(rssXml, { status: 200, headers: { "Content-Type": "application/rss+xml" } }));
    vi.stubGlobal("fetch", fetchSpy);

    const response = await request(createOriginApp({})).get("/api/orin/ai-news");
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    // Q7-03: the stubbed fetch returns no signature page, so the
    // RSS redirector links cannot be resolved and ship as
    // url: null (the page renders those headlines without a
    // link). No date ships either: the displayed date comes from
    // the article itself, never from the RSS index time
    // (re-audit 2026-12-12).
    expect(response.body.items).toEqual([
      { title: "生成AIの新モデルを発表", url: null, source: "ITmedia", category: "new-version" as const, urlReason: "unresolved", dateReason: "no-url" },
      { title: "AI regulation & policy update", url: null, source: "Reuters", category: "other" as const, urlReason: "unresolved", dateReason: "no-url" },
    ]);
    // The outbound calls are the RSS feed with the fixed topic
    // query (the primary route since 2026-11-27) plus resolution
    // attempts (one retry each) against the feed's own article
    // URLs — nothing about a user is ever part of them.
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    const calledUrl = String(fetchSpy.mock.calls[0][0]);
    expect(calledUrl).toContain("news.google.com/rss");
    expect(decodeURIComponent(calledUrl)).toContain("新バージョン");
    expect(String(fetchSpy.mock.calls[1][0])).toBe("https://news.google.com/rss/articles/AAA");
    expect(String(fetchSpy.mock.calls[2][0])).toBe("https://news.google.com/rss/articles/BBB");
  });

  it("falls back to GDELT headlines when the RSS route fails", async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("news.google.com/rss")) {
        return new Response("server error", { status: 500 });
      }
      return new Response(JSON.stringify({
        articles: [
          { url: "https://example.com/ai-news-1", title: "AIの新しい発表", domain: "example.com", seendate: "20251125T030000Z" },
          { url: "https://example.org/ai-news-2", title: "Another AI headline", domain: "example.org", seendate: "20251125T020000Z" },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const response = await request(createOriginApp({})).get("/api/orin/ai-news");
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    // GDELT seendate is not displayed either; the stubbed article
    // fetch returns no date metadata, so no date ships.
    expect(response.body.items).toEqual([
      { title: "AIの新しい発表", url: "https://example.com/ai-news-1", source: "example.com", category: "other" as const, urlReason: "resolved", dateReason: "no-metadata" },
      { title: "Another AI headline", url: "https://example.org/ai-news-2", source: "example.org", category: "other" as const, urlReason: "resolved", dateReason: "no-metadata" },
    ]);
    // RSS failure + GDELT + one reachability check per article.
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(String(fetchSpy.mock.calls[1][0])).toContain("api.gdeltproject.org");
  });

  it("fails closed (502, ok:false) when no headline source can be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const response = await request(createOriginApp({})).get("/api/orin/ai-news");
    expect(response.status).toBe(502);
    expect(response.body.ok).toBe(false);
  });

  it("keeps the failure reason in the 502 body so the cause stays diagnosable", async () => {
    // The old handler swallowed every failure into the same generic
    // body, which is why the production failure could not be told
    // apart (timeout vs rate limit vs network). The reason code now
    // travels with the response (and is logged server-side). Since
    // the 2026-11-27 order reversal the reported reason is the
    // primary (RSS) route's.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const response = await request(createOriginApp({})).get("/api/orin/ai-news");
    expect(response.status).toBe(502);
    expect(response.body).toMatchObject({ ok: false, code: "AI_NEWS_UNAVAILABLE", reason: "rss-network" });
  });

  it("blocks cross-site voice transcription before the 2mb body parser (403, not 413)", async () => {
    const response = await request(createOriginApp({}))
      .post("/api/voice/transcribe")
      .set("Content-Type", "audio/webm")
      .set("Sec-Fetch-Site", "cross-site")
      .send(Buffer.alloc(2 * 1024 * 1024 + 1));
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
  });

  // 外部8.42/10是正（全ルート到達可能性の証明）: 越境ブラウザ発
  // POSTは、消費系プレフィックス・legacy agent・MCP管理のいずれでも
  // ハンドラ到達前に403。認証入口は既定OFFの503が先（不変）。
  // healthは公開情報のため従来どおり200を固定する。
  it("blocks cross-site POST on every consuming mount before handlers", async () => {
    const app = createOriginApp({});
    const paths = [
      "/api/chat",
      "/api/research/v1.1/query",
      "/api/artifacts/v1.2/generate",
      "/api/builder/projects",
      "/api/coding/v1.4/jobs",
      "/api/creative/v1.5/raster",
      "/api/creative/v1.6/world-class",
      "/api/generate-image",
      "/api/agent/v3/plan",
      "/api/agent/approval",
    ];
    for (const path of paths) {
      const response = await request(app).post(path)
        .set("Origin", "https://evil.example")
        .set("Sec-Fetch-Site", "cross-site")
        .set("Sec-Fetch-Mode", "cors")
        .set("Sec-Fetch-Dest", "empty")
        .send({});
      expect(response.status, path).toBe(403);
      expect(response.body.code, path).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    }
    const mcp = await request(app).post("/api/mcp/connections")
      .set("Origin", "https://evil.example")
      .set("Sec-Fetch-Site", "cross-site")
      .send({});
    // MCP未構成時は503で fail closed（構成時はmutation判定で403。
    // 構成時の越境遮断は mcpManagementRouter.test が固定）。
    expect(mcp.status).toBe(503);
    expect(mcp.body.code).toBe("MCP_NOT_CONFIGURED");
    const login = await request(app).post("/api/owner/session/login")
      .set("Origin", "https://evil.example")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ passphrase: "x" });
    expect(login.status).toBe(503);
    expect(login.body.code).toBe("OWNER_AUTH_DISABLED");
    const news = await request(app).get("/api/orin/ai-news")
      .set("Sec-Fetch-Site", "cross-site")
      .set("Sec-Fetch-Mode", "no-cors")
      .set("Sec-Fetch-Dest", "image");
    expect(news.status).toBe(403);
    expect(news.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    const health = await request(app).get("/api/health")
      .set("Sec-Fetch-Site", "cross-site");
    expect(health.status).toBe(200);
  });

  it("reports the primary route's upstream HTTP status in the 502 body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("server error", { status: 500 })));
    const response = await request(createOriginApp({})).get("/api/orin/ai-news");
    expect(response.status).toBe(502);
    expect(response.body).toMatchObject({ ok: false, code: "AI_NEWS_UNAVAILABLE", reason: "rss-http", upstreamStatus: 500 });
  });
});

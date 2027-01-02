import express, { type ErrorRequestHandler, type Express, type Router } from "express";
import { rateLimit } from "express-rate-limit";
import { originChatBoundaryGuard } from "../legacy/originChatBoundaryGuard.js";
import { createOriginChatRouter } from "../legacy/originChatRouter.js";
import { createOriginStreamingChatRouter } from "../legacy/originStreamingChatRouter.js";
import { createOriginResearchRouter } from "../legacy/originResearchRouter.js";
import { executeOriginSynthesisWithFailover } from "../legacy/originProviderFailover.js";
import { createOriginLegacyProviderBoundaryRouter } from "../legacy/originLegacyProviderBoundaryGuard.js";
import { resolveOriginCodeTaskRoutingMode } from "../legacy/originChatResponsePolicy.js";
import { applyOriginSecurityHeaders, createOriginChatRateLimiter, createOriginRequestId, requireSafeOriginChatRequest, requireSafeOriginCsrfAllMethods } from "./originSecurity.js";
import { createAgentOrchestratorRouter } from "../agent/agentOrchestrator.js";
import { createAgentOrchestratorV3Router } from "../agent/agentOrchestratorV3.js";
import { createAgentInteropV1Router } from "../agent/agentInteropV1.js";
import { createAgentRunConsumptionStoreFromEnv } from "../agent/supabaseRunConsumptionStore.js";
import { createAgentRunStoreFromEnv } from "../agent/supabaseAgentRunStore.js";
import { createAgentAttachmentStoreFromEnv } from "../agent/supabaseAgentAttachmentStore.js";
import { createAgentRunWriteLockStoreFromEnv } from "../agent/supabaseAgentRunWriteLockStore.js";
import { createCodingDatabaseStoresFromEnvV14 } from "../agent/codingDatabaseStoresV14.js";
import { createAgentCodingDelegationV14 } from "../agent/agentCodingDelegationV14.js";
import { createCodingJobV14Router } from "../agent/codingJobRouterV14.js";
import { createCodingJobSmokeV14Router } from "../agent/codingJobSmokeRouterV14.js";
import { dispatchCodingJobV14 } from "../agent/codingJobDispatchV14.js";
import { createGroundedResearchV11Router } from "../research/groundedResearchV11Router.js";
import { createArtifactV12Router } from "../artifacts/artifactV12Router.js";
import { createWebAppBuilderV13Router } from "../builder/webAppBuilderV13Router.js";
import { createWebPublicationStoreFromEnv } from "../builder/webPublicationStoreV131.js";
import { createWebPublicationV131Router } from "../builder/webPublicationV131Router.js";
import { createVisualArtifactV15Router } from "../creative/visualArtifactV15Router.js";
import { createRasterImageV15Router } from "../creative/rasterImageV15Router.js";
import { createWorldClassImageV16Router } from "../creative/worldClassImageV16Router.js";
import { createImageGatewayEvalPreflightRouter } from "../creative/imageGatewayEvalPreflightRouter.js";
import { createMcpManagementMutationGuard, createMcpManagementRouter, type McpManagementDependencies } from "../mcp/mcpManagementRouter.js";
import { createOriginVoiceTranscribeRouter, requireSafeOriginVoiceTranscribe } from "../voice/originVoiceTranscribeRouter.js";
import { voiceOutputEnabled } from "../voice/voiceOutputSwitch.js";
import { isOriginVoiceTranscribeEnabled } from "../voice/cloudflareVoiceTranscription.js";
import { createOwnerSessionRouter } from "./ownerSessionRouter.js";
import { OWNER_SENSITIVE_PATHS, createOwnerSensitiveGate, ownerSensitiveGateEnabled } from "./ownerSensitiveGate.js";
import { InMemoryOwnerSessionStore, createOwnerSessionStoreFromEnv, type OwnerSessionSharedStore } from "./ownerSessionSharedStore.js";
import { createOrinAiNewsService, OrinAiNewsUnavailableError, type OrinAiNewsFailure } from "./orinAiNews.js";
import { createGateFetch, type GateFetch } from "./gate/gateFetch.js";

const FULL_GIT_SHA = /^[0-9a-f]{40}$/i;
export function resolveOriginReleaseSha(env: NodeJS.ProcessEnv = process.env): string { const candidate = env.VERCEL_GIT_COMMIT_SHA ?? env.ORIGIN_RELEASE_SHA; return candidate && FULL_GIT_SHA.test(candidate) ? candidate.toLowerCase() : "unknown"; }

export function createOriginApp(
  env: NodeJS.ProcessEnv = process.env,
  integrations: { mcp?: McpManagementDependencies; mcpSession?: Router; mcpAgent?: Router; ownerSessionStore?: OwnerSessionSharedStore; gateFetch?: GateFetch } = {},
): Express {
  // Gate shadow wiring (default OFF, shadow only): constructed once at the
  // composition root. OFF returns the real fetch itself, so every route
  // below behaves exactly as before. Shadow never blocks a request.
  const gateFetch = integrations.gateFetch ?? createGateFetch(env);
  const app = express();
  app.disable("x-powered-by");
  if (env.NODE_ENV === "production") app.set("trust proxy", 1);
  app.use(applyOriginSecurityHeaders(env));
  // 配線第1スライス（既定OFF）: ON時のみ変更系全メソッドへOrigin検証。
  app.use("/api", requireSafeOriginCsrfAllMethods(env));
  app.use("/api/chat", requireSafeOriginChatRequest(env), createOriginChatRateLimiter());
  // The research route consumes the same external search quota as chat, so it
  // gets the same Origin gate as every other provider-consuming route
  // (security audit 2026-11-08: it was the only one without it).
  app.use("/api/research/v1.1", requireSafeOriginChatRequest(env), createOriginChatRateLimiter());
  // Artifact generation is CPU-consuming (pdf/docx/xlsx/pptx rendering),
  // so it gets the same same-Origin JSON gate as every other consuming
  // route; it was the only consuming mount with the rate limiter alone
  // (security improvement 2026-12-26). GET status is unaffected (the
  // gate only applies to POST), and same-origin/no-Origin JSON callers
  // keep working exactly as before.
  app.use("/api/artifacts/v1.2", requireSafeOriginChatRequest(env), createOriginChatRateLimiter());
  app.use("/api/builder", requireSafeOriginChatRequest(env), createOriginChatRateLimiter(Date.now, ["POST", "DELETE"]));
  app.use("/api/coding/v1.4", requireSafeOriginChatRequest(env), createOriginChatRateLimiter(Date.now, ["POST", "DELETE"]));
  app.use("/api/creative/v1.5", requireSafeOriginChatRequest(env), createOriginChatRateLimiter(Date.now, ["GET", "POST"]));
  app.use("/api/creative/v1.6", requireSafeOriginChatRequest(env), createOriginChatRateLimiter(Date.now, ["POST"]));
  app.use("/api/generate-image", requireSafeOriginChatRequest(env), createOriginChatRateLimiter(Date.now, ["POST"]));
  // Agent v3 POSTs are provider/tool-consuming (plan capability issuance,
  // execute, run advance) and were the only consuming POST surface without
  // the shared same-Origin JSON gate: the legacy /api/agent router and the
  // MCP chat router carry it internally, interop is token-authenticated
  // cross-origin by design, and voice enforces the same rule itself
  // (security improvement 2026-12-26, next slice after artifacts).
  // Same-origin browser calls and no-Origin operator calls pass unchanged;
  // the v3 router keeps its own rate limiters, so none is added here.
  app.use("/api/agent/v3", requireSafeOriginChatRequest(env));
  // Voice transcription takes a raw audio body, not JSON, so the JSON-only
  // Origin gate cannot front it; the router enforces the same same-origin
  // rule itself. It still gets the shared chat rate limiter, and its raw
  // body parser (2 MB cap) is isolated from the 64kb JSON boundary below,
  // in the same style as the reference-image edit mounts.
  app.use("/api/voice", createOriginChatRateLimiter(Date.now, ["POST"]));
  // M-04 (PR #1980 rebase): Origin/Fetch-Metadata guard before 2MB body parsing.
  app.use("/api/voice/transcribe", requireSafeOriginVoiceTranscribe(env));
  app.use("/api/voice/transcribe", express.raw({ limit: "2mb", type: ["audio/*", "application/octet-stream"] }));
  const voiceBodyErrorHandler: ErrorRequestHandler = (error, _req, res, next) => {
    if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
      res.status(413).json({ ok: false, code: "VOICE_AUDIO_TOO_LARGE", message: "音声が大きすぎます。60秒以内で録音してください。", retryable: false, freeOnly: true, paidFallbackUsed: false, secretDelivery: "server-only" });
      return;
    }
    next(error);
  };
  app.use("/api/voice/transcribe", voiceBodyErrorHandler);
  // /api/agent/v3 is rate limited inside createAgentOrchestratorV3Router
  // itself, so the limiter sits in the same file as the route definitions.
  // Reference-image edits are explicitly isolated from the normal 64kb JSON boundary.
  // The router applies stricter decoded-image count/size/dimension checks before provider execution.
  app.use("/api/creative/v1.5/raster/edit", express.json({ limit: "3mb", strict: true, type: ["application/json", "application/*+json"] }));
  app.use("/api/creative/v1.6/world-class/edit", express.json({ limit: "3mb", strict: true, type: ["application/json", "application/*+json"] }));
  // Agent attachment uploads carry extracted file text (up to 200k
  // characters per file, several files per request in stage 2's base64
  // form), so the attachment-set routes get an 8mb JSON boundary in the
  // same isolated style as the reference-image edits above. The global
  // 64kb boundary below is unchanged for every other route; the router
  // applies the stricter per-file and per-set checks itself.
  app.use("/api/agent/v3/attachment-sets", express.json({ limit: "8mb", strict: true, type: ["application/json", "application/*+json"] }));
  // M-01: MCP管理mutationはbody解析より前にヘッダ判定で早期拒否する
  // （越境要求にJSON解析・認証照会をさせない。判定はルーター内でも再実行）。
  app.use(createMcpManagementMutationGuard(integrations.mcp));
  app.use(express.json({ limit: "64kb", strict: true, type: ["application/json", "application/*+json"] }));

  const invalidJsonHandler: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof SyntaxError && "body" in error) { res.status(400).json({ code: "INVALID_JSON_BODY", message: "JSONリクエストの形式が正しくありません。", retryable: false, requestId: createOriginRequestId() }); return; }
    if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") { res.status(413).json({ code: "REQUEST_BODY_TOO_LARGE", message: "リクエストの容量が上限を超えています。", retryable: false, requestId: createOriginRequestId() }); return; }
    next(error);
  };
  app.use(invalidJsonHandler);


  const agentRunConsumptionStore = createAgentRunConsumptionStoreFromEnv(env);
  const agentRunStore = createAgentRunStoreFromEnv(env);
  const agentAttachmentStore = createAgentAttachmentStoreFromEnv(env);
  const agentWriteLockStore = createAgentRunWriteLockStoreFromEnv(env);
  const webPublicationStore = createWebPublicationStoreFromEnv(env);
  const codingStores = createCodingDatabaseStoresFromEnvV14(env);
  // The voice router is mounted before the agent routers on purpose: the
  // legacy agent router applies the JSON-only Origin gate router-wide, so
  // any router mounted after it would never see a raw-audio POST (it is
  // rejected 415 first). The voice route is a single exact path and the
  // router enforces the same-origin rule itself.
  // 本物認証の影配線（既定OFF）。ログインAPIとS3/S4重要APIゲートで
  // 同一の共有ストア実体を使い、失効判定を食い違わせない。
  // ゲートは ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE='true' のときだけ
  // browser-approval／interop session発行口へ認可を課し、それ以外は不介入。
  const ownerSessionStore = integrations.ownerSessionStore
    ?? createOwnerSessionStoreFromEnv(env) ?? new InMemoryOwnerSessionStore();
  app.use(createOwnerSessionRouter(env, ownerSessionStore));
  const ownerSensitiveRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method !== "POST"
      || !OWNER_SENSITIVE_PATHS.includes(req.path)
      || !ownerSensitiveGateEnabled(env),
    handler: (_req, res) => {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED", authenticated: false });
    },
  });
  app.use(ownerSensitiveRateLimitGuard, createOwnerSensitiveGate(env, ownerSessionStore));
  app.use(createOriginVoiceTranscribeRouter(env, { fetchImpl: gateFetch("voice") as typeof fetch }));
  // The code delegation is one shared instance for the v3 router and
  // the interop router, so an interop run's code steps delegate through
  // the same port as a v3 run's.
  // Single-egress B2: GitHub dispatch is bound to gateFetch('github-dispatch')
  // here at the composition root; routers/delegation receive it as a
  // required dependency and have no default sender. Gate OFF returns the
  // real fetch itself, so behaviour is unchanged.
  const dispatchCodingJob = (jobId: string, dispatchEnv: NodeJS.ProcessEnv) =>
    dispatchCodingJobV14(jobId, dispatchEnv, gateFetch("github-dispatch") as typeof fetch);
  const agentCodeDelegation = createAgentCodingDelegationV14({ env, jobStore: codingStores.jobStore, dispatch: dispatchCodingJob });
  // Single-egress B3: search/ai-news senders are bound here at the
  // composition root. Gate OFF returns the real fetch itself, so
  // behaviour is unchanged; downstream modules have no default
  // sender and fail closed when un-injected.
  const searchFetchImpl = gateFetch("search") as never;
  app.use(createAgentOrchestratorV3Router(env, agentRunConsumptionStore, {
    codeDelegation: agentCodeDelegation,
    runStore: agentRunStore,
    writeLockStore: agentWriteLockStore,
    attachmentStore: agentAttachmentStore,
    searchFetchImpl,
  }));
  // ORIGIN×SOLA interop (design §7.3): mounted before the legacy agent
  // router for the same reason as the voice router — the legacy router's
  // router-wide origin gate would otherwise reject SOLA's cross-origin
  // calls before the interop token check could run. The interop router
  // gets the same advancement stores as the v3 router (run-progress
  // fix, 2026-12-07): the interop status read advances a queued or
  // running run, and without these stores nothing would ever drive it.
  app.use(createAgentInteropV1Router(env, {
    runStore: agentRunStore,
    consumptionStore: agentRunConsumptionStore,
    writeLockStore: agentWriteLockStore,
    attachmentStore: agentAttachmentStore,
    codeDelegation: agentCodeDelegation,
    searchFetchImpl,
  }));
  app.use(createAgentOrchestratorRouter({ searchFetchImpl }));
  app.use(createOriginLegacyProviderBoundaryRouter());
  app.get(["/health", "/api/health"], (_req, res) => res.status(200).json({
    status: "ok",
    service: "acos-2",
    releaseSha: resolveOriginReleaseSha(env),
    // Voice output (VC-1): the read-aloud surface renders only when
    // this reads true — the same fail-closed status shape as the
    // agent status' attachmentsEnabled (F3).
    voiceOutputEnabled: voiceOutputEnabled(env),
    // Voice input: the composer microphone renders only when this
    // reads true. Publishing the switch here lets the client probe
    // availability with this GET instead of an empty-body POST to
    // /api/voice/transcribe at every startup (external reinspection
    // round 3: the empty POST surfaced as a recurring HTTP 400).
    voiceTranscribeEnabled: isOriginVoiceTranscribeEnabled(env),
    // CB-1 observability: the resolved code-task routing mode, so
    // an observation window can confirm from outside that the
    // switch value reached this instance exactly (anything other
    // than the exact "shadow" / "enforce" resolves to "off").
    codeTaskRoutingMode: resolveOriginCodeTaskRoutingMode(env),
    freeOnly: true,
    paidFallbackEnabled: false,
    secretDelivery: "server-only",
    costUsd: 0,
  }));
  // Orin panel "AIの最新情報" headline layer (expansion design
  // ORIN_PANEL_EXPANSION_DESIGN_2026-11-25 §8.4): a thin read-only
  // outlet that asks GDELT (free, no key, already adopted by the
  // research route) for the latest AI headlines. The query is a
  // fixed server-side string — nothing about the user (conversation,
  // requests, identity) is ever sent — and the response carries
  // only {title, url, source, publishedAt}. Nothing is stored on
  // either side; the client keeps the result in memory only. No
  // generation quota is consumed. On failure the panel collapses
  // just this layer and keeps showing the weekly digest.
  //
  // The fetch goes through the ai-news service (orinAiNews.ts),
  // which exists because the direct call failed every time in
  // production: the search layer's 5-second default timeout is far
  // below GDELT's real response time from shared egress IPs, its
  // per-IP rate limit (one request per 5 seconds) answers 429
  // under that same sharing, and the old handler swallowed every
  // failure without a trace. The service uses a longer timeout,
  // one rate-limit-aware retry, an in-memory-only cache with
  // request coalescing, and reports the failure reason so it is
  // logged here (bounded fields only, the same discipline as the
  // function-init failure log in api/index.ts) and returned to the
  // client in the 502 body. The keyless public RSS feed (fixed
  // query) is the primary route and GDELT is the fallback: every
  // successful production response was already coming from RSS,
  // while GDELT's per-IP rate limit stays saturated by other
  // tenants on shared egress IPs, so leading with GDELT only made
  // each fresh fetch wait for its failure first (order reversed
  // 2026-11-27, see orinAiNews.ts).
  const aiNewsService = createOrinAiNewsService({
    fetchImpl: gateFetch("ai-news") as never,
    onFailure: (failure) => {
      console.error("[origin-ai-news] headline fetch failed", failure);
    },
  });
  // 外部8.42/10是正（全ルート到達可能性）: 上流RSS取得を消費する
  // GETのため、越境ブラウザ発（img/navigation）は共通ガードで403。
  // ヘッダ無し・same-origin fetchは従来どおり。
  app.get("/api/orin/ai-news", requireSafeOriginChatRequest(env), async (_req, res) => {
    try {
      const result = await aiNewsService.getHeadlines();
      res.status(200).json({
        ok: true,
        fetchedAt: result.fetchedAt,
        items: result.items,
        ...(result.stale ? { stale: true } : {}),
        freeOnly: true,
        costUsd: 0,
      });
    } catch (error) {
      const failure: OrinAiNewsFailure = error instanceof OrinAiNewsUnavailableError ? error.failure : { code: "unknown" };
      res.status(502).json({
        ok: false,
        code: "AI_NEWS_UNAVAILABLE",
        reason: failure.code,
        ...(failure.status ? { upstreamStatus: failure.status } : {}),
        freeOnly: true,
        costUsd: 0,
      });
    }
  });
  if (integrations.mcpSession) app.use(integrations.mcpSession);
  if (integrations.mcpAgent) app.use(integrations.mcpAgent);
  app.use(createMcpManagementRouter(integrations.mcp));
  app.use(createGroundedResearchV11Router({ env, searchGrounding: { fetchImpl: searchFetchImpl } }));
  app.use(createArtifactV12Router());
  app.use(createWebAppBuilderV13Router());
  app.use(createWebPublicationV131Router(env, webPublicationStore));
  app.use(createCodingJobSmokeV14Router(env, {
    internalFetch: gateFetch("github-dispatch") as typeof fetch,
    oidcFetch: gateFetch("oidc-jwks") as typeof fetch,
  }));
  app.use(createCodingJobV14Router(env, codingStores.jobStore, dispatchCodingJob, codingStores.resultStore));
  app.use(createVisualArtifactV15Router(env));
  app.use(createRasterImageV15Router(env, gateFetch("image") as typeof fetch));
  app.use(createWorldClassImageV16Router(env));
  app.use(createImageGatewayEvalPreflightRouter(env, gateFetch("image") as typeof fetch));
  // The research router gets the same verified zero-cost failover executor as
  // the chat router so freshness queries it intercepts are answered with the
  // citation-validated synthesis instead of a raw extractive dump; synthesis
  // failure degrades safely back to that extractive report inside the router.
  app.use(createOriginResearchRouter({ env, searchGrounding: { fetchImpl: searchFetchImpl }, researchSynthesis: (request) => executeOriginSynthesisWithFailover(request, env) }));
  // Browser clients request text/event-stream. Handle provider-eligible requests here
  // so deltas come directly from OpenRouter's upstream SSE stream. The legacy router
  // remains the fail-closed JSON/local-answer path and is never used to fake provider
  // streaming for eligible requests.
  app.use(createOriginStreamingChatRouter({ env, searchGrounding: { fetchImpl: searchFetchImpl } }));
  app.use(createOriginChatRouter({ env, searchGrounding: { fetchImpl: searchFetchImpl } }));
  app.all("/api/chat", originChatBoundaryGuard);
  app.all(["/api", "/api/{*splat}"], (_req, res) => res.status(404).json({ code: "ORIGIN_API_ROUTE_NOT_FOUND", message: "指定されたAPIは利用できません。", retryable: false, requestId: createOriginRequestId() }));
  return app;
}
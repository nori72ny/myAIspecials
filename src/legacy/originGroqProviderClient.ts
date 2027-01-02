import {
  ORIGIN_GROQ_FREE_PROVIDER_ID,
  type OriginExecutionPlan,
} from "../lib/orchestration/OriginExecutionPolicy.js";
import {
  isOriginGroqFreeModelId,
  ORIGIN_GROQ_FREE_MODEL_ID,
  ORIGIN_GROQ_FREE_ROTATION_MODEL_ID,
  ORIGIN_GROQ_QWEN_MODEL_ID,
  selectCurrentOriginGroqFreeModelById,
  type OriginGroqFreeModelEvidence,
  type OriginGroqFreeModelId,
} from "../lib/orchestration/OriginGroqFreeModelCatalog.js";
import { sanitizePreEgress } from "../services/securitySanitizer.js";
import {
  ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS,
  originRequestCompletionBudget,
  OriginProviderError,
  safeOriginFinishReason,
  safeOriginUpstreamErrorCode,
  type OriginChatMessage,
  type OriginFetch,
  type OriginProviderDiagnostic,
  type OriginProviderExecutionRequest,
  type OriginProviderExecutionResult,
  type OriginProviderModelAttemptEvidence,
  type OriginRateLimitSnapshot,
} from "./originProviderClient.js";
import {
  parseOriginRateLimitHeaders,
  recordOriginRateLimitObservation,
} from "./originProviderCapacityLedger.js";
import {
  evaluateOriginProviderPacing,
  isOriginGroqPacingAllocationEnabled,
  recordOriginProviderPacingSend,
  ORIGIN_PROVIDER_PACING_MAX_WAIT_MS,
} from "./originProviderPacing.js";
import type { OriginProviderStreamHandlers } from "./originProviderStreamClient.js";

/**
 * Groq route (free-provider failover Phase 3, third route).
 *
 * This executor is only reachable through originProviderFailover, after the OpenRouter
 * primary and the Cloudflare Workers AI route are both unavailable, and only while
 * GROQ_API_KEY is configured: without the key the route does not exist at all (the
 * dispatcher never attempts it and records no attempt for it), which is the current
 * production state. The route was verified live in the owner's Groq Console on
 * 2026-11-08 before implementation: the free account (organization "Personal", no
 * payment method registered) has ZDR enabled globally in Settings / Data Controls
 * (Global ZDR "Enabled", overriding API-specific settings; Inference APIs ZDR also
 * "Enabled"), and the free-plan limits for openai/gpt-oss-120b are 10 requests/minute,
 * 100 requests/day, 8,000 tokens/minute and 200,000 tokens/day from 2026-12-14 (Groq's
 * 2026-12-01 email 'GroqCloud rate limit update effective December 14'). With no card
 * on file, exceeding the free limits errors (HTTP 429) instead of charging, so the
 * route stays strictly $0 as long as it only ever sends inside those limits.
 *
 * The tokens/minute ceiling is the binding constraint, so the executor enforces it
 * before sending: the input is estimated conservatively from the exact payload it
 * would send, the completion allowance is what remains under the ceiling, and when
 * even a minimal completion no longer fits, the route is skipped before any request
 * is sent (fail closed) instead of gambling on a mid-answer rate limit. The evidence
 * catalog entry is deliberately short-lived (reviewAfter 2026-12-17, bridging the
 * 2026-12-14 limit changeover until a console re-check confirms the post-change
 * token caps) and the route fails closed when it expires, exactly like the other routes. The API key is used
 * only in the Authorization header; it never appears in results, errors, or logs.
 *
 * Route activation (2026-11-08): as first shipped, this gate made the route
 * structurally inert — the assembled standard chat instruction is about 15,700
 * characters, which the conservative estimator reads as about 7,900 tokens, leaving
 * less than the minimal completion under the 8,000 tokens/minute ceiling, so every
 * standard chat skipped before sending. The chat dispatchers now carry a compact
 * route-specific system instruction on the request (groqSystemInstruction, built by
 * originGroqRouteSystemInstruction in originChatResponsePolicy.ts), and this executor
 * sends that substitute — plus a history trimmed oldest-first to a route input
 * budget — instead of the full-size payload. Routes 1 and 2 are untouched: they
 * never read the substitute field, and requests that do not carry it (such as the
 * grounded-research synthesis) keep the previous behavior on this route exactly.
 *
 * In-route model rotation (2026-11-08): Groq measures the free-plan limits per
 * model, so openai/gpt-oss-20b is a separate quota bucket from the primary
 * openai/gpt-oss-120b. When — and only when — the primary model was actually sent
 * and failed with a rate-limit error or an upstream 5xx overload error, the
 * executor retries once on openai/gpt-oss-20b inside this same route call, under
 * a plan re-derived from that model's own current catalog evidence and with the
 * same per-model pre-send TPM gate and served-model identity check. The dispatch
 * total budget still bounds the route as a whole (the failover dispatcher's
 * bounded fetch aborts in-flight requests when the window expires), so the
 * rotation spends only the budget that remains. Preflight skips, policy or
 * routing-integrity failures, auth failures, and timeouts never rotate: their
 * outcome is surfaced exactly as before. Rotation is invisible outside the
 * route except through the result's routing evidence (requested/served model)
 * and the shared transport count, which honestly counts both sends.
 *
 * Second rotation stage (2026-11-11): when the first rotation model also
 * fails with a rotation trigger, the executor may make one final attempt on
 * qwen/qwen3.8-27b (Preview), a third per-model quota bucket documented from
 * Groq's official limits table on 2026-11-10. That stage exists only while
 * the kill switch ORIGIN_GROQ_QWEN_ROTATION_ENABLED is exactly "true" — the
 * default is OFF, because the model is a Preview that Groq may discontinue
 * on short notice and its Japanese answer quality has not been screened yet.
 * With the switch off, the route behaves exactly as the two-model rotation
 * always has. The qwen attempt is held to the same invariants as every other
 * attempt (its own current catalog evidence, its own pre-send TPM gate,
 * served-model identity) and qwen requests carry reasoning_effort "none" so
 * the dual-mode model answers in instruct mode without spending the free
 * token budgets on thinking tokens.
 */

export const ORIGIN_GROQ_API_KEY_ENV = "GROQ_API_KEY" as const;

/**
 * Kill switch for the second rotation stage (qwen/qwen3.8-27b, Preview).
 * The qwen stage exists only while this variable is exactly "true"; the
 * default is OFF, so cataloguing the model and shipping the rotation code
 * changes nothing about what the route sends until the switch is flipped
 * after the blind quality screening passes. The two Production models are
 * never affected by this switch.
 */
export const ORIGIN_GROQ_QWEN_ROTATION_ENV = "ORIGIN_GROQ_QWEN_ROTATION_ENABLED" as const;

/** True only for the exact value "true"; every other value keeps qwen off. */
export function isOriginGroqQwenRotationEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[ORIGIN_GROQ_QWEN_ROTATION_ENV] === "true";
}

/** Free-plan tokens/minute ceiling for openai/gpt-oss-120b, verified 2026-11-08. */
export const ORIGIN_GROQ_TOKENS_PER_MINUTE_LIMIT = 8_000;
/**
 * Free-plan tokens/minute ceiling for the rotation model openai/gpt-oss-20b,
 * taken from Groq's official rate-limits table (checked 2026-11-08), which lists
 * the same 8,000 tokens/minute as the primary model. The organization's own
 * effective value has not been re-verified in the console yet (see the catalog
 * evidence), so this figure only feeds the pre-send estimate: if the real
 * ceiling is lower, the request errors (HTTP 429) instead of charging and no
 * answer is produced from an unverified condition.
 */
export const ORIGIN_GROQ_ROTATION_TOKENS_PER_MINUTE_LIMIT = 8_000;
/**
 * Free-plan tokens/minute ceiling for the second rotation model
 * qwen/qwen3.8-27b, taken from Groq's official rate-limits table (checked
 * 2026-11-10), which lists the same 8,000 tokens/minute as the other two
 * models. As with the first rotation model, the organization's own effective
 * value has not been re-verified in the console yet, so this figure only
 * feeds the pre-send estimate and the $0 boundary does not depend on it.
 */
export const ORIGIN_GROQ_QWEN_TOKENS_PER_MINUTE_LIMIT = 8_000;

/** Per-model pre-send tokens/minute ceiling used by the TPM gate below. */
export function originGroqTokensPerMinuteLimit(modelId: OriginGroqFreeModelId): number {
  if (modelId === ORIGIN_GROQ_QWEN_MODEL_ID) return ORIGIN_GROQ_QWEN_TOKENS_PER_MINUTE_LIMIT;
  return modelId === ORIGIN_GROQ_FREE_ROTATION_MODEL_ID
    ? ORIGIN_GROQ_ROTATION_TOKENS_PER_MINUTE_LIMIT
    : ORIGIN_GROQ_TOKENS_PER_MINUTE_LIMIT;
}
/**
 * Route-3 payload discipline: after trimming, the estimated input (system instruction
 * plus kept history) must fit this budget, so at least 2,000 tokens of completion
 * headroom remain under the tokens/minute ceiling before the plan's own completion
 * budget is even considered. Trimming drops the oldest messages first and always
 * keeps the final message (the current user turn); when that message alone exceeds
 * the budget nothing is trimmed away and the TPM gate below decides honestly.
 */
export const ORIGIN_GROQ_ROUTE_INPUT_TOKEN_BUDGET = 6_000;
/**
 * Deck requests (DOCUMENT_WAVE2 §4 unit 3): the completion budget is
 * floored at this many tokens, guaranteed from the input-trim side via
 * ORIGIN_GROQ_DECK_INPUT_TOKEN_BUDGET below. A proposal-deck draft is
 * worthless when truncated — the skeleton cannot be assembled into a
 * file — and the gpt-oss models spend completion tokens on reasoning
 * first (deck requests are unmarked, so they carry no
 * reasoning_effort bound — see groqReasoningEffortForAttempt), so the standard
 * min(task budget, TPM − input) could leave the skeleton unfinished
 * (remeasurement S-6, 2026-11-25: finish_reason=length, no deck).
 * The floor never raises the tokens/minute ceiling: it only trims the
 * input harder and lets the completion side use headroom that is
 * actually there.
 */
export const ORIGIN_GROQ_DECK_COMPLETION_FLOOR_TOKENS = 4_096;
/** Input budget for deck requests: TPM ceiling minus the completion floor. */
export const ORIGIN_GROQ_DECK_INPUT_TOKEN_BUDGET =
  ORIGIN_GROQ_TOKENS_PER_MINUTE_LIMIT - ORIGIN_GROQ_DECK_COMPLETION_FLOOR_TOKENS;
export const ORIGIN_GROQ_MAX_REQUEST_TIMEOUT_MS = 52_000;
/** Below this completion headroom the answer would be uselessly truncated; skip instead. */
const MIN_GROQ_COMPLETION_TOKENS = 256;

const GROQ_API_BASE = "https://api.groq.com/openai/v1";

export type OriginGroqPreflightReason =
  | "not-configured"
  | "catalog-invalid"
  | "evidence-stale"
  | "token-budget-exceeded";

/**
 * The route was skipped before any inference was sent. Like the Cloudflare preflight
 * error, this is deliberately not an OriginProviderError: the dispatcher records the
 * skip and surfaces the earlier routes' error instead.
 */
export class OriginGroqPreflightError extends Error {
  constructor(public readonly reason: OriginGroqPreflightReason) {
    super(`Groq failover route skipped before execution: ${reason}`);
    this.name = "OriginGroqPreflightError";
  }
}

function validApiKey(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 20 && value.trim().length <= 4096;
}

/** The third route exists only while a plausible GROQ_API_KEY is configured. */
export function isOriginGroqRouteConfigured(env: NodeJS.ProcessEnv): boolean {
  return validApiKey(env[ORIGIN_GROQ_API_KEY_ENV]);
}

function resolveOriginGroqApiKey(env: NodeJS.ProcessEnv): string | null {
  const key = env[ORIGIN_GROQ_API_KEY_ENV];
  return validApiKey(key) ? (key as string).trim() : null;
}

/**
 * Conservative input-token estimate for the exact payload this route would send.
 * gpt-oss tokenization is roughly 4 characters per token for English and 1.3-2
 * characters per token for Japanese, so characters/2 overestimates English and tracks
 * Japanese closely; a small per-message overhead covers role wrappers. Overestimating
 * is the safe direction here: it can only skip the route earlier, never oversend.
 */
export function estimateOriginGroqInputTokens(payloadTexts: readonly string[]): number {
  let tokens = 0;
  for (const text of payloadTexts) {
    tokens += Math.ceil(text.length / 2) + 4;
  }
  return tokens;
}

/**
 * Trims conversation history for the third route only: drops the oldest messages
 * until the estimated input (system instruction plus kept messages) fits
 * ORIGIN_GROQ_ROUTE_INPUT_TOKEN_BUDGET. The final message is always kept, even when
 * it alone exceeds the budget — dropping the user's current turn would be worse than
 * an honest gate decision. Routes 1 and 2 never see the trimmed window; the caller's
 * message list is not mutated.
 */
export function trimOriginGroqRouteHistory(
  messages: readonly OriginChatMessage[],
  systemInstruction: string,
  inputBudget: number = ORIGIN_GROQ_ROUTE_INPUT_TOKEN_BUDGET,
): OriginChatMessage[] {
  let kept = [...messages];
  while (
    kept.length > 1
    && estimateOriginGroqInputTokens([systemInstruction, ...kept.map((message) => message.content)])
      > inputBudget
  ) {
    kept = kept.slice(1);
  }
  return kept;
}

function validateGroqPlan(plan: OriginExecutionPlan): void {
  if (!plan.freeOnly
    || plan.estimatedCostUsd !== 0
    || plan.providerId !== ORIGIN_GROQ_FREE_PROVIDER_ID
    || !isOriginGroqFreeModelId(plan.modelId)
    || plan.providerDataPolicy.allowProviderFallbacks !== false
    || plan.providerDataPolicy.dataCollection !== "deny"
    || plan.providerDataPolicy.requireZeroDataRetention !== true) {
    throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "0ドル・ZDR固定ポリシーに適合しない実行計画です。", 400, false);
  }
}

function planEvidenceIsCurrent(plan: OriginExecutionPlan, selected: OriginGroqFreeModelEvidence, nowMs: number): boolean {
  const planVerifiedAt = Date.parse(plan.modelEvidence?.verifiedAt ?? "");
  const planReviewAfter = Date.parse(plan.modelEvidence?.reviewAfter ?? "");
  return plan.modelEvidence?.providerId === ORIGIN_GROQ_FREE_PROVIDER_ID
    && plan.modelEvidence?.sourceUrl === selected.sourceUrl
    && Number.isFinite(planVerifiedAt)
    && Number.isFinite(planReviewAfter)
    && planVerifiedAt === Date.parse(selected.verifiedAt)
    && planReviewAfter === Date.parse(selected.reviewAfter)
    && nowMs >= planVerifiedAt
    && nowMs <= planReviewAfter;
}

export function assertOriginGroqExecutionResult(result: OriginProviderExecutionResult, expectedModelId?: OriginGroqFreeModelId): void {
  const fail = (code: "PROVIDER_COST_UNVERIFIED" | "PROVIDER_POLICY_VIOLATION" | "PROVIDER_ROUTING_UNVERIFIED" | "PROVIDER_TRANSPORT_UNVERIFIED", message: string): never => {
    throw new OriginProviderError(code, message, 502, false);
  };
  if (!result || typeof result !== "object") fail("PROVIDER_COST_UNVERIFIED", "実行結果を検証できません。");
  if (typeof result.actualCostUsd !== "number" || !Number.isFinite(result.actualCostUsd)) fail("PROVIDER_COST_UNVERIFIED", "actualCostUsd を検証できません。");
  if (result.actualCostUsd !== 0 || !Object.is(result.actualCostUsd, 0)) fail("PROVIDER_POLICY_VIOLATION", "actualCostUsd が厳密な$0ポリシーを満たしません。");
  if (typeof result.usage?.costUsd !== "number" || !Number.isFinite(result.usage.costUsd)) fail("PROVIDER_COST_UNVERIFIED", "usage.costUsd を検証できません。");
  if (result.usage.costUsd !== 0 || !Object.is(result.usage.costUsd, 0)) fail("PROVIDER_POLICY_VIOLATION", "usage.costUsd が厳密な$0ポリシーを満たしません。");
  if (!Number.isSafeInteger(result.transportRequestCount) || Number(result.transportRequestCount) < 1) {
    fail("PROVIDER_TRANSPORT_UNVERIFIED", "実際のProvider HTTP送信回数を確認できません。");
  }
  const evidence = result.routingEvidence;
  if (!evidence
    || evidence.provider !== "Groq"
    || !isOriginGroqFreeModelId(evidence.requestedModel)
    || evidence.servedModel !== evidence.requestedModel
    || (expectedModelId !== undefined && evidence.servedModel !== expectedModelId)
    || evidence.strategy !== "verified-free-failover"
    || evidence.fallbackUsed !== true
    || evidence.attempt !== 3) {
    fail("PROVIDER_ROUTING_UNVERIFIED", "許可された無料Provider/Modelの証跡を確認できません。");
  }
  if (result.providerDataPolicy.allowProviderFallbacks !== false
    || result.providerDataPolicy.dataCollection !== "deny"
    || result.providerDataPolicy.requireZeroDataRetention !== true) {
    fail("PROVIDER_POLICY_VIOLATION", "0ドル・ZDR固定ポリシーに適合しない実行結果です。");
  }
}

interface GroqChatCompletionEnvelope {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown }; prompt_tokens_details?: { cached_tokens?: unknown } };
  error?: { code?: unknown; type?: unknown; message?: unknown };
}

/**
 * Parses the provider's Retry-After response header (delta-seconds or an
 * HTTP-date) with the same semantics as the primary provider client, so a
 * rate-limit failure can carry the provider's own stated wait to the chat
 * API response. Returns undefined when the header is absent or unparsable:
 * no wait is ever invented here.
 */
const retryAfterSecondsFromHeader = (value: string | null): number | undefined => {
  if (!value) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return Math.ceil(numeric);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(1, Math.ceil((timestamp - Date.now()) / 1000)) : undefined;
};

/**
 * Capacity observation (design FREE_CAPACITY_EXPANSION_2026-11-22, D-0):
 * parses the rate-limit headers this attempt's response carried and
 * records them in the capacity ledger under the model that was actually
 * sent. Observation only — the parsed snapshot rides the result (or the
 * failure's diagnostic) so the attempt evidence can show what the
 * provider itself reported, and nothing here changes what is sent, when
 * the route rotates, or how a failure is classified.
 */
function recordGroqRateLimitObservation(
  modelId: OriginGroqFreeModelId,
  headers: Headers,
  status: number,
): OriginRateLimitSnapshot | undefined {
  const rateLimit = parseOriginRateLimitHeaders(headers);
  if (rateLimit) {
    recordOriginRateLimitObservation({
      providerId: ORIGIN_GROQ_FREE_PROVIDER_ID,
      modelId,
      snapshot: rateLimit,
      limitHit: status === 429,
    });
  }
  return rateLimit;
}

/** Attaches the observed rate-limit snapshot to a failed attempt's diagnostic, unchanged in every other field. */
function withRateLimitDiagnostic(
  error: OriginProviderError,
  rateLimit: OriginRateLimitSnapshot | undefined,
): OriginProviderError {
  if (!rateLimit) return error;
  return new OriginProviderError(error.code, error.message, error.status, error.retryable, error.retryAfterSeconds, {
    ...error.diagnostic,
    rateLimit,
  });
}

function inferenceFailure(status: number, body: GroqChatCompletionEnvelope | null, retryAfterSeconds?: number): OriginProviderError {
  const errorText = `${String(body?.error?.code ?? "")} ${String(body?.error?.message ?? "")}`.toLowerCase();
  // Keep the provider's raw error code (never the message text) so a classified
  // failure stays identifiable in diagnostics.
  const upstreamErrorCode = safeOriginUpstreamErrorCode(body?.error?.code) ?? safeOriginUpstreamErrorCode(body?.error?.type);
  const diagnostic = { upstreamStatus: status, ...(upstreamErrorCode ? { upstreamErrorCode } : {}) };
  if (status === 429 || /rate.?limit|too many requests|tokens per minute|requests per/.test(errorText)) {
    return new OriginProviderError("PROVIDER_RATE_LIMITED", "無料AIの利用上限に達しました。", 429, false, retryAfterSeconds, diagnostic);
  }
  if (status === 401 || status === 403) {
    return new OriginProviderError("PROVIDER_NOT_CONFIGURED", "Provider認証情報を確認できません。", 401, false, undefined, diagnostic);
  }
  if (status === 408 || status === 504) {
    return new OriginProviderError("PROVIDER_TIMEOUT", "無料AIがタイムアウトしました。", 504, true, undefined, diagnostic);
  }
  if (status >= 500) {
    return new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true, undefined, diagnostic);
  }
  return new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, false, undefined, diagnostic);
}

function extractUsage(body: GroqChatCompletionEnvelope): { promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens?: number } {
  const usage = body.usage;
  const promptTokens = Number.isSafeInteger(usage?.prompt_tokens) && Number(usage?.prompt_tokens) >= 0 ? Number(usage?.prompt_tokens) : 0;
  const completionTokens = Number.isSafeInteger(usage?.completion_tokens) && Number(usage?.completion_tokens) >= 0 ? Number(usage?.completion_tokens) : 0;
  const totalTokens = Number.isSafeInteger(usage?.total_tokens) && Number(usage?.total_tokens) >= 0 ? Number(usage?.total_tokens) : promptTokens + completionTokens;
  // PR-A observation: the provider's prompt-cache hit count for this
  // request. Cached input tokens are excluded from the free plan's
  // tokens/minute and tokens/day accounting, so the cache hit rate is
  // a capacity variable, not a curiosity — recorded when the provider
  // reports it, absent when it does not (never invented).
  const cachedRaw = usage?.prompt_tokens_details?.cached_tokens;
  const cachedTokens = Number.isSafeInteger(cachedRaw) && Number(cachedRaw) >= 0 ? Number(cachedRaw) : undefined;
  return { promptTokens, completionTokens, totalTokens, ...(cachedTokens !== undefined ? { cachedTokens } : {}) };
}

/**
 * The reasoning-token count the provider broke out of the completion total,
 * when it reported one. gpt-oss generations spend on reasoning before any
 * answer text exists, so this is the number that tells "the completion
 * budget went to reasoning" apart from "nothing was generated".
 */
function extractReasoningTokens(usage: { completion_tokens_details?: { reasoning_tokens?: unknown } } | undefined): number | undefined {
  const value = usage?.completion_tokens_details?.reasoning_tokens;
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
}

/**
 * The usage fields a failed attempt records on its error diagnostic: the
 * prompt/completion counts from the same extraction the success path uses
 * (an unreported usage reads as zeros, exactly as it would on a result),
 * plus the reasoning count when the provider reported one. Counts only —
 * never payload content — matching the diagnostic style of the other routes.
 */
function usageDiagnosticFields(
  usage: { promptTokens: number; completionTokens: number },
  reasoningTokens: number | undefined,
): Partial<OriginProviderDiagnostic> {
  return {
    usagePromptTokens: usage.promptTokens,
    usageCompletionTokens: usage.completionTokens,
    ...(reasoningTokens !== undefined ? { usageReasoningTokens: reasoningTokens } : {}),
  };
}

export interface OriginGroqExecutionOptions {
  catalog?: readonly OriginGroqFreeModelEvidence[];
  nowMs?: number;
  /**
   * Test seams for the D-1 pacing waits: production leaves both unset
   * and pacing reads the real clock and sleeps on real timers. The
   * evidence clock above (nowMs) stays a fixed snapshot on purpose — it
   * judges catalog evidence, not the rolling window.
   */
  pacingNowMs?: () => number;
  pacingSleepMs?: (ms: number) => Promise<void>;
  /**
   * PR-A observation sink: when the caller supplies this object, the
   * blocking attempt writes the pre-send gate's input estimate into it
   * as soon as preparation completes, so the caller's per-model attempt
   * record can carry the estimate even when the send itself then
   * fails. Recording only — preparation and sending are unchanged
   * whether or not the sink is present.
   */
  attemptTrace?: { estimatedInputTokens?: number };
}

interface OriginGroqPreparedAttempt {
  modelId: OriginGroqFreeModelId;
  messages: Array<{ role: string; content: string }>;
  completionBudget: number;
  timeoutMs: number;
  /** The pre-send gate's input estimate; with the completion budget it forms the send's pacing footprint. */
  estimatedInputTokens: number;
}

/**
 * Everything one model attempt must prove before it may send, shared by the
 * blocking and streaming attempts: plan/policy validation, current per-model
 * catalog evidence, the route-3 payload build (compact substitute instruction
 * plus history trimmed to the route input budget), and the pre-send TPM gate
 * against that model's tokens/minute ceiling.
 */
function prepareGroqModelAttempt(
  providerRequest: OriginProviderExecutionRequest,
  plan: OriginExecutionPlan,
  options: OriginGroqExecutionOptions,
): OriginGroqPreparedAttempt {
  validateGroqPlan(plan);
  if (providerRequest.requiredTool) {
    // Required-tool contracts stay on the primary route: the strict single-call tool
    // contract has not been verified against this route's model.
    throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "必須ツール付きリクエストはフェイルオーバー対象外です。", 400, false);
  }
  const modelId = plan.modelId as OriginGroqFreeModelId;
  const nowMs = options.nowMs ?? Date.now();
  const selection = selectCurrentOriginGroqFreeModelById(options.catalog, modelId, nowMs);
  if (selection.ok === false) {
    throw new OriginGroqPreflightError(selection.code === "FREE_MODEL_CATALOG_INVALID" ? "catalog-invalid" : "evidence-stale");
  }
  if (!planEvidenceIsCurrent(plan, selection.model, nowMs)) {
    throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "実行計画の無料証拠がカタログと一致しません。", 400, false);
  }

  // Route-3 payload: the compact substitute instruction when the dispatcher
  // provided one, and a history trimmed to the route's input budget. Both are
  // local to this executor — the request object (and therefore routes 1 and 2)
  // keeps the full instruction and the full history window. Trimming estimates
  // from the sanitized texts, so the gate below still measures the exact payload.
  const effectiveSystemInstruction = sanitizePreEgress(
    providerRequest.groqSystemInstruction ?? providerRequest.systemInstruction,
  );
  const sanitizedHistory = providerRequest.messages.map((message) => ({
    ...message,
    content: sanitizePreEgress(message.content),
  }));
  // Deck requests trim to the tighter deck input budget so the
  // completion floor below is actually reachable (DOCUMENT_WAVE2 §4
  // unit 3); every other request trims exactly as before.
  const deckRequest = providerRequest.deckRequest === true;
  const routeMessages = trimOriginGroqRouteHistory(
    sanitizedHistory,
    effectiveSystemInstruction,
    deckRequest ? ORIGIN_GROQ_DECK_INPUT_TOKEN_BUDGET : ORIGIN_GROQ_ROUTE_INPUT_TOKEN_BUDGET,
  );
  const messages = [
    { role: "system", content: effectiveSystemInstruction },
    ...routeMessages.map((message) => ({
      role: message.role === "user" ? "user" : "assistant",
      content: message.content,
    })),
  ];
  // TPM gate, enforced before anything is sent: estimate the input from the exact
  // payload above and cap the completion at whatever headroom remains under the
  // model's free-plan tokens/minute ceiling. When even a minimal completion no
  // longer fits, the request would predictably hit the rate limit, so the route
  // is skipped.
  const estimatedInputTokens = estimateOriginGroqInputTokens(messages.map((message) => message.content));
  // Deck floor (unit 3): the completion budget may rise up to the floor
  // even when the task-type budget is lower, but never above the actual
  // TPM headroom — when the final message alone overruns the deck input
  // budget the headroom is what it is, and the preflight skip below
  // still applies unchanged.
  // Analyzer-chunk floor (design AGENT_BASEL_BUDGET_FLOOR_DESIGN_
  // 2026-11-27): same shape as the deck floor — the budget may rise
  // up to the floor even when the task-type budget is lower, but
  // never above the actual TPM headroom, and the preflight skip
  // below still applies unchanged when headroom is short.
  const analyzerChunkRequest = providerRequest.analyzerChunkRequest === true;
  // The base budget is the request-level budget
  // (originRequestCompletionBudget): the task-type band plus the
  // rich-source synthesis floor and the explicit-detail raise of
  // the 2026-11-29 answer-length package. The TPM clamp below
  // still binds every branch, so a raised budget never pushes a
  // send over the model's free tokens/minute ceiling.
  const requestBudget = originRequestCompletionBudget(providerRequest);
  const completionBudget = deckRequest
    ? Math.min(
        Math.max(requestBudget, ORIGIN_GROQ_DECK_COMPLETION_FLOOR_TOKENS),
        originGroqTokensPerMinuteLimit(modelId) - estimatedInputTokens,
      )
    : analyzerChunkRequest
    ? Math.min(
        Math.max(requestBudget, ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS),
        originGroqTokensPerMinuteLimit(modelId) - estimatedInputTokens,
      )
    : Math.min(
        requestBudget,
        originGroqTokensPerMinuteLimit(modelId) - estimatedInputTokens,
      );
  if (completionBudget < MIN_GROQ_COMPLETION_TOKENS) {
    throw new OriginGroqPreflightError("token-budget-exceeded");
  }

  const timeoutMs = Math.min(ORIGIN_GROQ_MAX_REQUEST_TIMEOUT_MS, Math.max(5_000, Number(plan.timeoutMs) || ORIGIN_GROQ_MAX_REQUEST_TIMEOUT_MS));
  return { modelId, messages, completionBudget, timeoutMs, estimatedInputTokens };
}

/**
 * Builds the route's verified result shape for one model attempt and
 * asserts it, exactly as both attempt variants return it.
 */
function composeGroqAttemptResult(
  text: string,
  plan: OriginExecutionPlan,
  modelId: OriginGroqFreeModelId,
  transport: { count: number },
  usage: { promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens?: number },
  rateLimit?: OriginRateLimitSnapshot,
  truncated = false,
): OriginProviderExecutionResult {
  const result: OriginProviderExecutionResult = {
    text,
    // Truncation flag (answer-length audit 2026-11-29, item 4): a
    // "length" finish means the completion budget cut the answer.
    // The Cloudflare route has always flagged this from usage; this
    // route previously surfaced the finish reason only inside
    // failure diagnostics, so a cut chat answer looked complete.
    // The flag is the standing result contract — the blocking
    // dispatcher's continuation and the streaming router's
    // completion event both already consume it.
    ...(truncated ? { truncated: true } : {}),
    transportRequestCount: transport.count,
    actualCostUsd: 0,
    providerDataPolicy: plan.providerDataPolicy,
    routingEvidence: {
      requestedModel: modelId,
      servedModel: modelId,
      strategy: "verified-free-failover",
      provider: "Groq",
      attempt: 3,
      fallbackUsed: true,
    },
    usage: { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens, ...(usage.cachedTokens !== undefined ? { cachedTokens: usage.cachedTokens } : {}), costUsd: 0 },
    ...(rateLimit ? { rateLimit } : {}),
  };
  assertOriginGroqExecutionResult(result, modelId);
  return result;
}

/**
 * The reasoning_effort one Groq send carries, if any (Basel failure
 * diagnosis 2026-11-26, 案B). qwen3.8-27b keeps its documented
 * "none" — a dual-mode model whose thinking tokens would otherwise
 * consume the free budgets. An analyzer-marked request (the
 * capacity-allocation hint only agent chunk calls carry) bounds
 * the gpt-oss models to "low": gpt-oss spends the completion
 * budget on reasoning before any body text, and the Basel run's
 * first analyzer chunk — 42 rows whose minimal correct output
 * alone needed ~85% of the plan's completion budget — came back
 * with an empty body because the unbounded reasoning pass ate
 * the rest.
 *
 * Direct chat dispatches are bounded to "low" as well
 * (answer-length audit 2026-11-29, item 1): the same reasoning-
 * first spend was left unbounded there, so a chat answer's
 * completion budget could be consumed by reasoning tokens before
 * the visible body finished — and, this route carrying no
 * truncation signal at the time, the cut was silent. The mark of
 * a direct chat dispatch is the route-3 substitute instruction,
 * the same signal the failover dispatcher reads
 * (isDirectChatDispatch): only the two direct chat routers attach
 * it, so synthesis, records, and agent calls keep their previous
 * shape exactly. "low" is the analyzer precedent's value — the
 * most conservative bound in the codebase that still leaves the
 * model room to reason — and the Cloudflare route is deliberately
 * not given a field: its native endpoint has no reasoning-effort
 * precedent in this codebase, and its truncation is already
 * detected from usage and continued by the dispatcher.
 * Unmarked, non-chat requests keep their previous shape exactly:
 * no reasoning_effort field is sent at all.
 */
function groqReasoningEffortForAttempt(
  modelId: OriginGroqFreeModelId,
  providerRequest: OriginProviderExecutionRequest,
): "none" | "low" | undefined {
  if (modelId === ORIGIN_GROQ_QWEN_MODEL_ID) return "none";
  const allocation = providerRequest.groqCapacityAllocation;
  if (allocation === "agent-analyzer-chunk" || allocation === "agent-analyzer-chunk-primary") return "low";
  if (typeof providerRequest.groqSystemInstruction === "string") return "low";
  return undefined;
}

/**
 * One send against one catalog model, with every route invariant enforced for
 * that model: plan/policy validation, current per-model evidence, the pre-send
 * TPM gate against that model's ceiling, and served-model identity. The shared
 * transport counter honestly accumulates sends across a rotation.
 */
async function executeGroqModelAttempt(
  providerRequest: OriginProviderExecutionRequest,
  plan: OriginExecutionPlan,
  apiKey: string,
  fetchImpl: OriginFetch,
  options: OriginGroqExecutionOptions,
  transport: { count: number },
  pacing?: OriginGroqPacingContext,
): Promise<OriginProviderExecutionResult> {
  const { modelId, messages, completionBudget, timeoutMs, estimatedInputTokens } = prepareGroqModelAttempt(providerRequest, plan, options);
  if (options.attemptTrace) options.attemptTrace.estimatedInputTokens = estimatedInputTokens;
  // D-1 pacing (allocated cascade only): the send's footprint is booked
  // against the model's rolling per-minute window before anything is
  // sent, waiting or deferring as the pacing context directs. Attempts
  // outside the allocated cascade pass no context and are never paced.
  if (pacing) {
    await paceGroqModelSend(pacing, modelId, estimatedInputTokens + completionBudget, options);
  }
  const reasoningEffort = groqReasoningEffortForAttempt(modelId, providerRequest);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    transport.count += 1;
    response = await fetchImpl(`${GROQ_API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: modelId,
        messages,
        max_tokens: completionBudget,
        temperature: 0.2,
        // reasoning_effort (see groqReasoningEffortForAttempt):
        // "none" for qwen, "low" for the gpt-oss models on an
        // analyzer-marked or direct-chat request, and no field at
        // all otherwise.
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if ((error as Error)?.name === "AbortError") {
      throw new OriginProviderError("PROVIDER_TIMEOUT", "無料AIがタイムアウトしました。", 504, true, undefined, { transportFailure: "timeout" });
    }
    throw new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true, undefined, { transportFailure: "network" });
  } finally {
    clearTimeout(timer);
  }

  const rateLimit = recordGroqRateLimitObservation(modelId, response.headers, response.status);
  const body = await response.json().catch(() => null) as GroqChatCompletionEnvelope | null;
  if (!response.ok || !body) throw withRateLimitDiagnostic(inferenceFailure(response.status, body, retryAfterSecondsFromHeader(response.headers.get("Retry-After"))), rateLimit);
  // Served-model identity: the response must name the exact model this attempt
  // requested — the same standard the primary model has always been held to.
  if (body.model !== modelId) {
    throw withRateLimitDiagnostic(new OriginProviderError("PROVIDER_ROUTING_UNVERIFIED", "許可された無料Provider/Modelの証跡を確認できません。", 502, false, undefined, { upstreamStatus: response.status }), rateLimit);
  }
  const usage = extractUsage(body);
  const content = body.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content.trim() : "";
  const finishReason = safeOriginFinishReason(body.choices?.[0]?.finish_reason);
  if (!text) {
    // The classification is unchanged; the diagnostic now records why the
    // body carried no answer — most importantly a "length" finish whose
    // completion tokens went to reasoning, which is indistinguishable from
    // a bare empty body without the finish reason and usage.
    throw withRateLimitDiagnostic(new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true, undefined, {
      ...(finishReason ? { finishReason } : {}),
      ...usageDiagnosticFields(usage, extractReasoningTokens(body.usage)),
    }), rateLimit);
  }
  return composeGroqAttemptResult(text, plan, modelId, transport, usage, rateLimit, finishReason === "length");
}

/**
 * Rotation is reserved for failures that say "this model's bucket is full or
 * the model is overloaded": a classified rate limit, or an upstream 5xx
 * overload response. Network failures carry no upstream status (the other
 * model sits behind the same API host, so rotating would not help), and
 * timeouts, auth failures, and integrity failures never rotate.
 */
function isGroqRotationTrigger(error: OriginProviderError): boolean {
  if (error.code === "PROVIDER_RATE_LIMITED") return true;
  if (error.code !== "PROVIDER_UNAVAILABLE") return false;
  const upstreamStatus = error.diagnostic?.upstreamStatus;
  return typeof upstreamStatus === "number" && upstreamStatus >= 500;
}

/**
 * Derives a rotation plan from the target model's own current catalog
 * evidence. Returns null when that evidence is not current, in which case
 * the failure that led here is surfaced unchanged (fail closed, per model).
 */
function buildGroqRotationPlan(
  providerRequest: OriginProviderExecutionRequest,
  options: OriginGroqExecutionOptions,
  rotationModelId: OriginGroqFreeModelId = ORIGIN_GROQ_FREE_ROTATION_MODEL_ID,
): OriginExecutionPlan | null {
  const nowMs = options.nowMs ?? Date.now();
  const selection = selectCurrentOriginGroqFreeModelById(options.catalog, rotationModelId, nowMs);
  if (selection.ok === false) return null;
  const entry = selection.model;
  return {
    ...providerRequest.plan,
    modelId: entry.modelId,
    modelEvidence: {
      providerId: entry.providerId,
      verifiedAt: entry.verifiedAt,
      reviewAfter: entry.reviewAfter,
      sourceUrl: entry.sourceUrl,
    },
  };
}

/**
 * Internal control flow of the planned allocation cascade (D-1): the
 * first model's window cannot fit the send now, but the named model's
 * window can, so the cascade attempts that model immediately instead
 * of waiting. Thrown only by the pacing step below, caught only by
 * the planned allocation cascade, and never allowed to escape this
 * module.
 */
class OriginGroqPacingDeferral extends Error {
  constructor(public readonly modelId: OriginGroqFreeModelId) {
    super(`Groq pacing deferral to ${modelId}`);
    this.name = "OriginGroqPacingDeferral";
  }
}

interface OriginGroqPacingContext {
  /**
   * Cumulative pacing wait already spent inside this dispatch, shared
   * across the allocated cascade's attempts so the cascade as a whole
   * honors the same per-dispatch ceiling the design sets (see
   * ORIGIN_PROVIDER_PACING_MAX_WAIT_MS for how this budget relates to
   * the analyzer retry's separate per-step budget).
   */
  waitedMs: number;
  /**
   * This cascade's pacing-wait ceiling, when it differs from the
   * pacing module's general ceiling. The allocated cascade sets
   * ORIGIN_GROQ_PACING_ALLOCATION_MAX_WAIT_MS (see its comment for the
   * production evidence): a wait past the ceiling proceeds unpaced,
   * under exactly the rule paceGroqModelSend already applies at the
   * general ceiling.
   */
  maxWaitMs?: number;
  /**
   * When set, a send that does not fit this model's window defers to
   * this model if its window fits, instead of waiting. Set only on the
   * planned allocation cascade's first attempt (pointing at the second
   * stage's model): distribution is a choice between the two gpt-oss
   * buckets, and the qwen stage is never a deferral target (it stays
   * behind its own quality gate and kill switch).
   */
  deferToModelId?: OriginGroqFreeModelId;
}

const defaultPacingSleepMs = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * Paces one model attempt's send against that model's rolling
 * per-minute window (design D-1): waits until the window fits the
 * send's estimated footprint under the safety line, or defers to the
 * context's alternate model when that window already fits. When the
 * wait would exceed the dispatch's remaining pacing budget, the send
 * proceeds unpaced — pacing is prevention, not a new gate, and the
 * fallback is exactly the pre-D-1 behavior. The send's footprint is
 * recorded at the moment the send is decided, whichever way the
 * decision goes, so the window models the burst that actually happens.
 */
async function paceGroqModelSend(
  context: OriginGroqPacingContext,
  modelId: OriginGroqFreeModelId,
  footprintTokens: number,
  options: OriginGroqExecutionOptions,
): Promise<void> {
  const nowMs = options.pacingNowMs ?? Date.now;
  const sleepMs = options.pacingSleepMs ?? defaultPacingSleepMs;
  for (;;) {
    const decision = evaluateOriginProviderPacing({
      modelId,
      estimatedTokens: footprintTokens,
      limitTokensPerMinute: originGroqTokensPerMinuteLimit(modelId),
      nowMs: nowMs(),
    });
    if (decision.action === "send") {
      recordOriginProviderPacingSend(modelId, footprintTokens, nowMs());
      return;
    }
    if (context.deferToModelId && context.deferToModelId !== modelId) {
      const alternative = evaluateOriginProviderPacing({
        modelId: context.deferToModelId,
        estimatedTokens: footprintTokens,
        limitTokensPerMinute: originGroqTokensPerMinuteLimit(context.deferToModelId),
        nowMs: nowMs(),
      });
      if (alternative.action === "send") throw new OriginGroqPacingDeferral(context.deferToModelId);
    }
    if (context.waitedMs + decision.waitMs > (context.maxWaitMs ?? ORIGIN_PROVIDER_PACING_MAX_WAIT_MS)) {
      recordOriginProviderPacingSend(modelId, footprintTokens, nowMs());
      return;
    }
    await sleepMs(decision.waitMs);
    context.waitedMs += decision.waitMs;
  }
}

/**
 * PR-A observation: attaches the accumulated per-model attempt records
 * to a provider error's diagnostic, preserving every existing field.
 * Non-provider errors and empty record sets pass through untouched.
 */
function withGroqModelAttempts(error: unknown, modelAttempts: readonly OriginProviderModelAttemptEvidence[]): unknown {
  if (modelAttempts.length === 0) return error;
  if (error instanceof OriginProviderError) {
    return new OriginProviderError(error.code, error.message, error.status, error.retryable, error.retryAfterSeconds, {
      ...error.diagnostic,
      modelAttempts: [...modelAttempts],
    });
  }
  return error;
}

function withTransportCount(error: unknown, transport: { count: number }): unknown {
  if (error instanceof OriginGroqPreflightError) return error;
  if (error instanceof OriginProviderError) {
    return new OriginProviderError(error.code, error.message, error.status, error.retryable, error.retryAfterSeconds, {
      ...error.diagnostic,
      transportRequestCount: transport.count,
    });
  }
  return error;
}

/**
 * Pacing-wait ceiling inside the planned allocation cascade: 12s, far below the
 * pacing module's general 60s ceiling (ORIGIN_PROVIDER_PACING_MAX_WAIT_MS).
 * Production evidence (2026-11-22, ALE wave-1 M&A attempt 8 / AGORA
 * attempt 4 on release f53141f6): a pacing wait runs inside a failover
 * dispatch whose total budget is 45s and whose Groq slice is only the
 * remainder after the Cloudflare route (at least ~20s, never the whole
 * 45s), so a wait longer than this ceiling is never followed by the
 * send it was holding for — the dispatcher's bounded race aborts the
 * dispatch as PROVIDER_TIMEOUT first. That code is one of the
 * analyzer's transient-retry codes, so each paced-out chunk call
 * multiplies into up to three 45s dispatches plus 15s/30s retry waits
 * (~180s per chunk), and a four-chunk analyzer step can no longer
 * settle inside one 120s run advance: the advance is cut with the step
 * mid-flight, its state is never written (attempts stays 0), and the
 * next advance replays the step from its first chunk — the observed
 * deadlock. A wait within this ceiling is still taken (it fits the
 * slice with room for the send itself); a longer one steps aside to
 * the pre-D-1 behavior — send, and let the provider's answer classify
 * the result — exactly as pacing already does past its own ceiling.
 * Distribution is unaffected: the first attempt still plans onto its
 * allocated bucket (whichever bucket the caller's hint leads with)
 * and still defers to the other bucket when only that window fits.
 */
export const ORIGIN_GROQ_PACING_ALLOCATION_MAX_WAIT_MS = 12_000;

/**
 * Planned allocation cascade (design FREE_CAPACITY_EXPANSION_2026-11-22,
 * stage D-1; alternating allocation per CAPACITY_RATE_LIMIT_
 * QUANTIFICATION_2026-11-22 §2-C), entered only for requests the agent
 * model-call adapter marked as analyzer chunk calls while
 * ORIGIN_GROQ_PACING_ALLOCATION_ENABLED is exactly "true". The cascade
 * is a two-stage plan over the two gpt-oss buckets: the first attempt
 * is planned onto one bucket, the other bucket becomes the rotation
 * stage, and the qwen stage sits behind it under exactly the standard
 * cascade's conditions (rotation trigger plus its own kill switch).
 * Which bucket leads is the caller's allocation hint:
 * - "agent-analyzer-chunk": the rotation model's bucket leads — the
 *   bucket the standard cascade leaves idle until a failure — because
 *   analyzer output is verified mechanically downstream (coverage and
 *   format checks), which is what qualifies this call kind for the
 *   weaker model without lowering the bar anywhere else.
 * - "agent-analyzer-chunk-primary": the primary model's bucket leads
 *   and the rotation model is the rotation stage — the mirror image,
 *   so alternating chunks spread their first sends across both
 *   buckets (2/2 for a four-chunk step) instead of concentrating them
 *   on the rotation bucket and reaching the primary only through
 *   failure-driven rotation, which burns both windows on the way.
 * Every attempt is paced against its own model's rolling per-minute
 * window, and the first attempt may defer to the second stage's model
 * when the first window cannot fit the send but the second's can (see
 * paceGroqModelSend).
 *
 * Failure semantics mirror the standard cascade: preflight skips and
 * non-trigger failures surface immediately, and only a classified rate
 * limit or an upstream 5xx overload moves the cascade to its next
 * model. One deliberate widening, from the same 2026-11-22 production
 * evidence: an empty response (PROVIDER_INVALID_RESPONSE) from the
 * FIRST model also moves the cascade to the second model, in either
 * direction. The first bucket is chosen for load distribution on the
 * premise that this call kind is verified mechanically downstream; an
 * empty body from it (the gpt-oss reasoning-budget failure shape)
 * says this bucket cannot serve this call, and the second model is
 * the remaining planned attempt. The standard cascade keeps its
 * fail-closed semantics for the same code, and whatever either model
 * returns is still judged by the analyzer's own parse and coverage
 * gates — rotation changes who answers, never what is accepted.
 * Nothing here is reachable for unmarked requests or while the switch
 * is off, and direct chat generation is never allocated.
 */
async function executePlannedAllocationCascade(
  providerRequest: OriginProviderExecutionRequest,
  firstPlan: OriginExecutionPlan,
  secondPlan: OriginExecutionPlan,
  firstDeferToModelId: OriginGroqFreeModelId,
  apiKey: string,
  fetchImpl: OriginFetch,
  options: OriginGroqExecutionOptions,
  transport: { count: number },
  env: NodeJS.ProcessEnv,
): Promise<OriginProviderExecutionResult> {
  const firstPacing: OriginGroqPacingContext = { waitedMs: 0, maxWaitMs: ORIGIN_GROQ_PACING_ALLOCATION_MAX_WAIT_MS, deferToModelId: firstDeferToModelId };
  try {
    return await executeGroqModelAttempt(providerRequest, firstPlan, apiKey, fetchImpl, options, transport, firstPacing);
  } catch (error) {
    if (!(error instanceof OriginGroqPacingDeferral)
      && !(error instanceof OriginProviderError && (isGroqRotationTrigger(error) || error.code === "PROVIDER_INVALID_RESPONSE"))) {
      throw withTransportCount(error, transport);
    }
    const secondPacing: OriginGroqPacingContext = { waitedMs: firstPacing.waitedMs, maxWaitMs: ORIGIN_GROQ_PACING_ALLOCATION_MAX_WAIT_MS };
    try {
      return await executeGroqModelAttempt(providerRequest, secondPlan, apiKey, fetchImpl, options, transport, secondPacing);
    } catch (secondError) {
      if (secondError instanceof OriginProviderError
        && isGroqRotationTrigger(secondError)
        && isOriginGroqQwenRotationEnabled(env)) {
        const qwenPlan = buildGroqRotationPlan(providerRequest, options, ORIGIN_GROQ_QWEN_MODEL_ID);
        if (qwenPlan) {
          try {
            return await executeGroqModelAttempt(providerRequest, qwenPlan, apiKey, fetchImpl, options, transport, { waitedMs: secondPacing.waitedMs, maxWaitMs: ORIGIN_GROQ_PACING_ALLOCATION_MAX_WAIT_MS });
          } catch (qwenError) {
            throw withTransportCount(qwenError, transport);
          }
        }
      }
      throw withTransportCount(secondError, transport);
    }
  }
}

export async function executeOriginGroqProvider(
  providerRequest: OriginProviderExecutionRequest,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: OriginFetch = fetch,
  options: OriginGroqExecutionOptions = {},
): Promise<OriginProviderExecutionResult> {
  const apiKey = resolveOriginGroqApiKey(env);
  if (!apiKey) throw new OriginGroqPreflightError("not-configured");

  const transport = { count: 0 };
  // D-1 planned allocation: analyzer chunk calls (the only marked kind)
  // run the planned allocation cascade while the switch is on. The
  // hint picks which bucket leads (design §2-C): the rotation model's
  // bucket for "agent-analyzer-chunk", the primary model's bucket for
  // "agent-analyzer-chunk-primary". When the rotation model's evidence
  // is not current, allocation simply does not happen and the standard
  // cascade below runs unchanged — its own rotation stage reaches the
  // same per-model fail-closed result.
  if (isOriginGroqPacingAllocationEnabled(env)
    && (providerRequest.groqCapacityAllocation === "agent-analyzer-chunk"
      || providerRequest.groqCapacityAllocation === "agent-analyzer-chunk-primary")
    && providerRequest.plan.modelId === ORIGIN_GROQ_FREE_MODEL_ID) {
    const rotationPlan = buildGroqRotationPlan(providerRequest, options, ORIGIN_GROQ_FREE_ROTATION_MODEL_ID);
    if (rotationPlan) {
      return providerRequest.groqCapacityAllocation === "agent-analyzer-chunk-primary"
        ? executePlannedAllocationCascade(providerRequest, providerRequest.plan, rotationPlan, ORIGIN_GROQ_FREE_ROTATION_MODEL_ID, apiKey, fetchImpl, options, transport, env)
        : executePlannedAllocationCascade(providerRequest, rotationPlan, providerRequest.plan, ORIGIN_GROQ_FREE_MODEL_ID, apiKey, fetchImpl, options, transport, env);
    }
  }
  // PR-A observation (design SYNTHESIS_RELIABILITY_DESIGN_2026-11-27
  // §9 PR-A): every stage of the standard cascade is recorded as a
  // per-model attempt — which model was tried, how it ended, how long
  // it took, how many sends it spent, the pre-send estimate, and the
  // rate-limit snapshot its response carried — so a rotation is
  // distinguishable from a single model's failure in the caller's
  // record. Recording only: stage order, trigger conditions, and
  // error propagation are exactly as before (a recorded failure is
  // rethrown with its diagnostic extended, never altered in code,
  // status, or retryability). Preflight failures are not model
  // attempts — nothing was prepared or sent — and stay unrecorded
  // here; the failover layer records them as route skips.
  const modelAttempts: OriginProviderModelAttemptEvidence[] = [];
  const runGroqStage = async (stagePlan: OriginExecutionPlan): Promise<OriginProviderExecutionResult> => {
    const trace: { estimatedInputTokens?: number } = {};
    const startedAtMs = Date.now();
    const startCount = transport.count;
    try {
      const result = await executeGroqModelAttempt(providerRequest, stagePlan, apiKey, fetchImpl, { ...options, attemptTrace: trace }, transport);
      modelAttempts.push({
        modelId: stagePlan.modelId,
        outcome: "succeeded",
        durationMs: Date.now() - startedAtMs,
        transportRequestCount: transport.count - startCount,
        ...(trace.estimatedInputTokens !== undefined ? { estimatedInputTokens: trace.estimatedInputTokens } : {}),
        ...(result.rateLimit ? { rateLimit: result.rateLimit } : {}),
      });
      result.modelAttempts = [...modelAttempts];
      return result;
    } catch (stageError) {
      if (stageError instanceof OriginProviderError) {
        modelAttempts.push({
          modelId: stagePlan.modelId,
          outcome: isGroqRotationTrigger(stageError) ? "availability-error" : "failed",
          errorCode: stageError.code,
          ...(stageError.diagnostic?.upstreamStatus !== undefined ? { upstreamStatus: stageError.diagnostic.upstreamStatus } : {}),
          durationMs: Date.now() - startedAtMs,
          transportRequestCount: transport.count - startCount,
          ...(trace.estimatedInputTokens !== undefined ? { estimatedInputTokens: trace.estimatedInputTokens } : {}),
          ...(stageError.diagnostic?.rateLimit ? { rateLimit: stageError.diagnostic.rateLimit } : {}),
        });
        throw withGroqModelAttempts(stageError, modelAttempts);
      }
      throw stageError;
    }
  };
  try {
    return await runGroqStage(providerRequest.plan);
  } catch (error) {
    if (error instanceof OriginProviderError
      && providerRequest.plan.modelId === ORIGIN_GROQ_FREE_MODEL_ID
      && isGroqRotationTrigger(error)) {
      const rotationPlan = buildGroqRotationPlan(providerRequest, options);
      if (rotationPlan) {
        try {
          return await runGroqStage(rotationPlan);
        } catch (rotationError) {
          // Second rotation stage: qwen/qwen3.8-27b (Preview), reached only
          // when the first rotation model also failed with a rotation
          // trigger AND the kill switch is explicitly enabled. The default
          // is OFF, in which case the first rotation's failure is surfaced
          // exactly as before this stage existed.
          if (rotationError instanceof OriginProviderError
            && isGroqRotationTrigger(rotationError)
            && isOriginGroqQwenRotationEnabled(env)) {
            const qwenPlan = buildGroqRotationPlan(providerRequest, options, ORIGIN_GROQ_QWEN_MODEL_ID);
            if (qwenPlan) {
              try {
                return await runGroqStage(qwenPlan);
              } catch (qwenError) {
                throw withTransportCount(qwenError, transport);
              }
            }
          }
          throw withTransportCount(rotationError, transport);
        }
      }
    }
    throw withTransportCount(error, transport);
  }
}

export type OriginGroqStreamExecutor = (
  providerRequest: OriginProviderExecutionRequest,
  handlers: OriginProviderStreamHandlers,
  env: NodeJS.ProcessEnv,
  fetchImpl: OriginFetch,
  options: OriginGroqExecutionOptions,
) => Promise<OriginProviderExecutionResult>;

interface GroqStreamChunk {
  model?: unknown;
  choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown } };
  error?: { code?: unknown; type?: unknown; message?: unknown };
}

/**
 * Reads a Groq SSE stream, handing each `data:` payload to the callback as
 * it arrives. Mirrors the other routes' stream readers: lines may split
 * across network chunks, comment lines are skipped, and a trailing
 * unterminated line is flushed at end of stream.
 */
async function consumeGroqSseStream(
  response: Response,
  onPayload: (payload: string) => void,
): Promise<void> {
  if (!response.body) {
    throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(":")) return;
    if (!line.startsWith("data:")) return;
    onPayload(line.slice(5).trimStart());
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    }
    buffer += decoder.decode();
    if (buffer.trim()) processLine(buffer);
  } finally {
    try { await reader.cancel(); } catch { /* stream already completed */ }
  }
}

/**
 * Streaming variant of one Groq model attempt. The pre-send invariants are
 * the shared prepare step above (per-model evidence, TPM gate); the send
 * itself is an OpenAI-compatible SSE stream whose chunks name the served
 * model, and that identity is verified chunk by chunk BEFORE the chunk's
 * fragment is forwarded — a substituted model fails the attempt before any
 * of its text is released, the same standard the blocking attempt applies
 * to the completed body. Usage arrives on the terminal chunk
 * (stream_options.include_usage) and feeds the same result shape as the
 * blocking attempt. In incremental release mode fragments are forwarded as
 * they arrive; in hold mode the accumulated text is released once, after
 * the stream terminates and the result passes the same assertion as the
 * blocking attempt's. The returned text is the trimmed accumulation,
 * identical to the blocking attempt's text for the same generation; only
 * the delivery split changes.
 */
async function executeGroqModelAttemptStream(
  providerRequest: OriginProviderExecutionRequest,
  plan: OriginExecutionPlan,
  apiKey: string,
  handlers: OriginProviderStreamHandlers,
  fetchImpl: OriginFetch,
  options: OriginGroqExecutionOptions,
  transport: { count: number },
): Promise<OriginProviderExecutionResult> {
  const { modelId, messages, completionBudget, timeoutMs } = prepareGroqModelAttempt(providerRequest, plan, options);
  const reasoningEffort = groqReasoningEffortForAttempt(modelId, providerRequest);
  const incrementalRelease = providerRequest.streamRelease === "incremental";
  const controller = new AbortController();
  // The timer stays armed for the whole read, as in the Cloudflare
  // streaming executor: once the dispatcher has delivered the first
  // fragment it no longer aborts this route, so this cap is the only bound
  // on a stalled stream.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    transport.count += 1;
    const response = await fetchImpl(`${GROQ_API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: modelId,
        messages,
        max_tokens: completionBudget,
        temperature: 0.2,
        stream: true,
        stream_options: { include_usage: true },
        // reasoning_effort (see groqReasoningEffortForAttempt):
        // "none" for qwen, "low" for the gpt-oss models on an
        // analyzer-marked or direct-chat request, and no field at
        // all otherwise.
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      }),
      signal: controller.signal,
    });
    const rateLimit = recordGroqRateLimitObservation(modelId, response.headers, response.status);
    if (!response.ok) {
      const body = await response.json().catch(() => null) as GroqChatCompletionEnvelope | null;
      throw withRateLimitDiagnostic(inferenceFailure(response.status, body, retryAfterSecondsFromHeader(response.headers.get("Retry-After"))), rateLimit);
    }
    let output = "";
    let doneSeen = false;
    let servedModelSeen = false;
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let finishReason: string | undefined;
    let reasoningTokens: number | undefined;
    await consumeGroqSseStream(response, (payload) => {
      if (payload === "[DONE]") { doneSeen = true; return; }
      let chunk: GroqStreamChunk;
      try {
        chunk = JSON.parse(payload) as GroqStreamChunk;
      } catch {
        throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true);
      }
      if (chunk.error) {
        // An in-stream error envelope carries the provider's raw code/type;
        // it is classified by its content exactly like the HTTP-error
        // envelope (the nominal status of a started stream is 200).
        throw withRateLimitDiagnostic(inferenceFailure(200, { error: chunk.error }), rateLimit);
      }
      if (chunk.model !== undefined) {
        if (chunk.model !== modelId) {
          throw new OriginProviderError("PROVIDER_ROUTING_UNVERIFIED", "許可された無料Provider/Modelの証跡を確認できません。", 502, false, undefined, { upstreamStatus: response.status });
        }
        servedModelSeen = true;
      }
      if (chunk.usage) {
        usage = extractUsage({ usage: chunk.usage });
        const observedReasoningTokens = extractReasoningTokens(chunk.usage);
        if (observedReasoningTokens !== undefined) reasoningTokens = observedReasoningTokens;
      }
      // The finish reason never changes what is forwarded or how
      // the stream is judged; it is recorded for failure diagnostics
      // and, since the 2026-11-29 answer-length package, a "length"
      // finish also flags the composed result as truncated — the
      // flag the streaming router's completion event already
      // carries to the client (which appends the incomplete notice)
      // and the deck path already continues from.
      const observedFinishReason = safeOriginFinishReason(chunk.choices?.[0]?.finish_reason);
      if (observedFinishReason) finishReason = observedFinishReason;
      const content = chunk.choices?.[0]?.delta?.content;
      if (typeof content === "string" && content) {
        if (!servedModelSeen) {
          throw new OriginProviderError("PROVIDER_ROUTING_UNVERIFIED", "許可された無料Provider/Modelの証跡を確認できません。", 502, false);
        }
        output += content;
        if (incrementalRelease) handlers.onDelta(content);
      }
    });
    if (!doneSeen || !servedModelSeen || !output.trim()) {
      // The classification is unchanged; the diagnostic now says which of
      // the three terminal conditions failed, with the finish reason and
      // the reported usage, so a reasoning-only "length" finish (the
      // long-input failure mode) is distinguishable from a truncated or
      // model-less stream at a glance. The breakdown follows the stream's
      // own order of guarantees: termination, then identity, then content.
      const streamFailure = !doneSeen ? "no-done" : !servedModelSeen ? "no-model" : "empty-content";
      throw withRateLimitDiagnostic(new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true, undefined, {
        streamFailure,
        ...(finishReason ? { finishReason } : {}),
        ...usageDiagnosticFields(usage, reasoningTokens),
      }), rateLimit);
    }
    const result = composeGroqAttemptResult(output.trim(), plan, modelId, transport, usage, rateLimit, finishReason === "length");
    // Hold mode releases the verified full text once, at the end, exactly
    // like the blocking attempt's single delivery; incremental mode has
    // already forwarded every fragment as it was generated.
    if (!incrementalRelease) handlers.onDelta(result.text);
    return result;
  } catch (error) {
    if (error instanceof OriginProviderError) throw error;
    if ((error as Error)?.name === "AbortError") {
      throw new OriginProviderError("PROVIDER_TIMEOUT", "無料AIがタイムアウトしました。", 504, true, undefined, { transportFailure: "timeout" });
    }
    throw new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true, undefined, { transportFailure: "network" });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Streaming variant of the Groq route executor, used by the failover
 * dispatcher's streaming entry so a third-route answer is displayed
 * progressively instead of arriving as one block. The rotation cascade is
 * the blocking executor's, with one streaming-only constraint: rotation
 * re-sends the request on another model, so it is available only while no
 * fragment has been released downstream yet in this route call — after a
 * release, a rotation would duplicate the displayed text, and the failure
 * is surfaced instead (the same no-switch-after-first-byte rule the
 * dispatcher and the primary stream client enforce). In hold release mode
 * nothing is released before an attempt succeeds, so rotation behaves
 * exactly as in the blocking executor.
 */
export async function executeOriginGroqProviderStream(
  providerRequest: OriginProviderExecutionRequest,
  handlers: OriginProviderStreamHandlers,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: OriginFetch = fetch,
  options: OriginGroqExecutionOptions = {},
): Promise<OriginProviderExecutionResult> {
  const apiKey = resolveOriginGroqApiKey(env);
  if (!apiKey) throw new OriginGroqPreflightError("not-configured");

  const transport = { count: 0 };
  let releasedFragments = 0;
  const countingHandlers: OriginProviderStreamHandlers = {
    onDelta: (text: string) => {
      if (text) releasedFragments += 1;
      handlers.onDelta(text);
    },
  };
  try {
    return await executeGroqModelAttemptStream(providerRequest, providerRequest.plan, apiKey, countingHandlers, fetchImpl, options, transport);
  } catch (error) {
    if (error instanceof OriginProviderError
      && providerRequest.plan.modelId === ORIGIN_GROQ_FREE_MODEL_ID
      && releasedFragments === 0
      && isGroqRotationTrigger(error)) {
      const rotationPlan = buildGroqRotationPlan(providerRequest, options);
      if (rotationPlan) {
        try {
          return await executeGroqModelAttemptStream(providerRequest, rotationPlan, apiKey, countingHandlers, fetchImpl, options, transport);
        } catch (rotationError) {
          // Second rotation stage: qwen/qwen3.8-27b (Preview), reached only
          // when the first rotation model also failed with a rotation
          // trigger AND the kill switch is explicitly enabled — and, in the
          // streaming variant, only while nothing has been released yet.
          if (rotationError instanceof OriginProviderError
            && releasedFragments === 0
            && isGroqRotationTrigger(rotationError)
            && isOriginGroqQwenRotationEnabled(env)) {
            const qwenPlan = buildGroqRotationPlan(providerRequest, options, ORIGIN_GROQ_QWEN_MODEL_ID);
            if (qwenPlan) {
              try {
                return await executeGroqModelAttemptStream(providerRequest, qwenPlan, apiKey, countingHandlers, fetchImpl, options, transport);
              } catch (qwenError) {
                throw withTransportCount(qwenError, transport);
              }
            }
          }
          throw withTransportCount(rotationError, transport);
        }
      }
    }
    throw withTransportCount(error, transport);
  }
}

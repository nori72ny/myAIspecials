import {
  ORIGIN_OPENROUTER_FREE_MODEL,
  type OriginExecutionPlan,
  type OriginProviderDataPolicy,
} from "../lib/orchestration/OriginExecutionPolicy.js";
import { sanitizePreEgress, sanitizePreEgressPayload } from "../services/securitySanitizer.js";
import { ORIGIN_ZERO_COST_OPENROUTER_POLICY_STAGES } from "./zeroCostRoutingPolicy.js";
import { isOriginGenuineReviewFindingsRequest } from "./originCodeTaskRoute.js";

export interface OriginChatMessage { role: "user" | "ai" | "assistant" | "model"; content: string; }
export interface OriginProviderRequiredTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
/**
 * Call kinds the route-3 capacity allocation (design
 * FREE_CAPACITY_EXPANSION_2026-11-22, stage D-1) may plan onto a
 * separate per-model quota bucket, and — for the second value — which
 * bucket a call's first send is planned onto (design
 * CAPACITY_RATE_LIMIT_QUANTIFICATION_2026-11-22 §2-C, alternating
 * allocation):
 * - "agent-analyzer-chunk": first send on the rotation model's bucket
 *   (the original D-1 allocation), primary model as the rotation stage.
 * - "agent-analyzer-chunk-primary": first send on the primary model's
 *   bucket, rotation model as the rotation stage — the mirror image,
 *   so alternating analyzer chunks spread their first sends across
 *   both buckets instead of concentrating them on one.
 * Both values are honored only while the D-1 switch is on; with it off
 * either value is inert and the standard cascade runs unchanged.
 */
export type OriginGroqCapacityAllocation = "agent-analyzer-chunk" | "agent-analyzer-chunk-primary";
export interface OriginProviderExecutionRequest {
  plan: OriginExecutionPlan;
  messages: OriginChatMessage[];
  systemInstruction: string;
  /**
   * Optional route-3-only substitute system instruction. The Groq executor sends this
   * instead of `systemInstruction` so its payload can pass the free plan's
   * tokens/minute gate (the assembled standard instruction estimates to nearly the
   * whole 8,000-token ceiling by itself). Routes 1 and 2 never read this field and
   * always receive `systemInstruction` unchanged, and callers that do not set it —
   * for example the grounded-research synthesis — keep the previous route-3 behavior
   * exactly.
   */
  groqSystemInstruction?: string;
  /**
   * Optional route-2-only deduplicated system instruction. The Cloudflare executor
   * sends this instead of `systemInstruction` when present: it is the assembled
   * standard instruction with only the lines removed whose rule is carried
   * verbatim elsewhere in the same text (see originCloudflareRouteSystemInstruction),
   * so route 2's prompt shrinks without dropping any behavioral instruction.
   * Routes 1 and 3 never read this field, and callers that do not set it — for
   * example the grounded-research synthesis — keep the previous route-2 behavior
   * exactly.
   */
  cloudflareSystemInstruction?: string;
  /**
   * Optional route-3 capacity allocation hint (design
   * FREE_CAPACITY_EXPANSION_2026-11-22, stage D-1; alternating
   * allocation per CAPACITY_RATE_LIMIT_QUANTIFICATION_2026-11-22
   * §2-C). The agent model-call adapter sets this on analyzer chunk
   * calls — the one call kind whose output is verified mechanically
   * downstream (coverage and format checks on the assembled bundle),
   * which is what qualifies it for planned allocation onto a separate
   * per-model quota bucket instead of leaving that bucket idle until
   * a failure. The hint changes nothing by itself: the blocking Groq
   * executor honors it only while ORIGIN_GROQ_PACING_ALLOCATION_ENABLED
   * is exactly "true", routes 1 and 2 never read it, and the streaming
   * executor does not act on it in this stage. Callers that do not set
   * it — every direct-chat and research caller — keep the previous
   * route-3 behavior exactly.
   */
  groqCapacityAllocation?: OriginGroqCapacityAllocation;
  /**
   * Optional mark that this request asks for a proposal deck
   * (DOCUMENT_WAVE2 §4 unit 3). The streaming chat router sets it on
   * deck requests only. The Groq executor reads it to guarantee a
   * completion-budget floor for deck drafts (a truncated skeleton can
   * never be assembled into a file, and route 3's reasoning-first
   * models otherwise spend the budget before the skeleton completes —
   * remeasurement S-6, 2026-11-25). Routes 1 and 2 never read it, and
   * callers that do not set it keep the previous route-3 behavior
   * exactly.
   */
  deckRequest?: boolean;
  /**
   * Optional mark that this request is one analyzer chunk call of an
   * agent data step (design AGENT_BASEL_BUDGET_FLOOR_DESIGN_2026-11-27).
   * The agent model-call adapter sets it on chunk calls only — the
   * same calls that carry the capacity-allocation hint above. The
   * route-2 and route-3 executors read it to guarantee a completion-
   * budget floor for the call, covering the residual the packing
   * bound and the route-3 reasoning-effort bound leave (see
   * ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS). The floor is a
   * cap, not a target: generation still stops when the answer is
   * complete. Route 1 never reads it, and callers that do not set
   * it — every direct-chat, research and synthesis caller — keep
   * the previous behavior exactly.
   */
  analyzerChunkRequest?: boolean;
  /**
   * Optional mark that this request is one unit of a split code review
   * (design E05_SPLIT_WIRING_DESIGN_2026-12-26). Only the split-review
   * wiring sets it, and only on the direct Cloudflare executor call:
   * code fragments must never flow to another route. The Cloudflare
   * executor reads it to fix the unit completion budget at
   * ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS, suppress model
   * thinking, and return the raw unit JSON body without the
   * single-batch findings parse/render (the unit schema differs).
   * Callers that do not set it keep the previous behavior exactly.
   */
  splitReviewUnitRequest?: boolean;
  /**
   * Optional mark recording how many retrieved sources a grounded-
   * research synthesis request was built from. The two text-path
   * synthesis construction sites (chat router and research router)
   * set it from their grounded source list; no other caller sets it.
   * The executors read it through originRequestCompletionBudget: at
   * ORIGIN_SYNTHESIS_RICH_SOURCE_COUNT sources or more, the
   * synthesis completion budget is floored at
   * ORIGIN_SYNTHESIS_RICH_SOURCE_BUDGET_TOKENS, because a synthesis
   * that must cite and reconcile many sources spends its 4,096-token
   * budget on coverage before it can finish (answer-length audit
   * 2026-11-29). The floor is a cap, not a target: generation still
   * stops when the answer is complete. The records path's internal
   * selection/slot calls do not set it — those are structured-output
   * calls with their own contracts, not the prose synthesis.
   */
  synthesisSourceCount?: number;
  /**
   * Optional last-resort-route eligibility mark for the OVHcloud AI
   * Endpoints anonymous tier (fourth route, owner-approved 2026-11-25 as
   * an auxiliary route). A caller may set this to true ONLY when the
   * call's payload is lightweight and non-confidential: no conversation
   * text, no personal data, nothing the caller would not send to a
   * provider whose commercial-use terms are not yet confirmed in
   * writing. The failover dispatcher attempts the OVHcloud route only
   * when this mark is exactly true, the ORIGIN_OVH_FAILOVER_ENABLED
   * switch is exactly "true", and both earlier failover routes
   * (Cloudflare, Groq) ended availability-down in the same dispatch.
   * Routes 1-3 never read this field, the streaming dispatcher does not
   * act on it, and no caller sets it as of this field's introduction —
   * the route stays unreachable until a caller is deliberately marked,
   * which is the intended default posture for an anonymous tier.
   */
  ovhcloudFallbackEligible?: boolean;
  /**
   * Optional text-release policy for the upstream streaming executor; every other
   * executor ignores this field. "hold-until-verified" (also the behavior when the
   * field is absent) releases the answer text only after the stream has terminated
   * and every billing/routing check has passed — the original behavior. "incremental"
   * forwards each chunk's text as it arrives, but only after that chunk itself has
   * passed the served-model identity and billing-metadata checks; the terminal
   * checks (final usage cost, stream completion, finish reason) still run before
   * the result is returned, so downstream admission — the client's verified-stream
   * completion contract — is unchanged, and a terminal failure still discards the
   * provisionally displayed text. The streaming chat router sets "incremental" only
   * for requests whose review decision does not require verification; every other
   * caller keeps the hold behavior.
   */
  streamRelease?: "hold-until-verified" | "incremental";
  /** Optional single required function contract. The provider must return exactly one matching tool call. */
  requiredTool?: OriginProviderRequiredTool;
}
export interface OriginProviderRoutingEvidence { requestedModel: string; servedModel: string; strategy: string; provider: string; region?: string; attempt: number; fallbackUsed: boolean; neurons?: number; }
/**
 * One executed route attempt inside a failover composite result. Results only ever carry
 * attempts that were actually executed; routes that were skipped before execution (for
 * example a missing token or stale evidence) are recorded on the error diagnostic instead.
 */
/**
 * The rate-limit state one provider response reported about itself
 * (Groq's `x-ratelimit-*` headers), captured verbatim as numbers: the
 * configured limits, what remained at that moment, and the provider's
 * own reset waits in seconds. Every field is optional because a
 * response may report only some of them; the snapshot exists at all
 * only when at least one field was reported. Counts only — a header
 * value is never carried as text.
 */
export interface OriginRateLimitSnapshot { limitRequests?: number; remainingRequests?: number; limitTokens?: number; remainingTokens?: number; resetRequestsSeconds?: number; resetTokensSeconds?: number; }
export type OriginProviderFindingsJsonRejectReason = "empty" | "not-json" | "schema";
/** Fixed-enum sub-shape of a findings-JSON rejection (2026-12-27);
 * never body-derived text, so a residual 502 stays attributable. */
export type OriginProviderFindingsJsonRejectDetail = "conclusion-missing" | "conclusion-empty" | "conclusion-non-string" | "no-object" | "broken-json" | "prose-refusal" | "prose-unstructured";
/** Plain-prose sub-shape adopted as the ordinary answer instead of
 * a not-json 502 (2027-01-01, PR #1995 structural fallback). Fixed
 * enum plus body length only; the body itself is the answer text. */
export type OriginProviderFindingsPlainTextFallbackDetail = "no-object" | "prose-unstructured";
export interface OriginProviderFindingsPlainTextFallback { detail: OriginProviderFindingsPlainTextFallbackDetail; responseBodyChars: number; /** True for prose-unstructured adoptions: countable separately from structured successes. */ unstructured?: boolean; }
export type OriginProviderEmptyResponseShape = "result-missing" | "response-empty" | "choices-empty" | "content-empty" | "content-non-string" | "stream-no-done" | "stream-empty";
export interface OriginProviderAttemptEvidence { providerId: string; modelId: string; outcome: "succeeded" | "availability-error" | "failed" | "skipped"; errorCode?: OriginProviderErrorCode; skipReason?: string; upstreamStatus?: number; upstreamErrorType?: string; upstreamErrorCode?: string; transportRequestCount?: number; durationMs?: number; rateLimitHit?: boolean; rateLimit?: OriginRateLimitSnapshot; modelAttempts?: readonly OriginProviderModelAttemptEvidence[]; finishReason?: string; usagePromptTokens?: number; usageCompletionTokens?: number; usageReasoningTokens?: number; completionLimitReached?: boolean; emptyResponseShape?: OriginProviderEmptyResponseShape; findingsJsonRejectReason?: OriginProviderFindingsJsonRejectReason; findingsJsonRejectDetail?: OriginProviderFindingsJsonRejectDetail; findingsJsonPlainTextFallbackDetail?: OriginProviderFindingsPlainTextFallbackDetail; findingsJsonUnstructured?: boolean; responseBodyChars?: number; }
/**
 * One model-level attempt inside a single route whose client rotates
 * between models internally (PR-A observation, design
 * SYNTHESIS_RELIABILITY_DESIGN_2026-11-27 §9 PR-A): the Groq route's
 * failover attempt evidence names only the route and its aggregate
 * transport count, so a rotation (120b rate-limited, then 20b served
 * or also limited) was previously indistinguishable from a single
 * model's failure — the round-6/7 records could not attribute a 429
 * to a model pool. Recording only: counts, codes and durations, never
 * payload text. `estimatedInputTokens` is the sending client's own
 * pre-send estimate for that model's request (an estimate by
 * construction, labelled as such), recorded so an over-ceiling
 * single request can be told apart from a drained window.
 */
export interface OriginProviderModelAttemptEvidence { modelId: string; outcome: "succeeded" | "availability-error" | "failed"; errorCode?: OriginProviderErrorCode; upstreamStatus?: number; durationMs?: number; transportRequestCount?: number; estimatedInputTokens?: number; rateLimit?: OriginRateLimitSnapshot; }
export interface OriginProviderExecutionResult { text: string; transportRequestCount?: number; actualCostUsd: 0; providerDataPolicy: OriginProviderDataPolicy; routingEvidence: OriginProviderRoutingEvidence; usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedTokens?: number; costUsd: 0; }; attempts?: readonly OriginProviderAttemptEvidence[]; rateLimit?: OriginRateLimitSnapshot; modelAttempts?: readonly OriginProviderModelAttemptEvidence[];
  /**
   * True when the answer text ended at the provider's output limit instead of
   * completing (PKG-2). The text is the verified partial answer: it passed
   * every billing/routing check exactly like a completed answer, and the
   * truncation is a fact about the text, so consumers surface it as a partial
   * answer with an explicit incomplete marker rather than discarding it as a
   * failure (the pre-PKG-2 behavior). Absent on every other route and result.
   */
  truncated?: boolean;
  /**
   * Set only when a findings-JSON request was answered in plain
   * prose and that prose was returned as the ordinary answer
   * instead of rejecting as not-json (2027-01-01). Recording only:
   * fixed-enum detail plus body length, never extra body text.
   * Absent on every JSON-rendered and ordinary-route result.
   */
  findingsJsonPlainTextFallback?: OriginProviderFindingsPlainTextFallback; }
export type OriginProviderErrorCode = "PROVIDER_NOT_CONFIGURED" | "PROVIDER_POLICY_VIOLATION" | "PROVIDER_COST_UNVERIFIED" | "PROVIDER_ROUTING_UNVERIFIED" | "PROVIDER_RATE_LIMITED" | "PROVIDER_UNAVAILABLE" | "PROVIDER_TIMEOUT" | "PROVIDER_INVALID_RESPONSE" | "PROVIDER_REQUIRED_TOOL_MISSING" | "PROVIDER_REQUIRED_TOOL_AMBIGUOUS" | "PROVIDER_REQUIRED_TOOL_INVALID" | "PROVIDER_REQUIRED_TOOL_ARGUMENTS_INVALID" | "PROVIDER_REQUIRED_TOOL_TRUNCATED" | "PROVIDER_TRANSPORT_UNVERIFIED" | "PROVIDER_INTERNAL_ERROR";
/**
 * How a streaming response failed its terminal validation, recorded by the
 * streaming executors that can tell the three apart: the stream ended without
 * its [DONE] terminator ("no-done"), no chunk ever named the served model
 * ("no-model"), or the stream terminated cleanly with the right model but
 * produced no answer text at all ("empty-content" — for reasoning-first
 * models, the signature of a completion budget spent entirely on reasoning).
 */
export type OriginProviderStreamFailure = "no-done" | "no-model" | "empty-content";
export interface OriginProviderDiagnostic { upstreamStatus?: number; upstreamErrorType?: string; upstreamErrorCode?: string; transportFailure?: "timeout" | "network"; transportRequestCount?: number; failoverAttempts?: readonly OriginProviderAttemptEvidence[]; streamFailure?: OriginProviderStreamFailure; finishReason?: string; usagePromptTokens?: number; usageCompletionTokens?: number; usageReasoningTokens?: number; completionLimitReached?: boolean; emptyResponseShape?: OriginProviderEmptyResponseShape; findingsJsonRejectReason?: OriginProviderFindingsJsonRejectReason; findingsJsonRejectDetail?: OriginProviderFindingsJsonRejectDetail; responseBodyChars?: number; rateLimit?: OriginRateLimitSnapshot; modelAttempts?: readonly OriginProviderModelAttemptEvidence[]; }

function safeProviderMessage(code: OriginProviderErrorCode): string {
  switch (code) {
    case "PROVIDER_NOT_CONFIGURED": return "利用可能な無料AIが設定されていません。";
    case "PROVIDER_RATE_LIMITED": return "無料AIの利用上限に達しました。";
    case "PROVIDER_TIMEOUT": return "無料AIがタイムアウトしました。";
    case "PROVIDER_UNAVAILABLE": return "無料AIを現在利用できません。";
    case "PROVIDER_INVALID_RESPONSE": return "無料AIから有効な応答を取得できません。";
    case "PROVIDER_REQUIRED_TOOL_MISSING": return "無料AIの必須ツール呼び出しを確認できません。";
    case "PROVIDER_REQUIRED_TOOL_AMBIGUOUS": return "無料AIの必須ツール呼び出しを一意に確認できません。";
    case "PROVIDER_REQUIRED_TOOL_INVALID": return "無料AIの必須ツール呼び出しが契約に適合しません。";
    case "PROVIDER_REQUIRED_TOOL_ARGUMENTS_INVALID": return "無料AIの必須ツール引数を確認できません。";
    case "PROVIDER_REQUIRED_TOOL_TRUNCATED": return "無料AIの必須ツール出力が完了しませんでした。";
    case "PROVIDER_COST_UNVERIFIED": return "無料実行の費用を確認できません。";
    case "PROVIDER_ROUTING_UNVERIFIED": return "許可された無料Provider/Modelの証跡を確認できません。";
    case "PROVIDER_TRANSPORT_UNVERIFIED": return "実際のProvider HTTP送信回数を確認できません。";
    case "PROVIDER_POLICY_VIOLATION": return "0ドル固定ポリシーに適合しない実行計画です。";
    case "PROVIDER_INTERNAL_ERROR": return "無料AIとの通信に失敗しました。";
    default: return "無料AIを現在利用できません。";
  }
}

export class OriginProviderError extends Error {
  constructor(public readonly code: OriginProviderErrorCode, _message: string, public readonly status: number, public readonly retryable: boolean, public readonly retryAfterSeconds?: number, public readonly diagnostic?: OriginProviderDiagnostic) {
    super(safeProviderMessage(code));
    this.name = "OriginProviderError";
  }
}

/**
 * Failure diagnostics that are safe to surface: the chat failure response body and
 * the server log line both carry exactly this shape. The internal
 * OriginProviderDiagnostic is metadata-only by convention, but its string fields
 * are populated from upstream payloads and multiple construction sites, so
 * anything client- or log-visible is rebuilt here from a whitelist — numbers,
 * this module's own error-code enum, route identifiers in their known shapes,
 * skip reasons in their known shapes, and upstream error codes/types reduced to
 * the providers' public vocabularies. Free-form upstream text (messages, bodies)
 * and anything shaped like a credential can never pass; the tests pin that down
 * with deliberately poisoned diagnostic values.
 */
export interface OriginProviderAttemptDiagnostic {
  providerId: string;
  modelId: string;
  outcome: OriginProviderAttemptEvidence["outcome"];
  errorCode?: OriginProviderErrorCode;
  skipReason?: string;
  upstreamStatus?: number;
  upstreamErrorType?: string;
  upstreamErrorCode?: string;
  transportRequestCount?: number;
  durationMs?: number;
  rateLimitHit?: boolean;
  rateLimit?: OriginRateLimitSnapshot;
  modelAttempts?: readonly OriginProviderModelAttemptEvidence[];
  finishReason?: string;
  usagePromptTokens?: number;
  usageCompletionTokens?: number;
  usageReasoningTokens?: number;
  completionLimitReached?: boolean;
  emptyResponseShape?: OriginProviderEmptyResponseShape;
  findingsJsonRejectReason?: OriginProviderFindingsJsonRejectReason;
  findingsJsonRejectDetail?: OriginProviderFindingsJsonRejectDetail;
  findingsJsonPlainTextFallbackDetail?: OriginProviderFindingsPlainTextFallbackDetail; findingsJsonUnstructured?: boolean;
  responseBodyChars?: number;
}

export interface OriginProviderFailureDiagnostic {
  upstreamStatus?: number;
  upstreamErrorType?: string;
  upstreamErrorCode?: string;
  transportFailure?: "timeout" | "network";
  transportRequestCount?: number;
  streamFailure?: OriginProviderStreamFailure;
  finishReason?: string;
  usagePromptTokens?: number;
  usageCompletionTokens?: number;
  usageReasoningTokens?: number;
  completionLimitReached?: boolean;
  emptyResponseShape?: OriginProviderEmptyResponseShape;
  findingsJsonRejectReason?: OriginProviderFindingsJsonRejectReason;
  findingsJsonRejectDetail?: OriginProviderFindingsJsonRejectDetail;
  responseBodyChars?: number;
  rateLimit?: OriginRateLimitSnapshot;
  failoverAttempts: OriginProviderAttemptDiagnostic[];
}

const ORIGIN_PROVIDER_ERROR_CODE_SET: ReadonlySet<string> = new Set([
  "PROVIDER_NOT_CONFIGURED", "PROVIDER_POLICY_VIOLATION", "PROVIDER_COST_UNVERIFIED",
  "PROVIDER_ROUTING_UNVERIFIED", "PROVIDER_RATE_LIMITED", "PROVIDER_UNAVAILABLE",
  "PROVIDER_TIMEOUT", "PROVIDER_INVALID_RESPONSE", "PROVIDER_REQUIRED_TOOL_MISSING",
  "PROVIDER_REQUIRED_TOOL_AMBIGUOUS", "PROVIDER_REQUIRED_TOOL_INVALID",
  "PROVIDER_REQUIRED_TOOL_ARGUMENTS_INVALID", "PROVIDER_REQUIRED_TOOL_TRUNCATED",
  "PROVIDER_TRANSPORT_UNVERIFIED", "PROVIDER_INTERNAL_ERROR",
]);

function safeUpstreamStatusValue(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 100 && Number(value) <= 599 ? Number(value) : undefined;
}

/**
 * The upstream error types that may be surfaced verbatim. Mirrors the allowlist
 * the trusted-answer proxy applies to the same field: OpenRouter's embedded
 * error vocabulary is small and public, everything else stays internal.
 */
export function safeOriginUpstreamErrorType(value: unknown): string | undefined {
  return typeof value === "string" && /^(?:rate_limit_exceeded|timeout|provider_overloaded|provider_unavailable)$/.test(value)
    ? value
    : undefined;
}

/**
 * A raw provider-issued error code that may be kept in diagnostics: Workers AI
 * numeric codes and OpenAI-style snake_case code tokens (Groq). Anything with
 * spaces, punctuation beyond "_", or free-form length is rejected, so an
 * upstream message sentence or an injected secret can never ride this field.
 * Used both when clients capture a code from an upstream payload and when the
 * failure summary below re-validates what it surfaces.
 */
export function safeOriginUpstreamErrorCode(value: unknown): string | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 && value <= 9_999_999_999 ? String(value) : undefined;
  }
  if (typeof value !== "string") return undefined;
  if (/^\d{1,10}$/.test(value)) return value;
  return /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : undefined;
}

/**
 * A provider finish_reason that may be kept in failure diagnostics: the
 * OpenAI-compatible completion vocabulary is small and public ("stop",
 * "length", "tool_calls", "content_filter", "function_call"), and anything
 * outside it — free-form text, injected content — is rejected, exactly like
 * the upstream error code above. Used both when clients capture a finish
 * reason from an upstream payload and when the failure summary below
 * re-validates what it surfaces.
 */
export function safeOriginFinishReason(value: unknown): string | undefined {
  return typeof value === "string" && /^(?:stop|length|tool_calls|content_filter|function_call)$/.test(value)
    ? value
    : undefined;
}

const ORIGIN_PROVIDER_STREAM_FAILURE_SET: ReadonlySet<string> = new Set(["no-done", "no-model", "empty-content"]);

function safeOriginStreamFailure(value: unknown): OriginProviderStreamFailure | undefined {
  return typeof value === "string" && ORIGIN_PROVIDER_STREAM_FAILURE_SET.has(value)
    ? value as OriginProviderStreamFailure
    : undefined;
}

const ORIGIN_PROVIDER_EMPTY_SHAPE_SET: ReadonlySet<string> = new Set(["result-missing", "response-empty", "choices-empty", "content-empty", "content-non-string", "stream-no-done", "stream-empty"]);
export function safeOriginEmptyResponseShape(value: unknown): OriginProviderEmptyResponseShape | undefined {
  return typeof value === "string" && ORIGIN_PROVIDER_EMPTY_SHAPE_SET.has(value) ? value as OriginProviderEmptyResponseShape : undefined;
}
const ORIGIN_PROVIDER_FINDINGS_REJECT_REASON_SET: ReadonlySet<string> = new Set(["empty", "not-json", "schema"]);
export function safeOriginFindingsJsonRejectReason(value: unknown): OriginProviderFindingsJsonRejectReason | undefined {
  return typeof value === "string" && ORIGIN_PROVIDER_FINDINGS_REJECT_REASON_SET.has(value) ? value as OriginProviderFindingsJsonRejectReason : undefined;
}
const ORIGIN_PROVIDER_FINDINGS_REJECT_DETAIL_SET: ReadonlySet<string> = new Set(["conclusion-missing", "conclusion-empty", "conclusion-non-string", "no-object", "broken-json", "prose-refusal", "prose-unstructured"]);
export function safeOriginFindingsJsonRejectDetail(value: unknown): OriginProviderFindingsJsonRejectDetail | undefined {
  return typeof value === "string" && ORIGIN_PROVIDER_FINDINGS_REJECT_DETAIL_SET.has(value) ? value as OriginProviderFindingsJsonRejectDetail : undefined;
}
export function safeOriginFindingsPlainTextFallbackDetail(value: unknown): OriginProviderFindingsPlainTextFallbackDetail | undefined {
  return value === "no-object" || value === "prose-unstructured" ? value : undefined;
}
function safeResponseBodyChars(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 10_000_000 ? Number(value) : undefined;
}
function safeUsageTokenCount(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 10_000_000 ? Number(value) : undefined;
}

function safeRouteIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9@][A-Za-z0-9@/_:.+-]{0,127}$/.test(value) ? value : undefined;
}

function safeSkipReason(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 128 && /^[a-z][a-z0-9-]*(?::[A-Za-z0-9_]+)?$/.test(value) ? value : undefined;
}

function safeTransportRequestCount(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 100_000 ? Number(value) : undefined;
}

function safeDurationMs(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 3_600_000 ? Number(value) : undefined;
}

function safeRateLimitCount(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000_000 ? Number(value) : undefined;
}

function safeRateLimitResetSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 86_400 ? value : undefined;
}

/**
 * Rebuilds a rate-limit snapshot from validated numbers only, for the
 * surfaced diagnostics: the internal snapshot is built from provider
 * headers at capture time, but anything log- or client-visible is
 * re-validated here exactly like the other diagnostic fields, so a
 * poisoned or malformed value can never ride the field.
 */
export function summarizeOriginRateLimitSnapshot(value: unknown): OriginRateLimitSnapshot | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const snapshot: OriginRateLimitSnapshot = {};
  const limitRequests = safeRateLimitCount(raw.limitRequests);
  if (limitRequests !== undefined) snapshot.limitRequests = limitRequests;
  const remainingRequests = safeRateLimitCount(raw.remainingRequests);
  if (remainingRequests !== undefined) snapshot.remainingRequests = remainingRequests;
  const limitTokens = safeRateLimitCount(raw.limitTokens);
  if (limitTokens !== undefined) snapshot.limitTokens = limitTokens;
  const remainingTokens = safeRateLimitCount(raw.remainingTokens);
  if (remainingTokens !== undefined) snapshot.remainingTokens = remainingTokens;
  const resetRequestsSeconds = safeRateLimitResetSeconds(raw.resetRequestsSeconds);
  if (resetRequestsSeconds !== undefined) snapshot.resetRequestsSeconds = resetRequestsSeconds;
  const resetTokensSeconds = safeRateLimitResetSeconds(raw.resetTokensSeconds);
  if (resetTokensSeconds !== undefined) snapshot.resetTokensSeconds = resetTokensSeconds;
  return Object.keys(snapshot).length > 0 ? snapshot : undefined;
}

/**
 * Whitelist reduction for one model-level attempt record (PR-A): the
 * same discipline as the route-level summary — model identifiers in
 * their known shape, this module's error-code enum, bounded counts
 * and durations, and the rate-limit snapshot reduced by its own
 * summarizer. Anything else is dropped, never passed through.
 */
function summarizeOriginProviderModelAttempt(
  attempt: OriginProviderModelAttemptEvidence,
): OriginProviderModelAttemptEvidence | null {
  if (!attempt || typeof attempt !== "object") return null;
  const modelId = safeRouteIdentifier(attempt.modelId);
  if (!modelId) return null;
  if (!["succeeded", "availability-error", "failed"].includes(attempt.outcome)) return null;
  const summary: OriginProviderModelAttemptEvidence = { modelId, outcome: attempt.outcome };
  if (attempt.errorCode && ORIGIN_PROVIDER_ERROR_CODE_SET.has(attempt.errorCode)) summary.errorCode = attempt.errorCode;
  const upstreamStatus = safeUpstreamStatusValue(attempt.upstreamStatus);
  if (upstreamStatus !== undefined) summary.upstreamStatus = upstreamStatus;
  const durationMs = safeDurationMs(attempt.durationMs);
  if (durationMs !== undefined) summary.durationMs = durationMs;
  const transportRequestCount = safeTransportRequestCount(attempt.transportRequestCount);
  if (transportRequestCount !== undefined) summary.transportRequestCount = transportRequestCount;
  const estimatedInputTokens = safeTransportRequestCount(attempt.estimatedInputTokens);
  if (estimatedInputTokens !== undefined) summary.estimatedInputTokens = estimatedInputTokens;
  const rateLimit = summarizeOriginRateLimitSnapshot(attempt.rateLimit);
  if (rateLimit) summary.rateLimit = rateLimit;
  return summary;
}

function summarizeOriginProviderModelAttempts(
  attempts: readonly OriginProviderModelAttemptEvidence[] | undefined,
): OriginProviderModelAttemptEvidence[] | undefined {
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  const summaries: OriginProviderModelAttemptEvidence[] = [];
  for (const attempt of attempts.slice(0, 8)) {
    const summarized = summarizeOriginProviderModelAttempt(attempt);
    if (summarized) summaries.push(summarized);
  }
  return summaries.length > 0 ? summaries : undefined;
}

function summarizeOriginProviderAttempt(attempt: OriginProviderAttemptEvidence): OriginProviderAttemptDiagnostic | null {
  if (!attempt || typeof attempt !== "object") return null;
  const providerId = safeRouteIdentifier(attempt.providerId);
  const modelId = safeRouteIdentifier(attempt.modelId);
  if (!providerId || !modelId) return null;
  if (!["succeeded", "availability-error", "failed", "skipped"].includes(attempt.outcome)) return null;
  const summary: OriginProviderAttemptDiagnostic = { providerId, modelId, outcome: attempt.outcome };
  if (attempt.errorCode && ORIGIN_PROVIDER_ERROR_CODE_SET.has(attempt.errorCode)) summary.errorCode = attempt.errorCode;
  const skipReason = safeSkipReason(attempt.skipReason);
  if (skipReason) summary.skipReason = skipReason;
  const upstreamStatus = safeUpstreamStatusValue(attempt.upstreamStatus);
  if (upstreamStatus !== undefined) summary.upstreamStatus = upstreamStatus;
  const upstreamErrorType = safeOriginUpstreamErrorType(attempt.upstreamErrorType);
  if (upstreamErrorType) summary.upstreamErrorType = upstreamErrorType;
  const upstreamErrorCode = safeOriginUpstreamErrorCode(attempt.upstreamErrorCode);
  if (upstreamErrorCode) summary.upstreamErrorCode = upstreamErrorCode;
  const transportRequestCount = safeTransportRequestCount(attempt.transportRequestCount);
  if (transportRequestCount !== undefined) summary.transportRequestCount = transportRequestCount;
  const durationMs = safeDurationMs(attempt.durationMs);
  if (durationMs !== undefined) summary.durationMs = durationMs;
  if (typeof attempt.rateLimitHit === "boolean") summary.rateLimitHit = attempt.rateLimitHit;
  const rateLimit = summarizeOriginRateLimitSnapshot(attempt.rateLimit);
  if (rateLimit) summary.rateLimit = rateLimit;
  const finishReason = safeOriginFinishReason(attempt.finishReason);
  if (finishReason) summary.finishReason = finishReason;
  const usagePromptTokens = safeUsageTokenCount(attempt.usagePromptTokens);
  if (usagePromptTokens !== undefined) summary.usagePromptTokens = usagePromptTokens;
  const usageCompletionTokens = safeUsageTokenCount(attempt.usageCompletionTokens);
  if (usageCompletionTokens !== undefined) summary.usageCompletionTokens = usageCompletionTokens;
  const usageReasoningTokens = safeUsageTokenCount(attempt.usageReasoningTokens);
  if (usageReasoningTokens !== undefined) summary.usageReasoningTokens = usageReasoningTokens;
  if (typeof attempt.completionLimitReached === "boolean") summary.completionLimitReached = attempt.completionLimitReached;
  const emptyResponseShape = safeOriginEmptyResponseShape(attempt.emptyResponseShape);
  if (emptyResponseShape) summary.emptyResponseShape = emptyResponseShape;
  const findingsJsonRejectReason = safeOriginFindingsJsonRejectReason(attempt.findingsJsonRejectReason);
  if (findingsJsonRejectReason) summary.findingsJsonRejectReason = findingsJsonRejectReason;
  const findingsJsonRejectDetail = safeOriginFindingsJsonRejectDetail(attempt.findingsJsonRejectDetail);
  if (findingsJsonRejectDetail) summary.findingsJsonRejectDetail = findingsJsonRejectDetail;
  const findingsJsonPlainTextFallbackDetail = safeOriginFindingsPlainTextFallbackDetail(attempt.findingsJsonPlainTextFallbackDetail);
  if (findingsJsonPlainTextFallbackDetail) summary.findingsJsonPlainTextFallbackDetail = findingsJsonPlainTextFallbackDetail;
  if (typeof attempt.findingsJsonUnstructured === "boolean") summary.findingsJsonUnstructured = attempt.findingsJsonUnstructured;
  const responseBodyChars = safeResponseBodyChars(attempt.responseBodyChars);
  if (responseBodyChars !== undefined) summary.responseBodyChars = responseBodyChars;
  const modelAttempts = summarizeOriginProviderModelAttempts(attempt.modelAttempts);
  if (modelAttempts) summary.modelAttempts = modelAttempts;
  return summary;
}

/**
 * Total character count of one provider request's instruction plus
 * message contents (PR-A observation): the size the sending routes
 * actually carry, recorded by the synthesis callers so a slow or
 * rejected dispatch can be attributed to its payload size from the
 * response record alone. Counts only — the text itself is never
 * recorded.
 */
export function measureOriginProviderRequestChars(request: OriginProviderExecutionRequest): number {
  let chars = typeof request.systemInstruction === "string" ? request.systemInstruction.length : 0;
  for (const message of request.messages ?? []) {
    if (typeof message?.content === "string") chars += message.content.length;
  }
  return chars;
}

/**
 * Whitelisted summaries of a SUCCESSFUL execution's recorded attempts
 * (round-6 measure 6-1a, ANSWER_STATISTICS_ROUND6_DIAGNOSIS_2026-11-27
 * §5 item 1(a)): the same reduction the failure diagnostic applies,
 * reused for results that did not throw. Before this existed, the
 * synthesis attempt record (synthesisProviderAttempts) was populated
 * only from failure diagnostics, so a synthesis that succeeded — the
 * population whose route/model/duration distribution decides the
 * attempt-budget calibration — left no record at all: the round-6
 * probes could measure the 25s timeouts but not a single successful
 * Cloudflare duration. Callers record these summaries for every
 * synthesis execution, adopted or not, so the success-duration
 * distribution is measurable from responses exactly like the failure
 * breakdown is.
 */
export function summarizeOriginProviderAttempts(
  attempts: readonly OriginProviderAttemptEvidence[] | undefined,
): OriginProviderAttemptDiagnostic[] {
  if (!Array.isArray(attempts)) return [];
  const summaries: OriginProviderAttemptDiagnostic[] = [];
  for (const attempt of attempts) {
    const summarized = summarizeOriginProviderAttempt(attempt);
    if (summarized) summaries.push(summarized);
  }
  return summaries;
}

/**
 * Builds the surfaced failure diagnostic for one provider error: the surfaced
 * error's own upstream metadata plus every recorded failover attempt, each
 * reduced to the whitelist above. The result is plain JSON-safe data, so the
 * chat routers can embed it in the failure response and serialize it into the
 * log line (where nested objects previously collapsed to "[Object]").
 */
export function buildOriginProviderFailureDiagnostic(error: OriginProviderError): OriginProviderFailureDiagnostic {
  const diagnostic = error.diagnostic;
  const summary: OriginProviderFailureDiagnostic = { failoverAttempts: [] };
  const upstreamStatus = safeUpstreamStatusValue(diagnostic?.upstreamStatus);
  if (upstreamStatus !== undefined) summary.upstreamStatus = upstreamStatus;
  const upstreamErrorType = safeOriginUpstreamErrorType(diagnostic?.upstreamErrorType);
  if (upstreamErrorType) summary.upstreamErrorType = upstreamErrorType;
  const upstreamErrorCode = safeOriginUpstreamErrorCode(diagnostic?.upstreamErrorCode);
  if (upstreamErrorCode) summary.upstreamErrorCode = upstreamErrorCode;
  if (diagnostic?.transportFailure === "timeout" || diagnostic?.transportFailure === "network") {
    summary.transportFailure = diagnostic.transportFailure;
  }
  const transportRequestCount = safeTransportRequestCount(diagnostic?.transportRequestCount);
  if (transportRequestCount !== undefined) summary.transportRequestCount = transportRequestCount;
  const streamFailure = safeOriginStreamFailure(diagnostic?.streamFailure);
  if (streamFailure) summary.streamFailure = streamFailure;
  const finishReason = safeOriginFinishReason(diagnostic?.finishReason);
  if (finishReason) summary.finishReason = finishReason;
  const usagePromptTokens = safeUsageTokenCount(diagnostic?.usagePromptTokens);
  if (usagePromptTokens !== undefined) summary.usagePromptTokens = usagePromptTokens;
  const usageCompletionTokens = safeUsageTokenCount(diagnostic?.usageCompletionTokens);
  if (usageCompletionTokens !== undefined) summary.usageCompletionTokens = usageCompletionTokens;
  const usageReasoningTokens = safeUsageTokenCount(diagnostic?.usageReasoningTokens);
  if (usageReasoningTokens !== undefined) summary.usageReasoningTokens = usageReasoningTokens;
  if (typeof diagnostic?.completionLimitReached === "boolean") summary.completionLimitReached = diagnostic.completionLimitReached;
  const emptyResponseShape = safeOriginEmptyResponseShape(diagnostic?.emptyResponseShape);
  if (emptyResponseShape) summary.emptyResponseShape = emptyResponseShape;
  const findingsJsonRejectReason = safeOriginFindingsJsonRejectReason(diagnostic?.findingsJsonRejectReason);
  if (findingsJsonRejectReason) summary.findingsJsonRejectReason = findingsJsonRejectReason;
  const findingsJsonRejectDetail = safeOriginFindingsJsonRejectDetail(diagnostic?.findingsJsonRejectDetail);
  if (findingsJsonRejectDetail) summary.findingsJsonRejectDetail = findingsJsonRejectDetail;
  const responseBodyChars = safeResponseBodyChars(diagnostic?.responseBodyChars);
  if (responseBodyChars !== undefined) summary.responseBodyChars = responseBodyChars;
  const rateLimit = summarizeOriginRateLimitSnapshot(diagnostic?.rateLimit);
  if (rateLimit) summary.rateLimit = rateLimit;
  if (Array.isArray(diagnostic?.failoverAttempts)) {
    for (const attempt of diagnostic.failoverAttempts) {
      const summarized = summarizeOriginProviderAttempt(attempt);
      if (summarized) summary.failoverAttempts.push(summarized);
    }
  }
  return summary;
}

export type OriginFetch = typeof fetch;
const RETRY: readonly number[] = [700, 1_800];
const MAX_PROVIDER_TOTAL_BUDGET_MS = 60_000;
const MAX_PROVIDER_REQUEST_TIMEOUT_MS = 52_000;
/**
 * Bounded continuation for length-limited answers (PKG-2): the first request
 * plus up to this many continuation requests, so one answer costs at most 3
 * provider requests. Continuation is deliberately VISIBLE usage — every extra
 * request consumes the free daily quota exactly like a new question (route 1
 * allows 50 requests/day; one continuation equals one question). When the
 * segments still end at the limit after this many requests, the accumulated
 * partial answer is returned flagged as truncated instead of being discarded.
 * The measurement track (PKG-9) records how often this budget is consumed.
 */
const MAX_SEGMENTS = 3;
const MAX_TOOL_SCHEMA_BYTES = 32 * 1024;
const MAX_TOOL_ARGUMENT_BYTES = 256 * 1024;
const REQUIRED_TOOL_REASONING = { effort: "minimal", exclude: true } as const;
export const ALLOWED_ZERO_COST_PROVIDERS = ["openrouter"] as const;
export type AllowedZeroCostProvider = (typeof ALLOWED_ZERO_COST_PROVIDERS)[number];
export const ALLOWED_ZERO_COST_MODELS = { openrouter: [ORIGIN_OPENROUTER_FREE_MODEL] } as const;
const OPENROUTER_CANONICAL_SERVED_MODEL = ORIGIN_OPENROUTER_FREE_MODEL.replace(/:free$/, "");
const IDS: Record<string, AllowedZeroCostProvider> = { OpenRouter: "openrouter", "openrouter-free": "openrouter" };
export function resetOriginProviderCooldownForTests(): void { /* retained for test compatibility; cooldown circuit was removed */ }
const pid = (value: unknown): AllowedZeroCostProvider | null => {
  if (typeof value !== "string") return null;
  return IDS[value] ?? (ALLOWED_ZERO_COST_PROVIDERS.includes(value as AllowedZeroCostProvider) ? value as AllowedZeroCostProvider : null);
};
const allowed = (provider: AllowedZeroCostProvider, model: unknown): model is string => typeof model === "string" && ((ALLOWED_ZERO_COST_MODELS[provider] as readonly string[]).includes(model) || (provider === "openrouter" && model === OPENROUTER_CANONICAL_SERVED_MODEL));
function fail(message: string, code: OriginProviderErrorCode = "PROVIDER_POLICY_VIOLATION"): never { throw new OriginProviderError(code, message, 502, false); }
function zero(value: unknown, field: string): asserts value is 0 {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${field} を検証できません。`, "PROVIDER_COST_UNVERIFIED");
  if (value !== 0 || !Object.is(value, 0)) fail(`${field} が厳密な$0ポリシーを満たしません。`, "PROVIDER_POLICY_VIOLATION");
}
function nonzeroIfPresent(value: unknown, field: string): void {
  if (value === undefined || value === null) return;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) fail(`${field} を検証できません。`, "PROVIDER_COST_UNVERIFIED");
  if (numeric !== 0 || !Object.is(numeric, 0)) fail(`${field} が厳密な$0ポリシーを満たしません。`, "PROVIDER_POLICY_VIOLATION");
}
function assertBillingMetadata(payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  const data = payload as { billing_tier?: unknown; is_free?: unknown; pricing?: { prompt?: unknown; completion?: unknown }; usage?: { cost_details?: { upstream_inference_cost?: unknown }; is_byok?: unknown } };
  if (data.billing_tier !== undefined && String(data.billing_tier).toLowerCase() !== "free") fail("有料の課金ティアが検出されました。", "PROVIDER_POLICY_VIOLATION");
  if (data.is_free === false) fail("無料モデルではない証跡が検出されました。", "PROVIDER_POLICY_VIOLATION");
  nonzeroIfPresent(data.pricing?.prompt, "pricing.prompt");
  nonzeroIfPresent(data.pricing?.completion, "pricing.completion");
  nonzeroIfPresent(data.usage?.cost_details?.upstream_inference_cost, "usage.cost_details.upstream_inference_cost");
  if (data.usage?.is_byok !== false) fail("is_byok=false の明示的な証跡がないため遮断しました。", "PROVIDER_POLICY_VIOLATION");
}
export function assertOriginZeroCostExecutionResult(result: OriginProviderExecutionResult, expectedModel?: string, expectedProvider?: string): void {
  if (!result || typeof result !== "object") fail("実行結果を検証できません。", "PROVIDER_COST_UNVERIFIED");
  zero(result.actualCostUsd, "actualCostUsd");
  zero(result.usage?.costUsd, "usage.costUsd");
  if (!Number.isSafeInteger(result.transportRequestCount) || Number(result.transportRequestCount) < 1) {
    fail("実際のProvider HTTP送信回数を確認できません。", "PROVIDER_TRANSPORT_UNVERIFIED");
  }
  const evidence = result.routingEvidence;
  const provider = pid(evidence?.provider);
  if (!evidence || !provider || !allowed(provider, evidence.servedModel)) fail("許可された無料Provider/Modelの証跡を確認できません。", "PROVIDER_ROUTING_UNVERIFIED");
  if (expectedModel && evidence.requestedModel !== expectedModel) fail("要求モデルが一致しません。", "PROVIDER_ROUTING_UNVERIFIED");
  if (evidence.attempt !== 1) fail("不正な試行番号です。", "PROVIDER_ROUTING_UNVERIFIED");
  const validStrategy = evidence.strategy === "adaptive-primary";
  const validFallback = evidence.fallbackUsed === false;
  const validServedModel = evidence.requestedModel === evidence.servedModel || evidence.servedModel === OPENROUTER_CANONICAL_SERVED_MODEL;
  if (!validStrategy || !validFallback || !validServedModel) fail("Provider fallback またはPrimary証跡が不正です。", "PROVIDER_ROUTING_UNVERIFIED");
  if (expectedProvider && pid(expectedProvider) !== provider) fail("Providerが一致しません。", "PROVIDER_ROUTING_UNVERIFIED");
}
/**
 * Analyzer chunk calls (design AGENT_BASEL_BUDGET_FLOOR_DESIGN_
 * 2026-11-27): the completion budget is floored at this many tokens
 * for requests marked `analyzerChunkRequest`, on both routes that
 * read the mark (Cloudflare and Groq). The Basel failure
 * (diagnosis 2026-11-26) was this arithmetic: the plan budget for
 * the classified task type is 2,400, the pre-packing chunk-0 answer
 * body alone measured ≈2,043 tokens, and ≈350 remained for the
 * reasoning the reasoning-first models spend first — the response
 * came back empty. Two measures already bound that shape: the
 * deterministic packing caps the PRIMARY table's estimated output
 * per chunk at 1,200 tokens (agentAttachmentData.ts), and route 3
 * sends analyzer chunks with reasoning_effort "low". What they do
 * not cover is the residual this floor exists for: chunks the
 * packing does not budget (reference and parameter chunks are
 * character-packed, so a dense one can still demand a ≈2,000-token
 * body), estimator error between the packing estimate and the
 * actual output, reasoning variance above the packed margin
 * (2,400 − 1,200), and route 2, which has no reasoning-effort
 * bound at all. The floor sizes from the original measurement —
 * the body (2,043) plus ≈2,750 of reasoning headroom — kept ≈600
 * under the observed Groq TPM headroom (8,000 − ≈2,582 input
 * ≈ 5,418) so estimator error cannot push the request over the
 * provider's own tokens/minute enforcement. Unlike the Groq deck
 * floor, no input trim guarantees this floor: chunk payloads are
 * data and must be sent verbatim, so on route 3 the TPM clamp
 * remains the binding cap, and the preflight skip still applies
 * unchanged when headroom is short. The floor is a cap, not a
 * target: generation stops when the answer completes.
 */
export const ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS = 4_800;
/**
 * Dedicated completion budget for the review/security lightweight
 * route (2026-12-26, E-05 timeout structure fix). At the reduced
 * input (estimated ≈3,697 tokens, test-fixed ceiling 4,000) the
 * restored 4,096 cap let reasoning generation run past the 90s
 * route timeout (HTTP 504, no body). The necessary review answer
 * is short, so the cap drops to 2,048 — generation time scales
 * roughly with the cap — paired with the total-volume contract in
 * the lightweight instruction (five sections together, about
 * 1,200 tokens). This is a ceiling for the route: the explicit-
 * detail raise below must not lift review past it, or the timeout
 * shape returns. (The earlier 2,560 cap failed at 9,082 input
 * tokens; that condition no longer holds.)
 */
export const ORIGIN_REVIEW_SECURITY_COMPLETION_BUDGET_TOKENS = 2_048;
/**
 * Completion budget for one split-review unit (design
 * E05_SPLIT_WIRING_DESIGN_2026-12-26 section 4: at most 5 findings as
 * JSON per unit). Must equal
 * ORIGIN_SPLIT_REVIEW_BUDGET.maxOutputTokensPerBatch in
 * originSplitReview.ts; a wiring test pins the two together so the
 * planner's neuron estimate cannot drift from the sent cap.
 */
export const ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS = 1_024;
export function originCompletionTokenBudget(taskType: OriginExecutionPlan["taskType"], requiredTool = false): number {
  if (requiredTool) return 8192;
  switch (taskType) {
    case "implementation": case "documentation": return 6144;
    // "test" sits in the 4,096 band, not the 2,400 default (answer-
    // length audit 2026-11-29): classifyTask lands ordinary chat
    // questions that merely mention verification/testing words (検証・
    // テスト) on this type, and the 2,400 default then silently
    // clipped answers whose classified siblings (review etc.) received
    // 4,096 for the same work. The correction is made here, on the
    // budget side, so the classifier's routing semantics — which other
    // consumers read — are untouched.
    // E-05 timeout structure fix (2026-12-26): see
    // ORIGIN_REVIEW_SECURITY_COMPLETION_BUDGET_TOKENS above.
    case "review": case "security": return ORIGIN_REVIEW_SECURITY_COMPLETION_BUDGET_TOKENS;
    case "research": case "architecture": case "current-information": case "operations": case "ux": case "test": return 4096;
    default: return 2400;
  }
}
/**
 * Source-count threshold and budget floor for the grounded-research
 * synthesis (answer-length audit 2026-11-29, item 6): at this many
 * sources the synthesis prompt carries enough cited material that
 * the 4,096 band no longer leaves room to reconcile and finish, so
 * the budget rises one band to 6,144 — the same band implementation
 * and documentation already use. A cap, not a target.
 */
export const ORIGIN_SYNTHESIS_RICH_SOURCE_COUNT = 6;
export const ORIGIN_SYNTHESIS_RICH_SOURCE_BUDGET_TOKENS = 6144;
/**
 * Explicit-detail budget raise (answer-length audit 2026-11-29,
 * item 3): when the user's latest message explicitly asks for detail
 * (詳しく・詳細・くわしく), explanation/comparison task types rise
 * one band to 6,144. Short factual lookups are excluded twice over:
 * their types are not in the eligible set, and without an explicit
 * detail request nothing changes at all. A cap, not a target:
 * generation still stops when the answer completes.
 */
export const ORIGIN_DETAIL_REQUEST_BUDGET_TOKENS = 6144;
// "review" is deliberately absent: its dedicated 2,048 ceiling
// (ORIGIN_REVIEW_SECURITY_COMPLETION_BUDGET_TOKENS) is what keeps
// the lightweight route inside the 90s timeout, so an explicit
// detail request must not lift it back to 6,144.
const ORIGIN_DETAIL_BOOST_TASK_TYPES: ReadonlySet<OriginExecutionPlan["taskType"]> = new Set([
  "research",
  "architecture",
  "ux",
]);
const ORIGIN_DETAIL_REQUEST_PATTERN = /詳しく|詳細|くわしく/;
/**
 * Deterministic explicit-detail detection: only the LATEST user
 * message counts, so a detail request made earlier in a conversation
 * does not keep inflating later, unrelated turns.
 */
export function originExplicitDetailRequested(messages: readonly OriginChatMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") return ORIGIN_DETAIL_REQUEST_PATTERN.test(messages[index].content);
  }
  return false;
}
/**
 * The completion budget for one concrete request: the task-type
 * budget of originCompletionTokenBudget, raised by the two
 * request-level rules above (rich-source synthesis floor, explicit-
 * detail raise). Executors that send a chat or synthesis request
 * read the budget through here so the rules apply identically on
 * every production route; the route-specific floors (analyzer chunk,
 * deck) still apply on top at their own sites. A synthesis request
 * (synthesisSourceCount set) is governed by the source-count rule
 * only: its single message is a built prompt, not a user turn, so
 * the detail keyword rule must not read it.
 */
/**
 * DR-P10 stage 2 trigger (defect register §9): the expansion
 * generation runs only when ALL of these hold — the task type is in
 * the same eligible set as the #1600 budget raise, the latest user
 * message explicitly requests detail, and the finished answer is far
 * below the instruction's floor (less than half of
 * ORIGIN_DETAIL_TARGET_MIN_CHARS — "大きく下回る"). The narrow
 * trigger bounds the extra generation's token spend to the cases
 * stage 1 demonstrably did not fix.
 */
export const ORIGIN_DETAIL_EXPANSION_TRIGGER_CHARS = 600;

/**
 * An explicit brevity / length instruction in the latest user
 * message ("200字以内に短くして", "簡潔に", "要約して") overrides any
 * detail expansion: the user's own form specification wins, exactly
 * as the stage-1 instruction itself states. This also keeps the
 * detail keyword inside SUPPLIED material (a quoted 「詳細料金は…」
 * in a text to rewrite) from triggering expansion on a shortening
 * request.
 */
const ORIGIN_BREVITY_REQUEST_PATTERN = /短く|簡潔|要約|字以内|文字以内|以内に|brief|concise|summar/i;

export function originExplicitBrevityRequested(messages: readonly OriginChatMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") return ORIGIN_BREVITY_REQUEST_PATTERN.test(messages[index].content);
  }
  return false;
}

// Expansion eligibility is deliberately separate from the budget
// boost set above: review keeps its 2,048 ceiling (no boost), but a
// far-too-short explicit-detail answer classified as review (the
// DR-P10 explainer shape) still gets its one expansion generation,
// itself capped by the same request budget.
const ORIGIN_DETAIL_EXPANSION_TASK_TYPES: ReadonlySet<OriginExecutionPlan["taskType"]> = new Set([
  ...ORIGIN_DETAIL_BOOST_TASK_TYPES,
  "review",
]);

export function originDetailExpansionRequired(
  taskType: OriginExecutionPlan["taskType"],
  messages: readonly OriginChatMessage[],
  answerText: string,
): boolean {
  if (!ORIGIN_DETAIL_EXPANSION_TASK_TYPES.has(taskType)) return false;
  if (!originExplicitDetailRequested(messages)) return false;
  if (originExplicitBrevityRequested(messages)) return false;
  return answerText.trim().length < ORIGIN_DETAIL_EXPANSION_TRIGGER_CHARS;
}

export function originRequestCompletionBudget(request: OriginProviderExecutionRequest): number {
  // A split-review unit is capped at the unit budget on every route,
  // so a misrouted unit can never expand to the task-type band, the
  // rich-source floor, or the explicit-detail raise.
  if (request.splitReviewUnitRequest === true) {
    return ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS;
  }
  const base = originCompletionTokenBudget(request.plan.taskType, Boolean(request.requiredTool));
  if (request.requiredTool) return base;
  // 2026-12-31 short-answer 502 fix: the 2,048 review/security
  // ceiling belongs to the genuine findings-JSON route only.
  // classifyTask defaults keyword-less ordinary questions to
  // "review"; keeping the ceiling for them (compressed instruction,
  // thinking unsuppressed) would swap the not-json rejection for a
  // length-empty one, so they return to the ordinary 4,096 band.
  if ((request.plan.taskType === "review" || request.plan.taskType === "security")
    && typeof request.synthesisSourceCount !== "number") {
    const lastUserMessage = [...request.messages].reverse()
      .find((message) => message.role === "user")?.content;
    if (!isOriginGenuineReviewFindingsRequest(lastUserMessage)) {
      return Math.max(base, 4096);
    }
  }
  if (typeof request.synthesisSourceCount === "number") {
    return request.synthesisSourceCount >= ORIGIN_SYNTHESIS_RICH_SOURCE_COUNT
      ? Math.max(base, ORIGIN_SYNTHESIS_RICH_SOURCE_BUDGET_TOKENS)
      : base;
  }
  if (ORIGIN_DETAIL_BOOST_TASK_TYPES.has(request.plan.taskType) && originExplicitDetailRequested(request.messages)) {
    return Math.max(base, ORIGIN_DETAIL_REQUEST_BUDGET_TOKENS);
  }
  return base;
}
const msgs = (messages: OriginChatMessage[], systemInstruction: string) => [
  { role: "system", content: sanitizePreEgress(systemInstruction) },
  ...messages.map((message) => ({ role: message.role === "user" ? "user" : "assistant", content: sanitizePreEgress(message.content) })),
];
const text = (content: unknown): string => {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string").map((part) => String((part as { text: string }).text).trim()).filter(Boolean).join("\n\n").trim();
};
/**
 * Joins a truncated answer with its continuation, removing the overlap
 * when the continuation repeats the tail of the partial text. Used by
 * the segment-continuation loop below and exported for the streaming
 * router's deck-path continuation (DOCUMENT_WAVE2 §4 unit 3), which
 * follows the same precedent.
 */
export function mergeContinuation(previous: string, continuation: string): string {
  const left = previous.trimEnd();
  const right = continuation.trimStart();
  for (let length = Math.min(left.length, right.length, 500); length >= 20; length -= 1) if (left.slice(-length) === right.slice(0, length)) return `${left}${right.slice(length)}`.trim();
  return `${left}\n\n${right}`.trim();
}
const retryAfter = (value: string | null): number | undefined => {
  if (!value) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return Math.ceil(numeric);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(1, Math.ceil((timestamp - Date.now()) / 1000)) : undefined;
};
/**
 * Rebuilds an http()-classified error keeping its status/transport diagnostic
 * while also recording the upstream's embedded error type, so a 429 caused by
 * rate_limit_exceeded stays distinguishable in failure diagnostics from a bare
 * HTTP 429.
 */
function withUpstreamErrorType(error: OriginProviderError, errorType: unknown): OriginProviderError {
  if (typeof errorType !== "string" || errorType.length === 0) return error;
  return new OriginProviderError(error.code, error.message, error.status, error.retryable, error.retryAfterSeconds, { ...error.diagnostic, upstreamErrorType: errorType });
}

function http(status: number, retryAfterSeconds?: number): OriginProviderError {
  const diagnostic = { upstreamStatus: status };
  if (status === 401) return new OriginProviderError("PROVIDER_NOT_CONFIGURED", "Provider認証情報を確認できません。", 401, false, undefined, diagnostic);
  if (status === 402) return new OriginProviderError("PROVIDER_POLICY_VIOLATION", "無料実行として確認できない課金状態です。", 502, false, undefined, diagnostic);
  if (status === 429) return new OriginProviderError("PROVIDER_RATE_LIMITED", "無料AIの利用上限に達しました。", 429, false, retryAfterSeconds, diagnostic);
  if (status === 400 || status === 404 || status === 422) return new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, false, undefined, diagnostic);
  if (status === 408 || status === 504) return new OriginProviderError("PROVIDER_TIMEOUT", "無料AIがタイムアウトしました。", 504, true, undefined, diagnostic);
  return new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true, undefined, diagnostic);
}
async function json(response: Response): Promise<unknown> {
  try { return await response.json(); }
  catch { throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true); }
}
async function request(fetchImpl: OriginFetch, input: RequestInfo | URL, init: RequestInit, timeoutMs: number, transport: { count: number }): Promise<Response> {
  const deadline = Date.now() + MAX_PROVIDER_TOTAL_BUDGET_MS;
  let last: unknown;
  for (let index = 0; index < 3; index += 1) {
    if (index) {
      const delay = RETRY[index - 1];
      if (Date.now() + delay >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    const attemptTimeout = Math.max(1, Math.min(timeoutMs, remaining, 18_000));
    const timer = setTimeout(() => controller.abort(), attemptTimeout);
    try {
      transport.count += 1;
      const response = await fetchImpl(input, { ...init, signal: controller.signal });
      if ([401, 402, 403, 429].includes(response.status)) {
        if (response.status === 403) return response;
        throw http(response.status, retryAfter(response.headers.get("Retry-After")));
      }
      if (response.status === 404) return response;
      if (![408, 500, 502, 503, 504].includes(response.status)) return response;
      last = http(response.status, retryAfter(response.headers.get("Retry-After")));
    } catch (error) {
      if (error instanceof OriginProviderError) {
        if (!error.retryable || index === 2 || Date.now() >= deadline) throw error;
        last = error;
      } else {
        last = error;
      }
      if (index === 2 || Date.now() >= deadline) break;
    } finally { clearTimeout(timer); }
  }
  if (last instanceof OriginProviderError) throw last;
  throw new OriginProviderError("PROVIDER_TIMEOUT", "無料AIとの通信に失敗しました。", 504, true);
}
function validate(plan: OriginExecutionPlan): void {
  const provider = pid(plan.providerId);
  if (!plan.freeOnly || plan.estimatedCostUsd !== 0 || plan.providerDataPolicy.allowProviderFallbacks !== false || plan.providerDataPolicy.dataCollection !== "deny" || plan.providerDataPolicy.requireZeroDataRetention !== true || !provider || !allowed(provider, plan.modelId)) throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "0ドル・ZDR固定ポリシーに適合しない実行計画です。", 400, false);
}
function validateRequiredTool(tool: OriginProviderRequiredTool | undefined): void {
  if (!tool) return;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || typeof tool.description !== "string" || !tool.description || tool.description.length > 1000 || !tool.parameters || typeof tool.parameters !== "object" || Array.isArray(tool.parameters)) fail("必須ツール契約が不正です。", "PROVIDER_POLICY_VIOLATION");
  const serialized = JSON.stringify(tool.parameters);
  if (Buffer.byteLength(serialized, "utf8") > MAX_TOOL_SCHEMA_BYTES) fail("必須ツール契約が大きすぎます。", "PROVIDER_POLICY_VIOLATION");
}
function evidence(requestData: OriginProviderExecutionRequest, servedModel: string): OriginProviderRoutingEvidence {
  return { requestedModel: requestData.plan.modelId, servedModel, strategy: "adaptive-primary", provider: "OpenRouter", attempt: 1, fallbackUsed: false };
}
type OpenRouterMessage = {
  content?: unknown;
  tool_calls?: Array<{ type?: unknown; function?: { name?: unknown; arguments?: unknown } }>;
};
function requiredToolArguments(message: OpenRouterMessage | undefined, requiredTool: OriginProviderRequiredTool): string {
  const calls = message?.tool_calls;
  if (!Array.isArray(calls) || calls.length === 0) throw new OriginProviderError("PROVIDER_REQUIRED_TOOL_MISSING", "必須ツール呼び出しを確認できません。", 502, true);
  if (calls.length !== 1) throw new OriginProviderError("PROVIDER_REQUIRED_TOOL_AMBIGUOUS", "必須ツール呼び出しを一意に確認できません。", 502, true);
  const call = calls[0];
  const args = call?.function?.arguments;
  if (call?.type !== "function" || call.function?.name !== requiredTool.name) throw new OriginProviderError("PROVIDER_REQUIRED_TOOL_INVALID", "必須ツール呼び出しが契約に適合しません。", 502, true);
  if (typeof args !== "string" || !args.trim() || Buffer.byteLength(args, "utf8") > MAX_TOOL_ARGUMENT_BYTES) throw new OriginProviderError("PROVIDER_REQUIRED_TOOL_ARGUMENTS_INVALID", "必須ツール引数を確認できません。", 502, true);
  return args.trim();
}
async function openrouter(requestData: OriginProviderExecutionRequest, key: string, fetchImpl: OriginFetch, provider: AllowedZeroCostProvider, transport: { count: number }): Promise<OriginProviderExecutionResult> {
  let messages = msgs(requestData.messages, requestData.systemInstruction);
  let output = "";
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  for (let index = 0; index < MAX_SEGMENTS; index += 1) {
    const response = await requestFetch(fetchImpl, requestData, key, messages, transport);
    if (!response.ok) throw http(response.status, retryAfter(response.headers.get("Retry-After")));
    const data = await json(response) as {
      model?: unknown;
      choices?: Array<{ message?: OpenRouterMessage; finish_reason?: unknown; error?: { metadata?: { error_type?: unknown } } }>;
      error?: { metadata?: { error_type?: unknown } };
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number; cost_details?: { upstream_inference_cost?: unknown }; is_byok?: unknown };
      billing_tier?: unknown;
      is_free?: unknown;
      pricing?: { prompt?: unknown; completion?: unknown };
    };
    const choice = data.choices?.[0];
    const errorType = choice?.error?.metadata?.error_type ?? data.error?.metadata?.error_type;
    if (errorType === "rate_limit_exceeded") throw withUpstreamErrorType(http(429), errorType);
    if (errorType === "timeout") throw withUpstreamErrorType(http(504), errorType);
    if (errorType === "provider_overloaded" || errorType === "provider_unavailable") throw new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true, undefined, { upstreamErrorType: String(errorType) });
    // Never substitute the requested model when the provider omits its served-model identity.
    // Missing identity is unverified routing and must fail closed before any result is returned.
    if (typeof data.model !== "string" || !data.model.trim()) {
      throw new OriginProviderError("PROVIDER_ROUTING_UNVERIFIED", "OpenRouterの提供モデルを確認できません。", 502, false);
    }
    const servedModel = data.model.trim();
    if (!allowed(provider, servedModel)) throw new OriginProviderError("PROVIDER_ROUTING_UNVERIFIED", "OpenRouter無料モデルを確認できません。", 502, false, undefined, { upstreamErrorType: `served-model:${servedModel}` });
    // Validate required-tool structure before provider billing metadata so malformed tool
    // responses receive their precise contract error. Nothing is returned or emitted until
    // all billing and routing policy checks below have also succeeded.
    let requiredOutput: string | undefined;
    if (requestData.requiredTool) {
      if (choice?.finish_reason === "length") throw new OriginProviderError("PROVIDER_REQUIRED_TOOL_TRUNCATED", "必須ツール出力が完了しませんでした。", 502, true);
      requiredOutput = requiredToolArguments(choice?.message, requestData.requiredTool);
    }

    assertBillingMetadata(data);
    promptTokens += data.usage?.prompt_tokens ?? 0;
    completionTokens += data.usage?.completion_tokens ?? 0;
    totalTokens += data.usage?.total_tokens ?? 0;
    zero(data.usage?.cost, "usage.cost");

    if (requestData.requiredTool) {
      output = requiredOutput as string;
    } else {
      const part = text(choice?.message?.content);
      if (!part) throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "OpenRouterから回答を取得できません。", 502, true);
      output = output ? mergeContinuation(output, part) : part;
    }

    if (choice?.finish_reason !== "length") {
      const result: OriginProviderExecutionResult = { text: output, transportRequestCount: transport.count, actualCostUsd: 0, providerDataPolicy: requestData.plan.providerDataPolicy, routingEvidence: evidence(requestData, String(servedModel)), usage: { promptTokens, completionTokens, totalTokens, costUsd: 0 } };
      assertOriginZeroCostExecutionResult(result, requestData.plan.modelId, requestData.plan.providerId);
      return result;
    }
    if (index === MAX_SEGMENTS - 1) {
      // The continuation budget is exhausted and the answer is still cut off
      // (PKG-2): return the accumulated partial answer flagged as truncated
      // instead of discarding it wholesale. `output` passed every billing and
      // routing check for every segment above, so the result passes the same
      // zero-cost assertion as a completed answer; only its completeness
      // differs, and the flag is how consumers learn that.
      const result: OriginProviderExecutionResult = { text: output, truncated: true, transportRequestCount: transport.count, actualCostUsd: 0, providerDataPolicy: requestData.plan.providerDataPolicy, routingEvidence: evidence(requestData, String(servedModel)), usage: { promptTokens, completionTokens, totalTokens, costUsd: 0 } };
      assertOriginZeroCostExecutionResult(result, requestData.plan.modelId, requestData.plan.providerId);
      return result;
    }
    messages = [...msgs(requestData.messages, requestData.systemInstruction), { role: "assistant", content: output }, { role: "user", content: "直前の回答が出力上限で途切れました。途切れた箇所から最後まで不足部分だけを続けてください。" }];
  }
  throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "回答を完了できませんでした。", 502, true);
}
async function requestFetch(fetchImpl: OriginFetch, requestData: OriginProviderExecutionRequest, key: string, messages: ReturnType<typeof msgs>, transport: { count: number }): Promise<Response> {
  validateRequiredTool(requestData.requiredTool);
  const structured = requestData.requiredTool ? {
    tools: [{ type: "function", function: { name: requestData.requiredTool.name, description: requestData.requiredTool.description, parameters: requestData.requiredTool.parameters } }],
    tool_choice: { type: "function", function: { name: requestData.requiredTool.name } },
  } : {};
  const timeoutMs = Math.min(
    MAX_PROVIDER_REQUEST_TIMEOUT_MS,
    Math.max(5_000, Number(requestData.plan.timeoutMs) || MAX_PROVIDER_REQUEST_TIMEOUT_MS),
  );
  for (const policy of ORIGIN_ZERO_COST_OPENROUTER_POLICY_STAGES) {
    const body = {
      model: requestData.plan.modelId,
      messages,
      max_tokens: originRequestCompletionBudget(requestData),
      temperature: 0.2,
      top_p: 0.9,
      usage: { include: true },
      provider: policy,
      ...(requestData.requiredTool ? { reasoning: REQUIRED_TOOL_REASONING } : {}),
      ...structured,
    };
    const response = await request(fetchImpl, "https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "HTTP-Referer": "https://myaispecials.ai.studio/", "X-OpenRouter-Title": "ORIGIN Personal" },
      body: JSON.stringify(sanitizePreEgressPayload(body)),
    }, timeoutMs, transport);
    if (![403, 404].includes(response.status)) return response;
  }
  throw new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, false, undefined, { upstreamStatus: 404 });
}
export async function executeOriginProvider(providerRequest: OriginProviderExecutionRequest, env: NodeJS.ProcessEnv = process.env, fetchImpl: OriginFetch = fetch): Promise<OriginProviderExecutionResult> {
  const transport = { count: 0 };
  try {
    validate(providerRequest.plan);
    validateRequiredTool(providerRequest.requiredTool);
    const primary = pid(providerRequest.plan.providerId);
    if (primary !== "openrouter") throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "許可されていないProviderです。", 400, false);
    const openRouterKey = env.OPENROUTER_API_KEY;
    if (!openRouterKey) throw new OriginProviderError("PROVIDER_NOT_CONFIGURED", "利用可能な無料AIが設定されていません。", 503, false);
    return await openrouter(providerRequest, openRouterKey, fetchImpl, primary, transport);
  } catch (error) {
    if (error instanceof OriginProviderError) {
      throw new OriginProviderError(error.code, error.message, error.status, error.retryable, error.retryAfterSeconds, {
        ...error.diagnostic,
        transportRequestCount: transport.count,
      });
    }
    throw error;
  }
}

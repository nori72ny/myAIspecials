import { createHash } from "node:crypto";
import {
  ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
  ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID,
  type OriginExecutionPlan,
} from "../lib/orchestration/OriginExecutionPolicy.js";
import {
  selectCurrentOriginCloudflareFreeModel,
  type OriginCloudflareFreeModelEvidence,
} from "../lib/orchestration/OriginCloudflareFreeModelCatalog.js";
import { sanitizePreEgress } from "../services/securitySanitizer.js";
import {
  ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS,
  ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS,
  originRequestCompletionBudget,
  OriginProviderError,
  safeOriginFinishReason,
  safeOriginUpstreamErrorCode,
  type OriginProviderDiagnostic,
  type OriginProviderEmptyResponseShape,
  type OriginFetch,
  type OriginProviderExecutionRequest,
  type OriginProviderExecutionResult,
} from "./originProviderClient.js";
import {
  isOriginReviewFindingsJsonInstruction,
  isOriginReviewFindingsPlainTextFallback,
  renderOriginReviewFindingsPlainTextFallback,
  parseOriginReviewFindingsJsonWithDiagnostic,
  renderOriginReviewFindings,
  type OriginReviewFindingsParseResult,
} from "./originReviewFindingsJson.js";
import { recordOriginCloudflareNeuronEstimate } from "./originProviderCapacityLedger.js";
import {
  decideOriginCodeTaskRoute,
  isOriginGenuineReviewFindingsRequest,
  originLightweightCodeTaskInstruction,
} from "./originCodeTaskRoute.js";
import type { OriginProviderStreamHandlers } from "./originProviderStreamClient.js";

/**
 * Cloudflare Workers AI route (free-provider failover Phase 1, second route).
 *
 * This executor is reachable through originProviderFailover when the owner enables
 * ORIGIN_CF_FAILOVER_ENABLED, and directly from the chat router for split-review
 * units only (marked splitReviewUnitRequest, default-off switch). It never relaxes
 * the zero-cost contract: before inference it mechanically proves that the account is
 * on the Workers Free plan (no paid Workers subscription, exact $0 prices on any Workers
 * row, live model schema) using the read-only proof token. A completed positive proof is
 * reused for at most ORIGIN_CF_PLAN_PROOF_CACHE_TTL_MS (see the proof-cache note below);
 * failed proofs are never reused, so any unverifiable condition blocks the route before
 * inference is sent (fail closed), mirroring the plan-proof logic
 * first built for PR #1092 and tightened by PR #1094. Cloudflare documents zero data
 * retention and no training on Customer Content for Workers AI, which is why this route can
 * carry the same data policy class as the OpenRouter primary route.
 */

export const ORIGIN_CF_FAILOVER_ENABLED_ENV = "ORIGIN_CF_FAILOVER_ENABLED" as const;
export const ORIGIN_CF_ACCOUNT_ID_ENV = "CLOUDFLARE_ACCOUNT_ID" as const;
export const ORIGIN_CF_PROOF_TOKEN_ENV = "ORIGIN_CF_PROOF_TOKEN" as const;
export const ORIGIN_CF_AI_TOKEN_ENV = "ORIGIN_CF_AI_TOKEN" as const;

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
const MAX_CF_REQUEST_TIMEOUT_MS = 100_000; // wait separation 2026-12-25: sole-route long generations need >52s; function limit is 120s
const PROOF_REQUEST_TIMEOUT_MS = 10_000;
// Published Workers AI rates for @cf/google/gemma-4-26b-a4b-it (Neurons per 1M tokens),
// rechecked 2026-11-06 against the official pricing page. Used only to record an estimated
// free-allocation consumption figure in routing evidence; never a charge.
const NEURONS_PER_MILLION_INPUT_TOKENS = 9_091;
const NEURONS_PER_MILLION_OUTPUT_TOKENS = 27_273;

export type OriginCloudflarePreflightReason =
  | "not-enabled"
  | "not-configured"
  | "catalog-invalid"
  | "evidence-stale"
  | "plan-proof-failed"
  | "pool-exhausted"
  | "capacity-cooldown";

/**
 * The route was skipped before any inference was sent. This is deliberately not an
 * OriginProviderError: the dispatcher records the skip and surfaces the primary route's
 * error instead, so a misconfigured secondary route can never mask the real failure.
 */
export class OriginCloudflarePreflightError extends Error {
  constructor(
    public readonly reason: OriginCloudflarePreflightReason,
    public readonly proofReason?: string,
  ) {
    super(`Cloudflare failover route skipped before execution: ${reason}`);
    this.name = "OriginCloudflarePreflightError";
  }
}

export interface OriginCloudflareCredentials { accountId: string; proofToken: string; aiToken: string; }

/**
 * Error-code branching for Workers AI 429s (design: QUOTA_EXPANSION_RETHINK
 * 2026-11-08, item 2). Cloudflare's official error table defines two different
 * 429s whose correct responses are opposites:
 * - 3036 "Account limited" — the account's daily free allocation of 10,000
 *   Neurons is used up. The pool is account-wide, not per-model, so no model
 *   switch can dodge it. The live API is reported (multiple independent field
 *   reports, and ORIGIN's own production diagnostic on 2026-11-08) to return
 *   the undocumented code 4006 with 3036's wording, so both codes classify as
 *   pool exhaustion. Once observed, this route is treated as stopped for the
 *   rest of the UTC day: later executions skip it before any network call and
 *   the dispatcher falls through to the next route immediately, instead of
 *   paying the plan-proof reads plus a doomed inference on every request.
 * - 3040 "Out of capacity" — capacity is temporarily exceeded. The pool is not
 *   exhausted, so the route must NOT be stopped for the day; it only backs off
 *   briefly (ORIGIN_CF_CAPACITY_COOLDOWN_MS) and is then tried as before.
 * Classification is by the provider's raw numeric error code only (normalized
 * through safeOriginUpstreamErrorCode, then exact-matched). Message text is
 * never used for branching: wording can change or be localized, and a broad
 * text match could misclassify an unrelated failure as a day-long stop.
 */
export type OriginCloudflareUpstreamFailureKind = "pool-exhausted" | "temporary-capacity";

/** How long the route backs off after a 3040 temporary-capacity failure. */
export const ORIGIN_CF_CAPACITY_COOLDOWN_MS = 60_000;

export function classifyOriginCloudflareUpstreamErrorCode(code: unknown): OriginCloudflareUpstreamFailureKind | null {
  const normalized = safeOriginUpstreamErrorCode(code);
  if (normalized === "3036" || normalized === "4006") return "pool-exhausted";
  if (normalized === "3040") return "temporary-capacity";
  return null;
}

function upstreamFailureKind(body: CloudflareEnvelope | null): OriginCloudflareUpstreamFailureKind | null {
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  let capacity = false;
  for (const error of errors) {
    const kind = classifyOriginCloudflareUpstreamErrorCode(error?.code);
    if (kind === "pool-exhausted") return "pool-exhausted";
    if (kind === "temporary-capacity") capacity = true;
  }
  return capacity ? "temporary-capacity" : null;
}

/**
 * In-process route stop state, mirroring the dispatcher's primary circuit
 * breaker: best-effort latency/waste optimization only, never a correctness or
 * policy mechanism. Losing it (cold start, scale-out, instance recycling)
 * simply reverts to attempting the route, whose own failure re-establishes the
 * state. The exhaustion deadline is the next UTC midnight (the pool resets at
 * 00:00 UTC), so the stop releases itself at the day boundary with no timer.
 */
let cloudflarePoolExhaustedUntilMs = 0;
let cloudflareCapacityCooldownUntilMs = 0;

export function resetOriginCloudflareRouteStateForTests(): void {
  cloudflarePoolExhaustedUntilMs = 0;
  cloudflareCapacityCooldownUntilMs = 0;
  cachedPlanProof = null;
  inflightPlanProof = null;
}

function nextUtcMidnightMs(nowMs: number): number {
  const date = new Date(nowMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

function cloudflareRouteBlock(nowMs: number): "pool-exhausted" | "capacity-cooldown" | null {
  if (nowMs < cloudflarePoolExhaustedUntilMs) return "pool-exhausted";
  if (nowMs < cloudflareCapacityCooldownUntilMs) return "capacity-cooldown";
  return null;
}

function noteCloudflareUpstreamFailure(body: CloudflareEnvelope | null, nowMs: number): void {
  const kind = upstreamFailureKind(body);
  if (kind === "pool-exhausted") {
    cloudflarePoolExhaustedUntilMs = nextUtcMidnightMs(nowMs);
  } else if (kind === "temporary-capacity") {
    cloudflareCapacityCooldownUntilMs = nowMs + ORIGIN_CF_CAPACITY_COOLDOWN_MS;
  }
}

/** How long a completed positive plan proof may be reused by later executions. */
export const ORIGIN_CF_PLAN_PROOF_CACHE_TTL_MS = 60_000;

/**
 * Plan-proof read cache (quota leftover item 1, 2026-11-10).
 *
 * The full verification below performs three account reads on every dispatch.
 * Those reads consume no Neurons; their cost is latency (three sequential
 * round trips before inference may start) and failure exposure (any transient
 * read error blocks this route for that dispatch). To cut both, a completed
 * POSITIVE verification is reused for at most
 * ORIGIN_CF_PLAN_PROOF_CACHE_TTL_MS, and concurrent executions share a single
 * in-flight verification instead of each paying the three reads.
 *
 * Fail-closed semantics are deliberately unchanged:
 * - Only a completed `{ ok: true }` result is ever cached. A failed proof is
 *   never stored, so the next execution re-reads from scratch: an unverifiable
 *   state still blocks the route at the moment it is checked, and a route
 *   blocked by a transient read error recovers as soon as the reads succeed
 *   again — exactly as without the cache.
 * - The free-model catalog evidence gate (selectCurrentOriginCloudflareFreeModel
 *   and planEvidenceIsCurrent in the executor) is still evaluated fresh on
 *   every execution before this cache is consulted, so stale catalog evidence
 *   stops the route regardless of any cached proof.
 * - The cache key is a SHA-256 fingerprint of the account ID and the proof
 *   token (the raw token is never stored), so rotating either credential
 *   forces a fresh verification.
 * The one bounded relaxation is freshness of the plan state itself: a plan
 * change made in the dashboard during the TTL window is detected at the next
 * verification, at most one TTL later. Plan changes are owner-initiated
 * dashboard actions that no external party can trigger, and the window is
 * kept at the same 60-second order as the capacity cooldown above. Like the
 * route stop state, this cache is in-process and best-effort only: losing it
 * (cold start, scale-out, instance recycling) simply reverts to verifying on
 * every dispatch.
 */
interface OriginCloudflarePlanProofCacheEntry {
  key: string;
  expiresAtMs: number;
}

let cachedPlanProof: OriginCloudflarePlanProofCacheEntry | null = null;
let inflightPlanProof: { key: string; promise: Promise<OriginCloudflarePlanProofResult> } | null = null;

function planProofCacheKey(credentials: OriginCloudflareCredentials): string {
  return createHash("sha256").update(`${credentials.accountId}\n${credentials.proofToken}`).digest("hex");
}

async function verifyOriginCloudflareWorkersFreePlanCached(
  fetchImpl: OriginFetch,
  credentials: OriginCloudflareCredentials,
  transport: { count: number },
  nowMs: number,
): Promise<OriginCloudflarePlanProofResult> {
  const key = planProofCacheKey(credentials);
  if (cachedPlanProof && cachedPlanProof.key === key && nowMs < cachedPlanProof.expiresAtMs) {
    return { ok: true };
  }
  if (inflightPlanProof && inflightPlanProof.key === key) {
    return inflightPlanProof.promise;
  }
  const promise = verifyOriginCloudflareWorkersFreePlan(fetchImpl, credentials, transport)
    .then((result) => {
      if (result.ok) {
        // Expiry is anchored at this dispatch's start (nowMs), never at the
        // verification's completion, so a slow verification shortens — never
        // extends — the reuse window.
        cachedPlanProof = { key, expiresAtMs: nowMs + ORIGIN_CF_PLAN_PROOF_CACHE_TTL_MS };
      }
      return result;
    })
    .finally(() => {
      if (inflightPlanProof?.promise === promise) inflightPlanProof = null;
    });
  inflightPlanProof = { key, promise };
  return promise;
}

export function isOriginCloudflareFailoverEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[ORIGIN_CF_FAILOVER_ENABLED_ENV] === "true";
}

function validToken(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 20 && value.trim().length <= 4096;
}

export function resolveOriginCloudflareCredentials(env: NodeJS.ProcessEnv): OriginCloudflareCredentials | null {
  const accountId = typeof env[ORIGIN_CF_ACCOUNT_ID_ENV] === "string" ? env[ORIGIN_CF_ACCOUNT_ID_ENV].trim() : "";
  const proofToken = env[ORIGIN_CF_PROOF_TOKEN_ENV];
  const aiToken = env[ORIGIN_CF_AI_TOKEN_ENV];
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !validToken(proofToken) || !validToken(aiToken)) return null;
  return { accountId, proofToken: (proofToken as string).trim(), aiToken: (aiToken as string).trim() };
}

interface CloudflareEnvelope {
  success?: unknown;
  result?: unknown;
  result_info?: { count?: unknown; total_count?: unknown; next_page?: unknown };
  errors?: Array<{ code?: unknown; message?: unknown }>;
  usage?: unknown;
}

async function readCloudflareJson(
  fetchImpl: OriginFetch,
  url: string,
  token: string,
  transport: { count: number },
  timeoutMs: number = PROOF_REQUEST_TIMEOUT_MS,
): Promise<{ response: Response | null; body: CloudflareEnvelope | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    transport.count += 1;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null) as CloudflareEnvelope | null;
    return { response, body };
  } catch {
    return { response: null, body: null };
  } finally {
    clearTimeout(timer);
  }
}

function subscriptionState(value: { state?: unknown }): "active" | "inactive" | "unknown" {
  const state = String(value?.state ?? "");
  if (["Trial", "Provisioned", "Paid", "AwaitingPayment"].includes(state)) return "active";
  if (["Cancelled", "Expired", "Failed"].includes(state)) return "inactive";
  return "unknown";
}

function subscriptionPlanText(value: { rate_plan?: unknown }): string {
  const plan = value?.rate_plan && typeof value.rate_plan === "object" && !Array.isArray(value.rate_plan)
    ? value.rate_plan as Record<string, unknown>
    : {};
  return [plan.id, plan.public_name, plan.name, plan.scope, ...(Array.isArray(plan.sets) ? plan.sets : [])]
    .filter((item) => typeof item === "string")
    .join(" ")
    .toLowerCase();
}

export type OriginCloudflarePlanProofResult = { ok: true } | { ok: false; reason: string };

/**
 * Mechanical $0.00 proof for the Cloudflare route, ported from the PR #1092 preview worker
 * with the PR #1094 fail-closed tightening, and revised (v2, 2026-11-07) against the real
 * API responses measured on a dashboard-confirmed Workers Free account ($0, no payment
 * method registered):
 * - `workers/account-settings` is not offered on that account at all (HTTP 401, error
 *   10023, for account and user tokens alike), so the settings read is advisory only:
 *   it can veto the route (paid usage model, unknown non-empty value) but a failed
 *   read never blocks by itself.
 * - `subscriptions` omits the `count`/`total_count` pagination fields; a read in that
 *   shape is complete only when the API explicitly states `next_page === false`.
 * - The subscriptions result is empty even though the account is genuinely on Workers
 *   Free (the dashboard billing rows are not exposed through this API), so the positive
 *   proof is: a complete read whose rows all pass the strict free checks below, with
 *   either at least one proven free Workers row or zero rows at all.
 * Every row that is present must still pass the strict checks; anything paid, ambiguous,
 * externally managed, or contracted blocks the route.
 */
export async function verifyOriginCloudflareWorkersFreePlan(
  fetchImpl: OriginFetch,
  credentials: OriginCloudflareCredentials,
  transport: { count: number },
): Promise<OriginCloudflarePlanProofResult> {
  const accountBase = `${CLOUDFLARE_API_BASE}/accounts/${credentials.accountId}`;

  // Settings leg (v2): advisory, negative-only. Strictness is carried by the
  // subscriptions and schema legs below, which each require their own successful
  // read — a revoked or under-privileged proof token fails the subscriptions
  // read, so demoting this leg cannot open the route on a broken token.
  const settings = await readCloudflareJson(fetchImpl, `${accountBase}/workers/account-settings`, credentials.proofToken, transport);
  if (settings.response?.ok && settings.body?.success === true) {
    const settingsResult = settings.body.result && typeof settings.body.result === "object" && !Array.isArray(settings.body.result)
      ? settings.body.result as Record<string, unknown>
      : {};
    const usageModel = typeof settingsResult.default_usage_model === "string"
      ? settingsResult.default_usage_model.toLowerCase()
      : "";
    if (usageModel === "standard" || usageModel === "unbound") {
      return { ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" };
    }
    // A missing/empty default_usage_model is neutral (the field is optional and
    // Cloudflare omits it on some free accounts). A non-empty unknown value is
    // still unverifiable and blocks the route here.
    if (usageModel !== "" && usageModel !== "bundled") {
      return { ok: false, reason: "CLOUDFLARE_WORKERS_PLAN_UNVERIFIED" };
    }
  }

  const subscriptions = await readCloudflareJson(fetchImpl, `${accountBase}/subscriptions`, credentials.proofToken, transport);
  const subscriptionInfo = subscriptions.body?.result_info;
  const subscriptionRows = subscriptions.body?.result;
  if (!subscriptions.response?.ok || subscriptions.body?.success !== true) {
    return { ok: false, reason: "CLOUDFLARE_BILLING_READ_REQUIRED" };
  }
  // Completeness of the paginated read. When both count fields are present they
  // must be safe integers matching the row count exactly. When both are absent
  // (the shape Cloudflare's current billing API returns), the read is complete
  // only on an explicit `next_page === false`. Anything else — exactly one count
  // field, a mismatch, `next_page` true or missing — is an incomplete read:
  // never infer a Free account from a partial page.
  const rowCount = Array.isArray(subscriptionRows) ? subscriptionRows.length : -1;
  const hasCount = subscriptionInfo?.count !== undefined;
  const hasTotalCount = subscriptionInfo?.total_count !== undefined;
  const countsComplete = hasCount && hasTotalCount
    && Number.isSafeInteger(subscriptionInfo?.count)
    && Number.isSafeInteger(subscriptionInfo?.total_count)
    && subscriptionInfo?.count === rowCount
    && subscriptionInfo?.total_count === rowCount;
  const nextPageComplete = !hasCount && !hasTotalCount && subscriptionInfo?.next_page === false;
  if (!Array.isArray(subscriptionRows) || !subscriptionInfo || (!countsComplete && !nextPageComplete)) {
    return { ok: false, reason: "CLOUDFLARE_BILLING_READ_INCOMPLETE" };
  }

  let provenFreeWorkersSubscription = false;
  for (const row of subscriptionRows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { ok: false, reason: "CLOUDFLARE_BILLING_SUBSCRIPTION_UNVERIFIED" };
    }
    const record = row as { state?: unknown; price?: unknown; rate_plan?: unknown };
    const state = subscriptionState(record);
    if (state === "inactive") continue;
    if (state === "unknown") {
      // An unrecognized state must not be silently treated as an inactive subscription.
      return { ok: false, reason: "CLOUDFLARE_BILLING_SUBSCRIPTION_UNVERIFIED" };
    }
    if (record.state === "Paid" || record.state === "AwaitingPayment") {
      // A paid or payment-pending subscription is never accepted as Free,
      // even if an inconsistent rate_plan object claims a zero-priced Free tier.
      return { ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" };
    }

    const ratePlan = record.rate_plan && typeof record.rate_plan === "object" && !Array.isArray(record.rate_plan)
      ? record.rate_plan as Record<string, unknown>
      : {};
    const planText = subscriptionPlanText(record);
    if (!planText) {
      return { ok: false, reason: "CLOUDFLARE_BILLING_SUBSCRIPTION_UNVERIFIED" };
    }

    if (!planText.includes("worker")) {
      // Non-Workers products may be ignored only when their product identity is explicit.
      const productMarkers = [ratePlan.scope, ...(Array.isArray(ratePlan.sets) ? ratePlan.sets : [])]
        .filter((item) => typeof item === "string" && item.trim().length > 0);
      if (productMarkers.length === 0) {
        return { ok: false, reason: "CLOUDFLARE_BILLING_SUBSCRIPTION_UNVERIFIED" };
      }
      continue;
    }

    const ratePlanId = typeof ratePlan.id === "string" ? ratePlan.id.toLowerCase() : "";
    const hasExplicitFreePlanId = ratePlanId === "free" || ratePlanId === "partners_free";
    const hasExactZeroPrice = typeof record.price === "number" && Number.isFinite(record.price) && record.price === 0;
    const explicitlyNotExternallyManaged = ratePlan.externally_managed === false;
    const explicitlyNotContracted = ratePlan.is_contract === false;

    // Every optional billing field must positively prove the free Workers entitlement.
    if (
      !hasExplicitFreePlanId
      || !hasExactZeroPrice
      || !explicitlyNotExternallyManaged
      || !explicitlyNotContracted
      || planText.includes("paid")
    ) {
      return { ok: false, reason: "CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED" };
    }
    provenFreeWorkersSubscription = true;
  }

  // Positive proof (v2): the subscriptions leg carries the proof on its own.
  // The read above succeeded under a Billing Read token and is complete, and
  // every row passed the strict checks (any paid, unknown-state, or unverifiable
  // row already returned). What remains is one of two positive shapes: at least
  // one proven free Workers row, or zero rows at all. An empty result is
  // positive evidence, not missing evidence: a complete Billing Read that
  // returns no subscriptions shows there is no billing contract, and the
  // Workers Free plan has no overage-billing mechanism that could start
  // charging. A non-empty read with no proven free Workers row stays unverified.
  if (subscriptionRows.length > 0 && !provenFreeWorkersSubscription) {
    return { ok: false, reason: "CLOUDFLARE_WORKERS_PLAN_UNVERIFIED" };
  }

  const schema = await readCloudflareJson(
    fetchImpl,
    `${accountBase}/ai/models/schema?model=${encodeURIComponent(ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL)}`,
    credentials.proofToken,
    transport,
  );
  if (!schema.response?.ok || schema.body?.success !== true) {
    const errors = Array.isArray(schema.body?.errors) ? schema.body.errors : [];
    const paidOnly = errors.some((error) => Number(error?.code) === 5035);
    if (paidOnly) return { ok: false, reason: "CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN" };
    if ([401, 403].includes(schema.response?.status ?? 0)) {
      return { ok: false, reason: "CLOUDFLARE_WORKERS_AI_PERMISSION_REQUIRED" };
    }
    return { ok: false, reason: "CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED" };
  }
  const schemaResult = schema.body.result && typeof schema.body.result === "object" && !Array.isArray(schema.body.result)
    ? schema.body.result as Record<string, unknown>
    : {};
  if (!schemaResult.input || !schemaResult.output) {
    return { ok: false, reason: "CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED" };
  }

  return { ok: true };
}

function validateCloudflarePlan(plan: OriginExecutionPlan): void {
  if (!plan.freeOnly
    || plan.estimatedCostUsd !== 0
    || plan.providerId !== ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID
    || plan.modelId !== ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL
    || plan.providerDataPolicy.allowProviderFallbacks !== false
    || plan.providerDataPolicy.dataCollection !== "deny"
    || plan.providerDataPolicy.requireZeroDataRetention !== true) {
    throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "0ドル・ZDR固定ポリシーに適合しない実行計画です。", 400, false);
  }
}

function planEvidenceIsCurrent(plan: OriginExecutionPlan, selected: OriginCloudflareFreeModelEvidence, nowMs: number): boolean {
  const planVerifiedAt = Date.parse(plan.modelEvidence?.verifiedAt ?? "");
  const planReviewAfter = Date.parse(plan.modelEvidence?.reviewAfter ?? "");
  return plan.modelEvidence?.providerId === ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID
    && plan.modelEvidence?.sourceUrl === selected.sourceUrl
    && Number.isFinite(planVerifiedAt)
    && Number.isFinite(planReviewAfter)
    && planVerifiedAt === Date.parse(selected.verifiedAt)
    && planReviewAfter === Date.parse(selected.reviewAfter)
    && nowMs >= planVerifiedAt
    && nowMs <= planReviewAfter;
}

export function assertOriginCloudflareExecutionResult(result: OriginProviderExecutionResult): void {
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
    || evidence.provider !== "Cloudflare"
    || evidence.requestedModel !== ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL
    || evidence.servedModel !== ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL
    || evidence.strategy !== "verified-free-failover"
    || evidence.fallbackUsed !== true
    || evidence.attempt !== 2) {
    fail("PROVIDER_ROUTING_UNVERIFIED", "許可された無料Provider/Modelの証跡を確認できません。");
  }
  if (result.providerDataPolicy.allowProviderFallbacks !== false
    || result.providerDataPolicy.dataCollection !== "deny"
    || result.providerDataPolicy.requireZeroDataRetention !== true) {
    fail("PROVIDER_POLICY_VIOLATION", "0ドル・ZDR固定ポリシーに適合しない実行結果です。");
  }
}

function inferenceFailure(status: number, body: CloudflareEnvelope | null): OriginProviderError {
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const errorText = errors.map((error) => `${String(error?.code ?? "")} ${String(error?.message ?? "")}`).join(" ").toLowerCase();
  // Keep the provider's raw numeric error code (never the message text) so a
  // classified failure can later be told apart from, e.g., a daily-quota stop.
  const rawErrorCode = errors.find((error) => safeOriginUpstreamErrorCode(error?.code) !== undefined)?.code;
  const diagnostic = { upstreamStatus: status, ...(rawErrorCode !== undefined ? { upstreamErrorCode: String(rawErrorCode) } : {}) };
  if (status === 429 || /neuron|rate.?limit|quota|too many requests/.test(errorText)) {
    return new OriginProviderError("PROVIDER_RATE_LIMITED", "無料AIの利用上限に達しました。", 429, false, undefined, diagnostic);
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

function extractInferenceText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const record = result as { response?: unknown; choices?: Array<{ message?: { content?: unknown } }> };
  if (typeof record.response === "string") return record.response.trim();
  const content = record.choices?.[0]?.message?.content;
  return typeof content === "string" ? content.trim() : "";
}

function extractUsage(body: CloudflareEnvelope): { promptTokens: number; completionTokens: number; totalTokens: number } {
  const result = body.result && typeof body.result === "object" ? body.result as { usage?: unknown } : {};
  const usage = (result.usage ?? body.usage) as { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown } | undefined;
  const promptTokens = Number.isSafeInteger(usage?.prompt_tokens) && Number(usage?.prompt_tokens) >= 0 ? Number(usage?.prompt_tokens) : 0;
  const completionTokens = Number.isSafeInteger(usage?.completion_tokens) && Number(usage?.completion_tokens) >= 0 ? Number(usage?.completion_tokens) : 0;
  const totalTokens = Number.isSafeInteger(usage?.total_tokens) && Number(usage?.total_tokens) >= 0 ? Number(usage?.total_tokens) : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function extractReasoningTokens(body: CloudflareEnvelope): number | undefined {
  const result = body.result && typeof body.result === "object" ? body.result as { usage?: unknown } : {};
  const usage = (result.usage ?? body.usage) as { completion_tokens_details?: { reasoning_tokens?: unknown }; reasoning_tokens?: unknown } | undefined;
  const raw = usage?.completion_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens;
  return Number.isSafeInteger(raw) && Number(raw) >= 0 ? Number(raw) : undefined;
}

/** Shape flags for an empty successful response: which field was absent/empty. No body text. */
function emptyResponseShape(result: unknown): OriginProviderEmptyResponseShape {
  if (!result || typeof result !== "object") return "result-missing";
  const record = result as { response?: unknown; choices?: unknown };
  if (typeof record.response === "string") return "response-empty";
  if (!Array.isArray(record.choices) || record.choices.length === 0) return "choices-empty";
  const content = (record.choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content;
  return typeof content === "string" ? "content-empty" : "content-non-string";
}

function emptyResponseDiagnostic(body: CloudflareEnvelope, completionTokenBudget: number): OriginProviderDiagnostic {
  const usage = extractUsage(body);
  const result = body.result && typeof body.result === "object" ? body.result as { choices?: Array<{ finish_reason?: unknown }> } : {};
  const finishReason = safeOriginFinishReason(result.choices?.[0]?.finish_reason);
  const reasoningTokens = extractReasoningTokens(body);
  return {
    ...(finishReason ? { finishReason } : {}),
    usagePromptTokens: usage.promptTokens,
    usageCompletionTokens: usage.completionTokens,
    ...(reasoningTokens !== undefined ? { usageReasoningTokens: reasoningTokens } : {}),
    completionLimitReached: finishReason === "length" || (usage.completionTokens > 0 && usage.completionTokens >= completionTokenBudget),
    emptyResponseShape: emptyResponseShape(body.result),
  };
}

export interface OriginCloudflareExecutionOptions {
  catalog?: readonly OriginCloudflareFreeModelEvidence[];
  nowMs?: number;
}

/**
 * Route preflight shared by the blocking and streaming executors: the
 * enable flag, the credentials, and the error-code route-stop state. A
 * pool-exhausted day or a temporary-capacity cooldown skips the route
 * before any network call (not even the plan-proof reads), so the
 * dispatcher falls through to the next route immediately.
 */
function resolveCloudflareRouteCredentials(
  env: NodeJS.ProcessEnv,
  options: OriginCloudflareExecutionOptions,
): OriginCloudflareCredentials {
  if (!isOriginCloudflareFailoverEnabled(env)) throw new OriginCloudflarePreflightError("not-enabled");
  const credentials = resolveOriginCloudflareCredentials(env);
  if (!credentials) throw new OriginCloudflarePreflightError("not-configured");
  const routeBlock = cloudflareRouteBlock(options.nowMs ?? Date.now());
  if (routeBlock) throw new OriginCloudflarePreflightError(routeBlock);
  return credentials;
}

interface OriginCloudflarePreparedInference {
  messages: Array<{ role: string; content: string }>;
  timeoutMs: number;
  /** (PKG-2b) The requested completion budget, fixed once so the truncation check compares against exactly the value sent as max_tokens. */
  completionTokenBudget: number;
  /** Review/security findings-JSON contract: render deterministically, never stream raw JSON. */
  findingsJson: boolean;
  /** Split-review unit: raw unit JSON body, unit budget, thinking suppressed, never streamed raw. */
  splitReviewUnit: boolean;
  /** Lightweight code-task route (bugfix/code-only/explain): thinking suppressed. */
  suppressThinking: boolean;
}

/**
 * Everything both executors must prove before inference may be sent: the
 * plan shape, the current catalog evidence, and the mechanical Workers
 * Free plan proof. The proof reads count into the shared transport counter
 * exactly as the inference send does.
 */
async function prepareOriginCloudflareInference(
  providerRequest: OriginProviderExecutionRequest,
  credentials: OriginCloudflareCredentials,
  fetchImpl: OriginFetch,
  options: OriginCloudflareExecutionOptions,
  transport: { count: number },
): Promise<OriginCloudflarePreparedInference> {
  validateCloudflarePlan(providerRequest.plan);
  if (providerRequest.requiredTool) {
    // Required-tool contracts stay on the primary route in Phase 1: the strict single-call
    // tool contract has not been verified against this route's model.
    throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "必須ツール付きリクエストはフェイルオーバー対象外です。", 400, false);
  }
  const nowMs = options.nowMs ?? Date.now();
  const selection = selectCurrentOriginCloudflareFreeModel(options.catalog, nowMs);
  if (selection.ok === false) {
    throw new OriginCloudflarePreflightError(selection.code === "FREE_MODEL_CATALOG_INVALID" ? "catalog-invalid" : "evidence-stale");
  }
  if (!planEvidenceIsCurrent(providerRequest.plan, selection.model, nowMs)) {
    throw new OriginProviderError("PROVIDER_POLICY_VIOLATION", "実行計画の無料証拠がカタログと一致しません。", 400, false);
  }

  const proof = await verifyOriginCloudflareWorkersFreePlanCached(fetchImpl, credentials, transport, nowMs);
  if (proof.ok === false) throw new OriginCloudflarePreflightError("plan-proof-failed", proof.reason);

  // Code-fail8 wiring (2026-12-28): self-contained bugfix /
  // code-only / explain requests take the lightweight instruction,
  // bounded budget, and thinking suppression instead of the heavy
  // compact base that timed out / emptied in the 47-case run.
  // Split-review units and analyzer chunks keep their own contracts.
  const lastUserMessage = [...providerRequest.messages].reverse()
    .find((message) => message.role === "user")?.content ?? "";
  const codeTaskRoute = providerRequest.splitReviewUnitRequest === true
      || providerRequest.analyzerChunkRequest === true
    ? null
    : decideOriginCodeTaskRoute(lastUserMessage);
  const lightweightCodeTask = codeTaskRoute?.lightweight === true;
  // Defense layer for the 2026-12-31 short-answer 502: the findings
  // contract applies only to a genuine review of supplied material.
  // A marker-carrying instruction on any other request (stale or
  // future caller) falls back to the ordinary system instruction,
  // so a short plain answer is never rejected as not-json.
  const genuineReviewFindings = providerRequest.splitReviewUnitRequest !== true && !lightweightCodeTask
    && isOriginReviewFindingsJsonInstruction(providerRequest.cloudflareSystemInstruction)
    && isOriginGenuineReviewFindingsRequest(lastUserMessage);
  const messages = [
    {
      role: "system",
      content: sanitizePreEgress(
        lightweightCodeTask
          ? originLightweightCodeTaskInstruction(codeTaskRoute?.kind ?? "none")
          // A split-review unit carries its own instruction contract;
          // the findings-marker fallback must never swap it out for
          // systemInstruction (Claude reinspection 2027-01-01).
          : providerRequest.splitReviewUnitRequest !== true
              && isOriginReviewFindingsJsonInstruction(providerRequest.cloudflareSystemInstruction) && !genuineReviewFindings
            ? providerRequest.systemInstruction
            : providerRequest.cloudflareSystemInstruction ?? providerRequest.systemInstruction,
      ),
    },
    ...providerRequest.messages.map((message) => ({
      role: message.role === "user" ? "user" : "assistant",
      content: sanitizePreEgress(message.content),
    })),
  ];
  const timeoutMs = Math.min(MAX_CF_REQUEST_TIMEOUT_MS, Math.max(5_000, Number(providerRequest.plan.timeoutMs) || MAX_CF_REQUEST_TIMEOUT_MS));
  // Analyzer-chunk floor (design AGENT_BASEL_BUDGET_FLOOR_DESIGN_
  // 2026-11-27): this route is bound by the same plan budget as
  // route 3 and hits the same reasoning-first wall on chunk calls,
  // so the shared floor applies here too. Unmarked requests keep
  // the request budget exactly. The base is the request-level
  // budget (originRequestCompletionBudget), which carries the
  // task-type band plus the rich-source synthesis floor and the
  // explicit-detail raise of the 2026-11-29 answer-length package.
  const splitReviewUnit = providerRequest.splitReviewUnitRequest === true;
  const completionTokenBudget = splitReviewUnit
    ? ORIGIN_SPLIT_REVIEW_UNIT_COMPLETION_BUDGET_TOKENS
    : providerRequest.analyzerChunkRequest === true
      ? Math.max(originRequestCompletionBudget(providerRequest), ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS)
      : lightweightCodeTask && codeTaskRoute?.completionBudgetTokens != null
        ? Math.min(originRequestCompletionBudget(providerRequest), codeTaskRoute.completionBudgetTokens)
        : originRequestCompletionBudget(providerRequest);
  return {
    messages,
    timeoutMs,
    completionTokenBudget,
    // A split unit carries its own JSON schema; the single-batch
    // findings parse/render must not touch it (it would reject every
    // unit as a contract violation).
    findingsJson: genuineReviewFindings,
    splitReviewUnit,
    suppressThinking: lightweightCodeTask && codeTaskRoute?.suppressThinking === true,
  };
}

/** Builds the route's verified result shape and asserts it, exactly as both executors return it. */
function composeOriginCloudflareResult(
  text: string,
  transport: { count: number },
  providerRequest: OriginProviderExecutionRequest,
  usage: { promptTokens: number; completionTokens: number; totalTokens: number },
  completionTokenBudget: number,
  findingsJsonPlainTextFallback?: OriginProviderExecutionResult["findingsJsonPlainTextFallback"],
): OriginProviderExecutionResult {
  const neurons = Math.round(
    (usage.promptTokens / 1_000_000) * NEURONS_PER_MILLION_INPUT_TOKENS
    + (usage.completionTokens / 1_000_000) * NEURONS_PER_MILLION_OUTPUT_TOKENS,
  );
  // Capacity observation (design FREE_CAPACITY_EXPANSION_2026-11-22, D-0):
  // the Neurons this result reports for itself join the capacity ledger's
  // tracked estimate for the budget day. Observation only — per W-1 the
  // tracked figure is a lower bound (a 503 reconciliation failure spends
  // Neurons no result reports), and no routing or stop line reads it.
  recordOriginCloudflareNeuronEstimate(neurons);
  const result: OriginProviderExecutionResult = {
    text,
    // (PKG-2b) Truncation detection, method B: reaching the requested
    // completion budget means the answer was cut at the cap. Usage collapses
    // to 0 when the provider omits it, so a 0 reading is "undetectable" and
    // never flags the result.
    ...(usage.completionTokens > 0 && usage.completionTokens >= completionTokenBudget
      ? { truncated: true }
      : {}),
    transportRequestCount: transport.count,
    actualCostUsd: 0,
    providerDataPolicy: providerRequest.plan.providerDataPolicy,
    routingEvidence: {
      requestedModel: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
      servedModel: ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL,
      strategy: "verified-free-failover",
      provider: "Cloudflare",
      attempt: 2,
      fallbackUsed: true,
      neurons,
    },
    usage: { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens, costUsd: 0 },
    ...(findingsJsonPlainTextFallback ? { findingsJsonPlainTextFallback } : {}),
  };
  assertOriginCloudflareExecutionResult(result);
  return result;
}

/** Attaches the shared transport count to a provider error, exactly as both executors surface failures. */
function withCloudflareTransportCount(error: unknown, transport: { count: number }): unknown {
  if (error instanceof OriginCloudflarePreflightError) return error;
  if (error instanceof OriginProviderError) {
    return new OriginProviderError(error.code, error.message, error.status, error.retryable, error.retryAfterSeconds, {
      ...error.diagnostic,
      transportRequestCount: transport.count,
    });
  }
  return error;
}

/**
 * Structural plain-text fallback record (2027-01-01, PR #1995): when
 * the findings contract was applied but the model answered in plain
 * prose, that prose is returned as the ordinary answer instead of
 * HTTP 502, and the adoption is recorded (fixed-enum detail plus
 * body length, never extra body text) on the result and in the log.
 * Broken JSON, schema violations, refusals and empty bodies do not
 * reach here; they keep the previous rejection.
 */
function plainTextFallbackRecord(
  parsedFindings: OriginReviewFindingsParseResult | null,
): OriginProviderExecutionResult["findingsJsonPlainTextFallback"] {
  if (!isOriginReviewFindingsPlainTextFallback(parsedFindings)) return undefined;
  const record = {
    detail: parsedFindings.rejectDetail,
    responseBodyChars: parsedFindings.bodyChars,
    // Aggregation (2027-01-01): unstructured adoptions are countable
    // separately from structured successes in logs and attempt
    // evidence, never folded silently into the success count.
    unstructured: parsedFindings.rejectDetail === "prose-unstructured",
  } as const;
  console.info("[origin-cloudflare] findings plain-text fallback adopted", record);
  return record;
}

export async function executeOriginCloudflareProvider(
  providerRequest: OriginProviderExecutionRequest,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: OriginFetch = fetch,
  options: OriginCloudflareExecutionOptions = {},
): Promise<OriginProviderExecutionResult> {
  const credentials = resolveCloudflareRouteCredentials(env, options);

  const transport = { count: 0 };
  try {
    const prepared = await prepareOriginCloudflareInference(providerRequest, credentials, fetchImpl, options, transport);
    const { messages, timeoutMs, completionTokenBudget, findingsJson, splitReviewUnit, suppressThinking } = prepared;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      transport.count += 1;
      response = await fetchImpl(
        `${CLOUDFLARE_API_BASE}/accounts/${credentials.accountId}/ai/run/${ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${credentials.aiToken}` },
          body: JSON.stringify({
            messages,
            max_tokens: completionTokenBudget,
            temperature: 0.2,
            // Findings-JSON route only: the model's built-in thinking
            // otherwise consumes the whole 2,048 budget before any JSON
            // body (measured E-05 length/empty). Cloudflare's official
            // example passes this kwarg for this model. Normal chat
            // bodies stay byte-identical to before.
            ...((findingsJson || splitReviewUnit || suppressThinking) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          }),
          signal: controller.signal,
        },
      );
    } catch (error) {
      if ((error as Error)?.name === "AbortError") {
        throw new OriginProviderError("PROVIDER_TIMEOUT", "無料AIがタイムアウトしました。", 504, true, undefined, { transportFailure: "timeout" });
      }
      throw new OriginProviderError("PROVIDER_UNAVAILABLE", "無料AIを現在利用できません。", 503, true, undefined, { transportFailure: "network" });
    } finally {
      clearTimeout(timer);
    }

    const body = await response.json().catch(() => null) as CloudflareEnvelope | null;
    if (!response.ok || !body || body.success !== true) {
      // Record the classified failure before surfacing it: a pool-exhaustion
      // code stops this route for the rest of the UTC day and a temporary-
      // capacity code starts its short cooldown, so later requests in this
      // process skip the route instead of repeating a doomed attempt.
      noteCloudflareUpstreamFailure(body, options.nowMs ?? Date.now());
      throw inferenceFailure(response.status, body);
    }
    const rawText = extractInferenceText(body.result);
    if (!rawText) {
      throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true, undefined, {
        ...emptyResponseDiagnostic(body, completionTokenBudget),
        ...(prepared.findingsJson ? { findingsJsonRejectReason: "empty" as const, responseBodyChars: 0 } : {}),
      });
    }
    // Findings-JSON contract: deterministic partial adoption; only an
    // empty body, unreadable JSON, or an empty conclusion rejects, and
    // the diagnostic then carries the reason code plus body length —
    // never the body, and never a content-empty mislabel for a
    // non-empty body.
    const parsedFindings = prepared.findingsJson ? parseOriginReviewFindingsJsonWithDiagnostic(rawText) : null;
    const findings = parsedFindings?.payload ?? null;
    const plainTextFallback = prepared.findingsJson && findings === null
      ? plainTextFallbackRecord(parsedFindings)
      : undefined;
    if (prepared.findingsJson && findings === null && !plainTextFallback) {
      const { emptyResponseShape: _shape, ...diagnostic } = emptyResponseDiagnostic(body, completionTokenBudget);
      throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true, undefined, {
        ...diagnostic,
        findingsJsonRejectReason: parsedFindings?.rejectReason ?? "schema",
        ...(parsedFindings?.rejectDetail ? { findingsJsonRejectDetail: parsedFindings.rejectDetail } : {}),
        responseBodyChars: parsedFindings?.bodyChars ?? rawText.length,
      });
    }
    const text = findings
      ? renderOriginReviewFindings(findings)
      : plainTextFallback
        ? renderOriginReviewFindingsPlainTextFallback(rawText, plainTextFallback.detail)
        : rawText;
    const usage = extractUsage(body);
    return composeOriginCloudflareResult(text, transport, providerRequest, usage, completionTokenBudget, plainTextFallback);
  } catch (error) {
    throw withCloudflareTransportCount(error, transport);
  }
}

/**
 * Streaming variant of the Cloudflare executor, used by the failover
 * dispatcher's streaming entry so a second-route answer is displayed
 * progressively instead of arriving as one block after the full generation.
 * Every pre-send proof is identical to the blocking executor (the shared
 * prepare step above): this route's $0 guarantee is established before the
 * request is sent (Workers Free plan proof, current catalog evidence), and
 * the response itself carries no per-fragment billing or served-model
 * metadata to verify — the model identity is fixed by the request URL and
 * the usage accounting is post-hoc, exactly as in the blocking executor.
 * Text fragments may therefore be forwarded as they arrive in incremental
 * release mode; in hold mode the accumulated text is released once, after
 * the stream terminates and the result passes the same assertion as the
 * blocking executor's. The returned text is the trimmed accumulation,
 * identical to the blocking executor's text for the same generation; only
 * the delivery split changes.
 */
export type OriginCloudflareStreamExecutor = (
  providerRequest: OriginProviderExecutionRequest,
  handlers: OriginProviderStreamHandlers,
  env: NodeJS.ProcessEnv,
  fetchImpl: OriginFetch,
  options: OriginCloudflareExecutionOptions,
) => Promise<OriginProviderExecutionResult>;

interface CloudflareStreamEvent {
  response?: unknown;
  usage?: unknown;
  choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
}

function cloudflareStreamFragment(event: CloudflareStreamEvent): string {
  if (typeof event.response === "string") return event.response;
  const content = event.choices?.[0]?.delta?.content;
  return typeof content === "string" ? content : "";
}

/**
 * Reads a Workers AI SSE stream, handing each `data:` payload to the
 * callback as it arrives. Mirrors the primary stream client's reader:
 * lines may split across network chunks, comment lines are skipped, and a
 * trailing unterminated line is flushed at end of stream.
 */
async function consumeCloudflareSseStream(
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

export async function executeOriginCloudflareProviderStream(
  providerRequest: OriginProviderExecutionRequest,
  handlers: OriginProviderStreamHandlers,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: OriginFetch = fetch,
  options: OriginCloudflareExecutionOptions = {},
): Promise<OriginProviderExecutionResult> {
  const credentials = resolveCloudflareRouteCredentials(env, options);
  const transport = { count: 0 };
  try {
    const prepared = await prepareOriginCloudflareInference(providerRequest, credentials, fetchImpl, options, transport);
    const incrementalRelease = providerRequest.streamRelease === "incremental" && !prepared.findingsJson && !prepared.splitReviewUnit;
    const controller = new AbortController();
    // Unlike the blocking executor — whose timer only needs to cover the
    // wait for the response — the streaming timer stays armed for the whole
    // read: once the dispatcher has delivered the first fragment it no
    // longer aborts this route, so this cap is the only bound on a stalled
    // stream (the primary stream client is bounded the same way).
    const timer = setTimeout(() => controller.abort(), prepared.timeoutMs);
    try {
      transport.count += 1;
      const response = await fetchImpl(
        `${CLOUDFLARE_API_BASE}/accounts/${credentials.accountId}/ai/run/${ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_MODEL}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${credentials.aiToken}` },
          body: JSON.stringify({
            messages: prepared.messages,
            max_tokens: prepared.completionTokenBudget,
            temperature: 0.2,
            stream: true,
            // Same findings-JSON-only thinking suppression as the
            // blocking executor; normal stream bodies are unchanged.
            ...((prepared.findingsJson || prepared.splitReviewUnit || prepared.suppressThinking) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          }),
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null) as CloudflareEnvelope | null;
        // Same failure bookkeeping as the blocking executor: a pool-exhaustion
        // code stops this route for the rest of the UTC day and a temporary-
        // capacity code starts its short cooldown, so later requests in this
        // process skip the route instead of repeating a doomed attempt.
        noteCloudflareUpstreamFailure(body, options.nowMs ?? Date.now());
        throw inferenceFailure(response.status, body);
      }
      let output = "";
      let doneSeen = false;
      let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      let streamFinishReason: string | undefined;
      let streamReasoningTokens: number | undefined;
      await consumeCloudflareSseStream(response, (payload) => {
        if (payload === "[DONE]") { doneSeen = true; return; }
        let event: CloudflareStreamEvent;
        try {
          event = JSON.parse(payload) as CloudflareStreamEvent;
        } catch {
          throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true);
        }
        if (event.usage !== undefined) {
          usage = extractUsage({ usage: event.usage } as CloudflareEnvelope);
          streamReasoningTokens = extractReasoningTokens({ usage: event.usage } as CloudflareEnvelope) ?? streamReasoningTokens;
        }
        const observedFinish = safeOriginFinishReason(event.choices?.[0]?.finish_reason);
        if (observedFinish) streamFinishReason = observedFinish;
        const fragment = cloudflareStreamFragment(event);
        if (fragment) {
          output += fragment;
          if (incrementalRelease) handlers.onDelta(fragment);
        }
      });
      if (!doneSeen || !output.trim()) {
        throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true, undefined, {
          ...(streamFinishReason ? { finishReason: streamFinishReason } : {}),
          usagePromptTokens: usage.promptTokens,
          usageCompletionTokens: usage.completionTokens,
          ...(streamReasoningTokens !== undefined ? { usageReasoningTokens: streamReasoningTokens } : {}),
          completionLimitReached: streamFinishReason === "length" || (usage.completionTokens > 0 && usage.completionTokens >= prepared.completionTokenBudget),
          emptyResponseShape: !doneSeen ? "stream-no-done" : "stream-empty",
          ...(prepared.findingsJson && doneSeen ? { findingsJsonRejectReason: "empty" as const, responseBodyChars: 0 } : {}),
        });
      }
      const parsedFindings = prepared.findingsJson ? parseOriginReviewFindingsJsonWithDiagnostic(output.trim()) : null;
      const findings = parsedFindings?.payload ?? null;
      const plainTextFallback = prepared.findingsJson && findings === null
        ? plainTextFallbackRecord(parsedFindings)
        : undefined;
      if (prepared.findingsJson && findings === null && !plainTextFallback) {
        throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true, undefined, {
          ...(streamFinishReason ? { finishReason: streamFinishReason } : {}),
          usagePromptTokens: usage.promptTokens,
          usageCompletionTokens: usage.completionTokens,
          ...(streamReasoningTokens !== undefined ? { usageReasoningTokens: streamReasoningTokens } : {}),
          completionLimitReached: streamFinishReason === "length",
          findingsJsonRejectReason: parsedFindings?.rejectReason ?? "schema",
        ...(parsedFindings?.rejectDetail ? { findingsJsonRejectDetail: parsedFindings.rejectDetail } : {}),
          responseBodyChars: parsedFindings?.bodyChars ?? output.trim().length,
        });
      }
      const result = composeOriginCloudflareResult(
        findings
          ? renderOriginReviewFindings(findings)
          : plainTextFallback
            ? renderOriginReviewFindingsPlainTextFallback(output.trim(), plainTextFallback.detail)
            : output.trim(),
        transport, providerRequest, usage, prepared.completionTokenBudget, plainTextFallback,
      );
      // Hold mode releases the verified full text once, at the end, exactly
      // like the blocking executor's single delivery; incremental mode has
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
  } catch (error) {
    throw withCloudflareTransportCount(error, transport);
  }
}

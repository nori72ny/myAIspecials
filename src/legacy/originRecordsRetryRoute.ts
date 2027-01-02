/**
 * Route advancement for the records path's fresh retry (design §10,
 * R-PR-5).
 *
 * The records synthesis runs through the failover dispatcher, so its
 * result has already consumed whichever routes it needed. Re-running
 * the same dispatch for the retry would start again at route 1 — the
 * route that just produced unusable records — so the retry instead
 * executes directly on the route AFTER the one that served the
 * initial result: route 1 → the Cloudflare route, route 2 → the Groq
 * route, route 3 → no next route exists and the retry does not fire.
 *
 * This module owns the three pieces both grounded routers share:
 * identifying the serving route from a result, building the
 * `executeRetry` callback the records helper consumes, and the $0
 * assertion that understands every result shape the records path can
 * now consume (failover composites, bare route-1 results, and the
 * retry's bare route-2/route-3 results). The failover dispatcher
 * itself is untouched: route execution here mirrors its route
 * runners (same route-plan builders, same timeout raise, same
 * executor options) minus the dispatcher's total-budget race — the
 * records helper's own time gate (§10) is the retry's budget
 * discipline, and the route executors keep their internal caps.
 */
import {
  buildOriginCloudflareRoutePlan,
  buildOriginGroqRoutePlan,
  ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID,
  ORIGIN_GROQ_FREE_PROVIDER_ID,
  ORIGIN_OPENROUTER_FREE_PROVIDER_ID,
  type OriginExecutionPlanFailureCode,
} from "../lib/orchestration/OriginExecutionPolicy.js";
import type { OriginCloudflareFreeModelEvidence } from "../lib/orchestration/OriginCloudflareFreeModelCatalog.js";
import type { OriginGroqFreeModelEvidence } from "../lib/orchestration/OriginGroqFreeModelCatalog.js";
import {
  OriginProviderError,
  type OriginFetch,
  type OriginProviderErrorCode,
  type OriginProviderExecutionRequest,
  type OriginProviderExecutionResult,
} from "./originProviderClient.js";
import { GROUNDED_RESEARCH_SYNTHESIS_RETRY_TIME_GATE_MS } from "../research/groundedResearchSynthesisV12.js";
import {
  assertOriginCloudflareExecutionResult,
  executeOriginCloudflareProvider,
  isOriginCloudflareFailoverEnabled,
  resolveOriginCloudflareCredentials,
} from "./originCloudflareProviderClient.js";
import {
  assertOriginGroqExecutionResult,
  executeOriginGroqProvider,
  isOriginGroqRouteConfigured,
} from "./originGroqProviderClient.js";
import {
  assertOriginZeroCostExecutionResultWithFailover,
} from "./originProviderFailover.js";

/**
 * Records-retry route cap (unchanged by the 2026-12-25 chat wait
 * separation): a research synthesis retry stays inside its own window,
 * so its plan timeout and first-result-too-slow threshold keep 52s
 * even though the general chat budget rose to 90s.
 */
const ORIGIN_RECORDS_RETRY_ROUTE_TIMEOUT_MS = 52_000;

/** The dispatcher's fixed route order: 1 OpenRouter, 2 Cloudflare, 3 Groq. */
export type GroundedResearchServingRoute = 1 | 2 | 3;

/**
 * Which route served a synthesis result (design §10's advancement
 * input). The composite `attempts` record is authoritative — its
 * last succeeded attempt is the serving route; the single-route
 * `routingEvidence` (attempt number, then provider name) covers bare
 * results, including the retry's own route-2/route-3 results. Null
 * when neither identifies a route in the fixed order: the caller
 * treats that as "no next route" and the retry does not fire, which
 * matches reality whenever the failover routes are not configured
 * (a bare route-1 result without usable evidence has no derivable
 * successor worth assuming).
 */
export function identifyGroundedResearchServingRoute(
  result: OriginProviderExecutionResult,
): GroundedResearchServingRoute | null {
  const attempts = result.attempts ?? [];
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const attempt = attempts[index];
    if (attempt.outcome !== "succeeded") continue;
    if (attempt.providerId === ORIGIN_OPENROUTER_FREE_PROVIDER_ID) return 1;
    if (attempt.providerId === ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID) return 2;
    if (attempt.providerId === ORIGIN_GROQ_FREE_PROVIDER_ID) return 3;
    return null;
  }
  const evidence = result.routingEvidence;
  if (evidence.attempt === 1 || evidence.attempt === 2 || evidence.attempt === 3) {
    return evidence.attempt;
  }
  if (evidence.provider === "OpenRouter") return 1;
  if (evidence.provider === "Cloudflare") return 2;
  if (evidence.provider === "Groq") return 3;
  return null;
}

export interface GroundedResearchRecordsRetryRouteDeps {
  env: NodeJS.ProcessEnv;
  fetchImpl?: OriginFetch;
  /** Evidence-freshness clock handed to the route-plan builders and executors. */
  nowMs?: number;
  /**
   * Absolute epoch ms by which the retry's route execution must
   * finish (2026-12-05, §94): the research deadline the caller
   * manages — the chat router passes grounded start + 35s, the
   * research router passes handler start + its 50s retry gate.
   * The window is evaluated at EXECUTION time, not at executor
   * creation: the retry runs after the initial synthesis, so the
   * remaining time then is what matters. Unset means no deadline
   * is known and the retry runs exactly as before (unbounded
   * except for the route executors' own caps).
   */
  deadlineAtMs?: number;
  /**
   * Clock the deadline window is measured against. The deadline
   * is an absolute timestamp in the CALLER's clock domain (the
   * routers' grounded/catalog clock, which tests may fake), so
   * the window must read the same clock — comparing a faked
   * deadline against real Date.now() would see an already-past
   * deadline and skip every retry. Defaults to real time.
   */
  now?: () => number;
  cloudflareCatalog?: readonly OriginCloudflareFreeModelEvidence[];
  groqCatalog?: readonly OriginGroqFreeModelEvidence[];
  /** Test seams, mirroring OriginProviderFailoverOptions. */
  cloudflareExecute?: typeof executeOriginCloudflareProvider;
  groqExecute?: typeof executeOriginGroqProvider;
}

/**
 * Which derivation stage produced a no-next-route skip (R-PR-8d,
 * RPR8_DESIGN_2026-11-15 §8d). Until this PR every stage below
 * collapsed into the records helper's single "no-next-route" skip
 * reason, so a production log line could not distinguish a request
 * the final route had already served (a legitimate skip — no next
 * route exists) from a derivation that failed on an earlier route.
 * The plan-failure variants carry the route-plan builder's failure
 * code after the colon (FREE_MODEL_EVIDENCE_STALE /
 * FREE_MODEL_CATALOG_INVALID in practice).
 */
export type GroundedResearchRecordsRetrySkipDetail =
  | "route-unidentifiable"
  | "final-route"
  | "cloudflare-not-enabled"
  | "cloudflare-not-credentialed"
  | "groq-not-configured"
  | `cloudflare-plan-failed:${OriginExecutionPlanFailureCode}`
  | `groq-plan-failed:${OriginExecutionPlanFailureCode}`
  /**
   * 2026-12-05, §94: the deadline window was already exhausted
   * when the retry would have executed — no time is left for
   * another route inside the research deadline.
   */
  | "time-budget"
  /**
   * 2026-12-05, §94: the first result itself took the whole
   * route timeout (52s) to arrive, so the research deadline is
   * already blown and another route cannot fit either.
   */
  | "first-result-too-slow";

/**
 * The detailed no-next-route outcome: instead of a bare null, the
 * detailed executor returns this carrier naming the stage that
 * produced the skip. The records helper records the detail in its
 * stage metrics next to the standing "no-next-route" reason
 * (R-PR-8d); every other consumer keeps the bare-null contract.
 */
export interface GroundedResearchRecordsRetrySkip {
  skipDetail: GroundedResearchRecordsRetrySkipDetail;
}

type GroundedResearchRecordsRetryDerivation =
  | { kind: "executed"; result: OriginProviderExecutionResult }
  | { kind: "skipped"; skipDetail: GroundedResearchRecordsRetrySkipDetail };

/**
 * Window for one records-retry route execution (2026-12-05, §94
 * DR-P77/P2): the 2026-12-05 ×10 re-measurement showed a retry
 * stage Cloudflare attempt running to the 52s route timeout with
 * no total-budget window at all — the route executors keep their
 * own caps, and the records helper's time gate only decides
 * WHETHER the retry fires, never how long it may run — so a
 * retry could consume 52s against a 35s research deadline. The
 * window is derived from the caller's deadline the same way the
 * router derives its synthesis window: the retry cap first, then
 * remaining − reserve. The cap mirrors
 * ORIGIN_RESEARCH_RETRY_BUDGET_MS (8s) and the reserve mirrors
 * ORIGIN_RESEARCH_RESERVE_MS (5s); both live in the chat router
 * and are repeated here because this module must not import the
 * router (circular). Null when no deadline was passed: the retry
 * runs exactly as before.
 */
const GROUNDED_RESEARCH_RECORDS_RETRY_WINDOW_CAP_MS = 8_000;
const GROUNDED_RESEARCH_RECORDS_RETRY_WINDOW_RESERVE_MS = 5_000;

function retryRouteWindowMs(deps: GroundedResearchRecordsRetryRouteDeps): number | null {
  if (deps.deadlineAtMs === undefined) return null;
  const nowMs = deps.now?.() ?? Date.now();
  return Math.min(
    GROUNDED_RESEARCH_RECORDS_RETRY_WINDOW_CAP_MS,
    deps.deadlineAtMs - nowMs - GROUNDED_RESEARCH_RECORDS_RETRY_WINDOW_RESERVE_MS,
  );
}

function retryRouteTimeoutError(transportRequestCount: number): OriginProviderError {
  return new OriginProviderError("PROVIDER_TIMEOUT", "無料AIがタイムアウトしました。", 504, true, undefined, {
    transportFailure: "timeout",
    transportRequestCount,
  });
}

/**
 * The dispatcher's bounded-fetch shape, mirrored locally (see
 * createAttemptBoundedFetch in originProviderFailover.ts): every
 * call is counted and carries the attempt's abort signal merged
 * with any signal the executor set itself, so the window cut also
 * stops the underlying request instead of leaving it to run to
 * the route executor's own 52s cap in the background.
 */
function mergeRetryAbortSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (a.aborted) return a;
  if (b.aborted) return b;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  a.addEventListener("abort", onAbort, { once: true });
  b.addEventListener("abort", onAbort, { once: true });
  return controller.signal;
}

function createRetryBoundedFetch(
  fetchImpl: OriginFetch,
  routeController: AbortController,
  transport: { count: number },
): OriginFetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (routeController.signal.aborted) {
      return Promise.reject(routeController.signal.reason ?? new Error("AbortError"));
    }
    transport.count += 1;
    const signal = init?.signal
      ? mergeRetryAbortSignals(init.signal, routeController.signal)
      : routeController.signal;
    return fetchImpl(input, { ...init, signal });
  };
}

/**
 * Runs one retry-route execution inside its deadline window (or
 * unbounded when no deadline was passed). The shape mirrors the
 * dispatcher's bounded runners: the executor is raced against
 * the window, and a window win aborts the attempt's fetches and
 * surfaces as a PROVIDER_TIMEOUT availability error, which the
 * callers contain in their retry layer exactly like any other
 * execution failure. The abandoned promise's late settlement is
 * always handled, never unhandled.
 */
async function runRetryRouteWithinWindow<T>(
  windowMs: number | null,
  fetchImpl: OriginFetch,
  run: (fetch: OriginFetch) => Promise<T>,
): Promise<T> {
  if (windowMs === null) return run(fetchImpl);
  const routeController = new AbortController();
  const transport = { count: 0 };
  const boundedFetch = createRetryBoundedFetch(fetchImpl, routeController, transport);
  const routePromise = run(boundedFetch);
  routePromise.catch(() => undefined);
  const settled: Promise<
    | { kind: "result"; result: T }
    | { kind: "error"; error: unknown }
  > = routePromise.then(
    (result) => ({ kind: "result" as const, result }),
    (error) => ({ kind: "error" as const, error }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<"budget">((resolve) => {
    timer = setTimeout(() => resolve("budget"), Math.max(1, windowMs));
  });
  const winner = await Promise.race([settled, budget]);
  if (winner === "budget") {
    routeController.abort();
    throw retryRouteTimeoutError(transport.count);
  }
  if (timer) clearTimeout(timer);
  if (winner.kind === "error") throw winner.error;
  return winner.result;
}

/**
 * Execute the same request directly on one failover route (2 =
 * Cloudflare, 3 = Groq): derive that route's plan from the request's
 * plan and run the route's own executor, mirroring the dispatcher's
 * route runners. Configuration and plan failures return a named skip
 * (R-PR-8d vocabulary) instead of spending an execution; execution
 * errors propagate to the caller, which contains them in its retry
 * layer. Shared by the records derivation below (which advances one
 * route past the serving route) and by the synthesis provider-
 * failure retry (which picks the first route the failed dispatch
 * did not already execute).
 *
 * 2026-12-05, §94: the execution runs inside the deadline window
 * (above) when the caller passed one. When the window is already
 * exhausted the retry does not execute at all and returns the
 * "time-budget" skip instead of spending an execution the deadline
 * cannot contain.
 */
async function executeGroundedResearchRetryRoute(
  deps: GroundedResearchRecordsRetryRouteDeps,
  request: OriginProviderExecutionRequest,
  route: 2 | 3,
): Promise<GroundedResearchRecordsRetryDerivation> {
  const windowMs = retryRouteWindowMs(deps);
  if (windowMs !== null && windowMs <= 0) {
    return { kind: "skipped", skipDetail: "time-budget" };
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (route === 2) {
    if (!isOriginCloudflareFailoverEnabled(deps.env)) {
      return { kind: "skipped", skipDetail: "cloudflare-not-enabled" };
    }
    if (!resolveOriginCloudflareCredentials(deps.env)) {
      return { kind: "skipped", skipDetail: "cloudflare-not-credentialed" };
    }
    const planResult = buildOriginCloudflareRoutePlan(
      { ...request.plan, timeoutMs: Math.max(request.plan.timeoutMs, ORIGIN_RECORDS_RETRY_ROUTE_TIMEOUT_MS) },
      { cloudflareFreeModelCatalog: deps.cloudflareCatalog, nowMs: deps.nowMs },
    );
    if (planResult.ok === false) return { kind: "skipped", skipDetail: `cloudflare-plan-failed:${planResult.code}` };
    const execute = deps.cloudflareExecute ?? executeOriginCloudflareProvider;
    const result = await runRetryRouteWithinWindow(windowMs, fetchImpl, (boundedFetch) => execute(
      { plan: planResult.plan, messages: request.messages, systemInstruction: request.systemInstruction, synthesisSourceCount: request.synthesisSourceCount },
      deps.env,
      boundedFetch,
      { catalog: deps.cloudflareCatalog, nowMs: deps.nowMs },
    ));
    return { kind: "executed", result };
  }
  if (!isOriginGroqRouteConfigured(deps.env)) {
    return { kind: "skipped", skipDetail: "groq-not-configured" };
  }
  const planResult = buildOriginGroqRoutePlan(
    { ...request.plan, timeoutMs: Math.max(request.plan.timeoutMs, ORIGIN_RECORDS_RETRY_ROUTE_TIMEOUT_MS) },
    { groqFreeModelCatalog: deps.groqCatalog, nowMs: deps.nowMs },
  );
  if (planResult.ok === false) return { kind: "skipped", skipDetail: `groq-plan-failed:${planResult.code}` };
  const execute = deps.groqExecute ?? executeOriginGroqProvider;
  const result = await runRetryRouteWithinWindow(windowMs, fetchImpl, (boundedFetch) => execute(
    {
      plan: planResult.plan,
      messages: request.messages,
      systemInstruction: request.systemInstruction,
      groqSystemInstruction: request.groqSystemInstruction,
      synthesisSourceCount: request.synthesisSourceCount,
    },
    deps.env,
    boundedFetch,
    { catalog: deps.groqCatalog, nowMs: deps.nowMs },
  ));
  return { kind: "executed", result };
}

/**
 * The derivation both executor factories share: identify the serving
 * route, derive the NEXT route's plan, and execute the same request
 * on that route. Each early exit names its stage (R-PR-8d) instead of
 * collapsing into a bare null; execution errors propagate to the
 * caller, which contains them in the retry layer (design §10).
 */
async function deriveGroundedResearchRecordsRetryExecution(
  deps: GroundedResearchRecordsRetryRouteDeps,
  request: OriginProviderExecutionRequest,
  firstResult: OriginProviderExecutionResult,
): Promise<GroundedResearchRecordsRetryDerivation> {
  const route = identifyGroundedResearchServingRoute(firstResult);
  if (route === null) return { kind: "skipped", skipDetail: "route-unidentifiable" };
  if (route === 3) return { kind: "skipped", skipDetail: "final-route" };
  // 2026-12-05, §94: a first result whose serving attempt itself
  // took the whole route timeout (52s) to arrive is not retried.
  // The research deadline (35s) is already blown by such a wait —
  // the RM-2 ×10 runs showed a slow invalid response only burning
  // another 52s on the retry — so no other route can fit either.
  // The serving attempt is the last succeeded attempt in the
  // composite record; a bare result without attempts carries no
  // duration, so the guard cannot apply and the retry proceeds
  // exactly as before.
  const attempts = firstResult.attempts ?? [];
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const attempt = attempts[index];
    if (attempt.outcome !== "succeeded") continue;
    if (attempt.durationMs !== undefined && attempt.durationMs >= ORIGIN_RECORDS_RETRY_ROUTE_TIMEOUT_MS) {
      return { kind: "skipped", skipDetail: "first-result-too-slow" };
    }
    break;
  }
  return executeGroundedResearchRetryRoute(deps, request, route === 1 ? 2 : 3);
}

/**
 * Builds the records helper's `executeRetry` callback: given the
 * initial records request and its result, derive the NEXT route's
 * plan from the request's plan and execute the same request on that
 * route. Returns null — the helper's no-next-route skip — when the
 * initial execution already reached route 3, when its route cannot
 * be identified, when the next route is not configured in this
 * environment, or when the next route's plan cannot be derived (for
 * example stale free-model evidence: the route executors would
 * refuse it as well, so no execution is spent finding out). Execution
 * errors propagate to the helper, which contains them in the retry
 * layer (design §10).
 */
export function createGroundedResearchRecordsRetryExecutor(
  deps: GroundedResearchRecordsRetryRouteDeps,
): (
  request: OriginProviderExecutionRequest,
  firstResult: OriginProviderExecutionResult,
) => Promise<OriginProviderExecutionResult | null> {
  return async (request, firstResult) => {
    const derivation = await deriveGroundedResearchRecordsRetryExecution(deps, request, firstResult);
    return derivation.kind === "executed" ? derivation.result : null;
  };
}

/**
 * The detailed variant the grounded routers wire (R-PR-8d): same
 * derivation and execution as
 * `createGroundedResearchRecordsRetryExecutor`, but a no-next-route
 * outcome returns the skip carrier naming the derivation stage
 * instead of a bare null, so the records helper can record WHICH
 * stage skipped in its stage metrics. Execution errors propagate
 * exactly as in the bare variant.
 */
export function createGroundedResearchRecordsRetryExecutorWithDetail(
  deps: GroundedResearchRecordsRetryRouteDeps,
): (
  request: OriginProviderExecutionRequest,
  firstResult: OriginProviderExecutionResult,
) => Promise<OriginProviderExecutionResult | GroundedResearchRecordsRetrySkip> {
  return async (request, firstResult) => {
    const derivation = await deriveGroundedResearchRecordsRetryExecution(deps, request, firstResult);
    return derivation.kind === "executed" ? derivation.result : { skipDetail: derivation.skipDetail };
  };
}

/**
 * The $0 assertion for every result shape the records path consumes.
 * Failover composites and bare route-1 results go through the
 * standing failover assertion, exactly as before this PR. The
 * retry's bare route-2/route-3 results carry no `attempts` and would
 * fail that assertion's route-1 identity checks, so they are verified
 * by their own route's assertion instead — the same per-route
 * verification the dispatcher applies inside a composite. Used at
 * the records call sites only; every other caller keeps the standing
 * assertion.
 */
export function assertGroundedResearchRecordsZeroCost(
  result: OriginProviderExecutionResult,
  expectedPrimaryModel: string,
): void {
  if (result.attempts === undefined) {
    if (result.routingEvidence.provider === "Cloudflare") {
      assertOriginCloudflareExecutionResult(result);
      return;
    }
    if (result.routingEvidence.provider === "Groq") {
      assertOriginGroqExecutionResult(result);
      return;
    }
  }
  assertOriginZeroCostExecutionResultWithFailover(result, expectedPrimaryModel);
}

// ---------------------------------------------------------------------------
// Provider-failure retry for the TEXT synthesis path (K-06 案A,
// SOURCES_ONLY_FALLBACK_DIAGNOSIS_2026-11-25 §案A-2)
// ---------------------------------------------------------------------------

/**
 * Why the synthesis provider-failure retry did not execute: the
 * standing route-derivation stages (R-PR-8d vocabulary), plus the
 * retry's own gates. Codes only — safe for logs and routing records.
 */
export type GroundedResearchSynthesisProviderRetrySkipDetail =
  | "not-provider-failure"
  | "time-budget"
  | "all-routes-attempted"
  | GroundedResearchRecordsRetrySkipDetail;

export type GroundedResearchSynthesisProviderRetryOutcome =
  | { kind: "executed"; result: OriginProviderExecutionResult; route: 2 | 3 }
  | { kind: "skipped"; skipDetail: GroundedResearchSynthesisProviderRetrySkipDetail }
  /**
   * Round-5 measure 5-2a: a candidate route was selected and
   * EXECUTED, and the execution itself failed. The route and the
   * error code ride the outcome so the router can record the
   * attempt in the response's routing observation — before this
   * outcome existed, the execution error propagated as a bare
   * throw, the router discarded it, and a provider-failed landing
   * carried providerRouting null with no record of which routes
   * and models were ever tried (the round-5 probes could not
   * attribute 6 of 8 synthesis failures to a route at all). The
   * router still keeps the INITIAL failure as the outcome; this
   * kind only adds the observation.
   */
  | { kind: "failed"; route: 2 | 3; errorCode: OriginProviderErrorCode };

/**
 * The retry executor the grounded routers wire for the text
 * synthesis path: given the synthesis request, the error the
 * initial execution threw, and the elapsed grounded time, execute
 * the request once on a route the failed dispatch did not already
 * execute — or report why not. A candidate execution failure is
 * returned as the "failed" outcome (round-5 measure 5-2a), not
 * thrown; the router keeps the initial failure as the outcome.
 */
export type GroundedResearchSynthesisProviderRetryExecutor = (
  request: OriginProviderExecutionRequest,
  error: unknown,
  elapsedMs: number,
) => Promise<GroundedResearchSynthesisProviderRetryOutcome>;

/**
 * Provider failures the retry exists for (diagnosis §2.1): rate
 * limiting, timeouts, unavailability, and invalid responses — the
 * availability family the failover dispatcher itself retries across
 * routes. Integrity failures (cost / routing / policy codes) are
 * never retried: another route cannot cure them, and the standing
 * fail-closed handling must see the original error.
 */
const SYNTHESIS_PROVIDER_RETRY_ERROR_CODES: ReadonlySet<string> = new Set([
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_TIMEOUT",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_INVALID_RESPONSE",
]);

function routeForFailoverAttemptProvider(providerId: string): GroundedResearchServingRoute | null {
  if (providerId === ORIGIN_OPENROUTER_FREE_PROVIDER_ID) return 1;
  if (providerId === ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID) return 2;
  if (providerId === ORIGIN_GROQ_FREE_PROVIDER_ID) return 3;
  return null;
}

/**
 * Builds the text-path synthesis provider-failure retry (K-06 案A).
 *
 * The text synthesis runs through the failover dispatcher, so by the
 * time it throws, the dispatcher has usually already consumed every
 * configured route — re-running the same dispatch would only repeat
 * the failure. The retry therefore mirrors the records path's fresh
 * retry (design §10): it executes the SAME request directly on a
 * route the failed dispatch did not execute, at most once, inside
 * the standing 50-second synthesis time gate. Which routes were
 * executed is read from the thrown error's failover-attempt evidence
 * (the dispatcher attaches it to the terminal error); an attempt
 * recorded as "skipped" never executed and does not consume its
 * route. Route 1 is never a candidate: it is the primary the
 * dispatcher starts from (and is stopped by standing disposition),
 * so a retry there would be a same-route repeat, not the
 * different-route retry the diagnosis prescribes. A candidate whose
 * route is not configured or whose plan cannot be derived falls
 * through to the next candidate; a candidate that executes and
 * fails ends the retry — returned as the "failed" outcome naming
 * the route and the error code (round-5 measure 5-2a), so the
 * router can record the attempt before keeping the initial
 * failure as the outcome.
 */
export function createGroundedResearchSynthesisProviderRetryExecutor(
  deps: GroundedResearchRecordsRetryRouteDeps,
): GroundedResearchSynthesisProviderRetryExecutor {
  return async (request, error, elapsedMs) => {
    if (!(error instanceof OriginProviderError) || !SYNTHESIS_PROVIDER_RETRY_ERROR_CODES.has(error.code)) {
      return { kind: "skipped", skipDetail: "not-provider-failure" };
    }
    if (elapsedMs > GROUNDED_RESEARCH_SYNTHESIS_RETRY_TIME_GATE_MS) {
      return { kind: "skipped", skipDetail: "time-budget" };
    }
    const executedRoutes = new Set<GroundedResearchServingRoute>();
    for (const attempt of error.diagnostic?.failoverAttempts ?? []) {
      if (attempt.outcome === "skipped" || attempt.outcome === "succeeded") continue;
      const route = routeForFailoverAttemptProvider(attempt.providerId);
      if (route !== null) executedRoutes.add(route);
    }
    let skipDetail: GroundedResearchSynthesisProviderRetrySkipDetail = "all-routes-attempted";
    for (const candidate of [2, 3] as const) {
      if (executedRoutes.has(candidate)) continue;
      let derivation: GroundedResearchRecordsRetryDerivation;
      try {
        derivation = await executeGroundedResearchRetryRoute(deps, request, candidate);
      } catch (executionError) {
        // Round-5 measure 5-2a: the candidate executed and failed.
        // Name the route and the failure code in the outcome
        // instead of throwing the attempt away unrecorded.
        return {
          kind: "failed",
          route: candidate,
          errorCode:
            executionError instanceof OriginProviderError
              ? executionError.code
              : "PROVIDER_INTERNAL_ERROR",
        };
      }
      if (derivation.kind === "executed") {
        return { kind: "executed", result: derivation.result, route: candidate };
      }
      skipDetail = derivation.skipDetail;
    }
    return { kind: "skipped", skipDetail };
  };
}

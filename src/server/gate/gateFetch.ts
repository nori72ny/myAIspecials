import { createHash, randomUUID } from "node:crypto";
import {
  GATE_KNOWN_ORIGINS,
  type GateClassification,
  type GateReasonCode,
} from "./gateClassification.js";

/**
 * Gate shadow wiring (既定OFF・影のみ).
 *
 * Contract (03_GATEFETCH_SHADOW_DIFF_PLAN.md §3):
 * - Default OFF. Shadow observation happens only when
 *   ORIGIN_GATE_SHADOW_MODE is exactly "shadow", a valid https origin-only
 *   ORIGIN_GATE_SHADOW_URL is set, the $0 free-tier confirmation flag
 *   ORIGIN_GATE_SHADOW_FREE_CONFIRMED is exactly "true", and the kill
 *   switch ORIGIN_GATE_SHADOW_KILL is not exactly "true".
 *   Any other value — including "enforce" — is OFF. Enforce does not
 *   exist in this module.
 * - OFF: gateFetch(classification[, base]) returns the real fetch function
 *   itself (no wrapper), so behaviour, exceptions, and timing are the
 *   current ones.
 * - Shadow ON: the real request is started first, unchanged, exactly once.
 *   Observation metadata (no body, no header values, no query string) is
 *   sent fire-and-forget with a 300ms cap; every synchronous and
 *   asynchronous observation failure is swallowed. The gate verdict never
 *   blocks or rewrites the real request.
 * - Immediate stop: env kill switch (at construction / redeploy) plus an
 *   in-process latch. If the gate worker answers `x-gate-shadow: off`, or
 *   stop() is called, observation stops for this process. Restarting
 *   observation requires a process restart and a fresh approval.
 * - Logs carry only a reason code and a hash (D6: retention is the shadow
 *   period + 30 days on the worker side; no body or personal data is
 *   ever sent or logged here).
 */

export type GateFetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface GateObservation {
  observationId: string;
  classification: GateClassification;
  method: string;
  origin: string;
  /** Path with query removed and token-like segments redacted. */
  path: string;
  headerNames: string[];
  bodyKind: string;
  bodyBytes?: number;
  /** SHA-256 of a string body up to 64KiB. The body itself is never sent. */
  bodyDigest?: string;
  reasonCode: GateReasonCode;
  policyVersion: string;
  observedAt: string;
  /** D6 retention design: shadow period + 30 days, then deletion. */
  retention: "shadow-period+30d";
}

export interface GateFetchDeps {
  /** Real transport. Defaults to the global fetch, resolved at call time. */
  realFetch?: GateFetchFn;
  /** Observation sender. Defaults to POSTing metadata to the gate worker. */
  observe?: (observation: GateObservation, signal: AbortSignal) => Promise<{ shadowOff?: boolean } | void>;
  /** Receives only { reasonCode, hash }. Never bodies, values, or URLs. */
  log?: (entry: { reasonCode: GateReasonCode; hash: string }) => void;
  now?: () => Date;
  observationTimeoutMs?: number;
}

export interface GateFetch {
  (classification: GateClassification, baseFetch?: GateFetchFn): GateFetchFn;
  readonly mode: "off" | "shadow";
  readonly latchedOff: boolean;
  stop(): void;
}

const POLICY_VERSION = "gate-shadow-v1";
const DEFAULT_OBSERVATION_TIMEOUT_MS = 300;
const MAX_DIGEST_BODY_BYTES = 64 * 1024;

function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function validShadowUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return undefined;
    if (url.pathname !== "/" && url.pathname !== "") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function redactPath(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      let decoded = segment;
      try { decoded = decodeURIComponent(segment); } catch { /* keep raw */ }
      // Token-like segments (long alphanumerics, JWT-ish, hex) are redacted.
      if (/^[A-Za-z0-9_-]{16,}$/.test(decoded) || decoded.includes(".")) {
        return /^[A-Za-z0-9_-]{16,}$/.test(decoded) ? ":redacted" : segment;
      }
      return segment;
    })
    .join("/");
}

function headerNamesOf(init: RequestInit | undefined, input: string | URL | Request): string[] {
  try {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    return [...headers.keys()].sort();
  } catch {
    return [];
  }
}

function bodyMeta(init: RequestInit | undefined): { bodyKind: string; bodyBytes?: number; bodyDigest?: string } {
  const body = init?.body;
  if (body === undefined || body === null) return { bodyKind: "none" };
  if (typeof body === "string") {
    const bytes = Buffer.byteLength(body);
    return bytes <= MAX_DIGEST_BODY_BYTES
      ? { bodyKind: "string", bodyBytes: bytes, bodyDigest: hashOf(body) }
      : { bodyKind: "string", bodyBytes: bytes };
  }
  // FormData / Blob / stream / binary: kind and size only. Never read or
  // clone the body — consuming a stream would break the real request.
  const kind = body instanceof FormData ? "form-data"
    : body instanceof Blob ? "blob"
    : body instanceof URLSearchParams ? "url-search-params"
    : body instanceof ArrayBuffer ? "array-buffer"
    : ArrayBuffer.isView(body) ? "binary-view"
    : "stream-or-other";
  const size = body instanceof Blob ? body.size
    : body instanceof ArrayBuffer ? body.byteLength
    : ArrayBuffer.isView(body) ? body.byteLength
    : undefined;
  return size === undefined ? { bodyKind: kind } : { bodyKind: kind, bodyBytes: size };
}

export function createGateFetch(
  env: NodeJS.ProcessEnv = process.env,
  deps: GateFetchDeps = {},
): GateFetch {
  const log = deps.log ?? ((entry) => {
    console.error("[origin-gate-shadow]", entry.reasonCode, entry.hash);
  });
  const safeLog = (reasonCode: GateReasonCode, seed: string) => {
    try { log({ reasonCode, hash: hashOf(seed) }); } catch { /* logging must never break the caller */ }
  };

  const shadowUrl = validShadowUrl(env.ORIGIN_GATE_SHADOW_URL);
  const enabled = env.ORIGIN_GATE_SHADOW_MODE === "shadow"
    && env.ORIGIN_GATE_SHADOW_FREE_CONFIRMED === "true"
    && env.ORIGIN_GATE_SHADOW_KILL !== "true"
    && shadowUrl !== undefined;

  if (env.ORIGIN_GATE_SHADOW_MODE === "shadow" && !enabled) {
    // Misconfiguration disables shadow only; the real path is untouched.
    // One bounded log line so the failure is not silent.
    safeLog("shadow-disabled-config", "gate-shadow-config");
  }

  let latchedOff = false;
  const timeoutMs = deps.observationTimeoutMs ?? DEFAULT_OBSERVATION_TIMEOUT_MS;
  const now = deps.now ?? (() => new Date());

  const defaultObserve = async (observation: GateObservation, signal: AbortSignal) => {
    const transport: GateFetchFn = deps.realFetch ?? ((input, init) => fetch(input, init));
    const response = await transport(`${shadowUrl}/observe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(observation),
      redirect: "error",
      signal,
    });
    return { shadowOff: response.headers.get("x-gate-shadow") === "off" };
  };
  const observe = deps.observe ?? defaultObserve;

  const observeSafely = (observation: GateObservation): void => {
    if (latchedOff) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      if (typeof timer === "object" && "unref" in timer) timer.unref();
      Promise.resolve()
        .then(() => observe(observation, controller.signal))
        .then((result) => {
          clearTimeout(timer);
          if (result && result.shadowOff && !latchedOff) {
            latchedOff = true;
            safeLog("shadow-latched-off", observation.observationId);
          }
        })
        .catch(() => {
          clearTimeout(timer);
          safeLog(controller.signal.aborted ? "observation-timeout" : "observation-failed", observation.observationId);
        });
    } catch {
      safeLog("observation-failed", observation.observationId);
    }
  };

  const buildObservation = (
    classification: GateClassification,
    input: string | URL | Request,
    init: RequestInit | undefined,
  ): GateObservation => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let origin = "invalid";
    let path = ":redacted";
    let reasonCode: GateReasonCode = "shadow-observed";
    try {
      const url = new URL(rawUrl);
      origin = url.origin;
      path = redactPath(url.pathname);
      if (!GATE_KNOWN_ORIGINS[classification].includes(origin)) reasonCode = "origin-unregistered";
    } catch {
      reasonCode = "invalid-url";
    }
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    return {
      observationId: randomUUID(),
      classification,
      method,
      origin,
      path,
      headerNames: headerNamesOf(init, input),
      ...bodyMeta(init),
      reasonCode,
      policyVersion: POLICY_VERSION,
      observedAt: now().toISOString(),
      retention: "shadow-period+30d",
    };
  };

  const gateFetch = ((classification: GateClassification, baseFetch?: GateFetchFn): GateFetchFn => {
    const real: GateFetchFn = baseFetch ?? deps.realFetch ?? (globalThis.fetch as GateFetchFn);
    if (!enabled) return real;
    return (input, init) => {
      // 1. Start the real request first, exactly as today, exactly once.
      const result = real(input, init);
      // 2. Observe metadata only, fire-and-forget. Never awaited, never
      //    allowed to throw into or delay the real path.
      if (!latchedOff) {
        try {
          observeSafely(buildObservation(classification, input, init));
        } catch {
          safeLog("observation-failed", classification);
        }
      }
      // 3. Return the real result untouched (shadow never blocks).
      return result;
    };
  }) as GateFetch;

  const withControls = Object.assign(gateFetch, {
    mode: (enabled ? "shadow" : "off") as "off" | "shadow",
    stop: () => {
      if (!latchedOff) {
        latchedOff = true;
        safeLog("shadow-latched-off", "manual-stop");
      }
    },
  });
  Object.defineProperty(withControls, "latchedOff", { get: () => latchedOff });
  return withControls as GateFetch;
}

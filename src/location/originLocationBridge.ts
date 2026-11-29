import { readUseCurrentLocationEnabled } from "../hooks/usePersonalSettings";
import { extractOriginWeatherPlace } from "../search/originSearchClassifier";
import {
  isOriginCurrentLocationDependent,
  originDirectionsNeedsCurrentLocation,
  parseOriginDirectionsQuestion,
} from "./originDirections";
import {
  acquireOriginCurrentLocation,
  type OriginCoordinates,
  type OriginLocationFailureReason,
  type OriginLocationResult,
} from "./originLocation";
import {
  reverseGeocodeOriginLocation,
  type OriginReverseGeocodeResult,
} from "./originReverseGeocoder";

/**
 * The location chat bridge (location phase 1, owner-approved
 * 2026-11-29).
 *
 * Installed next to the active-context bridge in main.tsx, it wraps
 * fetch for POST /api/chat and — ONLY when the owner's "use current
 * location" settings toggle is on AND the outgoing question actually
 * presumes the current location — acquires the device position at
 * that moment, resolves it to a place name through GSI, and attaches
 * the result to the request body:
 *
 *   userLocation:    the municipality/prefecture name, attached only
 *                    for weather questions that name no place of
 *                    their own (the server's weather branch reads it
 *                    exactly as it reads a location the user typed);
 *   locationContext: { latitude, longitude, placeName? } — rounded
 *                    coordinates (~100 m) for the deterministic
 *                    directions branch and the place name for
 *                    location-aware research.
 *   locationFailure: { reason } — attached INSTEAD of the above
 *                    when acquisition itself failed, so the server
 *                    can say so instead of answering as if the
 *                    toggle were off (Q13-01).
 *
 * Everything else passes through untouched, byte for byte: toggle
 * off, no location need, geocoding failed (coordinates still attach
 * for directions), or any error anywhere — the request proceeds
 * exactly as it did before this feature existed. The position is
 * acquired per send, held in memory only, and never written to any
 * storage; nothing here runs at all while the toggle is off.
 *
 * One deliberate exception (post-deploy inspection Q13-01,
 * 2026-11-29): when the toggle is ON, the question needs the
 * location, and acquisition itself fails — permission denied, a
 * timeout, or no geolocation on this device/browser — the request
 * carries a `locationFailure: { reason }` marker instead of passing
 * through silently. Without it the server could not tell "on but
 * failed" from "off", and the owner got the plain no-location
 * answer with no sign that anything had gone wrong. The marker
 * holds only the failure reason — never a position — and the
 * server answers the affected branches in plain language.
 */

export interface OriginLocationBridgeDeps {
  isEnabled: () => boolean;
  acquire: () => Promise<OriginLocationResult>;
  reverseGeocode: (coords: OriginCoordinates) => Promise<OriginReverseGeocodeResult>;
  /** Overall budget for one acquisition + geocode, in ms (default 10,000). */
  budgetMs?: number;
}

const defaultDeps: OriginLocationBridgeDeps = {
  isEnabled: () => {
    try {
      return readUseCurrentLocationEnabled();
    } catch {
      return false;
    }
  },
  acquire: () => acquireOriginCurrentLocation(),
  reverseGeocode: (coords) => reverseGeocodeOriginLocation(coords),
};

/**
 * The server's weather test, mirrored exactly
 * (originChatValidation.isOriginWeatherRequest). An earlier version
 * of this mirror additionally required a time word （今日・明日・
 * 予報…), which the server does not — so a question like
 * 「今いる場所の天気」 was classified "nearby" here, the weather
 * place was never attached, and the server asked which region the
 * owner meant even when acquisition had succeeded (post-deploy
 * inspection Q13-01, 2026-11-29). The place half is NOT mirrored:
 * the bridge calls the server's own extractOriginWeatherPlace, so
 * a question that names a place is never overridden by the current
 * location.
 */
function isWeatherSignal(message: string): boolean {
  const normalized = message.toLowerCase();
  const hasWeatherSignal = message.includes("天気") || message.includes("傘は必要") || message.includes("傘いる") || message.includes("雨降る") || message.includes("雨？") || normalized.includes("weather");
  const hasExcludedIntent = message.includes("アプリ") || normalized.includes("api") || message.includes("設計") || message.includes("作る") || message.includes("方法") || normalized.includes("how to") || normalized.includes("build") || normalized.includes("create") || message.includes("気分");
  return hasWeatherSignal && !hasExcludedIntent;
}

export type OriginLocationNeed = "weather" | "directions" | "nearby";

/**
 * The weather place extractor reads a current-location phrase
 * （今いる場所 / 現在地 / ここ) as the "place" of a question like
 * 今いる場所の天気 — which is precisely the case that needs the
 * device position, not a named place.
 */
const CURRENT_LOCATION_PHRASES: ReadonlySet<string> = new Set(["今いる場所", "現在地", "ここ"]);

function hasNamedWeatherPlace(message: string): boolean {
  const extracted = extractOriginWeatherPlace(message);
  return extracted !== null && !CURRENT_LOCATION_PHRASES.has(extracted);
}

/** Whether this question needs the current location, and for what. */
export function detectOriginLocationNeed(message: string): OriginLocationNeed | null {
  const directions = parseOriginDirectionsQuestion(message);
  if (directions && originDirectionsNeedsCurrentLocation(directions)) return "directions";
  if (isWeatherSignal(message) && !hasNamedWeatherPlace(message)) return "weather";
  if (isOriginCurrentLocationDependent(message)) return "nearby";
  return null;
}

function lastUserMessage(body: Record<string, unknown>): string | null {
  const messages = body.messages;
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index] as { role?: unknown; content?: unknown } | null;
    if (entry && entry.role === "user" && typeof entry.content === "string" && entry.content.trim()) {
      return entry.content;
    }
  }
  return null;
}

function withBudget<T>(promise: Promise<T>, budgetMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), budgetMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

/**
 * The bridge's core: given a chat request body, return a new body
 * carrying the location fields (or, when acquisition failed, the
 * locationFailure marker), or null to forward the request
 * unchanged. Exported for tests; the fetch wrapper below is a thin
 * shell around it.
 */
export async function attachOriginLocationToChatBody(
  body: Record<string, unknown>,
  deps: OriginLocationBridgeDeps = defaultDeps,
): Promise<Record<string, unknown> | null> {
  try {
    if (!deps.isEnabled()) return null;
    const message = lastUserMessage(body);
    if (!message) return null;
    const need = detectOriginLocationNeed(message);
    if (!need) return null;
    const budgetMs = deps.budgetMs ?? 10_000;
    const attempt = (async (): Promise<OriginLocationResult> => {
      try {
        return await deps.acquire();
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    })();
    const acquired = await withBudget(attempt, budgetMs);
    // Q13-01: the toggle is on and this question needed the
    // location, so the failure itself is information the answer
    // must carry — mark the request instead of forwarding it
    // indistinguishably from the toggle-off case. A budget expiry
    // reads as a timeout; the marker holds no position.
    if (!acquired) {
      return { ...body, locationFailure: { reason: "timeout" } };
    }
    if (acquired.ok === false) {
      return { ...body, locationFailure: { reason: acquired.reason } };
    }
    const coords = acquired.coords;
    // Directions links need only the coordinates; a flight link and
    // the weather / nearby paths need the place name, so geocoding
    // is skipped for a plain directions ask (fewer external calls).
    const directions = need === "directions" ? parseOriginDirectionsQuestion(message) : null;
    const needsPlaceName = need !== "directions" || directions?.kind === "flight";
    let placeName: string | null = null;
    let weatherPlace: string | null = null;
    if (needsPlaceName) {
      const geocoded = await withBudget(deps.reverseGeocode(coords), budgetMs);
      if (geocoded && geocoded.ok) {
        placeName = geocoded.geocode.placeName;
        weatherPlace = geocoded.geocode.weatherPlace;
      }
    }
    const locationContext: Record<string, unknown> = {
      latitude: coords.latitude,
      longitude: coords.longitude,
    };
    if (placeName) locationContext.placeName = placeName;
    return {
      ...body,
      ...(need === "weather" && weatherPlace ? { userLocation: weatherPlace } : {}),
      locationContext,
    };
  } catch {
    return null;
  }
}

function isChatRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "POST") return false;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(url, "http://origin.local").pathname.endsWith("/api/chat");
  } catch {
    return url.includes("/api/chat");
  }
}

async function readJsonBody(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Record<string, unknown> | null> {
  try {
    if (typeof init?.body === "string") {
      const parsed = JSON.parse(init.body) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    }
    if (input instanceof Request) {
      const parsed = (await input.clone().json()) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Installs the bridge over window.fetch. Idempotent; a no-op outside
 * a browser window. Installed AFTER the active-context bridge in
 * main.tsx, so this wrapper is the outer one: it attaches the
 * location fields first, and the inner bridge's own spread preserves
 * them (the two bridges compose in either order).
 */
export function installOriginLocationBridge(deps: OriginLocationBridgeDeps = defaultDeps): void {
  if (typeof window === "undefined") return;
  const globalWindow = window as typeof window & { __originLocationChatBridgeInstalled?: boolean };
  if (globalWindow.__originLocationChatBridgeInstalled) return;
  globalWindow.__originLocationChatBridgeInstalled = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!isChatRequest(input, init)) return originalFetch(input, init);
    const body = await readJsonBody(input, init);
    if (!body) return originalFetch(input, init);
    const attached = await attachOriginLocationToChatBody(body, deps);
    if (!attached) return originalFetch(input, init);
    return originalFetch(input, {
      ...init,
      method: "POST",
      headers: {
        ...(init?.headers ?? (input instanceof Request ? Object.fromEntries(input.headers.entries()) : {})),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(attached),
    });
  };
}

/**
 * Current-location acquisition for ORIGIN Personal (location phase 1,
 * owner-approved 2026-11-29).
 *
 * Privacy contract (owner standing rules — $0, no retention, no
 * learning use):
 * - The position is acquired ONLY when the owner has turned the
 *   "use current location" settings toggle on AND a request actually
 *   needs the current location. The toggle gate itself lives with the
 *   callers (the chat bridge reads the persisted setting before it
 *   ever calls this module); with the toggle off, nothing here runs.
 * - Coordinates are rounded to 3 decimal places (about 100 m) at
 *   acquisition time, so no code path downstream can ever see a more
 *   precise fix than that.
 * - The result lives in memory only. This module keeps no cache and
 *   writes nothing to any storage; the browser's own position cache
 *   (maximumAge) is the only reuse, and it never leaves the device.
 *
 * Failures are typed results, never throws, so a caller can answer in
 * plain language (see originLocationFailureMessage) or simply fall
 * back to the pre-location behaviour.
 */

export interface OriginCoordinates {
  /** Latitude in degrees, rounded to 3 decimal places. */
  latitude: number;
  /** Longitude in degrees, rounded to 3 decimal places. */
  longitude: number;
}

export type OriginLocationFailureReason =
  | "unsupported"
  | "denied"
  | "timeout"
  | "unavailable";

export type OriginLocationResult =
  | { ok: true; coords: OriginCoordinates }
  | { ok: false; reason: OriginLocationFailureReason };

/** The slice of the Geolocation API this module uses (fakeable). */
export interface OriginGeolocationLike {
  getCurrentPosition: (
    success: (position: {
      coords: { latitude: number; longitude: number };
    }) => void,
    error: (error: { code: number }) => void,
    options?: {
      enableHighAccuracy?: boolean;
      timeout?: number;
      maximumAge?: number;
    },
  ) => void;
}

export interface AcquireOriginLocationDeps {
  /** Defaults to `navigator.geolocation` when available. */
  geolocation?: OriginGeolocationLike | null;
  /** Per-fix timeout in milliseconds (default 8,000). */
  timeoutMs?: number;
}

/** Rounds one coordinate component to 3 decimal places (~100 m). */
export function roundOriginCoordinate(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function roundOriginCoordinates(latitude: number, longitude: number): OriginCoordinates {
  return {
    latitude: roundOriginCoordinate(latitude),
    longitude: roundOriginCoordinate(longitude),
  };
}

function defaultGeolocation(): OriginGeolocationLike | null {
  if (typeof navigator === "undefined") return null;
  const geolocation = (navigator as { geolocation?: unknown }).geolocation;
  if (!geolocation || typeof (geolocation as OriginGeolocationLike).getCurrentPosition !== "function") {
    return null;
  }
  return geolocation as OriginGeolocationLike;
}

/**
 * Acquires the device's current position once. Never throws and never
 * persists anything; a permission prompt, when the browser shows one,
 * is the browser's own — this module cannot grant or store consent.
 */
export async function acquireOriginCurrentLocation(
  deps: AcquireOriginLocationDeps = {},
): Promise<OriginLocationResult> {
  const geolocation = deps.geolocation !== undefined ? deps.geolocation : defaultGeolocation();
  if (!geolocation) return { ok: false, reason: "unsupported" };
  const timeoutMs = deps.timeoutMs ?? 8_000;
  return new Promise<OriginLocationResult>((resolve) => {
    let settled = false;
    const settle = (result: OriginLocationResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude } = position.coords;
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
            settle({ ok: false, reason: "unavailable" });
            return;
          }
          settle({ ok: true, coords: roundOriginCoordinates(latitude, longitude) });
        },
        (error) => {
          // GeolocationPositionError: 1 = permission denied,
          // 2 = position unavailable, 3 = timeout.
          if (error.code === 1) settle({ ok: false, reason: "denied" });
          else if (error.code === 3) settle({ ok: false, reason: "timeout" });
          else settle({ ok: false, reason: "unavailable" });
        },
        { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 600_000 },
      );
    } catch {
      settle({ ok: false, reason: "unavailable" });
    }
  });
}

/**
 * One plain line a caller can show when acquisition failed. Kept
 * short and free of internal terms, per the wording canon.
 */
export function originLocationFailureMessage(
  reason: OriginLocationFailureReason,
  language: "ja" | "en",
): string {
  if (language === "en") {
    switch (reason) {
      case "denied":
        return "Location permission was not granted, so your current location could not be used.";
      case "unsupported":
        return "This device or browser cannot provide a location.";
      case "timeout":
        return "Finding your location took too long, so it was not used this time.";
      case "unavailable":
        return "Your current location could not be found this time.";
    }
  }
  switch (reason) {
    case "denied":
      return "位置情報の許可がないため、現在地は使えませんでした。";
    case "unsupported":
      return "この端末やブラウザでは、位置情報を取得できません。";
    case "timeout":
      return "現在地の取得に時間がかかったため、今回は使いませんでした。";
    case "unavailable":
      return "今回、現在地を取得できませんでした。";
  }
}

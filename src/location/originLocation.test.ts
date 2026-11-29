import { describe, expect, it, vi } from "vitest";
import {
  acquireOriginCurrentLocation,
  originLocationFailureMessage,
  roundOriginCoordinate,
  roundOriginCoordinates,
  type OriginGeolocationLike,
} from "./originLocation";

function fakeGeolocationSuccess(latitude: number, longitude: number): OriginGeolocationLike {
  return {
    getCurrentPosition: (success) => success({ coords: { latitude, longitude } }),
  };
}

function fakeGeolocationError(code: number): OriginGeolocationLike {
  return {
    getCurrentPosition: (_success, error) => error({ code }),
  };
}

describe("acquireOriginCurrentLocation", () => {
  it("returns the position rounded to 3 decimal places (~100 m)", async () => {
    const result = await acquireOriginCurrentLocation({
      geolocation: fakeGeolocationSuccess(35.681236, 139.767125),
    });
    expect(result).toEqual({ ok: true, coords: { latitude: 35.681, longitude: 139.767 } });
  });

  it("asks for a low-accuracy, cache-tolerant fix with a timeout", async () => {
    const getCurrentPosition = vi.fn((
      success: (p: { coords: { latitude: number; longitude: number } }) => void,
      _error: (e: { code: number }) => void,
      _options?: { enableHighAccuracy?: boolean; timeout?: number; maximumAge?: number },
    ) => {
      success({ coords: { latitude: 35, longitude: 139 } });
    });
    await acquireOriginCurrentLocation({ geolocation: { getCurrentPosition } });
    const options = getCurrentPosition.mock.calls[0][2];
    expect(options?.enableHighAccuracy).toBe(false);
    expect(options?.timeout).toBe(8_000);
    expect(options?.maximumAge).toBe(600_000);
  });

  it("maps permission denial (code 1) to the denied reason", async () => {
    expect(await acquireOriginCurrentLocation({ geolocation: fakeGeolocationError(1) }))
      .toEqual({ ok: false, reason: "denied" });
  });

  it("maps code 3 to timeout and code 2 to unavailable", async () => {
    expect(await acquireOriginCurrentLocation({ geolocation: fakeGeolocationError(3) }))
      .toEqual({ ok: false, reason: "timeout" });
    expect(await acquireOriginCurrentLocation({ geolocation: fakeGeolocationError(2) }))
      .toEqual({ ok: false, reason: "unavailable" });
  });

  it("reports unsupported when no geolocation exists", async () => {
    expect(await acquireOriginCurrentLocation({ geolocation: null }))
      .toEqual({ ok: false, reason: "unsupported" });
  });

  it("never throws, even when the platform throws synchronously", async () => {
    const throwing: OriginGeolocationLike = {
      getCurrentPosition: () => { throw new Error("platform failure"); },
    };
    expect(await acquireOriginCurrentLocation({ geolocation: throwing }))
      .toEqual({ ok: false, reason: "unavailable" });
  });

  it("rejects non-finite coordinates as unavailable", async () => {
    expect(await acquireOriginCurrentLocation({ geolocation: fakeGeolocationSuccess(Number.NaN, 139) }))
      .toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("rounding", () => {
  it("rounds to 3 decimals", () => {
    expect(roundOriginCoordinate(35.68149)).toBe(35.681);
    expect(roundOriginCoordinate(35.68151)).toBe(35.682);
    expect(roundOriginCoordinates(-33.856784, 151.215297)).toEqual({ latitude: -33.857, longitude: 151.215 });
  });
});

describe("originLocationFailureMessage", () => {
  it("gives one plain line per reason in both languages", () => {
    expect(originLocationFailureMessage("denied", "ja")).toContain("許可がないため");
    expect(originLocationFailureMessage("timeout", "ja")).toContain("時間がかかった");
    expect(originLocationFailureMessage("denied", "en")).toContain("permission was not granted");
    expect(originLocationFailureMessage("unsupported", "en")).toContain("cannot provide a location");
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  attachOriginLocationToChatBody,
  detectOriginLocationNeed,
  type OriginLocationBridgeDeps,
} from "./originLocationBridge";
import type { OriginLocationResult } from "./originLocation";
import type { OriginReverseGeocodeResult } from "./originReverseGeocoder";

const COORDS = { latitude: 35.681, longitude: 139.767 };
const GEOCODE_OK: OriginReverseGeocodeResult = {
  ok: true,
  geocode: {
    muniCd: "13101",
    prefecture: "東京都",
    municipality: "千代田区",
    locality: "丸の内一丁目",
    placeName: "東京都千代田区",
    weatherPlace: "千代田区",
    areaLabel: "東京都千代田区丸の内一丁目付近",
  },
};

function deps(overrides: Partial<OriginLocationBridgeDeps> = {}): OriginLocationBridgeDeps {
  return {
    isEnabled: () => true,
    acquire: vi.fn(async (): Promise<OriginLocationResult> => ({ ok: true, coords: COORDS })),
    reverseGeocode: vi.fn(async (): Promise<OriginReverseGeocodeResult> => GEOCODE_OK),
    ...overrides,
  };
}

function body(content: string): Record<string, unknown> {
  return { model: "test-model", messages: [{ role: "user", content }] };
}

describe("detectOriginLocationNeed", () => {
  it("classifies weather without a named place, directions, and nearby questions", () => {
    expect(detectOriginLocationNeed("今日の天気は？")).toBe("weather");
    expect(detectOriginLocationNeed("今いる場所の明日の天気は？")).toBe("weather");
    expect(detectOriginLocationNeed("ここから長野駅への行き方を教えて")).toBe("directions");
    expect(detectOriginLocationNeed("近くのコンビニを教えて")).toBe("nearby");
  });

  it("classifies a weather question with no time word as weather (Q13-01: the server's test needs none)", () => {
    expect(detectOriginLocationNeed("今いる場所の天気")).toBe("weather");
    expect(detectOriginLocationNeed("現在地の天気を教えて")).toBe("weather");
  });

  it("does not claim weather-shaped questions with an excluded intent", () => {
    expect(detectOriginLocationNeed("天気アプリの作り方を教えて")).toBeNull();
    expect(detectOriginLocationNeed("天気予報の仕組みを設計して")).toBeNull();
  });

  it("does not claim questions that name their own place or need nothing", () => {
    expect(detectOriginLocationNeed("長野市の今日の天気は？")).toBeNull();
    expect(detectOriginLocationNeed("東京の明日の天気は？")).toBeNull();
    expect(detectOriginLocationNeed("東京駅から長野駅への行き方")).toBeNull();
    expect(detectOriginLocationNeed("200万円の消費税10%込みの金額は？")).toBeNull();
    expect(detectOriginLocationNeed("明日の天気を教えて")).toBe("weather");
  });
});

describe("attachOriginLocationToChatBody", () => {
  it("never acquires a position while the toggle is off", async () => {
    const d = deps({ isEnabled: () => false });
    expect(await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), d)).toBeNull();
    expect(d.acquire).not.toHaveBeenCalled();
  });

  it("attaches the geocoded place as userLocation for a place-less weather question", async () => {
    const attached = await attachOriginLocationToChatBody(body("今日の天気は？"), deps());
    expect(attached?.userLocation).toBe("千代田区");
    expect(attached?.locationContext).toEqual({ latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" });
    expect(attached?.model).toBe("test-model");
  });

  it("attaches only the coordinates for a plain directions ask (no geocoding call)", async () => {
    const d = deps();
    const attached = await attachOriginLocationToChatBody(body("ここから長野駅への行き方を教えて"), d);
    expect(attached?.locationContext).toEqual({ latitude: 35.681, longitude: 139.767 });
    expect(attached?.userLocation).toBeUndefined();
    expect(d.reverseGeocode).not.toHaveBeenCalled();
  });

  it("geocodes for a flight ask (the place name is the link's origin)", async () => {
    const d = deps();
    const attached = await attachOriginLocationToChatBody(body("福岡への飛行機を教えて"), d);
    expect(attached?.locationContext).toEqual({ latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" });
    expect(d.reverseGeocode).toHaveBeenCalledTimes(1);
  });

  it("attaches the place context for a nearby question without a userLocation", async () => {
    const attached = await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), deps());
    expect(attached?.locationContext).toEqual({ latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" });
    expect(attached?.userLocation).toBeUndefined();
  });

  it("marks the request with the failure reason when acquisition fails (Q13-01)", async () => {
    const denied = deps({ acquire: vi.fn(async (): Promise<OriginLocationResult> => ({ ok: false, reason: "denied" })) });
    const deniedAttached = await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), denied);
    expect(deniedAttached?.locationFailure).toEqual({ reason: "denied" });
    expect(deniedAttached?.locationContext).toBeUndefined();
    expect(deniedAttached?.userLocation).toBeUndefined();
    expect(deniedAttached?.model).toBe("test-model");
    const throwing = deps({ acquire: vi.fn(async (): Promise<OriginLocationResult> => { throw new Error("boom"); }) });
    const throwingAttached = await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), throwing);
    expect(throwingAttached?.locationFailure).toEqual({ reason: "unavailable" });
  });

  it("marks a budget expiry as a timeout failure (Q13-01)", async () => {
    const hanging = deps({
      acquire: vi.fn((): Promise<OriginLocationResult> => new Promise(() => {})),
      budgetMs: 10,
    });
    const attached = await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), hanging);
    expect(attached?.locationFailure).toEqual({ reason: "timeout" });
  });

  it("attaches no failure marker while the toggle is off or no location is needed", async () => {
    const off = deps({ isEnabled: () => false, acquire: vi.fn(async (): Promise<OriginLocationResult> => ({ ok: false, reason: "denied" })) });
    expect(await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), off)).toBeNull();
    const unneeded = deps({ acquire: vi.fn(async (): Promise<OriginLocationResult> => ({ ok: false, reason: "denied" })) });
    expect(await attachOriginLocationToChatBody(body("200万円の消費税10%込みの金額は？"), unneeded)).toBeNull();
    expect(unneeded.acquire).not.toHaveBeenCalled();
  });

  it("attaches the weather place for a weather question with no time word (Q13-01)", async () => {
    const attached = await attachOriginLocationToChatBody(body("今いる場所の天気"), deps());
    expect(attached?.userLocation).toBe("千代田区");
    expect(attached?.locationContext).toEqual({ latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" });
  });

  it("still attaches coordinates when geocoding fails (directions keep working)", async () => {
    const d = deps({ reverseGeocode: vi.fn(async (): Promise<OriginReverseGeocodeResult> => ({ ok: false, reason: "fetch-failed" })) });
    const attached = await attachOriginLocationToChatBody(body("近くのコンビニを教えて"), d);
    expect(attached?.locationContext).toEqual({ latitude: 35.681, longitude: 139.767 });
  });

  it("does not acquire for questions that need no location", async () => {
    const d = deps();
    expect(await attachOriginLocationToChatBody(body("200万円の消費税10%込みの金額は？"), d)).toBeNull();
    expect(await attachOriginLocationToChatBody(body("長野市の今日の天気は？"), d)).toBeNull();
    expect(d.acquire).not.toHaveBeenCalled();
  });

  it("returns null for bodies without a user message", async () => {
    expect(await attachOriginLocationToChatBody({ messages: [] }, deps())).toBeNull();
    expect(await attachOriginLocationToChatBody({}, deps())).toBeNull();
  });
});

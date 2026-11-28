import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearOriginReverseGeocoderCaches,
  parseGsiMuniTable,
  reverseGeocodeOriginLocation,
} from "./originReverseGeocoder";

const MUNI_JS = `GSI.MUNI_ARRAY = {};
GSI.MUNI_ARRAY["1101"] = '1,北海道,1101,札幌市　中央区';
GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';
GSI.MUNI_ARRAY["13103"] = '13,東京都,13103,港区';
GSI.MUNI_ARRAY["20110"] = '20,長野県,20110,長野市';`;

function fakeFetch(handler: (url: string) => { ok: boolean; json?: unknown; text?: string }) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const result = handler(url);
    return {
      ok: result.ok,
      json: async () => result.json,
      text: async () => result.text ?? "",
    } as Response;
  }) as unknown as typeof fetch;
}

function gsiFetch(geocodePayload: unknown, muniText: string | null = MUNI_JS) {
  return fakeFetch((url) => {
    if (url.includes("LonLatToAddress")) return { ok: true, json: geocodePayload };
    if (url.includes("muni.js")) return muniText === null ? { ok: false } : { ok: true, text: muniText };
    return { ok: false };
  });
}

beforeEach(() => {
  clearOriginReverseGeocoderCaches();
});

describe("parseGsiMuniTable", () => {
  it("parses code -> prefecture/municipality pairs", () => {
    const table = parseGsiMuniTable(MUNI_JS);
    expect(table.get("13103")).toEqual({ prefecture: "東京都", municipality: "港区" });
    expect(table.get("20110")).toEqual({ prefecture: "長野県", municipality: "長野市" });
  });

  it("tolerates junk and empty input", () => {
    expect(parseGsiMuniTable("not a table").size).toBe(0);
    expect(parseGsiMuniTable("").size).toBe(0);
  });
});

describe("reverseGeocodeOriginLocation", () => {
  it("resolves coordinates to prefecture + municipality + locality", async () => {
    const result = await reverseGeocodeOriginLocation(
      { latitude: 35.658, longitude: 139.751 },
      { fetchImpl: gsiFetch({ results: { muniCd: "13103", lv01Nm: "芝公園四丁目" } }) },
    );
    expect(result).toEqual({
      ok: true,
      geocode: {
        muniCd: "13103",
        prefecture: "東京都",
        municipality: "港区",
        locality: "芝公園四丁目",
        placeName: "東京都港区",
        weatherPlace: "港区",
        areaLabel: "東京都港区芝公園四丁目付近",
      },
    });
  });

  it("normalizes full-width digits in the locality name", async () => {
    const result = await reverseGeocodeOriginLocation(
      { latitude: 35.658, longitude: 139.751 },
      { fetchImpl: gsiFetch({ results: { muniCd: "13103", lv01Nm: "芝公園４丁目" } }) },
    );
    expect(result.ok && result.geocode.locality).toBe("芝公園4丁目");
  });

  it("resolves Hokkaido codes whose table keys drop the leading zero", async () => {
    const result = await reverseGeocodeOriginLocation(
      { latitude: 43.062, longitude: 141.354 },
      { fetchImpl: gsiFetch({ results: { muniCd: "01101", lv01Nm: "北一条西二丁目" } }) },
    );
    expect(result.ok && result.geocode.placeName).toBe("北海道札幌市中央区");
    expect(result.ok && result.geocode.weatherPlace).toBe("札幌市中央区");
  });

  it("falls back to the prefecture when the municipality table is unavailable", async () => {
    const result = await reverseGeocodeOriginLocation(
      { latitude: 36.648, longitude: 138.195 },
      { fetchImpl: gsiFetch({ results: { muniCd: "20110", lv01Nm: "大字鶴賀" } }, null) },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.geocode.municipality).toBeNull();
      expect(result.geocode.placeName).toBe("長野県");
      expect(result.geocode.weatherPlace).toBe("長野県");
    }
  });

  it("returns no-result for an empty GSI response (outside Japan)", async () => {
    const result = await reverseGeocodeOriginLocation(
      { latitude: 0, longitude: 0 },
      { fetchImpl: gsiFetch({}) },
    );
    expect(result).toEqual({ ok: false, reason: "no-result" });
  });

  it("returns invalid-response for a malformed municipality code", async () => {
    const result = await reverseGeocodeOriginLocation(
      { latitude: 35, longitude: 139 },
      { fetchImpl: gsiFetch({ results: { muniCd: "abc", lv01Nm: "x" } }) },
    );
    expect(result).toEqual({ ok: false, reason: "invalid-response" });
  });

  it("returns fetch-failed when the geocoder request fails", async () => {
    const failing = vi.fn(async () => { throw new Error("network down"); }) as unknown as typeof fetch;
    const result = await reverseGeocodeOriginLocation({ latitude: 35, longitude: 139 }, { fetchImpl: failing });
    expect(result).toEqual({ ok: false, reason: "fetch-failed" });
  });

  it("caches per rounded coordinate and fetches the muni table only once", async () => {
    const fetchImpl = gsiFetch({ results: { muniCd: "13101", lv01Nm: "丸の内一丁目" } });
    const coords = { latitude: 35.681, longitude: 139.767 };
    await reverseGeocodeOriginLocation(coords, { fetchImpl });
    await reverseGeocodeOriginLocation(coords, { fetchImpl });
    const urls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map((call) => String(call[0]));
    expect(urls.filter((url) => url.includes("LonLatToAddress"))).toHaveLength(1);
    expect(urls.filter((url) => url.includes("muni.js"))).toHaveLength(1);
  });

  it("sends the rounded coordinates to GSI", async () => {
    const fetchImpl = gsiFetch({ results: { muniCd: "13101", lv01Nm: "丸の内一丁目" } });
    await reverseGeocodeOriginLocation({ latitude: 35.681, longitude: 139.767 }, { fetchImpl });
    const geocodeUrl = String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(geocodeUrl).toBe("https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=35.681&lon=139.767");
  });
});

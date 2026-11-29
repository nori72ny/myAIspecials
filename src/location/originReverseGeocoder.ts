/**
 * Reverse geocoding (coordinates -> place name) for ORIGIN Personal
 * (location phase 1, owner-approved 2026-11-29), backed by the
 * Geospatial Information Authority of Japan (GSI) — the official,
 * keyless reverse geocoder the owner approved as the first choice:
 *
 *   GET https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=..&lon=..
 *     -> {"results": {"muniCd": "13103", "lv01Nm": "芝公園四丁目"}}
 *     -> {} when the point is outside Japan / has no address
 *
 * The response carries only the municipality code (JIS X 0401) and
 * the town-level name; the municipality name itself is resolved
 * against GSI's own code table (https://maps.gsi.go.jp/js/muni.js,
 * GSI.MUNI_ARRAY), fetched at most once and held in memory only. If
 * the table cannot be fetched or parsed, the prefecture is still
 * derived deterministically from the code's first two digits, so a
 * usable place name survives every failure except "no result".
 *
 * Isolation contract: this module is the ONLY place that talks to
 * GSI. It is called solely from the location chat bridge, which runs
 * only when the owner's "use current location" toggle is on and the
 * request actually needs the current location. Coordinates sent here
 * are the already-rounded ones (3 decimal places, ~100 m). Results
 * are cached in module memory keyed by those rounded coordinates —
 * never persisted, never sent anywhere else.
 */

import type { OriginCoordinates } from "./originLocation";

export const GSI_REVERSE_GEOCODER_URL =
  "https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress";
export const GSI_MUNI_TABLE_URL = "https://maps.gsi.go.jp/js/muni.js";

/** JIS X 0401 prefecture codes (the first two digits of a muniCd). */
export const GSI_PREFECTURE_BY_CODE: Readonly<Record<string, string>> = Object.freeze({
  "01": "北海道", "02": "青森県", "03": "岩手県", "04": "宮城県", "05": "秋田県",
  "06": "山形県", "07": "福島県", "08": "茨城県", "09": "栃木県", "10": "群馬県",
  "11": "埼玉県", "12": "千葉県", "13": "東京都", "14": "神奈川県", "15": "新潟県",
  "16": "富山県", "17": "石川県", "18": "福井県", "19": "山梨県", "20": "長野県",
  "21": "岐阜県", "22": "静岡県", "23": "愛知県", "24": "三重県", "25": "滋賀県",
  "26": "京都府", "27": "大阪府", "28": "兵庫県", "29": "奈良県", "30": "和歌山県",
  "31": "鳥取県", "32": "島根県", "33": "岡山県", "34": "広島県", "35": "山口県",
  "36": "徳島県", "37": "香川県", "38": "愛媛県", "39": "高知県", "40": "福岡県",
  "41": "佐賀県", "42": "長崎県", "43": "熊本県", "44": "大分県", "45": "宮崎県",
  "46": "鹿児島県", "47": "沖縄県",
});

export interface OriginReverseGeocode {
  /** The GSI municipality code the point resolved to (5 digits). */
  muniCd: string;
  prefecture: string;
  /** Municipality name (市区町村, incl. Tokyo special wards), when the GSI table resolved it. */
  municipality: string | null;
  /** Town-level name (町名・字等) from the geocoder, when present. */
  locality: string | null;
  /** Prefecture + municipality (or prefecture alone) — the display/context label base. */
  placeName: string;
  /** The place handed to the JMA weather route: municipality first, prefecture as fallback. */
  weatherPlace: string;
  /** placeName + locality + 付近 — the human label for context notes. */
  areaLabel: string;
}

export type OriginReverseGeocodeResult =
  | { ok: true; geocode: OriginReverseGeocode }
  | { ok: false; reason: "no-result" | "fetch-failed" | "invalid-response" };

export interface ReverseGeocodeDeps {
  /** Defaults to the global fetch. Injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Per-request timeout in milliseconds (default 5,000). */
  timeoutMs?: number;
}

interface GsiMuniEntry {
  prefecture: string;
  municipality: string | null;
}

/**
 * Parses GSI's muni.js (GSI.MUNI_ARRAY) into a code -> entry map.
 * The real file (verified against maps.gsi.go.jp on 2026-11-29) is a
 * series of assignments, one per line:
 *   GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';
 *   GSI.MUNI_ARRAY["1101"] = '1,北海道,1101,札幌市　中央区';
 * i.e. 'prefectureCode,prefectureName,muniCd,municipalityName', keyed
 * by the JIS code without a leading zero. A `"code": "prefecture,
 * municipality"` JSON-style pair is also accepted for robustness.
 * Municipality names have any inner spacing removed (the table writes
 * ward names as '札幌市　中央区'; the display form is '札幌市中央区').
 */
export function parseGsiMuniTable(text: string): Map<string, GsiMuniEntry> {
  const table = new Map<string, GsiMuniEntry>();
  const addEntry = (code: string, prefecture: string, municipality: string | null) => {
    if (!code || !prefecture) return;
    table.set(code, { prefecture, municipality: municipality || null });
  };
  const assignmentPattern = /\["(\d{4,5})"\]\s*=\s*'([^']*)'/g;
  for (const match of text.matchAll(assignmentPattern)) {
    const code = match[1];
    const fields = (match[2] ?? "").normalize("NFKC").split(/[,、]/).map((field) => field.trim());
    if (!code || fields.length < 2) continue;
    if (fields.length >= 4) {
      // 'prefectureCode,prefectureName,muniCd,municipalityName'
      addEntry(code, fields[1] ?? "", (fields[3] ?? "").replace(/\s+/g, ""));
    } else {
      // 'prefectureName,municipalityName'
      addEntry(code, fields[0] ?? "", (fields[1] ?? "").replace(/\s+/g, ""));
    }
  }
  if (table.size > 0) return table;
  const pairPattern = /"(\d{4,5})"\s*:\s*"([^"]*)"/g;
  for (const match of text.matchAll(pairPattern)) {
    const code = match[1];
    const value = (match[2] ?? "").normalize("NFKC").trim();
    if (!code || !value) continue;
    const separator = value.search(/[,、]/);
    if (separator < 0) {
      addEntry(code, value, null);
    } else {
      addEntry(code, value.slice(0, separator).trim(), value.slice(separator + 1).trim());
    }
  }
  return table;
}

let muniTablePromise: Promise<Map<string, GsiMuniEntry>> | null = null;

function loadGsiMuniTable(fetchImpl: typeof fetch, timeoutMs: number): Promise<Map<string, GsiMuniEntry>> {
  if (!muniTablePromise) {
    muniTablePromise = (async () => {
      try {
        const response = await fetchWithTimeout(fetchImpl, GSI_MUNI_TABLE_URL, timeoutMs);
        if (!response.ok) return new Map();
        return parseGsiMuniTable(await response.text());
      } catch {
        return new Map();
      }
    })();
  }
  return muniTablePromise;
}

async function fetchWithTimeout(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { method: "GET", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const geocodeCache = new Map<string, OriginReverseGeocodeResult>();

/** Test hook: clears the in-memory caches (results and the muni table). */
export function clearOriginReverseGeocoderCaches(): void {
  geocodeCache.clear();
  muniTablePromise = null;
}

/**
 * Resolves rounded coordinates to a Japanese place name via GSI.
 * Never throws; outside Japan (or on any failure) the caller simply
 * keeps the coordinates and no place name.
 */
export async function reverseGeocodeOriginLocation(
  coords: OriginCoordinates,
  deps: ReverseGeocodeDeps = {},
): Promise<OriginReverseGeocodeResult> {
  const cacheKey = `${coords.latitude},${coords.longitude}`;
  const cached = geocodeCache.get(cacheKey);
  if (cached) return cached;
  const result = await reverseGeocodeUncached(coords, deps);
  geocodeCache.set(cacheKey, result);
  return result;
}

async function reverseGeocodeUncached(
  coords: OriginCoordinates,
  deps: ReverseGeocodeDeps,
): Promise<OriginReverseGeocodeResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 5_000;
  let payload: unknown;
  try {
    const url = `${GSI_REVERSE_GEOCODER_URL}?lat=${coords.latitude}&lon=${coords.longitude}`;
    const response = await fetchWithTimeout(fetchImpl, url, timeoutMs);
    if (!response.ok) return { ok: false, reason: "fetch-failed" };
    payload = await response.json();
  } catch {
    return { ok: false, reason: "fetch-failed" };
  }
  const results = payload && typeof payload === "object"
    ? (payload as { results?: unknown }).results
    : undefined;
  if (!results || typeof results !== "object") return { ok: false, reason: "no-result" };
  const muniCdRaw = (results as { muniCd?: unknown }).muniCd;
  const lv01NmRaw = (results as { lv01Nm?: unknown }).lv01Nm;
  if (typeof muniCdRaw !== "string" || !/^\d{5}$/.test(muniCdRaw)) {
    return { ok: false, reason: "invalid-response" };
  }
  const muniCd = muniCdRaw;
  const locality = typeof lv01NmRaw === "string" && lv01NmRaw.normalize("NFKC").trim()
    ? lv01NmRaw.normalize("NFKC").trim()
    : null;

  const table = await loadGsiMuniTable(fetchImpl, timeoutMs);
  // The table's keys drop a leading zero (Hokkaido's 01101 is keyed
  // 1101); try the raw code first, then the stripped form.
  const entry = table.get(muniCd) ?? table.get(String(Number(muniCd)));
  const prefecture = entry?.prefecture ?? GSI_PREFECTURE_BY_CODE[muniCd.slice(0, 2)];
  if (!prefecture) return { ok: false, reason: "invalid-response" };
  const municipality = entry?.municipality ?? null;
  const placeName = municipality ? `${prefecture}${municipality}` : prefecture;
  return {
    ok: true,
    geocode: {
      muniCd,
      prefecture,
      municipality,
      locality,
      placeName,
      weatherPlace: municipality ?? prefecture,
      areaLabel: `${placeName}${locality ?? ""}付近`,
    },
  };
}

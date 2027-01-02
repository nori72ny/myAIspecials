/**
 * Search provider clients for search grounding (design doc
 * SEARCH_GROUNDING_DESIGN_2026-11-07 §1.2, §2.3).
 *
 * Every request is bounded by an explicit timeout (§2.7: a search call gets at
 * most 5 seconds). Failures raise OriginSearchProviderError and the grounding
 * orchestrator fails that route closed; nothing here retries or falls back to
 * a paid service. The Tavily API key is passed in by the caller from the
 * environment and is only ever placed in the Authorization header — never in
 * a URL, a log line, or a returned value.
 */
import type { OriginSearchProviderId } from "./originSearchProviderCatalog.js";
import { isSafeHttpsUrl } from "./originSafeHttpsUrl.js";
import { originSuperlativeNameCategory, originSuperlativeRetrievalQueries } from "./originSearchClassifier.js";
import { composeRankTableExcerpt, isRankListPageTitle } from "../research/groundedResearchRankList.js";

export { isSafeHttpsUrl } from "./originSafeHttpsUrl.js";

export interface OriginSearchFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  /**
   * The final URL after redirects, when the implementation offers
   * it (the real fetch Response does). Optional for the same reason
   * as the byte access below: test doubles that only model `text()`
   * stay valid; callers that resolve redirector URLs (the ai-news
   * headline outlet) use it when present.
   */
  url?: string;
  /**
   * Byte access, when the implementation offers it (the real
   * fetch Response does). Optional so existing test doubles that
   * only model `text()` stay valid; callers that need the raw
   * bytes — the keyless page fetch decoding a page in its own
   * declared charset — use it when present and fall back to
   * `text()` otherwise.
   */
  arrayBuffer?(): Promise<ArrayBuffer>;
  /**
   * Minimal header access (the real Response's Headers shape),
   * for the same caller: the Content-Type charset outranks the
   * page's own meta declaration when both exist.
   */
  headers?: { get(name: string): string | null };
}

export type OriginSearchFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    /** SSRF対策で redirect を手動追随する経路（originSafeHttpsUrl）が使う。 */
    redirect?: "error" | "follow" | "manual";
  },
) => Promise<OriginSearchFetchResponse>;

// Single-egress B3: there is no default sender here. Callers inject
// gateFetch('search') (or gateFetch('ai-news') for the headline outlet)
// from the composition root; a missing fetchImpl fails closed below
// instead of falling back to the global fetch. Gate OFF returns the
// real fetch itself, so production behaviour is unchanged.

export type OriginSearchProviderErrorCode =
  | "timeout"
  | "http"
  | "network"
  | "invalid-response"
  | "no-results"
  | "fetch-not-injected";

export class OriginSearchProviderError extends Error {
  readonly code: OriginSearchProviderErrorCode;
  readonly providerId: OriginSearchProviderId;
  readonly status?: number;

  constructor(providerId: OriginSearchProviderId, code: OriginSearchProviderErrorCode, status?: number) {
    super(`search provider ${providerId} failed: ${code}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "OriginSearchProviderError";
    this.providerId = providerId;
    this.code = code;
    this.status = status;
  }
}

export type OriginSourceAuthorityTier = "official" | "major-news" | "specialist" | "general";

export interface OriginSearchSource {
  title: string;
  url: string;
  excerpt: string;
  /** ISO publication / revision / first-seen timestamp when the provider reports one. */
  publishedAt?: string;
  providerId: OriginSearchProviderId;
  domain: string;
  authorityTier: OriginSourceAuthorityTier;
  evidenceLevel: "snippet" | "extracted";
  providerScore?: number;
}

export interface OriginSearchProviderDeps {
  /** Injected gateFetch sender. Optional in the type so existing
   *  composition shapes compile, but a missing/non-function value
   *  fails closed at request time (fetch-not-injected). */
  fetchImpl?: OriginSearchFetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const USER_AGENT = "ORIGIN-Personal/1.0 (https://origin-personal.vercel.app; search-grounding)";

export function originDomainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

const OFFICIAL_DOMAIN_SUFFIXES: readonly string[] = ["go.jp", "lg.jp"];
const OFFICIAL_DOMAINS: ReadonlySet<string> = new Set([
  "apple.com", "microsoft.com", "google.com", "openai.com", "anthropic.com",
  "github.com", "samsung.com", "sony.com", "nintendo.co.jp", "mozilla.org",
]);
/**
 * Public institutions and listed companies whose own domain IS the
 * official surface, but which sit outside the government suffixes
 * (step 3 of the §45(c) official-domain determination, 2026-12-03).
 * Evidence is production: global.toyota was classified "general" in
 * PV-1 (its IR pages are the publisher of Toyota's earnings), and
 * boj.or.jp was classified "general" in PV-2 (the Bank of Japan's
 * own policy statements), so neither received the official tier's
 * stated-date fallback, rescue eligibility, or selection sub-rank.
 * Bare domain only, like OFFICIAL_DOMAINS: a subdomain that is not
 * the institution's own surface does not inherit the tier.
 */
const OFFICIAL_INSTITUTION_DOMAINS: ReadonlySet<string> = new Set([
  "boj.or.jp", "global.toyota",
]);
/**
 * Vendor domains are official only on their product surfaces (recon
 * 2026-11-15, C3 / I-2): the bare host, plus subdomains whose first label
 * names a sales / product / support surface (store.google.com,
 * support.apple.com, ...). Every other subdomain — developers.,
 * cloud., docs., and any future sibling — is NOT the product's official
 * page for a price or policy question and must not inherit the top tier:
 * with suffix matching, developers.google.com (a structured-data doc)
 * and cloud.google.com (a botnet article) both ranked as "official"
 * (weight 4) ahead of every on-topic source in a production price
 * packet. Public-sector suffixes (go.jp / lg.jp) keep suffix matching
 * via OFFICIAL_DOMAIN_SUFFIXES: every host under them is a government
 * surface by construction.
 */
const OFFICIAL_VENDOR_SUBDOMAIN_LABELS: ReadonlySet<string> = new Set([
  "store", "shop", "support", "help",
]);

function isOfficialDomain(domain: string): boolean {
  if (OFFICIAL_DOMAINS.has(domain)) return true;
  if (OFFICIAL_INSTITUTION_DOMAINS.has(domain)) return true;
  const firstDot = domain.indexOf(".");
  if (firstDot <= 0) return false;
  const label = domain.slice(0, firstDot);
  const rest = domain.slice(firstDot + 1);
  return OFFICIAL_VENDOR_SUBDOMAIN_LABELS.has(label) && OFFICIAL_DOMAINS.has(rest);
}
const MAJOR_NEWS_DOMAINS: ReadonlySet<string> = new Set([
  "nhk.or.jp", "asahi.com", "mainichi.jp", "yomiuri.co.jp", "nikkei.com",
  "sankei.com", "jiji.com", "tokyo-np.co.jp", "chunichi.co.jp", "nishinippon.co.jp",
  "reuters.com", "apnews.com", "bbc.com", "bbc.co.uk", "theguardian.com",
  "nytimes.com", "washingtonpost.com", "cnn.com", "bloomberg.com", "wsj.com", "ft.com",
]);
const SPECIALIST_DOMAINS: ReadonlySet<string> = new Set([
  "itmedia.co.jp", "impress.co.jp", "zdnet.com", "theverge.com", "wired.com",
  "arstechnica.com", "techcrunch.com", "nature.com", "science.org",
]);
const ENCYCLOPEDIA_DOMAINS: ReadonlySet<string> = new Set(["wikipedia.org", "wikidata.org"]);

function matchesDomainSet(domain: string, set: ReadonlySet<string>): boolean {
  for (const known of set) {
    if (domain === known || domain.endsWith(`.${known}`)) return true;
  }
  return false;
}

export function classifyOriginDomainTier(domain: string): OriginSourceAuthorityTier {
  const normalized = domain.toLowerCase().replace(/^www\./, "");
  // Exact host or dot-boundary suffix only: "evilwikipedia.org" must not be
  // treated as part of wikipedia.org (callers pass URL-parsed hostnames, and
  // unparseable input arrives here as "" and falls through to "general").
  if (matchesDomainSet(normalized, ENCYCLOPEDIA_DOMAINS)) return "specialist";
  if (isOfficialDomain(normalized)) return "official";
  if (OFFICIAL_DOMAIN_SUFFIXES.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`))) return "official";
  if (matchesDomainSet(normalized, MAJOR_NEWS_DOMAINS)) return "major-news";
  if (matchesDomainSet(normalized, SPECIALIST_DOMAINS)) return "specialist";
  return "general";
}

export const ORIGIN_TIER_WEIGHT: Readonly<Record<OriginSourceAuthorityTier, number>> = {
  official: 4,
  "major-news": 3,
  specialist: 2,
  general: 1,
};

async function requestText(
  providerId: OriginSearchProviderId,
  deps: OriginSearchProviderDeps,
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<string> {
  const fetchImpl = deps.fetchImpl;
  if (typeof fetchImpl !== "function") {
    throw new OriginSearchProviderError(providerId, "fetch-not-injected");
  }
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new OriginSearchProviderError(providerId, "http", response.status);
    return await response.text();
  } catch (error) {
    if (error instanceof OriginSearchProviderError) throw error;
    if (controller.signal.aborted) throw new OriginSearchProviderError(providerId, "timeout");
    throw new OriginSearchProviderError(providerId, "network");
  } finally {
    clearTimeout(timer);
  }
}

async function requestJson<T>(
  providerId: OriginSearchProviderId,
  deps: OriginSearchProviderDeps,
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<T> {
  const text = await requestText(providerId, deps, url, init);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new OriginSearchProviderError(providerId, "invalid-response");
  }
}

const HTML_ENTITY_DECODE_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function stripHtml(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]+>/g, " ")
    // Single-pass decoding: each entity token is replaced exactly once and its
    // replacement is never rescanned, so doubly-encoded text such as
    // "&amp;lt;" decodes to the literal text "&lt;" instead of "<".
    .replace(/&(?:amp|quot|#39|apos|lt|gt);/g, (entity) => HTML_ENTITY_DECODE_MAP[entity] ?? entity)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Reduce a directly fetched page's HTML to plain body text — the
 * keyless counterpart of the extract route's text format, used for
 * the deterministic release-page candidates (Tavily-resilience
 * measure, ANSWER_ROUND8_REGRESSION_DIAGNOSIS_2026-11-27 対策3).
 * Boilerplate blocks (script / style / header / footer / nav /
 * aside / form) are removed whole before stripping, because a raw
 * page's document order leads with its global navigation while the
 * extract route returns the main content; the remaining text goes
 * through the same tag stripping and entity decoding as provider
 * snippets, is whitespace-collapsed, and is capped at the extract
 * route's 2,000 characters, so a directly fetched page and an
 * extracted page enter the candidate pool in the same shape.
 */

/**
 * Window a long extracted page down to the excerpt cap without
 * losing the values the page was fetched for (agent 4Q Skytree,
 * 2026-12-13): a head-only slice of a Wikipedia page is its table
 * of contents and language list — 2,000 characters with no 634m in
 * them — so the claim gate correctly dropped the composed value
 * and the answer hollowed out. Selection keeps the opening
 * sentences (the lead, where definitions live) and then the
 * numeral-bearing sentences in original order until the cap;
 * chrome runs (目次 / コンテンツにスキップ / section-number lists)
 * never score. Short texts pass through unchanged.
 */
const EXTRACT_CHROME_PATTERN = /コンテンツにスキップ|目次|言語を選択|サイトマップ/;
const EXTRACT_VALUE_PATTERN = /\d[\d,]*(?:\.\d+)?\s*(?:m|km|cm|mm|円|%|％|人|件|社|施設|店舗|年|月|日|倍|位)/;

export function windowOriginExtractText(text: string, cap = 2000): string {
  const normalized = (text ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length <= cap) return normalized;
  const sentences = normalized
    .split(/(?<=[。！？])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const kept = new Set<number>();
  let used = 0;
  // Lead: opening sentences up to a third of the cap, chrome aside.
  for (let index = 0; index < sentences.length && used < cap / 3; index += 1) {
    const sentence = sentences[index] as string;
    if (EXTRACT_CHROME_PATTERN.test(sentence)) continue;
    if (sentence.length > cap / 2) continue;
    kept.add(index);
    used += sentence.length;
  }
  // Value-bearing sentences in original order until the cap.
  for (let index = 0; index < sentences.length && used < cap; index += 1) {
    if (kept.has(index)) continue;
    const sentence = sentences[index] as string;
    if (EXTRACT_CHROME_PATTERN.test(sentence)) continue;
    if (!EXTRACT_VALUE_PATTERN.test(sentence)) continue;
    if (used + sentence.length > cap) continue;
    kept.add(index);
    used += sentence.length;
  }
  // Fill any remaining room in original order (a page with no
  // value sentences windows exactly like the old head slice).
  for (let index = 0; index < sentences.length && used < cap; index += 1) {
    if (kept.has(index)) continue;
    const sentence = sentences[index] as string;
    if (EXTRACT_CHROME_PATTERN.test(sentence)) continue;
    if (used + sentence.length > cap) continue;
    kept.add(index);
    used += sentence.length;
  }
  if (kept.size === 0) return normalized.slice(0, cap);
  return sentences
    .filter((_, index) => kept.has(index))
    .join("")
    .slice(0, cap);
}

export function extractOriginPageText(html: string, cap = 2000): string {
  const withoutBoilerplate = (html ?? "").replace(
    /<(script|style|noscript|header|footer|nav|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    " ",
  );
  return windowOriginExtractText(stripHtml(withoutBoilerplate), cap);
}

/**
 * Map a declared charset label to one this decoder supports, or
 * null when the label names anything else. Japanese official
 * pages still publish in Shift_JIS (the Labour Force Survey
 * monthly page is the standing case) or, more rarely, EUC-JP;
 * everything else the keyless fetch meets is UTF-8. Unsupported
 * labels fall through to the next declaration source instead of
 * being handed to the decoder, so a wrong or exotic label can
 * never mojibake a page a later source would have read correctly.
 */
function supportedPageCharset(label: string | null | undefined): string | null {
  if (!label) return null;
  const key = label.trim().toLowerCase().replace(/_/g, "-");
  if (key === "utf-8" || key === "utf8") return "utf-8";
  if (key === "euc-jp" || key === "eucjp") return "euc-jp";
  if (
    key === "shift-jis" || key === "sjis" || key === "x-sjis"
    || key === "windows-31j" || key === "ms932" || key === "cp932"
  ) return "shift_jis";
  return null;
}

function pageCharsetFromContentType(contentType: string | null | undefined): string | null {
  if (!contentType) return null;
  const match = contentType.match(/charset\s*=\s*"?([^";\s]+)"?/i);
  return supportedPageCharset(match?.[1]);
}

/** How much of a page's head is scanned for a meta charset. */
const PAGE_CHARSET_META_SCAN_BYTES = 4096;

function pageCharsetFromMeta(bytes: Uint8Array): string | null {
  // The declaration itself is ASCII in every supported encoding,
  // so a byte-wise latin1 read of the head finds it without
  // knowing the encoding first. One regex covers both forms:
  // <meta charset="Shift_JIS"> and the http-equiv variant whose
  // content attribute carries "text/html; charset=EUC-JP".
  const head = bytes.subarray(0, PAGE_CHARSET_META_SCAN_BYTES);
  let headText = "";
  for (const byte of head) headText += String.fromCharCode(byte);
  const match = headText.match(/<meta\s[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9._:-]+)/i);
  return supportedPageCharset(match?.[1]);
}

/**
 * Decode a directly fetched page's bytes with the charset the
 * page declares — HTTP Content-Type first, then the document's
 * own meta declaration, then UTF-8 (the `text()` default the
 * fetch used before this measure, and still the fallback for
 * pages that declare nothing). Measured defect (2026-11-27):
 * the Labour Force Survey monthly page is served as Shift_JIS
 * with no HTTP charset, so a UTF-8 read garbled it into
 * replacement characters and the value sentence never reached
 * the candidate text — invisible to the UTF-8 fixtures.
 */
export function decodeOriginPageHtml(bytes: Uint8Array, contentType?: string | null): string {
  const charset = pageCharsetFromContentType(contentType) ?? pageCharsetFromMeta(bytes) ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/* ------------------------------------------------------------------ */
/* JMA (weather, §1.2 / §2.3)                                          */
/* ------------------------------------------------------------------ */

/**
 * Weather route: the Japan Meteorological Agency (気象庁) bosai
 * forecast JSON, adopted 2026-11-27 by owner decision, replacing
 * Open-Meteo. Places are resolved to JMA region codes from the
 * official area table, so no coordinates ever leave the server —
 * the structural defect of the previous route, whose request URLs
 * embedded latitude/longitude while its terms documented 90-day
 * retention of request logs and a non-commercial-only free tier.
 * Keyless and free with no billing path; the data is published
 * under the Public Data License with attribution to 気象庁.
 *
 * Japan only, deterministically: a place the area table cannot
 * resolve to exactly one forecast area is NOT guessed — resolution
 * returns null and the caller falls back to the generic search
 * route (or answers honestly), never to an invented forecast.
 */

export const JMA_SOURCE_URL = "https://www.jma.go.jp/bosai/forecast/";
const JMA_AREA_TABLE_URL = "https://www.jma.go.jp/bosai/common/const/area.json";

function jmaForecastDataUrl(officeCode: string): string {
  return `https://www.jma.go.jp/bosai/forecast/data/forecast/${officeCode}.json`;
}

function jmaOverviewDataUrl(officeCode: string): string {
  return `https://www.jma.go.jp/bosai/forecast/data/overview_forecast/${officeCode}.json`;
}

/**
 * Fallback labels for JMA weather codes, used only for the weekly
 * element's days: the short-term element carries JMA's own weather
 * text, the weekly element carries codes alone. The table follows
 * JMA's code structure (hundreds = 晴れ/くもり/雨/雪 base, tens and
 * units = 時々/一時/後 patterns); codes outside the standard set
 * read 不明 rather than a guessed label.
 */
export function jmaWeatherCodeLabelJa(code: number): string {
  const base = Math.floor(code / 100);
  const suffix = code % 100;
  const baseLabel = { 1: "晴れ", 2: "くもり", 3: "雨", 4: "雪" }[base];
  if (!baseLabel) return "不明";
  const later = (word: string) => `${baseLabel}後${word}`;
  switch (suffix) {
    case 0: return baseLabel;
    case 1: return base === 1 ? "晴れ時々くもり" : `${baseLabel}時々晴れ`;
    case 2: return base <= 2 ? `${baseLabel}一時雨` : `${baseLabel}一時晴れ`;
    case 3: return base <= 2 ? `${baseLabel}時々雨` : `${baseLabel}時々晴れ`;
    case 4: return base === 4 ? "雪一時雨" : `${baseLabel}一時雪`;
    case 5: return base === 4 ? "雪時々雨" : `${baseLabel}時々雪`;
    case 6: return base === 4 ? "雪一時雨" : `${baseLabel}一時雨か雪`;
    case 7: return base === 4 ? "雪時々雨" : `${baseLabel}時々雨か雪`;
    case 8: return base === 3 ? "雨一時雷雨" : base === 4 ? "雪一時雪か雷雨" : `${baseLabel}一時雨か雷雨`;
    case 10: return base === 1 ? "晴れ後時々くもり" : later("時々晴れ");
    case 11: return base === 1 ? "晴れ後くもり" : later("晴れ");
    case 12: return base <= 2 ? later("一時雨") : later("一時晴れ");
    case 13: return base <= 2 ? later("時々雨") : later("時々晴れ");
    case 14: return base <= 2 ? later("雨") : later("晴れ");
    case 15: return base === 4 ? later("一時雨") : later("一時雪");
    case 16: return base === 4 ? later("時々雨") : later("時々雪");
    case 17: return base === 4 ? later("雨") : later("雨か雪");
    case 18: return base === 3 ? "雨後雷雨" : base === 4 ? "雪後雪か雷雨" : later("雨か雷雨");
    default: return "不明";
  }
}

export interface OriginWeatherDay {
  date: string;
  weatherCode: number;
  weatherLabel: string;
  maxC: number | null;
  minC: number | null;
  precipitationProbabilityMaxPercent: number | null;
}

export interface OriginWeatherForecast {
  place: string;
  region?: string;
  publishingOffice: string;
  reportDatetime: string;
  overviewText?: string;
  days: OriginWeatherDay[];
  retrievedAt: string;
  sourceUrl: "https://www.jma.go.jp/bosai/forecast/";
}

/* ------------------------- area table ------------------------- */

export interface JmaAreaEntry {
  name: string;
  parent?: string;
  children: string[];
}

export interface JmaAreaTable {
  offices: Readonly<Record<string, JmaAreaEntry>>;
  class10s: Readonly<Record<string, JmaAreaEntry>>;
  class15s: Readonly<Record<string, JmaAreaEntry>>;
  class20s: Readonly<Record<string, JmaAreaEntry>>;
}

function parseJmaAreaEntries(value: unknown): Record<string, JmaAreaEntry> {
  const entries: Record<string, JmaAreaEntry> = {};
  if (!value || typeof value !== "object") return entries;
  for (const [code, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.name !== "string" || !record.name) continue;
    entries[code] = {
      name: record.name,
      parent: typeof record.parent === "string" ? record.parent : undefined,
      children: Array.isArray(record.children)
        ? record.children.filter((child): child is string => typeof child === "string")
        : [],
    };
  }
  return entries;
}

export function parseJmaAreaTable(payload: unknown): JmaAreaTable | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const table: JmaAreaTable = {
    offices: parseJmaAreaEntries(record.offices),
    class10s: parseJmaAreaEntries(record.class10s),
    class15s: parseJmaAreaEntries(record.class15s),
    class20s: parseJmaAreaEntries(record.class20s),
  };
  return Object.keys(table.offices).length > 0 && Object.keys(table.class10s).length > 0 ? table : null;
}

export async function fetchJmaAreaTable(
  deps: OriginSearchProviderDeps,
): Promise<JmaAreaTable> {
  const payload = await requestJson<unknown>("jma", deps, JMA_AREA_TABLE_URL, {
    headers: { "User-Agent": USER_AGENT },
  });
  const table = parseJmaAreaTable(payload);
  if (!table) throw new OriginSearchProviderError("jma", "invalid-response");
  return table;
}

const JMA_PLACE_SUFFIXES: readonly string[] = ["都", "府", "県", "市", "区", "町", "村"];

/**
 * The comparable core of a place or area name: a trailing 地方 and
 * one trailing administrative suffix are dropped, but only when a
 * real base name (2+ chars) precedes the suffix — 京都 ends in the
 * character 都 as part of the proper name itself, so it keeps it,
 * while 東京都→東京, 大阪府→大阪, 京都府→京都, 札幌市→札幌.
 */
export function jmaPlaceCore(name: string): string {
  let core = (name ?? "").normalize("NFKC").trim();
  if (core.endsWith("地方") && core.length - 2 >= 2) core = core.slice(0, -2);
  for (const suffix of JMA_PLACE_SUFFIXES) {
    if (core.endsWith(suffix) && core.length - suffix.length >= 2) {
      core = core.slice(0, -suffix.length);
      break;
    }
  }
  return core;
}

export interface JmaResolvedArea {
  /** The place name as the user phrased it (display). */
  placeName: string;
  officeCode: string;
  officeName: string;
  class10Code: string;
  class10Name: string;
  /** Index of the class10 within the office's class10 children; the
   * bosai temps points follow the same order, as a fallback when no
   * point name matches the place. */
  class10Index: number;
}

function jmaOfficeClass10Codes(table: JmaAreaTable, officeCode: string): string[] {
  const office = table.offices[officeCode];
  if (!office) return [];
  return office.children.filter((code) => table.class10s[code]);
}

function jmaResolveWithinOffice(
  table: JmaAreaTable,
  officeCode: string,
  placeCore: string,
  placeName: string,
  preferredClass10Code?: string,
): JmaResolvedArea | null {
  const office = table.offices[officeCode];
  if (!office) return null;
  const class10Codes = jmaOfficeClass10Codes(table, officeCode);
  if (class10Codes.length === 0) return null;
  let class10Code = preferredClass10Code && class10Codes.includes(preferredClass10Code)
    ? preferredClass10Code
    : undefined;
  if (!class10Code) {
    class10Code = class10Codes.find((code) => jmaPlaceCore(table.class10s[code]!.name) === placeCore)
      ?? class10Codes[0]!;
  }
  const class10 = table.class10s[class10Code]!;
  return {
    placeName,
    officeCode,
    officeName: office.name,
    class10Code,
    class10Name: class10.name,
    class10Index: class10Codes.indexOf(class10Code),
  };
}

function jmaNameMatches(entryName: string, placeRaw: string, placeCore: string): boolean {
  if (entryName === placeRaw) return true;
  const entryCore = jmaPlaceCore(entryName);
  if (entryCore === placeCore) return true;
  // Prefix: 沖縄 resolves to the office named 沖縄本島地方. Kept
  // unique-only by the caller, so a prefix can never pick between
  // two different forecast areas.
  return placeCore.length >= 2 && entryCore.startsWith(placeCore);
}

/**
 * Deterministic place -> forecast-area resolution over the official
 * area table. Steps, in order: the 北海道 special case (no office
 * is named 北海道 — the island is split into seven offices, and
 * Sapporo's office is the standing default), offices, primary
 * subdivisions (class10), then municipalities and secondary
 * subdivisions (class20/class15) walked up their parent chain.
 * A step whose matches resolve to more than one distinct forecast
 * area fails closed (null): an ambiguous place is not guessed.
 */
export function resolveJmaArea(table: JmaAreaTable, place: string): JmaResolvedArea | null {
  const placeRaw = (place ?? "").normalize("NFKC").trim();
  if (!placeRaw) return null;
  const placeCore = jmaPlaceCore(placeRaw);

  if (placeCore === "北海道") {
    return jmaResolveWithinOffice(table, "016000", placeCore, placeRaw, "016010");
  }

  const officeMatches = Object.keys(table.offices).filter((code) =>
    jmaNameMatches(table.offices[code]!.name, placeRaw, placeCore));
  if (officeMatches.length > 0) {
    const resolved = officeMatches
      .map((code) => jmaResolveWithinOffice(table, code, placeCore, placeRaw))
      .filter((candidate): candidate is JmaResolvedArea => candidate !== null);
    const distinct = new Map(resolved.map((candidate) => [`${candidate.officeCode}:${candidate.class10Code}`, candidate]));
    return distinct.size === 1 ? [...distinct.values()][0]! : null;
  }

  const class10Matches = Object.keys(table.class10s).filter((code) =>
    jmaNameMatches(table.class10s[code]!.name, placeRaw, placeCore));
  if (class10Matches.length > 0) {
    const resolved = class10Matches
      .map((code) => {
        const parent = table.class10s[code]!.parent;
        return parent ? jmaResolveWithinOffice(table, parent, placeCore, placeRaw, code) : null;
      })
      .filter((candidate): candidate is JmaResolvedArea => candidate !== null);
    const distinct = new Map(resolved.map((candidate) => [`${candidate.officeCode}:${candidate.class10Code}`, candidate]));
    return distinct.size === 1 ? [...distinct.values()][0]! : null;
  }

  const leafMatches: Array<{ officeCode: string; class10Code: string }> = [];
  const leafEntries = [...Object.entries(table.class20s), ...Object.entries(table.class15s)];
  for (const [code, entry] of leafEntries) {
    if (!jmaNameMatches(entry.name, placeRaw, placeCore)) continue;
    let currentCode: string | undefined = code;
    let class10Code: string | undefined;
    const seen = new Set<string>();
    while (currentCode && !seen.has(currentCode)) {
      seen.add(currentCode);
      if (table.class10s[currentCode]) class10Code = currentCode;
      if (table.offices[currentCode]) break;
      currentCode = table.class20s[currentCode]?.parent
        ?? table.class15s[currentCode]?.parent
        ?? table.class10s[currentCode]?.parent
        ?? table.offices[currentCode]?.parent;
    }
    if (currentCode && table.offices[currentCode] && class10Code) {
      leafMatches.push({ officeCode: currentCode, class10Code });
    }
  }
  if (leafMatches.length > 0) {
    const distinct = new Map(leafMatches.map((match) => [`${match.officeCode}:${match.class10Code}`, match]));
    if (distinct.size !== 1) return null;
    const only = [...distinct.values()][0]!;
    return jmaResolveWithinOffice(table, only.officeCode, placeCore, placeRaw, only.class10Code);
  }

  return null;
}

/* ------------------------- forecast ------------------------- */

interface JmaForecastAreaSeries {
  area?: { name?: string; code?: string };
  weatherCodes?: string[];
  weathers?: string[];
  pops?: string[];
  temps?: string[];
  tempsMin?: string[];
  tempsMax?: string[];
}

interface JmaTimeSeries {
  timeDefines?: string[];
  areas?: JmaForecastAreaSeries[];
}

interface JmaForecastElement {
  publishingOffice?: string;
  reportDatetime?: string;
  timeSeries?: JmaTimeSeries[];
}

interface JmaOverviewResponse {
  publishingOffice?: string;
  reportDatetime?: string;
  targetArea?: string;
  headlineText?: string;
  text?: string;
}

function jmaDatePart(isoDateTime: string): string {
  return typeof isoDateTime === "string" ? isoDateTime.slice(0, 10) : "";
}

function parseJmaNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeJmaWeatherText(text: string): string {
  return text.replace(/[\s　]+/g, " ").trim();
}

export async function fetchJmaWeather(
  area: JmaResolvedArea,
  deps: OriginSearchProviderDeps & { nowMs?: number } = {},
): Promise<OriginWeatherForecast> {
  const payload = await requestJson<unknown>("jma", deps, jmaForecastDataUrl(area.officeCode), {
    headers: { "User-Agent": USER_AGENT },
  });
  const elements = Array.isArray(payload) ? (payload as JmaForecastElement[]) : [];
  const shortTerm = elements[0];
  if (!shortTerm || !Array.isArray(shortTerm.timeSeries) || typeof shortTerm.reportDatetime !== "string") {
    throw new OriginSearchProviderError("jma", "invalid-response");
  }
  const weekly = elements[1];

  // The overview text is enrichment only: its failure never fails
  // the forecast itself.
  let overview: JmaOverviewResponse | undefined;
  try {
    overview = await requestJson<JmaOverviewResponse>("jma", deps, jmaOverviewDataUrl(area.officeCode), {
      headers: { "User-Agent": USER_AGENT },
    });
  } catch {
    overview = undefined;
  }

  const weatherSeries = shortTerm.timeSeries[0];
  const areaWeather = weatherSeries?.areas?.find((candidate) => candidate.area?.code === area.class10Code)
    ?? weatherSeries?.areas?.[0];
  if (!weatherSeries || !areaWeather || !Array.isArray(weatherSeries.timeDefines)) {
    throw new OriginSearchProviderError("jma", "invalid-response");
  }

  // Precipitation probabilities: short-term 6-hour slots, max per day.
  const popsByDate = new Map<string, number>();
  const popsSeries = shortTerm.timeSeries[1];
  const areaPops = popsSeries?.areas?.find((candidate) => candidate.area?.code === area.class10Code);
  (popsSeries?.timeDefines ?? []).forEach((define, index) => {
    const value = parseJmaNumber(areaPops?.pops?.[index]);
    if (value === null) return;
    const date = jmaDatePart(define);
    const current = popsByDate.get(date);
    if (current === undefined || value > current) popsByDate.set(date, value);
  });

  // Temperatures: the temps points follow the office's class10 order;
  // a point whose name core matches the place wins, else the point at
  // the class10's index, else the first point.
  const tempsSeries = shortTerm.timeSeries[2];
  const points = tempsSeries?.areas ?? [];
  const placeCore = jmaPlaceCore(area.placeName);
  const tempsPoint = points.find((candidate) => jmaPlaceCore(candidate.area?.name ?? "") === placeCore)
    ?? points[area.class10Index]
    ?? points[0];
  const shortTermTempsByDate = new Map<string, { minC: number | null; maxC: number | null }>();
  const reportMs = Date.parse(shortTerm.reportDatetime);
  (tempsSeries?.timeDefines ?? []).forEach((define, index) => {
    const value = parseJmaNumber(tempsPoint?.temps?.[index]);
    if (value === null) return;
    const date = jmaDatePart(define);
    const entry = shortTermTempsByDate.get(date) ?? { minC: null, maxC: null };
    // JMA publishes the day's low against the 00:00 define and the
    // day's high against the 09:00 define — with one exception the
    // 17:00-shaped fixtures never showed (DR-W01, register §38):
    // the 05:00 and 11:00 reports also carry a 00:00 slot for
    // TODAY, and its value is not the day's forecast minimum (the
    // real 2026-12-03 05:00 payload reads 19 for Tokyo — the same
    // as the day's high — and 3 for Sapporo against a 2-degree
    // high). A 00:00 define at or before the report time is that
    // stale slot, so a minimum is adopted only from a FUTURE
    // 00:00 define (tomorrow's, in every issue shape); the day
    // then falls back to the weekly element, and a minimum the
    // payload does not actually forecast is not presented. The
    // 09:00 (high) slot is not filtered: at the 11:00 report it
    // is in the past yet still states the day's current high.
    if (define.slice(11, 13) === "00") {
      if (!(Number.isFinite(reportMs) && Date.parse(define) <= reportMs)) entry.minC = value;
    }
    else if (define.slice(11, 13) === "09") entry.maxC = value;
    shortTermTempsByDate.set(date, entry);
  });

  // Weekly element: codes/pops per day and min/max per temps point.
  const weeklyWeatherSeries = weekly?.timeSeries?.[0];
  const weeklyAreaWeather = weeklyWeatherSeries?.areas?.find((candidate) => candidate.area?.code === area.class10Code);
  const weeklyByDate = new Map<string, { weatherCode: number | null; pop: number | null }>();
  (weeklyWeatherSeries?.timeDefines ?? []).forEach((define, index) => {
    weeklyByDate.set(jmaDatePart(define), {
      weatherCode: parseJmaNumber(weeklyAreaWeather?.weatherCodes?.[index]),
      pop: parseJmaNumber(weeklyAreaWeather?.pops?.[index]),
    });
  });
  const weeklyTempsSeries = weekly?.timeSeries?.[1];
  const weeklyTempsPoint = weeklyTempsSeries?.areas?.find((candidate) => candidate.area?.code === tempsPoint?.area?.code)
    ?? weeklyTempsSeries?.areas?.find((candidate) => jmaPlaceCore(candidate.area?.name ?? "") === placeCore)
    ?? weeklyTempsSeries?.areas?.[0];
  const weeklyTempsByDate = new Map<string, { minC: number | null; maxC: number | null }>();
  (weeklyTempsSeries?.timeDefines ?? []).forEach((define, index) => {
    weeklyTempsByDate.set(jmaDatePart(define), {
      minC: parseJmaNumber(weeklyTempsPoint?.tempsMin?.[index]),
      maxC: parseJmaNumber(weeklyTempsPoint?.tempsMax?.[index]),
    });
  });

  const shortTermDates = weatherSeries.timeDefines.map(jmaDatePart);
  const dates = [...shortTermDates];
  for (const date of weeklyByDate.keys()) {
    if (!dates.includes(date)) dates.push(date);
  }
  const days: OriginWeatherDay[] = [];
  for (const date of dates.slice(0, 7)) {
    const shortIndex = shortTermDates.indexOf(date);
    const weeklyEntry = weeklyByDate.get(date);
    const weatherCode = (shortIndex >= 0 ? parseJmaNumber(areaWeather.weatherCodes?.[shortIndex]) : null)
      ?? weeklyEntry?.weatherCode
      ?? -1;
    const weatherLabel = shortIndex >= 0 && typeof areaWeather.weathers?.[shortIndex] === "string"
      ? normalizeJmaWeatherText(areaWeather.weathers[shortIndex]!)
      : jmaWeatherCodeLabelJa(weatherCode);
    if (!weatherLabel) continue;
    const shortTemps = shortTermTempsByDate.get(date);
    const weeklyTemps = weeklyTempsByDate.get(date);
    const maxC = shortTemps?.maxC ?? weeklyTemps?.maxC ?? null;
    let minC = shortTemps?.minC ?? weeklyTemps?.minC ?? null;
    // DR-W01 guard: a minimum above the maximum is an internal
    // contradiction, and the minimum is the field with the
    // stale-slot history, so it is the one dropped — the day is
    // never presented with an impossible pair.
    if (minC !== null && maxC !== null && minC > maxC) minC = null;
    days.push({
      date,
      weatherCode,
      weatherLabel,
      maxC,
      minC,
      precipitationProbabilityMaxPercent: popsByDate.get(date) ?? weeklyEntry?.pop ?? null,
    });
  }
  if (days.length === 0) throw new OriginSearchProviderError("jma", "invalid-response");

  const nowMs = deps.nowMs ?? Date.now();
  const overviewText = typeof overview?.text === "string"
    ? overview.text.replace(/\s+/g, " ").trim().slice(0, 400)
    : "";
  return {
    place: area.placeName,
    region: area.class10Name !== area.placeName ? area.class10Name : undefined,
    publishingOffice: typeof shortTerm.publishingOffice === "string" && shortTerm.publishingOffice
      ? shortTerm.publishingOffice
      : "気象庁",
    reportDatetime: shortTerm.reportDatetime,
    ...(overviewText ? { overviewText } : {}),
    days,
    retrievedAt: new Date(nowMs).toISOString(),
    sourceUrl: JMA_SOURCE_URL,
  };
}

function formatTokyoDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function tokyoDateString(instantIso: string): string {
  const date = new Date(instantIso);
  if (Number.isNaN(date.getTime())) return instantIso.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function formatJmaDayLabel(date: string, todayDate: string): string {
  const parsed = new Date(`${date}T00:00:00+09:00`);
  const monthDay = Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" }).format(parsed);
  if (date === todayDate) return `今日（${monthDay}）`;
  const tomorrow = new Date(`${todayDate}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  if (date === tomorrow.toISOString().slice(0, 10)) return `明日（${monthDay}）`;
  return monthDay;
}

export function composeOriginWeatherText(forecast: OriginWeatherForecast): string {
  const placeLabel = forecast.region && forecast.region !== forecast.place
    ? `${forecast.place}（${forecast.region}）`
    : forecast.place;
  const today = tokyoDateString(forecast.retrievedAt);
  // §108 DR-P91 (2026-12-07): the report datetime is displayed only
  // when it is a valid instant no later than the retrieval instant.
  // JMA posts the next scheduled report's JSON slightly before its
  // report time (early posting), so a fetch at 10:48 can carry an
  // 11:00 report; printing both instants side by side stated an
  // impossible order (a report "published" after it was retrieved).
  // A future, invalid, or missing report datetime is therefore not
  // displayed at all — the forecast itself is kept, the retrieval
  // time is never relabelled as the report time, and the report time
  // is never rewritten to the retrieval time.
  const reportMs = Date.parse(forecast.reportDatetime);
  const retrievedMs = Date.parse(forecast.retrievedAt);
  const reportDisplayable = Number.isFinite(reportMs) && Number.isFinite(retrievedMs) && reportMs <= retrievedMs;
  const lines = [
    `${placeLabel}の天気`,
    ...(reportDisplayable
      ? [`発表: ${forecast.publishingOffice} ${formatTokyoDateTime(forecast.reportDatetime)}発表`]
      : []),
    ...forecast.days.slice(0, 2).map((day) => {
      // §108 DR-P91: a temperature the data does not carry is shown
      // as 記載なし, never silently dropped — a day rendered with
      // only its maximum read as if no minimum existed. 0°C is a
      // real value (the checks are null checks, not falsiness).
      const temps = `最高 ${day.maxC !== null ? `${day.maxC}°C` : "記載なし"} / 最低 ${day.minC !== null ? `${day.minC}°C` : "記載なし"}`;
      const probability = day.precipitationProbabilityMaxPercent === null
        ? "降水確率 不明"
        : `降水確率 最大${day.precipitationProbabilityMaxPercent}%`;
      return [ `${formatJmaDayLabel(day.date, today)}: ${day.weatherLabel}`, temps, probability ]
        .filter((part): part is string => part !== null)
        .join("、");
    }),
    ...(forecast.overviewText ? [`概況: ${forecast.overviewText}`] : []),
    // DR-W03: the source is a labeled link, not a bare URL inside
    // parentheses — the display layer shortens a bare-URL link
    // label to the bare hostname, which left this line reading as
    // an unfinished fragment in the rendered answer. The labeled
    // form reads complete in every rendering (and keeps its label
    // even when a URL gate drops the link target).
    `出典: [気象庁](https://www.jma.go.jp/bosai/forecast/)の気象データ。取得日時: ${formatTokyoDateTime(forecast.retrievedAt)}`,
  ];
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* GDELT (news headlines, §1.2 / §2.3)                                 */
/* ------------------------------------------------------------------ */

interface GdeltDocResponse {
  articles?: Array<{
    url?: string;
    title?: string;
    domain?: string;
    language?: string;
    seendate?: string;
  }>;
}

export function parseGdeltSeenDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) return undefined;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`;
}

export async function searchGdeltHeadlines(
  query: string,
  deps: OriginSearchProviderDeps = {},
): Promise<OriginSearchSource[]> {
  const url = "https://api.gdeltproject.org/api/v2/doc/doc"
    + `?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=25&sort=datedesc`;
  const payload = await requestJson<GdeltDocResponse>("gdelt", deps, url, {
    headers: { "User-Agent": USER_AGENT },
  });
  const articles = Array.isArray(payload.articles) ? payload.articles : [];
  const seenDomains = new Set<string>();
  const seenTitles = new Set<string>();
  const sources: OriginSearchSource[] = [];
  for (const article of articles) {
    const articleUrl = typeof article.url === "string" ? article.url : "";
    const title = stripHtml(article.title);
    if (!articleUrl || !title || !isSafeHttpsUrl(articleUrl)) continue;
    const domain = originDomainOf(articleUrl);
    if (!domain || seenDomains.has(domain)) continue;
    const titleKey = title.toLowerCase().replace(/[\s\p{P}]+/gu, "");
    if (seenTitles.has(titleKey)) continue;
    seenDomains.add(domain);
    seenTitles.add(titleKey);
    sources.push({
      title,
      url: articleUrl,
      // GDELT returns metadata only (no snippet); the headline itself is the
      // retrieved text for this route, per the Phase 0 design.
      excerpt: title,
      publishedAt: parseGdeltSeenDate(article.seendate),
      providerId: "gdelt",
      domain,
      authorityTier: classifyOriginDomainTier(domain),
      evidenceLevel: "snippet",
    });
    if (sources.length >= 8) break;
  }
  return sources;
}

/* ------------------------------------------------------------------ */
/* Wikipedia / Wikidata (stable facts, §1.2 / §2.3)                    */
/* ------------------------------------------------------------------ */

interface WikipediaSearchResponse {
  pages?: Array<{ key?: string; title?: string; excerpt?: string; description?: string }>;
}

/*
 * Relevance screen, shared by the Wikipedia and Tavily routes (the
 * predicate below is provider-neutral; each route applies it to its own
 * candidates). It was built for Wikipedia first, where the failure mode
 * was measured in production; the Tavily route gained the same screen
 * in 2026-11-15 (recon I-1) after a price question's packet filled with
 * vendor-domain pages that merely shared common words with the query.
 *
 * Wikipedia full-text search ranks by relevance, but its hits are not
 * guaranteed on-topic for a long, goal-shaped query: a popular article
 * whose text merely shares common words with the goal can rank in the top
 * 3. Downstream, every candidate shares one domain (ja.wikipedia.org), so
 * source selection can keep only one of them — without a topic check the
 * survivor was decided by revision recency, not by relevance, and an
 * unrelated article (a popular work that happens to mention the goal's
 * words) could become the run's only "encyclopedia" source.
 *
 * The screen follows the legacy research filter's approach
 * (meaningfulQueryTerms / sourceMatchesIntent in
 * legacy/originResearchSource.ts), re-implemented small and local so the
 * grounding layer gains no new dependency on the legacy module: extract
 * the query's topic terms (generic instruction words removed) and require
 * the candidate's title or excerpt to cover them — at least two distinct
 * terms, or the only term when the query yields just one. When no topic
 * term can be extracted the screen is a no-op, exactly like the legacy
 * filter. If every candidate is screened out the caller sees zero
 * sources, which is what lets the stable route's Tavily fallback fire.
 *
 * Two reinforcements, both from production evidence (2026-11-11): the
 * excerpt-count screen alone let unrelated articles through, because a
 * candidate can *mention* the query's words without being *about* them —
 * a different mountain whose lead gives its elevation and names the
 * queried mountain as the taller one, and a popular work whose search
 * snippet is drawn from its reference list, quoting an article title
 * that contains the query's words. So (1) the search itself is issued
 * with the extracted topic terms only: full-text search ranks
 * goal-shaped sentences by shared common words and can leave the
 * on-topic article out of the top 3 entirely, while the same terms as a
 * keyword query rank it first; and (2) a candidate must be about at
 * least one topic term, proven by a title hit — excerpt matches alone
 * no longer suffice. A correct article whose title happens to share no
 * term with the query is dropped too; that fails closed into the same
 * Tavily fallback, which is the safe direction.
 */
const TOPIC_GENERIC_LATIN_TERMS: ReadonlySet<string> = new Set([
  "the", "and", "for", "from", "with", "about", "please", "explain", "summary", "summarize",
  "research", "source", "sources", "official", "help", "support", "latest", "recent", "current",
  "information", "news", "updates", "short", "brief", "using", "based", "method", "how",
]);

const TOPIC_GENERIC_JAPANESE_TERMS: ReadonlySet<string> = new Set([
  "公式", "ヘルプ", "サポート", "出典", "情報", "公開情報", "最新", "現在", "説明", "方法", "確認",
  "調査", "要約", "短く", "簡単", "詳しく", "最新情報", "複数", "ソース", "複数ソース",
  // Register §100, production re-measurement 2026-12-07 (Q4):
  // requested-FORM words, not topics. 「福利厚生サービスの
  // 比較表を作って」 contributed 比較表 as a topic term, and no
  // roundup title contains the literal 比較表, so the relevance
  // screen dropped the whole pool (3/3) and the question
  // abstained before the comparison route could run. A form word
  // never identifies a topic, so it is generic here.
  "比較表", "一覧",
  // DR-P64 (register §84): phrasing qualifiers that fuse with the
  // content word that follows them in a question's run, the same
  // failure family as 公式標高 (DR-P30). 原則何歳 ("in principle,
  // from what age") and 過去最高値 ("all-time high") name the
  // content words 何歳 / 最高値; fused, they matched nothing in
  // natural titles and the screen annihilated both pools
  // (production 76b731b0, RM-3 / RM-6 x10: every candidate
  // dropped, 10/10 abstentions).
  "原則", "過去",
]);

/**
 * A Japanese run can fuse a generic word with the content word
 * that follows it: the run extractor has no word boundaries to
 * split on, so 「公式標高」 arrives as ONE run although 公式 is in
 * the generic set and only 標高 is a topic word. Left fused, the
 * term matches almost nothing natural text contains (an
 * encyclopedia lead says 標高, never the compound 公式標高), and
 * the relevance screen drops the very article the question asks
 * about (DR-P30, register §40: the Everest article, screened out
 * 3/3 in production shape). Strip a known generic PREFIX when a
 * content remainder of at least two characters survives; a run
 * that is generic all the way down yields no term, exactly as a
 * standalone generic word does today.
 */
function stripGenericJapanesePrefix(run: string): string | null {
  let value = run;
  for (;;) {
    if (TOPIC_GENERIC_JAPANESE_TERMS.has(value)) return null;
    const prefix = [...TOPIC_GENERIC_JAPANESE_TERMS]
      .filter((term) => value.startsWith(term) && value.length - term.length >= 2)
      .sort((a, b) => b.length - a.length)[0];
    if (!prefix) return value;
    value = value.slice(prefix.length);
  }
}

function searchTopicTerms(query: string): string[] {
  const normalized = query.normalize("NFKC").toLowerCase();
  const terms: string[] = [];
  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) {
    const value = match[0].replace(/^www\./, "");
    if (!TOPIC_GENERIC_LATIN_TERMS.has(value) && !terms.includes(value)) terms.push(value);
  }
  const japaneseTerms: string[] = [];
  for (const match of normalized.matchAll(/[ァ-ヶー一-龠]{2,}/g)) {
    const value = stripGenericJapanesePrefix(match[0]);
    if (value !== null && !japaneseTerms.includes(value)) japaneseTerms.push(value);
  }
  terms.push(...japaneseTerms);
  // DR-P81 (register §98): a superlative name question's category
  // noun is the one topic word the answer article's title carries,
  // and the run extractor drops it: it is a single kanji (湖 in
  // 「世界で一番深い湖の名前を教えてください」), below the runs'
  // two-character floor, while the fused qualifier run 一番深
  // never occurs in natural text （最も深い is the natural
  // phrasing). Without it the retrieval query is 「世界 一番深
  // 名前」, the screen drops バイカル湖 on the title branch, and
  // the name-verification layer never sees the source — the
  // question abstains 10/10 in production. The classifier already
  // knows the category (§72); plumbing it in here is what lets
  // the retrieval query, the screen and the rescue bar all see
  // the word the answer's title is built on. Appended last so it
  // never displaces the question's own words.
  const category = originSuperlativeNameCategory(query);
  if (category && !terms.includes(category)) terms.push(category);
  return terms.slice(0, 18);
}

/**
 * DR-P64 (register §84): head-noun suffix terms, computed for
 * the rescue relevance bar ONLY. A Japanese compound names its
 * topic by its head noun, which sits at the END (国民年金 →
 * 年金, 日経平均株価 → 株価), and the pension service's own
 * page is titled 老齢基礎年金の受給要件… — it contains 年金 but
 * not 国民年金, so under the primary terms alone it clears
 * neither the screen nor the rescue bar, and production RM-3
 * abstained 10/10 with the on-topic official page in hand.
 * The suffixes are deliberately NOT topic terms: 年金 and 株価
 * are common words that appear on off-topic pages too (the
 * §73(b) production shape — traditional-Chinese pages about
 * 國民年金 — share the suffix 年金 while sharing no primary
 * term), so letting them satisfy the screen's title hit or the
 * bar's title branch would reopen the exact false-positive
 * class §73(b) closed. Their sole role is the bar's text-match
 * branch, where they may only COMPLETE a match a primary term
 * already started (see searchCandidatePassesRescueRelevance).
 */
function searchTopicSuffixTerms(query: string): string[] {
  const primaries = searchTopicTerms(query);
  const suffixes: string[] = [];
  for (const term of primaries) {
    if (term.length < 4 || !/[一-龠]/.test(term)) continue;
    const suffix = term.slice(-2);
    if (!primaries.includes(suffix) && !suffixes.includes(suffix)) suffixes.push(suffix);
  }
  return suffixes;
}

function searchCandidateMatchesTopic(
  title: string,
  excerpt: string,
  topicTerms: readonly string[],
  authorityTier?: OriginSourceAuthorityTier,
): boolean {
  if (topicTerms.length === 0) return true;
  const haystack = `${title} ${excerpt}`.normalize("NFKC").toLowerCase();
  const matchedTerms = topicTerms.filter((term) => haystack.includes(term));
  // Aboutness first: at least one topic term must appear in the title.
  // Excerpt-only matches passed production hits that merely mention the
  // query's words (see the note above), so they no longer suffice.
  const normalizedTitle = title.normalize("NFKC").toLowerCase();
  if (!topicTerms.some((term) => normalizedTitle.includes(term))) {
    // Headline-pool slice (2027-01-02, build 4568857c): an official
    // publisher's release summary is often titled generically
    // (ESRI's 「結果の概要」) and carries the asked figure only in
    // its body. The title-hit rule screen-dropped exactly that
    // document in both production GDP runs, while the table-index
    // page (no value sentence) took the domain slot and the
    // screen-annihilation rescue never fired because the pool
    // already held an official source. For the official tier only,
    // body aboutness proven by two distinct topic terms — or by one
    // compound indicator term of four or more characters
    // （完全失業率 / 国民年金 shape) — stands in for the title hit.
    // General and specialist candidates keep the title rule
    // unchanged, and an official page sharing only incidental
    // short terms still drops.
    if (authorityTier !== "official") return false;
    return matchedTerms.length >= 2 || matchedTerms.some((term) => term.length >= 4);
  }
  return matchedTerms.length >= Math.min(2, topicTerms.length);
}

/**
 * The minimum relevance bar for adopting a RESCUED candidate
 * (§73(b), 2026-12-04 adjudication). The rescue set exists for
 * candidates the screen dropped on a technicality; until now
 * adoption re-checked nothing, so on a run where the screen
 * dropped nearly everything, the first trusted-tier drops in
 * provider order were adopted even when they were off-topic
 * (production RM-3: two Chinese Wikipedia pages about 國民 for a
 * Japanese pension question, while the on-topic pages sat
 * unadopted). The bar is weaker than the screen — a topic term
 * in the title, or the screen's own two-term text match — but it
 * is a bar: a candidate meeting neither is not rescued.
 */
export function searchCandidatePassesRescueRelevance(
  title: string,
  excerpt: string,
  query: string,
): boolean {
  const topicTerms = searchTopicTerms(query);
  if (topicTerms.length === 0) return true;
  const normalizedTitle = title.normalize("NFKC").toLowerCase();
  if (topicTerms.some((term) => normalizedTitle.includes(term))) return true;
  const haystack = `${title} ${excerpt}`.normalize("NFKC").toLowerCase();
  const matched = topicTerms.filter((term) => haystack.includes(term)).length;
  if (matched >= Math.min(2, topicTerms.length)) return true;
  // DR-P64 (register §84): the head-noun suffixes may complete
  // the text match, but never start one — at least one primary
  // term must match first. The pension service's own page
  // (title 老齢基礎年金の受給要件…, text naming 国民年金 once)
  // matches the primary 国民年金 in its text and the suffix
  // 年金 in its title, and is rescued; the §73(b) Chinese pages
  // match only the suffix (國 does not fold to 国, so no primary
  // term appears) and stay rejected.
  if (matched === 0) return false;
  // DR-P73 (register §93): the suffix evidence is counted
  // OUTSIDE the primary matches. A primary term contains its
  // own suffix （国民年金 contains 年金）, so counting the suffix
  // over the raw haystack let a single primary match satisfy
  // the two-term bar by itself (PR #1689 review). Mask every
  // primary term's occurrences first; a suffix that also stands
  // on its own (the pension page's 基礎年金) still counts.
  const suffixTerms = searchTopicSuffixTerms(query);
  if (suffixTerms.length === 0) return false;
  let maskedHaystack = haystack;
  for (const term of topicTerms) {
    maskedHaystack = maskedHaystack.split(term).join("　".repeat(term.length));
  }
  const suffixMatched = suffixTerms
    .filter((term) => maskedHaystack.includes(term)).length;
  return matched + suffixMatched >= Math.min(2, topicTerms.length);
}

interface WikipediaBareResponse {
  html_url?: string;
  latest?: { timestamp?: string };
}

interface WikipediaExtractsResponse {
  query?: {
    pages?: Array<{ title?: string; extract?: string }>;
  };
}

/**
 * Keyless excerpt enrichment bounds (DR-P17 round 3, 2026-11-30): a
 * source whose search snippet is shorter than the grounding extract
 * stage's own thinness threshold (EXTRACT_SNIPPET_THRESHOLD, 600) is
 * widened from the article's plaintext lead, capped here. The
 * synthesis packet re-compacts excerpts coverage-first, so a wider
 * source excerpt only ever adds citable evidence.
 */
const WIKIPEDIA_EXTRACT_MIN_CHARS = 600;
const WIKIPEDIA_EXTRACT_CHARS = 2000;

export interface WikipediaSearchOutcome {
  sources: OriginSearchSource[];
  /**
   * Candidates dropped by the relevance screen before their metadata
   * fetch (observation completion, SEARCH_RELIABILITY_95_PLAN_2026-11-24
   * 案1): this route's screen drops were previously invisible — unlike
   * the Tavily route, which has always reported its count — so a pool
   * emptied here could not be told apart from the provider returning
   * nothing. Tallies only; this route's domain is the Wikipedia host
   * and its tier is always "specialist", matching the source records.
   */
  screenedOutCount: number;
  screenedOutDomainCounts: Readonly<Record<string, number>>;
  screenedOutTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
  /**
   * Titles of the screened-out candidates (§74 observation fix,
   * 2026-12-04): the tallies above say WHICH domains the screen
   * dropped; two production diagnoses in a row needed to know
   * WHAT was dropped (was the BOJ's decision statement itself
   * screened out?). Bounded to the first 10 per route.
   */
  screenedOutTitles: readonly { domain: string; title: string; url: string }[];
  /**
   * The screen-annihilation rescue set (DR-P33, register §45): the
   * first screened-out pages, in the search engine's rank order,
   * retained as full source records (without the metadata fetch —
   * a rescued record carries no publishedAt). The grounding layer
   * adopts them ONLY when the post-screen pool across every route
   * is empty, and only for question types without a freshness
   * window — Wikipedia is a primary source for stable and policy
   * facts, while for fresh questions its screen verdict stands
   * (an off-topic encyclopedia completion must not soften a
   * provider outage or a genuinely empty fresh pool).
   * Pipeline-internal: they are never logged and never part of
   * the tallies above.
   */
  rescuedCandidates: OriginSearchSource[];
}

export async function searchWikipediaSources(
  query: string,
  deps: OriginSearchProviderDeps & { language?: "ja" | "en" } = {},
): Promise<OriginSearchSource[]> {
  const outcome = await searchWikipediaSourcesObserved(query, deps);
  return outcome.sources;
}

type WikipediaSearchPage = NonNullable<WikipediaSearchResponse["pages"]>[number];

/**
 * Interleave ranked page lists rank-by-rank, keeping each list's
 * own order and dropping later duplicates of a title (DR-P81,
 * register §98: the superlative multi-phrasing merge — the answer
 * article may sit at rank 3 of one phrasing and nowhere in the
 * others, so no ranking may be truncated before the merge).
 */

/** Per-phrasing depth of a superlative name question's Wikipedia
 * searches (see the DR-P81 note at the search site): deep enough
 * for the answer article of the 大きい shape, measured seventh to
 * eighth in the live ranking on 2026-12-10, to enter the pool. */
const SUPERLATIVE_SEARCH_PAGE_LIMIT = 8;
function mergeRankedPages(lists: readonly (readonly WikipediaSearchPage[])[]): WikipediaSearchPage[] {
  const seen = new Set<string>();
  const merged: WikipediaSearchPage[] = [];
  const depth = Math.max(0, ...lists.map((list) => list.length));
  for (let rank = 0; rank < depth; rank += 1) {
    for (const list of lists) {
      const page = list[rank];
      if (!page || typeof page.title !== "string" || seen.has(page.title)) continue;
      seen.add(page.title);
      merged.push(page);
    }
  }
  return merged;
}

export async function searchWikipediaSourcesObserved(
  query: string,
  deps: OriginSearchProviderDeps & { language?: "ja" | "en" } = {},
): Promise<WikipediaSearchOutcome> {
  const language = deps.language ?? (/[ぁ-んァ-ヶ一-龠]/.test(query) ? "ja" : "en");
  const origin = `https://${language}.wikipedia.org`;
  const headers = { "User-Agent": USER_AGENT };
  const topicTerms = searchTopicTerms(query);
  // Search with the topic terms only (see the relevance-screen note
  // above): the raw, goal-shaped query ranks unrelated articles first.
  // When no topic term can be extracted the query is sent unchanged.
  const searchQuery = topicTerms.length > 0 ? topicTerms.join(" ") : query;
  // DR-P81 (register §98): a superlative name question is searched
  // with the question's own superlative phrase plus BOTH natural
  // phrasings of the superlative (see
  // originSuperlativeRetrievalQueries) and the rankings are
  // interleaved, because no single phrasing surfaces the answer
  // article — with a snippet the screen can pass — across
  // questions in the real ranking. A failed phrasing continues
  // with the others; all failing throws, exactly as the single
  // search did. Every other question keeps the single search above.
  //
  // Depth (external comparison 2026-12-10): the top-3 depth was
  // measured on the 深い/長い shapes, where the answer article
  // ranks first. For 「日本で一番大きい湖はどこですか」 the live
  // ranking puts 琵琶湖 seventh to eighth on two phrasings (and
  // 日本の湖沼一覧 fourth on the third), so the answer never
  // entered the pool and the run abstained over generic overview
  // articles — the same failure shape as the deepest-lake case
  // DR-P83 fixed at selection time, one stage earlier. The
  // superlative searches therefore read deeper; the screen and
  // the selection discipline downstream are unchanged.
  const variants = language === "ja" ? originSuperlativeRetrievalQueries(query) : [];
  let pages: WikipediaSearchPage[];
  if (variants.length >= 2) {
    const settled = await Promise.allSettled(
      variants.map((variant) =>
        requestJson<WikipediaSearchResponse>(
          "wikipedia",
          deps,
          `${origin}/w/rest.php/v1/search/page?q=${encodeURIComponent(variant)}&limit=${SUPERLATIVE_SEARCH_PAGE_LIMIT}`,
          { headers },
        ),
      ),
    );
    const payloads = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    if (payloads.length === 0) {
      const first = settled[0];
      throw first.status === "rejected" ? first.reason : new Error("wikipedia search failed");
    }
    pages = mergeRankedPages(payloads.map((payload) => (Array.isArray(payload.pages) ? payload.pages.slice(0, SUPERLATIVE_SEARCH_PAGE_LIMIT) : [])));
  } else {
    const payload = await requestJson<WikipediaSearchResponse>(
      "wikipedia",
      deps,
      `${origin}/w/rest.php/v1/search/page?q=${encodeURIComponent(searchQuery)}&limit=3`,
      { headers },
    );
    pages = Array.isArray(payload.pages) ? payload.pages.slice(0, 3) : [];
  }
  const sources: OriginSearchSource[] = [];
  const rescuedCandidates: OriginSearchSource[] = [];
  const screenedOutTitles: { domain: string; title: string; url: string }[] = [];
  let screenedOutCount = 0;
  const screenedOutDomainCounts: Record<string, number> = {};
  const screenedOutTierCounts: Record<OriginSourceAuthorityTier, number> = {
    official: 0,
    "major-news": 0,
    specialist: 0,
    general: 0,
  };
  const sourcePageKeys: string[] = [];
  for (const [index, page] of pages.entries()) {
    const key = typeof page.key === "string" ? page.key : "";
    const title = stripHtml(page.title) || key;
    const excerpt = stripHtml(page.excerpt) || stripHtml(page.description);
    if (!key || !title || !excerpt) continue;
    // Relevance screen: an off-topic hit is dropped before its metadata
    // fetch, so it can neither win source selection nor consume the
    // route's one same-domain slot.
    if (!searchCandidateMatchesTopic(title, excerpt, topicTerms)) {
      screenedOutCount += 1;
      const screenedDomain = `${language}.wikipedia.org`;
      if (screenedOutTitles.length < 10) screenedOutTitles.push({ domain: screenedDomain, title, url: `${origin}/wiki/${encodeURIComponent(key).replace(/%2F/g, "/")}` });
      screenedOutDomainCounts[screenedDomain] = (screenedOutDomainCounts[screenedDomain] ?? 0) + 1;
      screenedOutTierCounts.specialist += 1;
      // DR-P33 rescue set: the first two screened-out pages, in
      // rank order, kept as records the grounding may adopt when
      // every route's post-screen pool is empty (see the outcome
      // type). The canonical URL is constructed exactly as for a
      // kept page (DR-P27); the metadata fetch is skipped, so a
      // rescued record carries no publishedAt.
      if (rescuedCandidates.length < 2) {
        const rescuedUrl = `${origin}/wiki/${encodeURIComponent(key).replace(/%2F/g, "/")}`;
        if (isSafeHttpsUrl(rescuedUrl)) {
          rescuedCandidates.push({
            title,
            url: rescuedUrl,
            excerpt: excerpt.slice(0, 1200),
            providerId: "wikipedia",
            domain: originDomainOf(rescuedUrl),
            authorityTier: "specialist",
            evidenceLevel: "snippet",
            providerScore: (pages.length - index) / pages.length,
          });
        }
      }
      continue;
    }
    // DR-P27: the source URL is always the canonical reading URL
    // constructed here. The bare metadata's html_url is the REST
    // representation URL (/w/rest.php/v1/page/<key>/html) — a fetch
    // address, not the page a reader should be sent to — and
    // adopting it exposed the API path in citations (production
    // f13acc6c). The metadata is still used for the revision
    // timestamp below.
    const url = `${origin}/wiki/${encodeURIComponent(key).replace(/%2F/g, "/")}`;
    let publishedAt: string | undefined;
    try {
      const bare = await requestJson<WikipediaBareResponse>(
        "wikipedia",
        deps,
        `${origin}/w/rest.php/v1/page/${encodeURIComponent(key)}/bare`,
        { headers },
      );
      if (typeof bare.latest?.timestamp === "string") publishedAt = bare.latest.timestamp;
    } catch {
      // Metadata is best-effort; the search result itself is still usable.
    }
    if (!isSafeHttpsUrl(url)) continue;
    sources.push({
      title,
      url,
      excerpt: excerpt.slice(0, 1200),
      publishedAt,
      providerId: "wikipedia",
      domain: originDomainOf(url),
      authorityTier: "specialist",
      evidenceLevel: "snippet",
      // Preserve the search engine's relevance order as a provider score
      // on the same 0..1 scale Tavily's relevance scores already use
      // (top hit highest, descending by rank), so source selection keeps
      // the best-ranked hit of this domain instead of degrading to a
      // revision-recency contest among equal scores.
      providerScore: (pages.length - index) / pages.length,
    });
    sourcePageKeys.push(key);
  }
  // Keyless excerpt enrichment (DR-P17 round 3, 2026-11-30): the REST
  // search excerpt is a ~160-character snippet window around the query
  // terms — too thin to carry the values a data or comparison
  // question asks for (production 379a7155, three-cities: five adopted
  // Wikipedia sources at 134–172 chars each). The grounding extract
  // stage is Tavily-only, so with Tavily exhausted the generic route
  // had no enrichment at all — unlike the entity-primary path, which
  // widens its source by direct page fetch. One batched, keyless
  // extracts call against the same MediaWiki API family widens thin
  // excerpts in place. Best-effort exactly like the bare metadata
  // fetch above: any failure keeps the snippets, and an extract only
  // ever replaces a snippet when it is longer.
  const thinIndexes = sources
    .map((source, index) => (source.excerpt.length < WIKIPEDIA_EXTRACT_MIN_CHARS ? index : -1))
    .filter((index) => index >= 0);
  if (thinIndexes.length > 0) {
    try {
      const titlesParam = thinIndexes.map((index) => sourcePageKeys[index]).join("|");
      const extractsUrl =
        `${origin}/w/api.php?action=query&format=json&formatversion=2&prop=extracts` +
        `&explaintext=1&exchars=${WIKIPEDIA_EXTRACT_CHARS}&exlimit=max&titles=${encodeURIComponent(titlesParam)}`;
      const payload = await requestJson<WikipediaExtractsResponse>("wikipedia", deps, extractsUrl, { headers });
      const extractByTitle = new Map<string, string>();
      for (const page of payload?.query?.pages ?? []) {
        if (typeof page?.title === "string" && typeof page?.extract === "string") {
          extractByTitle.set(page.title, page.extract);
        }
      }
      for (const index of thinIndexes) {
        const source = sources[index];
        const extract = extractByTitle.get(source.title)
          ?? extractByTitle.get((sourcePageKeys[index] ?? "").replace(/_/g, " "));
        const widened = typeof extract === "string" ? extract.replace(/\s+/g, " ").trim() : "";
        if (widened.length > source.excerpt.length) {
          sources[index] = {
            ...source,
            excerpt: widened.slice(0, WIKIPEDIA_EXTRACT_CHARS),
            evidenceLevel: "extracted",
          };
        }
      }
    } catch {
      // Enrichment is best-effort; the search snippets remain the evidence.
    }
  }
  // Rank-table excerpt enrichment (2027-01-02 re-inspection
  // Q2/Q3 completeness): a list page （日本の湖沼一覧 /
  // 日本の山一覧（高さ順）) states the whole ranking in its
  // table, but the enrichment above takes the extract's first
  // 2,000 chars — intro prose, before the rows — so the
  // deterministic rank reader confirmed only what prose
  // stated (3位+上位 group / 1位 only). For list pages only,
  // one batched keyless full-extract call composes the excerpt
  // from the lead plus the 順位-header segment. Best-effort
  // exactly like the enrichment above: any failure, or an
  // extract with no rank header, keeps the standing excerpt.
  const listIndexes = sources
    .map((source, index) => (isRankListPageTitle(source.title) ? index : -1))
    .filter((index) => index >= 0);
  if (listIndexes.length > 0) {
    try {
      const titlesParam = listIndexes.map((index) => sourcePageKeys[index]).join("|");
      const extractsUrl =
        `${origin}/w/api.php?action=query&format=json&formatversion=2&prop=extracts` +
        `&explaintext=1&exlimit=max&titles=${encodeURIComponent(titlesParam)}`;
      const payload = await requestJson<WikipediaExtractsResponse>("wikipedia", deps, extractsUrl, { headers });
      const extractByTitle = new Map<string, string>();
      for (const page of payload?.query?.pages ?? []) {
        if (typeof page?.title === "string" && typeof page?.extract === "string") {
          extractByTitle.set(page.title, page.extract);
        }
      }
      for (const index of listIndexes) {
        const source = sources[index];
        const extract = extractByTitle.get(source.title)
          ?? extractByTitle.get((sourcePageKeys[index] ?? "").replace(/_/g, " "));
        const composed = typeof extract === "string" ? composeRankTableExcerpt(extract) : null;
        if (composed && composed.length > source.excerpt.length) {
          sources[index] = {
            ...source,
            excerpt: composed,
            evidenceLevel: "extracted",
          };
        }
      }
    } catch {
      // Enrichment is best-effort; the standing excerpts remain the evidence.
    }
  }
  return { sources, screenedOutCount, screenedOutDomainCounts, screenedOutTierCounts, screenedOutTitles, rescuedCandidates };
}

/* ------------------------------------------------------------------ */
/* Tavily (general search + extract, §1.1 / §2.3)                      */
/* ------------------------------------------------------------------ */

interface TavilySearchResponse {
  results?: Array<{
    title?: string;
    url?: string;
    content?: string;
    score?: number;
    published_date?: string;
  }>;
}

interface TavilyExtractResponse {
  results?: Array<{ url?: string; raw_content?: string }>;
  failed_results?: Array<{ url?: string }>;
}

export interface TavilySearchOutcome {
  sources: OriginSearchSource[];
  /** Basic search is exactly 1 credit (verified pricing, 2026-11-07). */
  creditsUsed: number;
  /**
   * Candidates that passed the basic shape checks but were dropped by
   * the relevance screen (see searchCandidateMatchesTopic). Count only —
   * the tallies never retain the dropped titles / excerpts (the bounded
   * rescue set below is a separate, pipeline-internal mechanism).
   */
  screenedOutCount: number;
  /**
   * The screen-annihilation rescue set (DR-P33, register §45): the
   * first screened-out candidates from the trusted tiers
   * (official / major-news / specialist), in the provider's
   * result order, retained as full source records. The grounding
   * layer adopts them ONLY when the post-screen pool across every
   * route is empty; while anything passes the screen they are
   * never used. The general tier is excluded from the set: the
   * measured junk that made the screen necessary (I-1: a
   * structured-data doc and a botnet article as a price
   * question's top hits) lives there, while the production
   * annihilations this rescue exists for dropped official IR
   * pages, major-news earnings coverage and the pension
   * service's own pages. Pipeline-internal: never logged, never
   * part of the tallies.
   */
  rescuedCandidates: OriginSearchSource[];
  /**
   * Domain / tier tallies of the screened-out candidates (observation
   * completion, SEARCH_RELIABILITY_95_PLAN_2026-11-24 案1): which
   * outlets the screen is dropping is part of attributing a thin or
   * empty candidate pool after the fact. Tallies only, in the same
   * discipline as the count above — no titles, excerpts, or URLs.
   */
  screenedOutDomainCounts: Readonly<Record<string, number>>;
  screenedOutTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
  /** Titles of the screened-out candidates (§74; see the Wikipedia outcome). */
  screenedOutTitles: readonly { domain: string; title: string; url: string }[];
}

export async function searchTavilySources(
  query: string,
  deps: OriginSearchProviderDeps & {
    apiKey: string;
    topic: "general" | "news";
    timeRange: "day" | "week" | "month" | "year" | null;
    maxResults?: number;
    /**
     * Restrict results to these domains (Tavily's include_domains).
     * Used by the official-source routing
     * (F_GROUP_SOURCE_FIX_DESIGN_2026-11-19, measure B) to aim an
     * additional query at a topic's official domains; unset on every
     * ordinary query, which stays unrestricted exactly as before.
     */
    includeDomains?: readonly string[];
  },
): Promise<TavilySearchOutcome> {
  const body: Record<string, unknown> = {
    query,
    topic: deps.topic,
    search_depth: "basic",
    // 10 candidates per request (recon 2026-11-15, I-3): a basic search
    // costs 1 credit per request regardless of the result count, so a
    // wider candidate pool is free — and the freshness gate plus the
    // relevance screen below need material to drop from. Selection
    // still caps the packet at MAX_SELECTED_SOURCES downstream.
    max_results: deps.maxResults ?? 10,
    include_answer: false,
    include_raw_content: false,
    include_images: false,
  };
  if (deps.timeRange) body.time_range = deps.timeRange;
  if (deps.includeDomains && deps.includeDomains.length > 0) {
    body.include_domains = [...deps.includeDomains];
  }
  const payload = await requestJson<TavilySearchResponse>("tavily", deps, "https://api.tavily.com/search", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${deps.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const results = Array.isArray(payload.results) ? payload.results : [];
  // Relevance screen (recon 2026-11-15, I-1): the same deterministic
  // topic-term predicate the Wikipedia route uses. Tavily candidates
  // previously had no aboutness check at all, so a page that merely
  // shares common words with the query (a vendor's developer doc or
  // cloud-infrastructure article for a product price question) could
  // take a packet slot — and, on a vendor domain, the top slot. When no
  // topic term can be extracted the predicate is a no-op, exactly like
  // the Wikipedia route; when every candidate is screened out the
  // caller sees zero sources and the grounding layer fails closed.
  const topicTerms = searchTopicTerms(query);
  const sources: OriginSearchSource[] = [];
  const rescuedCandidates: OriginSearchSource[] = [];
  const screenedOutTitles: { domain: string; title: string; url: string }[] = [];
  let screenedOutCount = 0;
  const screenedOutDomainCounts: Record<string, number> = {};
  const screenedOutTierCounts: Record<OriginSourceAuthorityTier, number> = {
    official: 0,
    "major-news": 0,
    specialist: 0,
    general: 0,
  };
  for (const result of results) {
    const url = typeof result.url === "string" ? result.url : "";
    const title = stripHtml(result.title);
    if (!url || !title || !isSafeHttpsUrl(url)) continue;
    const excerpt = stripHtml(result.content).slice(0, 1500);
    const publishedAt = typeof result.published_date === "string" && Number.isFinite(Date.parse(result.published_date))
      ? new Date(result.published_date).toISOString()
      : undefined;
    const record: OriginSearchSource = {
      title,
      url,
      excerpt,
      publishedAt,
      providerId: "tavily",
      domain: originDomainOf(url),
      authorityTier: classifyOriginDomainTier(originDomainOf(url)),
      evidenceLevel: "snippet",
      providerScore: typeof result.score === "number" ? result.score : undefined,
    };
    if (!searchCandidateMatchesTopic(title, excerpt, topicTerms, record.authorityTier)) {
      screenedOutCount += 1;
      const screenedDomain = originDomainOf(url);
      if (screenedDomain) {
        if (screenedOutTitles.length < 10) screenedOutTitles.push({ domain: screenedDomain, title, url });
        screenedOutDomainCounts[screenedDomain] = (screenedOutDomainCounts[screenedDomain] ?? 0) + 1;
        screenedOutTierCounts[classifyOriginDomainTier(screenedDomain)] += 1;
      }
      // DR-P33 rescue set: the first two screened-out candidates
      // from the trusted tiers, in the provider's result order
      // (its relevance ranking). General-tier drops stay dropped
      // outright — see the outcome type for the reasoning.
      if (rescuedCandidates.length < 2 && record.authorityTier !== "general") rescuedCandidates.push(record);
      continue;
    }
    sources.push(record);
  }
  return { sources, creditsUsed: 1, screenedOutCount, screenedOutDomainCounts, screenedOutTierCounts, screenedOutTitles, rescuedCandidates };
}

export interface TavilyExtractOutcome {
  /** Full text by URL for successful extractions. */
  pages: Map<string, string>;
  failedUrls: string[];
  /** 1 credit per 5 successful URLs; 0 when nothing succeeded. */
  creditsUsed: number;
}

export async function extractTavilyPages(
  urls: readonly string[],
  deps: OriginSearchProviderDeps & { apiKey: string; windowCap?: number },
): Promise<TavilyExtractOutcome> {
  const targets = urls.filter(isSafeHttpsUrl).slice(0, 5);
  if (targets.length === 0) return { pages: new Map(), failedUrls: [], creditsUsed: 0 };
  const payload = await requestJson<TavilyExtractResponse>("tavily", deps, "https://api.tavily.com/extract", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${deps.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ urls: targets, extract_depth: "basic", format: "text" }),
  });
  const pages = new Map<string, string>();
  for (const result of payload.results ?? []) {
    if (typeof result.url === "string" && typeof result.raw_content === "string" && result.raw_content.trim()) {
      pages.set(result.url, windowOriginExtractText(result.raw_content, deps.windowCap ?? 2000));
    }
  }
  const failedUrls = (payload.failed_results ?? [])
    .map((entry) => entry.url)
    .filter((url): url is string => typeof url === "string");
  return {
    pages,
    failedUrls,
    creditsUsed: pages.size > 0 ? Math.ceil(pages.size / 5) : 0,
  };
}

/* ------------------------------------------------------------------ */
/* Stooq (market data: FX / indices / stocks / crypto / commodities)   */
/*                                                                     */
/* Keyless CSV snapshot endpoint. Only fixed provider symbols are ever */
/* sent — never user text. Stooq describes its quotes as delayed, so   */
/* every composed answer carries an explicit delay note plus the       */
/* quote's own date/time exactly as reported. Since 2026, third-party  */
/* reports conflict on whether Stooq's CSV endpoints still answer      */
/* keyless requests (some report an API-key demand page instead of     */
/* CSV). The parser therefore accepts only a strict CSV shape: an      */
/* HTML or key-demand response is an invalid-response failure and the  */
/* route fails closed (see originSearchProviderCatalog "stooq" note).  */
/* ------------------------------------------------------------------ */

export interface OriginMarketQuoteRequest {
  symbol: string;
  labelJa: string;
  unit: string;
}

export interface OriginMarketQuote extends OriginMarketQuoteRequest {
  /** Quote date exactly as reported by Stooq (YYYY-MM-DD). */
  date: string;
  /** Quote time exactly as reported by Stooq (HH:MM:SS, timezone not stated by the provider). */
  time: string;
  open: number;
  high: number;
  low: number;
  /** Latest price: the current quote while the market is open, else the last close. */
  close: number;
}

const STOOQ_QUOTE_FIELDS = "sd2t2ohlcv";
const STOOQ_HEADER_PREFIX = "Symbol,Date,Time,Open,High,Low,Close";

function parseStooqFiniteNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toUpperCase() === "N/A") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Strict parser for the Stooq snapshot CSV. Anything that is not the
 * documented shape — an HTML page (key demand / proof-of-work / rate-limit
 * notice), a missing header, N/A values, non-numeric prices — yields no
 * quote for that row, and a response with zero usable quotes is rejected
 * by the caller as invalid. Values are never repaired or guessed.
 */
export function parseStooqQuotesCsv(
  csvText: string,
  requests: readonly OriginMarketQuoteRequest[],
): OriginMarketQuote[] {
  const text = (csvText ?? "").replace(/^\uFEFF/, "").trim();
  if (!text || text.startsWith("<") || !text.startsWith(STOOQ_HEADER_PREFIX)) return [];
  const bySymbol = new Map<string, OriginMarketQuoteRequest>();
  for (const request of requests) bySymbol.set(request.symbol.toLowerCase(), request);
  const quotes: OriginMarketQuote[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/).slice(1)) {
    const columns = line.split(",");
    if (columns.length < 7) continue;
    const symbol = (columns[0] ?? "").trim().toLowerCase();
    const request = bySymbol.get(symbol);
    if (!request || seen.has(symbol)) continue;
    const date = (columns[1] ?? "").trim();
    const time = (columns[2] ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) continue;
    const open = parseStooqFiniteNumber(columns[3]);
    const high = parseStooqFiniteNumber(columns[4]);
    const low = parseStooqFiniteNumber(columns[5]);
    const close = parseStooqFiniteNumber(columns[6]);
    if (open === null || high === null || low === null || close === null) continue;
    seen.add(symbol);
    quotes.push({ ...request, date, time, open, high, low, close });
  }
  // Preserve the caller's instrument order regardless of CSV row order.
  return requests
    .map((request) => quotes.find((quote) => quote.symbol === request.symbol))
    .filter((quote): quote is OriginMarketQuote => quote !== undefined);
}

export async function fetchStooqMarketQuotes(
  requests: readonly OriginMarketQuoteRequest[],
  deps: OriginSearchProviderDeps = {},
): Promise<OriginMarketQuote[]> {
  if (requests.length === 0) throw new OriginSearchProviderError("stooq", "no-results");
  const symbols = requests.map((request) => encodeURIComponent(request.symbol)).join(",");
  const url = `https://stooq.com/q/l/?s=${symbols}&f=${STOOQ_QUOTE_FIELDS}&h&e=csv`;
  const csv = await requestText("stooq", deps, url, { headers: { "User-Agent": USER_AGENT } });
  const quotes = parseStooqQuotesCsv(csv, requests);
  if (quotes.length === 0) throw new OriginSearchProviderError("stooq", "invalid-response");
  return quotes;
}

export const STOOQ_SOURCE_URL = "https://stooq.com/";

function formatMarketValue(value: number): string {
  return value.toLocaleString("ja-JP", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function composeOriginMarketText(quotes: readonly OriginMarketQuote[], retrievedAtIso: string): string {
  const lines = [
    "市場データ（Stooq）",
    ...quotes.map((quote) => {
      const change = quote.close - quote.open;
      const changePercent = quote.open !== 0 ? (change / quote.open) * 100 : 0;
      const changeText = `${change >= 0 ? "+" : ""}${formatMarketValue(change)}（${change >= 0 ? "+" : ""}${changePercent.toFixed(2)}%、始値比）`;
      return `${quote.labelJa}: ${formatMarketValue(quote.close)}${quote.unit}（${quote.date} ${quote.time} 時点の値、始値 ${formatMarketValue(quote.open)}${quote.unit} / 高値 ${formatMarketValue(quote.high)}${quote.unit} / 安値 ${formatMarketValue(quote.low)}${quote.unit}、始値比 ${changeText}）`;
    }),
    "注記: Stooq の相場データは遅延配信です。表示した日時は Stooq が返したデータ自体の日時（タイムゾーンは提供元表記のまま）で、リアルタイム値ではありません。市場が開いている時間帯は最新の遅延値、休場時は直近の終値です。",
    // DR-W03: labeled link, not a bare URL in parentheses (see
    // the weather composer's note).
    `出典: [Stooq](https://stooq.com/)の相場データ。取得日時: ${formatTokyoDateTime(retrievedAtIso)}`,
  ];
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Frankfurter (FX reference rates)                                    */
/*                                                                     */
/* Keyless public API (frankfurter.dev), adopted 2026-11-28 by owner   */
/* decision as the deterministic FX route (survey                     */
/* PUBLIC_APIS_SURVEY_2026-11-27: the only newly adoptable candidate   */
/* — no key, no quota, no billing path, commercial use allowed, and    */
/* the official FAQ states the API does not collect or log personal    */
/* data, IP addresses or request URLs). Only currency codes and an     */
/* optional date are ever sent — never user text.                      */
/*                                                                     */
/* The rates are daily REFERENCE rates blended from the ECB and 112    */
/* other central banks / official sources — not tradable market        */
/* quotes — and every composed answer says so. A request for a         */
/* non-business day is answered with the most recent business day's    */
/* rate, and the response carries that actual date, which the answer   */
/* states verbatim as the rate's date.                                 */
/* ------------------------------------------------------------------ */

export const FRANKFURTER_SOURCE_URL = "https://frankfurter.dev/";
const FRANKFURTER_API_BASE = "https://api.frankfurter.dev/v1";

export interface OriginFxRate {
  /** Base currency code: the rate is "1 base = rate quote". */
  base: string;
  /** Quote currency code. */
  quote: string;
  /** Units of quote per 1 unit of base, exactly as reported. */
  rate: number;
  /**
   * The rate's own date (YYYY-MM-DD) exactly as reported — for a
   * "latest" request, the most recent business day the provider has
   * published, which may precede today on weekends and holidays.
   */
  date: string;
  retrievedAt: string;
}

interface FrankfurterRatesResponse {
  amount?: unknown;
  base?: unknown;
  date?: unknown;
  rates?: unknown;
}

/**
 * Strict parser for the Frankfurter rates response. The base must be
 * the requested one, the date must be a YYYY-MM-DD string, and the
 * requested quote's rate must be a finite positive number; anything
 * else (an error page parsed as JSON, a missing currency, a zero or
 * negative rate) is an invalid-response failure. Values are never
 * repaired or guessed.
 */
export function parseFrankfurterRate(
  payload: unknown,
  base: string,
  quote: string,
): { date: string; rate: number } {
  const invalid = () => new OriginSearchProviderError("frankfurter", "invalid-response");
  if (!payload || typeof payload !== "object") throw invalid();
  const record = payload as FrankfurterRatesResponse;
  if (record.base !== base) throw invalid();
  if (typeof record.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.date)) throw invalid();
  if (!record.rates || typeof record.rates !== "object") throw invalid();
  const rate = (record.rates as Record<string, unknown>)[quote];
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) throw invalid();
  return { date: record.date, rate };
}

export async function fetchFrankfurterRate(
  request: { base: string; quote: string; date?: string | null },
  deps: OriginSearchProviderDeps & { nowMs?: number } = {},
): Promise<OriginFxRate> {
  const path = request.date ? `/${request.date}` : "/latest";
  const url = `${FRANKFURTER_API_BASE}${path}`
    + `?base=${encodeURIComponent(request.base)}&symbols=${encodeURIComponent(request.quote)}`;
  const payload = await requestJson<unknown>("frankfurter", deps, url, {
    headers: { "User-Agent": USER_AGENT },
  });
  const { date, rate } = parseFrankfurterRate(payload, request.base, request.quote);
  return {
    base: request.base,
    quote: request.quote,
    rate,
    date,
    retrievedAt: new Date(deps.nowMs ?? Date.now()).toISOString(),
  };
}

/** The deterministic conversion: an amount of base at a unit rate. */
export function convertOriginFxAmount(amount: number, rate: number): number {
  return amount * rate;
}

const ORIGIN_FX_CURRENCY_LABEL_JA: Readonly<Record<string, string>> = {
  JPY: "円",
  USD: "ドル",
  EUR: "ユーロ",
  GBP: "ポンド",
  AUD: "豪ドル",
  CHF: "スイスフラン",
  CAD: "カナダドル",
  CNY: "人民元",
  KRW: "ウォン",
  HKD: "香港ドル",
  NZD: "ニュージーランドドル",
  SGD: "シンガポールドル",
  THB: "バーツ",
};

export function originFxCurrencyLabelJa(code: string): string {
  return ORIGIN_FX_CURRENCY_LABEL_JA[code] ?? code;
}

function formatFxRateValue(value: number): string {
  // Reference rates span four orders of magnitude (USD/JPY ≈ 157,
  // JPY/USD ≈ 0.0064); the fraction digits follow the magnitude so a
  // small rate is never rounded away to zero.
  const maximumFractionDigits = value >= 100 ? 2 : value >= 1 ? 4 : 6;
  return value.toLocaleString("ja-JP", { minimumFractionDigits: 2, maximumFractionDigits });
}

function formatFxAmountValue(value: number, currencyCode: string): string {
  // Converted money is stated the way money is stated: whole yen for
  // JPY, two decimals for other currencies.
  const fractionDigits = currencyCode === "JPY" ? 0 : 2;
  return value.toLocaleString("ja-JP", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

function formatFxSourceAmountValue(value: number, currencyCode: string): string {
  // The amount the user named is echoed without forced decimals
  // ("100ドル", "100.5ドル"); whole yen for JPY, as above.
  return value.toLocaleString("ja-JP", {
    minimumFractionDigits: 0,
    maximumFractionDigits: currencyCode === "JPY" ? 0 : 2,
  });
}

function formatFxDateJa(date: string): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return date;
  return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
}

export function composeOriginFxText(
  rate: OriginFxRate,
  request: { amount: number | null },
): string {
  const baseLabel = originFxCurrencyLabelJa(rate.base);
  const quoteLabel = originFxCurrencyLabelJa(rate.quote);
  const pairLabel = `${baseLabel}${quoteLabel}（${rate.base}/${rate.quote}）`;
  const dateJa = formatFxDateJa(rate.date);
  const lines = [
    "為替レート（Frankfurter）",
    `${pairLabel}: 1${baseLabel} = ${formatFxRateValue(rate.rate)}${quoteLabel}（${dateJa}のレート）`,
  ];
  if (request.amount !== null && Number.isFinite(request.amount) && request.amount > 0) {
    const converted = convertOriginFxAmount(request.amount, rate.rate);
    lines.push(
      `${formatFxSourceAmountValue(request.amount, rate.base)}${baseLabel} = ${formatFxAmountValue(converted, rate.quote)}${quoteLabel}（${dateJa}のレートで換算）`,
    );
  }
  lines.push(
    "注記: Frankfurter のレートは、欧州中央銀行（ECB）などの公式な参考レートをもとにした1日単位の値で、銀行や両替所の実勢レート（手数料・スプレッドを含む）とは異なります。休日を指定した場合は直近の営業日のレートです。",
    // DR-W03: labeled link, not a bare URL in parentheses (see
    // the weather composer's note).
    `出典: [Frankfurter](https://frankfurter.dev/)の為替レート（欧州中央銀行などの公式レートに基づく）。取得日時: ${formatTokyoDateTime(rate.retrievedAt)}`,
  );
  return lines.join("\n");
}

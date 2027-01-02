/**
 * $0 evidence catalog and monthly budget guard for search providers
 * (design doc SEARCH_GROUNDING_DESIGN_2026-11-07 §2.6).
 *
 * Mirrors the free-model evidence catalog discipline: every provider carries
 * { termsUrl, freeCap, paymentMethodRequired, verifiedAt, reviewAfter } and a
 * route is enabled only while its evidence is current. Any doubt fails closed
 * for that route only; other routes and normal chat keep working.
 *
 * Operational rule for every provider in this catalog: no payment method is
 * ever registered and no auto-charge / auto-refill is ever enabled, so a
 * billing path does not exist even if free terms change.
 */

export type OriginSearchProviderId = "jma" | "gdelt" | "wikipedia" | "tavily" | "stooq" | "frankfurter";

export interface OriginSearchProviderEvidence {
  providerId: OriginSearchProviderId;
  /** Official page where the free terms were verified. */
  termsUrl: string;
  /** Documented free cap; null when the provider publishes no numeric cap. */
  freeCap: { amount: number; unit: "credits" | "requests"; period: "month" | "day" } | null;
  freeCapNote: string;
  /** Must be false: a provider that requires a payment method is never adopted. */
  paymentMethodRequired: false;
  /** The route needs an API key from the environment (value is never stored here). */
  requiresApiKey: boolean;
  /**
   * Conservative self-imposed monthly stop, in the provider's cap units.
   * null means the monthly counter only observes usage for this provider and
   * the binding guard is the TTL cache / rate behaviour instead (keyless
   * routes cannot be charged because no payment method can exist).
   */
  monthlySelfCapUnits: number | null;
  verifiedAt: string;
  reviewAfter: string;
}

const SEARCH_EVIDENCE_VERIFIED_AT = "2026-12-05T04:54:01.000Z";
/** Re-verification deadline: 30 days after the 2026-12-05 primary-source re-check (SEARCH_EVIDENCE_REFRESH_2026-12-05). */
const SEARCH_EVIDENCE_REVIEW_AFTER = "2027-01-04T04:54:01.000Z";

export const DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG: readonly OriginSearchProviderEvidence[] = [
  {
    providerId: "jma",
    termsUrl: "https://www.jma.go.jp/jma/en/copyright.html",
    freeCap: null,
    freeCapNote: "Keyless public data (bosai forecast JSON) published by the Japan Meteorological Agency under the Public Data License: free, no registration, no billing path exists, commercial use allowed with attribution. Places are resolved to JMA region codes, so no coordinates are ever sent. JMA's privacy policy states it does not collect personally identifiable information and does not use access logs beyond site operation or provide them to third parties; the one unconfirmed item is that the access-log retention period is not published (survey 2026-11-27, WEATHER_SOURCE_SURVEY_2026-11-27). Adopted by the owner's decision on 2026-11-27, replacing Open-Meteo, whose free tier is non-commercial only and whose official terms document 90-day retention of request logs that can include coordinates. Verified 2026-11-27. Re-verified 2026-12-21 on the official copyright page: Public Data License (Version 1.0) with source citation still applies; the privacy policy (partial revision 2020-01-31) states IP addresses and access status are collected automatically, location information is not collected, Google Analytics is used on the website, and collected information is not used beyond the stated purposes or provided to third parties except where legally required. No registration, key or billing path. Next review 2027-01-20.",
    paymentMethodRequired: false,
    requiresApiKey: false,
    monthlySelfCapUnits: null,
    verifiedAt: "2026-11-27T00:00:00.000Z",
    reviewAfter: "2027-01-20T11:17:00.000Z",
  },
  {
    providerId: "gdelt",
    termsUrl: "https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/",
    freeCap: null,
    freeCapNote: "Free public API without a key or registration (GDELT DOC 2.0 API, documented with direct URL access); no billing path exists and no numeric monthly cap is published. The API enforces a per-IP rate limit of one request every 5 seconds (measured from its own HTTP 429 response text on 2026-12-04); shared cloud egress IPs routinely saturate that limit, so this route can return rate-limit errors in production even at low own usage. Re-verified 2026-12-05.",
    paymentMethodRequired: false,
    requiresApiKey: false,
    monthlySelfCapUnits: null,
    verifiedAt: SEARCH_EVIDENCE_VERIFIED_AT,
    reviewAfter: SEARCH_EVIDENCE_REVIEW_AFTER,
  },
  {
    providerId: "wikipedia",
    termsUrl: "https://foundation.wikimedia.org/wiki/Terms_of_Use",
    freeCap: null,
    freeCapNote: "Read APIs are free without a key (Wikimedia Foundation Terms of Use: services and APIs are provided free of charge); content is CC BY-SA with attribution. The API etiquette / User-Agent policy requires a meaningful identifying User-Agent (requests without one may be blocked) and publishes API rate limits; read requests have no hard speed limit. Verified 2026-11-07, re-verified 2026-12-05.",
    paymentMethodRequired: false,
    requiresApiKey: false,
    monthlySelfCapUnits: null,
    verifiedAt: SEARCH_EVIDENCE_VERIFIED_AT,
    reviewAfter: SEARCH_EVIDENCE_REVIEW_AFTER,
  },
  {
    providerId: "tavily",
    termsUrl: "https://www.tavily.com/pricing",
    freeCap: { amount: 1_000, unit: "credits", period: "month" },
    freeCapNote: "Researcher plan: 1,000 API credits/month, no credit card required; the official pricing page states requests stop when credits are exhausted until reset or a paid upgrade, so no overage charge path exists. Basic search = 1 credit; extract = 1 credit per 5 successful URLs. Verified 2026-11-07; pricing page re-verified 2026-12-05 (Researcher plan unchanged: free, 1,000 credits/month, no credit card required, requests stop at exhaustion). Data terms: query use is limited to service provision, but anonymized analytics may be used for improvement/R&D and fallback third-party indexes may record queries (MSA §3.6/§9.4); adoption was approved by the owner on 2026-11-07 with query minimization as a mandatory mitigation.",
    paymentMethodRequired: false,
    requiresApiKey: true,
    monthlySelfCapUnits: 800,
    verifiedAt: SEARCH_EVIDENCE_VERIFIED_AT,
    reviewAfter: SEARCH_EVIDENCE_REVIEW_AFTER,
  },
  {
    providerId: "stooq",
    termsUrl: "https://stooq.com/",
    freeCap: null,
    freeCapNote: "Keyless CSV quote snapshots; no numeric cap is published (an unpublished per-IP daily limit is reported, after which the endpoint returns an HTML page instead of CSV). Terms as published on Stooq's site and reported by multiple October-2026 third-party reviews: data is for personal use only, commercial use is prohibited, and redistribution requires Stooq's consent — ORIGIN is a personal, non-commercial single-user app that shows values only to its owner with attribution. Quotes are delayed. IMPORTANT: direct measurement of stooq.com from the build environment was blocked (egress denied), and 2026 third-party reports conflict on whether the CSV endpoints still answer keyless requests or demand an API key. The client therefore accepts only a strict CSV shape and fails closed on any HTML/key-demand response, and reviewAfter is set short (14 days) so this route self-disables unless a production measurement confirms keyless CSV access before then. Only fixed instrument symbols are ever sent; no user data leaves the device.",
    paymentMethodRequired: false,
    requiresApiKey: false,
    monthlySelfCapUnits: null,
    verifiedAt: "2026-11-08T00:00:00.000Z",
    reviewAfter: "2026-11-22T00:00:00.000Z",
  },
  {
    providerId: "frankfurter",
    termsUrl: "https://frankfurter.dev/",
    freeCap: null,
    freeCapNote: "Keyless public API (Frankfurter, open source, self-hostable): no API key, no published quota (abuse-prevention rate limiting only), and no billing path exists, so usage can never turn into a charge. The official FAQ states commercial use is allowed (including inside paid products), that the API keeps no request logs and does not store IP addresses, user agents or request URLs (malformed-request error-log exception noted below), and that caching the rates is explicitly allowed. Rates are blended reference rates sourced from central banks / official sources (133 sources as of the 2026-12-21 re-check; history back to 1948); they are daily reference values, not tradable market quotes, and every composed answer says so. Only currency codes and an optional date are ever sent — never user text. Surveyed 2026-11-27 (PUBLIC_APIS_SURVEY_2026-11-27) as the only newly adoptable candidate; adoption approved by the owner on 2026-11-28. Verified 2026-11-28. Re-verified 2026-12-21 on frankfurter.dev: still free including commercial use in paid products, no API key, no quotas (abuse rate-limiting only), caching explicitly encouraged, blended reference rates now from 133 central banks and other official sources (219 currencies); the FAQ privacy wording now states the API keeps no request logs and does not store IP addresses, user agents or request URLs, with one exception — a malformed request can leave an IP address in a small rotating error log — the server is in the EU, and Cloudflare in front for caching/DDoS processes IP addresses possibly outside the EU. Only currency codes and an optional date are ever sent, so no user data is exposed. Next review 2027-01-20.",
    paymentMethodRequired: false,
    requiresApiKey: false,
    monthlySelfCapUnits: null,
    verifiedAt: "2026-11-27T21:39:00.000Z",
    reviewAfter: "2027-01-20T11:17:00.000Z",
  },
] as const;

function parseTimestamp(value: string): number | null {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function isValidOriginSearchProviderEvidence(entry: OriginSearchProviderEvidence): boolean {
  const verifiedAt = parseTimestamp(entry.verifiedAt);
  const reviewAfter = parseTimestamp(entry.reviewAfter);
  if (!entry.termsUrl.startsWith("https://")) return false;
  if (entry.paymentMethodRequired !== false) return false;
  if (verifiedAt === null || reviewAfter === null || reviewAfter <= verifiedAt) return false;
  if (entry.freeCap !== null) {
    if (!Number.isFinite(entry.freeCap.amount) || entry.freeCap.amount <= 0) return false;
  }
  if (entry.monthlySelfCapUnits !== null) {
    if (!Number.isFinite(entry.monthlySelfCapUnits) || entry.monthlySelfCapUnits <= 0) return false;
    // A self cap above the documented free cap would defeat its purpose.
    if (entry.freeCap !== null && entry.freeCap.period === "month" && entry.monthlySelfCapUnits > entry.freeCap.amount) return false;
  }
  return true;
}

/** Returns the evidence only while it is current; null fails the route closed. */
export function selectCurrentOriginSearchProviderEvidence(
  catalog: readonly OriginSearchProviderEvidence[],
  providerId: OriginSearchProviderId,
  nowMs: number,
): OriginSearchProviderEvidence | null {
  if (!Number.isFinite(nowMs)) return null;
  const entry = catalog.find((candidate) => candidate.providerId === providerId);
  if (!entry || !isValidOriginSearchProviderEvidence(entry)) return null;
  const verifiedAt = parseTimestamp(entry.verifiedAt);
  const reviewAfter = parseTimestamp(entry.reviewAfter);
  if (verifiedAt === null || reviewAfter === null) return null;
  return nowMs >= verifiedAt && nowMs <= reviewAfter ? entry : null;
}

export function originSearchMonthKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

/**
 * In-memory monthly usage counter. Serverless processes may lose it at any
 * time; that is safe because the provider-side free plan itself hard-stops
 * (Tavily stops at exhaustion) and no payment method exists. The counter is a
 * conservative early stop, not the only protection.
 */
export class OriginSearchUsageCounter {
  private readonly usageByProviderMonth = new Map<string, number>();

  usage(providerId: OriginSearchProviderId, nowMs: number): number {
    return this.usageByProviderMonth.get(`${providerId}:${originSearchMonthKey(nowMs)}`) ?? 0;
  }

  record(providerId: OriginSearchProviderId, units: number, nowMs: number): number {
    if (!Number.isFinite(units) || units <= 0) return this.usage(providerId, nowMs);
    const key = `${providerId}:${originSearchMonthKey(nowMs)}`;
    const next = (this.usageByProviderMonth.get(key) ?? 0) + units;
    this.usageByProviderMonth.set(key, next);
    return next;
  }

  canAfford(providerId: OriginSearchProviderId, units: number, selfCapUnits: number | null, nowMs: number): boolean {
    if (selfCapUnits === null) return true;
    return this.usage(providerId, nowMs) + units <= selfCapUnits;
  }

  clear(): void {
    this.usageByProviderMonth.clear();
  }
}

export const defaultOriginSearchUsageCounter = new OriginSearchUsageCounter();

export function resetOriginSearchUsageForTests(): void {
  defaultOriginSearchUsageCounter.clear();
}

export type OriginSearchProviderAccess =
  | { enabled: true; evidence: OriginSearchProviderEvidence }
  | {
      enabled: false;
      reason: "evidence-missing" | "evidence-stale" | "api-key-missing" | "monthly-cap-reached";
    };

export interface OriginSearchProviderAccessOptions {
  env?: NodeJS.ProcessEnv;
  nowMs: number;
  catalog?: readonly OriginSearchProviderEvidence[];
  counter?: OriginSearchUsageCounter;
  /** Units the caller is about to spend; checked against the monthly self cap. */
  units?: number;
}

export function evaluateOriginSearchProviderAccess(
  providerId: OriginSearchProviderId,
  options: OriginSearchProviderAccessOptions,
): OriginSearchProviderAccess {
  const catalog = options.catalog ?? DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG;
  const entry = catalog.find((candidate) => candidate.providerId === providerId);
  if (!entry || !isValidOriginSearchProviderEvidence(entry)) return { enabled: false, reason: "evidence-missing" };
  const evidence = selectCurrentOriginSearchProviderEvidence(catalog, providerId, options.nowMs);
  if (!evidence) return { enabled: false, reason: "evidence-stale" };
  if (evidence.requiresApiKey) {
    const env = options.env ?? process.env;
    const key = typeof env.TAVILY_API_KEY === "string" ? env.TAVILY_API_KEY.trim() : "";
    if (!key) return { enabled: false, reason: "api-key-missing" };
  }
  const counter = options.counter ?? defaultOriginSearchUsageCounter;
  if (!counter.canAfford(providerId, options.units ?? 0, evidence.monthlySelfCapUnits, options.nowMs)) {
    return { enabled: false, reason: "monthly-cap-reached" };
  }
  return { enabled: true, evidence };
}

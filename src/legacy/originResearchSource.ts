import { secureFetch } from "../../services/mission-engine/src/application/agent/ToolExecutor.js";
import { ORIGIN_ENTITY_ATTRIBUTE_NOUNS } from "../search/originEntityGate.js";
import { originSuperlativeLooseCategory } from "../search/originSearchClassifier.js";
import { isSafeHttpsUrl } from "../search/originSafeHttpsUrl.js";
import type { ResearchProviderName } from "../research/researchProviderVocabulary.js";
import type { OriginSourceAuthorityTier } from "../search/originSearchProviders.js";
import type { OriginComparisonClassificationOrigin } from "../search/originComparisonRegistry.js";

export interface OriginResearchSource {
  title: string;
  url: string;
  excerpt: string;
  revisionTimestamp?: string;
  sourceType?: "web-search" | "encyclopedia";
  sourceAuthority?: "official-domain-match" | "secondary-reference" | "unclassified";
  /**
   * The search layer's authority tier for this source's outlet
   * (originSearchProviders, #1270), carried through the grounding
   * adapter (R-PR-8c). Absent when the source did not come through
   * the search-grounding pipeline (the legacy research path,
   * user-provided sources): the tier is then unknown, which every
   * consumer must treat as neutral — never as low.
   */
  authorityTier?: OriginSourceAuthorityTier;
  domain?: string;
  rank?: number;
  evidenceLevel: "snippet" | "page-verified";
  retrievedAt: string;
  freshness: "recent" | "older" | "unknown";
}

export type OriginResearchFailureCode =
  | "NO_RESULTS"
  | "IRRELEVANT_RESULTS"
  | "SOURCE_CONSTRAINT_UNMET"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_HTTP_ERROR"
  | "DNS_FAILURE"
  | "RESPONSE_REJECTED"
  | "INVALID_RESPONSE"
  | "NETWORK_FAILURE"
  | "RESEARCH_DEADLINE";

export type OriginResearchFailure = {
  stage: "web-search" | "encyclopedia-search";
  code: OriginResearchFailureCode;
};

/**
 * Pre-gate candidate observation from the search layer, carried through
 * the grounding adapter so a zero-source outcome can be attributed
 * after the fact (provider sparsity vs relevance-screen drops vs
 * freshness drops). Counts and domain/tier tallies only — never
 * titles, excerpts, or URLs.
 */
export interface OriginResearchGroundingCandidateStats {
  /** Candidates that reached the freshness gate (post relevance screen). */
  totalCount: number;
  domainCounts: Readonly<Record<string, number>>;
  tierCounts: Readonly<Record<string, number>>;
  /** Dropped by the relevance screen before the gate. */
  droppedByScreenCount: number;
  /** Dropped by the freshness gate (stale + undated). */
  droppedByFreshnessCount: number;
  /**
   * Full per-stage disposition (observation completion,
   * SEARCH_RELIABILITY_95_PLAN_2026-11-24 案1): candidates that passed
   * the gate, candidates adopted into the packet, and the drops at
   * selection with their reasons, so the chain closes arithmetically
   * (total = kept + freshness drops; kept = selected + selection
   * drops). Optional because the search layer is the only producer;
   * results assembled elsewhere simply omit them.
   */
  keptCount?: number;
  selectedCount?: number;
  droppedBySelectionCount?: number;
  selectionDropReasonCounts?: Readonly<Record<string, number>>;
  /** Freshness-gate drops by reason, with domain / tier tallies. */
  freshnessDropTallies?: {
    staleDomainCounts: Readonly<Record<string, number>>;
    staleTierCounts: Readonly<Record<string, number>>;
    undatedDomainCounts: Readonly<Record<string, number>>;
    undatedTierCounts: Readonly<Record<string, number>>;
  };
  /** Relevance-screen drops across routes, with domain / tier tallies. */
  screenDropDomainCounts?: Readonly<Record<string, number>>;
  screenDropTierCounts?: Readonly<Record<string, number>>;
  /** Titles of the candidates the relevance screen dropped (§74). */
  screenDroppedTitles?: readonly { domain: string; title: string }[];
  /**
   * The freshness gate's per-candidate decisions with the basis date
   * each decision rested on (round-8 measure D,
   * F_GROUP_ROUND8_PROBE_2026-11-26): one entry per candidate that
   * reached the gate — domain, tier, outcome, basis
   * (provider-date / text-date / none) and the basis date itself.
   * Present whenever the search layer produced the candidate stats.
   */
  freshnessDecisions?: readonly OriginResearchGroundingFreshnessDecision[];
  /**
   * The material-insufficiency retry (round-8 measure B): present
   * only when the adopted pool of a statistical question was judged
   * insufficient (no value-bearing span, or regional values only).
   */
  officialRetry?: OriginResearchGroundingOfficialRetry;
  /**
   * The entity-coverage retry (DR-P17): present only when the
   * question's enumerated entities were not all covered by the
   * adopted pool and per-entity re-search ran (or was assessed).
   */
  coverageRetry?: OriginResearchGroundingCoverageRetry;
  /**
   * Tavily HTTP 429 responses the request met across all its
   * Tavily calls (Tavily-resilience observation,
   * ANSWER_ROUND8_REGRESSION_DIAGNOSIS_2026-11-27 対策4): the
   * approach signal for the account-level monthly exhaustion,
   * which the per-process app-side counter cannot show. Present
   * whenever the search layer produced the candidate stats.
   */
  tavilyRateLimitCount?: number;
  /**
   * Candidates adopted from the routes' rescue sets (DR-P33,
   * register §45): 0 when the rescue did not fire. Present
   * whenever the search layer produced the candidate stats. Added
   * in §45 step 3 (2026-12-03) because the field existed in the
   * grounding stats but this projection never carried it, so
   * production PV-1's response showed no rescue count at all —
   * the firing of the §45(b) extension (rescue for a non-empty,
   * official-less pool) is confirmed in production through it.
   */
  rescuedCandidateCount?: number;
  /** Candidates re-admitted by the slice-(b) time-attribute recovery (§64). */
  freshnessRecoveryCount?: number;
}

/**
 * The search pipeline's stage record, projected into the response
 * metadata (stage observation, 2026-12-03): per provider —
 * called / responded / contributed / retained as separate facts —
 * and the pool's passage through the stages as counts. Structural
 * mirror of the grounding layer's OriginSearchStageObservation.
 */
export interface OriginResearchStageObservation {
  questionType: string;
  timeAttribute: string;
  providers: readonly {
    provider: string;
    called: boolean;
    responded: boolean;
    contributed: number;
    retained: number;
  }[];
  screenDropped: number;
  rescueAdopted: number;
  freshnessDropped: number;
  freshnessRecovered: number;
  kept: number;
  selected: number;
}

export interface OriginResearchGroundingFreshnessDecision {
  domain: string;
  tier: string;
  outcome: "kept-verified" | "kept-undated" | "dropped-stale" | "dropped-undated";
  basis: "provider-date" | "text-date" | "none";
  /** ISO date (YYYY-MM-DD) the decision rested on; null when dateless. */
  basisDate: string | null;
  /** The candidate's title (§74 observation fix, 2026-12-04). */
  title: string;
}

export interface OriginResearchGroundingOfficialRetry {
  reason: "no-numeric-span" | "regional-only" | "stale-edition";
  fired: boolean;
  candidateCount: number;
  keptCount: number;
  adoptedCount: number;
}

export interface OriginResearchGroundingCoverageRetry {
  entityCount: number;
  uncoveredCount: number;
  fired: boolean;
  candidateCount: number;
  keptCount: number;
  adoptedCount: number;
}

/**
 * One search the grounding pipeline issued (round-8 measure D): the
 * route, the search kind, and the minimized query text (extracted
 * keywords only — never the raw user text), with the official
 * domains for domain-restricted searches.
 */
export interface OriginResearchGroundingIssuedQuery {
  provider: string;
  kind: "ordinary" | "official" | "official-retry" | "stable-fallback" | "official-release-page" | "coverage-retry" | "comparison-price-fallback" | "comparison-feature-fallback";
  query: string;
  includeDomains?: readonly string[];
  /**
   * The fetched URL (measure 5-3c): present on official-release-page
   * records only, whose "query" is the URL itself — a direct page
   * fetch has no query text.
   */
  url?: string;
}

export interface OriginResearchGroundingMetadata {
  questionType: string;
  providersUsed: readonly string[];
  freshnessVerified: boolean;
  verifiedFreshSourceCount: number;
  unknownDateSourceCount: number;
  droppedStaleSourceCount: number;
  droppedUndatedSourceCount: number;
  /**
   * Present only when the generic route pipeline produced a candidate
   * set; absent on the dedicated weather/market routes (which have no
   * candidate set to observe) and on legacy-path results.
   */
  candidateStats?: OriginResearchGroundingCandidateStats;
  /**
   * The pipeline's stage record. Present on generic-pipeline
   * outcomes; absent on the dedicated routes and legacy paths.
   */
  stageObservation?: OriginResearchStageObservation;
  /**
   * The searches this request issued, in order (round-8 measure D).
   * Present on generic-pipeline outcomes; absent on the dedicated
   * weather/market routes and legacy-path results.
   */
  queriesIssued?: readonly OriginResearchGroundingIssuedQuery[];
  /**
   * Domains of the adopted sources whose body text the extract
   * stage actually fetched (round-3 measure D,
   * ANSWER_STATISTICS_ROUND3_DIAGNOSIS_2026-11-26): the GDP
   * re-measurement failure could not be attributed between
   * "extract never targeted the summary page" and "it targeted it
   * but the returned text held no value sentence" because the
   * extract's reach was recorded nowhere the response carries.
   * Domains only — the same discipline as every tally above; the
   * adopted sources themselves (with their URLs) ride the result
   * as always. Absent when no adopted source was extracted.
   */
  extractedDomains?: readonly string[];
}

export interface OriginResearchResult {
  ok: boolean;
  /**
   * DR-P08 observability: the entity-attribute primary-source
   * expansion outcome, present when the question was an
   * entity-attribute question served by the Wikipedia rung. Codes
   * and counts only.
   */
  entityPrimaryExpansion?: OriginEntityPrimaryExpansionOutcome;
  sources: OriginResearchSource[];
  /**
   * Recovery build Stage 1, PR-4: candidates the search layer's
   * freshness gate dropped (at most five, present only on a
   * "no-fresh-sources" grounding failure). Kept strictly apart from
   * `sources` — the citable set — because these failed the gate;
   * the only reader is the template direct-answer fallback, which
   * re-judges their values under its own confirmation rules
   * (independent-domain vote + 365-day publication window).
   */
  droppedSources?: OriginResearchSource[];
  failure?: OriginResearchFailure;
  fallback?: OriginResearchFailure;
  searchProvider?: ResearchProviderName;
  /** Present when the result came from the search-grounding pipeline. */
  grounding?: OriginResearchGroundingMetadata;
  /** Present when search grounding ran but its verification gate failed. */
  groundingFailure?: "no-sources" | "no-fresh-sources" | "provider-error" | "monthly-cap-reached";
  /**
   * Comparison main route data (register §100 follow-up): the
   * entities the deterministic comparison table is built for and
   * the source URLs dedicated to each entity by the per-company
   * route. Present only when that route ran.
   */
  comparison?: {
    requestedCount: number;
    entities: {
      name: string;
      key: string;
      /** Service / brand aliases (registry-fixed companies). */
      aliases?: readonly string[];
      /** Aliases another real company also uses. */
      contestedAliases?: readonly string[];
      /** Official domains (registry-fixed companies). */
      officialDomains?: readonly string[];
    }[];
    entitySourceUrls: Record<string, string[]>;
    /**
     * Entity key → (dedicated source URL → classification
     * origin), fourth design 2026-12-08: why each dedicated
     * source was attributed to the entity. The chat layer maps
     * the URLs to source ids for the table's binding judgment.
     */
    entityDedicatedOrigins?: Record<string, Record<string, OriginComparisonClassificationOrigin>>;
    /** The genre the route determined ("" when none). */
    genre?: string;
    /** Companies the user named (fifth design 2026-12-08). */
    namedCount?: number;
    /** Price-fallback outcome per entity key (fifth design). */
    priceFallbackOutcomes?: Record<string, "found" | "no-evidence" | "budget">;
    /** Feature-fallback outcome per entity key (fifth design). */
    featureFallbackOutcomes?: Record<string, "found" | "no-evidence" | "budget">;
  };
}

type WikipediaSearchResponse = {
  pages?: Array<{ key?: string; title?: string; excerpt?: string; description?: string }>;
};

type WikipediaPageResponse = {
  html_url?: string;
  latest?: { timestamp?: string };
};

type ResearchIntent = {
  officialRequested: boolean;
  requiredHostSuffixes: string[];
  searchQuery: string;
  terms: string[];
  /**
   * Script-boundary parts added by decomposition (DR-P83): they
   * count toward the core two-match rule but are too generic to
   * serve as the aspect anchor's subject on their own.
   */
  decomposedParts: ReadonlySet<string>;
  /**
   * The FIRST boundary segment of each decomposed fused term
   * (福利厚生サービス主要 → 福利厚生). The head segment carries the
   * term's subject identity — the field or entity the run names —
   * while the later segments （サービス・主要) are generic
   * modifiers. A head match is therefore subject evidence in a
   * way a trailing part is not (DR-P83 F1/F2).
   */
  decomposedHeadParts: ReadonlySet<string>;
  /** The question names an aspect (料金・特徴・比較…): the web ladder merges all rungs before screening (DR-P83 F3). */
  aspectRequested: boolean;
  /** The question asks for a comparison (比較・違い): needs two domains and aspect coverage in the kept set (DR-P83 F3/F4). */
  comparisonRequested: boolean;
  multiSourceRequested: boolean;
  freshnessRequested: boolean;
  minimumDistinctDomains: number;
};

const WIKI_ORIGINS = {
  ja: "https://ja.wikipedia.org",
  en: "https://en.wikipedia.org",
} as const;

const SEARCH_ORIGINS = {
  duckduckgoHtml: "https://html.duckduckgo.com/html/",
  duckduckgoLite: "https://lite.duckduckgo.com/lite/",
  bingRss: "https://www.bing.com/search",
} as const;

/**
 * DR-P83 G4 (register §100, production re-diagnosis 2026-12-06):
 * DuckDuckGo serves its HTTP 202 anomaly page to the MissionEngine
 * bot User-Agent from datacenter egress (verified 3/3 for both DDG
 * endpoints with the bot UA; with a browser UA the lite endpoint
 * returns 200 with results 3/3, while the html endpoint stays 202
 * regardless of UA). The public search endpoints are therefore
 * fetched with a browser User-Agent, scoped to the two DuckDuckGo
 * requests in searchWeb only — every other secureFetch caller
 * (Bing, Wikipedia, page fetches, agent tools) keeps the bot
 * identity. This is a plain GET of public search results, not an
 * account or a login; the client identifies as a browser because
 * that is what a search client is.
 */
const LEGACY_SEARCH_BROWSER_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

const OFFICIAL_SOURCE_RULES: readonly {
  pattern: RegExp;
  hostSuffixes: readonly string[];
}[] = [
  { pattern: /(?:google.{0,18}(?:公式.{0,8})?(?:ヘルプ|サポート)|(?:official|google).{0,18}(?:help|support).{0,12}google)/i, hostSuffixes: ["support.google.com"] },
  { pattern: /(?:google.{0,12}公式|公式.{0,12}google|official.{0,12}google)/i, hostSuffixes: ["google.com"] },
  { pattern: /(?:openai.{0,12}公式|公式.{0,12}openai|official.{0,12}openai)/i, hostSuffixes: ["openai.com"] },
  { pattern: /(?:microsoft.{0,12}公式|公式.{0,12}microsoft|official.{0,12}microsoft)/i, hostSuffixes: ["microsoft.com"] },
  { pattern: /(?:apple.{0,12}公式|公式.{0,12}apple|official.{0,12}apple)/i, hostSuffixes: ["apple.com"] },
  { pattern: /(?:github.{0,12}公式|公式.{0,12}github|official.{0,12}github)/i, hostSuffixes: ["github.com"] },
  { pattern: /(?:vercel.{0,12}公式|公式.{0,12}vercel|official.{0,12}vercel)/i, hostSuffixes: ["vercel.com"] },
  { pattern: /(?:supabase.{0,12}公式|公式.{0,12}supabase|official.{0,12}supabase)/i, hostSuffixes: ["supabase.com"] },
  { pattern: /(?:anthropic.{0,12}公式|公式.{0,12}anthropic|official.{0,12}anthropic)/i, hostSuffixes: ["anthropic.com"] },
];

const GENERIC_LATIN_TERMS = new Set([
  "the", "and", "for", "from", "with", "about", "please", "explain", "summary", "summarize",
  "research", "source", "sources", "official", "help", "support", "latest", "recent", "current",
  "information", "news", "updates", "short", "brief", "using", "based", "method", "how", "news",
]);

const GENERIC_JAPANESE_TERMS = new Set([
  "公式", "ヘルプ", "サポート", "出典", "情報", "公開情報", "最新", "現在", "説明", "方法", "確認",
  "調査", "要約", "短く", "簡単", "詳しく", "最新情報", "複数", "ソース", "複数ソース",
]);

const RESEARCH_TERM_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "エージェント": ["agent", "agents", "agentic"],
  "人工知能": ["artificial intelligence", "ai"],
});

function searchTermFor(term: string): string {
  return RESEARCH_TERM_ALIASES[term]?.[0] ?? term;
}

function termMatchesResearchHaystack(term: string, haystack: string, compactLatinHaystack: string): boolean {
  const candidates = [term, ...(RESEARCH_TERM_ALIASES[term] ?? [])];
  return candidates.some((candidate) => {
    const normalized = candidate.normalize("NFKC").toLowerCase();
    if (haystack.includes(normalized)) return true;
    return /^[a-z0-9]{2,8}$/.test(normalized) && compactLatinHaystack.includes(normalized);
  });
}

function languageForQuery(query: string): keyof typeof WIKI_ORIGINS {
  return /[ぁ-んァ-ヶ一-龠]/.test(query) ? "ja" : "en";
}

function cleanExcerpt(value: unknown): string {
  if (typeof value !== "string") return "";
  return decodeHtml(value).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 900);
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x2F;|&#47;/g, "/")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(Number(code)));
}

function safeResultUrl(rawHref: string): string | null {
  const decoded = decodeHtml(rawHref).trim();
  try {
    const parsed = new URL(decoded, SEARCH_ORIGINS.duckduckgoHtml);
    if (parsed.hostname === "duckduckgo.com" && parsed.pathname === "/l/") {
      const target = parsed.searchParams.get("uddg");
      // 展開先も共通のSSRF判定を通す（旧実装はhttps判定のみで
      // 資格情報・IPリテラルが素通りしていた。2026-12-24是正）。
      if (target && isSafeHttpsUrl(target)) return new URL(target).toString();
      return null;
    }
    const hostname = parsed.hostname.toLowerCase();
    const isDuckDuckGo = hostname === "duckduckgo.com" || hostname.endsWith(".duckduckgo.com");
    if (!isDuckDuckGo && isSafeHttpsUrl(parsed.toString())) return parsed.toString();
  } catch {
    return null;
  }
  return null;
}

function freshnessOf(revisionTimestamp: string | undefined, retrievedAt: string): OriginResearchSource["freshness"] {
  if (!revisionTimestamp) return "unknown";
  const revisionTime = Date.parse(revisionTimestamp);
  const retrievalTime = Date.parse(retrievedAt);
  if (!Number.isFinite(revisionTime) || !Number.isFinite(retrievalTime) || revisionTime > retrievalTime) return "unknown";
  return retrievalTime - revisionTime <= 30 * 24 * 60 * 60 * 1000 ? "recent" : "older";
}

function classifyFailure(error: unknown): OriginResearchFailureCode {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("timed out") || message.includes("timeout")) return "UPSTREAM_TIMEOUT";
  if (message.includes("dns lookup") || message.includes("dns resolution")) return "DNS_FAILURE";
  if (message.includes("http status")) return "UPSTREAM_HTTP_ERROR";
  if (message.includes("redirects are prohibited") || message.includes("payload size exceeds")) return "RESPONSE_REJECTED";
  if (error instanceof SyntaxError) return "INVALID_RESPONSE";
  return "NETWORK_FAILURE";
}

/**
 * The HTTP status inside a secureFetch rejection, for server-side
 * logs only (DR-P83 §100 re-diagnosis, 2026-12-06). classifyFailure
 * deliberately keeps the status out of the result object — callers
 * and users see codes, never provider details — but without the
 * status the production logs could not distinguish a Wikipedia
 * 429 (shared-egress rate limit) from a 403 (access policy), and
 * the two need different remedies.
 */
function httpStatusOf(error: unknown): number | null {
  const message = error instanceof Error ? error.message : "";
  const match = /http status (\d{3})/i.exec(message);
  return match ? Number(match[1]) : null;
}

function htmlAttribute(attributes: string, name: string): string | null {
  const escapedName = name.replace(/[^a-z0-9_-]/gi, "");
  if (!escapedName) return null;
  return attributes.match(new RegExp(`\\b${escapedName}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1] ?? null;
}

function parseDuckDuckGoResults(html: string, retrievedAt: string, limit = 6): OriginResearchSource[] {
  const sources: OriginResearchSource[] = [];
  const resultPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = resultPattern.exec(html)) && sources.length < limit) {
    const attributes = match[1] ?? "";
    const className = htmlAttribute(attributes, "class") ?? "";
    if (!/(?:^|\s)(?:result__a|result-link)(?:\s|$)/i.test(className)) continue;
    const rawHref = htmlAttribute(attributes, "href");
    if (!rawHref) continue;
    const url = safeResultUrl(rawHref);
    const title = cleanExcerpt(match[2]);
    if (!url || !title) continue;
    const start = match.index + match[0].length;
    const tail = html.slice(start, start + 6000);
    const snippetMatch = tail.match(/class=["'][^"']*(?:result__snippet|result-snippet)[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i);
    const excerpt = cleanExcerpt(snippetMatch?.[1] ?? "");
    if (!excerpt) continue;
    const domain = new URL(url).hostname.replace(/^www\./i, "");
    if (sources.some((source) => source.url === url)) continue;
    sources.push({ title, url, excerpt, sourceType: "web-search", domain, rank: sources.length + 1, evidenceLevel: "snippet", retrievedAt, freshness: "unknown" });
  }
  return sources;
}

function safeHttpsResultUrl(rawHref: string): string | null {
  const decoded = decodeHtml(rawHref).replace(/^<!\[CDATA\[|\]\]>$/g, "").trim();
  // 共通のSSRF判定へ1本化（旧実装はIPリテラル・sub.localhost・
  // localhost. が素通りしていた。2026-12-24是正）。
  if (!isSafeHttpsUrl(decoded)) return null;
  try {
    return new URL(decoded).toString();
  } catch {
    return null;
  }
}

function xmlItemValue(item: string, tag: string): string {
  const safeTag = tag.replace(/[^a-z0-9_-]/gi, "");
  if (!safeTag) return "";
  const value = item.match(new RegExp(`<${safeTag}>([\\s\\S]*?)<\\/${safeTag}>`, "i"))?.[1] ?? "";
  return value.replace(/^<!\[CDATA\[|\]\]>$/g, "");
}

function parseBingRssResults(xml: string, retrievedAt: string, limit = 8): OriginResearchSource[] {
  const sources: OriginResearchSource[] = [];
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    if (sources.length >= limit) break;
    const item = match[1] ?? "";
    const title = cleanExcerpt(xmlItemValue(item, "title"));
    const excerpt = cleanExcerpt(xmlItemValue(item, "description"));
    const url = safeHttpsResultUrl(xmlItemValue(item, "link"));
    if (!title || !excerpt || !url) continue;
    const domain = new URL(url).hostname.replace(/^www\./i, "");
    if (domain === "bing.com" || domain.endsWith(".bing.com") || sources.some((source) => source.url === url)) continue;
    sources.push({
      title,
      url,
      excerpt,
      sourceType: "web-search",
      domain,
      rank: sources.length + 1,
      evidenceLevel: "snippet",
      retrievedAt,
      freshness: "unknown",
    });
  }
  return sources;
}

function distinctDomainCount(sources: OriginResearchSource[]): number {
  return new Set(sources.map(sourceHost).filter(Boolean)).size;
}

function mergeSources(...groups: readonly OriginResearchSource[][]): OriginResearchSource[] {
  const seen = new Set<string>();
  const merged: OriginResearchSource[] = [];
  for (const source of groups.flat()) {
    const key = `${sourceHost(source)}|${source.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...source, rank: merged.length + 1 });
    if (merged.length >= 8) break;
  }
  return merged;
}

function hostMatchesSuffix(hostname: string, suffix: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  const normalizedSuffix = suffix.toLowerCase().replace(/^www\./, "");
  return host === normalizedSuffix || host.endsWith(`.${normalizedSuffix}`);
}

function sourceHost(source: OriginResearchSource): string {
  if (source.domain) return source.domain.toLowerCase().replace(/^www\./, "");
  try { return new URL(source.url).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}

function meaningfulQueryTerms(query: string): string[] {
  const normalized = query.normalize("NFKC").toLowerCase();
  const terms: string[] = [];
  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) {
    const value = match[0].replace(/^www\./, "");
    if (!GENERIC_LATIN_TERMS.has(value) && !terms.includes(value)) terms.push(value);
  }
  for (const match of normalized.matchAll(/[ァ-ヶー一-龠]{2,}/g)) {
    const value = match[0];
    if (!GENERIC_JAPANESE_TERMS.has(value) && !terms.includes(value)) terms.push(value);
  }
  return terms.slice(0, 18);
}

function explicitHttpsHosts(query: string): string[] {
  const hosts: string[] = [];
  for (const match of query.matchAll(/https:\/\/([A-Za-z0-9.-]+)/g)) {
    const host = match[1]?.toLowerCase().replace(/^www\./, "");
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

/**
 * DR-P83 (register §100): the legacy relevance screen's term-literal
 * two-match rule fails a whole class of questions whose intent
 * terms cannot co-occur in a source's title / lead excerpt even
 * when the source is exactly on topic (production c088945a:
 * completed searches ending as IRRELEVANT_RESULTS, reported to the
 * user as a provider error). The intent therefore gains, at
 * extraction time:
 *
 * - the superlative category noun (湖・川 — a single kanji never
 *   becomes a term on its own) and the natural superlative form
 *   (最も＋stem) for a fused 一番X run, which no article contains
 *   (articles write 「最も深い」);
 * - the script-boundary parts of a fused katakana+kanji run
 *   (サービス主要 → サービス・主要): the fused form appears in no
 *   source, while its parts are the words sources actually use.
 *
 * The additions only ever ADD matchable terms; which matches a
 * source needs is decided by sourceMatchesIntent below.
 */
function superlativeLegacyTerms(normalized: string, terms: readonly string[]): string[] {
  const extra: string[] = [];
  const category = originSuperlativeLooseCategory(normalized);
  if (category && !terms.includes(category)) extra.push(category);
  for (const term of terms) {
    const fused = /^一番([ァ-ヶー一-龠])$/.exec(term);
    if (fused) {
      const natural = `最も${fused[1]}`;
      if (!terms.includes(natural) && !extra.includes(natural)) extra.push(natural);
    }
  }
  return extra;
}

/** Katakana/kanji boundary parts of one extracted run, length ≥ 2. */
function decomposedTermParts(term: string): string[] {
  const parts = term.match(/[ァ-ヶー]+|[一-龠]+/g) ?? [];
  return parts.filter((part) => part.length >= 2 && part !== term && !GENERIC_JAPANESE_TERMS.has(part));
}

/**
 * DR-P83 G1/G2 (register §100, production re-diagnosis
 * 2026-12-06): the term list expanded for SEARCH QUERY
 * construction. A fused mixed-script run （福利厚生サービス主要）
 * is not a word, and from a non-Japanese egress the web engines'
 * segmentation of a query containing it collapses — Bing
 * answered the production-form query with unrelated English
 * pages (a university water-training site; a coral field guide),
 * so the web stage kept zero sources and the completed search
 * ended IRRELEVANT. The same words as separate parts return the
 * on-topic Japanese results. Query construction therefore emits
 * a decomposable term's PARTS in its place; the screen's term
 * set is untouched (the parts are already intent terms, and the
 * fused run remains available for substring matching). Pure
 * single-script terms — proper nouns included （夏目漱石・
 * 東京スカイツリー) — never decompose and pass through whole.
 */
function queryExpansionTerms(terms: readonly string[]): string[] {
  const expanded: string[] = [];
  for (const term of terms) {
    const parts = decomposedTermParts(term);
    const pieces = parts.length >= 2 ? parts : [term];
    for (const piece of pieces) {
      if (!expanded.includes(piece)) expanded.push(piece);
    }
  }
  return expanded;
}

function researchIntent(query: string): ResearchIntent {
  const normalized = query.normalize("NFKC").trim();
  const officialRequested = /(?:公式|official|一次情報|primary\s+source)/i.test(normalized);
  const rule = OFFICIAL_SOURCE_RULES.find((candidate) => candidate.pattern.test(normalized));
  const explicitHosts = officialRequested ? explicitHttpsHosts(normalized) : [];
  const requiredHostSuffixes = rule ? [...rule.hostSuffixes] : explicitHosts;
  const siteConstraint = requiredHostSuffixes[0] ? ` site:${requiredHostSuffixes[0]}` : "";
  const terms = meaningfulQueryTerms(normalized);
  terms.push(...superlativeLegacyTerms(normalized, terms));
  const decomposedParts = new Set<string>();
  const decomposedHeadParts = new Set<string>();
  for (const term of [...terms]) {
    const parts = decomposedTermParts(term);
    if (parts.length >= 2 && parts[0]) decomposedHeadParts.add(parts[0]);
    for (const part of parts) {
      if (!terms.includes(part)) {
        terms.push(part);
        decomposedParts.add(part);
      }
    }
  }
  const expandedQueryTerms = queryExpansionTerms(terms);
  const compactMixedQuery = expandedQueryTerms.length >= 2
    ? expandedQueryTerms.slice(0, 8).map(searchTermFor).join(" ")
    : normalized;
  const multiSourceRequested = /複数(?:の)?(?:ソース|出典)|複数[^\n]{0,12}(?:ソース|出典)|multiple\s+(?:independent\s+)?sources|compare\s+sources/i.test(normalized);
  const freshnessRequested = /(?:最新|直近|今日|今週|recent|latest|current|today|this\s+week)/i.test(normalized);
  const aspectRequested = terms.some((term) => LEGACY_COMPARISON_ASPECT_TERMS.has(term));
  const comparisonRequested = /比較|違い/.test(normalized);
  return {
    officialRequested,
    requiredHostSuffixes,
    searchQuery: `${compactMixedQuery}${siteConstraint}`.slice(0, 1400),
    terms,
    decomposedParts,
    decomposedHeadParts,
    aspectRequested,
    comparisonRequested,
    multiSourceRequested,
    freshnessRequested,
    minimumDistinctDomains: (multiSourceRequested || comparisonRequested) && requiredHostSuffixes.length === 0 ? 2 : 1,
  };
}

function alternateMultiSourceQuery(intent: ResearchIntent): string | null {
  if (
    !intent.multiSourceRequested
    || intent.requiredHostSuffixes.length > 0
    || intent.terms.length < 2
  ) return null;

  const normalizedTerms = queryExpansionTerms(intent.terms).slice(0, 6).map(searchTermFor);
  const phrase = normalizedTerms.join(" ").trim();
  if (!phrase) return null;

  const aliases = intent.terms
    .flatMap((term) => RESEARCH_TERM_ALIASES[term] ?? [])
    .map((term) => term.normalize("NFKC").toLowerCase())
    .filter((term) => term && !normalizedTerms.includes(term));
  const extras = [...new Set(aliases)].slice(0, 3);
  const freshness = intent.freshnessRequested ? " latest" : "";
  return [`"${phrase}"`, ...extras, freshness.trim()].filter(Boolean).join(" ").slice(0, 1400);
}

/**
 * Aspect vocabulary for the legacy relevance partition (DR-P83,
 * register §100): the established entity-attribute nouns plus the
 * comparison / price / feature words that name the ASPECT of a
 * question rather than its subject. Membership only ever moves a
 * term out of the subject requirement into the aspect anchor; it
 * never admits a source by itself.
 */
const LEGACY_ASPECT_TERMS: ReadonlySet<string> = new Set([
  ...ORIGIN_ENTITY_ATTRIBUTE_NOUNS,
  "料金", "価格", "費用", "相場", "特徴", "比較", "比較表", "違い",
]);

/**
 * The comparison / price / feature vocabulary alone (DR-P83 F3/F4
 * gate). The entity-attribute nouns （経歴・沿革・プロフィール…)
 * are aspects for the relevance PARTITION, but they must not
 * switch the web ladder into merged-rungs mode or arm the
 * comparison coverage rule: entity-attribute questions have their
 * own established ladder behaviour (DR-P08 family), and the
 * production failure F3/F4 address is the comparison shape.
 */
const LEGACY_COMPARISON_ASPECT_TERMS: ReadonlySet<string> = new Set([
  "料金", "価格", "費用", "相場", "特徴", "比較", "比較表", "違い",
]);

function sourceMatchesIntent(source: OriginResearchSource, intent: ResearchIntent): boolean {
  const host = sourceHost(source);
  if (intent.requiredHostSuffixes.length > 0
    && !intent.requiredHostSuffixes.some((suffix) => hostMatchesSuffix(host, suffix))) return false;

  const domainTokens = new Set(intent.requiredHostSuffixes.flatMap((suffix) => suffix.split(".").filter((part) => part.length >= 3)));
  const topicTerms = intent.terms.filter((term) => !domainTokens.has(term));
  if (topicTerms.length === 0) return intent.requiredHostSuffixes.length > 0 || intent.terms.length === 0;

  // Entity-attribute questions ("Xの経歴" / "X社の沿革"): the
  // attribute noun names the aspect asked about, not a topic that
  // must co-occur in a source's title or lead excerpt. A biography
  // article's lead almost never contains the word 経歴, so requiring
  // it judged the entity's own Wikipedia article irrelevant at every
  // rung of this ladder and the confirmed entity's biography ended
  // in a provider-error abstention (production, 2026-11-29). The
  // subject terms alone carry the relevance requirement; the
  // attribute noun stays required only when nothing else remains.
  // DR-P83 (register §100) widens the aspect set beyond the
  // attribute nouns to the comparison / price / feature vocabulary
  // (料金・特徴・比較…): in «福利厚生サービス主要3社の料金と特徴の
  // 比較表» those words are likewise the ASPECT asked about, and
  // requiring any two of the five intent terms to co-occur in a
  // lead excerpt dropped every candidate the searches returned.
  const subjectTerms = topicTerms.filter((term) => !LEGACY_ASPECT_TERMS.has(term));
  const aspectTerms = topicTerms.filter((term) => LEGACY_ASPECT_TERMS.has(term));
  const requiredTerms = subjectTerms.length > 0 ? subjectTerms : topicTerms;

  const haystack = `${source.title} ${source.excerpt} ${source.url} ${host}`.normalize("NFKC").toLowerCase();
  const compactLatinHaystack = haystack.replace(/[^a-z0-9]/g, "");

  // DR-P26 (DR-P08 family, 事象1): the entity's own article — the
  // source whose title IS the parsed subject — is relevant on the
  // subject term alone. The two-match rule below scales with the
  // question's verbosity, and instructional clauses (「重要な出来事を
  // 簡潔に」「出典が必要な部分は明記してください」) add non-topical
  // terms （重要/簡潔/部分/明記…) that the subject's article snippet
  // never contains: the raw-sentence search returned zero pages
  // for the long phrasing, the subject retry DID fetch the article,
  // and this screen then discarded it for matching only its own
  // name — a gate-confirmed biography abstained as provider-error
  // (production f13acc6c, reproduced by the coordinator with the
  // audit phrasing). The exact-title condition keeps the rescue
  // scoped to the entity's own article, the same identification
  // the selection-priority rule (measure 2) already trusts.
  const entity = entityAttributeSubject(intent);
  if (
    entity
    && normalizedSourceTitle(source.title) === entity.subject
    && termMatchesResearchHaystack(entity.subject, haystack, compactLatinHaystack)
  ) {
    return true;
  }

  const matchesTerm = (term: string) =>
    termMatchesResearchHaystack(term, haystack, compactLatinHaystack);
  const matchedSubjects = subjectTerms.filter(matchesTerm);
  // Subject evidence comes in three strengths. A matched ORIGINAL
  // term (the question's own words, fused runs included) is the
  // strongest. A matched HEAD part — the first boundary segment of
  // a fused run （福利厚生 of 福利厚生サービス主要) — names the
  // run's subject and counts as subject evidence too: for fused
  // questions the literal run appears in no source, so the head is
  // the only form in which the subject itself can ever match. The
  // remaining parts （サービス・主要) are generic modifiers: they
  // may support a match, they may not constitute one.
  const matchedOriginalSubjects = matchedSubjects.filter(
    (term) => !intent.decomposedParts.has(term),
  );
  const matchedHeadParts = matchedSubjects.filter(
    (term) => intent.decomposedHeadParts.has(term),
  ).length;
  const hasSubjectEvidence = matchedOriginalSubjects.length >= 1 || matchedHeadParts >= 1;
  const matchedAspects = aspectTerms.filter(matchesTerm);

  // DR-P83 F2 (register §100, production re-diagnosis): a source
  // whose TITLE matches no intent term at all faces a higher bar —
  // real subject evidence (an original term, or the head part with
  // at least three subject matches in total; two original terms
  // also clear it) plus one aspect match. The production failure
  // was a railway company's article (title 「名古屋鉄道」, no
  // intent term) kept on excerpt co-occurrence alone, while every
  // comparison-carrying page has the field's words in its title.
  // The entity's own article is unaffected: its title IS a subject
  // term (and the exact-title rescue above runs first anyway).
  if (subjectTerms.length > 0) {
    const titleHaystack = source.title.normalize("NFKC").toLowerCase();
    const titleCompactLatin = titleHaystack.replace(/[^a-z0-9]/g, "");
    const titleMatchesAny = topicTerms.some((term) =>
      termMatchesResearchHaystack(term, titleHaystack, titleCompactLatin)
    );
    if (!titleMatchesAny) {
      return (matchedOriginalSubjects.length >= 2
        || (hasSubjectEvidence && matchedSubjects.length >= 3))
        && matchedAspects.length >= 1;
    }
  }

  const matched = requiredTerms.filter(matchesTerm).length;
  const requiredMatches = Math.min(2, requiredTerms.length);
  if (matched >= requiredMatches) {
    // DR-P83 F1 (register §100): the two matches must include real
    // subject evidence — an original term or a head part.
    // Trailing parts alone (サービス＋主要 in a railway article's
    // excerpt) satisfied the two-match rule in production and
    // kept an unrelated article as the only source.
    if (subjectTerms.length === 0 || hasSubjectEvidence) return true;
  }
  // DR-P83 (register §100): the aspect-anchor form of the same
  // rule — one SUBJECT match plus one ASPECT match is also
  // relevance: the source is about the asked topic and mentions
  // the asked aspect, but its lead does not repeat two subject
  // words (a vendor-comparison page for the welfare question
  // matches 福利厚生 and 料金, while its second subject word is a
  // fused run no page contains). The anchor must be subject
  // evidence — an original term or a head part; a trailing part
  // (サービス・主要) is too generic to anchor on its own — so a
  // page that merely shares an aspect word (another field's
  // 料金表) still fails, exactly as before.
  if (subjectTerms.length === 0 || aspectTerms.length === 0) return false;
  return hasSubjectEvidence && matchedAspects.length >= 1;
}

function sourceAuthorityFor(source: OriginResearchSource, intent: ResearchIntent): NonNullable<OriginResearchSource["sourceAuthority"]> {
  if (
    intent.officialRequested
    && intent.requiredHostSuffixes.length > 0
    && intent.requiredHostSuffixes.some((suffix) => hostMatchesSuffix(sourceHost(source), suffix))
  ) return "official-domain-match";
  if (source.sourceType === "encyclopedia") return "secondary-reference";
  return "unclassified";
}

/**
 * DR-P08 (defect register §7, measure 2 — selection priority): for an
 * entity-attribute question ("Xの経歴" / "X社の沿革"), the subject and
 * its attribute noun in the intent's terms. Returns null for every
 * other question shape, so all rules keyed on this stay scoped to the
 * entity-attribute class that produced the production failures.
 */
function entityAttributeSubject(intent: ResearchIntent): { subject: string; attributes: string[] } | null {
  const domainTokens = new Set(intent.requiredHostSuffixes.flatMap((suffix) => suffix.split(".").filter((part) => part.length >= 3)));
  const topicTerms = intent.terms.filter((term) => !domainTokens.has(term));
  const attributes = topicTerms.filter((term) => ORIGIN_ENTITY_ATTRIBUTE_NOUNS.has(term));
  const subjects = topicTerms.filter((term) => !ORIGIN_ENTITY_ATTRIBUTE_NOUNS.has(term));
  if (attributes.length === 0 || subjects.length === 0) return null;
  return { subject: subjects[0]!, attributes };
}

/** Title comparison form: NFKC, case-folded, with the " - Wikipedia" suffix search engines append removed. */
function normalizedSourceTitle(title: string): string {
  return title.normalize("NFKC").trim().toLowerCase().replace(/\s+-\s+wikipedia$/, "").trim();
}

function filterRelevantSources(sources: OriginResearchSource[], intent: ResearchIntent): OriginResearchSource[] {
  const matched = sources
    .filter((source) => sourceMatchesIntent(source, intent))
    .map((source) => ({ ...source, sourceAuthority: sourceAuthorityFor(source, intent) }));
  // DR-P08 measure 2: the relevance screen above admits anything whose
  // title/lead merely CONTAINS the subject term, so for
  // 「夏目漱石の経歴」 the drama article 「夏目漱石の妻」 was adopted
  // as S2 next to the subject's own article (production 2fbb00d7).
  // When a source whose title IS the subject exists, it is the
  // subject's own article: keep only exact-title sources (the first
  // one becomes S1 after merging) and drop the "subject + another
  // concept" titles. With no exact-title source, behaviour is exactly
  // as before — the #1589/#1601 fixes that stopped the subject's own
  // article from being dropped are untouched.
  const entity = entityAttributeSubject(intent);
  if (!entity) return matched;
  const exact = matched.filter((source) => normalizedSourceTitle(source.title) === entity.subject);
  return exact.length > 0 ? exact : matched;
}

async function searchWeb(intent: ResearchIntent, retrievedAt: string): Promise<OriginResearchResult> {
  const locale = languageForQuery(intent.searchQuery) === "ja" ? "jp-jp" : "us-en";
  const query = encodeURIComponent(intent.searchQuery);
  const duckEndpoints = [
    `${SEARCH_ORIGINS.duckduckgoHtml}?q=${query}&kl=${locale}&num=6`,
    `${SEARCH_ORIGINS.duckduckgoLite}?q=${query}&kl=${locale}`,
  ];
  let firstTransportFailure: OriginResearchFailureCode | null = null;
  let receivedSearchResponse = false;
  let sources: OriginResearchSource[] = [];
  let provider: "DuckDuckGo" | "Bing" = "DuckDuckGo";
  // DR-P83 F3 (register §100): for aspect / comparison shapes the
  // ladder must not settle on the first rung. In production a
  // single borderline DuckDuckGo hit (a company article) closed
  // the search before Bing — the rung that actually returns
  // comparison-carrying pages — was ever asked. Aspect shapes
  // therefore merge every rung's results and screen the union;
  // every other shape keeps the first-hit ladder exactly as
  // before. The extra fetches are single bounded requests inside
  // the caller's research deadline, and failures stay fail-closed.
  const mergeAllRungs = intent.aspectRequested;

  for (const endpoint of duckEndpoints) {
    try {
      // DR-P83 G4: the DuckDuckGo endpoints need the browser
      // User-Agent (see LEGACY_SEARCH_BROWSER_USER_AGENT).
      const html = await secureFetch(endpoint, { userAgent: LEGACY_SEARCH_BROWSER_USER_AGENT });
      receivedSearchResponse = true;
      const parsed = filterRelevantSources(parseDuckDuckGoResults(html, retrievedAt, 6), intent);
      sources = mergeSources(sources, parsed);
      if (!mergeAllRungs && distinctDomainCount(sources) >= intent.minimumDistinctDomains) {
        return { ok: true, sources, searchProvider: "DuckDuckGo" };
      }
    } catch (error) {
      firstTransportFailure ??= classifyFailure(error);
    }
  }

  try {
    const rss = await secureFetch(`${SEARCH_ORIGINS.bingRss}?format=rss&count=8&q=${query}`);
    receivedSearchResponse = true;
    provider = "Bing";
    const parsed = filterRelevantSources(parseBingRssResults(rss, retrievedAt, 8), intent);
    sources = mergeSources(sources, parsed);
    if (distinctDomainCount(sources) >= intent.minimumDistinctDomains) {
      return { ok: true, sources, searchProvider: "Bing" };
    }

    const alternateQuery = alternateMultiSourceQuery(intent);
    if (alternateQuery && alternateQuery !== intent.searchQuery) {
      const focusedRss = await secureFetch(
        `${SEARCH_ORIGINS.bingRss}?format=rss&count=8&q=${encodeURIComponent(alternateQuery)}`,
      );
      receivedSearchResponse = true;
      const focused = filterRelevantSources(parseBingRssResults(focusedRss, retrievedAt, 8), intent);
      sources = mergeSources(sources, focused);
      if (distinctDomainCount(sources) >= intent.minimumDistinctDomains) {
        return { ok: true, sources, searchProvider: "Bing" };
      }
    }
  } catch (error) {
    firstTransportFailure ??= classifyFailure(error);
  }

  return {
    ok: false,
    sources,
    failure: {
      stage: "web-search",
      code: sources.length > 0 && distinctDomainCount(sources) < intent.minimumDistinctDomains
        ? "SOURCE_CONSTRAINT_UNMET"
        : receivedSearchResponse
          ? (intent.requiredHostSuffixes.length > 0 ? "SOURCE_CONSTRAINT_UNMET" : "IRRELEVANT_RESULTS")
          : (firstTransportFailure ?? "NO_RESULTS"),
    },
    searchProvider: provider,
  };
}

/**
 * DR-P26 continuation (2026-12-02): the plain-text extract for a
 * Wikipedia article page, or null when unavailable. The generic
 * HTML scrape below takes the first ~900 chars of the page's
 * <main> element — on Wikipedia that region is the titlebar and
 * the interlanguage-links block ("N 個の言語版" + the language
 * list + "リンクを編集"), followed by raw infobox template data;
 * the article lead sits tens of thousands of characters later
 * (reproduced on the live 夏目漱石 article: lead at ~40,818 of the
 * cleaned text). A page-verified excerpt built from that scrape
 * therefore contains only page chrome, and the synthesis —
 * correctly reading what it was given — abstains (production
 * 5ea9b6b7, DR-P08's question via the web-search path). The
 * extracts API is the same source the entity-attribute expansion
 * already trusts; its text starts with the lead.
 */
async function wikipediaExtractExcerpt(url: URL): Promise<string | null> {
  if (!/(^|\.)wikipedia\.org$/i.test(url.hostname) || !url.pathname.startsWith("/wiki/")) return null;
  const title = decodeURIComponent(url.pathname.slice("/wiki/".length));
  if (!title) return null;
  try {
    const apiUrl = `${url.origin}/w/api.php?action=query&prop=extracts&explaintext=1&format=json&formatversion=2&titles=${encodeURIComponent(title)}`;
    const payload = JSON.parse(await secureFetch(apiUrl)) as WikipediaExtractResponse;
    const extract = payload.query?.pages?.[0]?.extract;
    if (!extract) return null;
    // Lead only: this function's excerpt is snippet-grade (the
    // page-verified head of the page). Composing lead + attribute
    // section is the entity expansion's job; taking the raw head
    // here would leak un-composed section text (heading markers,
    // peer sections) into the packet and defeat the expansion's
    // no-gain guard.
    const lead = extract.split(/^={2,}\s*.+?\s*={2,}\s*$/m)[0] ?? "";
    const text = cleanExcerpt(lead);
    return text.length >= 80 ? text : null;
  } catch {
    return null;
  }
}

export async function retrieveResearchPages(sources: OriginResearchSource[]): Promise<OriginResearchSource[]> {
  return Promise.all(sources.map(async (source, index) => {
    if (index >= 4) return { ...source, evidenceLevel: "snippet" as const };
    try {
      const url = new URL(source.url);
      if (url.protocol !== "https:" || url.username || url.password) return { ...source, evidenceLevel: "snippet" as const };
      const wikiText = await wikipediaExtractExcerpt(url);
      if (wikiText) return { ...source, excerpt: wikiText, evidenceLevel: "page-verified" as const };
      const html = await secureFetch(url.href);
      const article = html.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/i)?.[2];
      if (!article) return { ...source, evidenceLevel: "snippet" as const };
      const text = cleanExcerpt(article.replace(/<(script|style|nav|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " "));
      if (text.length < 80) return { ...source, evidenceLevel: "snippet" as const };
      return { ...source, excerpt: text, evidenceLevel: "page-verified" as const };
    } catch {
      return { ...source, evidenceLevel: "snippet" as const };
    }
  }));
}

/**
 * DR-P08 (defect register §7, measure 1 — thicker evidence for the
 * primary source): total bound for the expanded primary excerpt. The
 * synthesis packet still compacts each source coverage-first into its
 * own cap, and the synthesis validator judges numbers against the
 * full source excerpt — so widening THIS excerpt is what lets a
 * biography's chronology (years that sit far past the lead) be both
 * seen by the synthesis and accepted by the validator. The
 * validator's rules are unchanged.
 */
/**
 * Sized from the real 夏目漱石 article (2026-11-30): in extract
 * coordinates the chronology's key years sit at 1900→4,552,
 * 1903→5,531, 1905→6,388, 1907→6,959, 1909→7,511 — a 6,000-char
 * composed excerpt cut off just before 『吾輩は猫である』(1905) and
 * the 朝日新聞社入社 (1907). 8,000 covers the biography section
 * through the late-works period; the synthesis packet still selects
 * its own coverage-first 600 chars per source from this pool.
 */
const ENTITY_PRIMARY_EXCERPT_MAX_CHARS = 8000;
/** The lead portion kept ahead of the attribute section. */
const ENTITY_PRIMARY_LEAD_CHARS = 900;
/** Section headings that carry a biography's chronology when the asked attribute is a life-history noun. */
const ENTITY_SECTION_SYNONYMS = ["生涯", "経歴", "来歴", "略歴", "生い立ち"] as const;

/**
 * Compose the expanded excerpt from a Wikipedia plain-text extract:
 * the lead (before the first section heading), then the section whose
 * heading matches the asked attribute (or a life-history synonym).
 * Returns null when the extract has no usable section structure, so
 * the caller keeps the existing excerpt.
 *
 * The section's body runs until the next heading of the SAME OR
 * HIGHER level, so subsections are included. This is load-bearing
 * for real Japanese biography articles (verified against the live
 * 夏目漱石 article, 2026-11-30): the chronology sits in level-3
 * subsections (生い立ち / イギリス留学 / 朝日新聞社に入社 …) under a
 * level-2 生涯 heading whose own direct body is a few bytes — taking
 * only the text before the next heading of any level yields an empty
 * body and the expansion silently never fired in production
 * (d43273a1 still landed sources-only).
 */
export function composeEntityAttributeExcerpt(extract: string, attributes: readonly string[]): string | null {
  const text = extract.replace(/\r/g, "").trim();
  if (!text) return null;
  const headingPattern = /^={2,}\s*(.+?)\s*={2,}\s*$/gm;
  const headings: Array<{ title: string; level: number; start: number; bodyStart: number }> = [];
  for (const match of text.matchAll(headingPattern)) {
    const marker = match[0].match(/^=+/);
    headings.push({ title: match[1]!, level: marker ? marker[0].length : 2, start: match.index, bodyStart: match.index + match[0].length });
  }
  if (headings.length === 0) return null;
  const lead = text.slice(0, headings[0]!.start).trim().slice(0, ENTITY_PRIMARY_LEAD_CHARS);
  const wanted = [...attributes, ...ENTITY_SECTION_SYNONYMS];
  const sectionIndex = headings.findIndex((heading) => wanted.some((term) => heading.title.includes(term)));
  if (sectionIndex < 0) return null;
  const section = headings[sectionIndex]!;
  const nextPeer = headings.find((heading, index) => index > sectionIndex && heading.level <= section.level);
  const bodyEnd = nextPeer?.start ?? text.length;
  const body = text.slice(section.bodyStart, bodyEnd).replace(/^={2,}.*={2,}$/gm, " ").replace(/\s+/g, " ").trim();
  if (!body) return null;
  const composed = [lead, body].filter(Boolean).join("\n").slice(0, ENTITY_PRIMARY_EXCERPT_MAX_CHARS);
  return composed.length > 0 ? composed : null;
}

/**
 * DR-P08 observability (2026-11-30): why the primary-source
 * expansion did or did not happen, as codes and counts only. The
 * production re-check on d43273a1 still landed sources-only and the
 * three candidate causes (expansion never fired / generation failed
 * / validation still rejected) were indistinguishable from outside;
 * this outcome, the synthesis status/failure code the chat router
 * already records, and the per-source excerpt lengths in the
 * router's landing log separate them.
 */
export interface OriginEntityPrimaryExpansionOutcome {
  status: "expanded" | "no-exact-source" | "extract-unavailable" | "no-matching-section" | "no-gain";
  excerptCharsBefore: number;
  excerptCharsAfter: number;
}

type WikipediaExtractResponse = {
  query?: { pages?: Array<{ extract?: string }> };
};

/**
 * For an entity-attribute question, expand the exact-title
 * encyclopedia source's excerpt with the article's own attribute
 * section (fetched as a plain-text extract). Any failure — no exact
 * source, no extract, no matching section, a section that adds
 * nothing — leaves the sources untouched: this widens evidence, it
 * never narrows or replaces it on a guess.
 */
async function expandEntityAttributePrimarySource(
  sources: OriginResearchSource[],
  intent: ResearchIntent,
  origin: string,
): Promise<{ sources: OriginResearchSource[]; outcome: OriginEntityPrimaryExpansionOutcome | null }> {
  const entity = entityAttributeSubject(intent);
  if (!entity) return { sources, outcome: null };
  // DR-P26 continuation (2026-12-02): the subject's own article is
  // the primary source whichever ladder found it. On the
  // web-search path the same page arrives typed "web-search"
  // (Bing/DuckDuckGo), not "encyclopedia" — host + exact title
  // establish the same identity the type did on the fallback path.
  const index = sources.findIndex(
    (source) =>
      (source.sourceType === "encyclopedia" || /(^|\.)wikipedia\.org$/i.test(sourceHost(source))) &&
      normalizedSourceTitle(source.title) === entity.subject,
  );
  if (index < 0) return { sources, outcome: { status: "no-exact-source", excerptCharsBefore: 0, excerptCharsAfter: 0 } };
  const source = sources[index]!;
  const before = source.excerpt.length;
  try {
    const apiUrl = `${origin}/w/api.php?action=query&prop=extracts&explaintext=1&format=json&formatversion=2&titles=${encodeURIComponent(source.title)}`;
    const payload = JSON.parse(await secureFetch(apiUrl)) as WikipediaExtractResponse;
    const extract = payload.query?.pages?.[0]?.extract;
    if (!extract) return { sources, outcome: { status: "extract-unavailable", excerptCharsBefore: before, excerptCharsAfter: before } };
    const expanded = composeEntityAttributeExcerpt(extract, entity.attributes);
    if (!expanded) return { sources, outcome: { status: "no-matching-section", excerptCharsBefore: before, excerptCharsAfter: before } };
    if (expanded.length <= before) return { sources, outcome: { status: "no-gain", excerptCharsBefore: before, excerptCharsAfter: before } };
    const next = [...sources];
    next[index] = { ...source, excerpt: expanded, evidenceLevel: "page-verified" as const };
    return { sources: next, outcome: { status: "expanded", excerptCharsBefore: before, excerptCharsAfter: expanded.length } };
  } catch {
    return { sources, outcome: { status: "extract-unavailable", excerptCharsBefore: before, excerptCharsAfter: before } };
  }
}

/**
 * DR-P83 F4 (register §100): for a comparison question, a kept set
 * in which NO source mentions any aspect term (料金・特徴・比較…)
 * cannot answer the question — it is the production failure shape
 * (one unrelated company article, "grounded"). Such a set is not
 * evidence; the search is treated as having found nothing
 * relevant instead.
 */
function keptSetHasAspectCoverage(sources: readonly OriginResearchSource[], intent: ResearchIntent): boolean {
  const aspectTerms = intent.terms.filter((term) => LEGACY_ASPECT_TERMS.has(term));
  if (aspectTerms.length === 0) return true;
  return sources.some((source) => {
    const haystack = `${source.title} ${source.excerpt}`.normalize("NFKC").toLowerCase();
    const compactLatinHaystack = haystack.replace(/[^a-z0-9]/g, "");
    return aspectTerms.some((term) => termMatchesResearchHaystack(term, haystack, compactLatinHaystack));
  });
}

export async function researchCurrentInformation(query: string, now = new Date()): Promise<OriginResearchResult> {
  const retrievedAt = now.toISOString();
  const intent = researchIntent(query);

  if (intent.officialRequested && intent.requiredHostSuffixes.length === 0) {
    return {
      ok: false,
      sources: [],
      failure: { stage: "web-search", code: "SOURCE_CONSTRAINT_UNMET" },
      searchProvider: "DuckDuckGo",
    };
  }

  const webResult = await searchWeb(intent, retrievedAt);
  // DR-P83 F4: a comparison question whose web set carries no
  // aspect coverage is not a usable result, and its sources do
  // not join the combined pool either (they are the junk this
  // rule exists to keep out).
  const webSourcesUsable = !intent.comparisonRequested
    || webResult.sources.length === 0
    || keptSetHasAspectCoverage(webResult.sources, intent);
  if (webResult.ok && webSourcesUsable) {
    // DR-P26 continuation (2026-12-02): the entity-attribute
    // expansion used to run only on the Wikipedia fallback path,
    // so a subject whose article the web search found first never
    // got the thick primary excerpt the DR-P08 design requires —
    // it kept the thin (and, for Wikipedia, chrome-headed) scraped
    // excerpt and the synthesis abstained (production 5ea9b6b7).
    // The expansion is gated and failure-safe; run it here too.
    const paged = await retrieveResearchPages(webResult.sources);
    const expansion = await expandEntityAttributePrimarySource(
      paged,
      intent,
      WIKI_ORIGINS[languageForQuery(query)],
    );
    if (expansion.outcome) {
      console.info("[origin-research] entity primary expansion", {
        status: expansion.outcome.status,
        excerptCharsBefore: expansion.outcome.excerptCharsBefore,
        excerptCharsAfter: expansion.outcome.excerptCharsAfter,
      });
    }
    return {
      ...webResult,
      sources: expansion.sources,
      ...(expansion.outcome ? { entityPrimaryExpansion: expansion.outcome } : {}),
    };
  }

  if (intent.officialRequested || intent.requiredHostSuffixes.length > 0) return webResult;

  const language = languageForQuery(query);
  const origin = WIKI_ORIGINS[language];

  const fetchWikipediaSources = async (searchText: string): Promise<OriginResearchSource[]> => {
    const searchUrl = `${origin}/w/rest.php/v1/search/page?q=${encodeURIComponent(searchText)}&limit=3`;
    const searchPayload = JSON.parse(await secureFetch(searchUrl)) as WikipediaSearchResponse;
    const pages = Array.isArray(searchPayload.pages) ? searchPayload.pages.slice(0, 3) : [];
    const found: OriginResearchSource[] = [];
    for (const page of pages) {
      const key = typeof page.key === "string" ? page.key : "";
      const title = typeof page.title === "string" ? page.title : key;
      if (!key || !title) continue;
      const bareUrl = `${origin}/w/rest.php/v1/page/${encodeURIComponent(key)}/bare`;
      try {
        const metadata = JSON.parse(await secureFetch(bareUrl)) as WikipediaPageResponse;
        // DR-P27: the citation URL is always the canonical reading
        // URL. The metadata's html_url is the REST representation
        // URL (/w/rest.php/v1/page/<key>/html) — a fetch address,
        // not the page a reader should be sent to — and adopting it
        // exposed the API path in every citation (production
        // f13acc6c). The constructed /wiki/<key> names the same page.
        const url = `${origin}/wiki/${encodeURIComponent(key).replace(/%2F/g, "/")}`;
        const excerpt = cleanExcerpt(page.excerpt) || cleanExcerpt(page.description);
        if (!excerpt) continue;
        found.push({ title, url, excerpt, revisionTimestamp: metadata.latest?.timestamp, sourceType: "encyclopedia", sourceAuthority: "secondary-reference", domain: new URL(url).hostname, rank: found.length + 1, evidenceLevel: "snippet", retrievedAt, freshness: freshnessOf(metadata.latest?.timestamp, retrievedAt) });
      } catch {
        const excerpt = cleanExcerpt(page.excerpt) || cleanExcerpt(page.description);
        if (excerpt) found.push({ title, url: `${origin}/wiki/${encodeURIComponent(key).replace(/%2F/g, "/")}`, excerpt, sourceType: "encyclopedia", sourceAuthority: "secondary-reference", domain: new URL(origin).hostname, rank: found.length + 1, evidenceLevel: "snippet", retrievedAt, freshness: "unknown" });
      }
    }
    return found;
  };

  // DR-P83 §100 re-diagnosis (2026-12-06): the encyclopedia stage
  // used to veto the whole research when its search call threw —
  // the catch-all returned sources: [] and discarded evidence the
  // web stage had already gathered, so a transient upstream error
  // (production 85a5bde0 flipped between UPSTREAM_HTTP_ERROR and
  // IRRELEVANT_RESULTS for the same question; Wikipedia rate-limits
  // shared egress IPs) masqueraded as a total provider failure.
  // The stage now degrades like its own subject retry already did:
  // a failed search contributes no sources, the retry still runs,
  // and the verdict below is computed from whatever evidence
  // exists. The hard stage failure is kept for the one case it
  // describes honestly — no evidence from either stage at all
  // (the fail-closed shape the long-standing tests pin).
  let wikiSearchError: unknown = null;
  let wikiSearchFailed = false;
  try {
    let sources = await fetchWikipediaSources(query).catch((error: unknown) => {
      wikiSearchFailed = true;
      wikiSearchError = error;
      // Codes and the HTTP status only — never the upstream
      // message (provider details stay out of logs beyond codes,
      // the same discipline the result objects follow).
      console.warn("[origin-research] encyclopedia search failed; continuing with remaining evidence", {
        code: classifyFailure(error),
        httpStatus: httpStatusOf(error),
      });
      return [] as OriginResearchSource[];
    });
    let relevant = filterRelevantSources(sources, intent);
    if (relevant.length === 0) {
      // Full-text search with the raw sentence buries the subject's
      // own article: for 「夏目漱石の経歴を教えてください」 the live
      // top-3 was 三四郎 / 安倍能成 / 故事 — the article itself never
      // arrived, so the (already aspect-aware) relevance filter had
      // nothing to keep and a gate-confirmed biography abstained
      // (production, 2026-11-29, after the attribute-noun fix).
      // Retry once with the primary subject term, which ranks the
      // subject's article first; the same relevance filter still
      // validates whatever comes back.
      // DR-P83 G3 (register §100): when the primary term is a
      // fused run, prefer its HEAD part （福利厚生 for 福利厚生
      // サービス主要） — the head is the subject the article is
      // actually titled by, and the fused run is not a word an
      // encyclopedia search can rank.
      const subject = [...intent.decomposedHeadParts][0] ?? intent.terms[0];
      if (subject && subject !== query) {
        const retrySources = await fetchWikipediaSources(subject).catch(
          () => [] as OriginResearchSource[],
        );
        if (retrySources.length > 0) {
          sources = mergeSources(sources, retrySources);
          relevant = filterRelevantSources(sources, intent);
        }
      }
    }
    const combined = mergeSources(webSourcesUsable ? webResult.sources : [], relevant);
    const comparisonCoverageMissing = intent.comparisonRequested && combined.length > 0
      && !keptSetHasAspectCoverage(combined, intent);
    if (combined.length > 0 && distinctDomainCount(combined) >= intent.minimumDistinctDomains && !comparisonCoverageMissing) {
      const paged = await retrieveResearchPages(combined);
      const expansion = await expandEntityAttributePrimarySource(paged, intent, origin);
      if (expansion.outcome) {
        // Codes and counts only — the log line that separates
        // "expansion never fired" from "evidence was thick and the
        // synthesis still failed" in production diagnosis (DR-P08).
        console.info("[origin-research] entity primary expansion", {
          status: expansion.outcome.status,
          excerptCharsBefore: expansion.outcome.excerptCharsBefore,
          excerptCharsAfter: expansion.outcome.excerptCharsAfter,
        });
      }
      return {
        ok: true,
        sources: expansion.sources,
        ...(expansion.outcome ? { entityPrimaryExpansion: expansion.outcome } : {}),
        fallback: webResult.failure,
        searchProvider: webResult.sources.length > 0 ? webResult.searchProvider : "Wikipedia",
      };
    }
    if (wikiSearchFailed && sources.length === 0 && combined.length === 0 && webResult.sources.length === 0) {
      // No evidence from either stage (the retry counts: pages it
      // returned, even irrelevant ones, mean the stage answered):
      // the encyclopedia stage's own failure is the honest primary
      // failure (fail closed, the shape the long-standing tests
      // pin).
      return { ok: false, sources: [], failure: { stage: "encyclopedia-search", code: classifyFailure(wikiSearchError) }, fallback: webResult.failure, searchProvider: "Wikipedia" };
    }
    return {
      ok: false,
      sources: combined,
      failure: {
        stage: "encyclopedia-search",
        // DR-P83 F4: a comparison set without aspect coverage is
        // an irrelevant result, not a constraint miss.
        code: comparisonCoverageMissing
          ? "IRRELEVANT_RESULTS"
          : combined.length > 0 ? "SOURCE_CONSTRAINT_UNMET" : sources.length === 0 ? "NO_RESULTS" : "IRRELEVANT_RESULTS",
      },
      fallback: webResult.failure,
      searchProvider: "Wikipedia",
    };
  } catch (error) {
    return { ok: false, sources: [], failure: { stage: "encyclopedia-search", code: classifyFailure(error) }, fallback: webResult.failure, searchProvider: "Wikipedia" };
  }
}

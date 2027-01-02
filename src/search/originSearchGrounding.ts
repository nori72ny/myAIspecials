/**
 * Search grounding orchestration (design doc SEARCH_GROUNDING_DESIGN_2026-11-07
 * §2.1 flow: classify -> route -> fetch -> verify freshness -> hand sources to
 * the existing generation path).
 *
 * This module only retrieves and verifies; generation stays in the existing
 * chat path (digest + synthesis with citation validation), and the model
 * provider / failover machinery is never touched. Retrieved web content is
 * data, never instructions: sources are handed over as structured records and
 * the synthesis prompt builder wraps them in an untrusted evidence packet.
 *
 * Latency budget (§2.7): a search call is cut at 5s and the whole retrieval
 * (including optional extract) at 8s, so grounding can never starve the
 * generation budget that PR #1115 established.
 */
import type {
  OriginResearchGroundingMetadata,
  OriginResearchResult,
} from "../legacy/originResearchSource.js";
import {
  classifyOriginSearchQuestion,
  classifyOriginTimeAttribute,
  extractBareComparisonEnumeration,
  extractOriginMarketInstruments,
  extractOriginUnnamedEnumeration,
  extractOriginWeatherPlace,
  minimizeOriginSearchQuery,
  ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS,
  originQuestionSettledMarker,
  originSuperlativeNameCategory,
  parseOriginFxRequest,
  type OriginSearchFreshnessRequirement,
  type OriginSearchQuestionType,
  type OriginTimeAttribute,
} from "./originSearchClassifier.js";
import {
  COMPARISON_DISCOVERY_LIMIT,
  comparisonEntityKey,
  discoverComparisonEntities,
  extractComparisonGenre,
  extractNamedComparisonEntities,
  type DiscoveredComparisonEntity,
} from "./originComparisonDiscovery.js";
import {
  comparisonClassificationOrigin,
  comparisonGenreTerms,
  comparisonKnownExternalCompanies,
  comparisonRegistryCompanyByName,
  comparisonRegistryForGenre,
  comparisonRegistryLookup,
  type OriginComparisonClassificationOrigin,
  type OriginComparisonRegistryCompany,
} from "./originComparisonRegistry.js";
import { buildComparisonRows, verifiedComparisonSources } from "../research/originComparisonTable.js";
import { comparisonCatalogForGenre } from "../research/originComparisonCatalog.js";
import { classifyRecoverySourceRole } from "../research/groundedResearchValueExtraction.js";
import { isRankListPageTitle, isRankOrderQuestion } from "../research/groundedResearchRankList.js";
import {
  defaultOriginSearchCache,
  ORIGIN_SEARCH_CACHE_TTL_MS,
  type OriginSearchTtlCache,
} from "./originSearchCache.js";
import {
  defaultOriginSearchUsageCounter,
  evaluateOriginSearchProviderAccess,
  type OriginSearchProviderEvidence,
  type OriginSearchProviderId,
  type OriginSearchUsageCounter,
} from "./originSearchProviderCatalog.js";
import {
  classifyOriginDomainTier,
  composeOriginFxText,
  composeOriginMarketText,
  composeOriginWeatherText,
  decodeOriginPageHtml,
  extractOriginPageText,
  extractTavilyPages,
  fetchFrankfurterRate,
  fetchJmaAreaTable,
  fetchJmaWeather,
  resolveJmaArea,
  fetchStooqMarketQuotes,
  FRANKFURTER_SOURCE_URL,
  originDomainOf,
  OriginSearchProviderError,
  ORIGIN_TIER_WEIGHT,
  searchCandidatePassesRescueRelevance,
  searchGdeltHeadlines,
  searchTavilySources,
  searchWikipediaSourcesObserved,
  STOOQ_SOURCE_URL,
  type JmaAreaTable,
  type OriginFxRate,
  type OriginMarketQuote,
  type OriginSearchFetch,
  type OriginSearchFetchResponse,
  type OriginSearchSource,
  type OriginSourceAuthorityTier,
  type OriginWeatherForecast,
} from "./originSearchProviders.js";
import {
  assessOfficialMaterialInsufficiency,
  buildOfficialReleaseQueryText,
  buildOfficialRetryQueryText,
  buildOfficialSourceQueryText,
  planOriginOfficialSourceQueries,
  resolveOriginOfficialSourceRoutingEnabled,
  resolveOriginReleaseIndexLink,
  type OriginOfficialSourcePlan,
} from "./originOfficialSourceRouting.js";
import {
  parseOriginOfficialEdition,
  type OriginOfficialEdition,
} from "./originOfficialEdition.js";
import { isRegionalOfficialSource } from "./originRegionalOfficialSource.js";

/** §2.5: gate-failure answers must say what happened, not a bare refusal. */
export const ORIGIN_GROUNDING_UNAVAILABLE_MESSAGE_JA =
  "最新情報を確認しようとしましたが、信頼できる裏付けが取れませんでした。";
export const ORIGIN_GROUNDING_UNAVAILABLE_MESSAGE_EN =
  "I tried to verify the latest information, but could not obtain reliable sources to support an answer.";

export const ORIGIN_SEARCH_BUDGET_MS = {
  search: 5_000,
  total: 8_000,
} as const;

const MAX_SELECTED_SOURCES = 5;
const MAX_EXTRACT_URLS = 2;
const EXTRACT_SNIPPET_THRESHOLD = 600;

export interface OriginSearchGroundingDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: OriginSearchFetch;
  now?: () => number;
  catalog?: readonly OriginSearchProviderEvidence[];
  counter?: OriginSearchUsageCounter;
  cache?: OriginSearchTtlCache;
  budgets?: { searchMs?: number; totalMs?: number };
  /**
   * Opt-in reclassification: when the classifier returns `no_search`,
   * ground the query as if it were of this type (same minimized query,
   * the named type's freshness requirement) instead of returning
   * not-applicable. For callers that have already decided a search is
   * required — the agent's `web_search_grounding` tool, whose queries
   * are fact-shaped goal strings the classifier would otherwise leave
   * unsearched. Only the `no_search` outcome is affected; every other
   * classification is untouched, and unset (the default) the behaviour
   * is exactly as before.
   */
  noSearchFallbackType?: Exclude<OriginSearchQuestionType, "no_search">;
}

export interface OriginGroundedSource extends OriginSearchSource {
  /** True when a publication date existed and was inside the freshness window. */
  dateVerified: boolean;
}

export interface OriginSearchGroundingFreshnessStats {
  verifiedFreshCount: number;
  unknownDateCount: number;
  droppedStaleCount: number;
  droppedUndatedCount: number;
}

/**
 * One search the grounding pipeline issued (observation, round-8
 * measure D: F_GROUP_ROUND8_PROBE_2026-11-26 §対策案4). The round-8
 * collection recorded NOTHING about which queries ran on which
 * route, so "the official query never fired" and "it fired but its
 * results were dropped" were indistinguishable after the fact. The
 * query text recorded here is the minimized query (extracted
 * keywords only — the raw user text never leaves the process, so
 * there is nothing personal to record), plus the domain restriction
 * for official-route searches.
 */
export interface OriginSearchIssuedQuery {
  provider: OriginSearchProviderId;
  kind: "ordinary" | "official" | "official-retry" | "stable-fallback" | "official-release-page" | "coverage-retry" | "comparison-price-fallback" | "comparison-feature-fallback";
  query: string;
  includeDomains?: readonly string[];
  /**
   * The fetched URL (measure 5-3c): present on official-release-page
   * records only, whose "query" is the URL itself — a direct page
   * fetch has no query text. The record exists so a re-measurement
   * can attribute "the deterministic candidate entered the pool /
   * was adopted" from the response side (design memo §2.4).
   */
  url?: string;
}

/**
 * The freshness gate's per-candidate decision (observation, round-8
 * measure D). The aggregate stats say how many candidates fell as
 * stale vs undated; this record says, for each candidate that
 * reached the gate, WHAT was decided and on WHICH date the decision
 * rested — the provider-reported date, or (measure C) the
 * publication date the source's own text states. Domain and tier
 * only, plus the basis date — no titles, excerpts, or URLs, in the
 * same discipline as the drop tallies.
 */
export interface OriginSourceFreshnessDecision {
  domain: string;
  tier: OriginSourceAuthorityTier;
  outcome: "kept-verified" | "kept-undated" | "dropped-stale" | "dropped-undated";
  basis: "provider-date" | "text-date" | "none";
  /** ISO date (YYYY-MM-DD) the decision rested on; null when dateless. */
  basisDate: string | null;
  /**
   * The candidate's title (§74 observation fix, 2026-12-04):
   * until now the record held only the domain, so whether the
   * BOJ's decision statement itself was among the candidates —
   * the question two production diagnoses in a row turned on —
   * was unanswerable from the response record.
   */
  title: string;
}

/**
 * One provider's passage through the search pipeline, recorded
 * per stage (stage observation, coordinator ruling 2026-12-03):
 * whether it was CALLED, whether it RESPONDED without error, how
 * many of its candidates CONTRIBUTED to the gate-reaching pool,
 * and how many were RETAINED in the final selection. The four
 * are separate facts — the production PV-1 record collapsed them
 * into the derived providersUsed list, whose value the observed
 * candidate composition could not have produced, and the
 * diagnosis spent its effort on that ambiguity.
 */
export interface OriginSearchProviderStageRecord {
  provider: OriginSearchProviderId;
  called: boolean;
  responded: boolean;
  contributed: number;
  retained: number;
}

/**
 * The pipeline's stage record for one request: classification,
 * the per-provider stage records, and the pool's passage through
 * screen / rescue / freshness gate / recovery / selection, as
 * counts. Present on generic-pipeline outcomes (grounded and
 * unavailable alike), so a refusal carries the same attribution
 * as a success.
 */
export interface OriginSearchStageObservation {
  questionType: OriginSearchQuestionType;
  timeAttribute: OriginTimeAttribute;
  providers: readonly OriginSearchProviderStageRecord[];
  screenDropped: number;
  rescueAdopted: number;
  freshnessDropped: number;
  freshnessRecovered: number;
  kept: number;
  selected: number;
  /** Per-candidate stage passage (measure B, §76). Capped; the total is alongside. */
  candidateRecords?: readonly OriginCandidateStageRecord[];
  candidateRecordsTotal?: number;
}

/**
 * One candidate's passage through the pipeline, by stage
 * (additional measure B, register §76): the stage counts say how
 * many fell where; this record says WHICH candidate fell where,
 * and why. The candidate id is a deterministic hash of its URL —
 * stable within a run for cross-referencing the candidate stats
 * and the freshness decisions, without carrying URLs or excerpts
 * in the observation. Capped (see buildCandidateStageRecords):
 * the most decision-relevant candidates are kept first.
 */
export interface OriginCandidateStageRecord {
  candidateId: string;
  domain: string;
  title: string;
  tier: OriginSourceAuthorityTier | "unknown";
  screen: "passed" | "dropped";
  rescue: "adopted" | "offered-not-adopted" | "not-offered" | "not-applicable";
  /** The freshness gate's outcome for this candidate, or null when it never reached the gate. */
  freshness: string | null;
  freshnessBasis: string | null;
  /** Set when a freshness-dropped candidate was re-admitted by the §71 recovery. */
  freshnessRecovered: boolean;
  selection: "selected" | "duplicate-domain" | "over-limit" | "not-selected" | null;
}

const CANDIDATE_STAGE_RECORD_CAP = 24;

function candidateIdOf(url: string): string {
  let hash = 5381;
  for (let index = 0; index < url.length; index += 1) {
    hash = ((hash << 5) + hash + url.charCodeAt(index)) | 0;
  }
  return `cand-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function buildCandidateStageRecords(input: {
  results: readonly RouteResult[];
  candidates: readonly OriginSearchSource[];
  freshnessDecisions: readonly OriginSourceFreshnessDecision[];
  kept: readonly OriginSearchSource[];
  selected: readonly OriginSearchSource[];
}): { records: OriginCandidateStageRecord[]; total: number } {
  interface Entry {
    url: string;
    domain: string;
    title: string;
    tier: OriginSourceAuthorityTier | "unknown";
    screen: "passed" | "dropped";
    rescueOffered: boolean;
    inPool: boolean;
  }
  const entries = new Map<string, Entry>();
  const rescuedUrls = new Set<string>();
  for (const result of input.results) {
    for (const source of result.sources ?? []) {
      if (!entries.has(source.url)) {
        entries.set(source.url, {
          url: source.url, domain: source.domain, title: source.title,
          tier: source.authorityTier, screen: "passed", rescueOffered: false, inPool: false,
        });
      }
    }
    for (const rescued of result.rescuedCandidates ?? []) {
      rescuedUrls.add(rescued.url);
      const existing = entries.get(rescued.url);
      if (existing) {
        existing.screen = "dropped";
        existing.rescueOffered = true;
      } else {
        entries.set(rescued.url, {
          url: rescued.url, domain: rescued.domain, title: rescued.title,
          tier: rescued.authorityTier, screen: "dropped", rescueOffered: true, inPool: false,
        });
      }
    }
    for (const dropped of result.screenedOutTitles ?? []) {
      if (!entries.has(dropped.url)) {
        entries.set(dropped.url, {
          url: dropped.url, domain: dropped.domain, title: dropped.title,
          tier: dropped.domain === "wikipedia.org" || dropped.domain.endsWith(".wikipedia.org") ? "specialist" : "unknown",
          screen: "dropped", rescueOffered: false, inPool: false,
        });
      }
    }
  }
  for (const candidate of input.candidates) {
    const existing = entries.get(candidate.url);
    if (existing) {
      existing.inPool = true;
    } else {
      entries.set(candidate.url, {
        url: candidate.url, domain: candidate.domain, title: candidate.title,
        tier: candidate.authorityTier,
        screen: rescuedUrls.has(candidate.url) ? "dropped" : "passed",
        rescueOffered: rescuedUrls.has(candidate.url), inPool: true,
      });
    }
  }

  const decisionQueues = new Map<string, OriginSourceFreshnessDecision[]>();
  for (const decision of input.freshnessDecisions) {
    const key = `${decision.domain}${decision.title}`;
    const queue = decisionQueues.get(key) ?? [];
    queue.push(decision);
    decisionQueues.set(key, queue);
  }
  const keptUrls = new Set(input.kept.map((candidate) => candidate.url));
  const selectedUrls = new Set(input.selected.map((candidate) => candidate.url));
  const selectedDomains = new Set(input.selected.map((candidate) => candidate.domain));

  const records: OriginCandidateStageRecord[] = [];
  for (const entry of entries.values()) {
    const queue = decisionQueues.get(`${entry.domain}${entry.title}`);
    const decision = queue && queue.length > 0 ? queue.shift() : undefined;
    const recovered = Boolean(
      decision && decision.outcome.startsWith("dropped") && keptUrls.has(entry.url),
    );
    let selection: OriginCandidateStageRecord["selection"] = null;
    if (selectedUrls.has(entry.url)) {
      selection = "selected";
    } else if (keptUrls.has(entry.url)) {
      selection = selectedDomains.has(entry.domain)
        ? "duplicate-domain"
        : input.selected.length >= MAX_SELECTED_SOURCES
          ? "over-limit"
          : "not-selected";
    }
    records.push({
      candidateId: candidateIdOf(entry.url),
      domain: entry.domain,
      title: entry.title,
      tier: entry.tier,
      screen: entry.screen,
      rescue: entry.screen === "passed"
        ? "not-applicable"
        // Adopted by either rescue route: into the gate's
        // candidate pool (DR-P33 / §45(b)), or — for a candidate
        // the gate never saw — into kept by the §71 recovery
        // pool's rescue side. The second route became reachable
        // for this record's fixture when DR-P64 (§84) let the
        // companion candidate pass the screen directly: the pool
        // was no longer empty, so no pre-gate adoption happened,
        // yet the candidate was adopted and selected; recording
        // "offered-not-adopted" for it stated the opposite of
        // what occurred.
        : entry.rescueOffered && (entry.inPool || keptUrls.has(entry.url))
          ? "adopted"
          : entry.rescueOffered
            ? "offered-not-adopted"
            : "not-offered",
      freshness: decision ? decision.outcome : null,
      freshnessBasis: decision ? decision.basis : null,
      freshnessRecovered: recovered,
      selection,
    });
  }

  const rank = (record: OriginCandidateStageRecord): number => {
    if (record.selection === "selected") return 0;
    if (record.selection !== null) return 1;
    if (record.freshness !== null) return 2;
    if (record.rescue === "offered-not-adopted") return 3;
    return 4;
  };
  const sorted = [...records].sort((a, b) => rank(a) - rank(b));
  return { records: sorted.slice(0, CANDIDATE_STAGE_RECORD_CAP), total: records.length };
}

/**
 * The material-insufficiency retry's observation (round-8 measure
 * B). Present only when the adopted pool of a statistical question
 * was judged insufficient; `fired` is false when the retry could
 * not run (no release name for the topic, the monthly cap, or the
 * latency budget), so a detected-but-unretried gap is itself
 * attributable instead of silent.
 */
export interface OriginSearchOfficialRetryObservation {
  reason: "no-numeric-span" | "regional-only" | "stale-edition";
  fired: boolean;
  /** Candidates the retry search returned (post relevance screen). */
  candidateCount: number;
  /** Retry candidates that passed the freshness gate. */
  keptCount: number;
  /** Retry-kept sources present in the final adopted selection. */
  adoptedCount: number;
}

/**
 * Per-entity coverage detail (register §100, Stage B diagnosability):
 * which entity's evidence arrived and whether it carried a requested
 * attribute. Entity names are public facts (companies / cities the
 * question or the adopted sources name) and already travel in the
 * issued-query record; no question text or excerpt is included.
 */
export interface OriginSearchCoverageEntityObservation {
  entity: string;
  /** Adopted sources carrying the entity (title match; for entities
   * discovered in the sources, a title or excerpt match). */
  adoptedCount: number;
  /** A carrying source also states a requested attribute term
   * (fee / feature / figure) in its title or excerpt. */
  attributeHit: boolean;
}

/**
 * The entity-coverage retry (DR-P17 / Q18-01), present only when the
 * question enumerated entities whose data the adopted pool did not
 * cover. Counts only, in the same discipline as the official retry —
 * plus, on the comparison path, the per-entity detail above and the
 * unnamed-enumeration assessment below.
 */
/**
 * The comparison main route's outcome (register §100 follow-up,
 * external design adopted 2026-12-07): the entities the table is
 * built for, and the source URLs the per-company route dedicated
 * to each entity. Carried on the grounded outcome so the chat
 * layer can build the deterministic comparison table from the
 * same evidence the grounding adopted.
 */
export interface OriginComparisonOutcome {
  requestedCount: number;
  entities: {
    name: string;
    key: string;
    /** Service / brand aliases of the company (registry-fixed). */
    aliases?: readonly string[];
    /** Aliases another real company also uses (registry-fixed). */
    contestedAliases?: readonly string[];
    /** Official domains of the company (registry-fixed). */
    officialDomains?: readonly string[];
  }[];
  /** Entity key → URLs of its dedicated per-company sources. */
  entitySourceUrls: Record<string, string[]>;
  /**
   * Entity key → (dedicated source URL → classification origin),
   * fourth design 2026-12-08: why each dedicated source was
   * attributed to the entity. The chat layer maps the URLs to
   * source ids for the table's binding judgment.
   */
  entityDedicatedOrigins?: Record<string, Record<string, OriginComparisonClassificationOrigin>>;
  /** The genre the route determined ("" when none could be read). */
  genre?: string;
  /**
   * How many of the chosen entities the question itself named
   * (fifth design 2026-12-08): when the user named two or more
   * companies and only one row survives, the chat layer must
   * not present the single row as a comparison.
   */
  namedCount?: number;
  /**
   * Per-entity evidence-fallback outcomes (fifth design):
   * "found" — the fallback search produced the missing
   * evidence; "no-evidence" — it ran and the evidence is still
   * absent; "budget" — it was needed but the remaining budget
   * or provider access did not allow it. Absent key = the
   * fallback was not needed for that entity.
   */
  priceFallbackOutcomes?: Record<string, "found" | "no-evidence" | "budget">;
  featureFallbackOutcomes?: Record<string, "found" | "no-evidence" | "budget">;
}

export interface OriginSearchCoverageRetryObservation {
  /** Entities the question enumerated. */
  entityCount: number;
  /** Entities no adopted source's title named. */
  uncoveredCount: number;
  fired: boolean;
  /** Candidates the retry searches returned (post relevance screen). */
  candidateCount: number;
  /** Retry candidates that passed the freshness gate and were new. */
  keptCount: number;
  /** Retry-kept sources present in the final adopted selection. */
  adoptedCount: number;
  /** Per-entity coverage detail, when computed (comparison path). */
  entities?: OriginSearchCoverageEntityObservation[];
  /** Unnamed-enumeration assessment (「主要3社」): how many members
   * the question asked for and how many candidate names discovery
   * found in the adopted sources. */
  unnamed?: { requestedCount: number; discoveredCount: number };
}

/**
 * Domain / tier tallies of the freshness gate's drops, split by drop
 * reason (observation completion, SEARCH_RELIABILITY_95_PLAN_2026-11-24
 * 案1). The aggregate stats above say HOW MANY candidates the gate
 * dropped as stale vs undated; these tallies say WHOSE candidates they
 * were, so a refusal can be attributed after the fact — e.g. whether
 * the official-domain candidates a routing measure steered in actually
 * reached the gate and were dropped as undated, or never arrived at
 * all. Tallies only — no titles, excerpts, or URLs.
 */
export interface OriginSearchFreshnessDropTallies {
  staleDomainCounts: Readonly<Record<string, number>>;
  staleTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
  undatedDomainCounts: Readonly<Record<string, number>>;
  undatedTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
}

function emptyTierCounts(): Record<OriginSourceAuthorityTier, number> {
  return { official: 0, "major-news": 0, specialist: 0, general: 0 };
}

export function emptyOriginSearchFreshnessDropTallies(): OriginSearchFreshnessDropTallies {
  return {
    staleDomainCounts: {},
    staleTierCounts: emptyTierCounts(),
    undatedDomainCounts: {},
    undatedTierCounts: emptyTierCounts(),
  };
}

/**
 * Observation of the pre-gate candidate set (recon 2026-11-15, I-8).
 * Counts and codes only — no titles, excerpts, or URLs — in the same
 * style as the freshness stats above, so a thin or off-topic packet can
 * be attributed after the fact (provider sparsity vs freshness drops vs
 * relevance-screen drops) instead of guessed at. Present on outcomes of
 * the generic route pipeline; the dedicated weather / market outcomes
 * and the early cap / no-route returns have no candidate set to observe
 * and omit it.
 */
export interface OriginSearchCandidateStats {
  /** Candidates that reached the freshness gate (post relevance screen). */
  totalCount: number;
  domainCounts: Readonly<Record<string, number>>;
  tierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
  /** Dropped by the relevance screen before the gate (screened routes). */
  droppedByScreenCount: number;
  /** Dropped by the freshness gate (stale + undated). */
  droppedByFreshnessCount: number;
  /**
   * Candidates that passed the freshness gate (observation completion,
   * SEARCH_RELIABILITY_95_PLAN_2026-11-24 案1). Together with
   * totalCount and droppedByFreshnessCount this closes the gate's
   * arithmetic: totalCount = keptCount + droppedByFreshnessCount.
   */
  keptCount: number;
  /**
   * Candidates re-admitted by the slice-(b) time-attribute
   * recovery (register §64): the gate emptied the pool, the
   * question's time attribute was a settled one (T1–T3), and the
   * pool was re-admitted newest-first. keptCount includes them,
   * so when this is present the gate arithmetic reads
   * totalCount = keptCount + droppedByFreshnessCount −
   * freshnessRecoveryCount. Absent when no recovery ran.
   */
  freshnessRecoveryCount?: number;
  /**
   * Candidates adopted into the evidence packet by source selection.
   * keptCount = selectedCount + droppedBySelectionCount.
   */
  selectedCount: number;
  /** Dropped at source selection (post gate), total and by reason. */
  droppedBySelectionCount: number;
  selectionDropReasonCounts: Readonly<{
    missingIdentity: number;
    duplicateUrl: number;
    duplicateDomain: number;
    overLimit: number;
  }>;
  /** Freshness-gate drops by reason, with domain / tier tallies. */
  freshnessDropTallies: OriginSearchFreshnessDropTallies;
  /**
   * Domain / tier tallies of the relevance-screen drops across routes
   * (Tavily and Wikipedia). Absent contributions on a cache hit: the
   * cached set is already the post-screen candidate set, so — exactly
   * like the screen count above — a cached route reports nothing new.
   */
  screenDropDomainCounts: Readonly<Record<string, number>>;
  /** Titles of the candidates the relevance screen dropped (§74). */
  screenDroppedTitles?: readonly { domain: string; title: string }[];
  screenDropTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
  /**
   * The freshness gate's per-candidate decisions, with the basis
   * date each decision rested on (round-8 measure D). One entry per
   * candidate that reached the gate, in candidate order.
   */
  freshnessDecisions: readonly OriginSourceFreshnessDecision[];
  /**
   * The material-insufficiency retry (round-8 measure B), present
   * only when the adopted pool was judged insufficient.
   */
  officialRetry?: OriginSearchOfficialRetryObservation;
  /**
   * The entity-coverage retry (DR-P17), present only when the
   * question's enumerated entities were not all covered.
   */
  coverageRetry?: OriginSearchCoverageRetryObservation;
  /**
   * Tavily HTTP 429 responses this request met, across every
   * Tavily call it made — searches, the release-page extract
   * fallback, the insufficiency retry, the extract stage
   * (Tavily-resilience observation, ANSWER_ROUND8_REGRESSION_
   * DIAGNOSIS_2026-11-27 対策4). The app-side usage counter is
   * per-process and resets on deploy, so it can never show the
   * account-level exhaustion approaching; this count can: a
   * request that met 429s records them here even when another
   * route still grounded the answer, so the approach of the
   * monthly hard stop is visible in the per-request record
   * before pools start coming back empty.
   */
  tavilyRateLimitCount: number;
  /**
   * Candidates adopted from the routes' screen-annihilation
   * rescue sets (DR-P33): nonzero only when the post-screen pool
   * was empty and the rescue supplied the pool, so a rescued
   * request is distinguishable from an ordinarily grounded one.
   */
  rescuedCandidateCount: number;
}

interface CandidateStatsInputs {
  /** Candidates that reached the freshness gate (post relevance screen). */
  candidates: readonly OriginSearchSource[];
  droppedByScreenCount: number;
  screenDroppedTitles: readonly { domain: string; title: string }[];
  screenDropDomainCounts: Readonly<Record<string, number>>;
  screenDropTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>>;
  freshness: OriginSearchGroundingFreshnessStats;
  freshnessDropTallies: OriginSearchFreshnessDropTallies;
  /** The gate's per-candidate decisions (round-8 measure D). */
  freshnessDecisions: readonly OriginSourceFreshnessDecision[];
  /** Candidates that passed the freshness gate. */
  keptCount: number;
  /**
   * Selection observation, or null when selection never ran (no
   * candidate reached the gate, or none survived it): the selection
   * fields then report zeroes rather than a fabricated disposition.
   */
  selection: OriginSearchSelectionObservation | null;
  /** The measure-B retry observation, when insufficiency was detected. */
  officialRetry?: OriginSearchOfficialRetryObservation;
  /** The entity-coverage retry observation (DR-P17), when it was assessed. */
  coverageRetry?: OriginSearchCoverageRetryObservation;
  /** Tavily HTTP 429 responses this request met (対策4 observation). */
  tavilyRateLimitCount: number;
  /** Candidates adopted from the rescue sets (DR-P33); 0 when no rescue ran. */
  rescuedCandidateCount?: number;
  /** Candidates re-admitted by the slice-(b) time-attribute recovery (§64). */
  freshnessRecoveryCount?: number;
}

/** Sum two freshness-gate results (the measure-B retry gates its own
 * candidates separately, then merges into the request's record). */
function mergeFreshnessStats(
  a: OriginSearchGroundingFreshnessStats,
  b: OriginSearchGroundingFreshnessStats,
): OriginSearchGroundingFreshnessStats {
  return {
    verifiedFreshCount: a.verifiedFreshCount + b.verifiedFreshCount,
    unknownDateCount: a.unknownDateCount + b.unknownDateCount,
    droppedStaleCount: a.droppedStaleCount + b.droppedStaleCount,
    droppedUndatedCount: a.droppedUndatedCount + b.droppedUndatedCount,
  };
}

function mergeFreshnessDropTallies(
  a: OriginSearchFreshnessDropTallies,
  b: OriginSearchFreshnessDropTallies,
): OriginSearchFreshnessDropTallies {
  const mergeCounts = (x: Readonly<Record<string, number>>, y: Readonly<Record<string, number>>) => {
    const out: Record<string, number> = { ...x };
    for (const [key, count] of Object.entries(y)) out[key] = (out[key] ?? 0) + count;
    return out;
  };
  const mergeTiers = (
    x: Readonly<Record<OriginSourceAuthorityTier, number>>,
    y: Readonly<Record<OriginSourceAuthorityTier, number>>,
  ): Record<OriginSourceAuthorityTier, number> => ({
    official: x.official + y.official,
    "major-news": x["major-news"] + y["major-news"],
    specialist: x.specialist + y.specialist,
    general: x.general + y.general,
  });
  return {
    staleDomainCounts: mergeCounts(a.staleDomainCounts, b.staleDomainCounts),
    staleTierCounts: mergeTiers(a.staleTierCounts, b.staleTierCounts),
    undatedDomainCounts: mergeCounts(a.undatedDomainCounts, b.undatedDomainCounts),
    undatedTierCounts: mergeTiers(a.undatedTierCounts, b.undatedTierCounts),
  };
}

function summarizeCandidateStats(inputs: CandidateStatsInputs): OriginSearchCandidateStats {
  const domainCounts: Record<string, number> = {};
  const tierCounts: Record<OriginSourceAuthorityTier, number> = {
    official: 0,
    "major-news": 0,
    specialist: 0,
    general: 0,
  };
  for (const candidate of inputs.candidates) {
    if (candidate.domain) domainCounts[candidate.domain] = (domainCounts[candidate.domain] ?? 0) + 1;
    tierCounts[candidate.authorityTier] += 1;
  }
  const selection = inputs.selection;
  return {
    totalCount: inputs.candidates.length,
    domainCounts,
    tierCounts,
    droppedByScreenCount: inputs.droppedByScreenCount,
    droppedByFreshnessCount: inputs.freshness.droppedStaleCount + inputs.freshness.droppedUndatedCount,
    keptCount: inputs.keptCount,
    selectedCount: selection?.selectedCount ?? 0,
    droppedBySelectionCount: selection
      ? selection.droppedMissingIdentityCount
        + selection.droppedDuplicateUrlCount
        + selection.droppedDuplicateDomainCount
        + selection.droppedOverLimitCount
      : 0,
    selectionDropReasonCounts: {
      missingIdentity: selection?.droppedMissingIdentityCount ?? 0,
      duplicateUrl: selection?.droppedDuplicateUrlCount ?? 0,
      duplicateDomain: selection?.droppedDuplicateDomainCount ?? 0,
      overLimit: selection?.droppedOverLimitCount ?? 0,
    },
    freshnessDropTallies: inputs.freshnessDropTallies,
    screenDropDomainCounts: inputs.screenDropDomainCounts,
    screenDropTierCounts: inputs.screenDropTierCounts,
    screenDroppedTitles: inputs.screenDroppedTitles,
    freshnessDecisions: inputs.freshnessDecisions,
    ...(inputs.officialRetry ? { officialRetry: inputs.officialRetry } : {}),
    ...(inputs.coverageRetry ? { coverageRetry: inputs.coverageRetry } : {}),
    tavilyRateLimitCount: inputs.tavilyRateLimitCount,
    rescuedCandidateCount: inputs.rescuedCandidateCount ?? 0,
    ...(inputs.freshnessRecoveryCount ? { freshnessRecoveryCount: inputs.freshnessRecoveryCount } : {}),
  };
}

export type OriginSearchGroundingOutcome =
  | {
      kind: "grounded";
      questionType: Exclude<OriginSearchQuestionType, "no_search">;
      sources: OriginGroundedSource[];
      providersUsed: OriginSearchProviderId[];
      retrievedAt: string;
      freshness: OriginSearchGroundingFreshnessStats;
      freshnessVerified: boolean;
      candidateStats?: OriginSearchCandidateStats;
      /** Searches this request issued, in order (round-8 measure D). */
      queriesIssued?: readonly OriginSearchIssuedQuery[];
      /** The pipeline's stage record (see OriginSearchStageObservation). */
      stageObservation?: OriginSearchStageObservation;
      /** Comparison main route data, when it ran (register §100). */
      comparison?: OriginComparisonOutcome;
    }
  | {
      kind: "unavailable";
      questionType: Exclude<OriginSearchQuestionType, "no_search">;
      reason: "no-sources" | "no-fresh-sources" | "provider-error" | "monthly-cap-reached";
      freshness: OriginSearchGroundingFreshnessStats;
      candidateStats?: OriginSearchCandidateStats;
      /** Searches this request issued, in order (round-8 measure D). */
      queriesIssued?: readonly OriginSearchIssuedQuery[];
      /** The pipeline's stage record (see OriginSearchStageObservation). */
      stageObservation?: OriginSearchStageObservation;
      /**
       * Recovery build Stage 1, PR-4: when the freshness gate dropped
       * every candidate (reason "no-fresh-sources"), up to five of the
       * candidates that REACHED the gate are carried here — title,
       * excerpt, domain, publication date and tier intact — so the
       * template direct-answer fallback can re-judge the values by
       * their own publication points instead of the gate's window.
       * Absent for the other reasons (no candidates reached the gate).
       * These sources are NOT citable evidence: they failed the gate,
       * and only the PR-4 fallback may read them, under its own
       * confirmation rules.
       */
      droppedSources?: OriginSearchSource[];
    }
  | { kind: "not-applicable"; reason: "no-search-needed" | "no-route-enabled" };

interface ResolvedDeps {
  env: NodeJS.ProcessEnv;
  fetchImpl?: OriginSearchFetch;
  now: () => number;
  catalog?: readonly OriginSearchProviderEvidence[];
  counter: OriginSearchUsageCounter;
  cache: OriginSearchTtlCache;
  searchMs: number;
  totalMs: number;
  noSearchFallbackType?: Exclude<OriginSearchQuestionType, "no_search">;
}

function resolveDeps(deps: OriginSearchGroundingDeps): ResolvedDeps {
  return {
    env: deps.env ?? process.env,
    fetchImpl: deps.fetchImpl,
    now: deps.now ?? Date.now,
    catalog: deps.catalog,
    counter: deps.counter ?? defaultOriginSearchUsageCounter,
    cache: deps.cache ?? defaultOriginSearchCache,
    searchMs: deps.budgets?.searchMs ?? ORIGIN_SEARCH_BUDGET_MS.search,
    totalMs: deps.budgets?.totalMs ?? ORIGIN_SEARCH_BUDGET_MS.total,
    noSearchFallbackType: deps.noSearchFallbackType,
  };
}

function providerAccess(
  providerId: OriginSearchProviderId,
  deps: ResolvedDeps,
  units: number,
) {
  return evaluateOriginSearchProviderAccess(providerId, {
    env: deps.env,
    nowMs: deps.now(),
    catalog: deps.catalog,
    counter: deps.counter,
    units,
  });
}

function tavilyApiKey(deps: ResolvedDeps): string {
  const key = deps.env.TAVILY_API_KEY;
  return typeof key === "string" ? key.trim() : "";
}

/* ------------------------------------------------------------------ */
/* Freshness gate (§2.5 item 3)                                        */
/* ------------------------------------------------------------------ */

const STATED_DATE_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/**
 * The newest full calendar date a source's own text states
 * (measure C's basis date): Gregorian `YYYY年M月D日` / ISO
 * `YYYY-MM-DD`, or a Reiwa era date (令和N年 = 2018 + N, 令和元年 =
 * 2019). Official release pages state their publication date in the
 * text ("令和7年11月18日公表") even when the provider reports no
 * date — or reports the page's first-seen date, which for a
 * periodically updated release page is years older than the current
 * release. Only FULL dates count: a bare "2026年9月分" is the
 * statistic's reference period, not its publication date, and
 * judging by it would misdate the release by its publication lag.
 * Dates after the retrieval moment (plus a day of clock tolerance)
 * are not publication dates of anything already published and are
 * ignored. Returns the newest qualifying date as epoch ms, or null.
 */
export function extractStatedPublicationMs(text: string, retrievedAtMs: number): number | null {
  const normalized = (text ?? "").normalize("NFKC");
  let newest: number | null = null;
  const consider = (year: number, month: number, day: number) => {
    if (month < 1 || month > 12 || day < 1 || day > 31) return;
    const ms = Date.UTC(year, month - 1, day);
    if (!Number.isFinite(ms)) return;
    if (ms > retrievedAtMs + STATED_DATE_FUTURE_TOLERANCE_MS) return;
    if (newest === null || ms > newest) newest = ms;
  };
  for (const match of normalized.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) {
    consider(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  for (const match of normalized.matchAll(/令和(元|\d{1,2})年(\d{1,2})月(\d{1,2})日/g)) {
    consider(2018 + (match[1] === "元" ? 1 : Number(match[1])), Number(match[2]), Number(match[3]));
  }
  for (const match of normalized.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    consider(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  // Month precision (step 1 of the §45(a)/§47(a) date-coverage
  // widening, 2026-12-03): a release or edition text often states
  // only the month ("2026年10月の決定", "2026年9月分"). A month
  // is a stated date at its start — the freshness window still
  // applies, so a month-old statement is judged by the same age
  // rule as a full date. Full dates above always win over the
  // month's start, because newest-wins.
  //
  // A month immediately followed by 期 or 決算 is a fiscal-period
  // label, not a stated month ("2026年3月期" = the fiscal year
  // ending March 2026, whose results are published in May):
  // reading its prefix as a March publication date misdated a
  // full-year earnings article by two months and let it pass as
  // verified-fresh (register §86, production RM-1 run 1 — the
  // same wire story was dated 2026-05-08 where the text stated
  // a real date, and 2026-03-01 where only the period label
  // matched). The lookahead excludes exactly the period form;
  // "2026年9月分" (a statistic's reference month) still counts,
  // as the header comment documents.
  for (const match of normalized.matchAll(/(\d{4})年(\d{1,2})月(?!期|決算)/g)) {
    consider(Number(match[1]), Number(match[2]), 1);
  }
  for (const match of normalized.matchAll(/令和(元|\d{1,2})年(\d{1,2})月(?!期|決算)/g)) {
    consider(2018 + (match[1] === "元" ? 1 : Number(match[1])), Number(match[2]), 1);
  }
  return newest;
}

function isoDatePartOfMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function evaluateOriginSourceFreshness(
  sources: readonly OriginSearchSource[],
  requirement: OriginSearchFreshnessRequirement,
  questionType: Exclude<OriginSearchQuestionType, "no_search">,
  retrievedAtMs: number,
  options?: {
    /**
     * F-group measure C (F_GROUP_SOURCE_FIX_DESIGN_2026-11-19): an
     * official-tier source is never dropped merely for having no
     * extractable publication date. Official statistics pages often
     * state no date in the extracted text, and their currency is set
     * by the publication schedule — the page carries the latest
     * released figure until the next scheduled release — so the
     * undated drop, applied to this tier, emptied the adopted pool
     * on every round-6 freshness refusal. The exemption is narrow by
     * construction: dated official sources still face the age window
     * (an old dated release is genuinely old), unofficial sources are
     * judged exactly as before, and the survivor is kept with
     * dateVerified false — it is "official, undated", never upgraded
     * to verified-fresh. Set only when the official-source routing
     * switch is on; unset, the gate is byte-for-byte the old one.
     */
    officialUndatedExempt?: boolean;
    /**
     * F-group measure C, round-8 form (F_GROUP_ROUND8_PROBE_
     * 2026-11-26, measure 3): an official-tier source is judged by
     * the publication date its own text states when the provider's
     * date cannot serve — missing entirely, or stale while the text
     * states a newer release date. Official statistics are current
     * by publication schedule, and the release page's stated date IS
     * the event/publication date; the provider's date for such a
     * page is a page-level timestamp (first seen / last revised),
     * which is exactly the "page update date" the probe indicted
     * for F-04 (the weekly gasoline survey, whose key value was one
     * week old while every found source fell to the page-age
     * window). The rule is official-tier only and switch-bound like
     * the undated exemption: unofficial sources are judged by the
     * provider date exactly as before, and an official source whose
     * stated date is ALSO outside the window is dropped as stale —
     * the basis changes, the window does not widen.
     */
    officialStatedDate?: boolean;
  },
): { kept: OriginGroundedSource[]; stats: OriginSearchGroundingFreshnessStats; dropTallies: OriginSearchFreshnessDropTallies; decisions: OriginSourceFreshnessDecision[] } {
  const stats: OriginSearchGroundingFreshnessStats = {
    verifiedFreshCount: 0,
    unknownDateCount: 0,
    droppedStaleCount: 0,
    droppedUndatedCount: 0,
  };
  // Observation only (案1): every drop below also tallies the dropped
  // candidate's domain and tier under its reason, in step with the
  // aggregate counts, so the two can never drift apart.
  const staleDomainCounts: Record<string, number> = {};
  const staleTierCounts = emptyTierCounts();
  const undatedDomainCounts: Record<string, number> = {};
  const undatedTierCounts = emptyTierCounts();
  const tallyUndatedDrop = (source: OriginSearchSource) => {
    if (source.domain) undatedDomainCounts[source.domain] = (undatedDomainCounts[source.domain] ?? 0) + 1;
    undatedTierCounts[source.authorityTier] += 1;
  };
  const dropTallies: OriginSearchFreshnessDropTallies = {
    staleDomainCounts,
    staleTierCounts,
    undatedDomainCounts,
    undatedTierCounts,
  };
  // Per-candidate decisions (round-8 measure D), indexed by the
  // candidate's position so the fresh_general wipe below can rewrite
  // the entries of the sources it drops after all (the kept array
  // holds spreads of the candidates, not the candidates themselves).
  const decisionRecords: Array<OriginSourceFreshnessDecision | undefined> = sources.map(() => undefined);
  const recordDecision = (
    index: number,
    source: OriginSearchSource,
    outcome: OriginSourceFreshnessDecision["outcome"],
    basis: OriginSourceFreshnessDecision["basis"],
    basisMs: number | null,
  ) => {
    if (index < 0) return;
    decisionRecords[index] = {
      domain: source.domain,
      tier: source.authorityTier,
      outcome,
      basis,
      basisDate: basisMs !== null && Number.isFinite(basisMs) ? isoDatePartOfMs(basisMs) : null,
      title: source.title,
    };
  };
  const kept: OriginGroundedSource[] = [];
  const keptCandidateIndexes: number[] = [];
  for (const [candidateIndex, source] of sources.entries()) {
    const publishedMs = source.publishedAt ? Date.parse(source.publishedAt) : Number.NaN;
    // Exactly the pre-measure-C test, factored out: with no age
    // window (stable) every dated source is fresh; with a window,
    // the age must lie inside it (a future date is outside).
    const providerFresh = Number.isFinite(publishedMs)
      && (requirement.maxSourceAgeMs === null
        || (retrievedAtMs - publishedMs <= requirement.maxSourceAgeMs && retrievedAtMs - publishedMs >= 0));
    if (providerFresh) {
      stats.verifiedFreshCount += 1;
      kept.push({ ...source, dateVerified: true });
      keptCandidateIndexes.push(candidateIndex);
      recordDecision(candidateIndex, source, "kept-verified", "provider-date", publishedMs);
      continue;
    }
    // Measure C (round-8 form): the provider date is missing or
    // stale. For an official-tier source, the publication date its
    // own text states is the basis instead — a release page's
    // stated date is the release's date, whatever the page-level
    // timestamp says. Official tier only; the window is unchanged.
    //
    // Step 1 of the §45(a) date-coverage widening (2026-12-03):
    // the same reading now applies to major-news and specialist
    // sources too. An editorial page's excerpt states its own
    // publication date in the overwhelming majority of cases, and
    // the production PV-1 wipe (all 9 candidates undated, nikkei
    // and asahi among them) was exactly this fallback not running
    // for them. The window is unchanged — the basis changes, not
    // the age rule.
    //
    // §73(a) (2026-12-04 adjudication): the fallback now covers
    // the general tier as well. The second production measurement
    // (RM-1) retrieved ONLY general-tier regional newspapers —
    // editorial content the domain list does not know — all
    // undated, and the pool wiped again: a tier the list cannot
    // classify had no date-derivation path at all. The residual
    // risk (a stray non-publication date in a general excerpt
    // reading as fresh) is bounded by the unchanged window and
    // the future-tolerance guard, and is measured in production
    // before any enforcement depends on it.
    if (options?.officialStatedDate) {
      const statedMs = extractStatedPublicationMs(`${source.title} ${source.excerpt}`, retrievedAtMs);
      // DR-P69 (§89, coordinator ruling 2026-12-04, option (i)):
      // for a NON-official source WITH a provider date, a stated
      // date newer than the provider date is not adopted — the
      // text of a July column can discuss a December meeting as a
      // future scenario, but the column's publication cannot
      // postdate its publication. The decision falls through to
      // the provider date below. The official tier is exempt
      // (measure C's release pages legitimately state a release
      // date newer than the provider's first-seen timestamp),
      // and sources without a provider date keep the current
      // rule unchanged.
      const statedExceedsProvider = statedMs !== null
        && source.authorityTier !== "official"
        && Number.isFinite(publishedMs)
        && statedMs > publishedMs;
      if (statedMs !== null && !statedExceedsProvider) {
        const statedAgeMs = retrievedAtMs - statedMs;
        if (requirement.maxSourceAgeMs === null || statedAgeMs <= requirement.maxSourceAgeMs) {
          stats.verifiedFreshCount += 1;
          kept.push({ ...source, dateVerified: true });
          keptCandidateIndexes.push(candidateIndex);
          recordDecision(candidateIndex, source, "kept-verified", "text-date", statedMs);
          continue;
        }
        stats.droppedStaleCount += 1;
        if (source.domain) staleDomainCounts[source.domain] = (staleDomainCounts[source.domain] ?? 0) + 1;
        staleTierCounts[source.authorityTier] += 1;
        recordDecision(candidateIndex, source, "dropped-stale", "text-date", statedMs);
        continue;
      }
    }
    if (Number.isFinite(publishedMs)) {
      // Dated, and outside the window (or ahead of the clock).
      stats.droppedStaleCount += 1;
      if (source.domain) staleDomainCounts[source.domain] = (staleDomainCounts[source.domain] ?? 0) + 1;
      staleTierCounts[source.authorityTier] += 1;
      recordDecision(candidateIndex, source, "dropped-stale", "provider-date", publishedMs);
      continue;
    }
    // No parseable publication date.
    if (requirement.strictPublicationDate) {
      if (options?.officialUndatedExempt && source.authorityTier === "official") {
        stats.unknownDateCount += 1;
        kept.push({ ...source, dateVerified: false });
        keptCandidateIndexes.push(candidateIndex);
        recordDecision(candidateIndex, source, "kept-undated", "none", null);
        continue;
      }
      stats.droppedUndatedCount += 1;
      tallyUndatedDrop(source);
      recordDecision(candidateIndex, source, "dropped-undated", "none", null);
      continue;
    }
    stats.unknownDateCount += 1;
    kept.push({ ...source, dateVerified: false });
    keptCandidateIndexes.push(candidateIndex);
    recordDecision(candidateIndex, source, "kept-undated", "none", null);
  }
  // Assembled at each return, after any wipe rewrites below.
  const buildDecisions = () => decisionRecords.filter(
    (decision): decision is OriginSourceFreshnessDecision => Boolean(decision),
  );
  // fresh_general asserts currency, so an answer may not rest on undated
  // sources alone; price/policy pages (official product/policy pages are
  // commonly undated) may, and are flagged via freshnessVerified instead.
  // Measure C narrows this wipe the same way as the strict drop above:
  // with the exemption on, official-tier undated sources may carry a
  // fresh_general pool (their currency is schedule-based, above), while
  // unofficial undated sources still cannot carry one alone.
  if (questionType === "fresh_general" && stats.verifiedFreshCount === 0 && kept.length > 0) {
    if (options?.officialUndatedExempt) {
      const officialKept = kept.filter((source) => source.authorityTier === "official");
      const droppedHere = kept.length - officialKept.length;
      if (droppedHere > 0) {
        stats.droppedUndatedCount += droppedHere;
        stats.unknownDateCount -= droppedHere;
        for (const [keptIndex, source] of kept.entries()) {
          if (source.authorityTier !== "official") {
            tallyUndatedDrop(source);
            recordDecision(keptCandidateIndexes[keptIndex] ?? -1, source, "dropped-undated", "none", null);
          }
        }
      }
      return { kept: officialKept, stats, dropTallies, decisions: buildDecisions() };
    }
    stats.droppedUndatedCount += stats.unknownDateCount;
    for (const [keptIndex, source] of kept.entries()) {
      tallyUndatedDrop(source);
      recordDecision(keptCandidateIndexes[keptIndex] ?? -1, source, "dropped-undated", "none", null);
    }
    return { kept: [], stats, dropTallies, decisions: buildDecisions() };
  }
  return { kept, stats, dropTallies, decisions: buildDecisions() };
}

/* ------------------------------------------------------------------ */
/* Source selection (§2.3: dedupe domains, official first, top 3-5)    */
/* ------------------------------------------------------------------ */

/**
 * Disposition of the candidates source selection did not adopt
 * (observation completion, SEARCH_RELIABILITY_95_PLAN_2026-11-24 案1).
 * Selection was the one pipeline stage with no record at all: a
 * candidate that passed the freshness gate could vanish here — a
 * duplicate of an adopted URL, a second hit from an adopted domain,
 * or simply beyond the packet limit — indistinguishable from never
 * having arrived. The reasons are counted in the order the selection
 * applies them; once the packet is full, every remaining candidate
 * counts as overLimit (the binding constraint, exactly where the
 * selection loop stops).
 */
export interface OriginSearchSelectionObservation {
  selectedCount: number;
  droppedMissingIdentityCount: number;
  droppedDuplicateUrlCount: number;
  droppedDuplicateDomainCount: number;
  droppedOverLimitCount: number;
}

export function selectOriginSearchSources<T extends OriginSearchSource>(
  candidates: readonly T[],
  limit = MAX_SELECTED_SOURCES,
): T[] {
  return selectOriginSearchSourcesWithObservation(candidates, limit).selected;
}

/**
 * Deterministic signals of a data-table page (remeasure diagnosis
 * 2026-11-26, measure 2-1): an official release exists as a summary
 * page, where the value is stated in prose, and as table pages,
 * where it sits inside a grid. The extract stage reads a bounded
 * head of the page and the downstream stages need the value as a
 * sentence, so a table page can never serve a statistics question
 * the way its summary page can — yet nothing in the tier / provider
 * score / recency order knew the difference, and the GDP pool
 * adopted the time-series table over the release summary. The
 * signal is the publisher's own page vocabulary (time-series table
 * / time series / data list), read from the title, then the URL.
 */
const DATA_TABLE_PAGE_SIGNALS: readonly string[] = ["時系列表", "時系列", "データ一覧"];

export function isDataTablePage(source: Pick<OriginSearchSource, "title" | "url">): boolean {
  const title = (source.title ?? "").normalize("NFKC");
  if (DATA_TABLE_PAGE_SIGNALS.some((signal) => title.includes(signal))) return true;
  const url = (source.url ?? "").toLowerCase();
  return DATA_TABLE_PAGE_SIGNALS.some((signal) => url.includes(signal));
}

export function selectOriginSearchSourcesWithObservation<T extends OriginSearchSource>(
  candidates: readonly T[],
  limit = MAX_SELECTED_SOURCES,
  options?: {
    editionDateFallback?: boolean;
    /**
     * Step 1 of the §47(a) recency widening (2026-12-03): when a
     * source carries no provider date and no edition in its title,
     * the publication date its own text states (title + excerpt)
     * is the recency key, read by the same stated-date reader the
     * freshness gate trusts. Gated on the official routing switch
     * like the edition fallback. This is what makes the
     * supersession challenge work among text-dated candidates:
     * production PV-2's boj.or.jp candidates were all undated in
     * provider metadata, so every recency key tied at 0 and the
     * challenge could never fire. retrievedAtMs is the request's
     * clock, for the stated-date reader's future tolerance.
     */
    statedDateRecency?: boolean;
    retrievedAtMs?: number;
    officialSubRanking?: boolean;
    /**
     * The edition the matched topic's publication schedule says
     * must already exist (round-4 measures 3-6 + 4-2). Read only
     * under officialSubRanking; absent outside the official
     * routing case, where the order is unchanged.
     */
    expectedEdition?: OriginOfficialEdition | null;
    /**
     * Per-article diversity for Wikipedia (DR-P17): set only when
     * the question enumerates entities and requests data attributes
     * — the comparison shape whose entities each need their own
     * article. Every other question keeps the one-per-domain rule,
     * under which a single topic's top hit wins its domain's slot.
     */
    perArticleWikipedia?: boolean;
    /**
     * The category noun of a superlative name question (DR-P81
     * shape), or null for every other question. When set, a source
     * whose own text STATES a superlative about the category (最大
     * / 最も / 一番 … plus the category noun) outranks one that
     * merely sits higher in the provider's order: the merged
     * retrieval pool for 「日本で一番大きい湖」 holds the answer
     * article （琵琶湖, whose snippet states 日本最大） below the
     * selection limit, under generic overview articles that state
     * nothing — measured live 2026-12-10, after the retrieval
     * depth fix let it into the pool at all. Stating is a
     * selection key only: a QUALIFIED superlative （火山性の堰止湖
     * では最大） earns the same key, and telling the qualified
     * claims from the answer stays the synthesis' and the name
     * verification's job, exactly as DR-P83 left it.
     */
    superlativeCategory?: string | null;
    /**
     * A rank-order question （大きい順 / 高い順 / ランキング…):
     * the list page that states the whole ranking
     * （日本の湖沼一覧 / 日本の山一覧（高さ順）) outranks
     * individual/out-of-scope articles in selection.
     * Production Q1 (2027-01-02) kept 日本の湖沼一覧 in the
     * pool but dropped it at selection (duplicate-domain /
     * over-limit) behind 五大湖・桧原湖・氷底湖, so the
     * deterministic rank reader never saw the table.
     */
    rankOrderQuestion?: boolean;
    /**
     * The planned topics' own release-page URLs (DR-P29, register
     * §39): the deterministic pages the official routing itself
     * fetched because they are where the topic's value is
     * published. Read only under officialSubRanking. A release
     * page is identified by URL identity, not by anything the page
     * says — its candidate record carries the topic's release
     * name as its title, so neither the edition key nor the
     * provider score can speak for it, and without this key a
     * same-domain search hit (a publication-schedule PDF, a
     * portal page) took the domain's single slot and the value
     * page was selected out of its own packet (the S2
     * unemployment false abstention, production 2182ec81).
     */
    releasePageUrls?: ReadonlySet<string>;
    /**
     * §74 / §54 (2026-12-04 adjudication): rank by the source's
     * ROLE for value questions — a decision/publication document
     * above commentary, commentary above the minutes archive,
     * and an index/schedule page last. Production RM-2 selected
     * the BOJ's meeting-schedule index as the domain's sole
     * representative while the decision documents fell to the
     * per-domain cap: the sort could not tell a document that
     * STATES the value from a page that merely points at
     * documents. Because the diversity walk consumes this order,
     * the role key also decides which same-domain page survives
     * the cap. Gated like the other routing refinements.
     */
    sourceRoleRanking?: boolean;
  },
): { selected: T[]; observation: OriginSearchSelectionObservation } {
  const seenUrls = new Set<string>();
  const unique: T[] = [];
  let droppedMissingIdentityCount = 0;
  let droppedDuplicateUrlCount = 0;
  for (const source of candidates) {
    if (!source.title || !source.url) {
      droppedMissingIdentityCount += 1;
      continue;
    }
    const key = source.url.split("#")[0];
    if (seenUrls.has(key)) {
      droppedDuplicateUrlCount += 1;
      continue;
    }
    seenUrls.add(key);
    unique.push(source);
  }
  // The recency key (follow-up measure 2b): the provider date when
  // the source carries one; otherwise — only under the official
  // routing switch — the EDITION the source's title states, at its
  // reference month's start. A statistics release's currency is
  // its edition, and providers return publication pages with no
  // publishedAt at all: without the fallback, two editions of the
  // same release tied at 0 and the provider's stale-first order
  // decided which one the packet led with (production F-05).
  const recencyMs = (source: T): number => {
    if (source.publishedAt) {
      const ms = Date.parse(source.publishedAt);
      if (Number.isFinite(ms)) return ms;
    }
    if (options?.editionDateFallback) {
      const edition = parseOriginOfficialEdition(source.title);
      if (edition) return Date.UTC(edition.year, edition.month - 1, 1);
    }
    // §47(a): the stated date in the source's own text is the
    // last recency fallback. A BOJ statement's excerpt states its
    // meeting date even when Tavily returns no publishedAt; without
    // this, statement and minutes tie at 0 and provider score
    // decides the domain's slot. Gated on the same switch as the
    // edition fallback; the clock comes from the caller.
    if (options?.statedDateRecency && options?.retrievedAtMs !== undefined) {
      const statedMs = extractStatedPublicationMs(
        `${source.title}\n${source.excerpt}`,
        options.retrievedAtMs,
      );
      if (statedMs !== null) return statedMs;
    }
    return 0;
  };
  // Official sub-ranking (remeasure diagnosis 2026-11-26, measures
  // 2-1 and 3-1; only under the official routing switch, like the
  // edition fallback above): WITHIN the official tier — the tier
  // itself never changes — distinctions the old order was blind
  // to. A regional (prefectural) publication ranks below the
  // national one whenever a national official source is in the
  // pool at all: a prefectural bureau's figure is not the national
  // value, however fresh or well-scored its page is. And a
  // data-table page ranks below the release's summary page: the
  // value sits in a grid there, unreachable as a sentence. The
  // regional key outweighs the table key (a regional summary still
  // ranks below a national table page — authority first, page
  // kind second). Because extract targets are the head of this
  // order, the sub-ranking also decides what gets extracted.
  //
  // Edition key (round-4 diagnosis 2026-11-27, measures 3-6 +
  // 4-2): the old order had NO key for the edition (the reference
  // period) at all — the freshness gate judges the PUBLICATION
  // date and never looks at the period a release reports, and
  // providerScore outranked recency, so a superseded edition of
  // the same release could take its domain's single slot and the
  // pool's head (the GDP pool led with the previous quarter's
  // page; the unemployment pool's annual summary outscored the
  // monthly release page). When the caller names the expected
  // edition — the lower bound the topic's publication schedule
  // guarantees exists — the sub-ranking reads each official
  // source's own edition (title, then URL, the assessment's
  // reading) against it:
  //  - an edition AT or past the expected one (the expected
  //    edition is a schedule lower bound, so a newer one is the
  //    actual latest) takes a −4 bonus: the top of the
  //    sub-ranking, above providerScore — a confirmed current
  //    release is never beaten for its slot by an annual or index
  //    page, however the provider scored it (measure 3-6);
  //  - an edition READABLY OLDER than expected takes +1: a real
  //    demotion, kept at the data-table key's weight and below
  //    the regional key's, exactly as measure 4-2 bounds it — the
  //    stale page is demoted, not buried, and the freshness gate
  //    (publication-date based, other question classes' premise)
  //    is untouched;
  //  - an UNREADABLE edition is neutral (0): an unknown vintage
  //    is not a stale one, the same discipline as the packet's
  //    edition rule — the annual summary still loses to a
  //    confirmed current release through the −4 bonus alone.
  const hasNationalOfficial = options?.officialSubRanking
    ? unique.some(
      (source) => source.authorityTier === "official" && !isRegionalOfficialSource(source),
    )
    : false;
  const officialSubRank = (source: T): number => {
    if (!options?.officialSubRanking || source.authorityTier !== "official") return 0;
    let rank = 0;
    // DR-P29: the topic's own release page takes the top of the
    // sub-ranking, above the edition bonus — it is the page the
    // routing fetched precisely because the value is published
    // there, so within its domain it outranks any search hit,
    // and the one-per-domain rule then drops the search hits
    // instead of the value page.
    if (options?.releasePageUrls?.has(source.url.split("#")[0])) {
      rank -= 8;
      // Headline-pool slice (2027-01-02, build 4568857c): a topic
      // may carry two release pages on one domain — the results
      // (index) page plus its summary document (Labour Force
      // Survey: tsuki/index.html + tsuki/pdf/gaiyou.pdf, both
      // stat.go.jp). Both took the same -8, so pool order decided
      // the domain's single slot and the index page, whose
      // excerpt states no usable headline sentence, won over the
      // summary that states the figure; the official headline
      // then could not form even when both pages were fetched.
      // The summary document (the curated .pdf release page)
      // ranks one step above the index page within the release
      // pages; non-release same-domain hits still lose the slot
      // exactly as DR-P29 fixed.
      if (/\.pdf(?:[?#]|$)/i.test(source.url)) rank -= 1;
    }
    const expectedEdition = options?.expectedEdition ?? null;
    if (expectedEdition) {
      const edition = parseOriginOfficialEdition(source.title)
        ?? parseOriginOfficialEdition(source.url);
      if (edition && edition.sortKey >= expectedEdition.sortKey) rank -= 4;
      else if (edition) rank += 1;
    }
    if (hasNationalOfficial && isRegionalOfficialSource(source)) rank += 2;
    if (isDataTablePage(source)) rank += 1;
    return rank;
  };
  const sourceRoleRank = (source: T): number => {
    if (!options?.sourceRoleRanking) return 0;
    switch (classifyRecoverySourceRole(source.title ?? "", source.authorityTier)) {
      case "decision-release": return 0;
      case "briefing": return 1;
      case "major-report": return 2;
      case "unknown": return 3;
      case "minutes-archive": return 4;
      case "index-page": return 6;
    }
  };
  const SUPERLATIVE_STATING_PATTERN = /(?:最大|最も|一番|最高|最長|最深|最速|最古|最小|最低|最短)/;
  const superlativeStatingRank = (source: T): number => {
    const category = options?.superlativeCategory;
    if (!category) return 0;
    const text = `${source.title}\n${source.excerpt}`;
    return SUPERLATIVE_STATING_PATTERN.test(text) && text.includes(category) ? -1 : 0;
  };
  const rankListPageRank = (source: T): number =>
    options?.rankOrderQuestion && isRankListPageTitle(source.title) ? -1 : 0;
  const sorted = [...unique].sort((a, b) => {
    const tierDiff = ORIGIN_TIER_WEIGHT[b.authorityTier] - ORIGIN_TIER_WEIGHT[a.authorityTier];
    if (tierDiff !== 0) return tierDiff;
    const subRankDiff = officialSubRank(a) - officialSubRank(b);
    if (subRankDiff !== 0) return subRankDiff;
    const roleDiff = sourceRoleRank(a) - sourceRoleRank(b);
    if (roleDiff !== 0) return roleDiff;
    const rankListDiff = rankListPageRank(a) - rankListPageRank(b);
    if (rankListDiff !== 0) return rankListDiff;
    const statingDiff = superlativeStatingRank(a) - superlativeStatingRank(b);
    if (statingDiff !== 0) return statingDiff;
    const scoreDiff = (b.providerScore ?? 0) - (a.providerScore ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return recencyMs(b) - recencyMs(a);
  });
  const selected: T[] = [];
  let droppedDuplicateDomainCount = 0;
  let droppedOverLimitCount = 0;
  // The diversity unit is the domain — except, under the caller's
  // per-article option (DR-P17 / Q18-01), for Wikipedia, whose unit
  // becomes the ARTICLE: every article is an independent source with
  // its own data, and an enumerated comparison question ("compare
  // the population and area of Tokyo, Osaka and Nagoya") needs
  // several of them at once. The one-per-domain rule capped the
  // encyclopedia at a single article, so such a question was
  // unservable however good the retrieval was. The option is scoped
  // to that question shape; every other question — and every other
  // domain — keeps the one-per-domain rule unchanged, under which a
  // single topic's top hit wins the domain's slot over a
  // more recently revised sub-article.
  const diversityKey = (source: T): string => {
    if (!source.domain) return "";
    if (options?.perArticleWikipedia && /(^|\.)wikipedia\.org$/.test(source.domain)) {
      try {
        return `${source.domain}${new URL(source.url).pathname}`;
      } catch {
        return source.domain;
      }
    }
    return source.domain;
  };
  // DR-P35 (register §47): within one diversity key, the survivor
  // is not automatically the sort's first member. The sort keys
  // (tier, official sub-rank, provider score) cannot say WHICH of
  // a domain's pages states the current value, and for a
  // current-value question a materially newer same-domain
  // publication is the one that can carry it: production SP-BOJ
  // (e1b62af6) kept boj.or.jp's June meeting-minutes PDF over the
  // October policy statement, because the PDF sorted first on
  // provider score while every recency key sat unused below it.
  // The challenge is deliberately bounded, because "newer" is not
  // always "superseding":
  //  - the official sub-rank still decides first, so the DR-P29
  //    release page (−8) keeps its slot against any newer
  //    same-domain hit;
  //  - Wikipedia candidates never challenge and are never
  //    challenged on recency: their publishedAt is a revision
  //    timestamp, and a recently edited sub-article does not
  //    supersede the main article (the pinned rule — selection
  //    keeps the search engine's top hit of the domain, not the
  //    most recently revised page);
  //  - the recency gap must be at least SUPERSESSION_WINDOW_MS:
  //    publications days apart on one domain are sibling pages of
  //    the same cycle (iPhone 17 and 17 Pro, a day apart), where
  //    the provider's relevance order is the better judge; a gap
  //    of four weeks or more is a successive edition or statement,
  //    where the older one is superseded by construction.
  // Where no date is readable at all the recency keys tie and the
  // sorted order decides, exactly as before. The drop accounting
  // is unchanged: a group of N still contributes N−1
  // duplicate-domain drops and one selection.
  const SUPERSESSION_WINDOW_MS = 28 * 24 * 60 * 60 * 1000;
  const survivorIndexByKey = new Map<string, number>();
  for (let index = 0; index < sorted.length; index += 1) {
    const source = sorted[index];
    const key = diversityKey(source);
    if (!key) continue;
    const current = survivorIndexByKey.get(key);
    if (current === undefined) {
      survivorIndexByKey.set(key, index);
      continue;
    }
    const currentSource = sorted[current] as T;
    const subRankDiff = officialSubRank(source) - officialSubRank(currentSource);
    if (subRankDiff < 0) {
      survivorIndexByKey.set(key, index);
      continue;
    }
    if (
      subRankDiff === 0
      && source.providerId !== "wikipedia"
      && currentSource.providerId !== "wikipedia"
      && recencyMs(source) - recencyMs(currentSource) >= SUPERSESSION_WINDOW_MS
    ) {
      survivorIndexByKey.set(key, index);
    }
  }
  for (let index = 0; index < sorted.length; index += 1) {
    const source = sorted[index];
    const key = diversityKey(source);
    if (key && survivorIndexByKey.get(key) !== index) {
      droppedDuplicateDomainCount += 1;
      continue;
    }
    selected.push(source);
    if (selected.length >= limit) {
      droppedOverLimitCount = sorted.length - index - 1;
      break;
    }
  }
  return {
    selected,
    observation: {
      selectedCount: selected.length,
      droppedMissingIdentityCount,
      droppedDuplicateUrlCount,
      droppedDuplicateDomainCount,
      droppedOverLimitCount,
    },
  };
}

/**
 * The extract targets (round-3 measure 2-3,
 * ANSWER_STATISTICS_ROUND3_DIAGNOSIS_2026-11-26): the head of the
 * adopted pool, at most MAX_EXTRACT_URLS — with one guarantee for
 * the statistical + official case. The GDP re-measurement adopted
 * the release's summary page yet the packet still ran on snippet
 * fragments: whether the summary's BODY text arrives depends on
 * the extract stage reaching it, and the head of the pool is not
 * by construction the release summary — the publisher's index and
 * portal pages (also national official, also not data-table
 * pages) compete for the same two slots on provider score. So one
 * slot is reserved for the release summary: among the pool's
 * national official pages that are not data-table pages (the
 * summary shape, read with the same negative signal as the
 * sub-ranking, measure 2-1), the page that reads as the release's
 * own summary — its title states an edition (the monthly
 * publishers' form), or it is titled 結果の概要 (the quarterly
 * publishers' form: a GDP release's edition is a period, not a
 * 月分） — takes the reserved slot ahead of index and portal
 * pages, which name the release series but never an edition or a
 * result summary; with no such page in the pool, the topmost
 * non-table national official takes it, exactly as measure 2-3
 * states.
 * Data-table pages keep their demoted place: the guarantee never
 * promotes one, and outside the statistical + official case the
 * targets are the pool's head exactly as before.
 */
export function selectOriginSearchExtractTargets<T extends OriginSearchSource>(
  selected: readonly T[],
  statisticalOfficialExtract: boolean,
): T[] {
  const targets = selected.slice(0, MAX_EXTRACT_URLS);
  if (!statisticalOfficialExtract) return targets;
  const summaryCandidates = selected.filter(
    (source) =>
      source.authorityTier === "official"
      && !isRegionalOfficialSource(source)
      && !isDataTablePage(source),
  );
  const guaranteed =
    summaryCandidates.find(
      (source) =>
        parseOriginOfficialEdition(source.title) !== null
        || source.title.includes("結果の概要"),
    )
    ?? summaryCandidates[0];
  if (!guaranteed || targets.includes(guaranteed)) return targets;
  return [...targets.slice(0, MAX_EXTRACT_URLS - 1), guaranteed];
}

/* ------------------------------------------------------------------ */
/* Route execution                                                     */
/* ------------------------------------------------------------------ */

interface RouteResult {
  sources: OriginSearchSource[];
  errored: boolean;
  /**
   * The HTTP status of the route's provider failure, when the
   * failure carries one (observation, Tavily-resilience measure
   * 対策4): the route result is where a provider's 429 first
   * becomes visible to the orchestrator, and the status is what
   * distinguishes an approaching quota exhaustion from any other
   * provider failure. Absent on success and on failures that carry
   * no status (timeouts, network errors).
   */
  errorStatus?: number;
  /**
   * Candidates the route's relevance screen dropped before the gate
   * (the routes whose providers run a screen: Tavily and Wikipedia).
   * Absent on a cache hit: the cached set is already the post-screen
   * candidate set, so there is nothing new to count.
   */
  screenedOutCount?: number;
  /**
   * Domain / tier tallies of the screen drops (routes whose providers
   * report them: Tavily and Wikipedia). Same cache-hit absence as the
   * count above.
   */
  screenedOutDomainCounts?: Readonly<Record<string, number>>;
  screenedOutTierCounts?: Readonly<Record<OriginSourceAuthorityTier, number>>;
  /** Titles of the screen drops (§74 observation fix). Same cache-hit absence. */
  screenedOutTitles?: readonly { domain: string; title: string; url: string }[];
  /**
   * The route's screen-annihilation rescue set (DR-P33): the
   * provider's top screened-out candidates, adopted by the
   * orchestrator only when the post-screen pool across every
   * route is empty. Absent on a cache hit, like the tallies.
   */
  rescuedCandidates?: OriginSearchSource[];
}

/**
 * Cache-save condition for candidate sets (recon 2026-11-15, I-6): a
 * set that came back empty — the provider found nothing usable, or the
 * relevance screen dropped every candidate — is never cached. Pinning
 * it for the TTL would repeat the same failure on every identical
 * re-ask inside the window instead of letting retrieval retry. A
 * non-empty ("normal") set is cached exactly as before, preserving the
 * quota-saving effect of the cache.
 */
function cacheableCandidateSet(sources: readonly OriginSearchSource[]): boolean {
  return sources.length > 0;
}

async function cachedCandidates(
  deps: ResolvedDeps,
  cacheKey: string,
  ttlMs: number,
  load: () => Promise<OriginSearchSource[]>,
  shouldCache: (sources: readonly OriginSearchSource[]) => boolean = () => true,
  bypassCacheRead = false,
): Promise<RouteResult> {
  // A bypassed read still writes: the fresh result replaces the
  // cached set for later asks (the official retry below is the one
  // caller — it exists because the cached/first-pass set was
  // judged insufficient, so serving that set back would make the
  // retry a no-op).
  if (!bypassCacheRead) {
    const cached = deps.cache.get<OriginSearchSource[]>(cacheKey, deps.now());
    if (cached) return { sources: cached, errored: false };
  }
  try {
    const sources = await load();
    if (shouldCache(sources)) deps.cache.set(cacheKey, sources, ttlMs, deps.now());
    return { sources, errored: false };
  } catch (error) {
    const errorStatus = error instanceof OriginSearchProviderError ? error.status : undefined;
    return {
      sources: [],
      errored: true,
      ...(errorStatus !== undefined ? { errorStatus } : {}),
    };
  }
}

async function runTavilyRoute(
  deps: ResolvedDeps,
  query: string,
  topic: "general" | "news",
  timeRange: "day" | "week" | "month" | "year" | null,
  timeoutMs: number,
  includeDomains?: readonly string[],
  routeOptions?: { bypassCache?: boolean },
): Promise<RouteResult> {
  // Domain-restricted runs (official-source routing, measure B) get
  // their own cache entries: the restricted candidate set is a
  // different result from the unrestricted one for the same query,
  // and sharing the key would serve whichever ran first for both.
  const domainKey = includeDomains && includeDomains.length > 0
    ? `:domains=${[...includeDomains].sort().join(",")}`
    : "";
  const cacheKey = `cand:tavily:${topic}:${timeRange ?? "none"}${domainKey}:${query.toLowerCase()}`;
  let screenedOutCount = 0;
  let screenedOutDomainCounts: Readonly<Record<string, number>> | undefined;
  let screenedOutTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>> | undefined;
  let screenedOutTitles: readonly { domain: string; title: string; url: string }[] | undefined;
  let rescuedCandidates: OriginSearchSource[] | undefined;
  const result = await cachedCandidates(
    deps,
    cacheKey,
    ORIGIN_SEARCH_CACHE_TTL_MS.search,
    async () => {
      const outcome = await searchTavilySources(query, {
        fetchImpl: deps.fetchImpl,
        timeoutMs,
        apiKey: tavilyApiKey(deps),
        topic,
        timeRange,
        ...(includeDomains && includeDomains.length > 0 ? { includeDomains } : {}),
      });
      deps.counter.record("tavily", outcome.creditsUsed, deps.now());
      screenedOutCount = outcome.screenedOutCount;
      screenedOutDomainCounts = outcome.screenedOutDomainCounts;
      screenedOutTierCounts = outcome.screenedOutTierCounts;
      screenedOutTitles = outcome.screenedOutTitles;
      rescuedCandidates = outcome.rescuedCandidates;
      return outcome.sources;
    },
    cacheableCandidateSet,
    routeOptions?.bypassCache ?? false,
  );
  return {
    ...result,
    screenedOutCount,
    ...(screenedOutDomainCounts ? { screenedOutDomainCounts } : {}),
    ...(screenedOutTierCounts ? { screenedOutTierCounts } : {}),
    ...(screenedOutTitles ? { screenedOutTitles } : {}),
    ...(rescuedCandidates && rescuedCandidates.length > 0 ? { rescuedCandidates } : {}),
  };
}

async function runGdeltRoute(deps: ResolvedDeps, query: string, timeoutMs: number): Promise<RouteResult> {
  return cachedCandidates(
    deps,
    `cand:gdelt:${query.toLowerCase()}`,
    ORIGIN_SEARCH_CACHE_TTL_MS.news,
    () => searchGdeltHeadlines(query, { fetchImpl: deps.fetchImpl, timeoutMs }),
    cacheableCandidateSet,
  );
}

/**
 * One planned release-page fetch (measure 5-3c): a URL from the
 * topic table plus the title its candidate carries — the topic's
 * release (publication) name, the same string the official queries
 * name the release by. Tavily extract returns body text only (no
 * page title), and the publication name is the truthful label for
 * the publisher's own release page; nothing per-edition is ever
 * written into it.
 */
interface OfficialReleasePageTarget {
  url: string;
  title: string;
}

/**
 * One planned release-INDEX fetch (measure 5-3c, link-follow
 * variant): the topic's persistent index page, the anchor text to
 * follow, the domains the followed target must stay inside, and
 * the title the followed candidate carries (the topic's release
 * name, as for a direct release page).
 */
interface OfficialReleaseIndexTarget {
  url: string;
  linkText: string;
  domains: readonly string[];
  title: string;
}

/**
 * A curated official page's raw HTML, capped: the link scan (index
 * pages) and the body-text reduction (release pages) both work on
 * the document itself, not an extract — Tavily's text format drops
 * hrefs, so the extract route cannot resolve links — and the cap
 * only bounds a pathological page.
 */
const MAX_KEYLESS_PAGE_HTML_CHARS = 512_000;

/**
 * The byte-side companion of the character cap: at most 3 bytes
 * per character in any supported encoding (UTF-8 Japanese is
 * exactly 3), so this many bytes always holds a full cap of
 * characters. A multibyte character split at the boundary decodes
 * to one replacement character at the very end — beyond the
 * value-bearing head of any real page, and the character cap
 * still applies after decoding.
 */
const MAX_KEYLESS_PAGE_HTML_BYTES = MAX_KEYLESS_PAGE_HTML_CHARS * 3;

/**
 * Read a keyless-fetch response as HTML in the charset the page
 * declares (decodeOriginPageHtml): byte access when the fetch
 * offers it, the `text()` read otherwise (test doubles and any
 * implementation without byte access keep the old behavior —
 * their bodies are already strings).
 */
async function readKeylessPageHtml(response: OriginSearchFetchResponse): Promise<string> {
  if (typeof response.arrayBuffer === "function") {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return decodeOriginPageHtml(
      bytes.subarray(0, MAX_KEYLESS_PAGE_HTML_BYTES),
      response.headers?.get("content-type"),
    );
  }
  return response.text();
}

/**
 * Fetch a curated official page's HTML directly (keyless GET of a
 * fixed URL from the topic table — no user text is ever sent).
 * Used for the release index pages (measure 5-3c, link-follow
 * variant) and, since the Tavily-resilience measure (round-8
 * diagnosis 対策3), for the release pages themselves. The body
 * is decoded with its declared charset — the Labour Force Survey
 * monthly page is Shift_JIS, and a UTF-8 read garbled its value
 * sentence out of the candidate text. Fail-soft by contract:
 * any failure resolves to null.
 */
async function fetchKeylessPageHtml(
  deps: ResolvedDeps,
  url: string,
  timeoutMs: number,
): Promise<string | null> {
  // Single-egress B3: no default sender; without an injected
  // gateFetch('search') this fail-soft fetch resolves to null.
  const fetchImpl = deps.fetchImpl;
  if (typeof fetchImpl !== "function") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) return null;
    const html = await readKeylessPageHtml(response);
    return html.trim() ? html.slice(0, MAX_KEYLESS_PAGE_HTML_CHARS) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The link-follow variant of the release-page fetch (measure
 * 5-3c): for each index target, fetch the index page, resolve its
 * named link one hop (resolveOriginReleaseIndexLink), and fetch
 * the followed pages through the same deterministic-candidate
 * path as direct release pages, so the candidates are shaped
 * identically. Any failure — index unreachable, link absent,
 * target outside the topic's domains, page fetch failure —
 * resolves to no candidates for that target, never to an error
 * (fail soft: the pool keeps exactly what the searches brought).
 * `onFollowAttempted` fires once per followed page whose fetch
 * is about to be attempted, so the caller writes the issued
 * record in the same discipline as the direct fetch.
 */
async function fetchFollowedReleasePageCandidates(
  deps: ResolvedDeps,
  targets: readonly OfficialReleaseIndexTarget[],
  timeoutMs: number,
  onFollowAttempted: (url: string) => void,
): Promise<OfficialReleasePageFetchOutcome> {
  const followedTargets: OfficialReleasePageTarget[] = [];
  for (const target of targets) {
    const html = await fetchKeylessPageHtml(deps, target.url, timeoutMs);
    if (!html) continue;
    const followed = resolveOriginReleaseIndexLink(html, target.url, target.linkText, target.domains);
    if (!followed) continue;
    followedTargets.push({ url: followed, title: target.title });
  }
  if (followedTargets.length === 0) return { sources: [], tavilyRateLimitCount: 0 };
  for (const target of followedTargets) onFollowAttempted(target.url);
  return fetchOfficialReleasePageCandidates(deps, followedTargets, timeoutMs);
}

/**
 * The outcome of a deterministic release-page fetch: the
 * candidates it produced, and the Tavily 429s its extract
 * fallback met (対策4 observation — the fallback is a Tavily
 * call, so its rate limits belong in the request's count).
 */
interface OfficialReleasePageFetchOutcome {
  sources: OriginSearchSource[];
  tavilyRateLimitCount: number;
}

/**
 * One release page's body text by direct keyless GET
 * (Tavily-resilience measure, round-8 diagnosis 対策3): the same
 * capped, timed GET the index fetch uses, with the HTML reduced
 * to plain text in the extract route's shape. A PDF target is
 * not readable this way — its bytes are not HTML and decode to
 * no usable text — so the magic header is checked and the
 * target is left to the extract fallback below. Fail-soft by
 * contract: any failure resolves to null.
 */
/**
 * Headline-pool slice (2027-01-02, build 4568857c): the text
 * window for a deterministic release page and for the statistical
 * official extract stage. The default 2000-char window keeps
 * value-bearing sentences in document order, and a statistics
 * release states many numeric sentences before the asked figure
 * （就業者数・就業率 precede 完全失業率）, so the headline
 * sentence was windowed out of the very document fetched to
 * state it. These pages are fixed official URLs (or the adopted
 * official source of a statistical question), so the wider
 * window is bounded and carries no user text.
 */
const OFFICIAL_RELEASE_TEXT_WINDOW_CAP = 6000;

async function fetchDirectReleasePageText(
  deps: ResolvedDeps,
  url: string,
  timeoutMs: number,
): Promise<string | null> {
  const html = await fetchKeylessPageHtml(deps, url, timeoutMs);
  if (!html) return null;
  if (/^\s*%PDF/.test(html)) return null;
  const text = extractOriginPageText(html, OFFICIAL_RELEASE_TEXT_WINDOW_CAP);
  return text ? text : null;
}

/**
 * Fetch the planned topics' release pages (measure 5-3c, design
 * memo §2.3) and shape their body texts as ordinary candidates:
 * same fields, same tier classification by domain, no provider
 * date (neither fetch reports one — the freshness gate judges
 * the page by the date its own text states, or as
 * official-undated, exactly like an undated search candidate).
 *
 * Tavily-resilience form (round-8 diagnosis 対策3): the body
 * text comes FIRST from a keyless direct GET of the publisher's
 * own page — the deterministic candidate must not die with the
 * search provider, as it did when the Tavily monthly credits
 * ran out and every statistical question refused at once. Only
 * the pages the direct GET cannot read (the summary PDF is the
 * standing case) fall back to Tavily extract, and that fallback
 * stays inside the provider's own disciplines: it is attempted
 * only while the provider's access — evidence, key, monthly
 * self cap — allows this one batched call, and its credits are
 * recorded exactly as before. Fail-open by contract: any
 * failure — HTTP, extraction, an empty page — resolves to no
 * candidates for that page, never to an error of the whole
 * grounding.
 */
async function fetchOfficialReleasePageCandidates(
  deps: ResolvedDeps,
  targets: readonly OfficialReleasePageTarget[],
  timeoutMs: number,
): Promise<OfficialReleasePageFetchOutcome> {
  const texts = new Map<string, string>();
  const directResults = await Promise.all(
    targets.map(async (target) => ({
      target,
      text: await fetchDirectReleasePageText(deps, target.url, timeoutMs),
    })),
  );
  const missing: OfficialReleasePageTarget[] = [];
  for (const { target, text } of directResults) {
    if (text) texts.set(target.url, text);
    else missing.push(target);
  }
  let tavilyRateLimitCount = 0;
  if (missing.length > 0) {
    const fallbackAccess = providerAccess("tavily", deps, 1);
    if (fallbackAccess.enabled) {
      try {
        const extract = await extractTavilyPages(
          missing.map((target) => target.url),
          {
            fetchImpl: deps.fetchImpl,
            timeoutMs,
            apiKey: tavilyApiKey(deps),
            windowCap: OFFICIAL_RELEASE_TEXT_WINDOW_CAP,
          },
        );
        if (extract.creditsUsed > 0) deps.counter.record("tavily", extract.creditsUsed, deps.now());
        for (const [url, text] of extract.pages) texts.set(url, text);
      } catch (error) {
        if (error instanceof OriginSearchProviderError && error.status === 429) {
          tavilyRateLimitCount += 1;
        }
        // The fallback is best-effort: the direct texts stand.
      }
    }
  }
  const sources: OriginSearchSource[] = [];
  for (const target of targets) {
    const text = texts.get(target.url);
    if (!text) continue;
    const domain = originDomainOf(target.url);
    sources.push({
      title: target.title,
      url: target.url,
      excerpt: text,
      providerId: "tavily",
      domain,
      authorityTier: classifyOriginDomainTier(domain),
      evidenceLevel: "extracted",
    });
  }
  return { sources, tavilyRateLimitCount };
}

async function runWikipediaRoute(deps: ResolvedDeps, query: string, timeoutMs: number): Promise<RouteResult> {
  let screenedOutCount = 0;
  let screenedOutDomainCounts: Readonly<Record<string, number>> | undefined;
  let screenedOutTierCounts: Readonly<Record<OriginSourceAuthorityTier, number>> | undefined;
  let screenedOutTitles: readonly { domain: string; title: string; url: string }[] | undefined;
  let rescuedCandidates: OriginSearchSource[] | undefined;
  const result = await cachedCandidates(
    deps,
    `cand:wikipedia:${query.toLowerCase()}`,
    ORIGIN_SEARCH_CACHE_TTL_MS.search,
    async () => {
      const outcome = await searchWikipediaSourcesObserved(query, { fetchImpl: deps.fetchImpl, timeoutMs });
      screenedOutCount = outcome.screenedOutCount;
      screenedOutDomainCounts = outcome.screenedOutDomainCounts;
      screenedOutTierCounts = outcome.screenedOutTierCounts;
      screenedOutTitles = outcome.screenedOutTitles;
      rescuedCandidates = outcome.rescuedCandidates;
      return outcome.sources;
    },
    cacheableCandidateSet,
  );
  return {
    ...result,
    screenedOutCount,
    ...(screenedOutDomainCounts ? { screenedOutDomainCounts } : {}),
    ...(screenedOutTierCounts ? { screenedOutTierCounts } : {}),
    ...(screenedOutTitles ? { screenedOutTitles } : {}),
    ...(rescuedCandidates && rescuedCandidates.length > 0 ? { rescuedCandidates } : {}),
  };
}

/**
 * Data attributes a question can request of an enumerated entity
 * (DR-P17 / Q18-01): concrete measurable values that live on the
 * entity's own reference page or statistics release. The list is a
 * lexicon of data nouns, not question shapes — the coverage
 * mechanism below is generic over it.
 */
const COVERAGE_ATTRIBUTE_TERMS: readonly string[] = [
  "人口密度", "人口", "面積", "世帯数", "標高", "水深", "降水量", "気温",
  "長さ", "重さ", "価格", "料金", "予算", "売上高", "件数",
  // Qualitative attributes a service comparison is made of
  // (register §100, Tavily migration 2026-12-06): without them a
  // 「主要3社の特徴を比較」 shape requested no coverage attribute at
  // all and the coverage assessment never armed.
  "特徴", "特長",
];

/**
 * The entities a question enumerates for comparison: a parenthesised
 * list （東京・大阪・名古屋） or a ・-joined run. Deterministic and
 * narrow — one list, 2–6 items of at most 10 characters each — so a
 * passing mention of ・ inside prose never reads as an enumeration.
 */
/** The shared validity test for a candidate entity list: 2–6 short
 * whitespace-free items, none of them an attribute term itself. */
function usableEnumeratedEntityList(items: string[]): string[] | null {
  const cleaned = items.map((item) => item.trim()).filter((item) => item.length >= 1 && item.length <= 10 && !/\s/.test(item));
  if (cleaned.length < 2 || cleaned.length > 6) return null;
  if (cleaned.some((item) => COVERAGE_ATTRIBUTE_TERMS.some((term) => item.includes(term)))) return null;
  return [...new Set(cleaned)];
}

export function extractEnumeratedEntities(message: string): string[] {
  const text = (message ?? "").normalize("NFKC");
  const usable = usableEnumeratedEntityList;
  for (const match of text.matchAll(/[（(]([^（）()]{2,60})[）)]/g)) {
    const found = usable((match[1] ?? "").split(/[・、，,]/));
    if (found) return found;
  }
  for (const match of text.matchAll(/[\p{L}\p{N}]{1,10}(?:・[\p{L}\p{N}]{1,10}){1,5}/gu)) {
    const found = usable(match[0].split("・"));
    if (found) return found;
  }
  return [];
}

/** Meta words that read as list members in prose but name nobody:
 * the article itself, generic collectives, the topic category. */
const DISCOVERY_STOPWORDS: ReadonlySet<string> = new Set([
  "本記事", "記事", "各社", "当社", "他社", "本サイト", "当サイト",
  "サイト", "ページ", "主要サービス", "サービス", "企業", "会社",
  "今回", "以下", "まとめ", "一覧", "比較",
]);

/** Sentence-function tails a 、-run segment absorbs from the prose
 * around a list （…を取り上げ、…）: trimmed before the segment is
 * judged as a name. */
const DISCOVERY_SEGMENT_TAIL =
  /(?:では|には|からは|について|として|において|を取り|を|に|は|が|の|へ|と|や|から|まで|より|です|ます|する|した|される|ので|ため)$/;

function trimDiscoverySegment(segment: string): string {
  let out = segment;
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(DISCOVERY_SEGMENT_TAIL, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Candidate entity names discovered in adopted sources (register
 * §100, unnamed-enumeration coverage): a 「主要3社」 question names
 * no members, so the members have to come from the material the
 * aggregate search already adopted — comparison articles enumerate
 * the providers they compare. Discovery reuses the named-list
 * extractor over titles and excerpts and adds a 、-joined run scan:
 * segments are tail-trimmed, meta words are removed, and when the
 * prose after the list poisons the run (an attribute term in a
 * trailing segment), progressively shorter prefixes are retried so
 * the list itself is salvaged. A candidate the question itself
 * contains is the topic, not a member, and is dropped; shorter
 * fragments of a longer discovered name are dropped in favour of
 * the longer form. Discovery never invents a name: every candidate
 * is a literal run in an adopted source's text.
 */
export function discoverEnumeratedEntitiesFromSources(
  sources: readonly OriginSearchSource[],
  questionText: string,
): string[] {
  const question = (questionText ?? "").normalize("NFKC");
  const collected: string[] = [];
  for (const source of sources) {
    for (const rawText of [source.title ?? "", source.excerpt ?? ""]) {
      const text = rawText.normalize("NFKC");
      collected.push(...extractEnumeratedEntities(text));
      for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}ー・\-]{0,9}(?:、[\p{L}\p{N}][\p{L}\p{N}ー・\-]{0,9}){1,5}/gu)) {
        const segments = match[0].split("、").map(trimDiscoverySegment).filter((segment) => segment.length > 0);
        for (let take = segments.length; take >= 2; take -= 1) {
          const list = usableEnumeratedEntityList(segments.slice(0, take));
          if (list) {
            collected.push(...list.filter((item) => !DISCOVERY_STOPWORDS.has(item)));
            break;
          }
        }
      }
    }
  }
  const unique = [...new Set(collected)]
    .filter((item) => !question.includes(item) && !DISCOVERY_STOPWORDS.has(item))
    .sort((a, b) => b.length - a.length);
  const kept: string[] = [];
  for (const item of unique) {
    if (kept.some((keptItem) => keptItem.includes(item))) continue;
    kept.push(item);
    if (kept.length >= 6) break;
  }
  return kept;
}

/**
 * Coverage judgement for DISCOVERED entities (register §100): a
 * discovered name is a literal substring of the pool that produced
 * it, so a plain containment test would call everything covered.
 * A discovered entity counts as covered only when the pool holds
 * real per-entity material: a source whose TITLE names it (its own
 * page), or a sentence that names it together with a requested
 * attribute AND a value signal (a digit / 円 / ％ — the fee or
 * figure itself, not just the promise of one). The returned
 * records keep the looser diagnostics separate: how many sources
 * carry the name at all, and whether any sentence pairs the name
 * with an attribute.
 */
export function discoveredEntityCoverage(
  selected: readonly OriginSearchSource[],
  entities: readonly string[],
  attributes: readonly string[],
): { uncovered: string[]; records: OriginSearchCoverageEntityObservation[] } {
  const uncovered: string[] = [];
  const records = entities.map((entity) => {
    const needle = entity.normalize("NFKC");
    let adoptedCount = 0;
    let attributeHit = false;
    let valueBacked = false;
    for (const source of selected) {
      const title = (source.title ?? "").normalize("NFKC");
      const excerpt = (source.excerpt ?? "").normalize("NFKC");
      const titleNames = title.includes(needle);
      if (titleNames || excerpt.includes(needle)) adoptedCount += 1;
      if (titleNames) valueBacked = true;
      for (const sentence of excerpt.split(/[。！？\n]+/)) {
        if (!sentence.includes(needle)) continue;
        if (!attributes.some((attribute) => sentence.includes(attribute))) continue;
        attributeHit = true;
        if (/\d|円|％|%/.test(sentence)) valueBacked = true;
      }
    }
    if (!valueBacked) uncovered.push(entity);
    return { entity, adoptedCount, attributeHit };
  });
  return { uncovered, records };
}

/**
 * Classification of one entity's per-company search results
 * (register §100 follow-up, adopted design §2): a result that names
 * the entity is a "single" (its own page / explainer) when the
 * title marks it as such （公式／サービス概要／とは）, a non-list hit
 * next, and a hit inside a roundup list last. The dedicated set is
 * the best two in that priority order; the singles are the extract
 * step's first targets.
 *
 * Fourth design (2026-12-08, Claude Q1): each classified source
 * also records its provenance (origins, keyed by URL) — how the
 * source was attributed to the entity. A source that names the
 * entity ONLY through a contested alias is "contested_only": its
 * dedication is self-referential (a BIZee article titled
 * ライフサポート倶楽部 became Relo Club's dedicated source
 * through the contested name alone), and the binding side gives
 * it no own voice. The other origins keep the previous
 * behaviour; dedicated's other uses are unchanged.
 */
export function classifyComparisonResults(
  sources: readonly OriginSearchSource[],
  entity: DiscoveredComparisonEntity,
): {
  dedicated: OriginSearchSource[];
  singles: OriginSearchSource[];
  origins: ReadonlyMap<string, OriginComparisonClassificationOrigin>;
} {
  const isListTitle = (title: string) => /比較|ランキング|おすすめ|\d+選|まとめ|一覧/.test(title);
  const singles: OriginSearchSource[] = [];
  const hits: OriginSearchSource[] = [];
  const listHits: OriginSearchSource[] = [];
  const origins = new Map<string, OriginComparisonClassificationOrigin>();
  // A result names the entity under any of its forms: the formal
  // name or a registry alias (the corpus speaks in service
  // names — a formal-name-only test discarded a company's own
  // official page whenever the page titled itself by the service
  // name, register §100 second re-measurement).
  const nameForms = [entity.name, ...(entity.aliases ?? [])];
  const keyForms = nameForms.map((form) => comparisonEntityKey(form));
  for (const source of sources) {
    const title = (source.title ?? "").normalize("NFKC");
    const text = `${title} ${(source.excerpt ?? "").normalize("NFKC")}`;
    const compactText = text.replace(/[・\s　]/g, "");
    const namesEntity = nameForms.some((form) => text.includes(form))
      || keyForms.some((key) => key.length > 0 && compactText.includes(key));
    if (!namesEntity) continue;
    const origin = comparisonClassificationOrigin(
      {
        name: entity.name,
        aliases: entity.aliases,
        contestedAliases: entity.contestedAliases,
        officialDomains: entity.officialDomains,
      },
      { title: source.title, url: source.url, excerpt: source.excerpt },
    ) ?? "plain_alias";
    origins.set(source.url.split("#")[0], origin);
    if (isListTitle(title)) listHits.push(source);
    else if (/公式|サービス概要|とは/.test(title)) singles.push(source);
    else hits.push(source);
  }
  return {
    dedicated: [...singles, ...hits, ...listHits].slice(0, 2),
    singles: singles.slice(0, 1),
    origins,
  };
}

/**
 * Per-entity coverage detail over the final adopted selection
 * (register §100): for each entity, how many adopted sources carry
 * it and whether a carrying source also states a requested
 * attribute. Used on the named-enumeration path (title match, the
 * DR-P17 test); discovered entities use discoveredEntityCoverage
 * above, whose test is stricter by necessity.
 */
export function coverageEntityObservations(
  selected: readonly OriginSearchSource[],
  entities: readonly string[],
  attributes: readonly string[],
  includeExcerptMatch: boolean,
): OriginSearchCoverageEntityObservation[] {
  return entities.map((entity) => {
    const needle = entity.normalize("NFKC");
    const carrying = selected.filter((source) => {
      if ((source.title ?? "").normalize("NFKC").includes(needle)) return true;
      return includeExcerptMatch && (source.excerpt ?? "").normalize("NFKC").includes(needle);
    });
    const attributeHit = carrying.some((source) => {
      const text = `${source.title ?? ""}\n${source.excerpt ?? ""}`.normalize("NFKC");
      return attributes.some((attribute) => text.includes(attribute));
    });
    return { entity, adoptedCount: carrying.length, attributeHit };
  });
}

/** The data attributes the question requests, longest terms first
 * so 人口密度 is not double-counted as 人口. */
export function extractRequestedDataAttributes(message: string): string[] {
  const text = (message ?? "").normalize("NFKC");
  const found: string[] = [];
  for (const term of COVERAGE_ATTRIBUTE_TERMS) {
    if (!text.includes(term)) continue;
    if (found.some((kept) => kept.includes(term))) continue;
    found.push(term);
  }
  return found;
}

/** Entities no adopted source's title names (DR-P17 coverage test). */
export function findUncoveredEntities(
  selected: readonly OriginSearchSource[],
  entities: readonly string[],
): string[] {
  const titles = selected.map((source) => (source.title ?? "").normalize("NFKC"));
  return entities.filter((entity) => !titles.some((title) => title.includes(entity)));
}

export async function executeOriginSearchGrounding(
  message: string,
  depsInput: OriginSearchGroundingDeps = {},
): Promise<OriginSearchGroundingOutcome> {
  const deps = resolveDeps(depsInput);
  const startedAtMs = deps.now();
  const classified = classifyOriginSearchQuestion(message);
  // Opt-in reclassification (deps.noSearchFallbackType): only the
  // no_search outcome is rewritten, as the named type over the same
  // minimized query the classifier would have produced. Without the
  // opt-in — and for every signal-bearing question — this is exactly
  // the classifier's own verdict.
  const classification = classified.type === "no_search" && deps.noSearchFallbackType
    ? {
        type: deps.noSearchFallbackType,
        freshness: ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS[deps.noSearchFallbackType],
        query: minimizeOriginSearchQuery(message),
        rule: "no-search-fallback",
      }
    : classified;
  if (classification.type === "no_search" || !classification.freshness) {
    return { kind: "not-applicable", reason: "no-search-needed" };
  }
  const questionType = classification.type;
  const requirement = classification.freshness;
  const query = classification.query;
  const retrievedAt = new Date(startedAtMs).toISOString();
  const emptyStats: OriginSearchGroundingFreshnessStats = {
    verifiedFreshCount: 0,
    unknownDateCount: 0,
    droppedStaleCount: 0,
    droppedUndatedCount: 0,
  };

  if (questionType === "weather") {
    const weather = await fetchOriginWeatherAnswer(message, undefined, depsInput);
    if (weather.ok) {
      return {
        kind: "grounded",
        questionType,
        sources: [{
          title: `${weather.forecast.place}の天気予報（気象庁）`,
          url: weather.forecast.sourceUrl,
          excerpt: weather.text,
          publishedAt: weather.forecast.reportDatetime,
          providerId: "jma",
          domain: "jma.go.jp",
          authorityTier: "official",
          evidenceLevel: "extracted",
          dateVerified: true,
        }],
        providersUsed: ["jma"],
        retrievedAt,
        freshness: { verifiedFreshCount: 1, unknownDateCount: 0, droppedStaleCount: 0, droppedUndatedCount: 0 },
        freshnessVerified: true,
      };
    }
    if (weather.ok === false && weather.reason === "provider-not-enabled") {
      return { kind: "not-applicable", reason: "no-route-enabled" };
    }
    if (weather.ok === false && weather.reason === "provider-error") {
      return { kind: "unavailable", questionType, reason: "provider-error", freshness: emptyStats };
    }
    // place-unknown: the JMA route covers Japan only and resolves
    // places deterministically; a place it cannot resolve (a
    // non-Japanese place, an ambiguous name) is not a weather-route
    // failure — the generic search route below handles the question
    // instead of the weather route guessing a forecast.
  }

  if (questionType === "market") {
    // Dedicated keyless FX route first (Frankfurter), mirroring the
    // weather branch: when the question resolves to a currency pair
    // (and names no non-FX instrument — a mixed question keeps the
    // broader market route below), the ECB-based reference rate is
    // the deterministic answer, including for a named past date,
    // which no quote snapshot can serve. When Frankfurter cannot
    // serve (route disabled, not an FX question, or the provider
    // failed), the existing market flow runs unchanged — never a
    // guessed number.
    const fxInstruments = classification.instruments ?? extractOriginMarketInstruments(message);
    if (fxInstruments.every((instrument) => instrument.kind === "fx")) {
      const fx = await fetchOriginFxAnswer(message, depsInput);
      if (fx.ok) {
        return {
          kind: "grounded",
          questionType,
          sources: [{
            title: "為替レート（Frankfurter）",
            url: FRANKFURTER_SOURCE_URL,
            excerpt: fx.text,
            publishedAt: `${fx.rate.date}T00:00:00Z`,
            providerId: "frankfurter",
            domain: "frankfurter.dev",
            authorityTier: "official",
            evidenceLevel: "extracted",
            dateVerified: true,
          }],
          providersUsed: ["frankfurter"],
          retrievedAt,
          freshness: { verifiedFreshCount: 1, unknownDateCount: 0, droppedStaleCount: 0, droppedUndatedCount: 0 },
          freshnessVerified: true,
        };
      }
    }
    // Dedicated keyless route first (Stooq), mirroring the weather branch:
    // a composed, timestamped quote packet. When Stooq cannot serve (route
    // disabled, no instrument identified, or the provider failed), the
    // existing generic market route below runs unchanged — the honest
    // fail-closed behaviour of the generic path is the fallback, never a
    // guessed number.
    const market = await fetchOriginMarketAnswer(message, depsInput);
    if (market.ok) {
      const newest = market.quotes.reduce((a, b) => (a.date + a.time >= b.date + b.time ? a : b));
      return {
        kind: "grounded",
        questionType,
        sources: [{
          title: "市場データ（Stooq）",
          url: STOOQ_SOURCE_URL,
          excerpt: market.text,
          publishedAt: `${newest.date}T${newest.time}Z`,
          providerId: "stooq",
          domain: "stooq.com",
          authorityTier: "specialist",
          evidenceLevel: "extracted",
          dateVerified: true,
        }],
        providersUsed: ["stooq"],
        retrievedAt,
        freshness: { verifiedFreshCount: 1, unknownDateCount: 0, droppedStaleCount: 0, droppedUndatedCount: 0 },
        freshnessVerified: true,
      };
    }
  }

  if (!query) {
    return { kind: "unavailable", questionType, reason: "no-sources", freshness: emptyStats };
  }

  const remainingMs = () => Math.max(0, deps.totalMs - (deps.now() - startedAtMs));
  const searchTimeoutMs = () => Math.max(1, Math.min(deps.searchMs, remainingMs()));

  // Official-source routing (F_GROUP_SOURCE_FIX_DESIGN_2026-11-19,
  // measures B + C), switch-gated and off by default: for a
  // statistical value question matching a curated topic, plan up to
  // two additional domain-restricted Tavily queries. The plan is
  // computed BEFORE the access check so the monthly self cap is
  // charged honestly for every credit this request may spend
  // (1 ordinary + the planned additions); when the cap cannot cover
  // them, Tavily is disabled for the whole request exactly as if the
  // cap were reached by the ordinary query alone.
  const officialRoutingEnabled = resolveOriginOfficialSourceRoutingEnabled(deps.env);
  const officialPlan = officialRoutingEnabled
    ? planOriginOfficialSourceQueries(message, deps.now())
    : null;
  // Measure 5-3c: the planned topics' release pages, in plan order,
  // deduped by URL (two planned topics could in principle name the
  // same page). Their body texts are fetched directly (keyless
  // GET); only the pages that fetch cannot read fall back to one
  // batched Tavily extract, charged to the access check below
  // alongside the searches, so the monthly self cap is still
  // charged honestly for every credit this request may spend.
  const releasePageTargets: OfficialReleasePageTarget[] = [];
  if (officialPlan) {
    const seenReleaseUrls = new Set<string>();
    for (const plannedQuery of officialPlan.queries) {
      (plannedQuery.releasePageUrls ?? []).forEach((url, index) => {
        if (seenReleaseUrls.has(url)) return;
        seenReleaseUrls.add(url);
        releasePageTargets.push({
          url,
          title: plannedQuery.releasePageTitles?.[index]
            ?? plannedQuery.releaseTerms ?? "公式公表ページ",
        });
      });
    }
  }
  // Measure 5-3c, link-follow variant: the planned topics' release
  // index pages, in plan order, deduped by URL. The followed page's
  // body fetch is a keyless direct GET with one batched extract as
  // its fallback, so the access check below charges for that
  // fallback alongside the direct pages' — the monthly self cap is
  // still charged honestly for every credit this request may
  // spend. The index page's own fetch is a keyless GET of a fixed
  // URL and costs no credit.
  const releaseIndexTargets: OfficialReleaseIndexTarget[] = [];
  if (officialPlan) {
    const seenIndexUrls = new Set<string>();
    for (const plannedQuery of officialPlan.queries) {
      const indexPage = plannedQuery.releaseIndexPage;
      if (!indexPage || seenIndexUrls.has(indexPage.url)) continue;
      seenIndexUrls.add(indexPage.url);
      releaseIndexTargets.push({
        url: indexPage.url,
        linkText: indexPage.linkText,
        domains: plannedQuery.domains,
        title: plannedQuery.releaseTerms ?? "公式公表ページ",
      });
    }
  }

  const tavilyAccess = providerAccess(
    "tavily",
    deps,
    1 + (officialPlan?.queries.length ?? 0)
      + (releasePageTargets.length > 0 ? 1 : 0)
      + (releaseIndexTargets.length > 0 ? 1 : 0),
  );
  const gdeltAccess = providerAccess("gdelt", deps, 0);
  const wikipediaAccess = providerAccess("wikipedia", deps, 0);
  const tavilyEnabled = tavilyAccess.enabled && tavilyApiKey(deps).length > 0;
  const capReached = tavilyAccess.enabled === false && tavilyAccess.reason === "monthly-cap-reached";

  const routes: Array<Promise<RouteResult>> = [];
  const routeProviders: OriginSearchProviderId[] = [];
  // Round-8 measure D: every search this request issues is recorded
  // (minimized query text only), in issue order, so a thin outcome
  // can be attributed to the queries that actually ran.
  const queriesIssued: OriginSearchIssuedQuery[] = [];
  const addRoute = (providerId: OriginSearchProviderId, run: Promise<RouteResult>, issued?: OriginSearchIssuedQuery) => {
    routeProviders.push(providerId);
    routes.push(run);
    if (issued) queriesIssued.push(issued);
  };
  const ordinaryIssued = (provider: OriginSearchProviderId): OriginSearchIssuedQuery => ({
    provider,
    kind: "ordinary",
    query,
  });

  switch (questionType) {
    case "news":
      if (gdeltAccess.enabled) addRoute("gdelt", runGdeltRoute(deps, query, searchTimeoutMs()), ordinaryIssued("gdelt"));
      if (tavilyEnabled) addRoute("tavily", runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()), ordinaryIssued("tavily"));
      break;
    case "weather":
      // Reached only when the dedicated JMA route could not resolve
      // the place (outside Japan, or a name the area table cannot
      // resolve to exactly one forecast area): the generic web route
      // takes the question under the weather freshness requirement,
      // instead of the weather route guessing a forecast.
      if (tavilyEnabled) addRoute("tavily", runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()), ordinaryIssued("tavily"));
      // Tavily-exhaustion fallback (coordinator ruling 4, 2026-11-30):
      // when Tavily's monthly quota is exhausted (the self cap says
      // so before any call), the keyless encyclopedia route takes
      // the question instead of the request failing with no route
      // at all. A missing key or expired evidence is NOT exhaustion:
      // those keep the not-applicable contract that lets the legacy
      // path serve. The candidates face the same freshness
      // requirement as Tavily's.
      else if (capReached && wikipediaAccess.enabled) addRoute("wikipedia", runWikipediaRoute(deps, query, searchTimeoutMs()), ordinaryIssued("wikipedia"));
      break;
    case "market":
    case "price_spec":
      if (tavilyEnabled) addRoute("tavily", runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()), ordinaryIssued("tavily"));
      // Same Tavily-exhaustion fallback as weather above.
      else if (capReached && wikipediaAccess.enabled) addRoute("wikipedia", runWikipediaRoute(deps, query, searchTimeoutMs()), ordinaryIssued("wikipedia"));
      break;
    case "policy":
      if (tavilyEnabled) addRoute("tavily", runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()), ordinaryIssued("tavily"));
      // Policy questions pair the encyclopedia route with Tavily, like
      // fresh_general (routing calibration, 2026-11-16 measurement
      // B-02): the type covers standing institutional facts — statutory
      // pension ages, benefit rules, labor-law tables — whose canonical
      // statements live in encyclopedic / official reference pages.
      // With Tavily alone, a pension-age question whose search results
      // fell outside the freshness window ended in the no-sources
      // refusal even though the fact is stable and well documented.
      // The pooled candidates still pass the policy freshness
      // requirement below (undated sources kept, stale-dated dropped),
      // so the freshness discipline is unchanged.
      if (wikipediaAccess.enabled) addRoute("wikipedia", runWikipediaRoute(deps, query, searchTimeoutMs()), ordinaryIssued("wikipedia"));
      break;
    case "fresh_general":
      if (tavilyEnabled) addRoute("tavily", runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()), ordinaryIssued("tavily"));
      if (wikipediaAccess.enabled) addRoute("wikipedia", runWikipediaRoute(deps, query, searchTimeoutMs()), ordinaryIssued("wikipedia"));
      break;
    case "comparison":
      // Comparison requests (register §100, Tavily migration
      // 2026-12-06): Tavily carries the per-company / per-product
      // evidence (official pages and comparison articles) that the
      // keyless routes structurally cannot, and Wikipedia carries
      // enumerated-entity data (the DR-P17 city shape) — the same
      // pairing as fresh_general. The relevance screen and the
      // freshness gate discipline both routes as usual.
      if (tavilyEnabled) addRoute("tavily", runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()), ordinaryIssued("tavily"));
      if (wikipediaAccess.enabled) addRoute("wikipedia", runWikipediaRoute(deps, query, searchTimeoutMs()), ordinaryIssued("wikipedia"));
      break;
    case "stable":
      if (wikipediaAccess.enabled) addRoute("wikipedia", runWikipediaRoute(deps, query, searchTimeoutMs()), ordinaryIssued("wikipedia"));
      break;
    default:
      break;
  }

  // Measure B: the additional official-domain queries run alongside
  // the ordinary routes. Round-8 measure A aimed them at the
  // publication page by pairing the minimized query (extracted
  // keywords only — the raw message never leaves the process) with
  // the topic's release name; round-5 measure 5-3a shortens the
  // text to the release form itself (publication name + expected
  // edition) when the topic names a release, because the long form
  // still missed the monthly release page in production while the
  // retry's short form is the shape that reaches release pages.
  // Topics without a release name keep the minimized-query form.
  // Their candidates join the same pool and face the same relevance
  // screen and freshness gate as every other candidate; the routing
  // only steers retrieval toward the primary source, it does not
  // privilege the results beyond the tier they already carry.
  if (officialPlan && tavilyEnabled) {
    for (const officialQuery of officialPlan.queries) {
      const officialQueryText = officialQuery.releaseTerms
        ? buildOfficialReleaseQueryText(officialQuery.releaseTerms, officialQuery.editionTerms)
        : buildOfficialSourceQueryText(query, undefined, officialQuery.editionTerms);
      addRoute("tavily", runTavilyRoute(
        deps,
        officialQueryText,
        requirement.tavilyTopic,
        requirement.tavilyTimeRange,
        searchTimeoutMs(),
        officialQuery.domains,
      ), { provider: "tavily", kind: "official", query: officialQueryText, includeDomains: officialQuery.domains });
    }
  }

  // Measure 5-3c (design memo §2.3): in parallel with the searches
  // above, fetch the planned topics' release pages. Tavily-resilience
  // form (round-8 diagnosis 対策3): the attempt is NOT gated on
  // Tavily's availability — the body text comes from a keyless
  // direct GET of the publisher's own page, and Tavily extract is
  // only the fallback for the pages that GET cannot read (that
  // fallback checks the provider's access itself, inside the
  // fetch). What still gates the attempt is the remaining latency
  // budget and that some route runs at all: with no route enabled
  // the outcome is the early not-applicable / cap return below,
  // which discards candidates anyway, so fetching would be waste.
  // The issued records are written only when the fetch is actually
  // attempted, in the same discipline as the search records above.
  let releasePageFetch: Promise<OfficialReleasePageFetchOutcome> =
    Promise.resolve({ sources: [], tavilyRateLimitCount: 0 });
  if (releasePageTargets.length > 0 && routes.length > 0 && remainingMs() >= 1_000) {
    for (const target of releasePageTargets) {
      queriesIssued.push({
        provider: "tavily",
        kind: "official-release-page",
        query: target.url,
        url: target.url,
      });
    }
    releasePageFetch = fetchOfficialReleasePageCandidates(
      deps,
      releasePageTargets,
      searchTimeoutMs(),
    );
  }

  // Measure 5-3c, link-follow variant: in parallel with the
  // searches, resolve the planned topics' release index pages and
  // fetch the followed release pages. The same disciplines gate
  // the attempt — the remaining latency budget and that some
  // route runs at all (the index fetch itself is keyless, and the
  // followed page's fetch follows the direct-GET discipline
  // above) — and the issued record is written per followed page
  // when its fetch is actually attempted, naming the followed
  // URL: the record's meaning stays "this page was fetched as the
  // topic's deterministic release-page candidate", whichever of
  // the two forms produced it. An unresolved index writes no
  // record — no page was fetched — and contributes no candidates.
  let followedReleasePageFetch: Promise<OfficialReleasePageFetchOutcome> =
    Promise.resolve({ sources: [], tavilyRateLimitCount: 0 });
  if (releaseIndexTargets.length > 0 && routes.length > 0 && remainingMs() >= 1_000) {
    followedReleasePageFetch = fetchFollowedReleasePageCandidates(
      deps,
      releaseIndexTargets,
      searchTimeoutMs(),
      (url) => {
        queriesIssued.push({
          provider: "tavily",
          kind: "official-release-page",
          query: url,
          url,
        });
      },
    );
  }

  if (routes.length === 0) {
    if (capReached) return { kind: "unavailable", questionType, reason: "monthly-cap-reached", freshness: emptyStats };
    return { kind: "not-applicable", reason: "no-route-enabled" };
  }

  let results = await Promise.all(routes);
  let candidates = results.flatMap((result) => result.sources);
  // Deduped: the official-source routes report the same provider id
  // as the ordinary Tavily route, and the provider list is a set of
  // who served, not a per-route tally.
  const providersUsed = [...new Set(routeProviders.filter((_, index) => (results[index]?.sources.length ?? 0) > 0))];

  // Stable facts: only when Wikipedia found nothing may the generic route be
  // used (§2.3), and then without a freshness window.
  if (questionType === "stable" && candidates.length === 0 && tavilyEnabled) {
    const fallback = await runTavilyRoute(deps, query, "general", null, searchTimeoutMs());
    results = [...results, fallback];
    queriesIssued.push({ provider: "tavily", kind: "stable-fallback", query });
    if (fallback.sources.length > 0) providersUsed.push("tavily");
    candidates = fallback.sources;
  }

  // Tavily-exhaustion fallback, runtime form (coordinator ruling 4,
  // 2026-11-30): Tavily was enabled and its ordinary route ran, but
  // every Tavily route errored and produced nothing, and no keyless
  // route has run for this question — run the keyless encyclopedia
  // route once, immediately, inside the same request and latency
  // budget, and pool its candidates with the rest. A Tavily route
  // that answered (even thinly) never triggers this: thin results
  // are a relevance outcome, not an exhaustion.
  const tavilyOrdinaryRan = queriesIssued.some((issued) => issued.provider === "tavily" && issued.kind === "ordinary");
  const keylessOrdinaryRan = queriesIssued.some((issued) => issued.kind === "ordinary" && issued.provider !== "tavily");
  const tavilyResults = results.filter((_, index) => routeProviders[index] === "tavily");
  const tavilyExhaustedAtRuntime = tavilyResults.length > 0
    && tavilyResults.every((result) => result.sources.length === 0)
    && tavilyResults.some((result) => result.errorStatus === 429);
  if (tavilyOrdinaryRan && !keylessOrdinaryRan && tavilyExhaustedAtRuntime && candidates.length === 0 && wikipediaAccess.enabled && remainingMs() >= 1_000) {
    const fallback = await runWikipediaRoute(deps, query, searchTimeoutMs());
    results = [...results, fallback];
    routeProviders.push("wikipedia");
    queriesIssued.push({ provider: "wikipedia", kind: "ordinary", query });
    if (fallback.sources.length > 0) {
      providersUsed.push("wikipedia");
      candidates = [...candidates, ...fallback.sources];
    }
  }

  // Observation (round-8 diagnosis 対策4): the Tavily HTTP 429
  // responses this request meets, counted across every Tavily
  // call it makes — the routes here, the release-page extract
  // fallbacks below, the insufficiency retry and the extract
  // stage further down add theirs as they run. The count rides
  // the candidate stats of every outcome this pipeline returns.
  // Results pair with their providers by position; the one
  // append beyond routeProviders is the stable route's Tavily
  // fallback above, so an unpaired result is Tavily's.
  const resultProviders: OriginSearchProviderId[] = results.map(
    (_, index) => routeProviders[index] ?? "tavily",
  );
  const tavilyRouteIndexes = resultProviders.flatMap((provider, index) =>
    provider === "tavily" ? [index] : [],
  );
  let tavilyRateLimitCount = results.filter(
    (result, index) => resultProviders[index] === "tavily" && result.errorStatus === 429,
  ).length;

  // Measure 5-3c: the deterministic release-page candidates join
  // the same pool, behind the search candidates (packet selection
  // re-orders by tier and the official sub-ranking, so pool order
  // only breaks exact ties). From here they face the same pipeline
  // as every search candidate — the freshness gate, the
  // edition-keyed material assessment and its retry, packet
  // selection, the extract stage — with no adoption guarantee. The
  // one stage they do not pass is the relevance screen: that screen
  // is internal to the search routes (it filters provider results
  // against the query's terms), while a release page's aboutness is
  // fixed by the topic match that fired the plan — the page IS the
  // matched topic's own release page, fetched by its table URL.
  const releaseFetchOutcome = await releasePageFetch;
  tavilyRateLimitCount += releaseFetchOutcome.tavilyRateLimitCount;
  const releaseSources = releaseFetchOutcome.sources;
  if (releaseSources.length > 0) {
    candidates = [...candidates, ...releaseSources];
    if (!providersUsed.includes("tavily")) providersUsed.push("tavily");
  }

  // The link-follow variant's candidates join at the same point
  // and on the same terms: candidacy is deterministic (the index
  // link is the publisher's own pointer at the current release),
  // adoption is not — every downstream gate applies unchanged.
  const followedFetchOutcome = await followedReleasePageFetch;
  tavilyRateLimitCount += followedFetchOutcome.tavilyRateLimitCount;
  const followedSources = followedFetchOutcome.sources;
  if (followedSources.length > 0) {
    candidates = [...candidates, ...followedSources];
    if (!providersUsed.includes("tavily")) providersUsed.push("tavily");
  }

  // DR-P29: the release-page candidates' URLs, for the selection's
  // release-page priority — the directly fetched pages and the
  // link-followed ones alike, since both are the topic's own
  // publication pages by construction.
  const releasePageUrlSet: ReadonlySet<string> = new Set(
    [...releaseSources, ...followedSources].map((source) => source.url.split("#")[0]),
  );

  let droppedByScreenCount = results.reduce((sum, result) => sum + (result.screenedOutCount ?? 0), 0);
  const screenDroppedTitles = results
    .flatMap((result) => result.screenedOutTitles ?? [])
    .slice(0, 20)
    .map((entry) => ({ domain: entry.domain, title: entry.title }));
  // Screen-drop tallies across routes (案1): summed over whichever
  // routes reported them; a cache-hit route reports nothing new, in
  // step with the count above.
  const screenDropDomainCounts: Record<string, number> = {};
  const screenDropTierCounts = emptyTierCounts();
  for (const result of results) {
    if (result.screenedOutDomainCounts) {
      for (const [domain, count] of Object.entries(result.screenedOutDomainCounts)) {
        screenDropDomainCounts[domain] = (screenDropDomainCounts[domain] ?? 0) + count;
      }
    }
    if (result.screenedOutTierCounts) {
      for (const tier of Object.keys(result.screenedOutTierCounts) as OriginSourceAuthorityTier[]) {
        screenDropTierCounts[tier] += result.screenedOutTierCounts[tier];
      }
    }
  }

  // DR-P33 (register §45): the screen-annihilation rescue. When
  // every route's relevance screen dropped every candidate it
  // found — the screen comparing the question's phrasing against
  // the candidates' expository phrasing and matching nothing, the
  // PR #1589 / DR-P30 failure family at pool scale (production
  // e1b62af6: Toyota's earnings and the national-pension age both
  // abstained as no-sources with the official pages among the
  // dropped) — the empty pool is the screen's failure, not the
  // web's. The routes' rescue sets (each provider's top
  // screened-out candidates from the trusted tiers, in its own
  // relevance order) then supply the pool, bounded across routes,
  // and every downstream stage — the freshness gate, selection,
  // extraction — applies to them unchanged. While any candidate
  // passes any screen the rescue never runs, so ordinary
  // requests are untouched. Two bounds keep the rescue from
  // softening failures it does not address: the providers retain
  // no general-tier drops (the I-1 junk tier), and the Wikipedia
  // route's set is adopted only for question types without a
  // freshness window, where the encyclopedia is a primary source
  // rather than a supplement.
  //
  // Step 3 of the §45(b) extension (2026-12-03): the rescue also
  // fires when the pool is non-empty but holds no official source
  // and the rescue sets hold one (production PV-4: the pool was
  // three general bank columns, while nenkin.go.jp — the official
  // publisher — sat screen-dropped). In that case the official
  // rescued candidates are APPENDED to the pool, not substituted
  // for it, and only official-tier rescues are appended — a
  // general pool with no official in the rescue sets is untouched.
  // The rescued officials face the same freshness gate, selection
  // and extraction as every other candidate, and the adoption is
  // recorded in rescuedCandidateCount (which the response
  // metadata now carries, see the projection below).
  let rescuedCandidateCount = 0;
  let freshnessRecoveryCount = 0;
  // Stage observation (coordinator ruling 2026-12-03): each
  // provider's passage is recorded from the primary records —
  // the issued queries (called), the route results (responded),
  // and the candidates' own provider ids (contributed /
  // retained) — never from the derived providersUsed list.
  const providerStageRecords = (
    retainedPool: readonly OriginSearchSource[] | null,
  ): OriginSearchProviderStageRecord[] => {
    const providerIds = [...new Set([
      ...routeProviders,
      ...queriesIssued.map((issued) => issued.provider),
    ])];
    return providerIds.map((provider) => ({
      provider,
      called: true,
      responded: routeProviders.some(
        (routeProvider, index) => routeProvider === provider && results[index] !== undefined && !results[index].errored,
      ),
      contributed: candidates.filter((source) => source.providerId === provider).length,
      retained: retainedPool
        ? retainedPool.filter((source) => source.providerId === provider).length
        : 0,
    }));
  };
  const poolHasOfficial = candidates.some((source) => source.authorityTier === "official");
  if (candidates.length === 0 || !poolHasOfficial) {
    // §73(b): adoption re-checks a minimum relevance bar first —
    // a rescued candidate whose title and text share nothing with
    // the question's topic terms is not adopted, however trusted
    // its tier (production RM-3 adopted two off-topic Chinese
    // Wikipedia pages on provider order alone).
    const rescueQuery = queriesIssued.find((issued) => issued.kind === "ordinary")?.query ?? message;
    const rescued = results
      .flatMap((result) => result.rescuedCandidates ?? [])
      .filter((source) => searchCandidatePassesRescueRelevance(source.title, source.excerpt, rescueQuery))
      .filter((source) => source.providerId !== "wikipedia" || requirement.maxSourceAgeMs === null)
      .filter((source) => candidates.length === 0 || source.authorityTier === "official")
      .slice(0, 4);
    if (rescued.length > 0) {
      candidates = candidates.length === 0 ? rescued : [...candidates, ...rescued];
      rescuedCandidateCount = rescued.length;
      for (const source of rescued) {
        if (!providersUsed.includes(source.providerId)) providersUsed.push(source.providerId);
      }
    }
  }

  if (candidates.length === 0) {
    const allErrored = results.every((result) => result.errored);
    // Tavily-resilience (round-8 diagnosis 対策2): when every
    // Tavily route this request attempted failed, the empty pool
    // is a provider failure, not an absence of sources. The old
    // attribution let a keyless route's empty completion mask it:
    // Wikipedia completes normally with zero candidates for the
    // statistical topics (its relevance screen drops every hit),
    // so a total Tavily outage — the monthly-credit hard stop —
    // landed as no-sources, indistinguishable from a search that
    // genuinely found nothing, and the round-8 diagnosis spent
    // most of its effort on exactly that ambiguity. The failure
    // code now separates them: provider-error is the retryable
    // provider-failure shape, no-sources stays for a completed
    // search whose routes answered and found nothing usable.
    const tavilyAllErrored = tavilyRouteIndexes.length > 0
      && tavilyRouteIndexes.every((index) => results[index]?.errored);
    const candidateStage = buildCandidateStageRecords({
      results, candidates, freshnessDecisions: [], kept: [], selected: [],
    });
    const candidateStageFields = {
      candidateRecords: candidateStage.records, candidateRecordsTotal: candidateStage.total,
    };
    return {
      kind: "unavailable",
      questionType,
      reason: allErrored || tavilyAllErrored ? "provider-error" : "no-sources",
      freshness: emptyStats,
      candidateStats: summarizeCandidateStats({
        candidates,
        droppedByScreenCount,
        screenDroppedTitles,
        screenDropDomainCounts,
        screenDropTierCounts,
        freshness: emptyStats,
        freshnessDropTallies: emptyOriginSearchFreshnessDropTallies(),
        freshnessDecisions: [],
        keptCount: 0,
        selection: null,
        tavilyRateLimitCount,
        rescuedCandidateCount,
      }),
      queriesIssued,
      stageObservation: {
        questionType,
        timeAttribute: classifyOriginTimeAttribute(message, questionType, startedAtMs),
        providers: providerStageRecords(null),
        screenDropped: droppedByScreenCount,
        rescueAdopted: rescuedCandidateCount,
        freshnessDropped: 0,
        freshnessRecovered: 0,
        kept: 0,
        selected: 0,
        ...candidateStageFields,
      },
    };
  }

  // Measure C: with the routing switch on, official-tier sources
  // are exempt from the undated drop and are judged by the
  // publication date their own text states when the provider date
  // cannot serve (see the gate's own notes).
  const gateOptions = {
    officialUndatedExempt: officialRoutingEnabled,
    officialStatedDate: officialRoutingEnabled,
  };
  const initialGate = evaluateOriginSourceFreshness(
    candidates,
    requirement,
    questionType,
    startedAtMs,
    gateOptions,
  );
  let kept = initialGate.kept;
  let stats = initialGate.stats;
  let dropTallies = initialGate.dropTallies;
  let freshnessDecisions = initialGate.decisions;
  {
    // Slice (b) (register §64; §61 mechanism 2): the gate's
    // window measures distance from today, which misjudges
    // questions whose "latest" is the newest event of their kind
    // — the most recent election (F-14) and an index's all-time
    // high (G-05) are settled facts whose sources are as old as
    // the event itself, and both died here as no-fresh-sources.
    // For the settled time attributes (T1 stable / T2 historical
    // / T3 decided-future) the pool is re-admitted newest-first
    // instead of emptied: the window lifts, the selection stage
    // still applies, and the recovery is recorded in the
    // candidate stats. Variable facts (T4) keep the gate as-is.
    //
    // §71 widening (2026-12-04 adjudication; production RM-6):
    // the wipe-only trigger missed the shape where a fresh but
    // answer-less candidate survives (a same-day closing-price
    // article for an all-time-high question), and the recovery
    // pool never reached the screen-dropped side where the
    // record-stating candidates sat. Two changes: (a) the
    // recovery also evaluates when the kept pool holds no
    // candidate mentioning the settled-record marker the
    // question carries; (b) the pool includes the rescued sets
    // (screen-dropped, trusted tiers only — the trust condition
    // is unchanged), relevance-barred as in §73(b), deduped by
    // URL. In the augment case only rescued candidates are
    // added, capped, after the kept pool.
    const timeAttribute = classifyOriginTimeAttribute(message, questionType, startedAtMs);
    if (timeAttribute === "T1" || timeAttribute === "T2" || timeAttribute === "T3") {
      const settledMarker = originQuestionSettledMarker(message);
      const keptHasMarker = settledMarker === null
        || kept.some((candidate) => `${candidate.title} ${candidate.excerpt}`.includes(settledMarker));
      if (kept.length === 0 || !keptHasMarker) {
        const recencyOf = (candidate: OriginSearchSource): number => {
          if (candidate.publishedAt) {
            const parsed = Date.parse(candidate.publishedAt);
            if (Number.isFinite(parsed)) return parsed;
          }
          const stated = extractStatedPublicationMs(
            `${candidate.title}\n${candidate.excerpt}`,
            startedAtMs,
          );
          if (stated !== null) return stated;
          const edition = parseOriginOfficialEdition(candidate.title ?? "");
          return edition ? Date.UTC(Math.floor(edition.sortKey / 100), (edition.sortKey % 100) - 1, 1) : 0;
        };
        const knownUrls = new Set(candidates.map((candidate) => candidate.url));
        const rescueQuery = queriesIssued.find((issued) => issued.kind === "ordinary")?.query ?? message;
        const rescuedForRecovery = results
          .flatMap((result) => result.rescuedCandidates ?? [])
          .filter((source) => !knownUrls.has(source.url))
          .filter((source) => searchCandidatePassesRescueRelevance(source.title, source.excerpt, rescueQuery));
        // The augment pool also includes the candidates the
        // freshness gate itself just dropped: a §45-adopted rescue
        // enters `candidates`, so after the gate it sits on the
        // dropped side, not in the routes' rescue sets — a pool
        // built from the rescue sets alone would never reach it
        // (found while building the RM-6 fixture).
        const keptUrls = new Set(kept.map((candidate) => candidate.url));
        const gateDropped = candidates.filter((candidate) => !keptUrls.has(candidate.url));
        const recoveryPool = kept.length === 0
          ? [...candidates, ...rescuedForRecovery]
          : [...gateDropped, ...rescuedForRecovery]
              .sort((a, b) => recencyOf(b) - recencyOf(a))
              .slice(0, 4);
        const recovered = [...recoveryPool]
          .sort((a, b) => recencyOf(b) - recencyOf(a))
          .map((candidate): OriginGroundedSource => ({ ...candidate, dateVerified: false }));
        if (recovered.length > 0) {
          kept = kept.length === 0 ? recovered : [...kept, ...recovered];
          freshnessRecoveryCount = recovered.length;
        }
      }
    }
  }
  if (kept.length === 0) {
    // DR-P19 attribution (2026-12-01): when every Tavily route this
    // request ran errored, the pool the gate just emptied is only
    // what the keyless routes could scrape together — the provider
    // failure is the primary event, exactly as the empty-pool
    // branch above already separates it. Reporting no-fresh-sources
    // here told the user the found sources were too old when the
    // search provider had in fact never delivered the current ones:
    // in the measured B2 case every Tavily route met a provider
    // error (not a 429) and the sole gated-out candidate was a 2023
    // concept article from the keyless route, correctly dropped —
    // the abstention was a pool collapse, not a freshness
    // misjudgment, and its wording sent diagnosis in the wrong
    // direction for a day. The freshness stats, tallies and
    // decisions still ride the outcome, so the gate's record is
    // not lost. The PR-4 dropped-source fallback stays with the
    // genuine freshness wipeout: those candidates are ones the
    // provider did deliver and the gate judged, which is the only
    // case where presenting them as "the sources we found" is
    // honest.
    const tavilyAllErrored = tavilyRouteIndexes.length > 0
      && tavilyRouteIndexes.every((index) => results[index]?.errored);
    const candidateStage = buildCandidateStageRecords({
      results, candidates, freshnessDecisions, kept: [], selected: [],
    });
    const candidateStageFields = {
      candidateRecords: candidateStage.records, candidateRecordsTotal: candidateStage.total,
    };
    return {
      kind: "unavailable",
      questionType,
      reason: tavilyAllErrored ? "provider-error" : "no-fresh-sources",
      freshness: stats,
      candidateStats: summarizeCandidateStats({
        candidates,
        droppedByScreenCount,
        screenDroppedTitles,
        screenDropDomainCounts,
        screenDropTierCounts,
        freshness: stats,
        freshnessDropTallies: dropTallies,
        freshnessDecisions,
        keptCount: 0,
        selection: null,
        tavilyRateLimitCount,
        rescuedCandidateCount,
      }),
      queriesIssued,
      stageObservation: {
        questionType,
        timeAttribute: classifyOriginTimeAttribute(message, questionType, startedAtMs),
        providers: providerStageRecords(null),
        screenDropped: droppedByScreenCount,
        rescueAdopted: rescuedCandidateCount,
        freshnessDropped: stats.droppedStaleCount + stats.droppedUndatedCount,
        freshnessRecovered: freshnessRecoveryCount,
        kept: 0,
        selected: 0,
        ...candidateStageFields,
      },
      // PR-4: every candidate here reached the freshness gate and was
      // dropped by it; carry the first five for the template fallback.
      ...(tavilyAllErrored ? {} : { droppedSources: candidates.slice(0, 5) }),
    };
  }

  // DR-P17 coverage assessment, computed once for the whole
  // request: the enumerated entities and requested data attributes
  // drive both the per-article selection option below and the
  // coverage retry further down.
  const coverageTypes: readonly string[] = ["policy", "fresh_general", "stable", "comparison"];
  const coverageEntities = extractEnumeratedEntities(message);
  const coverageAttributes = extractRequestedDataAttributes(message);
  const coverageAssessed = coverageTypes.includes(questionType)
    && coverageEntities.length >= 2
    && coverageAttributes.length >= 1;

  // DR-P83 (register §100): a superlative name question's Wikipedia
  // pool is a merged ranking of several category articles (DR-P81
  // v2), and the answer's article is rarely the pool's first entry —
  // the one-per-domain rule selected a different lake (Titicaca,
  // the highest) for the deepest-lake question and dropped Baikal
  // as a duplicate domain, so the grounded packet could not state
  // the answer. For this shape only, selection keeps the
  // per-article diversity the DR-P17 comparison shape already uses,
  // so the downstream synthesis and name verification see the
  // article whose text states the superlative.
  const superlativeCategory = originSuperlativeNameCategory(message);
  // Rank-order questions (2027-01-02 re-inspection Q1-Q3):
  // per-article Wikipedia diversity, so the list page and the
  // subject articles can coexist in the packet instead of the
  // one-per-domain rule keeping only the first article, and
  // the list page itself is selection-preferred (see the
  // rankOrderQuestion selection option).
  const rankOrderQuestion = isRankOrderQuestion(message);
  const perArticleSelection = coverageAssessed || superlativeCategory !== null || rankOrderQuestion;

  let selection = selectOriginSearchSourcesWithObservation(
    kept,
    MAX_SELECTED_SOURCES,
    {
      editionDateFallback: officialRoutingEnabled,
      statedDateRecency: officialRoutingEnabled,
      sourceRoleRanking: officialRoutingEnabled,
      retrievedAtMs: startedAtMs,
      officialSubRanking: officialRoutingEnabled,
      // Round-4 measures 3-6 + 4-2: the primary planned topic's
      // expected edition keys the selection's edition sub-rank.
      expectedEdition: officialPlan?.queries[0]?.expectedEdition ?? null,
      perArticleWikipedia: perArticleSelection,
      superlativeCategory,
      rankOrderQuestion,
      releasePageUrls: releasePageUrlSet,
    },
  );
  let selected = selection.selected;

  // Material-insufficiency retry (round-8 measure B): the adopted
  // pool of a statistical question can be non-empty yet carry no
  // usable value — navigation-only spans (F-06) or regional figures
  // standing in for the national one (F-05). That is the stop rule's
  // "required fact missing" case, so exactly ONE more search is
  // fired: the first planned topic's release name alone, restricted
  // to its official domains. Its candidates face the same relevance
  // screen and freshness gate, merge into the same pool, and the
  // selection is re-run over the union; the first selection's
  // disposition is superseded by the final one. The retry never
  // fires twice, never fires for a sufficient pool, and never fires
  // when the gate emptied the pool (that is measure C's territory).
  let officialRetry: OriginSearchOfficialRetryObservation | undefined;
  if (officialPlan && tavilyEnabled) {
    const assessment = assessOfficialMaterialInsufficiency(selected, {
      expectedEdition: officialPlan.queries[0]?.expectedEdition ?? null,
    });
    if (!assessment.sufficient && assessment.reason) {
      const retryTopic = officialPlan.queries[0];
      let fired = false;
      let retryCandidateCount = 0;
      let retryKeptCount = 0;
      let retryAdoptedCount = 0;
      if (retryTopic?.releaseTerms && remainingMs() >= 1_000) {
        const retryAccess = providerAccess("tavily", deps, 1);
        if (retryAccess.enabled) {
          fired = true;
          // Round-4 measure 3-5 (ANSWER_STATISTICS_ROUND4_
          // DIAGNOSIS_2026-11-27 §2.5): the edition terms ride
          // EVERY retry when the topic's schedule names an
          // expected edition, not only the stale-edition one.
          // The regional-only retry asked for the release name
          // alone, and the provider ranked the bureau's annual
          // summary and index pages above the current monthly
          // release — the September page never entered the
          // candidate pool at all. Topics without a schedule
          // carry no edition terms and keep the bare query.
          const retryQueryText = buildOfficialRetryQueryText(
            retryTopic.releaseTerms,
            retryTopic.editionTerms,
          );
          // The cache read is bypassed: since round-5 measure
          // 5-3a the first-pass official query and this retry share
          // the same query text (and domains), so a cached read
          // would hand back the very candidate set that was just
          // judged insufficient and the retry could never bring
          // anything new. The retry is a deliberate re-ask; its
          // fresh result still replaces the cache entry.
          const retryResult = await runTavilyRoute(
            deps,
            retryQueryText,
            requirement.tavilyTopic,
            requirement.tavilyTimeRange,
            searchTimeoutMs(),
            retryTopic.domains,
            { bypassCache: true },
          );
          queriesIssued.push({
            provider: "tavily",
            kind: "official-retry",
            query: retryQueryText,
            includeDomains: retryTopic.domains,
          });
          if (retryResult.errorStatus === 429) tavilyRateLimitCount += 1;
          if (retryResult.sources.length > 0 && !providersUsed.includes("tavily")) {
            providersUsed.push("tavily");
          }
          droppedByScreenCount += retryResult.screenedOutCount ?? 0;
          if (retryResult.screenedOutDomainCounts) {
            for (const [domain, count] of Object.entries(retryResult.screenedOutDomainCounts)) {
              screenDropDomainCounts[domain] = (screenDropDomainCounts[domain] ?? 0) + count;
            }
          }
          if (retryResult.screenedOutTierCounts) {
            for (const tier of Object.keys(retryResult.screenedOutTierCounts) as OriginSourceAuthorityTier[]) {
              screenDropTierCounts[tier] += retryResult.screenedOutTierCounts[tier];
            }
          }
          retryCandidateCount = retryResult.sources.length;
          if (retryCandidateCount > 0) {
            candidates = [...candidates, ...retryResult.sources];
            const retryGate = evaluateOriginSourceFreshness(
              retryResult.sources,
              requirement,
              questionType,
              startedAtMs,
              gateOptions,
            );
            stats = mergeFreshnessStats(stats, retryGate.stats);
            dropTallies = mergeFreshnessDropTallies(dropTallies, retryGate.dropTallies);
            freshnessDecisions = [...freshnessDecisions, ...retryGate.decisions];
            const keptUrls = new Set(kept.map((source) => source.url.split("#")[0]));
            const newKept = retryGate.kept.filter((source) => !keptUrls.has(source.url.split("#")[0]));
            retryKeptCount = newKept.length;
            if (newKept.length > 0) {
              kept = [...kept, ...newKept];
              selection = selectOriginSearchSourcesWithObservation(
                kept,
                MAX_SELECTED_SOURCES,
                {
                  editionDateFallback: officialRoutingEnabled,
                  statedDateRecency: officialRoutingEnabled,
      sourceRoleRanking: officialRoutingEnabled,
                  retrievedAtMs: startedAtMs,
                  officialSubRanking: officialRoutingEnabled,
                  expectedEdition: officialPlan?.queries[0]?.expectedEdition ?? null,
                  perArticleWikipedia: perArticleSelection,
      superlativeCategory,
      rankOrderQuestion,
                  releasePageUrls: releasePageUrlSet,
                },
              );
              selected = selection.selected;
              const selectedUrls = new Set(selected.map((source) => source.url.split("#")[0]));
              retryAdoptedCount = newKept.filter((source) => selectedUrls.has(source.url.split("#")[0])).length;
            }
          }
        }
      }
      officialRetry = {
        reason: assessment.reason,
        fired,
        candidateCount: retryCandidateCount,
        keptCount: retryKeptCount,
        adoptedCount: retryAdoptedCount,
      };
    }
  }

  // Entity-coverage retry (DR-P17 / Q18-01): a comparison question
  // enumerates its entities — 「日本の三大都市（東京・大阪・名古屋）
  // の人口と面積を表で比較」 — but the aggregate query's surviving
  // pool can be a single tangential article (the metropolitan-area
  // page) that names none of them as its subject and carries none
  // of their data. The official insufficiency retry above covers
  // curated statistical topics only; this is the general form, with
  // the same disciplines: exactly ONE retry round, only when the
  // adopted pool is judged insufficient (here: an enumerated entity
  // no adopted source's title names, while the question requests a
  // concrete data attribute), per-entity queries that differ from
  // the aggregate one, the same relevance screen and freshness
  // gate, a re-run selection over the union, and counts-only
  // observation. Per-entity queries go to the keyless encyclopedia
  // route (an entity's own article carries the requested values)
  // and to Tavily when its access check covers one credit per
  // entity; a denied Tavily check narrows the retry to the keyless
  // route instead of blocking it.
  let coverageRetry: OriginSearchCoverageRetryObservation | undefined;
  // Comparison main route state (register §100 follow-up): filled
  // by the route inside the block below, read by the extract step
  // and the outcome assembly after it.
  let comparisonOutcome: OriginComparisonOutcome | undefined;
  let comparisonDedicatedSingleUrls: string[] = [];
  let comparisonRouteHandled = false;
  {
    let entities = coverageEntities;
    const attributes = coverageAttributes;
    let assessed = coverageAssessed;
    // Unnamed-enumeration comparisons (register §100, DR-P17
    // extension; main-route redesign adopted 2026-12-07): a
    // 「主要3社」 comparison names no members, so the named path
    // above cannot arm. The members are DISCOVERED in the adopted
    // pool by the tiered discovery (originComparisonDiscovery —
    // document structure, name-likeness, corpus agreement), then
    // each admitted member gets its OWN search as the main route
    // (per-company queries, classified results, dedicated sources
    // pinned into the pool), and the outcome carries the entity /
    // evidence assignment the deterministic comparison table is
    // built from. Discovery that finds fewer than two admissible
    // names arms nothing — no name is ever invented.
    let discoveredEntities = false;
    let unnamedObservation: { requestedCount: number; discoveredCount: number } | undefined;
    // A difference-only phrasing (「大手3社の違い」) names no
    // attribute term, but it asks for the same fee/feature
    // differences; it arms the route too.
    const differenceCue = /(違い|差)/.test(message);
    // A table request (「比較表を作って」) is a comparison over the
    // genre's majors even when no member count is named (production
    // re-measurement 2026-12-07, Q4); it arms the route with the
    // discovered count as the requested count. Kept in step with
    // COMPARISON_TABLE_REQUEST in originSearchClassifier.
    const tableRequest = /(?:比較表|表で|表に|一覧)/.test(message);
    // Named members (production re-measurement, Q2): a
    // 「AとBとCの違い」 question names its members, so discovery is
    // unnecessary — the members are taken as the comparison
    // entities and each gets its own search exactly like a
    // discovered member. The dedicated extractor keeps ・ inside
    // names （ベネフィット・ワン); the old
    // extractEnumeratedEntities mangles them.
    const namedComparisonEntities = questionType === "comparison"
      ? extractNamedComparisonEntities(message)
      : [];
    const namedMode = namedComparisonEntities.length >= 2;
    // The genre for named questions is read from the message
    // with the names removed (the names themselves are not a
    // genre); for unnamed questions it is read as before.
    const genre = namedMode
      ? extractComparisonGenre(
        namedComparisonEntities.reduce((rest, name) => rest.split(name).join(""), message),
      )
      : extractComparisonGenre(message);
    // Company registry (register §100, second design 2026-12-07):
    // for a registered genre the companies are fixed BEFORE any
    // collecting — by the genre label, or by a registry company
    // the message names (reverse lookup). The generic discovery
    // search is not used to determine companies for these genres.
    const registry = comparisonRegistryForGenre(genre)
      ?? comparisonRegistryLookup(message)?.genre
      ?? null;
    // The genre the comparison OUTCOME carries (ninth
    // design): for a named question the name-stripped read
    // is usually empty ("ベネフィット・ワンとリロクラブと
    // イーウェルの違い" leaves no genre phrase), but the
    // registry WAS resolved from the named companies — the
    // genre is known. Carrying the empty string downstream
    // silently disabled everything keyed on the genre in
    // the chat layer, including the verified-record
    // injection: general questions got the catalog's
    // verified prices, named questions did not
    // (remeasurement 9, Q2/X1 — the exact inversion of the
    // verified layer's purpose).
    const effectiveGenre = genre !== "" ? genre : (registry?.genre ?? "");
    // A bare count with an explicit comparison cue ("…を3社で
    // 比較して") is an enumeration shape too (eighth design):
    // the classifier armed on it but this condition did not,
    // so the question never entered the route (X3, rounds 7–8).
    const unnamedEnumeration = extractOriginUnnamedEnumeration(message)
      ?? extractBareComparisonEnumeration(message);
    if (
      questionType === "comparison"
      // Arming (corrected 2026-12-07, second re-measurement): a
      // bare 「大手3社を比較して」 carries no attribute term, no
      // difference cue and no table request, so the old condition
      // never armed the route for it and the answer fell to the
      // sources-only partial answer. A comparison whose genre is
      // determinable (a readable genre phrase, or a registered
      // genre) arms the route on the enumeration shape alone —
      // fee / feature are this route's standing business.
      && (attributes.length >= 1 || differenceCue || tableRequest || genre !== "" || registry !== null)
      && (namedMode || unnamedEnumeration !== null || tableRequest)
    ) {
      const unnamed = unnamedEnumeration;
      if (unnamed || namedMode || tableRequest) {
        const absorbRouteDrops = (result: RouteResult) => {
          droppedByScreenCount += result.screenedOutCount ?? 0;
          if (result.screenedOutDomainCounts) {
            for (const [domain, count] of Object.entries(result.screenedOutDomainCounts)) {
              screenDropDomainCounts[domain] = (screenDropDomainCounts[domain] ?? 0) + count;
            }
          }
          if (result.screenedOutTierCounts) {
            for (const tier of Object.keys(result.screenedOutTierCounts) as OriginSourceAuthorityTier[]) {
              screenDropTierCounts[tier] += result.screenedOutTierCounts[tier];
            }
          }
        };
        const reselect = () => {
          selection = selectOriginSearchSourcesWithObservation(
            kept,
            MAX_SELECTED_SOURCES,
            {
              editionDateFallback: officialRoutingEnabled,
              statedDateRecency: officialRoutingEnabled,
              sourceRoleRanking: officialRoutingEnabled,
              retrievedAtMs: startedAtMs,
              officialSubRanking: officialRoutingEnabled,
              expectedEdition: officialPlan?.queries[0]?.expectedEdition ?? null,
              perArticleWikipedia: perArticleSelection,
      superlativeCategory,
      rankOrderQuestion,
              releasePageUrls: releasePageUrlSet,
            },
          );
          selected = selection.selected;
        };
        // Freshness-gate a batch of new candidates and merge the
        // survivors into the pool; returns the newly kept sources.
        const mergeFreshCandidates = (fresh: OriginSearchSource[]): OriginSearchSource[] => {
          if (fresh.length === 0) return [];
          candidates = [...candidates, ...fresh];
          const gate = evaluateOriginSourceFreshness(fresh, requirement, questionType, startedAtMs, gateOptions);
          stats = mergeFreshnessStats(stats, gate.stats);
          dropTallies = mergeFreshnessDropTallies(dropTallies, gate.dropTallies);
          freshnessDecisions = [...freshnessDecisions, ...gate.decisions];
          const keptUrls = new Set(kept.map((source) => source.url.split("#")[0]));
          const newKept = gate.kept.filter((source) => !keptUrls.has(source.url.split("#")[0]));
          if (newKept.length > 0) kept = [...kept, ...newKept];
          return newKept;
        };
        // Company determination (second design §1): named members
        // are the entities — registry-matched members take their
        // canonical name, aliases and domains. Unnamed questions
        // over a registered genre take the registry's companies
        // in tier order (the requested count plus reserves);
        // other genres discover the members from the adopted
        // pool, as before. The requested count is the named
        // count, the unnamed count, or — for a table request
        // with no count — the candidate count (capped by the
        // discovery limit).
        const registryEntity = (company: OriginComparisonRegistryCompany): DiscoveredComparisonEntity => ({
          name: company.name,
          key: comparisonEntityKey(company.name),
          tier: (company.tier <= 5 ? company.tier : 5) as DiscoveredComparisonEntity["tier"],
          df: 0,
          priceNear: false,
          score: 0,
          aliases: company.aliases,
          ...(company.contestedAliases ? { contestedAliases: company.contestedAliases } : {}),
          officialDomains: company.officialDomains,
        });
        let discovered: DiscoveredComparisonEntity[] = namedMode
          ? namedComparisonEntities.map((name) => {
            const company = registry ? comparisonRegistryCompanyByName(registry, name) : null;
            return company
              ? registryEntity(company)
              : {
                name,
                key: comparisonEntityKey(name),
                tier: 1 as const,
                df: 0,
                priceNear: false,
                score: 0,
              };
          })
          : registry
            ? registry.companies.map(registryEntity)
            : discoverComparisonEntities(selected, message);
        // Discovery-insufficient (adopted design R5): fewer than
        // three admissible names → ONE extra discovery search over
        // the genre, then re-discover over the enlarged pool.
        // Named members and registry-fixed companies skip this:
        // their lists are already determined.
        if (
          !namedMode && !registry && discovered.length < 3 && genre && tavilyEnabled && remainingMs() >= 1_000
          && providerAccess("tavily", deps, 1).enabled
        ) {
          const discoveryQuery = `${genre} 大手 シェア 会員数 比較`;
          const discoveryRun = await runTavilyRoute(deps, discoveryQuery, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs());
          queriesIssued.push({ provider: "tavily", kind: "coverage-retry", query: discoveryQuery });
          if (discoveryRun.errorStatus === 429) tavilyRateLimitCount += 1;
          absorbRouteDrops(discoveryRun);
          if (discoveryRun.sources.length > 0) {
            if (!providersUsed.includes("tavily")) providersUsed.push("tavily");
            if (mergeFreshCandidates(discoveryRun.sources).length > 0) {
              reselect();
              discovered = discoverComparisonEntities(selected, message);
            }
          }
        }
        const requestedCount = namedMode
          ? namedComparisonEntities.length
          : unnamed
            ? unnamed.count
            : Math.min(discovered.length, COMPARISON_DISCOVERY_LIMIT);
        // Registry candidates are the requested count plus two
        // reserves (second design §1): the reserves are collected
        // alongside and substitute for a company whose row cannot
        // be completed.
        if (registry && !namedMode) {
          discovered = discovered.slice(0, requestedCount + 2);
        }
        unnamedObservation = unnamed
          ? { requestedCount, discoveredCount: discovered.length }
          : undefined;
        if (
          discovered.length >= 2 && tavilyEnabled && remainingMs() >= 1_000
          && providerAccess("tavily", deps, discovered.length).enabled
        ) {
          comparisonRouteHandled = true;
          // Per-company main route (adopted design §2): q1 for
          // every admitted entity IN PARALLEL (the old serial retry
          // loop is what let junk-entity queries burn the chat
          // budget); q2 only for entities whose dedicated sources
          // carry neither a fee nor a feature cue.
          const entityPicks = new Map<string, { entity: DiscoveredComparisonEntity; dedicated: OriginSearchSource[]; singles: OriginSearchSource[]; origins: ReadonlyMap<string, OriginComparisonClassificationOrigin> }>();
          const companyCandidates: OriginSearchSource[] = [];
          // The per-company queries, kept for the §6-③ search
          // log (ChatGPT diagnosis, register §100): the query
          // text is the record of what was actually asked per
          // company, so a missing fee can be attributed to the
          // query or to the provider's answer.
          const comparisonQueries: string[] = [];
          const runEntitySearch = async (
            entity: DiscoveredComparisonEntity,
            query: string,
            kind: OriginSearchIssuedQuery["kind"] = "coverage-retry",
          ): Promise<OriginSearchSource[]> => {
            const run = await runTavilyRoute(deps, query, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs());
            queriesIssued.push({ provider: "tavily", kind, query });
            comparisonQueries.push(query);
            if (run.errorStatus === 429) tavilyRateLimitCount += 1;
            absorbRouteDrops(run);
            if (run.sources.length > 0 && !providersUsed.includes("tavily")) providersUsed.push("tavily");
            return run.sources;
          };
          // The per-company query carries the registry's
          // CANONICAL genre label (fourth design 2026-12-08,
          // Claude Q4): the extracted genre ("福利厚生のアウト
          // ソーシング") skewed Tavily away from the pages that
          // state fees. Only the genre NAME is replaced — a user
          // condition attached to the label ("中小企業向けの
          // 福利厚生サービス" → residue "中小企業向け") stays in
          // the query. Without a registry the extracted genre
          // is used as before.
          const queryGenre = (() => {
            if (!registry) return genre;
            const canonical = registry.genre;
            if (!genre || genre === canonical || !genre.includes(canonical)) return canonical;
            const residue = genre.split(canonical).join("")
              .replace(/^[のとはがをにへもや\s]+/, "")
              .replace(/[のとはがをにへもや\s]+$/, "")
              .trim();
            return residue ? `${canonical} ${residue}` : canonical;
          })();
          // The per-company query carries EVERY name form of the
          // company (second design §1): the corpus — and each
          // company's own pages — speak in whichever form they
          // use (Relo Club's own page titles itself 福利厚生
          // 倶楽部), and the relevance screen requires a query term
          // in the result's title, so a single-form query
          // screens out the company's own page whenever the page
          // uses another form. For a company without aliases the
          // query is the single quoted name, as before.
          const entityQueryForms = (entity: DiscoveredComparisonEntity): string =>
            [...(entity.aliases ?? []), entity.name].map((form) => `"${form}"`).join(" ");
          const q1Results = await Promise.all(
            discovered.map((entity) => runEntitySearch(entity, `${entityQueryForms(entity)} ${queryGenre} 料金 月額 初期費用`)),
          );
          discovered.forEach((entity, index) => {
            const results = q1Results[index] ?? [];
            companyCandidates.push(...results);
            entityPicks.set(entity.key, { entity, ...classifyComparisonResults(results, entity) });
          });
          const needsQ2 = discovered.filter((entity) => {
            const pick = entityPicks.get(entity.key);
            const text = (pick?.dedicated ?? []).map((source) => `${source.title} ${source.excerpt}`).join(" ");
            return !/(円|無料|見積|問い合わせ|特徴|強み|メリット|優待|割引|特典|メニュー)/.test(text);
          });
          if (needsQ2.length > 0 && remainingMs() >= 1_000) {
            const q2Results = await Promise.all(
              needsQ2.map((entity) => runEntitySearch(entity, `${entityQueryForms(entity)} ${queryGenre} 特徴 サービス内容`)),
            );
            needsQ2.forEach((entity, index) => {
              const results = q2Results[index] ?? [];
              companyCandidates.push(...results);
              const pick = entityPicks.get(entity.key);
              if (!pick) return;
              const classified = classifyComparisonResults(results, entity);
              const seen = new Set(pick.dedicated.map((source) => source.url));
              pick.dedicated = [...pick.dedicated, ...classified.dedicated.filter((source) => !seen.has(source.url))].slice(0, 2);
              pick.singles = [...pick.singles, ...classified.singles];
              pick.origins = new Map([...pick.origins, ...classified.origins]);
            });
          }
          // Price-evidence fallback (fourth design 2026-12-08,
          // Claude Q4): after q1/q2, a company whose dedicated
          // sources carry no adoptable price evidence gets ONE
          // more search — "formal name" "non-contested product
          // name" 料金. The trigger is the absence of price
          // evidence, not the absence of dedicated sources (a
          // dedicated page that states no fee still leaves the
          // row empty). At most one fallback per company, gated
          // on the remaining budget like q1/q2.
          const entityPriceQueryForms = (entity: DiscoveredComparisonEntity): string => {
            const contestedKeys = new Set((entity.contestedAliases ?? []).map((form) => comparisonEntityKey(form)));
            const forms = [entity.name, ...(entity.aliases ?? []).filter((form) => !contestedKeys.has(comparisonEntityKey(form)))];
            return forms.map((form) => `"${form}"`).join(" ");
          };
          const priceEvidenceOf = (entity: DiscoveredComparisonEntity): boolean => {
            const pick = entityPicks.get(entity.key);
            const text = (pick?.dedicated ?? []).map((source) => `${source.title} ${source.excerpt}`).join(" ");
            return /(円|無料|0円|見積|問い合わせ|非公開)/.test(text);
          };
          const needsPriceFallback = discovered.filter((entity) => !priceEvidenceOf(entity));
          // Fallback discipline (fifth design 2026-12-08,
          // Claude): `tried` is recorded BEFORE the search is
          // issued — a failed or empty attempt is never retried
          // inside the same request — and the outcome is kept
          // per entity so "no budget" is never confused with
          // "no evidence".
          const priceFallbackOutcomes: Record<string, "found" | "no-evidence" | "budget"> = {};
          const priceFallbackTried = new Set<string>();
          if (needsPriceFallback.length > 0) {
            if (remainingMs() >= 1_000 && providerAccess("tavily", deps, needsPriceFallback.length).enabled) {
              for (const entity of needsPriceFallback) priceFallbackTried.add(entity.key);
              const fallbackResults = await Promise.all(
                needsPriceFallback.map((entity) => runEntitySearch(entity, `${entityPriceQueryForms(entity)} 料金`, "comparison-price-fallback")),
              );
              needsPriceFallback.forEach((entity, index) => {
                const results = fallbackResults[index] ?? [];
                companyCandidates.push(...results);
                const pick = entityPicks.get(entity.key);
                if (!pick) return;
                const classified = classifyComparisonResults(results, entity);
                const seen = new Set(pick.dedicated.map((source) => source.url));
                pick.dedicated = [...pick.dedicated, ...classified.dedicated.filter((source) => !seen.has(source.url))].slice(0, 2);
                pick.singles = [...pick.singles, ...classified.singles];
                pick.origins = new Map([...pick.origins, ...classified.origins]);
              });
              for (const entity of needsPriceFallback) {
                priceFallbackOutcomes[entity.key] = priceEvidenceOf(entity) ? "found" : "no-evidence";
              }
            } else {
              for (const entity of needsPriceFallback) priceFallbackOutcomes[entity.key] = "budget";
            }
          }
          const newKept = mergeFreshCandidates(companyCandidates);
          if (newKept.length > 0) reselect();
          // Pin the dedicated sources into the adopted pool (cap
          // 10 = up to five candidate companies — the requested
          // count plus registry reserves — times two dedicated
          // sources each): the deterministic table is built from
          // them, so the generic selection must not crowd them
          // out with aggregate roundups, and a reserve company's
          // dedicated sources must not be cut before the
          // completeness substitution can see them. The chat
          // layer's table-source slice is kept at the same cap.
          // A closure: the feature-evidence fallback below
          // re-runs the same pinning after its searches land.
          let pinned: typeof kept = [];
          let selectedUrlSet = new Set<string>();
          const pinDedicatedSources = (): void => {
            const dedicatedUrlSet = new Set<string>();
            for (const pick of entityPicks.values()) {
              for (const source of pick.dedicated) dedicatedUrlSet.add(source.url.split("#")[0]);
            }
            pinned = kept.filter((source) => dedicatedUrlSet.has(source.url.split("#")[0]));
            if (pinned.length > 0) {
              const rest = selected.filter((source) => !dedicatedUrlSet.has(source.url.split("#")[0]));
              selected = [...pinned, ...rest].slice(0, 10);
            }
            selectedUrlSet = new Set(selected.map((source) => source.url.split("#")[0]));
            comparisonDedicatedSingleUrls = [...entityPicks.values()].flatMap((pick) => pick.singles.map((source) => source.url));
          };
          pinDedicatedSources();
          // Evidence + backfill (adopted design R5): an entity has
          // evidence when an adopted source is dedicated to it, or
          // the pool carries an attribute-bearing, value-backed
          // sentence for it. The requested count is filled from
          // evidence-bearing entities first (score order), then
          // from the remaining admitted entities — a company whose
          // fee the sources do not state still gets its honest row.
          const coverage = discoveredEntityCoverage(selected, discovered.map((entity) => entity.name), attributes);
          const withEvidence = new Set<string>();
          for (const pick of entityPicks.values()) {
            if (pick.dedicated.some((source) => selectedUrlSet.has(source.url.split("#")[0]))) {
              withEvidence.add(pick.entity.name);
            }
          }
          for (const record of coverage.records) {
            if (record.attributeHit || record.adoptedCount > 0) withEvidence.add(record.entity);
          }
          const chosen: DiscoveredComparisonEntity[] = [];
          for (const entity of discovered) {
            if (chosen.length >= requestedCount) break;
            if (withEvidence.has(entity.name)) chosen.push(entity);
          }
          for (const entity of discovered) {
            if (chosen.length >= requestedCount) break;
            if (!chosen.includes(entity)) chosen.push(entity);
          }
          let entitySourceUrls: Record<string, string[]> = {};
          let entityDedicatedOrigins: Record<string, Record<string, OriginComparisonClassificationOrigin>> = {};
          const refreshEntitySourceMaps = (): void => {
            entitySourceUrls = {};
            entityDedicatedOrigins = {};
            for (const entity of chosen) {
              const pick = entityPicks.get(entity.key);
              entitySourceUrls[entity.key] = (pick?.dedicated ?? [])
                .filter((source) => selectedUrlSet.has(source.url.split("#")[0]))
                .map((source) => source.url);
              const origins: Record<string, OriginComparisonClassificationOrigin> = {};
              for (const source of pick?.dedicated ?? []) {
                if (!selectedUrlSet.has(source.url.split("#")[0])) continue;
                const origin = pick?.origins.get(source.url.split("#")[0]);
                if (origin) origins[source.url] = origin;
              }
              if (Object.keys(origins).length > 0) entityDedicatedOrigins[entity.key] = origins;
            }
          };
          refreshEntitySourceMaps();
          comparisonOutcome = {
            requestedCount,
            entities: chosen.map((entity) => ({
              name: entity.name,
              key: entity.key,
              aliases: entity.aliases ?? [],
              ...(entity.contestedAliases ? { contestedAliases: entity.contestedAliases } : {}),
              officialDomains: entity.officialDomains ?? [],
            })),
            entitySourceUrls,
            entityDedicatedOrigins,
            genre: effectiveGenre,
            namedCount: namedMode ? namedComparisonEntities.length : 0,
            ...(Object.keys(priceFallbackOutcomes).length > 0 ? { priceFallbackOutcomes } : {}),
          };
          // Feature-evidence fallback (fifth design A1,
          // 2026-12-08): the mirror of the price fallback, which
          // round 4 added for fees only — the round-5 production
          // re-measurement failed on exactly this asymmetry
          // (fees bound for two companies, features did not, and
          // nothing re-searched). The trigger is binding-based,
          // not token-based: the rows are built HERE with the
          // same builder and the same post-filter, post-cap
          // inputs the chat layer will use, and a chosen company
          // whose feature cell is empty gets ONE more search
          // with a query shape different from q1/q2 (product
          // forms + サービス内容 特徴 導入実績 — no genre, no fee
          // words). Same tried-before-issuing discipline and
          // per-entity outcome record as the price fallback.
          const featureFallbackOutcomes: Record<string, "found" | "no-evidence" | "budget"> = {};
          const featureFallbackTried = new Set<string>();
          const buildRowsForChosen = () => {
            const tableSources = selected.slice(0, 10).map((source, index) => ({
              id: `S${index + 1}`,
              title: source.title,
              url: source.url,
              excerpt: source.excerpt,
            }));
            // Eighth design: the catalog's verified records
            // join the internal builds too, so a company whose
            // price/feature is already verified does not
            // trigger a fallback search for it.
            const internalCatalog = comparisonCatalogForGenre(effectiveGenre);
            if (internalCatalog) {
              tableSources.push(...verifiedComparisonSources(
                chosen.map((entity) => ({ name: entity.name, key: entity.key })),
                internalCatalog,
              ));
            }
            const tableEntities = chosen.map((entity) => {
              const originsByUrl = entityDedicatedOrigins[entity.key];
              return {
                name: entity.name,
                key: entity.key,
                dedicatedSourceIds: (entitySourceUrls[entity.key] ?? [])
                  .map((url) => tableSources.find((source) => source.url === url)?.id)
                  .filter((id): id is string => typeof id === "string"),
                ...(originsByUrl ? {
                  dedicatedSourceOrigins: Object.fromEntries(
                    Object.entries(originsByUrl).flatMap(([url, origin]) => {
                      const found = tableSources.find((source) => source.url === url);
                      return found ? [[found.id, origin] as const] : [];
                    }),
                  ),
                } : {}),
                aliases: entity.aliases ?? [],
                ...(entity.contestedAliases ? { contestedAliases: entity.contestedAliases } : {}),
                officialDomains: entity.officialDomains ?? [],
              };
            });
            return buildComparisonRows(tableEntities, tableSources, {
              genreTerms: comparisonGenreTerms(effectiveGenre),
              knownOtherCompanies: comparisonKnownExternalCompanies(effectiveGenre),
              ...(internalCatalog ? { catalog: internalCatalog } : {}),
            });
          };
          {
            const rowsNow = buildRowsForChosen();
            const featureless = chosen.filter((entity) => {
              const row = rowsNow.find((candidate) => candidate.name === entity.name);
              return row !== undefined && row.feature === null;
            });
            if (featureless.length > 0) {
              if (remainingMs() >= 1_000 && providerAccess("tavily", deps, featureless.length).enabled) {
                for (const entity of featureless) featureFallbackTried.add(entity.key);
                const featureResults = await Promise.all(
                  featureless.map((entity) => runEntitySearch(entity, `${entityPriceQueryForms(entity)} サービス内容 特徴 導入実績`, "comparison-feature-fallback")),
                );
                const excerptHash = (text: string): string => {
                  let hash = 0x811c9dc5;
                  for (let i = 0; i < text.length; i++) {
                    hash ^= text.charCodeAt(i);
                    hash = Math.imul(hash, 0x01000193);
                  }
                  return (hash >>> 0).toString(36);
                };
                featureless.forEach((entity, index) => {
                  const results = featureResults[index] ?? [];
                  companyCandidates.push(...results);
                  const pick = entityPicks.get(entity.key);
                  if (!pick) return;
                  const classified = classifyComparisonResults(results, entity);
                  // De-duplication key is (URL, excerpt hash):
                  // the same URL re-extracted with different
                  // content is new material; the identical
                  // excerpt at the same URL is not. Material
                  // order stays (query order, search rank):
                  // existing dedicated entries keep their
                  // places, new ones append in result order.
                  const seen = new Set(pick.dedicated.map((source) => `${source.url.split("#")[0]}#${excerptHash(source.excerpt)}`));
                  pick.dedicated = [...pick.dedicated, ...classified.dedicated.filter((source) => !seen.has(`${source.url.split("#")[0]}#${excerptHash(source.excerpt)}`))].slice(0, 2);
                  pick.singles = [...pick.singles, ...classified.singles];
                  pick.origins = new Map([...pick.origins, ...classified.origins]);
                });
                const featureKept = mergeFreshCandidates(companyCandidates);
                if (featureKept.length > 0) reselect();
                pinDedicatedSources();
                refreshEntitySourceMaps();
                const rowsAfter = buildRowsForChosen();
                for (const entity of featureless) {
                  const row = rowsAfter.find((candidate) => candidate.name === entity.name);
                  featureFallbackOutcomes[entity.key] = row?.feature ? "found" : "no-evidence";
                }
                comparisonOutcome = { ...comparisonOutcome, entitySourceUrls, entityDedicatedOrigins, featureFallbackOutcomes };
              } else {
                for (const entity of featureless) featureFallbackOutcomes[entity.key] = "budget";
                comparisonOutcome = { ...comparisonOutcome, featureFallbackOutcomes };
              }
            }
          }
          // Comparison stages (ChatGPT diagnosis §6-②③, register
          // §100 production re-measurement 2026-12-07): record
          // the company extraction (which names, from where, with
          // what evidence) and the per-company search (which
          // queries, how many candidates, how many adopted
          // dedicated sources pinned into the pool). The tier is
          // the adoption reason for a discovered name; a named
          // member's reason is the question itself.
          console.info("[origin-search] comparison entities", {
            mode: namedMode ? "named" : registry ? "registry" : "discovered",
            entities: chosen.map((entity) => ({
              name: entity.name,
              tier: entity.tier,
              hasEvidence: withEvidence.has(entity.name),
            })),
            requestedCount,
            discoveredCount: discovered.length,
            uncoveredCount: discovered.filter((entity) => !withEvidence.has(entity.name)).length,
          });
          console.info("[origin-search] comparison search", {
            routeHandled: comparisonRouteHandled,
            queries: comparisonQueries,
            candidateCount: companyCandidates.length,
            adoptedCount: pinned.filter((source) => selectedUrlSet.has(source.url.split("#")[0])).length,
            pinnedCount: pinned.length,
          });
          coverageRetry = {
            entityCount: discovered.length,
            uncoveredCount: discovered.filter((entity) => !withEvidence.has(entity.name)).length,
            fired: true,
            candidateCount: companyCandidates.length,
            keptCount: newKept.length,
            adoptedCount: pinned.filter((source) => selectedUrlSet.has(source.url.split("#")[0])).length,
            unnamed: unnamedObservation,
            entities: coverage.records,
          };
        }
      }
    }
    // When the comparison route ran, it already issued the
    // per-company searches (q1/q2) and pinned the dedicated sources;
    // the old per-entity retry below would only repeat those
    // queries without building a table.
    if (assessed && !comparisonRouteHandled) {
      // For discovered entities the coverage test is the stricter
      // discoveredEntityCoverage (a name found in the pool is a
      // substring of it by construction, so containment alone would
      // call everything covered). The named path keeps its
      // established title-only test.
      const uncovered = discoveredEntities
        ? discoveredEntityCoverage(selected, entities, attributes).uncovered
        : findUncoveredEntities(selected, entities);
      if (uncovered.length > 0) {
        let fired = false;
        let retryCandidateCount = 0;
        let retryKeptCount = 0;
        let retryAdoptedCount = 0;
        const targets = uncovered.slice(0, 4);
        const tavilyWanted = tavilyEnabled && providerAccess("tavily", deps, targets.length).enabled;
        if (remainingMs() >= 1_000 && (wikipediaAccess.enabled || tavilyWanted)) {
          fired = true;
          const retryRuns: Array<Promise<RouteResult>> = [];
          const retryProviders: OriginSearchProviderId[] = [];
          for (const entity of targets) {
            const retryQuery = `${entity} ${attributes.join(" ")}`;
            if (wikipediaAccess.enabled) {
              retryProviders.push("wikipedia");
              retryRuns.push(runWikipediaRoute(deps, retryQuery, searchTimeoutMs()));
              queriesIssued.push({ provider: "wikipedia", kind: "coverage-retry", query: retryQuery });
            }
            if (tavilyWanted) {
              retryProviders.push("tavily");
              retryRuns.push(runTavilyRoute(deps, retryQuery, requirement.tavilyTopic, requirement.tavilyTimeRange, searchTimeoutMs()));
              queriesIssued.push({ provider: "tavily", kind: "coverage-retry", query: retryQuery });
            }
          }
          const retryResults = await Promise.all(retryRuns);
          const retryCandidates: OriginSearchSource[] = [];
          for (const [index, result] of retryResults.entries()) {
            if (result.errorStatus === 429 && retryProviders[index] === "tavily") tavilyRateLimitCount += 1;
            if (result.sources.length > 0) {
              const provider = retryProviders[index];
              if (provider && !providersUsed.includes(provider)) providersUsed.push(provider);
              retryCandidates.push(...result.sources);
            }
            droppedByScreenCount += result.screenedOutCount ?? 0;
            if (result.screenedOutDomainCounts) {
              for (const [domain, count] of Object.entries(result.screenedOutDomainCounts)) {
                screenDropDomainCounts[domain] = (screenDropDomainCounts[domain] ?? 0) + count;
              }
            }
            if (result.screenedOutTierCounts) {
              for (const tier of Object.keys(result.screenedOutTierCounts) as OriginSourceAuthorityTier[]) {
                screenDropTierCounts[tier] += result.screenedOutTierCounts[tier];
              }
            }
          }
          retryCandidateCount = retryCandidates.length;
          if (retryCandidates.length > 0) {
            candidates = [...candidates, ...retryCandidates];
            const retryGate = evaluateOriginSourceFreshness(
              retryCandidates,
              requirement,
              questionType,
              startedAtMs,
              gateOptions,
            );
            stats = mergeFreshnessStats(stats, retryGate.stats);
            dropTallies = mergeFreshnessDropTallies(dropTallies, retryGate.dropTallies);
            freshnessDecisions = [...freshnessDecisions, ...retryGate.decisions];
            const keptUrls = new Set(kept.map((source) => source.url.split("#")[0]));
            const newKept = retryGate.kept.filter((source) => !keptUrls.has(source.url.split("#")[0]));
            retryKeptCount = newKept.length;
            if (newKept.length > 0) {
              kept = [...kept, ...newKept];
              selection = selectOriginSearchSourcesWithObservation(
                kept,
                MAX_SELECTED_SOURCES,
                {
                  editionDateFallback: officialRoutingEnabled,
                  statedDateRecency: officialRoutingEnabled,
      sourceRoleRanking: officialRoutingEnabled,
                  retrievedAtMs: startedAtMs,
                  officialSubRanking: officialRoutingEnabled,
                  expectedEdition: officialPlan?.queries[0]?.expectedEdition ?? null,
                  perArticleWikipedia: perArticleSelection,
      superlativeCategory,
      rankOrderQuestion,
                  releasePageUrls: releasePageUrlSet,
                },
              );
              selected = selection.selected;
              const selectedUrls = new Set(selected.map((source) => source.url.split("#")[0]));
              retryAdoptedCount = newKept.filter((source) => selectedUrls.has(source.url.split("#")[0])).length;
            }
          }
        }
        coverageRetry = {
          entityCount: entities.length,
          uncoveredCount: uncovered.length,
          fired,
          candidateCount: retryCandidateCount,
          keptCount: retryKeptCount,
          adoptedCount: retryAdoptedCount,
          ...(unnamedObservation
            ? {
                unnamed: unnamedObservation,
                entities: discoveredEntities
                  ? discoveredEntityCoverage(selected, entities, attributes).records
                  : coverageEntityObservations(selected, entities, attributes, false),
              }
            : {}),
        };
      } else if (unnamedObservation) {
        // The unnamed assessment ran but no retry was needed (or
        // discovery found too few names to arm one): record the
        // assessment itself, so a production run shows which
        // companies were found and whether their attribute evidence
        // arrived — the Stage B attribution for this migration.
        coverageRetry = {
          entityCount: entities.length,
          uncoveredCount: 0,
          fired: false,
          candidateCount: 0,
          keptCount: 0,
          adoptedCount: 0,
          unnamed: unnamedObservation,
          entities: discoveredEntities
            ? discoveredEntityCoverage(selected, entities, attributes).records
            : coverageEntityObservations(selected, entities, attributes, false),
        };
      }
    } else if (unnamedObservation && !comparisonRouteHandled) {
      coverageRetry = {
        entityCount: 0,
        uncoveredCount: 0,
        fired: false,
        candidateCount: 0,
        keptCount: 0,
        adoptedCount: 0,
        unnamed: unnamedObservation,
        entities: [],
      };
    }
  }

  // Extract (§2.3): only when snippets are thin or the type is number-critical
  // (price_spec / policy), only the top 2, and only inside the total budget.
  // Round-3 measure 2-3: in the statistical + official case one of
  // the two slots is reserved for the release summary page (see
  // selectOriginSearchExtractTargets), so the summary's body text
  // is not left to slot chance against index and portal pages.
  // Follow-up measure A (ANSWER_SOURCES_ONLY_DIAGNOSIS_2026-11-26):
  // a statistical question whose adopted pool already holds an
  // official-tier source extracts too. The official publication page
  // states its value in the body, while the search snippet is capped
  // at 1500 characters and may never carry it — and every downstream
  // stage (synthesis cards, evidence packet, value vote) can only
  // work with text that actually arrived, so snippet-bound evidence
  // made the latest official value unreachable even when the pool
  // held the right page. officialPlan is non-null exactly when
  // official routing is on AND the answer type is statistical
  // (STATISTICAL_ANSWER_TYPES) AND a curated topic matched, so this
  // widening stays inside "statistical + official adopted" and no
  // other question class starts extracting.
  const snippetChars = selected.reduce((sum, source) => sum + source.excerpt.length, 0);
  const statisticalOfficialExtract =
    officialPlan !== null && selected.some((source) => source.authorityTier === "official");
  const extractWanted =
    questionType === "price_spec" ||
    questionType === "policy" ||
    // Comparison requests (register §100): the per-company fee and
    // feature detail the table is built from lives in page bodies,
    // not in search snippets, so the comparison type extracts like
    // the other number-critical types.
    questionType === "comparison" ||
    snippetChars < EXTRACT_SNIPPET_THRESHOLD ||
    statisticalOfficialExtract;
  if (extractWanted && tavilyEnabled && remainingMs() >= 1_000) {
    const extractAccess = providerAccess("tavily", deps, 1);
    if (extractAccess.enabled) {
      try {
        let targets = selectOriginSearchExtractTargets(selected, statisticalOfficialExtract)
          .map((source) => source.url);
        // Comparison main route: the per-company "single" pages
        // carry the fee/feature sentences the table is built
        // from, so they are extracted FIRST (cap 4 targets).
        if (questionType === "comparison" && comparisonDedicatedSingleUrls.length > 0) {
          const selectedUrls = new Set(selected.map((source) => source.url));
          const dedicatedTargets = comparisonDedicatedSingleUrls.filter((url) => selectedUrls.has(url));
          targets = [...new Set([...dedicatedTargets, ...targets])].slice(0, 4);
        }
        const extract = await extractTavilyPages(targets, {
          fetchImpl: deps.fetchImpl,
          ...(statisticalOfficialExtract
            ? { windowCap: OFFICIAL_RELEASE_TEXT_WINDOW_CAP }
            : {}),
          timeoutMs: Math.max(1, remainingMs()),
          apiKey: tavilyApiKey(deps),
        });
        if (extract.creditsUsed > 0) deps.counter.record("tavily", extract.creditsUsed, deps.now());
        if (extract.pages.size > 0) {
          selected = selected.map((source) => {
            const text = extract.pages.get(source.url);
            return text ? { ...source, excerpt: text, evidenceLevel: "extracted" as const } : source;
          });
          if (!providersUsed.includes("tavily")) providersUsed.push("tavily");
        }
      } catch (error) {
        // Extract is an enhancement only; snippets remain the evidence.
        // A 429 here still counts toward the request's rate-limit
        // observation (対策4) — the stage's silence is about the
        // answer, not about the record.
        if (error instanceof OriginSearchProviderError && error.status === 429) {
          tavilyRateLimitCount += 1;
        }
      }
    }
  }

  // Stated-date completion (follow-up measure 3, the extract-time
  // half of measure E's material expansion): an adopted source the
  // provider returned WITHOUT a publication date keeps the vintage
  // its own text states, when that text states a full date
  // deterministically — the same stated-date reading the freshness
  // gate already trusts for official pages. This runs after the
  // gate and selection, so it changes no admission decision; it
  // only stops the adopted source's own stated date from being
  // lost on the way to the answer, where the date annotation
  // (measure E) reads it. No full date stated → no completion: an
  // unknown vintage stays unknown.
  if (officialRoutingEnabled) {
    selected = selected.map((source) => {
      if (source.publishedAt) return source;
      const statedMs = extractStatedPublicationMs(
        `${source.title}\n${source.excerpt}`,
        startedAtMs,
      );
      return statedMs === null
        ? source
        : { ...source, publishedAt: new Date(statedMs).toISOString() };
    });
  }

  const candidateStage = buildCandidateStageRecords({
    results, candidates, freshnessDecisions, kept, selected,
  });
  const candidateStageFields = {
    candidateRecords: candidateStage.records, candidateRecordsTotal: candidateStage.total,
  };
  return {
    kind: "grounded",
    questionType,
    sources: selected,
    providersUsed,
    retrievedAt,
    freshness: stats,
    freshnessVerified: stats.verifiedFreshCount > 0,
    candidateStats: summarizeCandidateStats({
      candidates,
      droppedByScreenCount,
      screenDroppedTitles,
      screenDropDomainCounts,
      screenDropTierCounts,
      freshness: stats,
      freshnessDropTallies: dropTallies,
      freshnessDecisions,
      keptCount: kept.length,
      selection: selection.observation,
      ...(officialRetry ? { officialRetry } : {}),
      ...(coverageRetry ? { coverageRetry } : {}),
      tavilyRateLimitCount,
      rescuedCandidateCount,
      freshnessRecoveryCount,
    }),
    queriesIssued,
    stageObservation: {
      questionType,
      timeAttribute: classifyOriginTimeAttribute(message, questionType, startedAtMs),
      providers: providerStageRecords(selected),
      screenDropped: droppedByScreenCount,
      rescueAdopted: rescuedCandidateCount,
      freshnessDropped: stats.droppedStaleCount + stats.droppedUndatedCount,
      freshnessRecovered: freshnessRecoveryCount,
      kept: kept.length,
      selected: selected.length,
      ...candidateStageFields,
    },
    ...(comparisonOutcome ? { comparison: comparisonOutcome } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Weather service for the chat router's dedicated weather branch      */
/* ------------------------------------------------------------------ */

export type OriginWeatherAnswerResult =
  | { ok: true; forecast: OriginWeatherForecast; text: string }
  | { ok: false; reason: "provider-not-enabled" | "place-unknown" | "provider-error" };

export async function fetchOriginWeatherAnswer(
  message: string,
  userLocation: unknown,
  depsInput: OriginSearchGroundingDeps = {},
): Promise<OriginWeatherAnswerResult> {
  const deps = resolveDeps(depsInput);
  const access = evaluateOriginSearchProviderAccess("jma", {
    env: deps.env,
    nowMs: deps.now(),
    catalog: deps.catalog,
    counter: deps.counter,
    units: 0,
  });
  if (!access.enabled) return { ok: false, reason: "provider-not-enabled" };
  const place = extractOriginWeatherPlace(message, userLocation);
  if (!place) return { ok: false, reason: "place-unknown" };
  const cacheKey = `weather:${place.toLowerCase()}`;
  const cached = deps.cache.get<OriginWeatherForecast>(cacheKey, deps.now());
  if (cached) return { ok: true, forecast: cached, text: composeOriginWeatherText(cached) };
  try {
    // The area table is a large static document; it rides the same
    // TTL cache so a warm process resolves places without refetching
    // it. Only the resolved region code — never coordinates, which
    // this route does not have — is sent onward to the forecast
    // fetch.
    let areaTable = deps.cache.get<JmaAreaTable>("jma:area-table", deps.now());
    if (!areaTable) {
      areaTable = await fetchJmaAreaTable({
        fetchImpl: deps.fetchImpl,
        timeoutMs: Math.max(deps.searchMs, 15_000),
      });
      deps.cache.set("jma:area-table", areaTable, ORIGIN_SEARCH_CACHE_TTL_MS.weather, deps.now());
    }
    const area = resolveJmaArea(areaTable, place);
    if (!area) return { ok: false, reason: "place-unknown" };
    const forecast = await fetchJmaWeather(area, {
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.searchMs,
      nowMs: deps.now(),
    });
    deps.cache.set(cacheKey, forecast, ORIGIN_SEARCH_CACHE_TTL_MS.weather, deps.now());
    return { ok: true, forecast, text: composeOriginWeatherText(forecast) };
  } catch {
    return { ok: false, reason: "provider-error" };
  }
}

/* ------------------------------------------------------------------ */
/* Market service for the grounding market branch (Stooq, keyless)     */
/* ------------------------------------------------------------------ */

export type OriginMarketAnswerResult =
  | { ok: true; quotes: OriginMarketQuote[]; text: string }
  | { ok: false; reason: "provider-not-enabled" | "no-instruments" | "provider-error" };

export async function fetchOriginMarketAnswer(
  message: string,
  depsInput: OriginSearchGroundingDeps = {},
): Promise<OriginMarketAnswerResult> {
  const deps = resolveDeps(depsInput);
  const access = evaluateOriginSearchProviderAccess("stooq", {
    env: deps.env,
    nowMs: deps.now(),
    catalog: deps.catalog,
    counter: deps.counter,
    units: 0,
  });
  if (!access.enabled) return { ok: false, reason: "provider-not-enabled" };
  const instruments = extractOriginMarketInstruments(message);
  if (instruments.length === 0) return { ok: false, reason: "no-instruments" };
  const requests = instruments.map((instrument) => ({
    symbol: instrument.symbol,
    labelJa: instrument.labelJa,
    unit: instrument.unit,
  }));
  const cacheKey = `market:${requests.map((request) => request.symbol).join(",")}`;
  const retrievedAt = new Date(deps.now()).toISOString();
  const cached = deps.cache.get<OriginMarketQuote[]>(cacheKey, deps.now());
  if (cached) return { ok: true, quotes: cached, text: composeOriginMarketText(cached, retrievedAt) };
  try {
    const quotes = await fetchStooqMarketQuotes(requests, {
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.searchMs,
    });
    deps.cache.set(cacheKey, quotes, ORIGIN_SEARCH_CACHE_TTL_MS.market, deps.now());
    return { ok: true, quotes, text: composeOriginMarketText(quotes, retrievedAt) };
  } catch {
    return { ok: false, reason: "provider-error" };
  }
}

/* ------------------------------------------------------------------ */
/* FX service for the grounding market branch (Frankfurter, keyless)   */
/* ------------------------------------------------------------------ */

export type OriginFxAnswerResult =
  | { ok: true; rate: OriginFxRate; text: string }
  | { ok: false; reason: "provider-not-enabled" | "not-fx-question" | "provider-error" };

export async function fetchOriginFxAnswer(
  message: string,
  depsInput: OriginSearchGroundingDeps = {},
): Promise<OriginFxAnswerResult> {
  const deps = resolveDeps(depsInput);
  const access = evaluateOriginSearchProviderAccess("frankfurter", {
    env: deps.env,
    nowMs: deps.now(),
    catalog: deps.catalog,
    counter: deps.counter,
    units: 0,
  });
  if (!access.enabled) return { ok: false, reason: "provider-not-enabled" };
  const request = parseOriginFxRequest(message, deps.now());
  if (!request) return { ok: false, reason: "not-fx-question" };
  // The cache holds the RATE (per pair and date); the amount is a
  // property of the question, applied at compose time, so one cached
  // rate serves every amount asked about that pair.
  const cacheKey = `fx:${request.base}/${request.quote}:${request.date ?? "latest"}`;
  const cached = deps.cache.get<OriginFxRate>(cacheKey, deps.now());
  if (cached) return { ok: true, rate: cached, text: composeOriginFxText(cached, request) };
  try {
    const rate = await fetchFrankfurterRate(
      { base: request.base, quote: request.quote, date: request.date },
      {
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.searchMs,
        nowMs: deps.now(),
      },
    );
    deps.cache.set(cacheKey, rate, ORIGIN_SEARCH_CACHE_TTL_MS.fx, deps.now());
    return { ok: true, rate, text: composeOriginFxText(rate, request) };
  } catch {
    return { ok: false, reason: "provider-error" };
  }
}

/* ------------------------------------------------------------------ */
/* Adapter + default research executor composition                     */
/* ------------------------------------------------------------------ */

const SEARCH_PROVIDER_LABELS: Readonly<Record<OriginSearchProviderId, string>> = {
  tavily: "Tavily",
  gdelt: "GDELT",
  wikipedia: "Wikipedia",
  jma: "JMA",
  stooq: "Stooq",
  frankfurter: "Frankfurter",
};

/**
 * The grounding metadata both outcome kinds carry into the research
 * result: freshness aggregates always, and the pre-gate candidate
 * observation when the generic pipeline produced one. The candidate
 * stats are copied field by field (counts and domain/tier tallies
 * only — the outcome never holds titles, excerpts, or URLs here), so
 * the routers' search logs can attribute a thin or empty result to
 * the stage that dropped it.
 */
function groundingMetadataFromOutcome(
  questionType: Exclude<OriginSearchQuestionType, "no_search">,
  providersUsed: readonly OriginSearchProviderId[],
  freshnessVerified: boolean,
  freshness: OriginSearchGroundingFreshnessStats,
  candidateStats: OriginSearchCandidateStats | undefined,
  queriesIssued?: readonly OriginSearchIssuedQuery[],
  extractedDomains?: readonly string[],
  stageObservation?: OriginSearchStageObservation,
): OriginResearchGroundingMetadata {
  return {
    questionType,
    providersUsed,
    freshnessVerified,
    verifiedFreshSourceCount: freshness.verifiedFreshCount,
    unknownDateSourceCount: freshness.unknownDateCount,
    droppedStaleSourceCount: freshness.droppedStaleCount,
    droppedUndatedSourceCount: freshness.droppedUndatedCount,
    // Round-3 measure D: which adopted sources the extract stage
    // actually reached (domains only), so a sources-only landing
    // can be attributed between "extract never targeted the page"
    // and "the fetched text held no value sentence".
    ...(extractedDomains && extractedDomains.length > 0
      ? { extractedDomains }
      : {}),
    // Stage observation (2026-12-03): the per-provider stage
    // records and the pool's stage counts, projected whole — the
    // PV-1 lesson was a projection that copied fields one by one
    // and silently dropped the one that mattered.
    ...(stageObservation ? { stageObservation } : {}),
    // Round-8 measure D: the searches this request issued (routes
    // and minimized query texts), so the research record can tell
    // "the official query never fired" from "it fired and lost".
    ...(queriesIssued && queriesIssued.length > 0
      ? {
          queriesIssued: queriesIssued.map((issued) => ({
            provider: issued.provider,
            kind: issued.kind,
            query: issued.query,
            ...(issued.includeDomains ? { includeDomains: issued.includeDomains } : {}),
            ...(issued.url ? { url: issued.url } : {}),
          })),
        }
      : {}),
    ...(candidateStats
      ? {
          candidateStats: {
            totalCount: candidateStats.totalCount,
            domainCounts: candidateStats.domainCounts,
            tierCounts: candidateStats.tierCounts,
            droppedByScreenCount: candidateStats.droppedByScreenCount,
            droppedByFreshnessCount: candidateStats.droppedByFreshnessCount,
            // Full disposition chain (案1): gate survivors, packet
            // adoptions, and every drop stage with its reasons, so the
            // per-request record closes arithmetically at each stage.
            keptCount: candidateStats.keptCount,
            selectedCount: candidateStats.selectedCount,
            droppedBySelectionCount: candidateStats.droppedBySelectionCount,
            selectionDropReasonCounts: candidateStats.selectionDropReasonCounts,
            freshnessDropTallies: candidateStats.freshnessDropTallies,
            screenDropDomainCounts: candidateStats.screenDropDomainCounts,
            screenDropTierCounts: candidateStats.screenDropTierCounts,
            ...(candidateStats.screenDroppedTitles
              ? { screenDroppedTitles: candidateStats.screenDroppedTitles }
              : {}),
            // Round-8 measure D: per-candidate gate decisions with
            // their basis dates, and the measure-B retry record.
            freshnessDecisions: candidateStats.freshnessDecisions,
            ...(candidateStats.officialRetry
              ? { officialRetry: candidateStats.officialRetry }
              : {}),
            ...(candidateStats.coverageRetry
              ? { coverageRetry: candidateStats.coverageRetry }
              : {}),
            // Tavily-resilience observation (対策4): the request's
            // Tavily 429 count, so the exhaustion approach is
            // attributable from the research record.
            tavilyRateLimitCount: candidateStats.tavilyRateLimitCount,
            // §45 step 3 (2026-12-03): the rescue adoption count.
            // The grounding stats have carried it since DR-P33, but
            // this projection copied the stats field by field and
            // missed it, so production PV-1's response showed no
            // rescuedCandidateCount at all. With the §45(b)
            // extension the rescue fires for non-empty pools too,
            // and this field is how the firing is confirmed in
            // production. Always present (0 when the rescue did
            // not fire), never omitted.
            rescuedCandidateCount: candidateStats.rescuedCandidateCount,
            freshnessRecoveryCount: candidateStats.freshnessRecoveryCount,
          },
        }
      : {}),
  };
}

export function originSearchGroundingToResearchResult(
  outcome: Extract<OriginSearchGroundingOutcome, { kind: "grounded" }>,
): OriginResearchResult {
  return {
    ok: true,
    sources: outcome.sources.map((source, index) => ({
      title: source.title,
      url: source.url,
      excerpt: source.excerpt,
      revisionTimestamp: source.publishedAt,
      sourceType: source.providerId === "wikipedia" ? "encyclopedia" as const : "web-search" as const,
      // "official-domain-match" is reserved for user-requested official-domain
      // constraints; provider-side tier knowledge must not be upgraded into it.
      sourceAuthority: source.providerId === "wikipedia" ? "secondary-reference" as const : "unclassified" as const,
      // The tier itself travels in its own field (R-PR-8c): the records
      // path's selection and slot layers use it as decision material.
      authorityTier: source.authorityTier,
      domain: source.domain,
      rank: index + 1,
      evidenceLevel: source.evidenceLevel === "extracted" ? "page-verified" as const : "snippet" as const,
      retrievedAt: outcome.retrievedAt,
      freshness: outcome.questionType === "stable"
        ? "unknown" as const
        : source.dateVerified ? "recent" as const : "unknown" as const,
    })),
    searchProvider: outcome.providersUsed.length === 1
      ? SEARCH_PROVIDER_LABELS[outcome.providersUsed[0]] as OriginResearchResult["searchProvider"]
      : "SearchGrounding",
    grounding: groundingMetadataFromOutcome(
      outcome.questionType,
      outcome.providersUsed,
      outcome.freshnessVerified,
      outcome.freshness,
      outcome.candidateStats,
      outcome.queriesIssued,
      outcome.sources
        .filter((source) => source.evidenceLevel === "extracted")
        .map((source) => source.domain),
      outcome.stageObservation,
    ),
    ...(outcome.comparison ? { comparison: outcome.comparison } : {}),
  };
}

/**
 * Default research executor: the search-grounding pipeline first, the legacy
 * research implementation only when grounding is not applicable (no search
 * needed, or no route is enabled yet — e.g. the Tavily key is not registered
 * or the free-terms evidence has expired). When an enabled route ran and
 * could not produce verified sources, the honest failure is returned as-is:
 * an unverified answer must not be dressed up by a weaker path. Callers that
 * pass `deps.noSearchFallbackType` narrow the not-applicable case: a
 * no-search-needed classification is then grounded as the named type.
 */
export function createDefaultOriginResearchExecutor(
  deps: OriginSearchGroundingDeps,
  legacyResearch: (query: string) => Promise<OriginResearchResult>,
): (query: string) => Promise<OriginResearchResult> {
  return async (query: string) => {
    const outcome = await executeOriginSearchGrounding(query, deps);
    if (outcome.kind === "grounded") return originSearchGroundingToResearchResult(outcome);
    if (outcome.kind === "unavailable") {
      return {
        ok: false,
        sources: [],
        failure: { stage: "web-search", code: "NO_RESULTS" },
        groundingFailure: outcome.reason,
        // The gate-failure metadata travels with the result so the
        // fail-closed log can attribute the empty outcome (which
        // stage dropped the candidates) instead of only naming the
        // failure code. No provider produced a usable source here,
        // so providersUsed is empty.
        grounding: groundingMetadataFromOutcome(
          outcome.questionType,
          [],
          outcome.freshness.verifiedFreshCount > 0,
          outcome.freshness,
          outcome.candidateStats,
          outcome.queriesIssued,
          undefined,
          outcome.stageObservation,
        ),
        // PR-4: the freshness-dropped candidates travel in their own
        // field (never in `sources`, which is the citable set), in
        // the same field mapping as the grounded conversion, so the
        // template fallback can re-judge their values by publication
        // point. `retrievedAt` is the moment of this conversion —
        // the retrieval just happened.
        ...(outcome.droppedSources && outcome.droppedSources.length > 0
          ? {
              droppedSources: outcome.droppedSources.map((source, index) => ({
                title: source.title,
                url: source.url,
                excerpt: source.excerpt,
                revisionTimestamp: source.publishedAt,
                sourceType: source.providerId === "wikipedia" ? "encyclopedia" as const : "web-search" as const,
                sourceAuthority: source.providerId === "wikipedia" ? "secondary-reference" as const : "unclassified" as const,
                authorityTier: source.authorityTier,
                domain: source.domain,
                rank: index + 1,
                evidenceLevel: source.evidenceLevel === "extracted" ? "page-verified" as const : "snippet" as const,
                retrievedAt: new Date().toISOString(),
                freshness: "unknown" as const,
              })),
            }
          : {}),
      };
    }
    return legacyResearch(query);
  };
}

export { ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS };

import { describe, expect, it } from "vitest";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "./originSearchProviderCatalog";
import { OriginSearchTtlCache } from "./originSearchCache";
import {
  executeOriginSearchGrounding,
  type OriginSearchGroundingDeps,
  type OriginSearchGroundingOutcome,
} from "./originSearchGrounding";
import type { OriginSearchFetch } from "./originSearchProviders";
import {
  buildComparisonRows,
  partitionComparisonRows,
} from "../research/originComparisonTable.js";
import { comparisonGenreTerms } from "./originComparisonRegistry.js";

// Register §100 fifth design A1 (2026-12-08): the
// feature-evidence fallback. When the collected material binds
// a company's fee but no feature, ONE more search is issued
// with a feature-shaped query (different from q1/q2), its
// outcome is recorded per entity, and the attempt is never
// repeated inside the same request.

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const TEST_CATALOG = DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG.map((entry) =>
  entry.providerId === "gdelt" || entry.providerId === "wikipedia" || entry.providerId === "tavily"
    ? { ...entry, verifiedAt: "2026-11-07T00:00:00.000Z", reviewAfter: "2026-12-31T00:00:00.000Z" }
    : entry);

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

type Page = { title: string; url: string; content: string; score?: number };

const AGGREGATE: Page[] = [
  {
    title: "福利厚生サービスの費用相場と料金比較",
    url: "https://example.jp/aggregate",
    content: "福利厚生サービスの料金は月額制が中心です。ベネフィット・ワン、リロクラブ、イーウェルの各社は人数規模で料金体系が変わります。",
    score: 0.9,
  },
];

// q1/q2 pages per company: Relo states a fee only (no feature
// cue anywhere), the other two complete on their own.
const COMPANY_PAGES: Record<string, Page> = {
  "リロクラブ": {
    title: "福利厚生倶楽部の料金プラン",
    url: "https://example.jp/relo-price",
    content: "福利厚生倶楽部の料金は従業員1人あたり月額500円からです。コースと人数規模で決まります。",
    score: 0.9,
  },
  "ベネフィット・ワン": {
    title: "ベネフィット・ステーションの料金と特徴",
    url: "https://example.jp/benefit",
    content: "ベネフィット・ステーションは月額1,000円から利用できます。ベネフィット・ステーションの特徴は、旅行・レジャーのメニューが豊富です。",
    score: 0.9,
  },
  "イーウェル": {
    title: "WELBOXの料金と特徴",
    url: "https://example.jp/welbox",
    content: "WELBOXの料金は1人あたり月額300円から600円です。WELBOXの特徴は、健康支援メニューの充実です。",
    score: 0.9,
  },
};

const RELO_FEATURE_PAGE: Page = {
  title: "福利厚生倶楽部のサービス内容と特徴 | リロクラブ",
  url: "https://example.jp/relo-feature",
  content: "福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さです。導入実績は多くの企業に及びます。",
  score: 0.9,
};

function makeFetch(fallbackPage: Page | null) {
  const queries: string[] = [];
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    if (url.includes("api.tavily.com/search")) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
      const query = body.query ?? "";
      queries.push(query);
      // The feature-fallback query is the only one carrying
      // 導入実績 (q1 carries 料金, q2 carries the genre).
      if (query.includes("導入実績")) {
        return jsonResponse({ results: fallbackPage ? [fallbackPage] : [] });
      }
      for (const [company, page] of Object.entries(COMPANY_PAGES)) {
        if (query.includes(company) || query.includes("福利厚生倶楽部") && company === "リロクラブ"
          || query.includes("ベネフィット・ステーション") && company === "ベネフィット・ワン"
          || query.includes("WELBOX") && company === "イーウェル") {
          return jsonResponse({ results: [page] });
        }
      }
      return jsonResponse({ results: AGGREGATE });
    }
    if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
    if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: [] });
    throw new Error(`unexpected URL: ${url}`);
  };
  return { fetchImpl, queries };
}

function makeDeps(fetchImpl: OriginSearchFetch): OriginSearchGroundingDeps {
  return {
    env: { TAVILY_API_KEY: "tvly-test-key" },
    now: () => NOW,
    counter: new OriginSearchUsageCounter(),
    cache: new OriginSearchTtlCache(),
    catalog: TEST_CATALOG,
    fetchImpl,
  };
}

function groundedOf(outcome: OriginSearchGroundingOutcome) {
  if (outcome.kind !== "grounded") throw new Error(`expected grounded, got ${outcome.kind}`);
  return outcome;
}

function rowsOf(outcome: ReturnType<typeof groundedOf>) {
  const sources = outcome.sources.map((source, index) => ({
    id: `S${index + 1}`,
    title: source.title,
    url: source.url,
    excerpt: source.excerpt,
  }));
  const byUrl = new Map(sources.map((source) => [source.url, source.id]));
  const entities = (outcome.comparison?.entities ?? []).map((entity) => ({
    name: entity.name,
    key: entity.key,
    dedicatedSourceIds: (outcome.comparison?.entitySourceUrls[entity.key] ?? [])
      .map((url) => byUrl.get(url))
      .filter((id): id is string => typeof id === "string"),
    aliases: entity.aliases ?? [],
    officialDomains: entity.officialDomains ?? [],
  }));
  return buildComparisonRows(entities, sources, {
    genreTerms: comparisonGenreTerms(outcome.comparison?.genre ?? ""),
  });
}

const QUESTION = "福利厚生サービスの大手3社を比較して";

describe("§100 round 5 A1: feature-evidence fallback", () => {
  it("issues exactly one feature search for the featureless company and completes its row", async () => {
    const { fetchImpl, queries } = makeFetch(RELO_FEATURE_PAGE);
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    const fallbackQueries = queries.filter((query) => query.includes("導入実績"));
    expect(fallbackQueries).toHaveLength(1);
    expect(fallbackQueries[0]).toContain("福利厚生倶楽部");
    const relo = outcome.comparison?.entities.find((entity) => entity.name === "リロクラブ");
    expect(relo).toBeDefined();
    expect(outcome.comparison?.featureFallbackOutcomes?.[relo!.key]).toBe("found");
    expect(outcome.comparison?.entitySourceUrls[relo!.key]).toContain("https://example.jp/relo-feature");
    const { complete } = partitionComparisonRows(rowsOf(outcome));
    expect(complete.map((row) => row.name)).toContain("リロクラブ");
  });

  it("records no-evidence when the fallback finds nothing bindable, and still tries only once", async () => {
    const { fetchImpl, queries } = makeFetch(null);
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    expect(queries.filter((query) => query.includes("導入実績"))).toHaveLength(1);
    const relo = outcome.comparison?.entities.find((entity) => entity.name === "リロクラブ");
    expect(outcome.comparison?.featureFallbackOutcomes?.[relo!.key]).toBe("no-evidence");
    const { complete } = partitionComparisonRows(rowsOf(outcome));
    expect(complete.map((row) => row.name)).not.toContain("リロクラブ");
  });

  it("does not issue a feature search when every chosen company already has a feature", async () => {
    const pages = { ...COMPANY_PAGES };
    pages["リロクラブ"] = {
      title: "福利厚生倶楽部の料金と特徴",
      url: "https://example.jp/relo-full",
      content: "福利厚生倶楽部の料金は従業員1人あたり月額500円からです。福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さです。",
      score: 0.9,
    };
    const queries: string[] = [];
    const fetchImpl: OriginSearchFetch = async (url, init) => {
      if (url.includes("api.tavily.com/search")) {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
        const query = body.query ?? "";
        queries.push(query);
        for (const [company, page] of Object.entries(pages)) {
          if (query.includes(company) || query.includes("福利厚生倶楽部") && company === "リロクラブ"
            || query.includes("ベネフィット・ステーション") && company === "ベネフィット・ワン"
            || query.includes("WELBOX") && company === "イーウェル") {
            return jsonResponse({ results: [page] });
          }
        }
        return jsonResponse({ results: AGGREGATE });
      }
      if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
      if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: [] });
      throw new Error(`unexpected URL: ${url}`);
    };
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    expect(queries.filter((query) => query.includes("導入実績"))).toHaveLength(0);
    expect(outcome.comparison?.featureFallbackOutcomes).toBeUndefined();
  });
});

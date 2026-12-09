import { describe, expect, it } from "vitest";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "./originSearchProviderCatalog.js";
import { OriginSearchTtlCache } from "./originSearchCache.js";
import {
  executeOriginSearchGrounding,
  type OriginSearchGroundingDeps,
  type OriginSearchGroundingOutcome,
} from "./originSearchGrounding.js";
import type { OriginSearchFetch } from "./originSearchProviders.js";
import {
  buildComparisonRows,
  verifiedComparisonSources,
  type ComparisonTableSource,
} from "../research/originComparisonTable.js";
import {
  ORIGIN_COMPARISON_REGISTRY,
  comparisonGenreTerms,
  comparisonKnownExternalCompanies,
} from "./originComparisonRegistry.js";
import { comparisonCatalogForGenre } from "../research/originComparisonCatalog.js";

// Register §100 ninth design (2026-12-09), quality issue 1:
// the verified-record injection was unstable — general
// questions received the catalog's verified prices, but
// NAMED questions (Q2 "ベネフィット・ワンとリロクラブと
// イーウェルの違いを教えて", X1) did not, because the
// outcome carried the genre read from the name-stripped
// message, which is empty. The outcome must carry the
// registry-resolved genre, and a router-style build over
// the named outcome must fill the verified cells.

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const TEST_CATALOG = DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG.map((entry) =>
  entry.providerId === "gdelt" || entry.providerId === "wikipedia" || entry.providerId === "tavily"
    ? { ...entry, verifiedAt: "2026-11-07T00:00:00.000Z", reviewAfter: "2027-01-07T00:00:00.000Z" }
    : entry);

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

type Page = { title: string; url: string; content: string; score?: number };

function companyQueryForms(name: string): string[] {
  for (const genre of ORIGIN_COMPARISON_REGISTRY) {
    for (const company of genre.companies) {
      if (company.name === name) return [company.name, ...company.aliases];
    }
  }
  return [name];
}

function makeFetch(aggregate: Page[], pagesByCompany: Record<string, Page>) {
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    if (url.includes("api.tavily.com/search")) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
      const query = body.query ?? "";
      for (const [company, page] of Object.entries(pagesByCompany)) {
        if (companyQueryForms(company).some((form) => query.includes(form))) return jsonResponse({ results: [page] });
      }
      return jsonResponse({ results: aggregate });
    }
    if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
    if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: [] });
    throw new Error(`unexpected URL: ${url}`);
  };
  return { fetchImpl };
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

/** The router's build: sources + catalog + verified records. */
function routerStyleRows(outcome: ReturnType<typeof groundedOf>) {
  const sources: ComparisonTableSource[] = outcome.sources.map((source, index) => ({
    id: `S${index + 1}`,
    title: source.title,
    url: source.url,
    excerpt: source.excerpt,
  }));
  const genre = outcome.comparison?.genre ?? "";
  const catalog = comparisonCatalogForGenre(genre);
  if (catalog) {
    sources.push(...verifiedComparisonSources(
      (outcome.comparison?.entities ?? []).map((entity) => ({ name: entity.name, key: entity.key })),
      catalog,
    ));
  }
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
    genreTerms: comparisonGenreTerms(genre),
    knownOtherCompanies: comparisonKnownExternalCompanies(genre),
    ...(catalog ? { catalog } : {}),
  });
}

const AGGREGATE: Page[] = [
  {
    title: "福利厚生代行サービス大手3社の違いを比較｜料金・特徴も解説",
    url: "https://media.example.jp/welfare-agency-compare/",
    content: "福利厚生代行サービスの大手3社、ベネフィット・ワン、リロクラブ、イーウェルの違いを解説します。料金体系や特徴の違いを比較します。",
    score: 0.9,
  },
];

const PAGES: Record<string, Page> = {
  "ベネフィット・ワン": {
    title: "福利厚生サービス「ベネフィット・ステーション」｜ベネフィット・ワン",
    url: "https://www.benefit-one.co.jp/service/",
    content:
      "ベネフィット・ワンの福利厚生サービス「ベネフィット・ステーション」の料金は、会員1人あたり月額1,000円から。特徴は、旅行・レジャーを中心とした140万件以上のメニューと、導入企業1万社超の実績です。",
  },
  "リロクラブ": {
    title: "福利厚生倶楽部｜リロクラブ",
    url: "https://www.reloclub.jp/service/",
    content:
      "リロクラブの福利厚生倶楽部の料金は、従業員1人あたり月額500円から。特徴は、中小企業向けの導入しやすい価格設定と、全国提携施設の多さです。",
  },
  "イーウェル": {
    title: "WELBOXとは？価格や評判、機能｜人事DX最強ナビ",
    url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
    content:
      "WELBOXの仕様・サポート対応について、各サービスに関する問い合わせは、420席体制の専用コールセンターが受け付けています。全国の宿泊施設やレジャー施設を会員優待価格で利用できる豊富なメニューが特徴です。",
  },
};

describe("§100 ninth design: named questions activate the verified layer like general ones", () => {
  it("the named outcome carries the registry genre, and the router-style build fills the verified cells", async () => {
    const { fetchImpl } = makeFetch(AGGREGATE, PAGES);
    const outcome = groundedOf(await executeOriginSearchGrounding(
      "ベネフィット・ワンとリロクラブとイーウェルの違いを教えて",
      makeDeps(fetchImpl),
    ));
    // The genre is the registry's, not the empty name-stripped read.
    expect(outcome.comparison?.genre).toBe("福利厚生サービス");
    const rows = routerStyleRows(outcome);
    const byName = new Map(rows.map((row) => [row.name, row]));
    // Verified records win over the fixture pages' live fees.
    expect(byName.get("ベネフィット・ワン")?.price?.text).toContain("1,050円");
    expect(byName.get("ベネフィット・ワン")?.price?.text).toContain("940円");
    expect(byName.get("ベネフィット・ワン")?.price?.sourceId).toBe("V-ベネフィットワン");
    expect(byName.get("リロクラブ")?.price?.text).toContain("数百円から");
    expect(byName.get("リロクラブ")?.price?.sourceId).toBe("V-リロクラブ");
  });
});

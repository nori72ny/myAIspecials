import { describe, expect, it } from "vitest";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "./originSearchProviderCatalog";
import { OriginSearchTtlCache } from "./originSearchCache";
import {
  executeOriginSearchGrounding,
  type OriginSearchGroundingDeps,
  type OriginSearchGroundingOutcome,
} from "./originSearchGrounding";
import type { OriginSearchFetch } from "./originSearchProviders";

// DR-P17 / Q18-01 (2026-11-30): 「日本の三大都市（東京・大阪・名古屋）
// の人口と面積を表で比較してください」 was refused twice in
// production. Retrieval adopted a single tangential Wikipedia
// article (三大都市圏 — metropolitan areas and an expressway plan),
// the synthesis could not build the requested table from it, and
// nothing re-searched: the general path had no insufficiency retry,
// and source selection's one-per-domain rule caps Wikipedia at a
// single article, so a multi-entity comparison needing several
// articles of the same encyclopedia was unservable by construction.
// The stubs below reproduce that pool faithfully: the aggregate
// query's only surviving candidate is the metro article, while each
// per-entity query reaches the city's own article.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
// Behaviour tests anchor to the 2026-11-07 evidence window (see
// originSearchGrounding.test.ts): the shared gdelt/wikipedia/tavily
// entries are pinned to that window so fixture dates stay meaningful
// across evidence refreshes.
const TEST_CATALOG = DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG.map((entry) =>
  entry.providerId === "gdelt" || entry.providerId === "wikipedia" || entry.providerId === "tavily"
    ? { ...entry, verifiedAt: "2026-11-07T00:00:00.000Z", reviewAfter: "2026-12-07T00:00:00.000Z" }
    : entry);

const QUESTION = "日本の三大都市（東京・大阪・名古屋）の人口と面積を表で比較してください";

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

const METRO_EXCERPT =
  "三大都市圏は、東京圏・大阪圏・名古屋圏の総称である。三大都市圏の人口は約5,200万人で、国土面積の約2割を占める。圏域を結ぶ高速道路計画として新名神高速道路などが整備されている。";
const TOKYO_EXCERPT =
  "東京都は日本の首都であり最大の都市である。人口は約1,404万人、面積は2,194平方キロメートルで、人口密度は全国最高である。";
const OSAKA_EXCERPT =
  "大阪市は大阪府の府庁所在地である。人口は約279万人、面積は225平方キロメートルで、西日本の経済の中心地である。";
const NAGOYA_EXCERPT =
  "名古屋市は愛知県の県庁所在地である。人口は約233万人、面積は326平方キロメートルで、中部地方最大の都市である。";

function page(key: string, title: string, excerpt: string) {
  return { key, title, excerpt, description: excerpt };
}

function makeFetch() {
  const calls: string[] = [];
  const fetchImpl: OriginSearchFetch = async (url) => {
    calls.push(url);
    if (url.includes("api.tavily.com/search")) return jsonResponse({ results: [] });
    if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
    if (url.includes("/w/rest.php/v1/search/page")) {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      if (q.includes("三大都市")) return jsonResponse({ pages: [page("三大都市圏", "三大都市圏", METRO_EXCERPT)] });
      if (q.includes("東京")) return jsonResponse({ pages: [page("東京都", "東京都", TOKYO_EXCERPT)] });
      if (q.includes("大阪")) return jsonResponse({ pages: [page("大阪市", "大阪市", OSAKA_EXCERPT)] });
      if (q.includes("名古屋")) return jsonResponse({ pages: [page("名古屋市", "名古屋市", NAGOYA_EXCERPT)] });
      return jsonResponse({ pages: [] });
    }
    const bare = /\/w\/rest\.php\/v1\/page\/(.+)\/bare/.exec(url);
    if (bare) {
      return jsonResponse({
        html_url: `https://ja.wikipedia.org/wiki/${bare[1]}`,
        latest: { timestamp: "2026-11-05T00:00:00Z" },
      });
    }
    throw new Error(`unexpected URL: ${url}`);
  };
  return { fetchImpl, calls };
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

describe("entity-coverage retry (DR-P17 / Q18-01)", () => {
  it("re-searches per uncovered entity and adopts the city articles", async () => {
    const { fetchImpl, calls } = makeFetch();
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    const titles = outcome.sources.map((source) => source.title);
    expect(titles).toContain("東京都");
    expect(titles).toContain("大阪市");
    expect(titles).toContain("名古屋市");
    expect(outcome.candidateStats?.coverageRetry).toMatchObject({
      fired: true,
      uncoveredCount: 3,
    });
    expect(outcome.candidateStats?.coverageRetry?.adoptedCount).toBeGreaterThanOrEqual(3);
    const retryQueries = (outcome.queriesIssued ?? []).filter((issued) => issued.kind === "coverage-retry");
    expect(retryQueries.map((issued) => issued.query)).toEqual(
      expect.arrayContaining(["東京 人口 面積", "大阪 人口 面積", "名古屋 人口 面積"]),
    );
    expect(calls.some((url) => url.includes("/search/page"))).toBe(true);
  });

  it("does not fire when the first selection already covers every entity", async () => {
    const base = makeFetch();
    const fetchImpl: OriginSearchFetch = async (url, init) => {
      if (url.includes("/w/rest.php/v1/search/page")) {
        const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
        if (q.includes("三大都市")) {
          return jsonResponse({
            pages: [
              page("東京都", "東京都", TOKYO_EXCERPT),
              page("大阪市", "大阪市", OSAKA_EXCERPT),
              page("名古屋市", "名古屋市", NAGOYA_EXCERPT),
            ],
          });
        }
      }
      return base.fetchImpl(url, init);
    };
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    const titles = outcome.sources.map((source) => source.title);
    expect(titles).toContain("東京都");
    expect(titles).toContain("大阪市");
    expect(titles).toContain("名古屋市");
    expect(outcome.candidateStats?.coverageRetry).toBeUndefined();
  });

  it("does not fire for a question with no enumerated entities", async () => {
    const { fetchImpl } = makeFetch();
    const outcome = groundedOf(await executeOriginSearchGrounding("三大都市圏の人口と面積について教えてください", makeDeps(fetchImpl)));
    expect(outcome.candidateStats?.coverageRetry).toBeUndefined();
  });
});

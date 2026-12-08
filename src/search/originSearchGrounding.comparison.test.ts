import { describe, expect, it } from "vitest";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter } from "./originSearchProviderCatalog";
import { OriginSearchTtlCache } from "./originSearchCache";
import {
  classifyComparisonResults,
  executeOriginSearchGrounding,
  type OriginSearchGroundingDeps,
  type OriginSearchGroundingOutcome,
} from "./originSearchGrounding";
import type { OriginSearchFetch, OriginSearchSource } from "./originSearchProviders";
import type { DiscoveredComparisonEntity } from "./originComparisonDiscovery";

// Register §100 (Tavily migration, 2026-12-06): 「福利厚生サービス
// 主要3社の料金と特徴の比較表を作ってください」 abstained on every
// production run. The question names no companies, so it classified
// no_search and fell to the legacy path, whose keyless routes cannot
// carry per-company evidence; and the DR-P17 coverage retry — the
// grounded mechanism that re-searches per entity — only armed for
// NAMED enumerations. The comparison type routes the shape to the
// grounded (Tavily) pipeline, and the unnamed-enumeration coverage
// discovers the member names in the adopted comparison articles and
// runs the same per-entity retry for each discovered company.
//
// Follow-up (2026-12-07, external design adopted by the
// coordinator): discovery is now the tiered document-structure
// discovery and the per-entity retry became the per-company MAIN
// route (q1 = "name" genre 料金 月額 初期費用， parallel, with
// classified dedicated sources). These tests were updated to the
// new design with their intent preserved: the companies in the
// article are discovered, each company's own evidence is carried
// into the adopted pool, and when discovery finds too few names no
// per-company search fires (at most the one discovery search).
//
// Second design (2026-12-07, Claude, adopted by the coordinator):
// for a REGISTERED genre (welfare), the companies are fixed by
// the registry before collecting — canonical names, aliases,
// official domains, tier order, requested count plus two
// reserves — and the per-company queries carry every name form.
// The welfare tests below assert the registry behavior; the
// discovery-starvation behavior is pinned on a non-registry
// genre (life insurance), where discovery still decides.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const TEST_CATALOG = DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG.map((entry) =>
  entry.providerId === "gdelt" || entry.providerId === "wikipedia" || entry.providerId === "tavily"
    ? { ...entry, verifiedAt: "2026-11-07T00:00:00.000Z", reviewAfter: "2026-12-07T00:00:00.000Z" }
    : entry);

const QUESTION = "福利厚生サービス主要3社の料金と特徴の比較表を作ってください";

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

const ARTICLE = {
  title: "福利厚生サービスのおすすめ比較｜料金と特徴を徹底解説",
  url: "https://media.example.jp/welfare-service-compare",
  content:
    "福利厚生サービスの導入を検討する企業向けに、主要サービスの料金と特徴を比較します。本記事では、ベネフィット・ワン、リロクラブ、えらべる倶楽部を取り上げ、各社の料金体系と特徴を整理します。",
  score: 0.9,
};

const COMPANY_PAGES: Record<string, { title: string; url: string; content: string }> = {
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
  "えらべる倶楽部": {
    title: "えらべる倶楽部｜JTBベネフィット",
    url: "https://www.jtb-benefit.co.jp/service/",
    content:
      "JTBベネフィットのえらべる倶楽部の料金は、会員1人あたり月額800円から。特徴は、JTBグループの旅行商品に強いラインアップと、育児・介護支援メニューです。",
  },
};

// Per-company queries carry every name form of the company
// (service names first), so the fixture dispatches on any form.
const COMPANY_QUERY_FORMS: Record<string, string[]> = {
  "ベネフィット・ワン": ["ベネフィット・ワン", "ベネフィット・ステーション"],
  // Fourth design (2026-12-08): ライフサポート倶楽部 is Resol's
  // service — it is no longer a Relo Club query form.
  "リロクラブ": ["リロクラブ", "福利厚生倶楽部"],
  "えらべる倶楽部": ["えらべる倶楽部", "JTBベネフィット"],
};

// A priced WELBOX page: the Q3-4 fixture needs every company
// to carry price evidence (the "full" fixture has no WELBOX
// page at all, so Ewel legitimately lacks price evidence
// there and a fallback for it is correct).
const PRICED_COMPANY_PAGES: Record<string, { title: string; url: string; content: string }> = {
  ...COMPANY_PAGES,
  "イーウェル": {
    title: "福利厚生サービス「WELBOX」｜イーウェル",
    url: "https://www.ewel.co.jp/service/",
    content:
      "イーウェルのWELBOXの料金は、会員1人あたり月額300円からです。WELBOXの特徴は、健康支援メニューの充実とストレスチェックの実施支援です。",
  },
};

// Price-less company pages (features only, no fee cue): the
// Q3-3 fixture — dedicated sources exist, but no adoptable
// price evidence, so the price fallback must fire once per
// company.
const PRICELESS_COMPANY_PAGES: Record<string, { title: string; url: string; content: string }> = {
  "ベネフィット・ワン": {
    title: "福利厚生サービス「ベネフィット・ステーション」｜ベネフィット・ワン",
    url: "https://www.benefit-one.co.jp/service/",
    content:
      "ベネフィット・ワンの福利厚生サービス「ベネフィット・ステーション」の特徴は、旅行・レジャーを中心とした140万件以上のメニューと、導入企業1万社超の実績です。",
  },
  "リロクラブ": {
    title: "福利厚生倶楽部｜リロクラブ",
    url: "https://www.reloclub.jp/service/",
    content:
      "リロクラブの福利厚生倶楽部の特徴は、中小企業向けの導入しやすい価格設定と、全国提携施設の多さです。",
  },
  "イーウェル": {
    title: "福利厚生サービス「WELBOX」｜イーウェル",
    url: "https://www.ewel.co.jp/service/",
    content:
      "イーウェルのWELBOXの特徴は、健康支援メニューの充実とストレスチェックの実施支援です。",
  },
  "えらべる倶楽部": {
    title: "えらべる倶楽部｜JTBベネフィット",
    url: "https://www.jtb-benefit.co.jp/service/",
    content:
      "JTBベネフィットのえらべる倶楽部の特徴は、JTBグループの旅行商品に強いラインアップと、育児・介護支援メニューです。",
  },
};

function makeFetch(mode: "full" | "junk" | "no-enumeration" | "priceless" | "priced") {
  const calls: string[] = [];
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    calls.push(url);
    if (url.includes("api.tavily.com/search")) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
      const query = body.query ?? "";
      if (mode === "junk") {
        return jsonResponse({
          results: [
            {
              title: "家庭で作る絶品カレーのレシピ",
              url: "https://cooking.example.jp/curry",
              content: "玉ねぎを飴色になるまで炒めるのがコツです。隠し味にチョコレートを加えます。",
              score: 0.5,
            },
          ],
        });
      }
      const pages = mode === "priceless"
        ? PRICELESS_COMPANY_PAGES
        : mode === "priced"
          ? PRICED_COMPANY_PAGES
          : COMPANY_PAGES;
      const forms = mode === "priceless" || mode === "priced"
        ? {
          "ベネフィット・ワン": ["ベネフィット・ワン", "ベネフィット・ステーション"],
          "リロクラブ": ["リロクラブ", "福利厚生倶楽部"],
          "イーウェル": ["イーウェル", "WELBOX"],
          "えらべる倶楽部": ["えらべる倶楽部", "JTBベネフィット"],
        }
        : COMPANY_QUERY_FORMS;
      for (const [company, page] of Object.entries(pages)) {
        const companyForms = forms[company] ?? [company];
        if (companyForms.some((form) => query.includes(form))) return jsonResponse({ results: [page] });
      }
      if (query.includes("福利厚生")) {
        if (mode === "no-enumeration") {
          // An on-topic explainer whose title carries the fee term
          // (so it passes the relevance screen) but whose text names
          // no companies: discovery has nothing to find.
          return jsonResponse({
            results: [
              {
                title: "福利厚生サービスの料金相場と選び方",
                url: "https://media.example.jp/welfare-service-guide",
                content:
                  "福利厚生サービスの料金は企業規模や従業員数によって変わります。本記事では料金の相場と特徴や導入の流れを解説します。",
                score: 0.8,
              },
            ],
          });
        }
        return jsonResponse({ results: [ARTICLE] });
      }
      return jsonResponse({ results: [] });
    }
    if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
    if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: [] });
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

describe("unnamed-enumeration comparison coverage (register §100)", () => {
  it("fixes the companies from the registry and carries each chosen company's own evidence in", async () => {
    const { fetchImpl } = makeFetch("full");
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    const domains = new Set(outcome.sources.map((source) => source.domain));
    expect(domains.has("benefit-one.co.jp")).toBe(true);
    expect(domains.has("reloclub.jp")).toBe(true);
    expect(domains.has("jtb-benefit.co.jp")).toBe(true);

    const coverage = outcome.candidateStats?.coverageRetry;
    // Candidates are the registry's four companies (the
    // requested three plus reserves, capped at requested + 2).
    expect(coverage?.unnamed).toEqual({ requestedCount: 3, discoveredCount: 4 });
    expect(coverage?.fired).toBe(true);
    const retryQueries = (outcome.queriesIssued ?? [])
      .filter((issued) => issued.kind === "coverage-retry" && issued.provider === "tavily")
      .map((issued) => issued.query);
    // Every name form rides in the company's query (service
    // names first): a page titling itself by any form passes
    // the relevance screen and classifies as the company's own.
    expect(retryQueries).toEqual(expect.arrayContaining([
      "\"ベネフィット・ステーション\" \"ベネフィット・ワン\" 福利厚生サービス 料金 月額 初期費用",
      // Fourth design (2026-12-08): ライフサポート倶楽部 is
      // Resol's service, not Relo Club's — Relo Club's per-company
      // query no longer carries the contested name as its own form.
      "\"福利厚生倶楽部\" \"リロクラブ\" 福利厚生サービス 料金 月額 初期費用",
      "\"WELBOX\" \"イーウェル\" 福利厚生サービス 料金 月額 初期費用",
      "\"えらべる倶楽部\" \"JTBベネフィット\" 福利厚生サービス 料金 月額 初期費用",
    ]));
    const entities = coverage?.entities ?? [];
    expect(entities.map((record) => record.entity)).toEqual(
      expect.arrayContaining(["ベネフィット・ワン", "リロクラブ", "イーウェル", "JTBベネフィット"]),
    );
    // The three chosen companies carry adopted, attribute-bearing
    // evidence; the reserve with no page in this fixture
    // （イーウェル) is exactly the one the substitution passed over.
    for (const record of entities) {
      if (record.entity === "イーウェル") continue;
      expect(record.adoptedCount).toBeGreaterThanOrEqual(1);
      expect(record.attributeHit).toBe(true);
    }
    // The comparison outcome carries the table's entities — the
    // canonical registry names — each with its dedicated
    // per-company source URL.
    const comparison = outcome.comparison;
    expect(comparison?.requestedCount).toBe(3);
    expect(comparison?.entities.map((entity) => entity.name)).toEqual(
      expect.arrayContaining(["ベネフィット・ワン", "リロクラブ", "JTBベネフィット"]),
    );
    for (const entity of comparison?.entities ?? []) {
      expect(comparison?.entitySourceUrls[entity.key]?.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("fails closed when Tavily returns nothing on-topic (no legacy dressing-up)", async () => {
    const { fetchImpl } = makeFetch("junk");
    const outcome = await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl));
    expect(outcome.kind).not.toBe("grounded");
    if (outcome.kind === "unavailable") {
      expect(outcome.candidateStats?.coverageRetry).toBeUndefined();
    }
  });

  it("arms the route for the bare major-3 phrasing with no attribute, difference cue or table request", async () => {
    // The production phrasing 1 of the second re-measurement:
    // 「福利厚生サービスの大手3社を比較して」 carries none of the
    // old arming signals, so the route never armed and the
    // answer fell to the sources-only partial. A determinable
    // genre (here a registered one) arms it on the enumeration
    // shape alone.
    const { fetchImpl } = makeFetch("full");
    const outcome = groundedOf(await executeOriginSearchGrounding("福利厚生サービスの大手3社を比較して", makeDeps(fetchImpl)));
    const coverage = outcome.candidateStats?.coverageRetry;
    expect(coverage?.unnamed).toEqual({ requestedCount: 3, discoveredCount: 4 });
    expect(coverage?.fired).toBe(true);
    expect(outcome.comparison?.entities.map((entity) => entity.name)).toEqual(
      expect.arrayContaining(["ベネフィット・ワン", "リロクラブ", "JTBベネフィット"]),
    );
  });

  it("determines the companies from the registry even when the corpus enumerates none", async () => {
    // Design change (second design §1): for a registered genre
    // the corpus no longer decides the companies at all, so a
    // pool whose article names nobody cannot starve the route —
    // the registry's companies are collected per-company and
    // the comparison is built from their own pages.
    const { fetchImpl } = makeFetch("no-enumeration");
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    const coverage = outcome.candidateStats?.coverageRetry;
    expect(coverage?.unnamed).toEqual({ requestedCount: 3, discoveredCount: 4 });
    expect(coverage?.fired).toBe(true);
    expect(outcome.comparison?.entities.map((entity) => entity.name)).toEqual(
      expect.arrayContaining(["ベネフィット・ワン", "リロクラブ", "JTBベネフィット"]),
    );
  });

  it("records the unnamed assessment even when discovery finds too few names to arm the retry (non-registry genre)", async () => {
    // The discovery path still decides for genres without a
    // registry entry: a pool naming no companies records the
    // assessment, fires at most the one discovery search, and
    // runs no per-company search.
    const lifeFetch: OriginSearchFetch = async (url, init) => {
      if (url.includes("api.tavily.com/search")) {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { query?: string };
        const query = body.query ?? "";
        if (query.includes("生命保険")) {
          return jsonResponse({
            results: [
              {
                title: "生命保険の料金相場と選び方",
                url: "https://media.example.jp/life-insurance-guide",
                content:
                  "生命保険の料金は年齢や保障内容によって変わります。本記事では料金の相場と特徴や加入の流れを解説します。",
                score: 0.8,
              },
            ],
          });
        }
        return jsonResponse({ results: [] });
      }
      if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: [] });
      if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: [] });
      throw new Error(`unexpected URL: ${url}`);
    };
    const outcome = groundedOf(await executeOriginSearchGrounding(
      "生命保険の大手3社の料金と特徴を比較して",
      makeDeps(lifeFetch),
    ));
    const coverage = outcome.candidateStats?.coverageRetry;
    expect(coverage?.unnamed).toEqual({ requestedCount: 3, discoveredCount: 0 });
    expect(coverage?.fired).toBe(false);
    expect(coverage?.entities).toEqual([]);
    const retryQueries = (outcome.queriesIssued ?? []).filter((issued) => issued.kind === "coverage-retry");
    expect(retryQueries.map((issued) => issued.query)).toEqual(["生命保険 大手 シェア 会員数 比較"]);
    expect(outcome.comparison).toBeUndefined();
  });
});

describe("§100 round 4 — canonical genre queries, price fallback, classification origin (Q3-1–Q3-4)", () => {
  const q1Queries = (outcome: ReturnType<typeof groundedOf>): string[] =>
    (outcome.queriesIssued ?? [])
      .filter((issued) => issued.kind === "coverage-retry" && issued.query.endsWith("料金 月額 初期費用"))
      .map((issued) => issued.query);
  const fallbackQueries = (outcome: ReturnType<typeof groundedOf>): string[] =>
    (outcome.queriesIssued ?? [])
      .filter((issued) => issued.kind === "comparison-price-fallback")
      .map((issued) => issued.query);

  it("Q3-1: the Q3 phrasing carries the canonical genre, not the extracted one", async () => {
    const { fetchImpl } = makeFetch("full");
    const outcome = groundedOf(await executeOriginSearchGrounding(
      "福利厚生のアウトソーシング大手3社の料金と特徴を比較して",
      makeDeps(fetchImpl),
    ));
    const queries = q1Queries(outcome);
    expect(queries.length).toBeGreaterThanOrEqual(3);
    for (const query of queries) {
      expect(query).toContain("福利厚生サービス");
      expect(query).not.toContain("アウトソーシング");
    }
    expect(queries).toEqual(expect.arrayContaining([
      "\"福利厚生倶楽部\" \"リロクラブ\" 福利厚生サービス 料金 月額 初期費用",
    ]));
  });

  it("Q3-2: a user condition attached to the genre label stays in the query", async () => {
    const { fetchImpl } = makeFetch("full");
    const outcome = groundedOf(await executeOriginSearchGrounding(
      "中小企業向けの福利厚生サービスの大手3社の料金と特徴を比較して",
      makeDeps(fetchImpl),
    ));
    const queries = q1Queries(outcome);
    expect(queries.length).toBeGreaterThanOrEqual(3);
    for (const query of queries) {
      expect(query).toContain("福利厚生サービス");
      expect(query).toContain("中小企業向け");
    }
  });

  it("Q3-3: dedicated sources without price evidence fire exactly one fallback per company", async () => {
    const { fetchImpl } = makeFetch("priceless");
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    const fallbacks = fallbackQueries(outcome);
    // All four registry companies lack price evidence here.
    expect(fallbacks).toHaveLength(4);
    for (const [company, product] of [
      ["ベネフィット・ワン", "ベネフィット・ステーション"],
      ["リロクラブ", "福利厚生倶楽部"],
      ["イーウェル", "WELBOX"],
      ["JTBベネフィット", "えらべる倶楽部"],
    ] as const) {
      const matches = fallbacks.filter((query) => query.includes(`"${company}"`));
      expect(matches).toHaveLength(1);
      expect(matches[0]).toContain(`"${product}"`);
      expect(matches[0]).toContain("料金");
      // The contested name is never a fallback form.
      expect(matches[0]).not.toContain("ライフサポート倶楽部");
    }
  });

  it("Q3-4: prices present — no fallback fires", async () => {
    const { fetchImpl } = makeFetch("priced");
    const outcome = groundedOf(await executeOriginSearchGrounding(QUESTION, makeDeps(fetchImpl)));
    expect(fallbackQueries(outcome)).toEqual([]);
  });
});

describe("§100 round 4 — classification origin (Claude Q1)", () => {
  const relo: DiscoveredComparisonEntity = {
    name: "リロクラブ",
    key: "リロクラブ",
    tier: 2,
    df: 0,
    priceNear: false,
    score: 0,
    aliases: ["ライフサポート倶楽部", "福利厚生倶楽部"],
    contestedAliases: ["ライフサポート倶楽部"],
    officialDomains: ["reloclub.jp"],
  };
  const source = (title: string, url: string, excerpt = ""): OriginSearchSource => ({
    title,
    url,
    excerpt,
    providerId: "tavily",
    domain: new URL(url).hostname,
    authorityTier: "general",
    evidenceLevel: "snippet",
  });

  it("records contested_only when a source names the entity only through the contested alias", () => {
    const { dedicated, origins } = classifyComparisonResults([
      source(
        "ライフサポート倶楽部の料金プランと契約条件",
        "https://bizee.jp/business-service/life-support-club-detail",
        "ライフサポート倶楽部は月額500円から利用できます。",
      ),
    ], relo);
    expect(dedicated).toHaveLength(1);
    expect(origins.get("https://bizee.jp/business-service/life-support-club-detail")).toBe("contested_only");
  });

  it("records plain_alias for a non-contested service name", () => {
    const { origins } = classifyComparisonResults([
      source("福利厚生倶楽部の料金", "https://example.com/guide", "福利厚生倶楽部は月額500円から利用できます。"),
    ], relo);
    expect(origins.get("https://example.com/guide")).toBe("plain_alias");
  });

  it("records canonical_name for the formal name", () => {
    const { origins } = classifyComparisonResults([
      source("リロクラブのサービス", "https://example.com/guide", "リロクラブは福利厚生サービスを提供します。"),
    ], relo);
    expect(origins.get("https://example.com/guide")).toBe("canonical_name");
  });

  it("records official_domain for the company's own page", () => {
    const { origins } = classifyComparisonResults([
      source("福利厚生倶楽部のご案内", "https://www.reloclub.jp/guide", "福利厚生倶楽部の特徴は全国の提携施設の多さです。"),
    ], relo);
    expect(origins.get("https://www.reloclub.jp/guide")).toBe("official_domain");
  });
});

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG, OriginSearchUsageCounter} from "./originSearchProviderCatalog";
import { OriginSearchTtlCache} from "./originSearchCache";
import {
  executeOriginSearchGrounding,
  type OriginSearchGroundingDeps,
  type OriginSearchGroundingOutcome,
} from "./originSearchGrounding";
import type { OriginSearchFetch} from "./originSearchProviders";
import {
  buildComparisonRows,
  renderComparisonTableAnswer,
  validateComparisonCell,
  type ComparisonTableSource,
} from "../research/originComparisonTable.js";
import {
  ORIGIN_COMPARISON_REGISTRY,
  comparisonGenreTerms,
} from "./originComparisonRegistry.js";

// Register §100 follow-up verification (coordinator's plan,
// 2026-12-07): replay fixtures shaped on the five production
// search responses of 2026-12-07 (the adopted roundups' titles are
// verbatim; the excerpts carry the very prose fragments the old
// discovery harvested), plus a paraphrase and two other genres.
// Measured: top-3 entity validity, fee-cell fill (amount / free /
// sourced 要見積 all count), verbatim-validation failures, that
// no fragment-named query is ever issued, and (ChatGPT audit
// 2026-12-07) zero duplicated rows and zero duplicated source
// URLs in the rendered comparison.

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const TEST_CATALOG = DEFAULT_ORIGIN_SEARCH_PROVIDER_CATALOG.map((entry) =>
  entry.providerId === "gdelt" || entry.providerId === "wikipedia" || entry.providerId === "tavily"
  ? {...entry, verifiedAt: "2026-11-07T00:00:00.000Z", reviewAfter: "2026-12-07T00:00:00.000Z"}
  : entry);

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

type Page = { title: string; url: string; content: string; score?: number};

// Per-company queries carry every name form of the company
// (second design §1), so the fixture dispatches on any form of
// the company — its registry aliases when it has them.
function companyQueryForms(name: string): string[] {
  for (const genre of ORIGIN_COMPARISON_REGISTRY) {
    for (const company of genre.companies) {
      if (company.name === name) return [company.name, ...company.aliases];
    }
  }
  return [name];
}

function makeFetch(aggregate: Page[], pagesByCompany: Record<string, Page>) {
  const queries: string[] = [];
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    if (url.includes("api.tavily.com/search")) {
      const body = JSON.parse(typeof init?.body === "string"? init.body: "{}") as { query?: string};
      const query = body.query?? "";
      queries.push(query);
      for (const [company, page] of Object.entries(pagesByCompany)) {
        if (companyQueryForms(company).some((form) => query.includes(form))) return jsonResponse({ results: [page]});
      }
      return jsonResponse({ results: aggregate});
    }
    if (url.includes("api.tavily.com/extract")) return jsonResponse({ results: [], failed_results: []});
    if (url.includes("/w/rest.php/v1/search/page")) return jsonResponse({ pages: []});
    throw new Error(`unexpected URL: ${url}`);
  };
  return { fetchImpl, queries};
}

function makeDeps(fetchImpl: OriginSearchFetch): OriginSearchGroundingDeps {
  return {
    env: { TAVILY_API_KEY: "tvly-test-key"},
    now: () => NOW,
    counter: new OriginSearchUsageCounter(),
    cache: new OriginSearchTtlCache(),
    catalog: TEST_CATALOG,
    fetchImpl,
  };
}

function groundedOf(outcome: OriginSearchGroundingOutcome) {
  if (outcome.kind!== "grounded") throw new Error(`expected grounded, got ${outcome.kind}`);
  return outcome;
}

/** Build the deterministic rows exactly as the chat layer does. */
function rowsOf(outcome: ReturnType<typeof groundedOf>) {
  const sources: ComparisonTableSource[] = outcome.sources.map((source, index) => ({
        id: `S${index + 1}`,
        title: source.title,
        url: source.url,
        excerpt: source.excerpt,
      }));
  const byUrl = new Map(sources.map((source) => [source.url, source.id]));
  const entities = (outcome.comparison?.entities?? []).map((entity) => ({
        name: entity.name,
        key: entity.key,
        dedicatedSourceIds: (outcome.comparison?.entitySourceUrls[entity.key]?? [])
        .map((url) => byUrl.get(url))
        .filter((id): id is string => typeof id === "string"),
        aliases: entity.aliases ?? [],
        officialDomains: entity.officialDomains ?? [],
      }));
  return {
    rows: buildComparisonRows(entities, sources, {
      genreTerms: comparisonGenreTerms(outcome.comparison?.genre ?? ""),
    }),
    sources,
  };
}

function expectVerbatimCells(outcome: ReturnType<typeof groundedOf>) {
  const { rows, sources} = rowsOf(outcome);
  const byId = new Map(sources.map((source) => [source.id, source]));
  let failures = 0;
  for (const row of rows) {
    for (const cell of [row.price, row.feature]) {
      if (!cell) continue;
      const source = byId.get(cell.sourceId);
      if (!source ||!validateComparisonCell(cell, `${source.title} ${source.excerpt}`)) failures += 1;
    }
  }
  // ChatGPT functional audit 2026-12-07 (production ce3a395b):
  // the rendered comparison must contain no duplicated company
  // row and no duplicated source URL.
  const duplicateRows = rows.length - new Set(rows.map((row) => row.name)).size;
  const answer = renderComparisonTableAnswer(rows, sources, "ja");
  const listedUrls = [...answer.matchAll(/\]\((https?:[^)]+)\)/g)].map((match) => match[1]);
  const duplicateSourceUrls = listedUrls.length - new Set(listedUrls).size;
  expect(duplicateRows).toBe(0);
  expect(duplicateSourceUrls).toBe(0);
  return { rows, failures};
}

// --- Production-shaped welfare replay -------------------------------

const PRODUCTION_AGGREGATE: Page[] = [
  {
    title: "福利厚生サービス比較17選｜料金相場・独自ランキング・選び方も紹介 | アスピック｜SaaS比較サイト",
    url: "https://www.aspicjapan.org/asu/article/18878",
    content:
    "福利厚生サービス比較17選。各社はサービス提供に注力しており、中小企業でも大企業並の福利厚生が実現できます。ベネフィット・ワンは会員数が多く、リロクラブは全国の提携施設が豊富です。イーウェルは健康支援に強みがあります。料金は月額制が中心です。",
    score: 0.9,
  },
  {
    title: "福利厚生サービスの費用相場と料金比較・おすすめサービス",
    url: "https://boxil.jp/mag/a2027/",
    content:
    "福利厚生サービスの費用相場と料金比較。利用した分だけ補助する仕組みで、月額料をとらない仕組みのサービスもあります。他社の約3倍の割引率をうたうサービスも。ベネフィット・ワン、リロクラブ、イーウェルが大手です。",
    score: 0.85,
  },
  {
    title: "福利厚生サービス（代行）人気の7社を徹底比較！企業規模別の選び方も解説\u3010リロクラブ、イーウェル、ベネフィット・ワン、リソルライフサポート、Wantedly、miive、HQ\u3011 | 株式会社リロクラブ",
    url: "https://www.reloclub.jp/contents/guide/",
    content:
    "リロクラブは全国の提携施設で使える福利厚生サービスです。月額料金は1人あたり数百円から。ベネフィット・ワンやイーウェルと比較されることが多いサービスです。",
    score: 0.8,
  },
  {
    title: "福利厚生代行サービスおすすめ10選比較。メリットや選び方のポイントを徹底解説 | slide lib",
    url: "https://cone-c-slide.com/welfare/",
    content: "福利厚生代行サービスおすすめ10選比較。リソルライフサポートはカフェテリアプランが特徴です。",
    score: 0.7,
  },
  {
    title: "福利厚生サービス21選！人気ランキングや選び方、料金も解説 - 起業LOG",
    url: "https://kigyolog.com/welfare/",
    content: "福利厚生サービス21選を解説。料金や特徴を比較します。",
    score: 0.65,
  },
];

const WELFARE_PAGES: Record<string, Page> = {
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
    title: "福利厚生サービス「WELBOX」｜イーウェル",
    url: "https://www.ewel.co.jp/service/",
    content:
    "イーウェルの福利厚生サービス「WELBOX」の料金は、企業ごとに異なるため要問い合わせです。特徴は、健康診断の受診勧奨やストレスチェックなど健康支援メニューの充実です。",
  },
  "リソルライフサポート": {
    title: "福利厚生サービス｜リソルライフサポート",
    url: "https://www.resol-lifesupport.co.jp/service/",
    content:
    "リソルライフサポートの福利厚生サービスの料金は、会員1人あたり月額600円から。特徴は、カフェテリアプランで従業員が自由にメニューを選べることです。",
  },
};

const PRODUCTION_FRAGMENTS = [
  "ス提供に注力しており",
  "中小企業でも大企業並",
  "健康診断データ管理な",
  "利用した分だけ補助す",
  "料をとらない仕組みで",
  "他社の約3倍の割引率",
];

describe("production-shaped replay (register §100 follow-up)", () => {
    it("discovers the real majors, fills every fee cell, and issues no fragment query", async () => {
        const { fetchImpl, queries} = makeFetch(PRODUCTION_AGGREGATE, WELFARE_PAGES);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "福利厚生サービスの主要3社の料金と特徴を比較してください",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities?? []).map((entity) => entity.name);
        expect(new Set(names)).toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "イーウェル"]));
        for (const fragment of PRODUCTION_FRAGMENTS) {
          expect(names).not.toContain(fragment);
          expect(queries.some((query) => query.includes(fragment))).toBe(false);
        }
        const { rows, failures} = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        expect(rows).toHaveLength(3);
        const kinds = Object.fromEntries(rows.map((row) => [row.name, row.priceKind]));
        expect(kinds["ベネフィット・ワン"]).toBe("amount");
        expect(kinds["リロクラブ"]).toBe("amount");
        // イーウェル's fee is inquiry-only in the fixture, mirroring
        // the real market: the sourced 要問い合わせ cell is a valid
        // fill under the coordinator's acceptance revision.
        expect(kinds["イーウェル"]).toBe("quote");
        for (const row of rows) {
          expect(row.feature).not.toBeNull();
        }
      });

    it("arms the same route for the difference-only paraphrase", async () => {
        // The paraphrase's own retrieval shape: a real provider
        // ranks articles about 大手3社の違い for this query (the
        // shared relevance screen correctly refuses the main
        // question's roundups here — they are not about 代行/違い —
        // so the fixture returns what the query would actually
        // retrieve, not the main question's pool).
        const paraphraseAggregate: Page[] = [
          {
            title: "福利厚生代行サービス大手3社の違いを比較｜料金・特徴も解説",
            url: "https://media.example.jp/welfare-agency-compare/",
            content:
              "福利厚生代行サービスの大手3社、ベネフィット・ワン、リロクラブ、イーウェルの違いを解説します。料金体系や特徴の違いを比較します。",
            score: 0.9,
          },
          {
            title: "福利厚生代行サービスの選び方｜大手サービスの特徴と違い",
            url: "https://media2.example.jp/welfare-agency-guide/",
            content:
              "大手の福利厚生代行サービスでは、ベネフィット・ワン、リロクラブ、イーウェルが中心です。各社の違いは料金体系と提携施設数にあります。",
            score: 0.8,
          },
        ];
        const { fetchImpl} = makeFetch(paraphraseAggregate, WELFARE_PAGES);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "福利厚生代行サービスの大手3社の違いを教えてください",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities?? []).map((entity) => entity.name);
        expect(names).toHaveLength(3);
        expect(new Set(names)).toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "イーウェル"]));
        const { rows, failures } = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        expect(rows).toHaveLength(3);
      });
  });

describe("production re-measurement shapes (2026-12-07, 1/5 passed)", () => {
    it("Q2 named members: the named companies get per-company searches and a filled table", async () => {
        const { fetchImpl, queries } = makeFetch(PRODUCTION_AGGREGATE, WELFARE_PAGES);
        // ChatGPT diagnosis §6-②③: the company extraction and
        // the per-company search are recorded, so a missing fee
        // can be attributed to the extraction or to the search.
        const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
        let outcome: ReturnType<typeof groundedOf>;
        let calls: [string, unknown][] = [];
        try {
          outcome = groundedOf(await executeOriginSearchGrounding(
            "ベネフィット・ワンとリロクラブとイーウェルの違いを教えて",
            makeDeps(fetchImpl),
          ));
          // Read the recorded calls before restoring the spy —
          // mockRestore clears them.
          calls = infoSpy.mock.calls.map((call) => [String(call[0]), call[1]] as [string, unknown]);
        } finally {
          infoSpy.mockRestore();
        }
        const find = (tag: string) => calls.find(([label]) => label === tag)?.[1] as Record<string, unknown> | undefined;
        const entities = find("[origin-search] comparison entities");
        expect(entities?.mode).toBe("named");
        expect(new Set((entities?.entities as { name: string }[] | undefined)?.map((entity) => entity.name)))
          .toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "イーウェル"]));
        expect(entities?.requestedCount).toBe(3);
        const search = find("[origin-search] comparison search");
        expect(search?.routeHandled).toBe(true);
        for (const name of ["ベネフィット・ワン", "リロクラブ", "イーウェル"]) {
          expect((search?.queries as string[] | undefined)?.some((query) => query.includes(name) && query.includes("料金"))).toBe(true);
        }
        const names = (outcome.comparison?.entities ?? []).map((entity) => entity.name);
        expect(new Set(names)).toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "イーウェル"]));
        // No fragment-named query is ever issued, and each named
        // company gets its own fee search (the old named path
        // issued none of these).
        for (const fragment of PRODUCTION_FRAGMENTS) {
          expect(queries.some((query) => query.includes(fragment))).toBe(false);
        }
        for (const name of ["ベネフィット・ワン", "リロクラブ", "イーウェル"]) {
          expect(queries.some((query) => query.includes(name) && query.includes("料金"))).toBe(true);
        }
        const { rows, failures } = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        expect(rows).toHaveLength(3);
        const kinds = Object.fromEntries(rows.map((row) => [row.name, row.priceKind]));
        expect(kinds["ベネフィット・ワン"]).toBe("amount");
        expect(kinds["リロクラブ"]).toBe("amount");
        expect(kinds["イーウェル"]).toBe("quote");
        for (const row of rows) {
          expect(row.feature).not.toBeNull();
        }
      });

    it("Q2 with attributes: the named route also runs when the old coverage assessment fires", async () => {
        const { fetchImpl } = makeFetch(PRODUCTION_AGGREGATE, WELFARE_PAGES);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "ベネフィット・ワンとリロクラブとイーウェルの料金を比較して",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities ?? []).map((entity) => entity.name);
        expect(new Set(names)).toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "イーウェル"]));
        const { rows, failures } = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        expect(rows).toHaveLength(3);
        expect(rows.find((row) => row.name === "ベネフィット・ワン")?.priceKind).toBe("amount");
      });

    it("Q4 table request: a 比較表 request arms the route without a member count", async () => {
        const { fetchImpl, queries } = makeFetch(PRODUCTION_AGGREGATE, WELFARE_PAGES);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "福利厚生サービスの比較表を作って",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities ?? []).map((entity) => entity.name);
        expect(names).toContain("ベネフィット・ワン");
        expect(names).toContain("リロクラブ");
        expect(names).toContain("イーウェル");
        for (const fragment of PRODUCTION_FRAGMENTS) {
          expect(queries.some((query) => query.includes(fragment))).toBe(false);
        }
        const { rows, failures } = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        expect(rows.length).toBeGreaterThanOrEqual(3);
        const kinds = Object.fromEntries(rows.map((row) => [row.name, row.priceKind]));
        expect(kinds["ベネフィット・ワン"]).toBe("amount");
        expect(kinds["リロクラブ"]).toBe("amount");
      });

    it("Q5 genre-less difference: the difference cue arms the route and per-company searches run genre-less", async () => {
        // Same retrieval shape as the paraphrase: articles about
        // 大手3社の違い (the shared screen refuses the main
        // question's roundups here — they are not about 違い —
        // so the fixture returns what the query would actually
        // retrieve).
        const genreLessAggregate: Page[] = [
          {
            title: "福利厚生代行サービス大手3社の違いを比較｜料金・特徴も解説",
            url: "https://media.example.jp/welfare-agency-compare/",
            content:
              "福利厚生代行サービスの大手3社、ベネフィット・ワン、リロクラブ、イーウェルの違いを解説します。料金体系や特徴の違いを比較します。",
            score: 0.9,
          },
          {
            title: "福利厚生代行サービスの選び方｜大手サービスの特徴と違い",
            url: "https://media2.example.jp/welfare-agency-guide/",
            content:
              "大手の福利厚生代行サービスでは、ベネフィット・ワン、リロクラブ、イーウェルが中心です。各社の違いは料金体系と提携施設数にあります。",
            score: 0.8,
          },
        ];
        const { fetchImpl, queries } = makeFetch(genreLessAggregate, WELFARE_PAGES);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "大手3社の違い",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities ?? []).map((entity) => entity.name);
        expect(new Set(names)).toEqual(new Set(["ベネフィット・ワン", "リロクラブ", "イーウェル"]));
        // Per-company fee searches run even with no genre in the
        // query (the company name + 料金 carries the query).
        for (const name of ["ベネフィット・ワン", "リロクラブ", "イーウェル"]) {
          expect(queries.some((query) => query.includes(name) && query.includes("料金"))).toBe(true);
        }
        const { rows, failures } = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        expect(rows).toHaveLength(3);
      });
  });

describe("other genres (no welfare overfitting)", () => {
    it("クラウド会計： discovers the three products and fills their fees", async () => {
        const aggregate: Page[] = [
          {
            title: "クラウド会計ソフト比較10選｜料金と特徴",
            url: "https://media.example.jp/accounting/",
            content:
            "クラウド会計ソフトの料金と特徴を比較します。freee、マネーフォワード、弥生会計などの料金を比較し、選び方を解説します。",
            score: 0.9,
          },
          {
            title: "クラウド会計の選び方",
            url: "https://media2.example.jp/accounting-guide/",
            content: "freeeとマネーフォワードは導入実績が多く、弥生会計はサポートが手厚いです。",
            score: 0.7,
          },
        ];
        const pages: Record<string, Page> = {
          "freee": {
            title: "freee会計の料金プラン",
            url: "https://www.freee.co.jp/price/",
            content: "freee会計の料金は、月額1,980円から。特徴は、銀行口座やクレジットカードと連携して自動で仕訳できることです。",
          },
          "マネーフォワード": {
            title: "マネーフォワード クラウド会計の料金",
            url: "https://biz.moneyforward.com/price/",
            content: "マネーフォワード クラウド会計の料金は、月額2,980円から。特徴は、他サービスとの連携機能が豊富なことです。",
          },
          "弥生会計": {
            title: "弥生会計 オンラインの料金プラン",
            url: "https://www.yayoi-kk.co.jp/price/",
            content: "弥生会計 オンラインの料金は、年額30,000円のプランから。特徴は、電話サポートが充実していることです。",
          },
        };
        const { fetchImpl} = makeFetch(aggregate, pages);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "クラウド会計ソフトの主要3社の料金と特徴を比較してください",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities?? []).map((entity) => entity.name);
        expect(new Set(names)).toEqual(new Set(["freee", "マネーフォワード", "弥生会計"]));
        const { rows, failures} = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        for (const row of rows) {
          expect(row.priceKind).toBe("amount");
        }
      });

    it("勤怠管理： discovers the three systems from a bracket list title", async () => {
        const aggregate: Page[] = [
          {
            title: "勤怠管理システムおすすめ比較\u3010ジョブカン、KING OF TIME、ジンジャー、人事労務freee\u3011",
            url: "https://media.example.jp/attendance/",
            content: "勤怠管理システムの料金と特徴を比較します。各システムの導入実績やサポート体制を解説します。",
            score: 0.9,
          },
          {
            title: "勤怠管理の基礎知識",
            url: "https://media2.example.jp/attendance-guide/",
            content: "ジョブカンとKING OF TIMEは導入実績が多く、ジンジャーは人事労務の統合管理が特徴です。",
            score: 0.7,
          },
        ];
        const pages: Record<string, Page> = {
          "ジョブカン": {
            title: "ジョブカン勤怠管理の料金プラン",
            url: "https://jobcan.ne.jp/price/",
            content: "ジョブカン勤怠管理の料金は、1人あたり月額200円から。特徴は、打刻方法が多彩でシフト管理にも対応することです。",
          },
          "KING OF TIME": {
            title: "KING OF TIMEの料金プラン",
            url: "https://www.kingoftime.jp/price/",
            content: "KING OF TIMEの料金は、1人あたり月額300円です。特徴は、生体認証の打刻に対応していることです。",
          },
          "ジンジャー": {
            title: "ジンジャー勤怠の料金",
            url: "https://hcm-jinjer.com/price/",
            content: "ジンジャー勤怠の料金は要問い合わせです。特徴は、人事労務のデータを一元管理できることです。",
          },
        };
        const { fetchImpl} = makeFetch(aggregate, pages);
        const outcome = groundedOf(await executeOriginSearchGrounding(
            "勤怠管理システム大手3社の料金を比較してください",
            makeDeps(fetchImpl),
          ));
        const names = (outcome.comparison?.entities?? []).map((entity) => entity.name);
        expect(new Set(names)).toEqual(new Set(["ジョブカン", "KING OF TIME", "ジンジャー"]));
        const { rows, failures} = expectVerbatimCells(outcome);
        expect(failures).toBe(0);
        const kinds = Object.fromEntries(rows.map((row) => [row.name, row.priceKind]));
        expect(kinds["ジョブカン"]).toBe("amount");
        expect(kinds["KING OF TIME"]).toBe("amount");
        expect(kinds["ジンジャー"]).toBe("quote");
      });
  });

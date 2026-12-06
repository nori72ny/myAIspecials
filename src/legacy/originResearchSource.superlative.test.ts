import { beforeEach, describe, expect, it, vi } from "vitest";

const { secureFetch } = vi.hoisted(() => ({ secureFetch: vi.fn() }));
vi.mock("../../services/mission-engine/src/application/agent/ToolExecutor.js", () => ({ secureFetch }));

import { researchCurrentInformation } from "./originResearchSource.js";

/**
 * DR-P83 (register §100): superlative name questions that reach the
 * legacy path (the grounding pipeline does not apply) ended a
 * completed search as IRRELEVANT_RESULTS: the intent terms were the
 * fused run 「一番深」 — which no article contains (articles write
 * 「最も深い」) — plus the scope word, and the single-kanji category
 * noun never became a term, so the answer's own article scored one
 * of the two required matches and was dropped (production
 * c088945a). The intent now gains, for this shape only, the
 * category noun and the natural superlative form. Payloads mirror
 * the real articles' lead phrasing.
 */
const LAKE_PAGES = [
  {
    key: "世界一の一覧",
    title: "世界一の一覧",
    excerpt: "世界一の一覧（せかいいちのいちらん）は、世界で最も大きなもの、最も深いものなどを集めた一覧である。",
    description: "世界記録の一覧",
  },
  {
    key: "バイカル湖",
    title: "バイカル湖",
    excerpt: "バイカル湖は、シベリア南部にある淡水湖で、世界で最も深い湖である。最大水深は1,642メートルで、淡水湖としては世界最大の貯水量を持つ。",
    description: "シベリア南部の湖",
  },
];

const RIVER_PAGES = [
  {
    key: "信濃川",
    title: "信濃川",
    excerpt: "信濃川は、新潟県および長野県を流れる一級河川で、日本で最も長い川である。全長は367キロメートル。",
    description: "日本最長の河川",
  },
];

const OFF_TOPIC_PAGES = [
  {
    key: "異世界食堂",
    title: "異世界食堂",
    excerpt: "『異世界食堂』は、犬塚惇平による日本のライトノベル作品。異世界とつながる洋食屋を舞台にした物語である。",
    description: "日本のライトノベル",
  },
];

function mockLadder(pages: unknown[]) {
  secureFetch.mockImplementation(async (url: string) => {
    const target = String(url);
    const parsedTarget = new URL(target);
    const hostIs = (domain: string) =>
      parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
    if (hostIs("duckduckgo.com")) throw new Error("Fetch error: HTTP status 403");
    if (hostIs("bing.com") && parsedTarget.pathname.startsWith("/search")) {
      return "<?xml version='1.0'?><rss><channel><title>results</title></channel></rss>";
    }
    if (parsedTarget.pathname.endsWith("/w/rest.php/v1/search/page")) {
      return JSON.stringify({ pages });
    }
    if (target.includes("/w/rest.php/v1/page/")) {
      const key = decodeURIComponent(target.split("/page/")[1]?.replace(/\/bare$/, "") ?? "x");
      return JSON.stringify({
        latest: { timestamp: "2026-11-01T00:00:00Z" },
        html_url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(key)}`,
      });
    }
    throw new Error("article fetch unavailable");
  });
}

const WELFARE_WIKI_PAGES = [
  {
    key: "非正規雇用",
    title: "非正規雇用",
    excerpt: "総じて若いうちは多くの求人があるが、高齢になるにつれ新規の求人は少なくなる。福利厚生が正社員に比して充実していない。",
    description: "雇用形態",
  },
  {
    key: "福利厚生",
    title: "福利厚生",
    excerpt: "福利厚生の内容は注目される。取り組みの内容は、法律により企業に実施が義務付けられる法定福利厚生と、企業が独自に定める法定外福利厚生とに大別される。",
    description: "従業員への給与以外の報酬",
  },
];

function ddgHtml(entries: Array<{ url: string; title: string; snippet: string }>): string {
  return entries
    .map((entry) => `<div class="result"><a class="result__a" href="${entry.url}">${entry.title}</a><a class="result__snippet">${entry.snippet}</a></div>`)
    .join("\n");
}

function bingRss(entries: Array<{ url: string; title: string; description: string }>): string {
  const items = entries
    .map((entry) => `<item><title>${entry.title}</title><link>${entry.url}</link><description>${entry.description}</description></item>`)
    .join("");
  return `<?xml version='1.0'?><rss><channel><title>results</title>${items}</channel></rss>`;
}

function mockWeb(html: string | null, wikiPages: unknown[], bingXml?: string) {
  secureFetch.mockImplementation(async (url: string) => {
    const target = String(url);
    const parsedTarget = new URL(target);
    const hostIs = (domain: string) =>
      parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
    if (hostIs("duckduckgo.com")) {
      if (html === null) throw new Error("Fetch error: HTTP status 403");
      return html;
    }
    if (hostIs("bing.com") && parsedTarget.pathname.startsWith("/search")) {
      return bingXml ?? "<?xml version='1.0'?><rss><channel><title>results</title></channel></rss>";
    }
    if (parsedTarget.pathname.endsWith("/w/rest.php/v1/search/page")) {
      return JSON.stringify({ pages: wikiPages });
    }
    if (target.includes("/w/rest.php/v1/page/")) {
      const key = decodeURIComponent(target.split("/page/")[1]?.replace(/\/bare$/, "") ?? "x");
      return JSON.stringify({
        latest: { timestamp: "2026-11-01T00:00:00Z" },
        html_url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(key)}`,
      });
    }
    throw new Error("article fetch unavailable");
  });
}

describe("legacy research superlative name questions (DR-P83)", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  it("keeps the deepest-lake article for the lake question", async () => {
    mockLadder(LAKE_PAGES);
    const result = await researchCurrentInformation("世界で一番深い湖は何ですか");
    expect(result.ok).toBe(true);
    expect(result.sources.map((source) => source.title)).toContain("バイカル湖");
  });

  it("keeps the longest-river article for the river question", async () => {
    mockLadder(RIVER_PAGES);
    const result = await researchCurrentInformation("日本で一番長い川は何ですか");
    expect(result.ok).toBe(true);
    expect(result.sources.map((source) => source.title)).toContain("信濃川");
  });

  it("still abstains when the search returns only off-topic pages", async () => {
    mockLadder(OFF_TOPIC_PAGES);
    const result = await researchCurrentInformation("世界で一番深い湖は何ですか");
    expect(result.ok).toBe(false);
    expect(result.failure?.code).toBe("IRRELEVANT_RESULTS");
  });

  it("keeps the answer article for the about-form superlative question (loose category)", async () => {
    mockLadder(LAKE_PAGES);
    const result = await researchCurrentInformation("世界で一番深い湖について教えてください");
    expect(result.ok).toBe(true);
    expect(result.sources.map((source) => source.title)).toContain("バイカル湖");
  });
});

describe("legacy research aspect questions (DR-P83 general)", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  it("keeps the vendor comparison pages for the welfare comparison question via the merged web rungs", async () => {
    mockWeb(
      ddgHtml([
        {
          url: "https://example-comparison.jp/welfare-guide",
          title: "福利厚生サービス比較ガイド｜主要3社の料金と特徴",
          snippet: "ベネフィット・ワン、リロクラブ、イーウェルなど主要な福利厚生サービスの料金プランと特徴を比較。導入費用や月額費用の目安も紹介します。",
        },
        {
          url: "https://example-insurance.jp/car",
          title: "自動車保険の料金比較",
          snippet: "自動車保険の料金と補償内容の特徴を比較し、見積もりを紹介します。",
        },
      ]),
      WELFARE_WIKI_PAGES,
      bingRss([
        {
          url: "https://example-reloclub.jp/",
          title: "福利厚生サービス【公式】リロクラブ｜料金プランのご案内",
          description: "福利厚生のことならリロクラブ。12万以上の福利厚生コンテンツが利用可能。料金プランとサービスの特徴を紹介します。",
        },
      ]),
    );
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(true);
    const titles = result.sources.map((source) => source.title);
    expect(titles).toContain("福利厚生サービス比較ガイド｜主要3社の料金と特徴");
    // The Bing rung was consulted even though DuckDuckGo returned a
    // hit (F3 merging): the official vendor page is in the kept set.
    expect(titles).toContain("福利厚生サービス【公式】リロクラブ｜料金プランのご案内");
    expect(titles).not.toContain("自動車保険の料金比較");
  });

  it("drops the parts-only company article from the production failure (P1/F1/F2)", async () => {
    // The real production shape: the 名古屋鉄道 search excerpt
    // contains the decomposition parts サービス and 主要 (駅サービス
    // センター・主要駅) and NO original subject term. Under the
    // (a-general) screen without F1/F2 this passed the core rule
    // with two part matches and became the only kept source.
    mockWeb(
      ddgHtml([
        {
          url: "https://ja.wikipedia.org/wiki/名古屋鉄道",
          title: "名古屋鉄道",
          snippet: "主要駅や駅サービスセンター、駅構内売店、名鉄観光主要支店および名古屋鉄道ショッピングサイト「M‐M＠LL（エム‐モール）」などで販売していた。2019年改正時など、近年の改正では名鉄時刻表が販売されなくなっていたが、2021年10月のダイヤ改正で復活した。",
        },
      ]),
      WELFARE_WIKI_PAGES,
    );
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(false);
    expect(result.failure?.code).toBe("IRRELEVANT_RESULTS");
    expect(result.sources.map((source) => source.title)).not.toContain("名古屋鉄道");
  });

  it("applies the higher title bar both ways (F2)", async () => {
    mockWeb(
      ddgHtml([
        {
          // Title matches no intent term; excerpt has subject
          // evidence (the head part 福利厚生) but only two subject
          // matches in total — enough for the core rule, below the
          // F2 title bar (three subject matches): dropped by F2
          // alone (verified by mutation).
          url: "https://example-rail.jp/approach",
          title: "鉄道事業者の取り組み",
          snippet: "福利厚生の主要な制度について、他社との違いを説明します。",
        },
        {
          // Title matches no intent term; excerpt carries the
          // fused subject run itself plus its parts and one aspect
          // (four subject matches with subject evidence): clears
          // the F2 bar, kept.
          url: "https://example-report.jp/industry",
          title: "業界動向レポート",
          snippet: "福利厚生サービス主要各社の動向を、料金の観点で整理します。",
        },
      ]),
      WELFARE_WIKI_PAGES,
      bingRss([
        {
          url: "https://example-reloclub.jp/",
          title: "福利厚生サービス【公式】リロクラブ｜料金プランのご案内",
          description: "福利厚生のことならリロクラブ。料金プランとサービスの特徴を紹介します。",
        },
      ]),
    );
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(true);
    const titles = result.sources.map((source) => source.title);
    expect(titles).not.toContain("鉄道事業者の取り組み");
    expect(titles).toContain("業界動向レポート");
  });

  it("treats a comparison set without aspect coverage as irrelevant (F4)", async () => {
    mockWeb(
      ddgHtml([
        {
          url: "https://example-guide.jp/welfare",
          title: "福利厚生サービスのご案内",
          snippet: "福利厚生サービスの仕組みと導入の流れを案内します。",
        },
        {
          url: "https://example-intro.jp/welfare",
          title: "福利厚生サービス入門",
          snippet: "福利厚生サービスの基本を案内します。",
        },
      ]),
      WELFARE_WIKI_PAGES,
    );
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(false);
    expect(result.failure?.code).toBe("IRRELEVANT_RESULTS");
  });

  it("does not let a decomposition part anchor relevance on its own", async () => {
    mockWeb(
      ddgHtml([
        {
          url: "https://example-cloud.jp/pricing",
          title: "クラウドサービスの料金表",
          snippet: "各社のサービスと料金、特徴をまとめた比較表です。",
        },
      ]),
      WELFARE_WIKI_PAGES,
    );
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(false);
    expect(result.failure?.code).toBe("IRRELEVANT_RESULTS");
  });

  it("still abstains for the welfare question when only Wikipedia answers", async () => {
    mockWeb(null, WELFARE_WIKI_PAGES);
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(false);
    expect(result.failure?.code).toBe("IRRELEVANT_RESULTS");
  });
});

describe("legacy research query construction (DR-P83 G1/G2/G3)", () => {
  /** Mocks every fetch with empty results and records the requested URLs. */
  function mockCapture(urls: string[]) {
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      urls.push(target);
      const parsedTarget = new URL(target);
      const hostIs = (domain: string) =>
        parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
      if (hostIs("duckduckgo.com")) return "";
      if (hostIs("bing.com")) return "<?xml version='1.0'?><rss><channel></channel></rss>";
      if (parsedTarget.pathname.startsWith("/w/rest.php/v1/search/page")) {
        return JSON.stringify({ pages: [] });
      }
      throw new Error(`unexpected fetch in query-shape test: ${target}`);
    });
  }

  /** The q parameters of the WEB engines' requests only (the Wikipedia stage's raw-question search is out of G1's scope). */
  function searchQueriesOf(urls: string[]): string[] {
    return urls
      .filter((target) => {
        const host = new URL(target).hostname;
        return host === "bing.com" || host.endsWith(".bing.com")
          || host === "duckduckgo.com" || host.endsWith(".duckduckgo.com");
      })
      .map((target) => new URL(target).searchParams.get("q"))
      .filter((q): q is string => typeof q === "string" && q.length > 0);
  }

  it("builds the web query from natural words, never the fused run (G1)", async () => {
    const urls: string[] = [];
    mockCapture(urls);
    await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表を作ってください");
    const queries = searchQueriesOf(urls);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q).not.toContain("福利厚生サービス主要");
    }
    const webQuery = queries[0]!;
    expect(webQuery.split(" ")).toEqual(
      expect.arrayContaining(["福利厚生", "サービス", "主要", "料金", "特徴", "比較表"]),
    );
  });

  it("keeps a pure-kanji proper noun whole in the query", async () => {
    const urls: string[] = [];
    mockCapture(urls);
    await researchCurrentInformation("夏目漱石の経歴を教えてください");
    const webQuery = searchQueriesOf(urls)[0]!;
    expect(webQuery.split(" ")).toContain("夏目漱石");
  });

  it("keeps the single-script superlative run whole in the query", async () => {
    const urls: string[] = [];
    mockCapture(urls);
    await researchCurrentInformation("世界で一番深い湖は何ですか");
    const webQuery = searchQueriesOf(urls)[0]!;
    expect(webQuery.split(" ")).toContain("一番深");
    expect(webQuery.split(" ")).toContain("湖");
  });

  it("retries the Wikipedia search with the head part, not the fused run (G3)", async () => {
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      const parsedTarget = new URL(target);
      const hostIs = (domain: string) =>
        parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
      if (hostIs("duckduckgo.com")) return "";
      if (hostIs("bing.com")) return "<?xml version='1.0'?><rss><channel></channel></rss>";
      if (parsedTarget.pathname.startsWith("/w/rest.php/v1/search/page")) {
        const q = parsedTarget.searchParams.get("q");
        if (q === "デイサービス") {
          return JSON.stringify({
            pages: [{
              key: "デイサービス",
              title: "デイサービス",
              excerpt: "デイサービスは、介護保険法に基づく通所介護であり、事業所で入浴や食事、機能訓練などのサービスを提供する。",
              description: "介護保険の通所介護",
            }],
          });
        }
        return JSON.stringify({ pages: [] });
      }
      if (parsedTarget.pathname.includes("/w/rest.php/v1/page/")) {
        return JSON.stringify({ latest: { timestamp: "2026-01-01T00:00:00Z" } });
      }
      throw new Error(`unexpected fetch in G3 test: ${target}`);
    });
    const result = await researchCurrentInformation("デイサービス事業の概要を教えてください");
    expect(result.ok).toBe(true);
    expect(result.sources.map((source) => source.title)).toContain("デイサービス");
  });
});

describe("legacy research DuckDuckGo User-Agent (DR-P83 G4)", () => {
  // Exact host match (equality or dot-boundary suffix) — a substring
  // check would also match hosts such as "duckduckgo.com.evil.example"
  // (CodeQL js/incomplete-url-substring-sanitization).
  const isDuckDuckGoHost = (host: string) =>
    host === "duckduckgo.com" || host.endsWith(".duckduckgo.com");
  const WELFARE_QUESTION = "福利厚生サービス主要3社の料金と特徴の比較表を作ってください";
  const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

  it("fetches DuckDuckGo with a browser User-Agent and keeps the bot identity elsewhere", async () => {
    const seen: Array<{ host: string; userAgent: string | undefined }> = [];
    secureFetch.mockImplementation(async (url: string, options?: { userAgent?: string }) => {
      const target = String(url);
      const parsedTarget = new URL(target);
      seen.push({ host: parsedTarget.hostname, userAgent: options?.userAgent });
      const hostIs = (domain: string) =>
        parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
      if (hostIs("duckduckgo.com")) return "";
      if (hostIs("bing.com")) return "<?xml version='1.0'?><rss><channel></channel></rss>";
      if (parsedTarget.pathname.endsWith("/w/rest.php/v1/search/page")) {
        return JSON.stringify({ pages: WELFARE_WIKI_PAGES });
      }
      if (target.includes("/w/rest.php/v1/page/")) {
        return JSON.stringify({ latest: { timestamp: "2026-11-01T00:00:00Z" } });
      }
      throw new Error(`unexpected fetch in G4 test: ${target}`);
    });
    await researchCurrentInformation(WELFARE_QUESTION);
    const ddg = seen.filter((entry) => isDuckDuckGoHost(entry.host));
    expect(ddg.length).toBeGreaterThanOrEqual(2);
    for (const entry of ddg) expect(entry.userAgent).toBe(BROWSER_UA);
    for (const entry of seen.filter((entry) => !isDuckDuckGoHost(entry.host))) {
      expect(entry.userAgent).toBeUndefined();
    }
  });

  it("answers the welfare comparison from a real DuckDuckGo lite page (captured 2026-12-06)", async () => {
    const { readFileSync } = await import("node:fs");
    const liteHtml = readFileSync(
      "src/legacy/__fixtures__/ddg-lite-welfare-2026-12-06.html",
      "utf-8",
    );
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      const parsedTarget = new URL(target);
      const hostIs = (domain: string) =>
        parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
      // The html endpoint is 202-blocked from datacenter egress; lite
      // returns the comparison pages with a browser User-Agent.
      if (parsedTarget.hostname === "html.duckduckgo.com") throw new Error("Fetch error: HTTP status 202");
      if (parsedTarget.hostname === "lite.duckduckgo.com") return liteHtml;
      if (hostIs("bing.com")) return "<?xml version='1.0'?><rss><channel></channel></rss>";
      if (parsedTarget.pathname.endsWith("/w/rest.php/v1/search/page")) {
        return JSON.stringify({ pages: WELFARE_WIKI_PAGES });
      }
      if (target.includes("/w/rest.php/v1/page/")) {
        return JSON.stringify({ latest: { timestamp: "2026-11-01T00:00:00Z" } });
      }
      throw new Error(`unexpected fetch in G4 replay test: ${target}`);
    });
    const result = await researchCurrentInformation(WELFARE_QUESTION);
    expect(result.ok).toBe(true);
    const domains = new Set(result.sources.map((source) => source.domain));
    expect(domains.size).toBeGreaterThanOrEqual(2);
    expect(result.sources.map((source) => source.title).join(" ")).toContain("比較");
  });
});

describe("legacy research encyclopedia-stage degradation (DR-P83 §100 re-diagnosis)", () => {
  const WELFARE_QUESTION = "福利厚生サービス主要3社の料金と特徴の比較表を作ってください";
  // Web pages about the subject with NO aspect term （料金／価格／
  // 費用／相場／特徴／比較／比較表／違い） in title or snippet, so
  // the F4 coverage gate sends the run on to the encyclopedia
  // stage — the production shape (the real DDG-lite capture has
  // 比較 in a title, which answers at the web stage and never
  // reaches the encyclopedia stage).
  const NO_COVERAGE_WEB_HTML =
    '<a class="result__a" href="https://example.com/welfare">福利厚生サービスとは</a><div class="result__snippet">福利厚生サービスは、従業員の生活を支援する制度です。導入のポイントを解説します。</div>' +
    '<a class="result__a" href="https://example.org/benefits">福利厚生サービスの基礎知識</a><div class="result__snippet">企業が従業員に提供する福利厚生の種類と導入手順を紹介します。</div>';
  // Live capture shape (2026-12-06): the full-sentence Wikipedia
  // search for the welfare question returns these unrelated pages;
  // the relevance screen drops all of them.
  const JUNK_WIKI_PAGES = [
    {
      key: "日本航空",
      title: "日本航空",
      excerpt: "日本航空株式会社は、日本の航空会社である。国内線と国際線を運航している。",
      description: "日本の航空会社",
    },
    {
      key: "台湾",
      title: "台湾",
      excerpt: "台湾は、東アジアに位置する島である。台北市を最大の都市とする。",
      description: "東アジアの島",
    },
    {
      key: "名古屋鉄道",
      title: "名古屋鉄道",
      excerpt: "名古屋鉄道株式会社は、愛知県と岐阜県を中心に鉄道路線を持つ鉄道事業者である。",
      description: "日本の鉄道事業者",
    },
  ];

  // Returns the mock handler (the test installs it with
  // mockImplementation); calling mockImplementation inside here
  // AND outside would reset the mock to undefined.
  function mockWebWithWikiFailure(wikiBehavior: (q: string) => unknown) {
    return async (url: string) => {
      const target = String(url);
      const parsedTarget = new URL(target);
      const hostIs = (domain: string) =>
        parsedTarget.hostname === domain || parsedTarget.hostname.endsWith(`.${domain}`);
      if (hostIs("duckduckgo.com")) return NO_COVERAGE_WEB_HTML;
      if (hostIs("bing.com")) return "<?xml version='1.0'?><rss><channel></channel></rss>";
      if (parsedTarget.pathname.endsWith("/w/rest.php/v1/search/page")) {
        return wikiBehavior(parsedTarget.searchParams.get("q") ?? "");
      }
      if (target.includes("/w/rest.php/v1/page/")) {
        return JSON.stringify({ latest: { timestamp: "2026-11-01T00:00:00Z" } });
      }
      throw new Error(`unexpected fetch in degradation test: ${target}`);
    };
  }

  it("reports IRRELEVANT_RESULTS, not UPSTREAM_HTTP_ERROR, when the Wikipedia search is rate-limited but the retry answers", async () => {
    // Production 85a5bde0 (2026-12-06 re-measurement): the same
    // question flipped between UPSTREAM_HTTP_ERROR and
    // IRRELEVANT_RESULTS across runs. The web stage had already
    // gathered pages (their snippets carry no aspect coverage, so
    // the F4 gate sends the run on to the encyclopedia stage); a
    // 429 on the first Wikipedia search then vetoed the whole
    // research and discarded that evidence. The stage now
    // degrades: the subject retry still runs, and the verdict is
    // the honest coverage verdict.
    secureFetch.mockImplementation(mockWebWithWikiFailure((q) => {
      if (q === WELFARE_QUESTION) throw new Error("Fetch error: HTTP status 429");
      return JSON.stringify({ pages: JUNK_WIKI_PAGES });
    }));
    const result = await researchCurrentInformation(WELFARE_QUESTION);
    expect(result.ok).toBe(false);
    expect(result.sources).toEqual([]);
    expect(result.failure).toEqual({ stage: "encyclopedia-search", code: "IRRELEVANT_RESULTS" });
    expect(result.fallback).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("429");
  });

  it("still reaches a verdict when every Wikipedia call is rate-limited and the web stage has sources", async () => {
    secureFetch.mockImplementation(mockWebWithWikiFailure(() => {
      throw new Error("Fetch error: HTTP status 429");
    }));
    const result = await researchCurrentInformation(WELFARE_QUESTION);
    expect(result.ok).toBe(false);
    expect(result.failure?.stage).toBe("encyclopedia-search");
    expect(result.failure?.code).not.toBe("UPSTREAM_HTTP_ERROR");
    expect(JSON.stringify(result)).not.toContain("429");
  });
});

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

function mockWeb(html: string | null, wikiPages: unknown[]) {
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
      return "<?xml version='1.0'?><rss><channel><title>results</title></channel></rss>";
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

  it("keeps the vendor comparison page for the welfare comparison question via the web stage", async () => {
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
    );
    const result = await researchCurrentInformation("福利厚生サービス主要3社の料金と特徴の比較表");
    expect(result.ok).toBe(true);
    expect(result.searchProvider).toBe("DuckDuckGo");
    const titles = result.sources.map((source) => source.title);
    expect(titles).toContain("福利厚生サービス比較ガイド｜主要3社の料金と特徴");
    expect(titles).not.toContain("自動車保険の料金比較");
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

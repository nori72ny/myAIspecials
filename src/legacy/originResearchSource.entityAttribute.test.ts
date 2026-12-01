import { beforeEach, describe, expect, it, vi } from "vitest";

const { secureFetch } = vi.hoisted(() => ({ secureFetch: vi.fn() }));
vi.mock("../../services/mission-engine/src/application/agent/ToolExecutor.js", () => ({ secureFetch }));

import { researchCurrentInformation } from "./originResearchSource.js";

/**
 * False-abstention regression (production fee82c40, 2026-11-29):
 * the entity gate confirmed 夏目漱石 against Wikipedia and promoted
 * the question to research, but the legacy ladder then judged the
 * entity's own Wikipedia article IRRELEVANT — the relevance filter
 * required the attribute noun 経歴 to co-occur in the article's
 * title/lead, which a biography lead almost never contains — and
 * the answer ended in a provider-error abstention. These tests pin
 * the ladder with the production-shaped payloads: the attribute
 * noun names the aspect, the subject terms carry relevance.
 */
/** Host / path of a fetch target, parsed (never substring-matched). */
function targetHostname(target: string): string {
  try {
    return new URL(target).hostname;
  } catch {
    return "";
  }
}

function targetPathname(target: string): string {
  try {
    return new URL(target).pathname;
  } catch {
    return "";
  }
}

const SOSEKI_LEAD =
  "夏目 漱石（なつめ そうせき、1867年2月9日 - 1916年12月9日）は、日本の小説家・評論家・英文学者。本名は夏目金之助。代表作に『吾輩は猫である』『坊っちゃん』『こころ』などがある。";

describe("entity-attribute questions in the legacy research ladder", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  it("keeps the confirmed person's Wikipedia article (Wikipedia rung)", async () => {
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      if ((targetHostname(target) === "duckduckgo.com" || targetHostname(target) === "html.duckduckgo.com")) {
        return "<html><body><div class='anomaly'>If this persists, please contact us.</div></body></html>";
      }
      if ((targetHostname(target) === "www.bing.com" && targetPathname(target) === "/search")) {
        return "<?xml version='1.0'?><rss><channel><title>results</title></channel></rss>";
      }
      return mockWikipediaSosekiFetch(target);
    });

    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    expect(result.ok).toBe(true);
    expect(result.searchProvider).toBe("Wikipedia");
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({ title: "夏目漱石", sourceType: "encyclopedia" });
  });

  it("keeps the same article when the web rung returns it (DuckDuckGo rung)", async () => {
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      if (targetHostname(target) === "html.duckduckgo.com") {
        return `<a class="result__a" href="https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3">夏目漱石 - Wikipedia</a>`
          + `<div class="result__snippet">${SOSEKI_LEAD}</div>`;
      }
      throw new Error("article fetch unavailable");
    });

    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    expect(result.ok).toBe(true);
    expect(result.searchProvider).toBe("DuckDuckGo");
    expect(result.sources[0]).toMatchObject({ title: "夏目漱石 - Wikipedia" });
  });

  it("keeps a company's article for a 沿革 question", async () => {
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      if ((targetHostname(target) === "duckduckgo.com" || targetHostname(target) === "html.duckduckgo.com")) return "<html><body></body></html>";
      if ((targetHostname(target) === "www.bing.com" && targetPathname(target) === "/search")) {
        return "<?xml version='1.0'?><rss><channel></channel></rss>";
      }
      if (targetPathname(target).startsWith("/w/rest.php/v1/search/page")) {
        return JSON.stringify({
          pages: [{
            key: "トヨタ自動車",
            title: "トヨタ自動車",
            excerpt: "トヨタ自動車株式会社は、愛知県豊田市に本社を置く日本最大手の自動車メーカーである。世界最大級の自動車メーカーの一つであり、販売台数で世界首位級に位置する。",
            description: "日本の自動車メーカー",
          }],
        });
      }
      if (targetPathname(target).startsWith("/w/rest.php/v1/page/")) {
        return JSON.stringify({
          latest: { timestamp: "2026-11-01T00:00:00Z" },
          html_url: "https://ja.wikipedia.org/wiki/%E3%83%88%E3%83%A8%E3%82%BF%E8%87%AA%E5%8B%95%E8%BB%8A",
        });
      }
      throw new Error("article fetch unavailable");
    });

    const result = await researchCurrentInformation("トヨタ自動車の沿革を教えてください");
    expect(result.ok).toBe(true);
    expect(result.sources[0]).toMatchObject({ title: "トヨタ自動車" });
  });

  it("keeps the article for the audit phrasing, whose instruction clauses inflate the term set (DR-P26 事象1)", async () => {
    // Production f13acc6c, reproduced by the coordinator: the raw
    // sentence's full-text search returns ZERO pages (the long
    // multi-clause query matches nothing), the subject retry does
    // fetch the article — and the relevance screen then discarded
    // it, because the two-match rule counted the instruction
    // clauses' words （重要/簡潔/部分/明記…) as topic terms the
    // article's snippet never contains. The landing was a
    // provider-error abstention for a gate-confirmed biography.
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      if ((targetHostname(target) === "duckduckgo.com" || targetHostname(target) === "html.duckduckgo.com")) return "<html><body></body></html>";
      if ((targetHostname(target) === "www.bing.com" && targetPathname(target) === "/search")) {
        return "<?xml version='1.0'?><rss><channel></channel></rss>";
      }
      if (targetPathname(target).startsWith("/w/rest.php/v1/search/page")) {
        const q = new URL(target).searchParams.get("q") ?? "";
        if (q !== "夏目漱石") return JSON.stringify({ pages: [] });
        return JSON.stringify({
          pages: [{
            key: "夏目漱石",
            title: "夏目漱石",
            excerpt: SOSEKI_LEAD,
            description: "日本の小説家・評論家・英文学者",
          }],
        });
      }
      if (targetPathname(target).startsWith("/w/rest.php/v1/page/")) {
        return JSON.stringify({
          latest: { timestamp: "2026-11-01T00:00:00Z" },
          // The REST representation URL, as the live API returns
          // it: DR-P27 pins that the citation still uses /wiki/.
          html_url: "https://ja.wikipedia.org/w/rest.php/v1/page/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3/html",
        });
      }
      throw new Error("article fetch unavailable");
    });

    const result = await researchCurrentInformation(
      "夏目漱石の経歴を教えて。重要な出来事を簡潔に、出典が必要な部分は明記してください。",
    );
    expect(result.ok).toBe(true);
    expect(result.searchProvider).toBe("Wikipedia");
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({ title: "夏目漱石", sourceType: "encyclopedia" });
    expect(result.sources[0]!.url).toBe("https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3");
    expect(result.sources[0]!.url).not.toContain("rest.php");
  });

  it("does not weaken the filter for ordinary multi-term questions", async () => {
    // A non-attribute question still needs two of its subject terms
    // to co-occur: a page matching only one stays irrelevant.
    secureFetch.mockImplementation(async (url: string) => {
      const target = String(url);
      if ((targetHostname(target) === "duckduckgo.com" || targetHostname(target) === "html.duckduckgo.com")) return "<html><body></body></html>";
      if ((targetHostname(target) === "www.bing.com" && targetPathname(target) === "/search")) {
        return "<?xml version='1.0'?><rss><channel></channel></rss>";
      }
      if (targetPathname(target).startsWith("/w/rest.php/v1/search/page")) {
        return JSON.stringify({
          pages: [{
            key: "コンピュータ",
            title: "コンピュータ",
            excerpt: "コンピュータは、計算やデータ処理を行う電子機器の総称である。",
            description: "電子機器",
          }],
        });
      }
      if (targetPathname(target).startsWith("/w/rest.php/v1/page/")) {
        return JSON.stringify({
          latest: { timestamp: "2026-11-01T00:00:00Z" },
          html_url: "https://ja.wikipedia.org/wiki/%E3%82%B3%E3%83%B3%E3%83%94%E3%83%A5%E3%83%BC%E3%82%BF",
        });
      }
      throw new Error("article fetch unavailable");
    });

    const result = await researchCurrentInformation("量子コンピュータの課題は何ですか");
    expect(result.ok).toBe(false);
    expect(result.failure?.code).toBe("IRRELEVANT_RESULTS");
  });
});

async function mockWikipediaSosekiFetch(target: string): Promise<string> {
  if (targetPathname(target).startsWith("/w/rest.php/v1/search/page")) {
    return JSON.stringify({
      pages: [{
        key: "夏目漱石",
        title: "夏目漱石",
        excerpt: SOSEKI_LEAD,
        description: "日本の小説家・評論家・英文学者",
      }],
    });
  }
  if (targetPathname(target).startsWith("/w/rest.php/v1/page/")) {
    return JSON.stringify({
      latest: { timestamp: "2026-11-01T00:00:00Z" },
      html_url: "https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3",
    });
  }
  throw new Error("article fetch unavailable");
}

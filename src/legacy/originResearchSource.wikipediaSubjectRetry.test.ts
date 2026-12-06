import { beforeEach, describe, expect, it, vi } from "vitest";

const { secureFetch } = vi.hoisted(() => ({ secureFetch: vi.fn() }));
vi.mock("../../services/mission-engine/src/application/agent/ToolExecutor.js", () => ({ secureFetch }));

import { researchCurrentInformation } from "./originResearchSource.js";

/**
 * Second false-abstention layer (production 0627e583, 2026-11-29):
 * after the attribute-noun filter fix (#1589), a gate-confirmed
 * biography STILL abstained. Live capture from ja.wikipedia.org
 * showed why: the Wikipedia rung searched with the raw sentence
 * 「夏目漱石の経歴を教えてください」 and full-text ranking put the
 * subject's own article OUTSIDE the top-3 (三四郎 / 安倍能成 /
 * 故事) — the correct article never arrived for the filter to
 * keep. Searching the subject term alone ranks the article first.
 * The rung now retries once with the primary subject term when the
 * first search yields nothing relevant; the same relevance filter
 * validates the retry's results. Payloads below are the live
 * captures of 2026-11-29 (excerpts trimmed, span structure kept).
 */
const SENTENCE_QUERY_PAGES = [
  {
    key: "三四郎",
    title: "三四郎",
    excerpt: "『三四郎』（さんしろう）は、<span class=\"searchmatch\">夏目</span><span class=\"searchmatch\">漱石</span><span class=\"searchmatch\">の</span>長編小説である。1908年（明治41年）、『朝日新聞』に連載された。",
    description: "夏目漱石による日本の小説",
  },
  {
    key: "安倍能成",
    title: "安倍能成",
    excerpt: "<span class=\"searchmatch\">夏目</span><span class=\"searchmatch\">漱石</span><span class=\"searchmatch\">の</span>元<span class=\"searchmatch\">を</span>訪問する<span class=\"searchmatch\">の</span>に同行し<span class=\"searchmatch\">て</span>以来、<span class=\"searchmatch\">漱石</span><span class=\"searchmatch\">を</span>深く尊敬した。",
    description: "明治から昭和期の評論家、哲学者、教育家",
  },
  {
    key: "故事",
    title: "故事",
    excerpt: "明治時代<span class=\"searchmatch\">の</span>作家、<span class=\"searchmatch\">夏目</span><span class=\"searchmatch\">漱石</span><span class=\"searchmatch\">の</span>名前もこの故事に因むといわれている。",
    description: "ウィキメディアの一覧記事",
  },
];

const SUBJECT_QUERY_PAGES = [
  {
    key: "夏目漱石",
    title: "夏目漱石",
    excerpt: "<span class=\"searchmatch\">夏目</span> <span class=\"searchmatch\">漱石</span>（なつめ そうせき、慶応3年正月5日〈1867年2月9日〉 - 1916年〈大正5年〉12月9日）は、日本の明治末期から大正初期にかけて活躍した小説家・俳人、英文学者、教育者。本名は<span class=\"searchmatch\">夏目</span> 金之助（なつめ きんのすけ）。",
    description: "日本の小説家 (1867-1916)",
  },
  {
    key: "夏目漱石の妻",
    title: "夏目漱石の妻",
    excerpt: "『<span class=\"searchmatch\">夏目</span><span class=\"searchmatch\">漱石</span>の妻』（なつめそうせきのつま）は、NHK総合のテレビドラマである。",
    description: "2016年のNHK総合テレビドラマ",
  },
];

function mockLadder(wikiPagesByQuery: Map<string, unknown[]>) {
  const wikiSearchQueries: string[] = [];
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
      const q = new URL(target).searchParams.get("q") ?? "";
      wikiSearchQueries.push(q);
      const pages = wikiPagesByQuery.get(q);
      if (!pages) throw new Error(`unexpected wiki query: ${q}`);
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
  return wikiSearchQueries;
}

describe("Wikipedia rung subject retry", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  it("recovers the subject's own article for the Soseki biography question", async () => {
    const queries = mockLadder(new Map([
      ["夏目漱石の経歴を教えてください", SENTENCE_QUERY_PAGES],
      ["夏目漱石", SUBJECT_QUERY_PAGES],
    ]));

    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    expect(result.ok).toBe(true);
    expect(result.searchProvider).toBe("Wikipedia");
    expect(result.sources.map((source) => source.title)).toContain("夏目漱石");
    expect(queries).toEqual(["夏目漱石の経歴を教えてください", "夏目漱石"]);
  });

  it("does not retry when the first search already yields a relevant source", async () => {
    const queries = mockLadder(new Map([
      ["夏目漱石", SUBJECT_QUERY_PAGES],
    ]));

    const result = await researchCurrentInformation("夏目漱石");
    expect(result.ok).toBe(true);
    expect(queries).toEqual(["夏目漱石"]);
  });

  it("still abstains when the retry also finds nothing relevant", async () => {
    mockLadder(new Map([
      ["架空太郎の経歴を教えてください", SENTENCE_QUERY_PAGES],
      ["架空太郎", []],
    ]));

    const result = await researchCurrentInformation("架空太郎の経歴を教えてください");
    expect(result.ok).toBe(false);
    expect(result.failure?.stage).toBe("encyclopedia-search");
  });
});

describe("Wikipedia rung degradation when the first search throws (DR-P83 §100 re-diagnosis)", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  function mockLadderWithFailure(failQueries: Set<string>, wikiPagesByQuery: Map<string, unknown[]>) {
    const wikiSearchQueries: string[] = [];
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
        const q = new URL(target).searchParams.get("q") ?? "";
        wikiSearchQueries.push(q);
        if (failQueries.has(q)) throw new Error("Fetch error: HTTP status 429");
        const pages = wikiPagesByQuery.get(q);
        if (!pages) throw new Error(`unexpected wiki query: ${q}`);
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
    return wikiSearchQueries;
  }

  it("recovers through the subject retry when the first search is rate-limited", async () => {
    const queries = mockLadderWithFailure(
      new Set(["夏目漱石の経歴を教えてください"]),
      new Map([["夏目漱石", SUBJECT_QUERY_PAGES]]),
    );

    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    expect(result.ok).toBe(true);
    expect(result.searchProvider).toBe("Wikipedia");
    expect(result.sources.map((source) => source.title)).toContain("夏目漱石");
    expect(queries).toEqual(["夏目漱石の経歴を教えてください", "夏目漱石"]);
    expect(JSON.stringify(result)).not.toContain("429");
  });

  it("reports IRRELEVANT_RESULTS when the retry answers with nothing relevant after a rate-limited first search", async () => {
    mockLadderWithFailure(
      new Set(["架空太郎の経歴を教えてください"]),
      new Map([["架空太郎", SENTENCE_QUERY_PAGES]]),
    );

    const result = await researchCurrentInformation("架空太郎の経歴を教えてください");
    expect(result.ok).toBe(false);
    expect(result.sources).toEqual([]);
    expect(result.failure).toEqual({ stage: "encyclopedia-search", code: "IRRELEVANT_RESULTS" });
  });
});

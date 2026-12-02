import { beforeEach, describe, expect, it, vi } from "vitest";

const { secureFetch } = vi.hoisted(() => ({ secureFetch: vi.fn() }));
vi.mock("../../services/mission-engine/src/application/agent/ToolExecutor.js", () => ({ secureFetch }));

import {
  researchCurrentInformation,
  retrieveResearchPages,
  type OriginResearchSource,
} from "./originResearchSource.js";

/**
 * DR-P26 continuation (2026-12-02): the Wikipedia page-extraction
 * layer. Reproduced on the live 夏目漱石 article: the generic HTML
 * scrape takes the first ~900 chars of <main>, which on Wikipedia
 * is the titlebar + interlanguage-links block ("55 個の言語版" +
 * the language list + "リンクを編集") and raw infobox template
 * data — the article lead sits ~40,000 chars later. In production
 * (5ea9b6b7) the subject's article arrived via the web-search
 * path (Bing), so the synthesis received only that chrome and —
 * reading it correctly — abstained. Two structural fixes:
 * (1) retrieveResearchPages takes a Wikipedia article's excerpt
 * from the plain-text extracts API (the lead), falling back to
 * the HTML scrape only when the API is unavailable;
 * (2) the entity-attribute primary expansion also runs on the
 * web-search path, and recognises the subject's article by
 * host + exact title, not only by the encyclopedia source type.
 */
const EXTRACT_LEAD =
  "夏目漱石（なつめ そうせき、1867年2月9日 - 1916年12月9日）は、日本の小説家・俳人、英文学者、教育者。本名は夏目金之助（なつめ きんのすけ）。明治末期から大正初期にかけて活躍し、『吾輩は猫である』『坊っちゃん』『三四郎』『こころ』などを著した。大学時代に俳句を始め、正岡子規と交流した。卒業後は東京高等師範学校や松山中学校、熊本の第五高等学校で英語教師を務め、のちに文部省の命でイギリスへ留学した。帰国後は東京帝国大学で英文学を講じながら小説の執筆を本格化させ、やがて執筆に専念するため朝日新聞社に入社した。";
const EXTRACT = [
  EXTRACT_LEAD,
  "",
  "== 生涯 ==",
  "",
  "=== 生い立ち ===",
  "慶応3年正月5日（1867年2月9日）、江戸の牛込馬場下横町に生まれる。生家は江戸の名主であった。幼少期に養子に出されるなど複雑な家庭環境で育ち、のちに実家へ戻った。東京府第一中学校、大学予備門を経て帝国大学文科大学英文科へ進み、1893年に卒業した。",
  "",
  "=== 教職と留学 ===",
  "卒業後は東京高等師範学校の講師となり、愛媛県の松山中学校、熊本県の第五高等学校で英語教師を務めた。1900年には文部省から英語研究のためイギリス留学を命じられ、ロンドンに滞在した。留学中は神経衰弱に苦しんだとも伝えられる。1903年に帰国し、東京帝国大学文科大学で英文学の講師となった。",
  "",
  "=== 朝日新聞社に入社 ===",
  "1905年に『吾輩は猫である』を発表して作家としての地位を確立し、1907年には東京帝国大学の教職を辞して朝日新聞社に入社した。以後は職業作家として『三四郎』『それから』『門』『こころ』などの長編を次々に発表し、日本近代文学を代表する作家となった。1916年、『明暗』の連載途中に胃潰瘍のため死去した。",
  "",
  "== 作品 ==",
  "代表作は本文を参照。",
].join("\n");

const CHROME_HTML = `<html><body><main id="content">夏目漱石 55 個の言語版 العربية Deutsch English リンクを編集 ${"ページのメタ情報。".repeat(30)}</main></body></html>`;

function source(overrides: Partial<OriginResearchSource>): OriginResearchSource {
  return {
    title: "夏目漱石 - Wikipedia",
    url: "https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3",
    excerpt: "検索スニペット。",
    sourceType: "web-search",
    domain: "ja.wikipedia.org",
    rank: 1,
    evidenceLevel: "snippet",
    retrievedAt: "2026-12-02T00:00:00.000Z",
    freshness: "unknown",
    ...overrides,
  };
}

describe("retrieveResearchPages Wikipedia extraction (DR-P26 continuation)", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  it("takes the excerpt from the extracts API (the lead), not the chrome-headed HTML scrape", async () => {
    const calledUrls: string[] = [];
    secureFetch.mockImplementation(async (url: string) => {
      calledUrls.push(url);
      if (url.includes("api.php")) {
        return JSON.stringify({ query: { pages: [{ extract: EXTRACT }] } });
      }
      return CHROME_HTML;
    });
    const [paged] = await retrieveResearchPages([source({})]);
    expect(paged!.evidenceLevel).toBe("page-verified");
    expect(paged!.excerpt.startsWith("夏目漱石（なつめ そうせき")).toBe(true);
    expect(paged!.excerpt).not.toContain("個の言語版");
    expect(calledUrls.some((url) => url.includes("api.php"))).toBe(true);
    expect(calledUrls.some((url) => url.includes("/wiki/"))).toBe(false);
  });

  it("falls back to the HTML scrape when the extracts API is unavailable", async () => {
    secureFetch.mockImplementation(async (url: string) => {
      if (url.includes("api.php")) throw new Error("api down");
      return `<html><body><main>${"記事本文のテキストです。".repeat(20)}</main></body></html>`;
    });
    const [paged] = await retrieveResearchPages([source({})]);
    expect(paged!.evidenceLevel).toBe("page-verified");
    expect(paged!.excerpt).toContain("記事本文のテキストです");
  });

  it("does not call the extracts API for non-Wikipedia pages", async () => {
    const calledUrls: string[] = [];
    secureFetch.mockImplementation(async (url: string) => {
      calledUrls.push(url);
      return `<html><body><main>${"一般サイトの本文です。".repeat(20)}</main></body></html>`;
    });
    const [paged] = await retrieveResearchPages([
      source({ url: "https://example.com/article", domain: "example.com", title: "一般記事" }),
    ]);
    expect(paged!.evidenceLevel).toBe("page-verified");
    expect(paged!.excerpt).toContain("一般サイトの本文です");
    expect(calledUrls.some((url) => url.includes("api.php"))).toBe(false);
  });
});

describe("researchCurrentInformation web path (DR-P26 continuation)", () => {
  beforeEach(() => {
    secureFetch.mockReset();
  });

  it("expands the subject's article on the web-search path too", async () => {
    const rss = `<?xml version="1.0"?><rss><channel>
      <item><title>夏目漱石 - Wikipedia</title><link>https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3</link><description>夏目漱石（1867年 - 1916年）は日本の小説家である。</description></item>
    </channel></rss>`;
    secureFetch.mockImplementation(async (url: string) => {
      if (url.includes("duckduckgo")) throw new Error("ddg down");
      if (url.includes("format=rss")) return rss;
      if (url.includes("api.php")) {
        return JSON.stringify({ query: { pages: [{ extract: EXTRACT }] } });
      }
      return CHROME_HTML;
    });
    const result = await researchCurrentInformation("夏目漱石の経歴を教えて", new Date("2026-12-02T00:00:00.000Z"));
    expect(result.ok).toBe(true);
    expect(result.entityPrimaryExpansion?.status).toBe("expanded");
    const soseki = result.sources.find((entry) => {
      try {
        return new URL(entry.url).hostname === "ja.wikipedia.org";
      } catch {
        return false;
      }
    });
    expect(soseki).toBeDefined();
    expect(soseki!.excerpt).toContain("朝日新聞社に入社した");
    expect(soseki!.excerpt).not.toContain("個の言語版");
  });
});

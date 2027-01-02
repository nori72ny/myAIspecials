import { describe, expect, it } from "vitest";
import {
  extractOriginPageText,
  searchTavilySources,
  windowOriginExtractText,
  type OriginSearchFetch,
  type OriginSearchSource,
} from "./originSearchProviders.js";
import { selectOriginSearchSourcesWithObservation } from "./originSearchGrounding.js";

/**
 * Headline-pool slice (2027-01-02 production measurement, build
 * 4568857c, PR #2044): the job-offer ratio formed its official
 * headline licence (2/2 confirmed) while the unemployment rate and
 * real GDP growth stayed at 0/2 with
 * winnerOfficialAlignment=no-official-headline. Reading the probe's
 * candidate records against the pool shows the official VALUE
 * document never reached the selected pool in either question:
 *
 *  - GDP: ESRI's 「結果の概要」 (the release summary) was
 *    screen-dropped in both runs — its generic title carries no
 *    topic term, and the relevance screen requires a title hit —
 *    while the statistics-table index page (no value sentence)
 *    took the esri.cao.go.jp slot. The pool held an official
 *    source, so the screen-annihilation rescue never fired.
 *  - Unemployment: the deterministic release pages are the index
 *    page plus the summary PDF (gaiyou.pdf) on the SAME domain.
 *    Selection's one-per-domain rule keeps only one of them, and
 *    the index page (whose excerpt states no usable headline
 *    sentence) sorts first, so even when the summary PDF's text
 *    is fetched it is duplicate-domain dropped. The extract
 *    window (2000 chars) additionally cuts the value sentence out
 *    of long official documents whose earlier numeric sentences
 *    fill the window first （就業率・就業者数 precede 完全失業率）.
 *
 * The fixes are pool-formation only; no licence/gate condition
 * moves. An official headline still has to exist in the pool for
 * anything to fire, and forecast/background/split/superseded
 * abstentions are untouched.
 */

function tavilyFetch(results: unknown[]): OriginSearchFetch {
  return async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ results }),
  });
}

describe("relevance screen: official summary with a generic title", () => {
  it("keeps ESRI's 結果の概要 when its excerpt names the asked figure", async () => {
    const outcome = await searchTavilySources("最新の実質GDP成長率を教えてください", {
      fetchImpl: tavilyFetch([
        {
          title: "結果の概要 : 経済社会総合研究所 - 内閣府",
          url: "https://www.esri.cao.go.jp/jp/sna/data/data_list/sokuhou/files/2026/qe263_2/pdf/gaiyou2632.pdf",
          content:
            "2026年7～9月期四半期別GDP速報（2次速報値）。実質GDP成長率は前期比-0.2％、年率換算-0.8％となった。",
          score: 0.9,
        },
      ]),
      apiKey: "test-key",
      topic: "general",
      timeRange: "year",
    });
    expect(outcome.sources.map((source) => source.domain)).toEqual(["esri.cao.go.jp"]);
    expect(outcome.screenedOutCount).toBe(0);
  });

  it("still drops a general-tier page with a generic title on excerpt matches alone", async () => {
    const outcome = await searchTavilySources("最新の実質GDP成長率を教えてください", {
      fetchImpl: tavilyFetch([
        {
          title: "結果の概要",
          url: "https://example.com/gdp-summary",
          content: "実質GDP成長率は前期比-0.2％となった。",
          score: 0.9,
        },
      ]),
      apiKey: "test-key",
      topic: "general",
      timeRange: "year",
    });
    expect(outcome.sources).toEqual([]);
    expect(outcome.screenedOutCount).toBe(1);
  });

  it("still drops an official page whose excerpt shares only incidental terms", async () => {
    const outcome = await searchTavilySources("最新の実質GDP成長率を教えてください", {
      fetchImpl: tavilyFetch([
        {
          title: "結果の概要 : 経済社会総合研究所 - 内閣府",
          url: "https://www.esri.cao.go.jp/example/other.pdf",
          content: "2026年7～9月期の月期平均に関する資料である。",
          score: 0.9,
        },
      ]),
      apiKey: "test-key",
      topic: "general",
      timeRange: "year",
    });
    expect(outcome.sources).toEqual([]);
    expect(outcome.screenedOutCount).toBe(1);
  });
});

function source(partial: Partial<OriginSearchSource>): OriginSearchSource {
  return {
    title: "出典",
    url: "https://example.com/",
    excerpt: "本文",
    providerId: "tavily",
    domain: "example.com",
    authorityTier: "general",
    evidenceLevel: "snippet",
    ...partial,
  };
}

describe("selection: the summary release page wins the domain slot", () => {
  it("keeps the stat.go.jp summary PDF over its index page", () => {
    const indexPage = source({
      title: "労働力調査 基本集計",
      url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
      domain: "stat.go.jp",
      authorityTier: "official",
      evidenceLevel: "extracted",
    });
    const summaryPdf = source({
      title: "労働力調査 基本集計",
      url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/pdf/gaiyou.pdf",
      domain: "stat.go.jp",
      authorityTier: "official",
      evidenceLevel: "extracted",
    });
    const general = source({
      title: "完全失業率の推移",
      url: "https://news.example/unemployment",
      domain: "news.example",
    });
    const { selected, observation } = selectOriginSearchSourcesWithObservation(
      [general, indexPage, summaryPdf],
      5,
      {
        officialSubRanking: true,
        releasePageUrls: new Set([indexPage.url, summaryPdf.url]),
      },
    );
    expect(selected.map((entry) => entry.url)).toContain(summaryPdf.url);
    expect(selected.map((entry) => entry.url)).not.toContain(indexPage.url);
    expect(observation.droppedDuplicateDomainCount).toBe(1);
  });

  it("keeps the one-per-domain rule for non-release pages on the same domain", () => {
    const first = source({
      title: "統計表一覧（2026年7-9月期2次速報値）",
      url: "https://www.esri.cao.go.jp/table.html",
      domain: "esri.cao.go.jp",
      authorityTier: "official",
    });
    const second = source({
      title: "国民経済計算（GDP統計）",
      url: "https://www.esri.cao.go.jp/top.html",
      domain: "esri.cao.go.jp",
      authorityTier: "official",
    });
    const { selected, observation } = selectOriginSearchSourcesWithObservation(
      [first, second],
      5,
      { officialSubRanking: true, releasePageUrls: new Set<string>() },
    );
    expect(selected).toHaveLength(1);
    expect(observation.droppedDuplicateDomainCount).toBe(1);
  });
});

describe("extract window: long official documents keep the value sentence", () => {
  const filler = Array.from(
    { length: 120 },
    (_, index) => `就業率は${60 + (index % 10)}.${index % 10}％で、前年同月に比べ0.${index % 10}ポイントの上昇となった。`,
  ).join("");
  const document = `${filler}完全失業率（季節調整値）は2.5％で、前月に比べ0.1ポイントの上昇となった。`;

  it("the default 2000-char window can cut the headline sentence out", () => {
    expect(windowOriginExtractText(document)).not.toContain("完全失業率（季節調整値）は2.5％");
  });

  it("a 6000-char release-page window retains it", () => {
    expect(windowOriginExtractText(document, 6000)).toContain("完全失業率（季節調整値）は2.5％");
    const html = `<html><body><p>${document}</p></body></html>`;
    expect(extractOriginPageText(html, 6000)).toContain("完全失業率（季節調整値）は2.5％");
  });
});

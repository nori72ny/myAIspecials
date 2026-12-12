import { describe, expect, it, vi } from "vitest";
import {
  createOrinAiNewsService,
  extractArticlePublishedAt,
  normalizeOrinAiNewsSource,
  selectOrinAiNewsHeadlines,
  OrinAiNewsUnavailableError,
  type OrinAiNewsFailure,
} from "./orinAiNews.js";
import type { OriginSearchFetch, OriginSearchFetchResponse } from "../search/originSearchProviders.js";

function gdeltResponse(articles: unknown[], status = 200): OriginSearchFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify({ articles }),
  };
}

const ARTICLES = [
  { url: "https://example.com/ai-1", title: "AIの新しい発表", domain: "example.com", seendate: "20251125T030000Z" },
  { url: "https://example.org/ai-2", title: "Another AI headline", domain: "example.org", seendate: "20251125T020000Z" },
];

// 日時は記事ページから取るため、GDELT の seendate は表示に
// 使わない。モックの記事取得は日時メタデータを返さないので
// publishedAt は付かない。
// 到達検証は記事ページのモックがタイトル・本文を持たないため
// unverified（合格助言 2026-12-12 の4段階）。スコアは
// リンク15＋実務信号（発表=10）で25／15。
const GDELT_ITEMS = [
  { title: "AIの新しい発表", url: "https://example.com/ai-1", source: "example.com", urlReason: "resolved", dateReason: "unverified-page", verification: "unverified", category: "other", score: 25 },
  { title: "Another AI headline", url: "https://example.org/ai-2", source: "example.org", urlReason: "resolved", dateReason: "unverified-page", verification: "unverified", category: "other", score: 15 },
];

function fetchReturning(...responses: OriginSearchFetchResponse[]): OriginSearchFetch {
  let index = 0;
  return vi.fn(async () => responses[Math.min(index++, responses.length - 1)]);
}

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<item><title>生成AIの新モデルを発表 - ITmedia</title><link>https://news.google.com/rss/articles/AAA</link><pubDate>Wed, 25 Nov 2026 03:30:00 GMT</pubDate><source url="https://www.itmedia.co.jp">ITmedia</source></item>
<item><title>AI regulation &amp; policy update - Reuters</title><link>https://news.google.com/rss/articles/BBB</link><pubDate>Wed, 25 Nov 2026 01:00:00 GMT</pubDate><source url="https://www.reuters.com">Reuters</source></item>
</channel></rss>`;

const RSS_ITEMS = [
  { title: "生成AIの新モデルを発表", url: "https://news.google.com/rss/articles/AAA", source: "ITmedia" },
  { title: "AI regulation & policy update", url: "https://news.google.com/rss/articles/BBB", source: "Reuters" },
];

// Q7-03: テスト用の fetch は署名情報のある中継ページを返さない
// ため、中継 URL は解決できず url: null・日時なしで出るのが契約
// （RSS の pubDate は索引時刻のため表示に使わない）。
const RSS_ITEMS_UNRESOLVED = [
  { title: "生成AIの新モデルを発表", url: null, source: "ITmedia", urlReason: "unresolved", dateReason: "no-url", verification: "unverified", category: "model", score: 10 },
  { title: "AI regulation & policy update", url: null, source: "Reuters", urlReason: "unresolved", dateReason: "no-url", verification: "unverified", category: "other", score: 0 },
];

function rssResponse(xml: string = RSS_XML, status = 200): OriginSearchFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => xml,
  };
}

const noSleep = async () => { /* injected in tests that do not exercise the wait */ };

describe("createOrinAiNewsService (ai-news headline outlet fix, 2026-11-25; RSS primary since 2026-11-27)", () => {
  it("returns mapped headlines from the RSS feed (primary) without calling GDELT", async () => {
    const fetchImpl = fetchReturning(rssResponse());
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep });
    const result = await service.getHeadlines();
    expect(result.stale).toBe(false);
    expect(result.items).toEqual(RSS_ITEMS_UNRESOLVED);
    // 主系が成功したら代替（GDELT）は引かない。呼び出しは RSS
    // 1回＋中継 URL の解決（失敗時の引き直し込みで見出し
    // ごとに2回）。
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    const calledUrl = String(vi.mocked(fetchImpl).mock.calls[0][0]);
    expect(calledUrl).toContain("news.google.com/rss");
    expect(decodeURIComponent(calledUrl)).toContain("人工知能");
  });

  it("decodes redirector links to article URLs and nulls the ones without a signature (Q7-03, decode since 2026-12-12)", async () => {
    const decodeBodies: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const target = String(url);
      if (target.includes("/rss/search")) return rssResponse();
      if (target.includes("batchexecute")) {
        decodeBodies.push(String(init?.body ?? ""));
        return {
          ok: true,
          status: 200,
          text: async () => ")]}'\n\n[[\"wrb.fr\",\"Fbv4je\",\"[\\\"garturlres\\\",\\\"https://www.itmedia.co.jp/news/articles/2511/25/news001.html\\\",1]\",null,null,null,\"generic\"],[\"di\",23]]",
        };
      }
      if (target.endsWith("/AAA")) {
        // 中継ページは中間ページのまま（最終 URL は中継）だが、
        // 署名情報を持つため復号で実記事 URL が引ける。
        return {
          ok: true,
          status: 200,
          url: target,
          text: async () => "<html><body><div data-n-a-sg=\"sig-aaa\" data-n-a-ts=\"1797036043\"></div></body></html>",
        };
      }
      if (target.includes("/news/articles/")) {
        // 記事ページの到達確認＋日時取得。日時は記事自身の
        // 公開日時（JSON-LD）を使う。
        return {
          ok: true,
          status: 200,
          url: target,
          text: async () => "<html><head><title>生成AIの新モデルを発表 - ITmedia</title>"
            + "<script type=\"application/ld+json\">{\"datePublished\":\"2026-12-11T15:00:00+09:00\"}</script></head>"
            + `<body><p>${"記事本文です。".repeat(80)}</p></body></html>`,
        };
      }
      // BBB は署名情報が無い → 解決できない（null のまま）。
      return { ok: true, status: 200, url: target, text: async () => "<html><body>interstitial</body></html>" };
    }) as unknown as OriginSearchFetch;
    const service = createOrinAiNewsService({
      fetchImpl,
      sleep: noSleep,
      now: () => Date.parse("2026-12-12T00:00:00Z"),
    });
    const result = await service.getHeadlines();
    expect(result.items[0].url).toBe("https://www.itmedia.co.jp/news/articles/2511/25/news001.html");
    expect(result.items[0].publishedAt).toBe("2026-12-11T06:00:00.000Z");
    expect(result.items[1].url).toBeNull();
    // 解決できない見出しは日時も出さない（RSS の pubDate は
    // 索引時刻のため使わない）。
    expect(result.items[1].publishedAt).toBeUndefined();
    expect(result.items).toHaveLength(2);
    // 復号の問い合わせは署名のある AAA の1回だけ。記事IDと
    // 署名が本文に入っていること。
    expect(decodeBodies).toHaveLength(1);
    expect(decodeURIComponent(decodeBodies[0])).toContain("AAA");
    expect(decodeURIComponent(decodeBodies[0])).toContain("sig-aaa");
  });

  it("nulls headlines when the decode response carries no usable article URL", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const target = String(url);
      if (target.includes("/rss/search")) return rssResponse();
      if (target.includes("batchexecute")) {
        // 復号先が中継のまま返る形（採用しない）。
        return {
          ok: true,
          status: 200,
          text: async () => ")]}'\n\n[[\"wrb.fr\",\"Fbv4je\",\"[\\\"garturlres\\\",\\\"https://news.google.com/rss/articles/AAA\\\",1]\",null,null,null,\"generic\"]]",
        };
      }
      return {
        ok: true,
        status: 200,
        url: target,
        text: async () => "<html><body><div data-n-a-sg=\"sig\" data-n-a-ts=\"1797036043\"></div></body></html>",
      };
    }) as unknown as OriginSearchFetch;
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([null, null]);
  });

  it("nulls headlines when the redirector page fetch fails", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const target = String(url);
      if (target.includes("/rss/search")) return rssResponse();
      return { ok: false, status: 503, url: target, text: async () => "unavailable" };
    }) as unknown as OriginSearchFetch;
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([null, null]);
    expect(result.items).toHaveLength(2);
  });

  it("serves the in-memory cache within the TTL instead of refetching", async () => {
    const fetchImpl = fetchReturning(rssResponse());
    let nowMs = 1_000_000;
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep, now: () => nowMs });
    const first = await service.getHeadlines();
    nowMs += 5 * 60 * 1000;
    const second = await service.getHeadlines();
    // RSS 1回＋解決（引き直し込み）だけが走り、2回目は
    // キャッシュで増えない。
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(second).toEqual(first);
  });

  it("coalesces concurrent requests into one fetch", async () => {
    let release: (response: OriginSearchFetchResponse) => void = () => { /* replaced below */ };
    let calls = 0;
    const fetchImpl = vi.fn(() => {
      calls += 1;
      // 最初の呼び出し（RSS）だけを保留にして合流を確かめる。
      // 解決用の後続呼び出しは即時に返す。
      if (calls === 1) return new Promise<OriginSearchFetchResponse>((resolve) => { release = resolve; });
      return Promise.resolve<OriginSearchFetchResponse>({ ok: true, status: 200, url: "https://example.com/article", text: async () => "" });
    });
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep });
    const first = service.getHeadlines();
    const second = service.getHeadlines();
    release(rssResponse());
    const [firstResult, secondResult] = await Promise.all([first, second]);
    // 束ねられるのは取得全体（RSS＋解決＋到達確認）で、要求は
    // 1本に合流する。呼び出しは RSS 1回＋見出しごとに
    // 中継ページ1回・記事ページ1回。
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(firstResult.items).toHaveLength(2);
    expect(secondResult.items).toHaveLength(2);
  });

  it("falls back to the GDELT headlines when the RSS fetch fails", async () => {
    const fetchImpl = fetchReturning(
      rssResponse(RSS_XML, 500),
      gdeltResponse(ARTICLES),
    );
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep });
    const result = await service.getHeadlines();
    expect(result.stale).toBe(false);
    expect(result.items).toEqual(GDELT_ITEMS);
    // RSS 失敗1回＋GDELT 1回＋記事の到達確認2回。
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(String(vi.mocked(fetchImpl).mock.calls[1][0])).toContain("api.gdeltproject.org");
  });

  it("retries GDELT once after the rate-limit wait when the fallback answers 429", async () => {
    const fetchImpl = fetchReturning(
      rssResponse(RSS_XML, 500),
      { ok: false, status: 429, text: async () => "Please limit requests to one every 5 seconds" },
      gdeltResponse(ARTICLES),
    );
    const sleep = vi.fn(async (_ms: number) => { /* record only */ });
    const service = createOrinAiNewsService({ fetchImpl, sleep });
    const result = await service.getHeadlines();
    expect(result.items).toEqual(GDELT_ITEMS);
    // RSS 失敗1回＋GDELT 429＋引き直し1回＋到達確認2回。
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(5_000);
  });

  it("does not retry non-429 GDELT failures and reports both reasons, RSS first", async () => {
    const fetchImpl = fetchReturning({ ok: false, status: 500, text: async () => "server error" });
    const failures: OrinAiNewsFailure[] = [];
    const service = createOrinAiNewsService({
      fetchImpl,
      sleep: noSleep,
      onFailure: (failure) => { failures.push(failure); },
    });
    await expect(service.getHeadlines()).rejects.toBeInstanceOf(OrinAiNewsUnavailableError);
    // 主系（RSS）を1回、代替（GDELT）を1回だけ引く。GDELT の
    // 非429失敗は引き直さない。
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(vi.mocked(fetchImpl).mock.calls[0][0])).toContain("news.google.com/rss");
    expect(String(vi.mocked(fetchImpl).mock.calls[1][0])).toContain("api.gdeltproject.org");
    expect(failures).toEqual([{ code: "rss-http", status: 500 }, { code: "http", status: 500 }]);
  });

  it("treats an RSS response without usable items as a failure and falls back to GDELT", async () => {
    const fetchImpl = fetchReturning(
      rssResponse("<html><body>not a feed</body></html>"),
      gdeltResponse(ARTICLES),
    );
    const failures: OrinAiNewsFailure[] = [];
    const service = createOrinAiNewsService({
      fetchImpl,
      sleep: noSleep,
      onFailure: (failure) => { failures.push(failure); },
    });
    const result = await service.getHeadlines();
    expect(result.items).toEqual(GDELT_ITEMS);
    expect(failures).toEqual([{ code: "rss-invalid" }]);
  });

  it("reports both reasons when the RSS feed is unusable and GDELT also fails", async () => {
    const fetchImpl = fetchReturning(
      rssResponse("<html><body>not a feed</body></html>"),
      { ok: false, status: 503, text: async () => "unavailable" },
    );
    const failures: OrinAiNewsFailure[] = [];
    const service = createOrinAiNewsService({
      fetchImpl,
      sleep: noSleep,
      onFailure: (failure) => { failures.push(failure); },
    });
    await expect(service.getHeadlines()).rejects.toBeInstanceOf(OrinAiNewsUnavailableError);
    expect(failures).toEqual([{ code: "rss-invalid" }, { code: "http", status: 503 }]);
  });

  it("surfaces timeouts as the failure reasons, RSS first (the production failure mode)", async () => {
    const fetchImpl: OriginSearchFetch = (_url, init) => new Promise<OriginSearchFetchResponse>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => { reject(new Error("aborted")); });
    });
    const failures: OrinAiNewsFailure[] = [];
    const service = createOrinAiNewsService({
      fetchImpl,
      timeoutMs: 10,
      rssTimeoutMs: 10,
      sleep: noSleep,
      onFailure: (failure) => { failures.push(failure); },
    });
    const error: unknown = await service.getHeadlines().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OrinAiNewsUnavailableError);
    // 最終的な失敗理由は主系（RSS）側のものを返す。
    expect((error as OrinAiNewsUnavailableError).failure).toEqual({ code: "rss-timeout" });
    expect(failures).toEqual([{ code: "rss-timeout" }, { code: "timeout" }]);
  });

  it("falls back to the previous headlines (marked stale) when a refresh fails", async () => {
    const fetchImpl = fetchReturning(
      rssResponse(),
      { ok: false, status: 503, text: async () => "unavailable" },
    );
    let nowMs = 1_000_000;
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep, now: () => nowMs });
    const first = await service.getHeadlines();
    nowMs += 30 * 60 * 1000; // beyond the 10-minute TTL, within the stale limit
    const second = await service.getHeadlines();
    expect(second.stale).toBe(true);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(second.items).toEqual(first.items);
  });

  it("gives up when the previous headlines are older than the stale limit", async () => {
    const fetchImpl = fetchReturning(
      rssResponse(),
      { ok: false, status: 503, text: async () => "unavailable" },
    );
    let nowMs = 1_000_000;
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep, now: () => nowMs });
    await service.getHeadlines();
    nowMs += 25 * 60 * 60 * 1000;
    await expect(service.getHeadlines()).rejects.toBeInstanceOf(OrinAiNewsUnavailableError);
  });
});

describe("article verification and date unification (re-audit 2026-12-12)", () => {
  const NOW_MS = Date.parse("2026-12-12T00:00:00Z");

  function serviceWithArticleResponse(article: OriginSearchFetchResponse) {
    const fetchImpl = vi.fn(async (url: string) => {
      const target = String(url);
      if (target.includes("/rss/search")) return rssResponse();
      if (target.includes("batchexecute")) {
        return {
          ok: true,
          status: 200,
          text: async () => ")]}'\n\n[[\"wrb.fr\",\"Fbv4je\",\"[\\\"garturlres\\\",\\\"https://example.com/article\\\",1]\",null,null,null,\"generic\"]]",
        };
      }
      if (target.endsWith("/AAA") || target.endsWith("/BBB")) {
        return {
          ok: true,
          status: 200,
          url: target,
          text: async () => "<html><body><div data-n-a-sg=\"sig\" data-n-a-ts=\"1797036043\"></div></body></html>",
        };
      }
      return article;
    }) as unknown as OriginSearchFetch;
    return createOrinAiNewsService({ fetchImpl, sleep: noSleep, now: () => NOW_MS });
  }

  it("nulls the link when the article is definitively gone (404)", async () => {
    const service = serviceWithArticleResponse({ ok: false, status: 404, text: async () => "not found" });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([null, null]);
    expect(result.items.map((item) => item.publishedAt)).toEqual([undefined, undefined]);
  });

  it("keeps the link without a date when the article fetch is blocked (403)", async () => {
    const service = serviceWithArticleResponse({ ok: false, status: 403, text: async () => "forbidden" });
    const result = await service.getHeadlines();
    // サーバー側の遮断だけではリンクを落とさない。日時は
    // 未検証のため出さない。
    expect(result.items.map((item) => item.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
    expect(result.items.map((item) => item.publishedAt)).toEqual([undefined, undefined]);
  });

  it("uses the article's own published date, not the RSS index time", async () => {
    const service = serviceWithArticleResponse({
      ok: true,
      status: 200,
      text: async () => "<html><head><title>生成AIの新モデルを発表 - ITmedia</title>"
        + "<meta property=\"article:published_time\" content=\"2026-12-10T09:00:00+09:00\"></head>"
        + `<body><p>${"記事本文です。".repeat(80)}</p></body></html>`,
    });
    const result = await service.getHeadlines();
    // RSS の pubDate（2026-11-25）ではなく記事の公開日時。
    expect(result.items[0].publishedAt).toBe("2026-12-10T00:00:00.000Z");
    expect(result.items[0].publishedAtPrecision).toBe("datetime");
    expect(result.items[0].verification).toBe("verified");
  });
});

describe("reachability verification stages (pass advice 2026-12-12)", () => {
  const NOW_MS = Date.parse("2026-12-12T00:00:00Z");
  const BODY = `<body><p>${"記事本文です。".repeat(80)}</p></body>`;

  function serviceWithArticle(article: OriginSearchFetchResponse) {
    const fetchImpl = vi.fn(async (url: string) => {
      const target = String(url);
      if (target.includes("/rss/search")) return rssResponse();
      if (target.includes("batchexecute")) {
        return {
          ok: true,
          status: 200,
          text: async () => ")]}'\n\n[[\"wrb.fr\",\"Fbv4je\",\"[\\\"garturlres\\\",\\\"https://example.com/news/article-1\\\",1]\",null,null,null,\"generic\"]]",
        };
      }
      if (target.endsWith("/AAA") || target.endsWith("/BBB")) {
        return {
          ok: true,
          status: 200,
          url: target,
          text: async () => "<html><body><div data-n-a-sg=\"sig\" data-n-a-ts=\"1797036043\"></div></body></html>",
        };
      }
      return article;
    }) as unknown as OriginSearchFetch;
    return createOrinAiNewsService({ fetchImpl, sleep: noSleep, now: () => NOW_MS });
  }

  it("drops the link when the redirect lands on the top page", async () => {
    const service = serviceWithArticle({
      ok: true, status: 200, url: "https://example.com/",
      text: async () => `<html><head><title>トップ</title></head>${BODY}</html>`,
    });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([null, null]);
    expect(result.items.map((item) => item.urlReason)).toEqual(["redirected", "redirected"]);
  });

  it("keeps the link unverified without a date when the page title does not match", async () => {
    const service = serviceWithArticle({
      ok: true, status: 200, url: "https://example.com/news/article-1",
      text: async () => "<html><head><title>まったく別の記事の見出しです</title>"
        + "<meta property=\"article:published_time\" content=\"2026-12-10T09:00:00+09:00\"></head>"
        + `${BODY}</html>`,
    });
    const result = await service.getHeadlines();
    expect(result.items[0].url).toBe("https://example.com/news/article-1");
    expect(result.items[0].verification).toBe("unverified");
    expect(result.items[0].publishedAt).toBeUndefined();
    expect(result.items[0].dateReason).toBe("unverified-page");
  });

  it("keeps the link unverified when the body is thinner than 400 chars", async () => {
    const service = serviceWithArticle({
      ok: true, status: 200, url: "https://example.com/news/article-1",
      text: async () => "<html><head><title>生成AIの新モデルを発表</title></head><body><p>短い。</p></body></html>",
    });
    const result = await service.getHeadlines();
    const target = result.items.find((item) => item.title === "生成AIの新モデルを発表");
    expect(target?.verification).toBe("unverified");
    expect(target?.dateReason).toBe("unverified-page");
  });

  it("carries date-only precision without fabricating a time", async () => {
    const service = serviceWithArticle({
      ok: true, status: 200, url: "https://example.com/news/article-1",
      text: async () => "<html><head><title>生成AIの新モデルを発表 - ITmedia</title></head>"
        + `<body><p>掲載日：2026年12月11日</p><p>${"記事本文です。".repeat(80)}</p></body></html>`,
    });
    const result = await service.getHeadlines();
    const target = result.items.find((item) => item.title === "生成AIの新モデルを発表");
    expect(target?.publishedAt).toBe("2026-12-11");
    expect(target?.publishedAtPrecision).toBe("date-only");
    expect(target?.verification).toBe("verified");
  });
});

describe("normalizeOrinAiNewsSource (re-audit 2026-12-12)", () => {
  it("strips bracketed descriptors and unifies width", () => {
    expect(normalizeOrinAiNewsSource("J-Net21[中小企業ビジネス支援サイト]")).toBe("J-Net21");
    expect(normalizeOrinAiNewsSource("Ｙａｈｏｏ！ニュース")).toBe("Yahoo!ニュース");
    expect(normalizeOrinAiNewsSource("  ITmedia   ビジネスオンライン ")).toBe("ITmedia ビジネスオンライン");
    expect(normalizeOrinAiNewsSource("新潟日報")).toBe("新潟日報");
    expect(normalizeOrinAiNewsSource("[説明だけ]")).toBe("[説明だけ]");
  });
});

describe("extractArticlePublishedAt (re-audit 2026-12-12; widened at re-audit 8.28)", () => {
  const NOW_MS = Date.parse("2026-12-12T00:00:00Z");

  it("reads explicit publication metadata first", () => {
    expect(extractArticlePublishedAt(
      "<script type=\"application/ld+json\">{\"datePublished\":\"2026-12-10T12:00:00+09:00\"}</script>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "metadata", precision: "datetime" });
    expect(extractArticlePublishedAt(
      "<meta content=\"2026-12-10T12:00:00+09:00\" property=\"article:published_time\">",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "metadata", precision: "datetime" });
    expect(extractArticlePublishedAt(
      "<meta name=\"date\" content=\"2026-12-10T12:00:00+09:00\">",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "metadata", precision: "datetime" });
  });

  it("falls back to labeled and visible dates within the freshness window", () => {
    // J-Net21 型：メタデータなし、本文脇に日付表示だけがある。
    expect(extractArticlePublishedAt(
      "<html><body><ul><li>AI</li></ul><p>2026年12月10日</p><p>近畿経済産業局は2027年1月、セミナーを開催する。</p></body></html>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10", kind: "visible", precision: "date-only" });
    expect(extractArticlePublishedAt(
      "<p>掲載日：2026年12月9日</p>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-09", kind: "visible", precision: "date-only" });
    expect(extractArticlePublishedAt(
      "<time datetime=\"2026-12-10T12:00:00+09:00\">12月10日</time>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "visible", precision: "datetime" });
  });

  it("rejects implausible and stale visible dates", () => {
    expect(extractArticlePublishedAt(
      "<meta property=\"article:published_time\" content=\"2027-06-01T00:00:00Z\">",
      NOW_MS,
    )).toBeNull();
    expect(extractArticlePublishedAt(
      "<meta property=\"article:published_time\" content=\"2020-01-01T00:00:00Z\">",
      NOW_MS,
    )).toBeNull();
    expect(extractArticlePublishedAt(
      "<meta property=\"article:published_time\" content=\"not-a-date\">",
      NOW_MS,
    )).toBeNull();
    // 本文脇の日付は鮮度の窓（30日）の外なら使わない。
    expect(extractArticlePublishedAt("<p>2026年10月1日</p>", NOW_MS)).toBeNull();
    expect(extractArticlePublishedAt("<p>2027年1月8日に開催</p>", NOW_MS)).toBeNull();
  });
});

describe("selectOrinAiNewsHeadlines (re-audit 8.28 dedup; selection filter 2026-12-12)", () => {
  const NOW_MS = Date.parse("2026-12-12T00:00:00Z");
  function item(title: string, url: string | null, publishedAt?: string) {
    return {
      title,
      url,
      source: "出典",
      ...(publishedAt ? { publishedAt, publishedAtPrecision: "datetime" as const } : {}),
      urlReason: url ? "resolved" as const : "unresolved" as const,
      dateReason: publishedAt ? "article-metadata" as const : "no-metadata" as const,
      verification: url ? "verified" as const : "unverified" as const,
    };
  }

  it("merges the same story from different sources, keeping the complete one", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("韓国の税理士試験、生成AIで不正の首位合格者を処分…合格取り消し、5年間受験停止", null),
      item("別の見出しです、これは重複しません", "https://example.com/b", "2026-12-11T00:00:00.000Z"),
      item("韓国の税理士試験、生成AIで不正の首位合格者を処分…合格取り消し、5年間受験停止（KOREA WAVE）", "https://example.com/a", "2026-12-12T00:00:00.000Z"),
    ], NOW_MS);
    expect(selected.items).toHaveLength(2);
    expect(selected.items[0].url).toBe("https://example.com/a");
    expect(selected.excluded).toEqual([
      { title: "韓国の税理士試験、生成AIで不正の首位合格者を処分…合格取り消し、5年間受験停止", reason: "duplicate" },
    ]);
  });

  it("ranks complete headlines first and slices to the display count", () => {
    const candidates = [
      item("見出しその1、リンクなし", null),
      item("見出しその2、リンクのみ", "https://example.com/2"),
      item("見出しその3、リンクと日時", "https://example.com/3", "2026-12-11T00:00:00.000Z"),
      item("見出しその4、リンクと日時", "https://example.com/4", "2026-12-11T00:00:00.000Z"),
    ];
    const selected = selectOrinAiNewsHeadlines(candidates, NOW_MS, 3);
    expect(selected.items.map((entry) => entry.title)).toEqual([
      "見出しその3、リンクと日時",
      "見出しその4、リンクと日時",
      "見出しその2、リンクのみ",
    ]);
    expect(selected.excluded).toEqual([{ title: "見出しその1、リンクなし", reason: "not-selected" }]);
  });

  it("excludes lecture, book and event announcements with reasons", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("大学で生成AIの特別講演会を開催します", "https://example.com/1", "2026-12-12T00:00:00.000Z"),
      item("生成AI入門の新刊書籍が発売", "https://example.com/2", "2026-12-12T00:00:00.000Z"),
      item("AIウェビナーの参加申込受付を開始", "https://example.com/3", "2026-12-12T00:00:00.000Z"),
      item("大手銀行が生成AIを全社導入、提供開始", "https://example.com/4", "2026-12-12T00:00:00.000Z"),
      item("首脳会議でAI規制の枠組みを開催した", "https://example.com/5", "2026-12-12T00:00:00.000Z"),
    ], NOW_MS);
    expect(selected.items.map((entry) => entry.title)).toEqual([
      "大手銀行が生成AIを全社導入、提供開始",
      "首脳会議でAI規制の枠組みを開催した",
    ]);
    expect(selected.excluded.map((entry) => entry.reason)).toEqual(["lecture", "book", "event"]);
  });

  it("respects category slots before backfilling", () => {
    const fresh = "2026-12-12T00:00:00.000Z";
    const selected = selectOrinAiNewsHeadlines([
      item("新モデルAを発表、推論性能が向上", "https://example.com/m1", fresh),
      item("新モデルBを発表、推論性能が向上", "https://example.com/m2", fresh),
      item("新モデルCを発表、推論性能が向上", "https://example.com/m3", fresh),
      item("政府がAI規制のガイドラインを発表", "https://example.com/r1", fresh),
    ], NOW_MS, 3);
    // モデル枠は2件まで。法規制が入り、モデルCは次点になる
    // （並びはスコア順：法規制は実務信号が多く先頭）。
    expect(selected.items.map((entry) => entry.url)).toEqual([
      "https://example.com/r1",
      "https://example.com/m1",
      "https://example.com/m2",
    ]);
  });

  it("prefers headlines within 72 hours over older ones", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("古いが完全な見出し、導入を発表", "https://example.com/old", "2026-12-01T00:00:00.000Z"),
      item("新しい見出し、導入を発表", "https://example.com/new", "2026-12-11T12:00:00.000Z"),
    ], NOW_MS, 1);
    expect(selected.items[0].url).toBe("https://example.com/new");
  });
});

describe("decode retry and reason codes (re-audit 8.28)", () => {
  it("retries the decode once when the first attempt fails", async () => {
    let relayCalls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      const target = String(url);
      if (target.includes("/rss/search")) return rssResponse();
      if (target.includes("batchexecute")) {
        return {
          ok: true,
          status: 200,
          text: async () => ")]}'\n\n[[\"wrb.fr\",\"Fbv4je\",\"[\\\"garturlres\\\",\\\"https://example.com/article\\\",1]\",null,null,null,\"generic\"]]",
        };
      }
      if (target.endsWith("/AAA") || target.endsWith("/BBB")) {
        relayCalls += 1;
        // 最初の1回だけ署名なし（上流の一時的な劣化を模す）。
        if (relayCalls === 1) {
          return { ok: true, status: 200, url: target, text: async () => "<html><body>interstitial</body></html>" };
        }
        return {
          ok: true,
          status: 200,
          url: target,
          text: async () => "<html><body><div data-n-a-sg=\"sig\" data-n-a-ts=\"1797036043\"></div></body></html>",
        };
      }
      return { ok: true, status: 200, url: target, text: async () => "<html><body>article</body></html>" };
    }) as unknown as OriginSearchFetch;
    const service = createOrinAiNewsService({ fetchImpl, sleep: noSleep });
    const result = await service.getHeadlines();
    expect(result.items.map((entry) => entry.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
    expect(result.items.map((entry) => entry.urlReason)).toEqual(["resolved", "resolved"]);
    // 記事ページのモックはタイトル・本文を持たないため到達
    // 検証4段階を通らず、日時は出さず未確認になる。
    expect(result.items.map((entry) => entry.dateReason)).toEqual(["unverified-page", "unverified-page"]);
    expect(result.items.map((entry) => entry.verification)).toEqual(["unverified", "unverified"]);
  });
});

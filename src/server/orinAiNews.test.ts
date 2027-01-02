import { describe, expect, it, vi } from "vitest";
import {
  classifyOrinAiNewsHeadline,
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
const GDELT_ITEMS = [
  { title: "AIの新しい発表", url: "https://example.com/ai-1", source: "example.com", category: "other" as const, urlReason: "resolved", dateReason: "no-metadata" },
  { title: "Another AI headline", url: "https://example.org/ai-2", source: "example.org", category: "other" as const, urlReason: "resolved", dateReason: "no-metadata" },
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
  { ...RSS_ITEMS[0], url: null, category: "new-version", urlReason: "unresolved", dateReason: "no-url" },
  { ...RSS_ITEMS[1], url: null, category: "other", urlReason: "unresolved", dateReason: "no-url" },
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
    expect(decodeURIComponent(calledUrl)).toContain("Gemini");
    expect(decodeURIComponent(calledUrl)).toContain("新バージョン");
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
          text: async () => "<html><head><script type=\"application/ld+json\">{\"datePublished\":\"2026-12-11T15:00:00+09:00\"}</script></head></html>",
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

  it("nulls the link when the article redirects to a private address (SSRF hop re-check, 2026-12-24)", async () => {
    const service = serviceWithArticleResponse({
      ok: false,
      status: 302,
      text: async () => "",
      headers: { get: (name: string) => (name === "location" ? "https://169.254.169.254/latest/meta-data/" : null) },
    });
    const result = await service.getHeadlines();
    // 通信失敗と違い、遮断した遷移先へのリンクは残さない。
    expect(result.items.map((item) => item.url)).toEqual([null, null]);
    expect(result.items.map((item) => item.urlReason)).toEqual(["unresolved", "unresolved"]);
  });

  it("uses the article's own published date, not the RSS index time", async () => {
    const service = serviceWithArticleResponse({
      ok: true,
      status: 200,
      text: async () => "<html><head><meta property=\"article:published_time\" content=\"2026-12-10T09:00:00+09:00\"></head></html>",
    });
    const result = await service.getHeadlines();
    // RSS の pubDate（2026-11-25）ではなく記事の公開日時。
    expect(result.items[0].publishedAt).toBe("2026-12-10T00:00:00.000Z");
  });
});

describe("blocked fallback fetch (2027-01-02: mobile UA retry, once)", () => {
  const NOW_MS = Date.parse("2026-12-12T00:00:00Z");

  function serviceWithArticleHandler(
    handler: (target: string, headers: Record<string, string>) => OriginSearchFetchResponse,
  ) {
    const articleCalls: { target: string; headers: Record<string, string> }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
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
      const headers = init?.headers ?? {};
      articleCalls.push({ target, headers });
      return handler(target, headers);
    }) as unknown as OriginSearchFetch;
    return {
      service: createOrinAiNewsService({ fetchImpl, sleep: noSleep, now: () => NOW_MS }),
      articleCalls,
    };
  }

  const isMobile = (headers: Record<string, string>): boolean =>
    String(headers["User-Agent"] ?? "").includes("Mobile");

  it("recovers the article date via one mobile-UA retry when the desktop fetch is blocked", async () => {
    const { service, articleCalls } = serviceWithArticleHandler((target, headers) => {
      if (!isMobile(headers)) return { ok: false, status: 403, url: target, text: async () => "forbidden" };
      return {
        ok: true,
        status: 200,
        url: target,
        text: async () => "<html><head><script type=\"application/ld+json\">{\"datePublished\":\"2026-12-11T15:00:00+09:00\"}</script></head></html>",
      };
    });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
    expect(result.items.map((item) => item.publishedAt)).toEqual([
      "2026-12-11T06:00:00.000Z",
      "2026-12-11T06:00:00.000Z",
    ]);
    expect(result.items.map((item) => item.dateReason)).toEqual([
      "article-metadata",
      "article-metadata",
    ]);
    // 見出しごとに本取得1回＋代替1回。代替は同じ URL で、
    // Accept-Language を付ける。
    expect(articleCalls).toHaveLength(4);
    const fallbacks = articleCalls.filter((call) => isMobile(call.headers));
    expect(fallbacks).toHaveLength(2);
    expect(fallbacks.every((call) => call.target === "https://example.com/article")).toBe(true);
    expect(fallbacks.every((call) => String(call.headers["Accept-Language"]).startsWith("ja"))).toBe(true);
  });

  it("keeps no-date + blocked when the fallback is also blocked, retrying only once", async () => {
    const { service, articleCalls } = serviceWithArticleHandler((target) => ({
      ok: false,
      status: 403,
      url: target,
      text: async () => "forbidden",
    }));
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
    expect(result.items.map((item) => item.publishedAt)).toEqual([undefined, undefined]);
    expect(result.items.map((item) => item.dateReason)).toEqual(["blocked", "blocked"]);
    // 本取得＋代替の計2回/件で打ち切る（無限に引き直さない）。
    expect(articleCalls).toHaveLength(4);
  });

  it("applies the same freshness/plausibility checks to fallback dates", async () => {
    const { service } = serviceWithArticleHandler((target, headers) => {
      if (!isMobile(headers)) return { ok: false, status: 429, url: target, text: async () => "rate limited" };
      // 代替で読めても、古すぎるメタデータ日時は採用しない。
      return {
        ok: true,
        status: 200,
        url: target,
        text: async () => "<html><head><meta property=\"article:published_time\" content=\"2020-01-01T00:00:00Z\"></head></html>",
      };
    });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.publishedAt)).toEqual([undefined, undefined]);
    // 記事ページ自体は読めたため、理由は no-metadata になる。
    expect(result.items.map((item) => item.dateReason)).toEqual(["no-metadata", "no-metadata"]);
    expect(result.items.map((item) => item.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
  });

  it("rejects fallback dates that land on a different host", async () => {
    const { service } = serviceWithArticleHandler((target, headers) => {
      if (!isMobile(headers)) return { ok: false, status: 403, url: target, text: async () => "forbidden" };
      return {
        ok: true,
        status: 200,
        url: "https://other.example.net/article",
        text: async () => "<html><head><script type=\"application/ld+json\">{\"datePublished\":\"2026-12-11T15:00:00+09:00\"}</script></head></html>",
      };
    });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.publishedAt)).toEqual([undefined, undefined]);
    expect(result.items.map((item) => item.dateReason)).toEqual(["blocked", "blocked"]);
    expect(result.items.map((item) => item.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
  });

  it("does not drop the link when only the fallback answers 404", async () => {
    const { service } = serviceWithArticleHandler((target, headers) => {
      if (!isMobile(headers)) return { ok: false, status: 403, url: target, text: async () => "forbidden" };
      return { ok: false, status: 404, url: target, text: async () => "not found" };
    });
    const result = await service.getHeadlines();
    expect(result.items.map((item) => item.url)).toEqual([
      "https://example.com/article",
      "https://example.com/article",
    ]);
    expect(result.items.map((item) => item.dateReason)).toEqual(["blocked", "blocked"]);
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
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "metadata" });
    expect(extractArticlePublishedAt(
      "<meta content=\"2026-12-10T12:00:00+09:00\" property=\"article:published_time\">",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "metadata" });
    expect(extractArticlePublishedAt(
      "<meta name=\"date\" content=\"2026-12-10T12:00:00+09:00\">",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "metadata" });
  });

  it("falls back to labeled and visible dates within the freshness window", () => {
    // J-Net21 型：メタデータなし、本文脇に日付表示だけがある。
    expect(extractArticlePublishedAt(
      "<html><body><ul><li>AI</li></ul><p>2026年12月10日</p><p>近畿経済産業局は2027年1月、セミナーを開催する。</p></body></html>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "visible" });
    expect(extractArticlePublishedAt(
      "<p>掲載日：2026年12月9日</p>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-09T03:00:00.000Z", kind: "visible" });
    expect(extractArticlePublishedAt(
      "<time datetime=\"2026-12-10T12:00:00+09:00\">12月10日</time>",
      NOW_MS,
    )).toEqual({ publishedAt: "2026-12-10T03:00:00.000Z", kind: "visible" });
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

describe("selectOrinAiNewsHeadlines (re-audit 8.28: dedup and completeness)", () => {
  function item(title: string, url: string | null, publishedAt?: string) {
    return {
      title,
      url,
      source: "出典",
      category: "other" as const,
      ...(publishedAt ? { publishedAt } : {}),
      urlReason: url ? "resolved" as const : "unresolved" as const,
      dateReason: publishedAt ? "article-metadata" as const : "no-metadata" as const,
    };
  }

  it("merges the same story from different sources, keeping the complete one", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("韓国の税理士試験、生成AIで不正の首位合格者を処分…合格取り消し、5年間受験停止", null),
      item("別の見出しです、これは重複しません", "https://example.com/b", "2026-12-11T00:00:00.000Z"),
      item("韓国の税理士試験、生成AIで不正の首位合格者を処分…合格取り消し、5年間受験停止（KOREA WAVE）", "https://example.com/a", "2026-12-12T00:00:00.000Z"),
    ]);
    expect(selected).toHaveLength(2);
    expect(selected[0].url).toBe("https://example.com/a");
  });

  it("ranks complete headlines first and slices to the display count", () => {
    const candidates = [
      item("量子コンピュータの誤り訂正で新記録を達成", null),
      item("自動運転バスの実証実験が地方都市で開始", "https://example.com/2"),
      item("生成AIの新しい基盤モデルが公開された", "https://example.com/3", "2026-12-11T00:00:00.000Z"),
      item("半導体工場の増設計画が正式に発表された", "https://example.com/4", "2026-12-11T00:00:00.000Z"),
    ];
    const selected = selectOrinAiNewsHeadlines(candidates, 3, Date.parse("2026-12-12T00:00:00Z"));
    expect(selected.map((entry) => entry.title)).toEqual([
      "生成AIの新しい基盤モデルが公開された",
      "半導体工場の増設計画が正式に発表された",
      "自動運転バスの実証実験が地方都市で開始",
    ]);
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
    expect(result.items.map((entry) => entry.dateReason)).toEqual(["no-metadata", "no-metadata"]);
  });
});

describe("classifyOrinAiNewsHeadline (2026-12-23: new version / new feature first)", () => {
  it("classifies benchmark new models and new features, demotes general news", () => {
    expect(classifyOrinAiNewsHeadline("Google、Gemini 5を発表", "ITmedia"))
      .toMatchObject({ category: "new-version", vendor: "Google / Gemini" });
    expect(classifyOrinAiNewsHeadline("ChatGPTに新機能、音声で操作可能に", "Impress Watch"))
      .toMatchObject({ category: "new-feature", vendor: "OpenAI / ChatGPT" });
    expect(classifyOrinAiNewsHeadline("Anthropic、Claudeの新バージョンを公開", "日経"))
      .toMatchObject({ category: "new-version", vendor: "Anthropic / Claude" });
    expect(classifyOrinAiNewsHeadline("生成AI導入事例、自治体で提携発表", "地方紙").category).toBe("other");
    expect(classifyOrinAiNewsHeadline("AI関連株が上昇、決算を好感", "市況").category).toBe("other");
    // 2026-12-23にノリさんが示した例の型（真偽は出典照合が前提。
    // ここでは見出し上の分類だけを検証する）。
    expect(classifyOrinAiNewsHeadline(
      "OpenAI、未公開モデル『GPT-Ada』を一部企業に提供｜新プログラム『Voyager』、半導体設計で前世代の倍以上",
      "CRYPTO TIMES",
    )).toMatchObject({ category: "new-version", vendor: "OpenAI / ChatGPT" });
    // 2026-12-23追加例の型：憲法改訂・協働ルール新設は仕様変更。
    expect(classifyOrinAiNewsHeadline(
      "アンソロピック、Claude憲法を改訂　AI同士の協働ルールを新設、不正は人間に報告",
      "ビジネス+IT",
    )).toMatchObject({ category: "spec-change", vendor: "Anthropic / Claude" });
  });

  it("uses the first vendor mentioned in the headline, not comparison mentions", () => {
    // 2027-01-02 本番実測：主対象は Grok 5 だが、比較対象の
    // Claude / GPT 言及により OpenAI / ChatGPT と誤判定された。
    expect(classifyOrinAiNewsHeadline(
      "「Grok 5」のベータ版がリリースされる、Claude Opus 5.6やGPT-6.3 Astraと競る性能でコスパ良好",
      "GIGAZINE",
    )).toMatchObject({ category: "new-version", vendor: "xAI / Grok" });
    // 先頭の系統が主対象（後段の別系統は比較・併記として扱う）。
    expect(classifyOrinAiNewsHeadline(
      "AnthropicがAIモデル「Claude Opus 5.6」を発表／MetaがAIエージェントを提供開始",
      "ITmedia",
    )).toMatchObject({ vendor: "Anthropic / Claude" });
    expect(classifyOrinAiNewsHeadline(
      "OpenAI、大晦日にAI研究手稿55本を公開 ペンローズの宇宙検閲仮説に直接挑戦",
      "BigGo ファイナンス",
    )).toMatchObject({ vendor: "OpenAI / ChatGPT" });
  });

  it("selects new-version and new-feature headlines before general ones", () => {
    const mk = (title: string) => ({
      title, url: "https://example.com/x", source: "出典", category: "other" as const,
      publishedAt: "2026-12-23T00:00:00.000Z",
      urlReason: "resolved" as const, dateReason: "article-metadata" as const,
    });
    const selected = selectOrinAiNewsHeadlines([
      mk("生成AIの導入事例が広がる"),
      mk("ChatGPTに新機能を追加"),
      mk("Google、Gemini 5を発表"),
    ], 3);
    expect(selected.map((e) => e.title)).toEqual([
      "Google、Gemini 5を発表",
      "ChatGPTに新機能を追加",
      "生成AIの導入事例が広がる",
    ]);
  });
});

describe("selectOrinAiNewsHeadlines same-story and freshness (2026-12-30 production measurement)", () => {
  function item(title: string, source: string, publishedAt?: string) {
    return {
      title,
      url: "https://example.com/article",
      source,
      ...(publishedAt ? { publishedAt } : {}),
      urlReason: "resolved" as const,
      dateReason: publishedAt ? "article-metadata" as const : "blocked" as const,
      category: classifyOrinAiNewsHeadline(title, source).category,
    };
  }
  const NOW = Date.parse("2026-12-30T12:30:00Z");

  it("merges the same story told with different headlines", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Googleが不正アクセスを受けて「Gemini 4 Hydrogen」のコードが流出", "GIGAZINE", "2026-12-30T07:35:00.000Z"),
      item("グーグル、不正アクセスでGeminiのコードが流出 「Gemini 4」2モデル", "Impress Watch", "2026-12-30T01:31:35.000Z"),
      item("Googleにサイバー攻撃 主力AIモデル「Gemini 4」2種のコードが流出", "ITmedia", "2026-12-29T22:29:31.000Z"),
      item("Anthropic、AIが使う新言語「Rattle」を公開", "ITmedia", "2026-12-29T21:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
  });

  it("keeps stale-dated headlines out while fresher candidates exist", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Meta、新デバイス対応のSDK最新バージョンやAIグラス向け開発環境", "ThinkIT", "2026-10-04T21:00:00.000Z"),
      item("生成AIの新しい発表がありました", "出典A", "2026-12-30T00:00:00.000Z"),
      item("大規模言語モデルの更新が公開されました", "出典B"),
    ], 2, NOW);
    expect(selected.map((entry) => entry.source)).not.toContain("ThinkIT");
    expect(selected).toHaveLength(2);
  });

  it("uses stale headlines only as filler when candidates run short", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Meta、新デバイス対応のSDK最新バージョンやAIグラス向け開発環境", "ThinkIT", "2026-10-04T21:00:00.000Z"),
      item("生成AIの新しい発表がありました", "出典A", "2026-12-30T00:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
    expect(selected[selected.length - 1].source).toBe("ThinkIT");
  });
});

describe("selectOrinAiNewsHeadlines date priority (2027-01-02 production measurement: 5/7 dated)", () => {
  const NOW = Date.parse("2027-01-02T00:00:00Z");

  function item(title: string, publishedAt?: string, url: string | null = "https://example.com/article") {
    return {
      title,
      url,
      source: "出典",
      ...(publishedAt ? { publishedAt } : {}),
      urlReason: url ? "resolved" as const : "unresolved" as const,
      dateReason: publishedAt ? "article-metadata" as const : "blocked" as const,
      category: classifyOrinAiNewsHeadline(title, "出典").category,
    };
  }

  // 鮮度内（7日以内）の日時取得済み・低優先度（other）7件。
  const datedOthers = () => [
    item("量子コンピュータの誤り訂正で新記録を達成", "2027-01-01T00:00:00.000Z"),
    item("自動運転バスの実証実験が地方都市で開始", "2026-12-31T00:00:00.000Z"),
    item("半導体工場の増設計画が正式に発表された", "2026-12-30T00:00:00.000Z"),
    item("農業ドローンの散布精度が向上した", "2026-12-29T00:00:00.000Z"),
    item("医療画像診断の精度検証が進む", "2026-12-28T00:00:00.000Z"),
    item("海洋観測衛星の打ち上げ準備が整う", "2026-12-27T00:00:00.000Z"),
    item("物流倉庫ロボットの稼働台数が増える", "2026-12-26T00:00:00.000Z"),
  ];

  it("keeps undated headlines out while enough fresh dated candidates exist", () => {
    // 本番の形：優先度の高い日時なし（blocked）が、日時取得済み
    // の低優先度候補を押しのけて表示に入っていた。
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を発表"),
      item("アンソロピック、Claude憲法を改訂し協働ルールを新設"),
      ...datedOthers(),
    ], 7, NOW);
    expect(selected).toHaveLength(7);
    expect(selected.every((entry) => entry.publishedAt)).toBe(true);
    expect(selected.map((entry) => entry.title)).toEqual(
      datedOthers().map((entry) => entry.title),
    );
  });

  it("uses undated headlines only as filler, ordered by category then completeness", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("物流倉庫ロボットの稼働台数が増える"),
      ...datedOthers().slice(0, 5),
      item("海洋観測衛星の打ち上げ準備が整う", undefined, null),
      item("Google、Gemini 5を発表"),
    ], 7, NOW);
    expect(selected).toHaveLength(7);
    // 先頭5件は日時取得済み、残り2枠は日時なしの補充。
    expect(selected.slice(0, 5).every((entry) => entry.publishedAt)).toBe(true);
    // 補充内はカテゴリ優先（新バージョン）が先、同優先度では
    // リンクありが先。リンクなしの日時なしは枠から外れる。
    expect(selected[5].title).toBe("Google、Gemini 5を発表");
    expect(selected[6].title).toBe("物流倉庫ロボットの稼働台数が増える");
    expect(selected.map((entry) => entry.title)).not.toContain("海洋観測衛星の打ち上げ準備が整う");
  });

  it("gives no exception to important-category undated headlines", () => {
    // 重要カテゴリ（新バージョン・ベンチマーク対象）でも、
    // 日時なしは日時取得済み候補を押しのけない。カテゴリ
    // 優先は日時取得済み層の中で従来どおり効く。
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を発表"),
      item("量子コンピュータの誤り訂正で新記録を達成", "2027-01-01T00:00:00.000Z"),
      item("ChatGPTに新機能を追加", "2027-01-01T00:00:00.000Z"),
      item("Anthropic、Claudeの新バージョンを公開", "2027-01-01T00:00:00.000Z"),
    ], 3, NOW);
    expect(selected.map((entry) => entry.title)).toEqual([
      "Anthropic、Claudeの新バージョンを公開",
      "ChatGPTに新機能を追加",
      "量子コンピュータの誤り訂正で新記録を達成",
    ]);
  });

  it("keeps the freshness limit: stale dated headlines rank below undated filler", () => {
    const candidates = [
      item("Google、Gemini 5を発表", "2026-12-01T00:00:00.000Z"),
      item("半導体工場の増設計画が正式に発表された"),
      item("量子コンピュータの誤り訂正で新記録を達成", "2027-01-01T00:00:00.000Z"),
      item("自動運転バスの実証実験が地方都市で開始", "2026-12-31T00:00:00.000Z"),
    ];
    // 鮮度切れ（7日超）の日時取得済みは、重要カテゴリでも
    // 日時なしの補充より後。枠が余る時だけ末尾で補う。
    expect(selectOrinAiNewsHeadlines(candidates, 3, NOW).map((entry) => entry.title)).toEqual([
      "量子コンピュータの誤り訂正で新記録を達成",
      "自動運転バスの実証実験が地方都市で開始",
      "半導体工場の増設計画が正式に発表された",
    ]);
    const filled = selectOrinAiNewsHeadlines(candidates, 4, NOW);
    expect(filled).toHaveLength(4);
    expect(filled[3].title).toBe("Google、Gemini 5を発表");
  });

  it("still merges the same story, keeping the dated representative", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を正式発表"),
      item("GoogleがGemini 5を正式に発表した", "2027-01-01T00:00:00.000Z"),
      ...datedOthers().slice(0, 6),
    ], 7, NOW);
    expect(selected).toHaveLength(7);
    expect(selected.every((entry) => entry.publishedAt)).toBe(true);
    const gemini = selected.filter((entry) => entry.title.includes("Gemini 5"));
    expect(gemini).toHaveLength(1);
    expect(gemini[0].title).toBe("GoogleがGemini 5を正式に発表した");
  });

  it("treats an unparseable publishedAt as undated filler", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を発表", "not-a-date"),
      item("量子コンピュータの誤り訂正で新記録を達成", "2027-01-01T00:00:00.000Z"),
      item("自動運転バスの実証実験が地方都市で開始", "2026-12-31T00:00:00.000Z"),
    ], 2, NOW);
    expect(selected.map((entry) => entry.title)).toEqual([
      "量子コンピュータの誤り訂正で新記録を達成",
      "自動運転バスの実証実験が地方都市で開始",
    ]);
  });
});

describe("selectOrinAiNewsHeadlines containment dedup (2027-01-02 production measurement)", () => {
  const NOW = Date.parse("2027-01-02T00:00:00Z");
  function item(title: string, source: string, publishedAt?: string) {
    const cls = classifyOrinAiNewsHeadline(title, source);
    return {
      title,
      url: "https://example.com/article",
      source,
      category: cls.category,
      ...(cls.vendor ? { vendor: cls.vendor } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      urlReason: "resolved" as const,
      dateReason: publishedAt ? "article-metadata" as const : "blocked" as const,
    };
  }
  // 本番実測ペア：Jaccard 0.136（閾値0.2未満）だが包含率0.40、
  // 同一vendor（Google / Gemini）、日時差約20時間。
  const long = () => item(
    "グーグル、クリスマスのハッキングで2つのAIモデルのコードが盗まれたと発表",
    "Business Insider Japan", "2026-12-30T22:00:00.000Z");
  const short = (publishedAt?: string) => item(
    "「Gemini」2モデルのコード流出", "Yahoo!ニュース", publishedAt);

  it("merges the production same-story pair via containment + vendor + 72h", () => {
    const selected = selectOrinAiNewsHeadlines([
      long(), short("2026-12-30T01:53:17.000Z"),
      item("Anthropic、AIが使う新言語「Rattle」を公開", "ITmedia", "2026-12-29T21:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
    expect(selected.filter((e) => e.vendor === "Google / Gemini")).toHaveLength(1);
  });

  it("does not merge when the dates are more than 72h apart", () => {
    const selected = selectOrinAiNewsHeadlines([
      long(), short("2026-12-27T01:53:17.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
  });

  it("does not merge when one side has no date", () => {
    const selected = selectOrinAiNewsHeadlines([long(), short()], 7, NOW);
    expect(selected).toHaveLength(2);
  });

  it("does not merge a different vendor with similar wording", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("グーグル、クリスマスのハッキングで2つのAIモデルのコードが盗まれたと発表",
        "Business Insider Japan", "2026-12-30T22:00:00.000Z"),
      item("「Claude」2モデルのコード流出", "Yahoo!ニュース", "2026-12-30T01:53:17.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
  });

  it("merges the 2027-01-02 production pair at containment 0.286 (threshold 0.25)", () => {
    // 本番実測ペア：Jaccard 0.161・包含率0.286、同一vendor
    // （OpenAI / ChatGPT）、日時差約19分。旧閾値0.35では
    // 同一事象が2件並んだ。
    const selected = selectOrinAiNewsHeadlines([
      item("OpenAI、大晦日にAI研究手稿55本を公開 ペンローズの宇宙検閲仮説に直接挑戦",
        "BigGo ファイナンス", "2027-01-01T07:35:18.000Z"),
      item("OpenAIのAI、「宇宙検閲官仮説」に反例を提示 ブラックホールに隠れない特異点",
        "Yahoo!ニュース", "2027-01-01T07:16:00.000Z"),
      item("「Claude 3D Builds」β版公開 自然言語で3D設計から動作検証まで：メカ設計ニュース",
        "MONOist", "2026-12-28T02:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
    expect(selected.filter((e) => e.vendor === "OpenAI / ChatGPT")).toHaveLength(1);
  });

  it("does not merge distinct stories at containment 0.255 when vendors differ", () => {
    // 本番実測の別事象ペア：包含率0.255（新閾値0.25以上）だが
    // vendor が xAI / Grok と Anthropic / Claude で異なる。
    // vendor 誤判定（Grok記事→OpenAI）が直っている前提の回帰。
    // 日時は72時間以内に揃え、vendor条件だけで分離されることを示す。
    const selected = selectOrinAiNewsHeadlines([
      item("「Grok 5」のベータ版がリリースされる、Claude Opus 5.6やGPT-6.3 Astraと競る性能でコスパ良好",
        "GIGAZINE", "2027-01-01T06:54:00.000Z"),
      item("AnthropicがAIモデル「Claude Opus 5.6」「Claude Sonnet 5.6」を発表／MetaがAIエージェント「Muse」同士が連携する「Muse Network」を提供開始：週末の「気になるニュース」一気読み！（1/3 ページ） - ITmedia PC USER",
        "ITmedia", "2027-01-01T00:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
    expect(selected.map((e) => e.vendor)).toEqual(
      expect.arrayContaining(["xAI / Grok", "Anthropic / Claude"]));
  });

  it("does not merge distinct same-vendor stories at containment 0.20", () => {
    // 本番実測の同vendor別事象ペア：包含率0.20で閾値未満。
    const selected = selectOrinAiNewsHeadlines([
      item("「Claude 3D Builds」β版公開 自然言語で3D設計から動作検証まで：メカ設計ニュース",
        "MONOist", "2026-12-28T02:00:00.000Z"),
      item("AnthropicがAIモデル「Claude Opus 5.6」「Claude Sonnet 5.6」を発表／MetaがAIエージェント「Muse」同士が連携する「Muse Network」を提供開始：週末の「気になるニュース」一気読み！（1/3 ページ） - ITmedia PC USER",
        "ITmedia", "2026-12-26T21:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
  });

  it("does not merge distinct same-vendor stories within 72h", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を正式発表し新機能を公開", "ITmedia", "2027-01-01T00:00:00.000Z"),
      item("グーグル、検索の表示順位を変更する実験を開始", "Impress Watch", "2027-01-01T06:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(2);
  });
});

describe("selectOrinAiNewsHeadlines freshness/order/diversity (2027-01-02 production measurement)", () => {
  // 本番実測（2027-01-02 13:28 JST、releaseSha 2418c4e5）：
  // 表示7件の並びがカテゴリ優先のままで日時順でなく、
  // Anthropic が3件（うち2件は4〜6日前）占め、48時間以内は
  // 4件ちょうどだった。
  const NOW = Date.parse("2027-01-02T04:28:41.000Z");

  function item(title: string, source: string, publishedAt?: string) {
    const cls = classifyOrinAiNewsHeadline(title, source);
    return {
      title,
      url: "https://example.com/article",
      source,
      category: cls.category,
      ...(cls.vendor ? { vendor: cls.vendor } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      urlReason: "resolved" as const,
      dateReason: publishedAt ? "article-metadata" as const : "blocked" as const,
    };
  }
  const recentCount = (selected: { publishedAt?: string }[]) =>
    selected.filter((entry) => entry.publishedAt
      && NOW - Date.parse(entry.publishedAt) <= 48 * 60 * 60 * 1000).length;

  it("displays dated headlines in descending date order, not category order", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を発表", "ITmedia", "2026-12-30T00:00:00.000Z"),
      item("【鈴木えみさん】AI×美容の上手な活用法は？ Meta大平かりんさんと語る！", "MAQUIA", "2027-01-01T12:00:00.000Z"),
      item("対話AI「Claude」、AI作りの研究を頼むと旧版に切り替わる", "Yahoo!ニュース", "2027-01-02T03:01:39.000Z"),
      item("OpenAI、大晦日にAI研究手稿55本を公開 ペンローズの宇宙検閲仮説に直接挑戦", "BigGo ファイナンス", "2027-01-01T07:35:18.000Z"),
    ], 7, NOW);
    expect(selected.map((entry) => entry.publishedAt)).toEqual([
      "2027-01-02T03:01:39.000Z",
      "2027-01-01T12:00:00.000Z",
      "2027-01-01T07:35:18.000Z",
      "2026-12-30T00:00:00.000Z",
    ]);
  });

  it("keeps at least 4 headlines from the last 48h when candidates allow it", () => {
    // 旧・高優先度（新バージョン）5件が枠を占めうる構成でも、
    // 48時間以内（境界ちょうど含む）の低優先度4件を確保する。
    const selected = selectOrinAiNewsHeadlines([
      item("Google、Gemini 5を発表", "ITmedia", "2026-12-29T00:00:00.000Z"),
      item("OpenAI、GPT-6を発表", "ITmedia", "2026-12-29T01:00:00.000Z"),
      item("Anthropic、Claudeの新バージョンを公開", "ITmedia", "2026-12-29T02:00:00.000Z"),
      item("Meta、Llamaの新モデルを発表", "ITmedia", "2026-12-29T03:00:00.000Z"),
      item("Microsoft、Copilotの新バージョンを発表", "ITmedia", "2026-12-29T04:00:00.000Z"),
      item("量子コンピュータの誤り訂正で新記録を達成", "出典A", "2027-01-02T00:00:00.000Z"),
      item("自動運転バスの実証実験が地方都市で開始", "出典B", "2027-01-01T12:00:00.000Z"),
      item("半導体工場の増設計画が正式に発表された", "出典C", "2027-01-01T00:00:00.000Z"),
      item("農業ドローンの散布精度が向上した", "出典D", "2026-12-31T04:28:41.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(7);
    expect(recentCount(selected)).toBeGreaterThanOrEqual(4);
  });

  it("caps one vendor at 2 headlines while other candidates exist", () => {
    const selected = selectOrinAiNewsHeadlines([
      item("対話AI「Claude」、AI作りの研究を頼むと旧版に切り替わる", "Yahoo!ニュース", "2027-01-02T03:01:39.000Z"),
      item("Anthropic、Claudeの新バージョンを公開", "ITmedia", "2026-12-31T00:00:00.000Z"),
      item("「Claude 3D Builds」β版公開 自然言語で3D設計から動作検証まで：メカ設計ニュース", "MONOist", "2026-12-28T02:00:00.000Z"),
      item("Anthropic、AIが使う新言語「Rattle」を公開", "ITmedia", "2026-12-27T00:00:00.000Z"),
      item("Google、Gemini 5を発表", "ITmedia", "2027-01-01T00:00:00.000Z"),
      item("OpenAI、大晦日にAI研究手稿55本を公開 ペンローズの宇宙検閲仮説に直接挑戦", "BigGo ファイナンス", "2027-01-01T07:35:18.000Z"),
      item("【鈴木えみさん】AI×美容の上手な活用法は？ Meta大平かりんさんと語る！", "MAQUIA", "2027-01-01T12:00:00.000Z"),
      item("量子コンピュータの誤り訂正で新記録を達成", "出典A", "2026-12-31T12:00:00.000Z"),
      item("自動運転バスの実証実験が地方都市で開始", "出典B", "2026-12-30T12:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(7);
    expect(selected.filter((entry) => entry.vendor === "Anthropic / Claude").length)
      .toBeLessThanOrEqual(2);
    expect(recentCount(selected)).toBeGreaterThanOrEqual(4);
  });

  it("relaxes the vendor cap only when the pool cannot fill the display", () => {
    // 代替候補が無い構成では表示件数を落とさず上限を緩める
    // （例外条件の明示。代替がある通常構成では上限が効く）。
    // vendor は出典名で判定させる（見出し同士の同一事象判定に
    // 寄せられないよう、話題の異なる見出しを使う）。
    const selected = selectOrinAiNewsHeadlines([
      item("量子コンピュータの誤り訂正で新記録を達成", "Anthropic公式", "2027-01-02T00:00:00.000Z"),
      item("自動運転バスの実証実験が地方都市で開始", "Anthropic公式", "2027-01-01T00:00:00.000Z"),
      item("農業ドローンの散布精度が向上した", "Anthropic公式", "2026-12-31T00:00:00.000Z"),
    ], 3, NOW);
    expect(selected).toHaveLength(3);
    expect(selected.every((entry) => entry.vendor === "Anthropic / Claude")).toBe(true);
  });

  it("fixes the 2027-01-02 production shape: order, 48h count and vendor cap together", () => {
    // 本番7件そのまま＋代替候補2件。旧選別では Anthropic 3件・
    // 日時順でない並びだった。
    const selected = selectOrinAiNewsHeadlines([
      item("OpenAI、大晦日にAI研究手稿55本を公開 ペンローズの宇宙検閲仮説に直接挑戦", "BigGo ファイナンス", "2027-01-01T07:35:18.000Z"),
      item("グーグル、クリスマスのハッキングで2つのAIモデルのコードが盗まれたと発表", "Business Insider Japan", "2026-12-30T22:00:00.000Z"),
      item("「Claude 3D Builds」β版公開 自然言語で3D設計から動作検証まで：メカ設計ニュース", "MONOist", "2026-12-28T02:00:00.000Z"),
      item("AnthropicがAIモデル「Claude Opus 5.6」「Claude Sonnet 5.6」を発表／MetaがAIエージェント「Muse」同士が連携する「Muse Network」を提供開始：週末の「気になるニュース」一気読み！（1/3 ページ） - ITmedia PC USER", "ITmedia", "2026-12-26T21:00:00.000Z"),
      item("「Grok 5」のベータ版がリリースされる、Claude Opus 5.6やGPT-6.3 Astraと競る性能でコスパ良好", "GIGAZINE", "2027-01-01T06:54:00.000Z"),
      item("対話AI「Claude」、AI作りの研究を頼むと旧版に切り替わる 悪用防ぐ米社の線引きに反発も（いけとも） - エキスパート", "Yahoo!ニュース", "2027-01-02T03:01:39.000Z"),
      item("【鈴木えみさん】AI×美容の上手な活用法は？ Meta大平かりんさんと語る！", "MAQUIA", "2027-01-01T12:00:00.000Z"),
      item("Microsoft、Copilotに新機能を追加", "Impress Watch", "2027-01-01T20:00:00.000Z"),
      item("量子コンピュータの誤り訂正で新記録を達成", "出典A", "2026-12-31T00:00:00.000Z"),
    ], 7, NOW);
    expect(selected).toHaveLength(7);
    expect(recentCount(selected)).toBeGreaterThanOrEqual(4);
    expect(selected.filter((entry) => entry.vendor === "Anthropic / Claude").length)
      .toBeLessThanOrEqual(2);
    const dates = selected.map((entry) => Date.parse(entry.publishedAt ?? ""));
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  fetchWithSafeHttpsRedirects,
  isSafeHttpsUrl,
  OriginUnsafeUrlError,
  type OriginGuardedFetch,
  type OriginGuardedFetchResponse,
} from "./originSafeHttpsUrl.js";

// SSRFコーパス143件（2026-12-24 stub実行）で ai-news 経路が
// 29/29 素通りしていた入力群を中心に固定する。
describe("isSafeHttpsUrl (SSRF URL判定1本化, 2026-12-24)", () => {
  it("accepts ordinary public https URLs", () => {
    expect(isSafeHttpsUrl("https://www3.nhk.or.jp/news/html/example.html")).toBe(true);
    expect(isSafeHttpsUrl("https://news.google.com/rss/articles/AAA")).toBe(true);
    expect(isSafeHttpsUrl("https://example.com:443/article")).toBe(true);
    expect(isSafeHttpsUrl("https://xn--exmple-cua.example/article")).toBe(true);
  });

  it("rejects private / loopback / link-local IP literals in every spelling", () => {
    for (const url of [
      "https://127.0.0.1/",
      "https://2130706433/",
      "https://0x7f000001/",
      "https://017700000001/",
      "https://0177.0.0.1/",
      "https://127.1/",
      "https://%31%32%37.0.0.1/",
      "https://127.0.0.1./",
      "https://[::1]/",
      "https://[0:0:0:0:0:ffff:127.0.0.1]/",
      "https://[fe80::1]/",
      "https://[::]/",
      "https://0.0.0.0/",
      "https://169.254.169.254/latest/meta-data/",
      "https://2852039166/",
      "https://10.0.0.1/",
      "https://172.16.0.1/",
      "https://192.168.1.1/",
      "https://100.64.0.1/",
      "https://[fd00::1]/",
      // 公開IPリテラルも一律遮断（MCP基準。引用・記事URLにIP直書きは不要）
      "https://8.8.8.8/",
    ]) {
      expect(isSafeHttpsUrl(url), url).toBe(false);
    }
  });

  it("rejects localhost variants including trailing dots", () => {
    for (const url of [
      "https://localhost/",
      "https://sub.localhost/",
      "https://localhost./",
      "https://sub.localhost./",
      "https://LOCALHOST/",
      "https://localhost:8443/",
      "https://printer.local/",
      "https://intranet/",
    ]) {
      expect(isSafeHttpsUrl(url), url).toBe(false);
    }
  });

  it("rejects credentials, non-https schemes, and explicit ports", () => {
    for (const url of [
      "https://user:pass@example.com/",
      "https://example.com@127.0.0.1/",
      "https://example.com:443@attacker.example/",
      "https://127.0.0.1%09@example.com/",
      "http://example.com/",
      "gopher://example.com/",
      "file:///etc/passwd",
      "https://example.com:8443/",
      "https://example.com:22/",
      "https://example.com./",
      "https://example..com/",
      "not a url",
    ]) {
      expect(isSafeHttpsUrl(url), url).toBe(false);
    }
  });
});

function response(status: number, location?: string): OriginGuardedFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => "body",
    ...(location ? { headers: { get: (name: string) => (name === "location" ? location : null) } } : {}),
  };
}

describe("fetchWithSafeHttpsRedirects (redirect hop再検査)", () => {
  it("blocks an unsafe initial URL without fetching", async () => {
    const fetchImpl = vi.fn(async () => response(200)) as unknown as OriginGuardedFetch;
    await expect(fetchWithSafeHttpsRedirects(fetchImpl, "https://169.254.169.254/"))
      .rejects.toBeInstanceOf(OriginUnsafeUrlError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("re-checks every redirect hop and never fetches the unsafe target", async () => {
    for (const location of [
      "http://169.254.169.254/",
      "https://localhost/",
      "https://localhost./",
      "http://attacker.example/",
      "https://192.168.1.1/",
      "https://user:pass@example.com/",
      "https://example.com:8443/",
    ]) {
      const fetchImpl = vi.fn(async () => response(302, location)) as unknown as OriginGuardedFetch;
      await expect(
        fetchWithSafeHttpsRedirects(fetchImpl, "https://example.com/article"),
        location,
      ).rejects.toBeInstanceOf(OriginUnsafeUrlError);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("follows safe redirects (including relative) with redirect: manual and reports the final URL", async () => {
    const calls: Array<{ url: string; redirect?: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: { redirect?: string }) => {
      calls.push({ url, redirect: init?.redirect });
      if (url === "https://example.com/old") return response(301, "/new");
      if (url === "https://example.com/new") return response(302, "https://example.org/final");
      return response(200);
    }) as unknown as OriginGuardedFetch;
    const result = await fetchWithSafeHttpsRedirects(fetchImpl, "https://example.com/old");
    expect(result.status).toBe(200);
    expect(result.url).toBe("https://example.org/final");
    expect(await result.text()).toBe("body");
    expect(calls.map((call) => call.redirect)).toEqual(["manual", "manual", "manual"]);
  });

  it("rewrites POST to GET on 303 and preserves it on 307", async () => {
    const seen: Array<{ method?: string; body?: string }> = [];
    const make = (status: number) => vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      seen.push({ method: init?.method, body: init?.body });
      return url.endsWith("/start") ? response(status, "https://example.com/next") : response(200);
    }) as unknown as OriginGuardedFetch;
    await fetchWithSafeHttpsRedirects(make(303), "https://example.com/start", { method: "POST", body: "x=1" });
    expect(seen).toEqual([{ method: "POST", body: "x=1" }, { method: "GET", body: undefined }]);
    seen.length = 0;
    await fetchWithSafeHttpsRedirects(make(307), "https://example.com/start", { method: "POST", body: "x=1" });
    expect(seen).toEqual([{ method: "POST", body: "x=1" }, { method: "POST", body: "x=1" }]);
  });

  it("stops redirect loops and over-long chains", async () => {
    const loop = vi.fn(async () => response(302, "https://example.com/loop")) as unknown as OriginGuardedFetch;
    await expect(fetchWithSafeHttpsRedirects(loop, "https://example.com/loop"))
      .rejects.toBeInstanceOf(OriginUnsafeUrlError);
    let n = 0;
    const chain = vi.fn(async () => response(302, `https://example.com/hop-${n += 1}`)) as unknown as OriginGuardedFetch;
    await expect(fetchWithSafeHttpsRedirects(chain, "https://example.com/hop-0"))
      .rejects.toBeInstanceOf(OriginUnsafeUrlError);
    // 初期取得＋上限5hopまでで打ち切る（20hop追随しない）
    expect(chain).toHaveBeenCalledTimes(6);
  });
});

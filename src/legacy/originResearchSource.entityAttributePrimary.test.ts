import { beforeEach, describe, expect, it, vi } from "vitest";

const { secureFetch } = vi.hoisted(() => ({ secureFetch: vi.fn() }));
vi.mock("../../services/mission-engine/src/application/agent/ToolExecutor.js", () => ({ secureFetch }));

import { researchCurrentInformation } from "./originResearchSource.js";
import { validateGroundedResearchSynthesis } from "../research/groundedResearchSynthesisV12.js";

/**
 * DR-P08 regression (production 2fbb00d7, defect register §7): the
 * Soseki biography question finally retrieved the subject's own
 * Wikipedia article (S1) but still landed sources-only, and an
 * unrelated drama article (「夏目漱石の妻」) rode along as S2.
 * Two structural reasons, pinned here:
 *  - selection: the relevance screen admitted any title merely
 *    CONTAINING the subject term (measure 2: when an exact-title
 *    source exists, only exact-title sources are adopted);
 *  - evidence depth: the excerpt was capped at the lead (~900
 *    chars), so the chronology the question asks for was never in
 *    the evidence the synthesis validator judges against (measure 1:
 *    the primary source's excerpt is expanded with the article's
 *    own attribute section; the validator's rules are unchanged).
 */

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

// The REAL article's shape (verified against ja.wikipedia.org,
// 2026-11-30): there is no 経歴 heading at all — a level-2 生涯
// heading whose own body is a few bytes, with the chronology in
// level-3 subsections. The first implementation took only the text
// before the next heading of any level, composed an empty body, and
// the expansion silently never fired (production d43273a1).
const SOSEKI_EXTRACT = [
  SOSEKI_LEAD,
  "",
  "== 生涯 ==",
  "",
  "=== 生い立ち ===",
  "1867年に江戸で生まれた。1884年に大学予備門に入学した。",
  "",
  "=== イギリス留学 ===",
  "1900年に文部省の給費留学生としてイギリスへ留学し、1903年に帰国した。",
  "",
  "=== 朝日新聞社に入社 ===",
  "帰国後は東京帝国大学で講師を務め、1905年に『吾輩は猫である』を発表して文名を上げた。1907年に朝日新聞社へ入社し、職業作家としての活動を始めた。",
  "",
  "== 作風 ==",
  "後期の作品には心理描写の深まりが見られる。",
].join("\n");

function mockFetch(target: string): Promise<string> {
  const url = String(target);
  if (targetHostname(url) === "duckduckgo.com" || targetHostname(url) === "html.duckduckgo.com") {
    return Promise.resolve("<html><body><div class='anomaly'>If this persists, please contact us.</div></body></html>");
  }
  if (targetHostname(url) === "www.bing.com" && targetPathname(url) === "/search") {
    return Promise.resolve("<?xml version='1.0'?><rss><channel><title>results</title></channel></rss>");
  }
  if (targetPathname(url).startsWith("/w/rest.php/v1/search/page")) {
    return Promise.resolve(JSON.stringify({
      pages: [
        { key: "夏目漱石", title: "夏目漱石", excerpt: SOSEKI_LEAD, description: "日本の小説家" },
        { key: "夏目漱石の妻", title: "夏目漱石の妻", excerpt: "『夏目漱石の妻』は、NHKで放送されたテレビドラマ。夏目漱石の妻・鏡子を描く。", description: "テレビドラマ" },
      ],
    }));
  }
  if (targetPathname(url).startsWith("/w/rest.php/v1/page/")) {
    const key = decodeURIComponent(targetPathname(url).split("/page/")[1]?.replace(/\/bare$/, "") ?? "");
    return Promise.resolve(JSON.stringify({
      latest: { timestamp: "2026-11-01T00:00:00Z" },
      html_url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(key)}`,
    }));
  }
  if (targetPathname(url).startsWith("/w/api.php")) {
    return Promise.resolve(JSON.stringify({ query: { pages: [{ extract: SOSEKI_EXTRACT }] } }));
  }
  return Promise.reject(new Error("article fetch unavailable"));
}

describe("DR-P08: entity-attribute primary source (selection + evidence depth)", () => {
  beforeEach(() => {
    secureFetch.mockReset();
    secureFetch.mockImplementation(mockFetch);
  });

  it("adopts only the exact-title article and expands its excerpt with the 経歴 section", async () => {
    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");

    expect(result.ok).toBe(true);
    // Measure 2: the drama article is gone; the subject's own article is S1.
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({ title: "夏目漱石", sourceType: "encyclopedia" });
    // Measure 1: the chronology years from the 経歴 section are now in
    // the evidence — content the lead alone (the old ~900-char cap)
    // never carried. (This fixture's article is short, so the property
    // is pinned on content, not on the production length.)
    expect(result.sources[0]!.excerpt.length).toBeGreaterThan(SOSEKI_LEAD.length);
    expect(result.sources[0]!.excerpt).toContain("1903年");
    expect(result.sources[0]!.excerpt).toContain("1905年");
    expect(result.sources[0]!.excerpt).toContain("1907年");
    // The peer section (作風) is not part of the biography section.
    expect(result.sources[0]!.excerpt).not.toContain("心理描写の深まり");
    // Observability (DR-P08): the outcome rides the result as a code.
    expect(result.entityPrimaryExpansion?.status).toBe("expanded");
    expect(result.entityPrimaryExpansion!.excerptCharsAfter).toBeGreaterThan(result.entityPrimaryExpansion!.excerptCharsBefore);
  });

  it("lets a chronology answer pass the unchanged synthesis validator", async () => {
    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    const source = result.sources[0]!;
    const answer = [
      `夏目漱石は1867年に生まれ、1903年にイギリス留学から帰国しました。[S1](${source.url})`,
      `1905年に『吾輩は猫である』を発表し、1907年に朝日新聞社へ入社しました。[S1](${source.url})`,
    ].join("\n");

    const validation = validateGroundedResearchSynthesis(answer, [source]);
    expect(validation.ok).toBe(true);
  });

  it("still rejects the same chronology when the evidence is only the lead (control)", async () => {
    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    const source = result.sources[0]!;
    const leadOnly = { ...source, excerpt: SOSEKI_LEAD };
    const answer = [
      `夏目漱石は1867年に生まれ、1903年にイギリス留学から帰国しました。[S1](${source.url})`,
      `1905年に『吾輩は猫である』を発表し、1907年に朝日新聞社へ入社しました。[S1](${source.url})`,
    ].join("\n");

    const validation = validateGroundedResearchSynthesis(answer, [leadOnly]);
    expect(validation.ok).toBe(false);
    if (validation.ok === false) expect(validation.code).toBe("UNSUPPORTED_NUMERIC_TOKEN");
  });

  it("keeps the original excerpt when the extract fetch fails", async () => {
    secureFetch.mockImplementation(async (target: string) => {
      if (targetPathname(String(target)).startsWith("/w/api.php")) throw new Error("extract unavailable");
      return mockFetch(target);
    });

    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    expect(result.ok).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]!.excerpt).toContain("1867年");
    expect(result.entityPrimaryExpansion?.status).toBe("extract-unavailable");
  });

  it("reports no-matching-section when the article has no life-history section", async () => {
    secureFetch.mockImplementation(async (target: string) => {
      if (targetPathname(String(target)).startsWith("/w/api.php")) {
        return JSON.stringify({ query: { pages: [{ extract: [SOSEKI_LEAD, "", "== 作品一覧 ==", "小説を多数発表した。"].join("\n") }] } });
      }
      return mockFetch(target);
    });

    const result = await researchCurrentInformation("夏目漱石の経歴を教えてください");
    expect(result.ok).toBe(true);
    expect(result.entityPrimaryExpansion?.status).toBe("no-matching-section");
    expect(result.sources[0]!.excerpt).toBe(SOSEKI_LEAD);
  });
});

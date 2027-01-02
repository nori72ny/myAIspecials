import { describe, expect, it } from "vitest";
import {
  extractRecoveryValues,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import { tryRecoveryTemplateFallback } from "./groundedResearchTemplateFallback.js";

/**
 * Official-anchor reinforcement slice (2027-01-02 production
 * measurement, build c67251d9): the unemployment question's vote
 * confirmed the latest value (2.4%) and the deterministic anchor
 * (labour-force releasePageUrls) WAS fetched into the pool, yet
 * the template refused with no-official-support. Diagnosis: the
 * fact ledger's headline role is the source's first candidate
 * sentence, and the Statistics Bureau release states 就業率
 * (62.9%) BEFORE 完全失業率 (2.4%) in its summary — so the asked
 * indicator's official statement was demoted to "component" by
 * an unrelated indicator's earlier sentence, and the
 * official-headline guard saw no official backing. The headline
 * must be the source's first statement OF THE ASKED FIGURE, not
 * of any figure. The guard itself is unchanged: a value that
 * merely occurs in an official document (component, forecast,
 * subgroup) still does not back a winner.
 *
 * GDP half: 前期比 and 年率換算 are different quantities stated
 * in the same sentence, not rival claims about one quantity —
 * the basis analogue of the period binding. They must not
 * contest each other unresolved when the basis each group
 * carries is read deterministically; the presented value names
 * its basis. A genuine same-basis contest still abstains.
 */
const NOW = Date.parse("2027-01-02T00:00:00.000Z");
const UNEMPLOYMENT_Q = "最新の完全失業率を教えてください。いつの分ですか？";
const GDP_Q = "最新の実質GDP成長率を教えてください。いつの分ですか？";

function source(
  domain: string,
  excerpt: string,
  title = `${domain} の記事`,
  publishedAt?: string,
): RecoveryValueSourceInput {
  return {
    title,
    url: `https://${domain}/article`,
    excerpt,
    domain,
    ...(publishedAt ? { publishedAt } : {}),
  };
}

/**
 * The measured unemployment pool shape: the official release
 * page and its summary PDF (both deterministic anchors, title =
 * the topic's releaseTerms, no provider date) state 就業率
 * before 完全失業率, exactly as the publisher's summary orders
 * them; two news domains confirm the latest value.
 */
const unemploymentAnchorPool = (): RecoveryValueSourceInput[] => [
  {
    title: "労働力調査 基本集計",
    url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
    domain: "stat.go.jp",
    authorityTier: "official",
    excerpt:
      "労働力調査（基本集計） 令和8年11月分結果 2026年12月26日公表 " +
      "要点 就業者数は6,845万人。前年同月に比べ12万人増加。" +
      "雇用者数は6,102万人。前年同月に比べ38万人増加。" +
      "就業率は62.9％。前年同月に比べ0.4ポイントの上昇。" +
      "15～64歳の就業率は80.8％。前年同月に比べ0.5ポイントの上昇。" +
      "完全失業者数は172万人。前年同月に比べ3万人減少。" +
      "完全失業率（季節調整値）は2.4％。前月に比べ0.1ポイントの低下。" +
      "労働力人口比率は63.5％。前年同月に比べ0.1ポイントの上昇。",
  },
  {
    title: "労働力調査 基本集計",
    url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/pdf/gaiyou.pdf",
    domain: "stat.go.jp",
    authorityTier: "official",
    excerpt:
      "労働力調査（基本集計）令和8年11月分結果の概要 " +
      "就業者数は6,845万人で、前年同月に比べ12万人増加した。" +
      "就業率は62.9％で、前年同月に比べ0.4ポイント上昇した。" +
      "完全失業率（季節調整値）は2.4％で、前月に比べ0.1ポイント低下した。",
  },
  source(
    "news-a.example",
    "総務省が2026年12月26日に公表した労働力調査では、2026年11月の完全失業率は2.4%でした。",
    "完全失業率2.4%（2026年11月分）",
    "2026-12-26T00:00:00.000Z",
  ),
  source(
    "news-b.example",
    "2026年11月の完全失業率は2.4%と報じられました。",
    "失業率の話題",
    "2026-12-26T00:00:00.000Z",
  ),
];

describe("official anchor: headline is the first statement of the asked figure", () => {
  it("extraction marks the official 完全失業率 statement as lead, not the earlier 就業率", () => {
    const candidates = extractRecoveryValues(unemploymentAnchorPool(), UNEMPLOYMENT_Q, {
      includeForecast: true,
    });
    const officialLatest = candidates.filter(
      (c) => c.domain === "stat.go.jp" && c.normalizedValue === "2.4",
    );
    expect(officialLatest.length).toBeGreaterThan(0);
    expect(officialLatest.every((c) => c.inLeadSentence)).toBe(true);
    const employmentRate = candidates.filter(
      (c) => c.domain === "stat.go.jp" && c.normalizedValue === "62.9",
    );
    expect(employmentRate.every((c) => !c.inLeadSentence)).toBe(true);
  });

  it("settles the latest unemployment rate with official support (production shape)", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: unemploymentAnchorPool(),
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
    expect(result.text?.split("\n")[0]).toContain("2.4%");
    expect(result.text).not.toContain("では62.9%です");
  });

  it("still refuses a winner the official source states only as a component", () => {
    // §58 discipline, indicator-mentioning form: the official
    // release mentions the asked figure in its component
    // sentence before its headline sentence. The component must
    // not become the headline, and must not back the winner.
    // Licence rescue (2027-01-02) presents the official
    // headline ▲0.0% instead of abstaining; the component
    // winner 0.3% is never the stated value.
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "四半期別GDP速報（2026年7-9月期・1次速報）",
        url: "https://www.esri.cao.go.jp/a",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt:
          "実質GDPへの民間在庫変動の寄与度は0.3%ポイントとなった。" +
          "2026年7-9月期の実質GDPは前期比▲0.0%となった。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      source("news-a.example", "2026年7-9月期の実質GDPは前期比0.3%となった。", "GDP速報", "2026-11-16T00:00:00.000Z"),
      source("news-b.example", "実質GDPの前期比は0.3%でした（2026年7-9月期）。", "GDP成長率", "2026-11-16T00:00:00.000Z"),
    ];
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("-0.0%");
    expect(result.resolution).toBe("official-headline");
    expect(result.text?.split("\n")[0]).not.toContain("では0.3%です");
  });

  it("recognizes the shortened indicator form （失業率） as naming the asked figure", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "労働力調査 基本集計",
        url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
        domain: "stat.go.jp",
        authorityTier: "official",
        excerpt:
          "労働力調査（基本集計） 令和8年11月分結果 " +
          "就業率は62.9％でした。失業率（季節調整値）は2.4％でした。",
      },
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%でした。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("does not let an incidental question term (a region) claim the lead", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "労働力調査 基本集計",
        url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
        domain: "stat.go.jp",
        authorityTier: "official",
        excerpt:
          "労働力調査（基本集計） 令和8年11月分結果 " +
          "東京都の就業率は62.9％でした。完全失業率（季節調整値）は2.4％でした。",
      },
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%でした。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: "東京都の最新の完全失業率を教えてください。いつの分ですか？",
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("keeps the old lead when no candidate sentence names the asked figure", () => {
    // Label/value shape: the official value sentence carries no
    // indicator noun. The fallback is the previous rule (first
    // candidate sentence), so this pool behaves as before.
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "労働力調査（基本集計）2026年（令和8年）11月分結果",
        url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
        domain: "stat.go.jp",
        authorityTier: "official",
        excerpt: "季節調整値では2.4%でした。前月に比べ0.1ポイントの低下。",
      },
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%でした。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("does not label a level value with a distant change marker as its basis", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "労働力調査 基本集計",
        url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
        domain: "stat.go.jp",
        authorityTier: "official",
        excerpt:
          "労働力調査（基本集計） 令和8年11月分結果 " +
          "完全失業率は前年同期比0.1ポイント低下し、2.4％でした。",
      },
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%でした。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
    expect(result.text?.split("\n")[0]).not.toContain("前年同期比2.4%");
  });
});

const gdpNews = (): RecoveryValueSourceInput[] => [
  source(
    "news-a.example",
    "2026年7-9月期の実質GDP成長率は前期比0.3%、年率換算で1.2%でした。",
    "GDP速報",
    "2026-11-16T00:00:00.000Z",
  ),
  source(
    "news-b.example",
    "実質GDPは2026年7-9月期に前期比0.3%増、年率換算では1.2%増となりました。",
    "GDP成長率",
    "2026-11-16T00:00:00.000Z",
  ),
];

describe("GDP basis binding: 前期比 and 年率換算 are not rivals", () => {
  it("settles 前期比 when two official headline statements agree on it", () => {
    // Two official statements (ESRI + Cabinet Office) each state
    // 前期比 first. More official support must not defeat the
    // licence that one official statement would have earned.
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "四半期別GDP速報（2026年7-9月期・1次速報）",
        url: "https://www.esri.cao.go.jp/a",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDPは前期比0.3%、年率換算では1.2%となった。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      {
        title: "四半期別GDP速報について",
        url: "https://www.cao.go.jp/b",
        domain: "cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDP成長率は前期比0.3%（年率換算1.2%）でした。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      ...gdpNews(),
    ];
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("0.3%");
    expect(result.text?.split("\n")[0]).toContain("前期比0.3%");
  });

  it("settles 前期比 by basis when official statements lead with different bases", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "四半期別GDP速報（2026年7-9月期・1次速報）",
        url: "https://www.esri.cao.go.jp/a",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDPは前期比0.3%、年率換算では1.2%となった。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      {
        title: "四半期別GDP速報について",
        url: "https://www.cao.go.jp/b",
        domain: "cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDP成長率は年率換算で1.2%、前期比では0.3%でした。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      ...gdpNews(),
    ];
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("0.3%");
    expect(result.text?.split("\n")[0]).toContain("前期比0.3%");
  });

  it("settles the annualized figure when the question asks for 年率換算", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "四半期別GDP速報（2026年7-9月期・1次速報）",
        url: "https://www.esri.cao.go.jp/a",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDPは前期比0.3%、年率換算では1.2%となった。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      {
        title: "四半期別GDP速報について",
        url: "https://www.cao.go.jp/b",
        domain: "cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDP成長率は年率換算で1.2%、前期比では0.3%でした。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      ...gdpNews(),
    ];
    const result = tryRecoveryTemplateFallback({
      question: "最新の実質GDP成長率を年率換算で教えてください。いつの分ですか？",
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1.2%");
    expect(result.text?.split("\n")[0]).toContain("年率換算");
    expect(result.text?.split("\n")[0]).toContain("1.2%");
  });

  it("still abstains on a genuine same-basis contest", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "四半期別GDP速報（2026年7-9月期・1次速報）",
        url: "https://www.esri.cao.go.jp/a",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDPは前期比0.3%となった。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      {
        title: "四半期別GDP速報について",
        url: "https://www.cao.go.jp/b",
        domain: "cao.go.jp",
        authorityTier: "official",
        excerpt: "2026年7-9月期の実質GDP成長率は前期比0.5%でした。",
        publishedAt: "2026-11-16T00:00:00.000Z",
      },
      source("news-a.example", "2026年7-9月期の実質GDP成長率は前期比0.3%でした。", "GDP速報", "2026-11-16T00:00:00.000Z"),
      source("news-b.example", "2026年7-9月期の実質GDP成長率は前期比0.5%でした。", "GDP成長率", "2026-11-16T00:00:00.000Z"),
    ];
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
  });

  it("still abstains when no official source states either basis", () => {
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources: gdpNews(),
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  extractRecoveryValues,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import { tryRecoveryTemplateFallback } from "./groundedResearchTemplateFallback.js";
import { evaluateSynthesisTriageShadow } from "./groundedResearchSynthesisTriageShadow.js";

/**
 * Licence-rescue slice (2027-01-02 production measurement, build
 * 0128fc36): statistics questions abstained 0/6 with
 * miss=no-official-support even though the official headline was
 * in the pool. Wiring defects, not material shortage:
 *  1. subgroup values （正社員1.02倍, prefecture 1.83/0.97倍, sex /
 *     age-band values) voted as rivals of the headline value;
 *  2. a confirmed / freshness-arbitration winner without official
 *     support abstained immediately — the official-headline
 *     licence was only consulted when NO winner had settled;
 *  3. routing recorded no winner-vs-official-headline alignment,
 *     so the split needed guesswork.
 * The guards themselves do not move: no official headline, a
 * split official headline, a superseded official edition, or a
 * licence group failing period/freshness still abstains.
 */
const NOW = Date.parse("2027-01-02T00:00:00.000Z");
const JOB_Q = "最新の有効求人倍率を教えてください。いつの分ですか？";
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

const mhlwPool = (): RecoveryValueSourceInput[] => [
  {
    title: "一般職業紹介状況（令和8年11月分）",
    url: "https://www.mhlw.go.jp/stf/newpage.html",
    domain: "mhlw.go.jp",
    authorityTier: "official",
    excerpt:
      "令和8年11月の有効求人倍率（季節調整値）は1.20倍でした。" +
      "正社員有効求人倍率は1.02倍でした。" +
      "都道府県別では福井県が1.83倍、沖縄県が0.97倍でした。",
    publishedAt: "2026-12-26T00:00:00.000Z",
  },
  source(
    "news-a.example",
    "2026年11月の有効求人倍率は1.20倍でした。",
    "有効求人倍率1.20倍（2026年11月分）",
    "2026-12-26T00:00:00.000Z",
  ),
  source(
    "news-b.example",
    "正社員の有効求人倍率は2026年11月に1.02倍となりました。都道府県別では福井県が1.83倍でした。",
    "正社員求人の話題",
    "2026-12-27T00:00:00.000Z",
  ),
  source(
    "news-c.example",
    "2026年11月の正社員有効求人倍率は1.02倍でした。",
    "求人倍率の解説",
    "2026-12-27T00:00:00.000Z",
  ),
];

describe("subgroup values are bound out of the headline vote", () => {
  it("marks 正社員 / prefecture values as component, the headline value not", () => {
    const candidates = extractRecoveryValues(mhlwPool(), JOB_Q, { includeForecast: true });
    const byValue = (value: string) => candidates.filter((c) => c.normalizedValue === value);
    expect(byValue("1.2").length).toBeGreaterThan(0);
    expect(byValue("1.2").every((c) => !c.isComponentValue)).toBe(true);
    for (const subgroup of ["1.02", "1.83", "0.97"]) {
      expect(byValue(subgroup).length).toBeGreaterThan(0);
      expect(byValue(subgroup).every((c) => c.isComponentValue)).toBe(true);
    }
  });

  it("settles the MHLW headline value instead of the subgroup winner", () => {
    const result = tryRecoveryTemplateFallback({
      question: JOB_Q,
      sources: mhlwPool(),
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1.20倍");
    expect(result.winnerOfficialAlignment).toBe("aligned");
  });

  it("binds sex / age-band values in the same sentence, headline first stays headline", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "労働力調査 基本集計",
        url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
        domain: "stat.go.jp",
        authorityTier: "official",
        excerpt:
          "労働力調査（基本集計） 令和8年11月分結果 " +
          "完全失業率は2.4％で、男性は2.3％、女性は2.5％でした。" +
          "15～64歳の完全失業率は2.2％でした。",
      },
      source("news-a.example", "2026年11月の完全失業率は2.4%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
    ];
    const candidates = extractRecoveryValues(sources, UNEMPLOYMENT_Q, { includeForecast: true });
    const official = (value: string) =>
      candidates.filter((c) => c.domain === "stat.go.jp" && c.normalizedValue === value);
    expect(official("2.4").every((c) => !c.isComponentValue)).toBe(true);
    for (const subgroup of ["2.3", "2.5", "2.2"]) {
      expect(official(subgroup).length).toBeGreaterThan(0);
      expect(official(subgroup).every((c) => c.isComponentValue)).toBe(true);
    }
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("still answers a subgroup when the question asks for it （東京都 / 正社員）", () => {
    const tokyo = tryRecoveryTemplateFallback({
      question: "最新の東京都の有効求人倍率を教えてください。いつの分ですか？",
      sources: [
        {
          title: "一般職業紹介状況（令和8年11月分）",
          url: "https://www.mhlw.go.jp/stf/newpage.html",
          domain: "mhlw.go.jp",
          authorityTier: "official",
          excerpt: "令和8年11月の東京都の有効求人倍率は1.83倍でした。全国の有効求人倍率は1.20倍でした。",
          publishedAt: "2026-12-26T00:00:00.000Z",
        },
        source("news-a.example", "2026年11月の東京都の有効求人倍率は1.83倍でした。", "東京の求人", "2026-12-26T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(tokyo.fired).toBe(true);
    expect(tokyo.value).toBe("1.83倍");

    const regular = tryRecoveryTemplateFallback({
      question: "最新の正社員の有効求人倍率を教えてください。いつの分ですか？",
      sources: mhlwPool(),
      mode: "enforce",
      nowMs: NOW,
    });
    expect(regular.fired).toBe(true);
    expect(regular.value).toBe("1.02倍");
  });
});

describe("licence rescue when the settled winner lacks official support", () => {
  const confirmedUnofficialPool = (): RecoveryValueSourceInput[] => [
    {
      title: "労働力調査 基本集計",
      url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
      domain: "stat.go.jp",
      authorityTier: "official",
      excerpt: "労働力調査（基本集計） 令和8年11月分結果 完全失業率（季節調整値）は2.4％でした。",
    },
    source("news-a.example", "2026年11月の完全失業率は2.5%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
    source("news-b.example", "2026年11月の完全失業率は2.5%と報じられました。", "失業率の話題", "2026-12-26T00:00:00.000Z"),
  ];

  it("rescues a confirmed unofficial winner with the official headline (unemployment shape)", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: confirmedUnofficialPool(),
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
    expect(result.resolution).toBe("official-headline");
    expect(result.winnerOfficialAlignment).toBe("licence-differs-from-winner");
  });

  it("rescues the GDP shape: annualized winner, official headline leads with 前期比", () => {
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources: [
        {
          title: "四半期別GDP速報（2026年7-9月期・1次速報）",
          url: "https://www.esri.cao.go.jp/a",
          domain: "esri.cao.go.jp",
          authorityTier: "official",
          excerpt:
            "2026年7-9月期の実質GDPは前期比0.3%となった。" +
            "年率換算では1.2%となった。",
          publishedAt: "2026-11-16T00:00:00.000Z",
        },
        source("news-a.example", "2026年7-9月期の実質GDPは年率換算1.2%となった。", "GDP速報", "2026-11-16T00:00:00.000Z"),
        source("news-b.example", "実質GDPの年率換算は1.2%でした（2026年7-9月期）。", "GDP成長率", "2026-11-16T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("0.3%");
    expect(result.text?.split("\n")[0]).toContain("前期比0.3%");
    expect(result.winnerOfficialAlignment).toBe("licence-differs-from-winner");
  });

  it("falls back to basis arbitration when the official headline licence is split", () => {
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources: [
        {
          title: "四半期別GDP速報（2026年7-9月期・1次速報）",
          url: "https://www.esri.cao.go.jp/a",
          domain: "esri.cao.go.jp",
          authorityTier: "official",
          excerpt: "2026年7-9月期の実質GDPは前期比0.3%となった。",
          publishedAt: "2026-11-16T00:00:00.000Z",
        },
        {
          title: "GDP速報の概要（2026年7-9月期）",
          url: "https://www.cao.go.jp/b",
          domain: "cao.go.jp",
          authorityTier: "official",
          excerpt: "2026年7-9月期の実質GDPは前年同期比2.0%となった。",
          publishedAt: "2026-11-16T00:00:00.000Z",
        },
        source("news-a.example", "2026年7-9月期の実質GDPは前期比0.3%となった。", "GDP速報", "2026-11-16T00:00:00.000Z"),
        source("news-b.example", "2026年7-9月期の実質GDPは年率換算1.2%となった。", "GDP速報", "2026-11-17T00:00:00.000Z"),
        source("news-c.example", "実質GDPの年率換算は1.2%でした（2026年7-9月期）。", "GDP成長率", "2026-11-17T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("0.3%");
    expect(result.resolution).toBe("basis-arbitration");
    expect(result.winnerOfficialAlignment).toBe("official-headline-split");
  });

  it("still abstains with no official headline at all", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: [
        source("news-a.example", "2026年11月の完全失業率は2.5%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
        source("news-b.example", "2026年11月の完全失業率は2.5%と報じられました。", "失業率の話題", "2026-12-26T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.winnerOfficialAlignment).toBe("no-official-headline");
  });

  it("still abstains when official headlines genuinely split on the same basis", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: [
        {
          title: "労働力調査 基本集計",
          url: "https://www.stat.go.jp/a",
          domain: "stat.go.jp",
          authorityTier: "official",
          excerpt: "労働力調査（基本集計） 令和8年11月分結果 完全失業率は2.4％でした。",
        },
        {
          title: "労働力調査の概要",
          url: "https://www.soumu.go.jp/b",
          domain: "soumu.go.jp",
          authorityTier: "official",
          excerpt: "令和8年11月分の完全失業率は2.5％でした。",
        },
        source("news-a.example", "2026年11月の完全失業率は2.6%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
        source("news-b.example", "2026年11月の完全失業率は2.6%と報じられました。", "失業率の話題", "2026-12-26T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.winnerOfficialAlignment).toBe("official-headline-split");
  });

  it("does not rescue with a superseded official edition", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: [
        {
          title: "労働力調査 基本集計",
          url: "https://www.stat.go.jp/a",
          domain: "stat.go.jp",
          authorityTier: "official",
          excerpt: "労働力調査（基本集計） 令和8年11月分結果 完全失業率は2.4％でした。",
        },
        source("news-a.example", "2026年12月の完全失業率は2.5%でした。", "失業率", "2027-01-01T00:00:00.000Z"),
        source("news-b.example", "2026年12月の完全失業率は2.5%と報じられました。", "失業率の話題", "2027-01-01T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.winnerOfficialAlignment).toBe("official-headline-superseded");
  });

  it("does not rescue over a winner stated as a revised figure", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: [
        {
          title: "労働力調査 基本集計",
          url: "https://www.stat.go.jp/a",
          domain: "stat.go.jp",
          authorityTier: "official",
          excerpt: "労働力調査（基本集計） 令和8年11月分結果 完全失業率は2.4％でした。",
        },
        source("news-a.example", "2026年11月の完全失業率の改定値は2.5%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
        source("news-b.example", "完全失業率の改定値は2.5%と報じられました（2026年11月分）。", "失業率の話題", "2026-12-26T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
  });

  it("licence group must still pass the period guard", () => {
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: [
        {
          title: "労働力調査 基本集計",
          url: "https://www.stat.go.jp/a",
          domain: "stat.go.jp",
          authorityTier: "official",
          excerpt: "完全失業率は2.4％でした。",
        },
        source("news-a.example", "2026年11月の完全失業率は2.5%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
        source("news-b.example", "2026年11月の完全失業率は2.5%と報じられました。", "失業率の話題", "2026-12-26T00:00:00.000Z"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("value-period-unidentified");
  });
});

describe("triage shadow records the alignment code, never the value", () => {
  it("records licence-differs-from-winner on the rescued pool", () => {
    const record = evaluateSynthesisTriageShadow({
      question: UNEMPLOYMENT_Q,
      sources: [
        {
          title: "労働力調査 基本集計",
          url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
          domain: "stat.go.jp",
          authorityTier: "official",
          excerpt: "労働力調査（基本集計） 令和8年11月分結果 完全失業率（季節調整値）は2.4％でした。",
        },
        source("news-a.example", "2026年11月の完全失業率は2.5%でした。", "失業率", "2026-12-26T00:00:00.000Z"),
        source("news-b.example", "2026年11月の完全失業率は2.5%と報じられました。", "失業率の話題", "2026-12-26T00:00:00.000Z"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(true);
    expect(record.winnerOfficialAlignment).toBe("licence-differs-from-winner");
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("2.4");
    expect(serialized).not.toContain("2.5");
    expect(serialized).not.toContain("stat.go.jp");
  });
});

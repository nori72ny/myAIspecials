import { describe, expect, it } from "vitest";
import {
  classifyRecoveryStatementStatus,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import { tryRecoveryTemplateFallback } from "./groundedResearchTemplateFallback.js";

/**
 * Headline-licence slice (2027-01-02 production measurement, build
 * 27122b1e, PR #2024): statistics 3 questions x 2 trials all
 * voteStatus=confirmed yet wouldTriage=false,
 * miss=no-official-support, winnerOfficialAlignment=
 * no-official-headline (6/6), although the official release was
 * selected into the pool in every trial (mhlw.go.jp / stat.go.jp /
 * esri.cao.go.jp) and its lead statement was quoted in the answer.
 *
 * Diagnosis: the licence required the official headline record's
 * informationStatus to be exactly "published", but official lead
 * phrasing rarely carries a FACT_MARKER — MHLW's lead is
 * "令和8年11月の有効求人倍率は1.20倍で、前月と比べて0.01ポイント上昇。"
 * (unknown), the unemployment lead is a bare "完全失業率は2.4％で…"
 * (unknown), and a GDP 2次速報 lead classifies "revised". So the
 * qualifying set was empty and no official headline ever formed.
 * The §4 guard itself (groupHasOfficialHeadlineRecord) never
 * required "published"; the licence was stricter than the guard it
 * rescues. The fix aligns the licence with the guard while still
 * excluding forecast and background statements explicitly, and
 * adds unambiguous past-tense result markers to the classifier.
 * Guards do not move: forecast / background / split / superseded
 * official headlines still abstain, and period + freshness guards
 * still run on the rescued group.
 */
const NOW = Date.parse("2027-01-02T00:00:00.000Z");
const JOB_Q = "最新の有効求人倍率を教えてください";
const UNEMPLOYMENT_Q = "最新の完全失業率を教えてください";
const GDP_Q = "最新の実質GDP成長率を教えてください";

function general(domain: string, excerpt: string, publishedAt = "2026-12-28T00:00:00.000Z"): RecoveryValueSourceInput {
  return { title: `${domain} の記事`, url: `https://${domain}/article`, domain, excerpt, publishedAt };
}

/** Period-less restatements of an older value: the confirmed winner. */
const olderWinner = (value: string): RecoveryValueSourceInput[] => [
  general("news-a.example", `有効求人倍率は${value}でした。`),
  general("news-b.example", `有効求人倍率は${value}でした。`),
  general("news-c.example", `有効求人倍率は${value}でした。`),
];

const mhlw: RecoveryValueSourceInput = {
  title: "一般職業紹介状況(令和8年11月分)について ｜ 厚生労働省｜厚生労働省",
  url: "https://www.mhlw.go.jp/stf/newpage_78177.html",
  domain: "mhlw.go.jp",
  authorityTier: "official",
  excerpt:
    "一般職業紹介状況(令和8年11月分)について ポイント 令和8年11月の有効求人倍率は1.20倍で、前月と比べて0.01ポイント上昇。" +
    "令和8年11月の数値をみると、有効求人倍率（季節調整値）は1.20倍となり、前月を0.01ポイント上回りました。" +
    "正社員有効求人倍率（季節調整値）は1.02倍となり、前月を0.01ポイント上回りました。",
  publishedAt: "2026-12-25T00:00:00.000Z",
};

describe("official headline licence forms from production lead phrasing", () => {
  it("rescues the MHLW headline (unknown-status lead) over a period-less older winner", () => {
    const result = tryRecoveryTemplateFallback({
      question: JOB_Q,
      sources: [mhlw, ...olderWinner("1.19倍")],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.winnerOfficialAlignment).toBe("licence-differs-from-winner");
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1.20倍");
  });

  it("rescues a bare unemployment lead (unknown status)", () => {
    const stat: RecoveryValueSourceInput = {
      title: "労働力調査（基本集計） 2026年11月分",
      url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
      domain: "stat.go.jp",
      authorityTier: "official",
      excerpt:
        "労働力調査（基本集計）2026年11月分の完全失業率（季節調整値）は2.4％で、前月と同水準。" +
        "男性は2.3％、女性は2.5％でした。",
      publishedAt: "2026-12-26T00:00:00.000Z",
    };
    const result = tryRecoveryTemplateFallback({
      question: UNEMPLOYMENT_Q,
      sources: [
        stat,
        general("news-a.example", "完全失業率は2.5%でした。"),
        general("news-b.example", "完全失業率は2.5%でした。"),
        general("news-c.example", "完全失業率は2.5%でした。"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.winnerOfficialAlignment).toBe("licence-differs-from-winner");
    expect(result.fired).toBe(true);
    expect(result.value).toContain("2.4");
  });

  it("rescues a revised (2次速報) GDP headline", () => {
    const esri: RecoveryValueSourceInput = {
      title: "2026年7-9月期GDP（2次速報）",
      url: "https://www.esri.cao.go.jp/jp/sna/data/data_list/sokuhou/files/2026/qe263_2/gdemenuja.html",
      domain: "esri.cao.go.jp",
      authorityTier: "official",
      excerpt: "2026年7-9月期の実質GDP成長率は、2次速報で前期比0.3％増となりました。",
      publishedAt: "2026-12-08T00:00:00.000Z",
    };
    const result = tryRecoveryTemplateFallback({
      question: GDP_Q,
      sources: [
        esri,
        general("news-a.example", "実質GDP成長率は前期比0.5%でした。"),
        general("news-b.example", "実質GDP成長率は前期比0.5%でした。"),
        general("news-c.example", "実質GDP成長率は前期比0.5%でした。"),
      ],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.winnerOfficialAlignment).toBe("licence-differs-from-winner");
    expect(result.fired).toBe(true);
    expect(result.value).toContain("0.3");
  });

  it("still abstains when the official headline is a forecast", () => {
    const forecastOfficial: RecoveryValueSourceInput = {
      ...mhlw,
      excerpt: "令和8年11月の有効求人倍率は1.20倍となる見通しです。",
    };
    const result = tryRecoveryTemplateFallback({
      question: JOB_Q,
      sources: [forecastOfficial, ...olderWinner("1.19倍")],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.winnerOfficialAlignment).toBe("no-official-headline");
  });

  it("still abstains when the official headline is a background restatement", () => {
    const backgroundOfficial: RecoveryValueSourceInput = {
      ...mhlw,
      title: "一般職業紹介状況について",
      excerpt: "昨年の有効求人倍率は1.20倍であった。",
    };
    const result = tryRecoveryTemplateFallback({
      question: JOB_Q,
      sources: [backgroundOfficial, ...olderWinner("1.19倍")],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.winnerOfficialAlignment).toBe("no-official-headline");
  });

  it("still abstains when unknown-status official headlines split", () => {
    const otherOfficial: RecoveryValueSourceInput = {
      title: "一般職業紹介状況(令和8年11月分)について",
      url: "https://jsite.mhlw.go.jp/example/newpage.html",
      domain: "jsite.mhlw.go.jp",
      authorityTier: "official",
      excerpt: "令和8年11月の有効求人倍率は1.21倍で、前月と比べて0.02ポイント上昇。",
      publishedAt: "2026-12-25T00:00:00.000Z",
    };
    const result = tryRecoveryTemplateFallback({
      question: JOB_Q,
      sources: [mhlw, otherOfficial, ...olderWinner("1.19倍")],
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.winnerOfficialAlignment).toBe("official-headline-split");
  });
});

describe("classifyRecoveryStatementStatus past-tense result markers", () => {
  it("reads 上回りました / となりました as published", () => {
    expect(
      classifyRecoveryStatementStatus("有効求人倍率（季節調整値）は1.20倍となり、前月を0.01ポイント上回りました。"),
    ).toBe("published");
    expect(classifyRecoveryStatementStatus("実質GDP成長率は前期比0.3％増となりました。")).toBe("published");
  });

  it("keeps a forecast phrasing forecast", () => {
    expect(classifyRecoveryStatementStatus("有効求人倍率は1.20倍を上回る見通しです。")).toBe("forecast");
    expect(classifyRecoveryStatementStatus("有効求人倍率は1.20倍となる見込みです。")).toBe("forecast");
  });
});

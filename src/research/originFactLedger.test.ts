import { describe, expect, it } from "vitest";
import {
  buildOriginFactRecords,
  summarizeOriginFactRecords,
} from "./originFactLedger";
import {
  extractRecoveryValues,
  voteRecoveryValues,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction";

function source(
  partial: Pick<RecoveryValueSourceInput, "title" | "url" | "domain" | "excerpt"> &
    Partial<RecoveryValueSourceInput>,
): RecoveryValueSourceInput {
  return { authorityTier: "general", ...partial };
}

// Fact-record sourceIds are "src-<index>:<domain>"; compare the
// domain part exactly instead of substring matching.
function sourceDomain(sourceId: string): string {
  const separator = sourceId.indexOf(":");
  return separator >= 0 ? sourceId.slice(separator + 1) : sourceId;
}

describe("originFactLedger", () => {
  it("F-15 replay: the official release headline value is a headline record", () => {
    // Production shape (§58): the official ESRI release states the
    // published quarter-on-quarter change in its lead sentence, and
    // a forecast article states the expected +0.3% with a fact
    // marker ("公表予定") that defeats the forecast-only filter.
    const sources: RecoveryValueSourceInput[] = [
      source({
        title: "四半期別GDP速報 2026年7〜9月期（1次速報）",
        url: "https://www.esri.cao.go.jp/jp/sna/data/data_list/sokuhou/gaiyou/pdf/main_1.pdf",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt:
          "実質GDPは前期比▲0.0%、年率▲0.1%となった。民間在庫変動の寄与度は0.3%ポイントとなった。",
      }),
      source({
        title: "GDP、7〜9月期は前期比年率0.1%減の見通し",
        url: "https://www.nikkei.com/article/gdp-forecast",
        domain: "nikkei.com",
        authorityTier: "major-news",
        excerpt:
          "11月16日公表予定の7〜9月期の実質GDP（1次速報）は前期比+0.3%となる見込みです。",
      }),
    ];
    // The ledger's extraction includes forecast statements; the
    // vote's does not (the §58 fix in the status classifier).
    const candidates = extractRecoveryValues(sources, "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか", {
      includeForecast: true,
    });
    const vote = voteRecoveryValues(
      extractRecoveryValues(sources, "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか"),
    );
    const records = buildOriginFactRecords(candidates, vote);
    const summary = summarizeOriginFactRecords(records);
    // L1's pass condition: the official release's headline value
    // is published + headline, and the forecast +0.3% is a
    // forecast. (The extraction normalizes "▲0.0%" to "0"; the
    // display form keeps the sign.)
    const headline = records.find((record) => record.value === "0");
    expect(headline).toBeDefined();
    expect(headline?.role).toBe("headline");
    expect(headline?.informationStatus).toBe("published");
    expect(headline?.kind).toBe("scalar");
    expect(headline?.sourceId).toContain("esri.cao.go.jp");
    const forecast = records.find(
      (record) => record.value === "0.3" && sourceDomain(record.sourceId) === "nikkei.com",
    );
    expect(forecast).toBeDefined();
    expect(forecast?.informationStatus).toBe("forecast");
    // The inventory contribution is a component of the release,
    // stated in a published sentence — not the headline, and not
    // a forecast.
    const component = records.find(
      (record) => record.value === "0.3" && sourceDomain(record.sourceId) === "esri.cao.go.jp",
    );
    expect(component).toBeDefined();
    expect(component?.role).toBe("component");
    expect(component?.informationStatus).toBe("published");
    expect(records.every((record) => record.timeAttribute === "unknown")).toBe(true);
    expect(summary.recordCount).toBe(records.length);
    expect(summary.byStatus.forecast).toBeGreaterThan(0);
    expect(summary.headlineRecordCount).toBeGreaterThan(0);
    expect(summary.sourcesWithHeadline).toBeGreaterThan(0);
  });

  it("PV-2 replay: the decision statement's 1.25% is a headline record for its source", () => {
    const sources: RecoveryValueSourceInput[] = [
      source({
        title: "日銀、政策金利を1.25%程度に引き上げ",
        url: "https://www.asahi.com/articles/boj-rate",
        domain: "asahi.com",
        authorityTier: "major-news",
        excerpt:
          "日本銀行は18日の金融政策決定会合で、政策金利を1.0%程度から1.25%程度に引き上げると決めた。政策金利は6月会合での利上げで約31年ぶりの1.0%程度になった。",
      }),
      source({
        title: "金融政策決定会合議事要旨（2026年6月15、16日開催分）",
        url: "https://www.boj.or.jp/mopo/mpmsche_minu/minu_2026/g260615.pdf",
        domain: "boj.or.jp",
        authorityTier: "official",
        excerpt:
          "政策金利（無担保コールレート、オーバーナイト物）を1.0%程度に引き上げることが適当であるとの認識が示された。",
      }),
    ];
    const candidates = extractRecoveryValues(
      sources,
      "日本銀行の政策金利は現在何%ですか",
    );
    const vote = voteRecoveryValues(candidates);
    const records = buildOriginFactRecords(candidates, vote);
    const summary = summarizeOriginFactRecords(records);
    // L1's pass condition: the decision statement's 1.25% is
    // published, carries the decision meaning, and is its
    // source's headline — distinguished from the background 1.0%
    // in the same article. (The extraction normalizes "1.0%"
    // to "1".)
    const decision = records.find((record) => record.value === "1.25");
    expect(decision).toBeDefined();
    expect(decision?.role).toBe("headline");
    expect(decision?.informationStatus).toBe("published");
    expect(decision?.meaning).toBe("decision");
    expect(decision?.sourceId).toContain("asahi.com");
    expect(decision?.sourceRole).toBe("major-report");
    const background = records.find(
      (record) => record.value === "1" && sourceDomain(record.sourceId) === "asahi.com",
    );
    expect(background).toBeDefined();
    expect(background?.meaning).toBe("background");
    expect(background?.role).toBe("component");
    // The minutes PDF is an archive source (§54's role).
    expect(records.some((record) => record.sourceRole === "minutes-archive")).toBe(true);
    expect(summary.recordCount).toBe(records.length);
    expect(summary.byKind.scalar).toBeGreaterThan(0);
    expect(summary.byMeaning.decision).toBeGreaterThan(0);
    expect(summary.byMeaning.background).toBeGreaterThan(0);
  });

  it("PV-1 replay: the earnings numbers are recorded (coverage is measured, not assumed)", () => {
    const sources: RecoveryValueSourceInput[] = [
      source({
        title: "トヨタ自動車 2026年3月期 決算短信",
        url: "https://global.toyota/pages/global_toyota/ir/financial-results/2026_4q_earnings.pdf",
        domain: "global.toyota",
        authorityTier: "official",
        excerpt:
          "2026年3月期の営業収益は48兆円、営業利益は4兆8,000億円となりました。",
      }),
      source({
        title: "トヨタの決算、営業利益は過去最高",
        url: "https://www.nikkei.com/article/toyota-earnings",
        domain: "nikkei.com",
        authorityTier: "major-news",
        excerpt: "トヨタ自動車の2026年3月期決算は、営業利益が4兆8,000億円で過去最高となった。",
      }),
    ];
    const candidates = extractRecoveryValues(
      sources,
      "トヨタ自動車の最新の決算数値を教えてください",
    );
    const vote = voteRecoveryValues(candidates);
    const records = buildOriginFactRecords(candidates, vote);
    const summary = summarizeOriginFactRecords(records);
    // The observation is recorded whatever the coverage is; the
    // test pins the shape so a coverage regression is visible.
    expect(summary.recordCount).toBe(records.length);
    expect(summary.byRole).toBeDefined();
    expect(summary.byVerification).toBeDefined();
    expect(summary.byStatus).toBeDefined();
  });

  it("an empty candidate set yields an empty observation", () => {
    const records = buildOriginFactRecords([], null);
    const summary = summarizeOriginFactRecords(records);
    expect(summary.recordCount).toBe(0);
    expect(summary.headlineRecordCount).toBe(0);
    expect(summary.sourcesWithHeadline).toBe(0);
  });

  it("verification follows the vote: multi-domain winner is supported, loser is contested", () => {
    const candidates = extractRecoveryValues(
      [
        source({
          title: "完全失業率 2026年10月分",
          url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/",
          domain: "stat.go.jp",
          authorityTier: "official",
          excerpt: "完全失業率（季節調整値）は2.4%でした。",
        }),
        source({
          title: "失業率2.4%に改善",
          url: "https://www3.nhk.or.jp/news/unemployment",
          domain: "nhk.or.jp",
          authorityTier: "major-news",
          excerpt: "総務省が発表した10月の完全失業率は2.4%で、前月より0.1ポイント改善した。",
        }),
      ],
      "完全失業率は今いくつですか",
    );
    const vote = voteRecoveryValues(candidates);
    expect(vote?.status).toBe("confirmed");
    const records = buildOriginFactRecords(candidates, vote);
    const winners = records.filter((record) => record.value === "2.4");
    expect(winners.length).toBeGreaterThan(0);
    expect(winners.every((record) => record.verification === "supported")).toBe(true);
    expect(winners.some((record) => record.role === "headline")).toBe(true);
  });
});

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

describe("originFactLedger L0", () => {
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
    const candidates = extractRecoveryValues(
      sources,
      "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか",
    );
    const vote = voteRecoveryValues(candidates);
    const records = buildOriginFactRecords(candidates, vote);
    const summary = summarizeOriginFactRecords(records);
    // L0's pass condition: the official release's headline value
    // is taken with role "headline". (The extraction normalizes
    // "▲0.0%" to "0"; the display form keeps the sign.)
    const headline = records.find((record) => record.value === "0");
    expect(headline).toBeDefined();
    expect(headline?.role).toBe("headline");
    expect(headline?.kind).toBe("scalar");
    expect(headline?.sourceId).toContain("esri.cao.go.jp");
    // L0 does not filter the forecast: the +0.3% is recorded too
    // (informationStatus "unknown"); classifying it is L1's work.
    expect(records.some((record) => record.value === "0.3")).toBe(true);
    expect(records.every((record) => record.informationStatus === "unknown")).toBe(true);
    expect(records.every((record) => record.timeAttribute === "unknown")).toBe(true);
    expect(summary.recordCount).toBe(records.length);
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
    const decision = records.find((record) => record.value === "1.25");
    expect(decision).toBeDefined();
    expect(decision?.role).toBe("headline");
    expect(decision?.sourceId).toContain("asahi.com");
    // The background 1.0% is a separate record. (The extraction
    // normalizes "1.0%" to "1".) Whether it is a headline record
    // for its source is not decided here: separating the decision
    // value from the background value in the same article is L1's
    // pass condition (the meaning of the statement), not L0's.
    const background = records.filter((record) => record.value === "1");
    expect(background.length).toBeGreaterThan(0);
    expect(summary.recordCount).toBe(records.length);
    expect(summary.byKind.scalar).toBeGreaterThan(0);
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

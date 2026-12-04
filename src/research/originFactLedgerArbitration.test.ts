import { describe, expect, it } from "vitest";
import type { RecoveryValueSourceInput } from "./groundedResearchValueExtraction.js";
import {
  arbitrateOriginLedgerForAnswer,
  originLedgerArbitrationApplicability,
} from "./originFactLedgerArbitration.js";

/**
 * Additional measure A (register §75): the fact ledger's
 * arbitration consulted on the normal synthesis path (T0), in
 * shadow. The pass conditions mirror production RM-2 (official
 * decision vs conflicting reports) and F-15 (a forecast must not
 * outrank the published headline).
 */
const RATE_QUESTION = "日本銀行の政策金利は現在何%ですか？";

const bojDecision = (): RecoveryValueSourceInput => ({
  title: "金融政策の決定について 日本銀行",
  url: "https://www.boj.or.jp/mopo/mpmdeci/example.htm",
  domain: "boj.or.jp",
  authorityTier: "official",
  excerpt: "日本銀行は、政策金利を1.0%へ引き上げることを決定しました。",
});

const nikkeiReport = (): RecoveryValueSourceInput => ({
  title: "日銀、政策金利を0.75%に据え置き",
  url: "https://www.nikkei.com/article/example",
  domain: "nikkei.com",
  authorityTier: "major-news",
  excerpt: "日本銀行は政策金利を0.75%に据え置くことを決定したと報じられました。",
});

describe("arbitrateOriginLedgerForAnswer (measure A, §75)", () => {
  it("RM-2 shape: the official decision headline arbitrates the conflicting reports", () => {
    const report = arbitrateOriginLedgerForAnswer({
      answerText: "政策金利については、0.75%との報道と1.0%との報道があります。",
      sources: [bojDecision(), nikkeiReport()],
      question: RATE_QUESTION,
      questionType: "policy",
    });
    expect(report.applicable).toBe(true);
    expect(report.referenced).toBe(true);
    expect(report.conflictDetected).toBe(true);
    expect(report.outcome).toBe("arbitrated");
    expect(report.basis).toBe("official-headline");
    expect(report.preferredValue).toBe("1");
    // The answer presented the conflict instead of the decision.
    expect(report.answerAgreesWithPreferred).toBe(false);
  });

  it("an answer presenting only the decided value agrees", () => {
    const report = arbitrateOriginLedgerForAnswer({
      answerText: "現在の政策金利は1.0%です。",
      sources: [bojDecision(), nikkeiReport()],
      question: RATE_QUESTION,
      questionType: "policy",
    });
    expect(report.outcome).toBe("arbitrated");
    expect(report.answerAgreesWithPreferred).toBe(true);
  });

  it("F-15 shape: a forecast does not outrank the published official headline", () => {
    const report = arbitrateOriginLedgerForAnswer({
      answerText: "実質GDPの前期比は+0.3%でした。",
      sources: [
        {
          title: "四半期別GDP速報（2026年7〜9月期・1次速報）",
          url: "https://www.esri.cao.go.jp/jp/sna/data/gaiyou/gaiyou_top.html",
          domain: "esri.cao.go.jp",
          authorityTier: "official",
          excerpt:
            "実質GDPは前期比▲0.0%、年率▲0.1%となった。民間在庫変動の寄与度は0.3%ポイントとなった。",
        },
        {
          title: "GDP速報、市場予想はプラス成長",
          url: "https://www.nikkei.com/article/example",
          domain: "nikkei.com",
          authorityTier: "major-news",
          excerpt:
            "11月16日公表予定の7〜9月期の実質GDP（1次速報）は前期比+0.3%となる見込みです。",
        },
      ],
      question: "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか",
      questionType: "fresh_general",
    });
    expect(report.preferredValue).toBe("0");
    expect(report.conflictDetected).toBe(true);
    expect(report.answerAgreesWithPreferred).toBe(false);
  });

  it("agreeing sources are unanimous", () => {
    const report = arbitrateOriginLedgerForAnswer({
      answerText: "現在の政策金利は1.0%です。",
      sources: [
        bojDecision(),
        {
          title: "日銀、政策金利を1.0%へ引き上げ",
          url: "https://www.nikkei.com/article/example2",
          domain: "nikkei.com",
          authorityTier: "major-news",
          excerpt: "日本銀行は政策金利を1.0%へ引き上げることを決定しました。",
        },
      ],
      question: RATE_QUESTION,
      questionType: "policy",
    });
    expect(report.outcome).toBe("unanimous");
    expect(report.conflictDetected).toBe(false);
    expect(report.answerAgreesWithPreferred).toBe(true);
  });

  it("a same-status disagreement with no official headline stays contested (no majority rule)", () => {
    const report = arbitrateOriginLedgerForAnswer({
      answerText: "政策金利については報道が分かれています。",
      sources: [
        nikkeiReport(),
        {
          title: "日銀、政策金利を1.0%へ引き上げとの見方",
          url: "https://www.asahi.com/articles/example",
          domain: "asahi.com",
          authorityTier: "major-news",
          excerpt: "日本銀行は政策金利を1.0%へ引き上げることを決定したと伝えられました。",
        },
      ],
      question: RATE_QUESTION,
      questionType: "policy",
    });
    expect(report.outcome).toBe("contested");
    expect(report.preferredValue).toBeNull();
  });

  it("settled-fact and weather questions are outside the matrix", () => {
    expect(originLedgerArbitrationApplicability("stable", "rate_percent"))
      .toEqual({ applicable: false, reason: "settled-fact-question" });
    expect(originLedgerArbitrationApplicability("weather", "rate_percent"))
      .toEqual({ applicable: false, reason: "weather-values-are-forecasts" });
    expect(originLedgerArbitrationApplicability("policy", "person_name"))
      .toEqual({ applicable: false, reason: "non-scalar-answer-type" });
    expect(originLedgerArbitrationApplicability("policy", "rate_percent"))
      .toEqual({ applicable: true, reason: "latest-value-question" });
  });

  it("an applicable question with no extractable values records no-values, not a pass", () => {
    const report = arbitrateOriginLedgerForAnswer({
      answerText: "政策金利については確認できませんでした。",
      sources: [
        {
          title: "金融政策決定会合の日程",
          url: "https://www.boj.or.jp/about/calendar/index.htm",
          domain: "boj.or.jp",
          authorityTier: "official",
          excerpt: "金融政策決定会合の日程を掲載しています。",
        },
      ],
      question: RATE_QUESTION,
      questionType: "policy",
    });
    expect(report.applicable).toBe(true);
    expect(report.referenced).toBe(false);
    expect(report.outcome).toBe("no-values");
  });
});

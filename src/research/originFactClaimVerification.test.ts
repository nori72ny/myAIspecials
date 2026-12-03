import { describe, expect, it } from "vitest";
import type { RecoveryValueSourceInput } from "./groundedResearchValueExtraction.js";
import { verifyOriginAnswerClaimsAgainstFacts } from "./originFactClaimVerification.js";

/**
 * Fact-ledger L3 fixtures: the correspondence check between an
 * answer's claims and the fact records of the sources the claims
 * cite. The pass conditions: an SP-F4-type claim (a value bound
 * to a provenance that does not state it) fails verification,
 * and a correctly backed claim does not false-fail.
 */
const UNEMPLOYMENT_QUESTION = "最新の完全失業率を教えてください";

const septemberSource = (): RecoveryValueSourceInput => ({
  title: "労働力調査 2026年9月分 結果の概要",
  url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki.html",
  domain: "stat.go.jp",
  authorityTier: "official",
  excerpt: "2026年9月分の完全失業率（季節調整値）は2.4%でした。",
});

const augustSource = (): RecoveryValueSourceInput => ({
  title: "労働力調査 2026年8月分 結果の概要",
  url: "https://www.jil.go.jp/kokunai/statistics/roudou.html",
  domain: "jil.go.jp",
  authorityTier: "official",
  excerpt: "2026年8月分の完全失業率（季節調整値）は2.5%でした。",
});

describe("verifyOriginAnswerClaimsAgainstFacts (fact-ledger L3)", () => {
  it("a correctly cited claim passes", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "完全失業率（季節調整値）は2.4%でした。[S1](https://www.stat.go.jp/data/roudou/sokuhou/tsuki.html)",
      sources: [septemberSource(), augustSource()],
      question: UNEMPLOYMENT_QUESTION,
    });
    expect(report.verdict).toBe("pass");
    expect(report.claimsChecked).toBe(1);
    expect(report.supportedCount).toBe(1);
    expect(report.findings).toHaveLength(0);
  });

  it("citation drift fails: the cited source does not state the claimed value (SP-F4 type)", () => {
    // The claim states August's 2.5% but cites September's source:
    // the value is real, the binding is fabricated.
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "完全失業率は2.5%でした。[S1](https://www.stat.go.jp/data/roudou/sokuhou/tsuki.html)",
      sources: [septemberSource(), augustSource()],
      question: UNEMPLOYMENT_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.kind).toBe("unsupported");
    expect(report.findings[0]?.value).toBe("2.5");
  });

  it("a value no source states at all fails as unsupported", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "完全失業率は2.9%でした。[S1](https://www.stat.go.jp/data/roudou/sokuhou/tsuki.html)",
      sources: [septemberSource(), augustSource()],
      question: UNEMPLOYMENT_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings[0]?.kind).toBe("unsupported");
  });

  it("a forecast presented as a published fact fails as forecast-as-published", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "GDP速報、市場予想はプラス成長",
        url: "https://www.nikkei.com/article/example",
        domain: "nikkei.com",
        authorityTier: "major-news",
        excerpt:
          "11月16日公表予定の7〜9月期の実質GDP（1次速報）は前期比+0.3%となる見込みです。",
      },
    ];
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "実質GDPは前期比+0.3%でした。[S1](https://www.nikkei.com/article/example)",
      sources,
      question: "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか",
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.kind).toBe("forecast-as-published");
  });

  it("a claim citing only empty-evidence sources fails as evidence-empty (§55)", () => {
    const sources: RecoveryValueSourceInput[] = [
      { title: "", url: "https://empty.example/page", domain: "empty.example", excerpt: "" },
      septemberSource(),
    ];
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "完全失業率は2.4%でした。[S1](https://empty.example/page)",
      sources,
      question: UNEMPLOYMENT_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.kind).toBe("evidence-empty");
  });

  it("a component-backed claim is supported and tallied separately", () => {
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "四半期別GDP速報（2026年7〜9月期・1次速報）",
        url: "https://www.esri.cao.go.jp/jp/sna/data/gaiyou/gaiyou_top.html",
        domain: "esri.cao.go.jp",
        authorityTier: "official",
        excerpt:
          "実質GDPは前期比▲0.0%、年率▲0.1%となった。民間在庫変動の寄与度は0.3%ポイントとなった。",
      },
    ];
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "民間在庫変動の寄与度は0.3%ポイントでした。[S1](https://www.esri.cao.go.jp/jp/sna/data/gaiyou/gaiyou_top.html)",
      sources,
      question: "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか",
    });
    expect(report.verdict).toBe("pass");
    expect(report.supportedCount).toBe(1);
    expect(report.componentBackedCount).toBe(1);
  });

  it("uncited units are outside this check (the adoption gate's domain)", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText: "完全失業率は9.9%でした。",
      sources: [septemberSource()],
      question: UNEMPLOYMENT_QUESTION,
    });
    expect(report.claimsChecked).toBe(0);
    expect(report.verdict).toBe("pass");
  });
});

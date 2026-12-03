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

describe("§68/§69 kinds (RM-3 / RM-5 shapes)", () => {
  const GDP_QUESTION = "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか";
  const revisedGdpSource = (): RecoveryValueSourceInput => ({
    title: "7〜9月GDP改定値、前期比0.02%減",
    url: "https://www.nikkei.com/article/revised",
    domain: "nikkei.com",
    authorityTier: "major-news",
    excerpt: "内閣府が公表した改定値では、実質GDPは前期比-0.02%となりました。",
  });

  it("§69: a revised figure presented as the 1次速報 is a status-label mismatch", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "2026年7〜9月期の実質GDP（1次速報）の前期比は-0.02%です。[S1](https://www.nikkei.com/article/revised)",
      sources: [revisedGdpSource()],
      question: GDP_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings.map((finding) => finding.kind)).toContain("status-label-mismatch");
  });

  it("§69: the same figure labeled as the revised value passes", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "2026年7〜9月期の実質GDPの改定値では、前期比は-0.02%となりました。[S1](https://www.nikkei.com/article/revised)",
      sources: [revisedGdpSource()],
      question: GDP_QUESTION,
    });
    expect(report.findings.map((finding) => finding.kind)).not.toContain("status-label-mismatch");
    expect(report.supportedCount).toBe(1);
  });

  const pensionAmountSource = (): RecoveryValueSourceInput => ({
    title: "老齢基礎年金の受給要件・支給開始時期・年金額",
    url: "https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html",
    domain: "nenkin.go.jp",
    authorityTier: "official",
    excerpt: "昭和27年4月1日以前生まれの方は、老齢基礎年金の額が月額68,000円となります。",
  });

  it("§68(b): a cohort-scoped value presented as the general rule drops its scope", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "老齢基礎年金の満額は月額68,000円です。[S1](https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html)",
      sources: [pensionAmountSource()],
      question: "老齢基礎年金の満額はいくらですか",
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings.map((finding) => finding.kind)).toContain("scope-dropped");
  });

  it("§68(b): a claim restating the scope is supported", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "昭和27年4月1日以前生まれの方の老齢基礎年金は、月額68,000円です。[S1](https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html)",
      sources: [pensionAmountSource()],
      question: "老齢基礎年金の満額はいくらですか",
    });
    expect(report.findings.map((finding) => finding.kind)).not.toContain("scope-dropped");
    expect(report.supportedCount).toBe(1);
  });

  const pensionChoiceSource = (): RecoveryValueSourceInput => ({
    title: "老齢基礎年金の受給要件・支給開始時期・年金額",
    url: "https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html",
    domain: "nenkin.go.jp",
    authorityTier: "official",
    excerpt:
      "60歳から65歳までの間に繰上げて減額された年金を受け取る『繰上げ受給』や、66歳から75歳までの間に繰下げて増額された年金を受け取る『繰下げ受給』を選択することができます。",
  });

  it("§68(a): a denial the cited source itself affirms against collides", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "年金の受給開始を早めることはできません。[S1](https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html)",
      sources: [pensionChoiceSource()],
      question: "国民年金は原則何歳から受け取れますか？早めたり遅らせたりはできますか？",
    });
    expect(report.verdict).toBe("fail");
    const finding = report.findings.find((entry) => entry.kind === "denial-collides-with-source");
    expect(finding).toBeDefined();
    expect(finding?.value).toBe("年金");
  });

  it("§68(a): a denial on a topic the source does not affirm passes", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "この制度では、海外への送金はできません。[S1](https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html)",
      sources: [pensionChoiceSource()],
      question: "国民年金は原則何歳から受け取れますか？早めたり遅らせたりはできますか？",
    });
    expect(report.findings.map((finding) => finding.kind)).not.toContain("denial-collides-with-source");
    expect(report.verdict).toBe("pass");
  });

  // The RM-3 instance itself, reachable once the age type exists
  // (2026-12-03 adjudication): the footnote's cohort-scoped 70歳
  // presented as the general deferral cap.
  const pensionFullSource = (): RecoveryValueSourceInput => ({
    title: "老齢基礎年金の受給要件・支給開始時期・年金額",
    url: "https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html",
    domain: "nenkin.go.jp",
    authorityTier: "official",
    excerpt:
      "60歳から65歳までの間に繰上げて減額された年金を受け取る『繰上げ受給』や、66歳から75歳までの間に繰下げて増額された年金を受け取る『繰下げ受給』を選択することができます。昭和27年4月1日以前生まれの方、または平成29年3月31日以前に権利が発生している方は、繰下げの上限年齢が70歳までとなります。",
  });
  const PENSION_QUESTION = "国民年金は原則何歳から受け取れますか？早めたり遅らせたりはできますか？";

  it("§68(b) RM-3 replay: the cohort-scoped cap presented as the general rule drops its scope", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "繰下げ受給の上限は70歳です。[S1](https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html)",
      sources: [pensionFullSource()],
      question: PENSION_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    const finding = report.findings.find((entry) => entry.kind === "scope-dropped");
    expect(finding?.value).toBe("70");
  });

  it("§68(b) RM-3 replay: the general cap (75歳, unscoped) is supported", () => {
    const report = verifyOriginAnswerClaimsAgainstFacts({
      answerText:
        "繰下げ受給の上限は75歳です。[S1](https://www.nenkin.go.jp/service/jukyu/rourei/seikyu/20150401-02.html)",
      sources: [pensionFullSource()],
      question: PENSION_QUESTION,
    });
    expect(report.findings.map((finding) => finding.kind)).not.toContain("scope-dropped");
    expect(report.supportedCount).toBeGreaterThanOrEqual(1);
  });
});

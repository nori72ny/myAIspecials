import { describe, expect, it } from "vitest";
import {
  extractRecoveryValues,
  voteRecoveryValues,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import { tryRecoveryTemplateFallback } from "./groundedResearchTemplateFallback.js";

/**
 * Contested-unresolved slice (2027-01-01 production measurement,
 * build 3318c6fe): statistics questions whose pool held BOTH the
 * latest monthly value and older-period values (the previous
 * year's annual average, an older month) ended "contested" and
 * landed as a citation list / abstention, even though the latest
 * value carried official support and every rival value belonged
 * to a strictly older reference period. Values for DIFFERENT
 * reference periods do not contradict each other — 2025's annual
 * average and 2026-11's monthly figure can both be true — so
 * they must not be counted as a contest. A genuine contest
 * (different values for the SAME period) must still abstain.
 */
const NOW = Date.parse("2027-01-01T00:00:00.000Z");
const QUESTION = "最新の完全失業率を教えてください。いつの分ですか？";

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
 * The measured unemployment shape: the official November 2026
 * release states 2.4% for 2026-11 and, in the same document, the
 * 2025 annual average 2.5%; annual-average pages restate 2.5%
 * from several domains. The annual value is not a rival claim
 * about November — it is a different period's figure.
 */
const unemploymentPool = (): RecoveryValueSourceInput[] => [
  source(
    "stat.go.jp",
    "2026年11月の完全失業率（季節調整値）は2.4%でした。2025年平均の完全失業率は2.5%でした。",
    "労働力調査（基本集計）2026年（令和8年）11月分結果",
    "2026-12-26T00:00:00.000Z",
  ),
  source(
    "news-a.example",
    "総務省が2026年12月26日に公表した労働力調査では、2026年11月の完全失業率は2.4%でした。",
    "完全失業率2.4%（2026年11月分）",
    "2026-12-26T00:00:00.000Z",
  ),
  source(
    "news-b.example",
    "2025年平均の完全失業率は2.5%で、前年と同水準でした。",
    "2025年の完全失業率（年平均）",
    "2026-01-30T00:00:00.000Z",
  ),
  source(
    "data-c.example",
    "完全失業率の2025年平均は2.5%です。",
    "完全失業率の推移",
    "2026-06-01T00:00:00.000Z",
  ),
  source(
    "data-d.example",
    "2025年平均で見ると、完全失業率は2.5%となっています。",
    "労働力調査 年平均結果",
    "2026-03-01T00:00:00.000Z",
  ),
];

describe("contested resolution: different reference periods are not a contest", () => {
  it("reproduces the pool shape at the extraction layer", () => {
    const candidates = extractRecoveryValues(unemploymentPool(), QUESTION, {
      includeForecast: true,
    });
    const values = candidates.map((c) => c.normalizedValue);
    expect(values).toContain("2.4");
    expect(values).toContain("2.5");
  });

  it("settles the latest monthly value when rivals are older-period values", () => {
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources: unemploymentPool(),
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
    // The older-period value is never presented as the answer.
    expect(result.text).not.toContain("では2.5%です");
    expect(result.text?.split("\n")[0]).toContain("2.4%");
  });

  it("settles the latest value when the rival is an older month restated recently", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "stat.go.jp",
        "2026年11月の完全失業率は2.4%でした。2026年10月の完全失業率は2.5%でした。",
        "労働力調査（基本集計）2026年（令和8年）11月分結果",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%と公表されました。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "2026年10月の完全失業率は2.5%でした。",
        "完全失業率（2026年10月分）",
        "2026-11-28T00:00:00.000Z",
      ),
      source(
        "data-c.example",
        "完全失業率は2026年10月時点で2.5%です。",
        "完全失業率の推移",
        "2026-12-20T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("still abstains when different values claim the SAME period", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "stat.go.jp",
        "2026年11月の完全失業率は2.4%でした。",
        "労働力調査（基本集計）2026年（令和8年）11月分結果",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%と公表されました。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "mhlw.go.jp",
        "2026年11月の完全失業率は2.5%でした。",
        "労働力調査（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "完全失業率は2026年11月時点で2.5%です。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
  });

  it("does not promote an annual-average value to the current value on its own", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "stat.go.jp",
        "2025年平均の完全失業率は2.5%でした。",
        "労働力調査 年平均結果",
        "2026-01-30T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "2025年平均の完全失業率は2.5%で、前年と同水準でした。",
        "2025年の完全失業率（年平均）",
        "2026-01-30T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
  });

  it("does not settle a latest value that lacks official support", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "blog-a.example",
        "2026年11月の完全失業率は2.4%でした。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "blog-b.example",
        "2026年11月の完全失業率は2.4%と報じられました。",
        "完全失業率の話題",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "2025年平均の完全失業率は2.5%でした。",
        "2025年の完全失業率（年平均）",
        "2026-01-30T00:00:00.000Z",
      ),
      source(
        "data-c.example",
        "完全失業率の2025年平均は2.5%です。",
        "完全失業率の推移",
        "2026-06-01T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
  });

  it("binds each value in a two-period sentence to its own period", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "stat.go.jp",
        "2026年10月の完全失業率は2.5%、2026年11月の完全失業率は2.4%でした。",
        "労働力調査（基本集計）2026年（令和8年）11月分結果",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%と公表されました。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "2026年10月の完全失業率は2.5%でした。",
        "完全失業率（2026年10月分）",
        "2026-11-28T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("settles the latest quarter when rivals are fiscal-annual values (GDP shape)", () => {
    const question = "最新の実質GDP成長率を教えてください。いつの分ですか？";
    const sources: RecoveryValueSourceInput[] = [
      source(
        "esri.cao.go.jp",
        "2026年7-9月期の実質GDP成長率は前期比0.3%でした。2025年度の実質GDP成長率は1.0%でした。",
        "四半期別GDP速報 2026年7-9月期",
        "2026-11-16T00:00:00.000Z",
      ),
      source(
        "news-a.example",
        "2026年7-9月期の実質GDP成長率は前期比0.3%と公表されました。",
        "実質GDP（2026年7-9月期）",
        "2026-11-16T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "2025年度の実質GDP成長率は1.0%でした。",
        "実質GDP（2025年度）",
        "2026-06-08T00:00:00.000Z",
      ),
      source(
        "data-c.example",
        "実質GDP成長率は2025年度で1.0%となっています。",
        "GDP成長率の推移",
        "2026-09-01T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("0.3%");
  });

  it("states the annual average when the question asks for the annual average", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "stat.go.jp",
        "2025年平均の完全失業率は2.5%でした。",
        "労働力調査 年平均結果",
        "2026-01-30T00:00:00.000Z",
      ),
      source(
        "news-b.example",
        "2025年平均の完全失業率は2.5%で、前年と同水準でした。",
        "2025年の完全失業率（年平均）",
        "2026-01-30T00:00:00.000Z",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: "2025年平均の完全失業率を教えてください。",
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.5%");
    expect(result.text?.split("\n")[0]).toContain("2025年平均");
  });

  it("arbitration pool includes the official newest-edition group even when support ranks it third", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "stat.go.jp",
        "2026年11月の完全失業率は2.4%でした。",
        "労働力調査（基本集計）2026年（令和8年）11月分結果",
        "2026-12-26T00:00:00.000Z",
      ),
      source(
        "news-a.example",
        "2026年11月の完全失業率は2.4%と公表されました。",
        "完全失業率（2026年11月分）",
        "2026-12-26T00:00:00.000Z",
      ),
      // Two period-less fringe values, each with wider domain
      // support than the official latest value.
      source("a.example", "完全失業率は2.6%です。", "失業率の話題", "2026-12-20T00:00:00.000Z"),
      source("b.example", "完全失業率は2.6%となっています。", "失業率の話題", "2026-12-20T00:00:00.000Z"),
      source("c.example", "完全失業率は2.6%とみられます。", "失業率の話題", "2026-12-20T00:00:00.000Z"),
      source("d.example", "完全失業率は2.7%です。", "失業率の話題", "2026-12-20T00:00:00.000Z"),
      source("e.example", "完全失業率は2.7%となっています。", "失業率の話題", "2026-12-20T00:00:00.000Z"),
      source("f.example", "完全失業率は2.7%とみられます。", "失業率の話題", "2026-12-20T00:00:00.000Z"),
    ];
    const result = tryRecoveryTemplateFallback({
      question: QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("2.4%");
  });

  it("vote layer: older-period groups do not contest the latest-period group", () => {
    const candidates = extractRecoveryValues(unemploymentPool(), QUESTION);
    const vote = voteRecoveryValues(candidates);
    expect(vote).not.toBeNull();
    expect(vote?.status).not.toBe("contested");
    expect(vote?.normalizedValue).toBe("2.4");
  });
});

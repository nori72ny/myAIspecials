import { describe, expect, it } from "vitest";
import type { RecoveryValueSourceInput } from "./groundedResearchValueExtraction.js";
import {
  evaluateSynthesisTriageShadow,
  resolveSynthesisTriageShadowEnabled,
} from "./groundedResearchSynthesisTriageShadow.js";

/**
 * Synthesis triage stage 1, shadow half
 * (SYNTHESIS_RELIABILITY_DESIGN_2026-11-27 §8.2 / §9 PR-B).
 * Fixtures mirror the template fallback's measured shapes; the
 * triage verdict must be exactly "the template could fire, the
 * ask is for the latest value, and a value-sentence anchor
 * exists" — recorded, never delivered.
 */
const NOW = Date.parse("2026-11-19T00:00:00.000Z");

function source(domain: string, excerpt: string, title = `${domain} の記事`): RecoveryValueSourceInput {
  return { title, url: `https://${domain}/article`, excerpt, domain };
}

const GASOLINE_QUESTION = "レギュラーガソリンの全国平均価格は今いくらくらいですか？";
const gasolineSources = (): RecoveryValueSourceInput[] => [
  source("enecho.meti.go.jp", "資源エネルギー庁が2026年11月16日に公表した調査では、レギュラーガソリンの全国平均価格は170.0円でした。"),
  source("news.example", "ガソリン価格の全国平均は、2026年11月16日時点で170.0円となっています。"),
];

describe("resolveSynthesisTriageShadowEnabled", () => {
  it("records by default and with exact shadow; off and unknown values disable", () => {
    expect(resolveSynthesisTriageShadowEnabled(undefined)).toBe(true);
    expect(resolveSynthesisTriageShadowEnabled({})).toBe(true);
    expect(resolveSynthesisTriageShadowEnabled({ ORIGIN_SYNTHESIS_TRIAGE_MODE: "shadow" })).toBe(true);
    expect(resolveSynthesisTriageShadowEnabled({ ORIGIN_SYNTHESIS_TRIAGE_MODE: "off" })).toBe(false);
    // Enforce is not implemented in this stage; the value must
    // never silently become a delivery change.
    expect(resolveSynthesisTriageShadowEnabled({ ORIGIN_SYNTHESIS_TRIAGE_MODE: "enforce" })).toBe(false);
    expect(resolveSynthesisTriageShadowEnabled({ ORIGIN_SYNTHESIS_TRIAGE_MODE: "on" })).toBe(false);
  });
});

describe("evaluateSynthesisTriageShadow", () => {
  it("would-triage when every §8.2 condition holds (confirmed price, F-04 shape)", () => {
    const record = evaluateSynthesisTriageShadow({
      question: GASOLINE_QUESTION,
      sources: gasolineSources(),
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(true);
    expect(record.missReasons).toEqual([]);
    expect(record.conditions).toEqual({
      scalarType: true,
      latestValueRequest: true,
      singleIndicator: true,
      anchor: true,
      voteSettled: true,
      officialSupport: true,
      datedFresh: true,
    });
    expect(record.voteStatus).toBe("confirmed");
    expect(record.resolution).toBe("vote");
    expect(record.anchor.valueSentenceSourceCount).toBe(2);
    expect(record.sourceCount).toBe(2);
  });

  it("records counts and codes only — no value, question, domain, or URL", () => {
    const record = evaluateSynthesisTriageShadow({
      question: GASOLINE_QUESTION,
      sources: gasolineSources(),
      nowMs: NOW,
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("170");
    expect(serialized).not.toContain("ガソリン");
    expect(serialized).not.toContain("enecho");
    expect(serialized).not.toContain("https://");
  });

  it("misses on a non-scalar type without evaluating the vote", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "日本の内閣総理大臣は誰ですか？",
      sources: [
        source("a.example", "内閣総理大臣は高市早苗です。2026年10月21日に就任しました。"),
        source("b.example", "高市早苗内閣総理大臣が2026年10月21日に会見しました。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.answerType).toBe("person_name");
    expect(record.conditions.scalarType).toBe(false);
    expect(record.missReasons).toContain("type-not-scalar");
    expect(record.voteStatus).toBeUndefined();
    expect(record.anchor.valueSentenceSourceCount).toBeNull();
  });

  it("misses when the ask is not for the latest value (past-pinned)", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "2020年の完全失業率は何%でしたか？",
      sources: [
        source("stat.go.jp", "2020年12月の完全失業率は2.9%でした。"),
        source("news.example", "完全失業率は2020年12月時点で2.9%です。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.scalarType).toBe(true);
    expect(record.conditions.latestValueRequest).toBe(false);
    expect(record.missReasons).toContain("not-latest-value-request");
  });

  it("misses on a multi-indicator question (the template has one slot)", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "今月の有効求人倍率と完全失業率を教えてください。",
      sources: gasolineSources(),
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.singleIndicator).toBe(false);
    expect(record.missReasons).toContain("multi-indicator-question");
    expect(record.voteStatus).toBeUndefined();
  });

  it("misses with no value-sentence anchor (Pool C shape)", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "最新の完全失業率を教えてください。いつの分ですか？",
      sources: [
        source("a.example", "労働力調査の結果を公表しました。詳細は資料をご覧ください。"),
        source("b.example", "月例の統計を更新しました。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.anchor).toBe(false);
    expect(record.anchor.valueSentenceSourceCount).toBe(0);
    expect(record.missReasons).toContain("no-value-sentence-anchor");
    expect(record.missReasons).toContain("no-value-candidates");
  });

  it("does not count title-only values as an anchor", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "最新の完全失業率を教えてください。いつの分ですか？",
      sources: [
        source("a.example", "労働力調査の結果を公表しました。", "完全失業率は2.4%"),
        source("b.example", "月例の統計を更新しました。", "完全失業率2.4%に改善"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.anchor).toBe(false);
    expect(record.missReasons).toContain("no-value-sentence-anchor");
    expect(record.missReasons).toContain("vote-not-confirmed");
  });

  it("misses when the vote is single-source", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "最新の有効求人倍率を教えてください。いつの分ですか？",
      sources: [
        source("blog.example", "2026年9月の有効求人倍率は1.19倍でした。"),
        source("mhlw.example", "有効求人倍率の集計結果を公表しました。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.anchor).toBe(true);
    expect(record.conditions.voteSettled).toBe(false);
    expect(record.voteStatus).toBe("single");
    expect(record.missReasons).toContain("vote-not-confirmed");
  });

  it("misses when a contested vote has no freshness winner", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "最新の完全失業率を教えてください。いつの分ですか？",
      sources: [
        source("a.example", "2026年9月の完全失業率は2.4%でした。"),
        source("b.example", "完全失業率は2026年9月時点で2.4%です。"),
        source("c.example", "2026年9月の完全失業率は2.5%でした。"),
        source("d.example", "完全失業率は2026年9月時点で2.5%です。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.voteStatus).toBe("contested");
    expect(record.conditions.voteSettled).toBe(false);
    expect(record.missReasons).toContain("contested-unresolved");
  });

  it("settles by freshness arbitration on a contested rate (F-03 shape)", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "日銀の政策金利は今いくつですか？いつ決まったものですか？",
      sources: [
        source("a.example", "2026年6月の会合で、政策金利は1.00%に決定しました。"),
        source("b.example", "政策金利は2026年6月に1.00%へ引き上げられました。"),
        source("c.example", "2026年6月時点の政策金利は1.00%です。"),
        source("boj.or.jp", "日本銀行は2026年9月に政策金利を1.25%へ引き上げることを決定しました。政策金利は1.25%です。"),
        source("e.example", "2026年9月の決定で、政策金利は1.25%となりました。"),
        source("f.example", "2026年10月30日に公表された資料では、物価安定の目標は2%とされています。"),
        source("g.example", "2026年10月30日の資料で、物価目標は2%と示されました。"),
      ],
      nowMs: NOW,
    });
    expect(record.voteStatus).toBe("contested");
    expect(record.resolution).toBe("freshness-arbitration");
    expect(record.conditions.voteSettled).toBe(true);
    expect(record.wouldTriage).toBe(true);
    expect(record.missReasons).toEqual([]);
  });

  it("misses without official support for a statistical scalar", () => {
    const record = evaluateSynthesisTriageShadow({
      question: GASOLINE_QUESTION,
      sources: [
        source("enecho.example", "資源エネルギー庁が2026年11月16日に公表した調査では、レギュラーガソリンの全国平均価格は170.0円でした。"),
        source("news.example", "ガソリン価格の全国平均は、2026年11月16日時点で170.0円となっています。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.voteSettled).toBe(true);
    expect(record.conditions.officialSupport).toBe(false);
    expect(record.missReasons).toEqual(["no-official-support"]);
  });

  it("misses when the value's period is unidentified, and records the fetched release-page anchor", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "最新の完全失業率を教えてください。いつの分ですか？",
      sources: [
        {
          title: "労働力調査 基本集計",
          url: "https://www.stat.go.jp/data/roudou/sokuhou/tsuki/index.html",
          excerpt: "完全失業率は2.4%です。",
          domain: "stat.go.jp",
          revisionTimestamp: "2026-11-18T00:00:00.000Z",
        },
        {
          title: "失業率ニュース",
          url: "https://news.example/b",
          excerpt: "完全失業率は2.4%です。",
          domain: "news.example",
          revisionTimestamp: "2026-11-18T00:00:00.000Z",
        },
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.anchor.configured).toBe(true);
    expect(record.anchor.fetched).toBe(true);
    expect(record.conditions.anchor).toBe(true);
    expect(record.conditions.voteSettled).toBe(true);
    expect(record.conditions.officialSupport).toBe(true);
    expect(record.conditions.datedFresh).toBe(false);
    expect(record.missReasons).toEqual(["value-period-unidentified"]);
  });

  it("misses when the confirmed value is stale", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "最新の完全失業率を教えてください。いつの分ですか？",
      sources: [
        source("stat.go.jp", "2025年11月18日の公表では、完全失業率は2.4%でした。"),
        source("b.example", "完全失業率は2025年11月18日時点で2.4%です。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.voteSettled).toBe(true);
    expect(record.conditions.datedFresh).toBe(false);
    expect(record.missReasons).toEqual(["value-stale"]);
  });

  it("misses when the confirmed value is undated (non-statistical type)", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "プロ野球の日本シリーズで優勝した直近のチームはどこですか？",
      sources: [
        source("a.example", "ソフトバンクホークスが日本シリーズで優勝し、日本一になりました。"),
        source("b.example", "ソフトバンクが4連勝で日本一を決めました。"),
      ],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.conditions.voteSettled).toBe(true);
    expect(record.missReasons).toContain("value-undated");
  });

  it("never throws on malformed input", () => {
    const record = evaluateSynthesisTriageShadow({
      question: "",
      sources: [],
      nowMs: NOW,
    });
    expect(record.wouldTriage).toBe(false);
    expect(record.sourceCount).toBe(0);
    expect(record.missReasons.length).toBeGreaterThan(0);
  });
});

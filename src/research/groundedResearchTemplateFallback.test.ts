import { describe, expect, it } from "vitest";
import type { RecoveryValueSourceInput } from "./groundedResearchValueExtraction.js";
import {
  countRequestedIndicatorSlots,
  resolveRecoveryTemplateFallbackMode,
  tryRecoveryTemplateFallback,
} from "./groundedResearchTemplateFallback.js";

/**
 * PR-4 tests (RECOVERY_BUILD_STAGE1_DESIGN_2026-11-18, PR-4). The
 * fixtures mirror the round-5 ledger shapes measured in the replay
 * (F-04's two-source price, F-03's stale-vs-current rate contest with
 * a fresher fringe value, F-09's undated team confirmation), reduced
 * to the smallest sentences that carry them.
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

describe("resolveRecoveryTemplateFallbackMode", () => {
  it("is off unless the env value is exactly shadow or enforce", () => {
    expect(resolveRecoveryTemplateFallbackMode(undefined)).toBe("off");
    expect(resolveRecoveryTemplateFallbackMode({})).toBe("off");
    expect(resolveRecoveryTemplateFallbackMode({ ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE: "on" })).toBe("off");
    expect(resolveRecoveryTemplateFallbackMode({ ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE: "shadow" })).toBe("shadow");
    expect(resolveRecoveryTemplateFallbackMode({ ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE: "enforce" })).toBe("enforce");
  });
});

describe("tryRecoveryTemplateFallback", () => {
  it("does nothing in off mode", () => {
    const result = tryRecoveryTemplateFallback({
      question: GASOLINE_QUESTION,
      sources: gasolineSources(),
      env: {},
      nowMs: NOW,
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("mode-off");
    expect(result.text).toBeUndefined();
  });

  it("fires on a confirmed price with the as-of date and the confirming sources only (F-04 shape)", () => {
    const sources = [
      ...gasolineSources(),
      source("blog.example", "ガソリン価格の全国平均は2026年11月16日時点で171.5円でした。"),
    ];
    const shadow = tryRecoveryTemplateFallback({
      question: GASOLINE_QUESTION,
      sources,
      mode: "shadow",
      nowMs: NOW,
    });
    expect(shadow.fired).toBe(true);
    expect(shadow.resolution).toBe("vote");
    expect(shadow.value).toBe("170.0円");
    expect(shadow.asOf).toBe("2026-11-16");
    expect(shadow.domains).toEqual(expect.arrayContaining(["enecho.meti.go.jp", "news.example"]));
    expect(shadow.text).toContain("170.0円");
    expect(shadow.text).toContain("2026年11月16日の公表情報では");
    expect(shadow.text).toContain("## 出典");
    // Only the sources stating the confirmed value are listed.
    expect(shadow.text).toContain("enecho.meti.go.jp");
    expect(shadow.text).not.toContain("blog.example");
    expect(shadow.confirmingSources).toHaveLength(2);
    // Shadow and enforce compute the identical result; delivery is
    // the caller's decision.
    const enforce = tryRecoveryTemplateFallback({
      question: GASOLINE_QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(enforce.text).toBe(shadow.text);
    expect(enforce.value).toBe(shadow.value);
  });

  it("annotates confirming sources with their stated edition (follow-up measure 3)", () => {
    // The template landing's source list used to carry no vintage
    // at all: the as-of date in the opening sentence was the only
    // signal. A confirming statistics release now names the
    // edition it reports, under the same rule as the
    // reconstruction landing.
    const question = "最新の有効求人倍率を教えてください。いつの分ですか？";
    const sources: RecoveryValueSourceInput[] = [
      source(
        "mhlw.go.jp",
        "厚生労働省が2026年10月30日に公表した一般職業紹介状況では、全国の有効求人倍率は1.19倍でした。",
        "一般職業紹介状況（令和8年9月分）を公表しました",
      ),
      source(
        "news.example",
        "2026年10月30日公表の統計では、有効求人倍率は1.19倍でした。",
        "有効求人倍率は1.19倍（令和8年9月分）",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1.19倍");
    expect(result.confirmingSources).toHaveLength(2);
    for (const confirming of result.confirmingSources) {
      expect(confirming.annotation).toBe("（対象：令和8年9月分）");
    }
    expect(result.text).toContain("（対象：令和8年9月分）");
  });

  it("accepts the replay-harness call shape (candidates + answerType)", () => {
    const result = tryRecoveryTemplateFallback({
      question: GASOLINE_QUESTION,
      candidates: gasolineSources(),
      answerType: "price_money",
      mode: "shadow",
      nowMs: NOW,
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("170.0円");
  });

  it("arbitrates a contested rate by the newest publication point, ignoring a fresher fringe value (F-03 shape)", () => {
    const question = "日銀の政策金利は今いくつですか？いつ決まったものですか？";
    const sources: RecoveryValueSourceInput[] = [
      // The stale 1.00%: three independent domains, June.
      source("a.example", "2026年6月の会合で、政策金利は1.00%に決定しました。"),
      source("b.example", "政策金利は2026年6月に1.00%へ引き上げられました。"),
      source("c.example", "2026年6月時点の政策金利は1.00%です。"),
      // The current 1.25%: two domains, September, three statements.
      // One supporter is the BOJ itself — the §4 guard requires an
      // official-domain supporter for the winner to be stated.
      source("boj.or.jp", "日本銀行は2026年9月に政策金利を1.25%へ引き上げることを決定しました。政策金利は1.25%です。"),
      source("e.example", "2026年9月の決定で、政策金利は1.25%となりました。"),
      // The fringe 2% (the inflation target): two domains, October —
      // newest of all, but neither the leader nor its top challenger.
      source("f.example", "2026年10月30日に公表された資料では、物価安定の目標は2%とされています。"),
      source("g.example", "2026年10月30日の資料で、物価目標は2%と示されました。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.voteStatus).toBe("contested");
    expect(result.fired).toBe(true);
    expect(result.resolution).toBe("freshness-arbitration");
    expect(result.value).toBe("1.25%");
    expect(result.asOf).toBe("2026-09-01");
    expect(result.text).toContain("1.25%");
    expect(result.text).not.toContain("では2%です");
  });

  it("does not fire when the arbitration pool's newest dates tie", () => {
    const question = "最新の完全失業率を教えてください。いつの分ですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("a.example", "2026年9月の完全失業率は2.4%でした。"),
      source("b.example", "完全失業率は2026年9月時点で2.4%です。"),
      source("c.example", "2026年9月の完全失業率は2.5%でした。"),
      source("d.example", "完全失業率は2026年9月時点で2.5%です。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("contested-without-freshness-winner");
  });

  it("does not fire on a single-source value (F-05/F-15 shape)", () => {
    const question = "最新の有効求人倍率を教えてください。いつの分ですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("blog.example", "2026年9月の有効求人倍率は1.19倍でした。"),
      source("mhlw.example", "有効求人倍率の集計結果を公表しました。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("not-confirmed");
    expect(result.voteStatus).toBe("single");
  });

  it("does not fire on title-only values", () => {
    const question = "最新の完全失業率を教えてください。いつの分ですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("a.example", "労働力調査の結果を公表しました。", "完全失業率は2.4%"),
      source("b.example", "月例の統計を更新しました。", "完全失業率2.4%に改善"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("not-confirmed");
  });

  it("never templates a person name, even when sources agree (gate fatal classes stay excluded)", () => {
    const question = "日本の内閣総理大臣は誰ですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("a.example", "内閣総理大臣は高市早苗です。2026年10月21日に就任しました。"),
      source("b.example", "高市早苗内閣総理大臣が2026年10月21日に会見しました。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("type-not-templated");
    expect(result.type).toBe("person_name");
  });

  it("does not fire when the confirmed value's newest publication point is over 365 days old", () => {
    const question = "最新の完全失業率を教えてください。いつの分ですか？";
    // The Statistics Bureau (stat.go.jp) is one supporter, so the
    // §4 official-support guard passes and the freshness window is
    // the condition under test.
    const stale: RecoveryValueSourceInput[] = [
      source("stat.go.jp", "2025年11月18日の公表では、完全失業率は2.4%でした。"),
      source("b.example", "完全失業率は2025年11月18日時点で2.4%です。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources: stale, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("value-stale");

    const boundary: RecoveryValueSourceInput[] = [
      source("stat.go.jp", "2025年11月19日の公表では、完全失業率は2.4%でした。"),
      source("b.example", "完全失業率は2025年11月19日時点で2.4%です。"),
    ];
    const atBoundary = tryRecoveryTemplateFallback({ question, sources: boundary, mode: "enforce", nowMs: NOW });
    expect(atBoundary.fired).toBe(true);
    expect(atBoundary.value).toBe("2.4%");
  });

  it("does not fire on an undated confirmed team name, and fires when it is dated (F-09 shape)", () => {
    const question = "プロ野球の日本シリーズで優勝した直近のチームはどこですか？";
    const undated: RecoveryValueSourceInput[] = [
      source("a.example", "ソフトバンクホークスが日本シリーズで優勝し、日本一になりました。"),
      source("b.example", "ソフトバンクが4連勝で日本一を決めました。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources: undated, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("value-undated");

    const dated: RecoveryValueSourceInput[] = [
      source("a.example", "2026年11月1日、ソフトバンクホークスが日本シリーズで優勝し、日本一になりました。"),
      source("b.example", "ソフトバンクが2026年11月1日に4連勝で日本一を決めました。"),
    ];
    const datedResult = tryRecoveryTemplateFallback({ question, sources: dated, mode: "enforce", nowMs: NOW });
    expect(datedResult.fired).toBe(true);
    // The display form is the strongest occurrence's surface (PR-3):
    // the short and full club names vote as one group, and either
    // surface may be the one displayed.
    expect(["ソフトバンク", "ソフトバンクホークス"]).toContain(datedResult.value);
    expect(datedResult.text).toContain("ソフトバンク");
  });

  it("prefers the source publication date over the sentence's stated date for the window", () => {
    const question = "日本の総人口の最新の推計値と、その基準日を教えてください。";
    // DR-P24 measure 4: the titles carry the release's edition
    // （令和8年11月1日現在 — the form the Statistics Bureau itself
    // uses), which identifies the value's period; the window
    // behaviour under test (publication date preferred) is
    // unchanged. A pool whose only dating is the pages' revision
    // timestamps no longer fires — see the DR-P24 describe below.
    const sources: RecoveryValueSourceInput[] = [
      {
        title: "人口推計（令和8年11月1日現在）",
        url: "https://stat.go.jp/a",
        excerpt: "総人口は1億2269万人でした。",
        domain: "stat.go.jp",
        revisionTimestamp: "2026-11-10T00:00:00.000Z",
      },
      {
        title: "人口推計の報道（令和8年11月1日現在）",
        url: "https://news.example/b",
        excerpt: "日本の総人口は1億2269万人と報じられました。",
        domain: "news.example",
        revisionTimestamp: "2026-11-11T00:00:00.000Z",
      },
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1億2269万人");
    expect(result.asOf).toBe("2026-11-11");
  });
});

describe("official-support guard (F_GROUP_SOURCE_FIX_DESIGN §4)", () => {
  it("does not fire on a confirmed statistical value backed only by unofficial domains", () => {
    // The pre-guard gasoline fixture shape: two independent
    // general-tier domains confirm the value, none is official.
    const sources: RecoveryValueSourceInput[] = [
      source("enecho.example", "資源エネルギー庁が2026年11月16日に公表した調査では、レギュラーガソリンの全国平均価格は170.0円でした。"),
      source("news.example", "ガソリン価格の全国平均は、2026年11月16日時点で170.0円となっています。"),
    ];
    const result = tryRecoveryTemplateFallback({
      question: GASOLINE_QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.text).toBeUndefined();
  });

  it("does not count a title-only official occurrence as support", () => {
    const question = "日銀の政策金利は今いくつですか？いつ決まったものですか？";
    const sources: RecoveryValueSourceInput[] = [
      // The BOJ states the value in its title only; the body
      // occurrence comes from a general-tier domain. The group is
      // eligible overall, but no official BODY supports the value.
      source("boj.or.jp", "金融政策決定会合の結果を公表しました。", "政策金利は0.25%に決定"),
      source("news.example", "政策金利は0.25%です。2026年9月1日に公表されました。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
  });

  it("leaves non-statistical templated types outside the guard's scope", () => {
    // team_name is templated but not a statistical scalar type:
    // an unofficial-only confirmation still fires, exactly as
    // before the guard (the F-09 dated shape).
    const question = "プロ野球の日本シリーズで優勝した直近のチームはどこですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("a.example", "2026年11月1日、ソフトバンクホークスが日本シリーズで優勝し、日本一になりました。"),
      source("b.example", "ソフトバンクが2026年11月1日に4連勝で日本一を決めました。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.type).toBe("team_name");
    expect(result.fired).toBe(true);
  });

  it("blocks the round-6 F-03 fatal shape: a stale policy rate confirmed on an unofficial-only pool", () => {
    // Round 6 production: the live pool held no boj.or.jp at all
    // (a securities firm's explainer, a video site, a broker) and
    // the template stated the stale 0.25% as of 2026-09-01. The
    // vote still confirms it — the guard is what stops the
    // template from stating it.
    const question = "日銀の政策金利は今いくつですか？いつ決まったものですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("nomura.example", "日銀は2026年9月1日に公表した資料で、政策金利は0.25%としています。政策金利は0.25%です。"),
      source("matsui.example", "2026年9月1日公表の解説によると、政策金利は0.25%です。"),
      source("video.example", "政策金利は0.25%です（2026年9月1日公表）。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.text).toBeUndefined();
  });

  it("fires the F-03 value once the pool carries official support for it", () => {
    // The same question with the pool fixed the way §2 intends:
    // the BOJ itself plus one news domain state the current rate.
    const question = "日銀の政策金利は今いくつですか？いつ決まったものですか？";
    const sources: RecoveryValueSourceInput[] = [
      source("boj.or.jp", "日本銀行は2026年9月に政策金利を1.25%へ引き上げることを決定しました。政策金利は1.25%です。"),
      source("news.example", "2026年9月の決定で、政策金利は1.25%となりました。"),
      source("blog.example", "政策金利は0.25%でした。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1.25%");
  });

  it("blocks the round-6 F-15 fatal shape: a forecast growth rate confirmed on an unofficial-only pool", () => {
    // Round 6 production, mirrored from the measured record: the
    // template presented the annual growth FORECAST "1.0%" as the
    // quarterly GDP actual, confirmed by a research house
    // (dir.co.jp, general) and a major newspaper (nikkei.com,
    // major-news) — no esri.cao.go.jp anywhere in the pool.
    const question = "直近に公表された日本の実質GDP成長率（四半期）を教えてください。";
    const sources: RecoveryValueSourceInput[] = [
      source("dir.co.jp", "2026年11月12日に公表したレポートでは、25年度の実質成長率は1.0%としています。"),
      source("nikkei.com", "実質成長率は1.0%と予測しています（2026年11月12日公表）。"),
    ];
    const result = tryRecoveryTemplateFallback({ question, sources, mode: "enforce", nowMs: NOW });
    expect(result.type).toBe("rate_percent");
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("no-official-support");
    expect(result.text).toBeUndefined();
  });
});

describe("DR-P24 binding discipline (2026-12-01)", () => {
  it("counts indicator slots by conjunction segment", () => {
    expect(countRequestedIndicatorSlots("今月の有効求人倍率と完全失業率を教えて")).toBe(2);
    // DR-P74 (§93): a both-houses seat-count question asks for
    // two values, but 定数 appears once, after the conjunction,
    // so the segment count saw one slot and the single-value
    // vote fired for whichever house had backing.
    expect(countRequestedIndicatorSlots("衆議院と参議院の議員定数はそれぞれ何人ですか")).toBe(2);
    expect(countRequestedIndicatorSlots("最新の有効求人倍率を教えてください")).toBe(1);
    expect(countRequestedIndicatorSlots("東京都と大阪府の失業率を教えて")).toBe(1);
    expect(countRequestedIndicatorSlots("前月と今月の失業率を教えて")).toBe(1);
    expect(countRequestedIndicatorSlots("ガソリン価格と灯油価格を教えて")).toBe(2);
    expect(countRequestedIndicatorSlots("Vega X1の価格と発売日を教えてください")).toBe(1);
  });

  it("never fires on the production multi-indicator question, even with a confirmable value (measure 1)", () => {
    // Production f13acc6c: the template stated the unemployment
    // rate alone for a question that also asked the job-offer
    // ratio. This pool WOULD confirm 2.4% (two domains, official
    // support, stated dates) — the multi-indicator guard is the
    // only thing that stops it, which is the point of the pin.
    const sources: RecoveryValueSourceInput[] = [
      source("stat.go.jp", "令和8年10月の完全失業率は2.4%でした。"),
      source("news.example", "完全失業率は2.4%と公表されました（2026年10月31日）。"),
      source("mhlw.go.jp", "令和8年10月の有効求人倍率は1.19倍でした。", "一般職業紹介状況（令和8年10月分）について"),
    ];
    const result = tryRecoveryTemplateFallback({
      question: "今月の有効求人倍率と完全失業率を教えて",
      sources,
      mode: "enforce",
      nowMs: Date.parse("2026-12-01T00:00:00.000Z"),
    });
    expect(result.fired).toBe(false);
    expect(result.reason).toBe("multi-indicator-question");
    expect(result.text).toBeUndefined();
  });

  it("binds the opening sentence to the reference period when a confirming source states an edition (measure 2)", () => {
    const sources: RecoveryValueSourceInput[] = [
      source(
        "mhlw.go.jp",
        "厚生労働省が2026年11月29日に公表した一般職業紹介状況では、全国の有効求人倍率は1.19倍でした。",
        "一般職業紹介状況（令和8年10月分）について",
      ),
      source(
        "news.example",
        "2026年11月29日公表の統計では、有効求人倍率は1.19倍でした。",
        "有効求人倍率は1.19倍（令和8年10月分）",
      ),
    ];
    const result = tryRecoveryTemplateFallback({
      question: "最新の有効求人倍率を教えてください。いつの分ですか？",
      sources,
      mode: "enforce",
      nowMs: Date.parse("2026-12-01T00:00:00.000Z"),
    });
    expect(result.fired).toBe(true);
    expect(result.value).toBe("1.19倍");
    expect(result.periodLabel).toBe("令和8年10月分");
    expect(result.text).toContain("令和8年10月分の公表値では1.19倍です");
    expect(result.text).not.toContain("の公表情報では");
  });

  it("does not state a statistical value whose only dating is the pages' revision dates (measure 4)", () => {
    // The production winner's shape, reduced: the value is
    // confirmed by an official domain, but no statement of it
    // carries an edition or a date of its own — only the pages'
    // revision timestamps date it, and a page date is not the
    // statistic's period.
    const undated: RecoveryValueSourceInput[] = [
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
    ];
    const question = "最新の完全失業率を教えてください。いつの分ですか？";
    const blocked = tryRecoveryTemplateFallback({ question, sources: undated, mode: "enforce", nowMs: NOW });
    expect(blocked.voteStatus).toBe("confirmed");
    expect(blocked.fired).toBe(false);
    expect(blocked.reason).toBe("value-period-unidentified");
    expect(blocked.text).toBeUndefined();

    // The same pool with the value's own statement carrying its
    // date fires as before: the anchor is the value's, not a page's.
    const dated: RecoveryValueSourceInput[] = [
      source("stat.go.jp", "2026年10月31日に公表された労働力調査では、完全失業率は2.4%でした。"),
      source("news.example", "完全失業率は2.4%でした（2026年10月31日公表）。"),
    ];
    const fired = tryRecoveryTemplateFallback({ question, sources: dated, mode: "enforce", nowMs: NOW });
    expect(fired.fired).toBe(true);
    expect(fired.value).toBe("2.4%");
  });
});

describe("fact-ledger L2 arbitration", () => {
  const GDP_QUESTION = "2026年7〜9月期の実質GDP（1次速報）の前期比は何%ですか";
  const esriSource = (): RecoveryValueSourceInput => ({
    title: "四半期別GDP速報（2026年7〜9月期・1次速報）",
    url: "https://www.esri.cao.go.jp/jp/sna/data/gaiyou/gaiyou_top.html",
    domain: "esri.cao.go.jp",
    authorityTier: "official",
    excerpt:
      "実質GDPは前期比▲0.0%、年率▲0.1%となった。民間在庫変動の寄与度は0.3%ポイントとなった。",
  });

  it("F-15 replay: the official headline settles the pool; the forecast is distinguished, not stated", () => {
    const sources: RecoveryValueSourceInput[] = [
      esriSource(),
      {
        title: "GDP速報、市場予想はプラス成長",
        url: "https://www.nikkei.com/article/example",
        domain: "nikkei.com",
        authorityTier: "major-news",
        excerpt:
          "11月16日公表予定の7〜9月期の実質GDP（1次速報）は前期比+0.3%となる見込みです。",
      },
    ];
    const result = tryRecoveryTemplateFallback({
      question: GDP_QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    // L2's pass condition: the release's headline value is
    // presented (the annualized figure rides in the same stated
    // sentence), and the forecast +0.3% is not the stated value —
    // it is carried as a contested value instead.
    expect(result.fired).toBe(true);
    expect(result.resolution).toBe("official-headline");
    expect(result.value).toBe("-0.0%");
    expect(result.text).toContain("-0.0%");
    expect(result.text).not.toContain("+0.3%");
    expect(result.contestedValues).toContain("0.3%");
    expect(result.factLedger?.byStatus.forecast).toBeGreaterThan(0);
  });

  it("a component occurrence in an official document no longer backs a confirmed winner", () => {
    // Two outlets state +0.3% as the figure (the vote confirms
    // it); the official release states +0.3% only as a component
    // and ▲0.0% as its headline. The old guard counted the
    // official component as backing; the L2 guard requires an
    // official HEADLINE fact for the winner's group. Licence
    // rescue (2027-01-02) then presents the official headline
    // itself — never the component-backed winner.
    const sources: RecoveryValueSourceInput[] = [
      esriSource(),
      source("news-a.example", "実質GDPは前期比+0.3%となった。"),
      source("news-b.example", "実質GDPの前期比は+0.3%でした。"),
    ];
    const result = tryRecoveryTemplateFallback({
      question: GDP_QUESTION,
      sources,
      mode: "enforce",
      nowMs: NOW,
    });
    expect(result.voteStatus).toBe("confirmed");
    expect(result.fired).toBe(true);
    expect(result.value).toBe("-0.0%");
    expect(result.resolution).toBe("official-headline");
    expect(result.winnerOfficialAlignment).toBe("licence-differs-from-winner");
    expect(result.text?.split("\n")[0]).not.toContain("0.3%");
  });
});

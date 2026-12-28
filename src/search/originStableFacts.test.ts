import { describe, expect, it } from "vitest";
import {
  ORIGIN_STABLE_FACTS,
  buildOriginStableFactAnswer,
  matchOriginStableFactQuestion,
  originStableFactShadowRecord,
  resolveOriginStableFactAnswer,
  resolveOriginStableFactTableMode,
  verifyOriginStableFactAnswer,
} from "./originStableFacts";

// 2026-11-29 09:00 JST — both entries current.
const NOW = Date.UTC(2026, 10, 29, 0, 0, 0);
// 2027-01-26 09:00 JST — past the successor BOJ entry's review deadline.
const AFTER_BOJ_REVIEW = Date.UTC(2027, 0, 26, 0, 0, 0);
// 2026-12-21 09:00 JST — successor BOJ rate applies from today.
const BOJ_SUCCESSOR_DAY = Date.UTC(2026, 11, 21, 0, 0, 0);
// 2027-04-01 09:00 JST — past the tax entry's review deadline.
const AFTER_TAX_REVIEW = Date.UTC(2027, 3, 1, 0, 0, 0);
// 2019-09-30 09:00 JST — before the current tax rates applied.
const BEFORE_TAX_EFFECTIVE = Date.UTC(2019, 8, 30, 0, 0, 0);

describe("stable fact catalog invariants", () => {
  it("keeps periods per id non-overlapping (successors share the id)", () => {
    for (const fact of ORIGIN_STABLE_FACTS) {
      const sameId = ORIGIN_STABLE_FACTS.filter((other) => other.id === fact.id && other !== fact);
      for (const other of sameId) {
        const overlap = fact.effectiveFrom < (other.effectiveUntil ?? "9999-12-31")
          && other.effectiveFrom < (fact.effectiveUntil ?? "9999-12-31");
        expect(overlap).toBe(false);
      }
    }
  });

  it("reviews after confirmation, on official domains only", () => {
    for (const fact of ORIGIN_STABLE_FACTS) {
      expect(fact.reviewAfter > fact.confirmedAt.slice(0, 10)).toBe(true);
      const host = new URL(fact.sourceUrl).hostname;
      expect(["nta.go.jp", "www.nta.go.jp", "boj.or.jp", "www.boj.or.jp", "www.tokyo-skytree.jp"]).toContain(host);
      if (fact.effectiveUntil !== null) {
        // A successor must start the day this entry ends.
        expect(ORIGIN_STABLE_FACTS.some(
          (other) => other.id === fact.id && other.effectiveFrom === fact.effectiveUntil,
        )).toBe(true);
      }
    }
  });

  it("carries the first-hand values confirmed on 2026-11-29", () => {
    const tax = ORIGIN_STABLE_FACTS.find((fact) => fact.id === "consumption-tax-rate")!;
    expect(tax.valueText).toContain("10%");
    expect(tax.valueText).toContain("8%");
    expect(tax.effectiveFrom).toBe("2019-10-01");
    const bojEntries = ORIGIN_STABLE_FACTS.filter((fact) => fact.id === "boj-policy-rate");
    expect(bojEntries).toHaveLength(2);
    expect(bojEntries[0].valueText).toContain("1.25%");
    expect(bojEntries[0].effectiveFrom).toBe("2026-09-24");
    expect(bojEntries[0].effectiveUntil).toBe("2026-12-21");
    // Decided 2026-12-18, applicable 2026-12-21; next MPM is
    // 2027-01-21/22, so the deadline is its final day + 3.
    expect(bojEntries[1].valueText).toContain("1.5%");
    expect(bojEntries[1].effectiveFrom).toBe("2026-12-21");
    expect(bojEntries[1].reviewAfter).toBe("2027-01-25");
  });
});

describe("stable fact table mode", () => {
  it("defaults to on and only honors the exact off / shadow values", () => {
    expect(resolveOriginStableFactTableMode(undefined)).toBe("on");
    expect(resolveOriginStableFactTableMode({})).toBe("on");
    expect(resolveOriginStableFactTableMode({ ORIGIN_STABLE_FACT_TABLE_MODE: "off" })).toBe("off");
    expect(resolveOriginStableFactTableMode({ ORIGIN_STABLE_FACT_TABLE_MODE: "shadow" })).toBe("shadow");
    expect(resolveOriginStableFactTableMode({ ORIGIN_STABLE_FACT_TABLE_MODE: "on" })).toBe("on");
    expect(resolveOriginStableFactTableMode({ ORIGIN_STABLE_FACT_TABLE_MODE: "ON" })).toBe("on");
  });
});

describe("alias dictionary matching (the questions production refused)", () => {
  it("matches the consumption tax questions", () => {
    for (const question of [
      "日本の消費税率は？",
      "消費税率を教えてください",
      "現在の消費税率は？",
      "最新の消費税率は？",
      "消費税の軽減税率は何%ですか",
    ]) {
      expect(matchOriginStableFactQuestion(question)?.fact.id, question).toBe("consumption-tax-rate");
    }
  });

  it("matches the BOJ policy rate questions", () => {
    for (const question of [
      "日銀の政策金利は何%ですか",
      "日銀の政策金利を教えてください",
      "政策金利は？",
      "現在の政策金利を教えて",
    ]) {
      expect(matchOriginStableFactQuestion(question)?.fact.id, question).toBe("boj-policy-rate");
    }
  });

  it("does not match history, outlook, comparison, or other subjects", () => {
    for (const question of [
      "消費税率の歴史は？",
      "消費税が導入された当初の税率は？",
      "消費税率が今後上がりますか？",
      "標準税率と軽減税率の差は？",
      "なぜ消費税率が引き上げられたのですか？",
      "所得税率は？",
      "アメリカの政策金利は？",
      "消費税とは何ですか？",
      "200万円の消費税10%込みの金額は？",
    ]) {
      expect(matchOriginStableFactQuestion(question), question).toBeNull();
    }
  });
});

describe("resolution and the template", () => {
  it("serves the tax template while the entry is current", () => {
    const resolution = resolveOriginStableFactAnswer("日本の消費税率は？", NOW);
    expect(resolution.status).toBe("hit");
    if (resolution.status !== "hit") return;
    expect(resolution.answer).toContain("**10%");
    expect(resolution.answer).toContain("8%");
    expect(resolution.answer).toContain("国税庁");
    expect(resolution.answer).toContain("https://www.nta.go.jp/");
    expect(resolution.answer).toContain("ORIGIN確認日：2026年11月29日");
  });

  it("serves the BOJ template while the entry is current", () => {
    const resolution = resolveOriginStableFactAnswer("日銀の政策金利は何%ですか", NOW);
    expect(resolution.status).toBe("hit");
    if (resolution.status !== "hit") return;
    expect(resolution.answer).toContain("**1.25%程度**");
    expect(resolution.answer).toContain("日本銀行");
    expect(resolution.answer).toContain("2026年10月30日");
  });

  it("serves the successor BOJ rate from its effective date", () => {
    const resolution = resolveOriginStableFactAnswer("日銀の政策金利は何%ですか", BOJ_SUCCESSOR_DAY);
    expect(resolution.status).toBe("hit");
    if (resolution.status !== "hit") return;
    expect(resolution.answer).toContain("**1.5%程度**");
    expect(resolution.answer).toContain("2026年12月21日");
  });

  it("expires instead of serving a stale value", () => {
    const boj = resolveOriginStableFactAnswer("日銀の政策金利は？", AFTER_BOJ_REVIEW);
    expect(boj).toMatchObject({ status: "expired", reason: "review-past" });
    const tax = resolveOriginStableFactAnswer("消費税率は？", AFTER_TAX_REVIEW);
    expect(tax).toMatchObject({ status: "expired", reason: "review-past" });
    const before = resolveOriginStableFactAnswer("消費税率は？", BEFORE_TAX_EFFECTIVE);
    expect(before).toMatchObject({ status: "expired", reason: "before-effective" });
  });

  it("builds the same answer the resolver serves", () => {
    const fact = ORIGIN_STABLE_FACTS.find((entry) => entry.id === "boj-policy-rate")!;
    const resolution = resolveOriginStableFactAnswer("政策金利は？", NOW);
    expect(resolution.status === "hit" && resolution.answer).toBe(buildOriginStableFactAnswer(fact));
  });
});

describe("tokyo skytree height (Preview decisive question, 2026-12-20)", () => {
  it("matches bare height asks and serves 634m with the official source", () => {
    for (const question of ["東京スカイツリーの高さは？", "スカイツリーの高さは何メートルですか", "東京スカイツリーの高さを教えてください", "東京スカイツリーの高さは？出典も教えて", "スカイツリーの高さを出典付きで教えてください"]) {
      expect(matchOriginStableFactQuestion(question)?.fact.id, question).toBe("tokyo-skytree-height");
    }
    const resolution = resolveOriginStableFactAnswer("東京スカイツリーの高さは？", Date.UTC(2026, 11, 20, 5, 0, 0));
    expect(resolution.status).toBe("hit");
    if (resolution.status !== "hit") return;
    expect(resolution.answer).toContain("**634m**");
    expect(resolution.answer).toContain("https://www.tokyo-skytree.jp/about/outline/");
  });

  it("does not match deck height, comparisons, or history", () => {
    for (const question of ["東京スカイツリーの展望台の高さは？", "東京スカイツリーと東京タワーの高さの差は？", "東京スカイツリーの高さの歴史は？"]) {
      expect(matchOriginStableFactQuestion(question), question).toBeNull();
    }
  });
});

describe("shadow record (the rollout's observation)", () => {
  it("records would-hit for both refused questions at the current date", () => {
    expect(originStableFactShadowRecord("日本の消費税率は？", NOW))
      .toEqual({ rule: "stable-fact-table", factId: "consumption-tax-rate", outcome: "would-hit" });
    expect(originStableFactShadowRecord("日銀の政策金利は何%ですか", NOW))
      .toEqual({ rule: "stable-fact-table", factId: "boj-policy-rate", outcome: "would-hit" });
  });

  it("records expiry with its reason, and nothing for other questions", () => {
    expect(originStableFactShadowRecord("日銀の政策金利は？", AFTER_BOJ_REVIEW))
      .toEqual({ rule: "stable-fact-table", factId: "boj-policy-rate", outcome: "expired", reason: "review-past" });
    expect(originStableFactShadowRecord("今日の天気は？", NOW)).toBeNull();
  });
});

describe("verification reverts altered numbers to the template", () => {
  it("replaces a tampered answer for a table question", () => {
    const tampered = "日本の消費税率は **15%** です。";
    expect(verifyOriginStableFactAnswer("日本の消費税率は？", tampered, NOW))
      .toBe(buildOriginStableFactAnswer(ORIGIN_STABLE_FACTS[0]));
  });

  it("passes the template itself and non-table answers through", () => {
    const template = buildOriginStableFactAnswer(ORIGIN_STABLE_FACTS[0]);
    expect(verifyOriginStableFactAnswer("日本の消費税率は？", template, NOW)).toBe(template);
    expect(verifyOriginStableFactAnswer("今日は何曜日？", "土曜日です。", NOW)).toBe("土曜日です。");
    // An expired entry no longer overrides anything.
    expect(verifyOriginStableFactAnswer("日銀の政策金利は？", "調査結果の回答", AFTER_BOJ_REVIEW))
      .toBe("調査結果の回答");
  });
});

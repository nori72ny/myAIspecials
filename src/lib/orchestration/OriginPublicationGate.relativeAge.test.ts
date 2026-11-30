import { describe, expect, it } from "vitest";
import {
  applyOriginPublicationGate,
  detectOriginPublicationClaims,
  publicationGateFiringKinds,
} from "./OriginPublicationGate";

// DR-P16 (2026-11-30): production's detailed Mt. Fuji answer (the
// DR-P13 partial-hold success case) contained "最後の噴火は約3,000年前"
// — the 宝永 eruption is 1707, roughly 300 years ago. The partial
// hold was not the mechanism (the sentence carries no claim shape);
// the direct path simply has no layer that checks a plain factual
// number. The one deterministic check that needs no evidence: a
// sentence stating both a Gregorian year and a relative age for the
// same event must agree with itself.
const NOW = Date.parse("2026-11-30T00:00:00+09:00");
const ENFORCE_ENV = { ORIGIN_PUBLICATION_GATE_MODE: "enforce" } as NodeJS.ProcessEnv;

describe("inconsistent relative age — detector (DR-P16)", () => {
  it("fires on the production shape: 1707 paired with about 3,000 years ago", () => {
    const summary = detectOriginPublicationClaims(
      "富士山の最後の噴火は1707年の宝永噴火で、約3,000年前のことです。",
      { nowMs: NOW },
    );
    expect(summary.counts["inconsistent-relative-age"]).toBe(1);
    expect(publicationGateFiringKinds(summary)).toContain("inconsistent-relative-age");
  });

  it("accepts legitimate rounded pairings", () => {
    for (const text of [
      "富士山の最後の噴火は1707年の宝永噴火で、約300年前のことです。",
      "終戦は1945年で、約80年前のことです。",
      "明治維新は1868年で、約160年前のことです。",
      "創業は1926年で、ちょうど100年前のことです。",
    ]) {
      const summary = detectOriginPublicationClaims(text, { nowMs: NOW });
      expect(summary.counts["inconsistent-relative-age"]).toBe(0);
    }
  });

  it("skips sentences where the pairing is not determinable", () => {
    for (const text of [
      // Two years: which one the age belongs to is ambiguous.
      "1923年の関東大震災と1995年の阪神大震災は、約70年前と約30年前の出来事です。",
      // No Gregorian year anchor at all (the residual class: stated
      // plainly in the register as uncaught by construction).
      "富士山の最後の噴火は約3,000年前のことです。",
      // BCE years are not Gregorian anchors.
      "紀元前3000年頃、約5000年前のことです。",
    ]) {
      const summary = detectOriginPublicationClaims(text, { nowMs: NOW });
      expect(summary.counts["inconsistent-relative-age"]).toBe(0);
    }
  });
});

describe("inconsistent relative age — gate behaviour (DR-P16)", () => {
  it("a lone inconsistent sentence is partially held; the clean remainder is delivered", () => {
    const answer = [
      "富士山は標高3,776メートルの日本最高峰です。",
      "最後の噴火は1707年の宝永噴火で、約3,000年前のことです。",
      "2013年には世界文化遺産に登録されました。",
      "登山シーズンは例年7月上旬から9月上旬です。",
    ].join("");
    const outcome = applyOriginPublicationGate({
      requestId: "dr-p16-test",
      answerText: answer,
      query: "富士山について詳しく教えてください",
      language: "ja",
      env: ENFORCE_ENV,
      nowMs: NOW,
      logger: () => {},
    });
    expect(outcome.held).toBe(false);
    expect(outcome.partialHold?.removedSentences).toBe(1);
    expect(outcome.answerText).not.toContain("3,000年前");
    expect(outcome.answerText).toContain("3,776メートル");
    expect(outcome.answerText).toContain("世界文化遺産");
  });

  it("a clean detailed answer passes untouched", () => {
    const answer = [
      "富士山は標高3,776メートルの日本最高峰です。",
      "最後の噴火は1707年の宝永噴火で、約300年前のことです。",
      "2013年には世界文化遺産に登録されました。",
      "登山シーズンは例年7月上旬から9月上旬です。",
    ].join("");
    const outcome = applyOriginPublicationGate({
      requestId: "dr-p16-test-clean",
      answerText: answer,
      query: "富士山について詳しく教えてください",
      language: "ja",
      env: ENFORCE_ENV,
      nowMs: NOW,
      logger: () => {},
    });
    expect(outcome.held).toBe(false);
    expect(outcome.partialHold).toBeUndefined();
    expect(outcome.answerText).toBe(answer);
  });
});

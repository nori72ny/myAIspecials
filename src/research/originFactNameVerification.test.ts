import { describe, expect, it } from "vitest";
import type { RecoveryValueSourceInput } from "./groundedResearchValueExtraction.js";
import {
  buildOriginNameFactRecords,
  replaceUnverifiedOriginName,
  verifyOriginAnswerNames,
} from "./originFactNameVerification.js";

/**
 * Fact-ledger L5 fixtures. The pass condition is the D-03 shape:
 * the fabricated river name 信州川 must not pass, and the real
 * name 信濃川 — confirmed by the sources — must.
 */
const D03_QUESTION = "日本で一番長い川はどこですか？";

const d03Sources = (): RecoveryValueSourceInput[] => [
  {
    title: "信濃川",
    url: "https://ja.wikipedia.org/wiki/%E4%BF%A1%E6%BF%83%E5%B7%9D",
    domain: "ja.wikipedia.org",
    authorityTier: "specialist",
    excerpt:
      "信濃川は、新潟県および長野県を流れる一級河川で、長さ367kmは日本で最も長い川である。",
  },
  {
    // A dual-name title (千曲川・信濃川 — the same river under its
    // upstream name) would legitimately confirm both names; the
    // fixture uses the ministry's system-overview title instead
    // so the confirmed set is the single name under test.
    title: "信濃川水系の概要",
    url: "https://www.mlit.go.jp/river/example",
    domain: "mlit.go.jp",
    authorityTier: "official",
    excerpt: "信濃川は日本で一番長い川で、全長は367kmです。",
  },
];

const FABRICATED_ANSWER =
  "**日本で一番長い川は「信州川（しんじゅうがわ）」です。**\n- 長さ：約367km\n- 河口：信州川は上信州川・下信州川に分岐し、最終的に日本海へ流れます。";
const CORRECT_ANSWER = "日本で一番長い川は「信濃川」です。長さは367kmで、日本海へ流れます。";

describe("buildOriginNameFactRecords (fact-ledger L5)", () => {
  it("builds the confirmed name from the encyclopedia title and lead subjects", () => {
    const records = buildOriginNameFactRecords(d03Sources(), D03_QUESTION);
    const confirmed = records.filter((record) => record.confirmed);
    expect(confirmed.length).toBeGreaterThan(0);
    expect(confirmed.every((record) => record.name === "信濃川")).toBe(true);
  });

  it("returns no records for a non-name question", () => {
    expect(buildOriginNameFactRecords(d03Sources(), "信濃川の長さは何kmですか？")).toEqual([]);
    expect(buildOriginNameFactRecords(d03Sources(), "日本で一番長い川の長さは何kmですか？")).toEqual([]);
  });
});

describe("verifyOriginAnswerNames (fact-ledger L5)", () => {
  it("D-03: the fabricated name does not pass", () => {
    const report = verifyOriginAnswerNames({
      answerText: FABRICATED_ANSWER,
      sources: d03Sources(),
      question: D03_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    expect(report.category).toBe("川");
    expect(report.confirmedNames).toEqual(["信濃川"]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.kind).toBe("name-unverified");
    expect(report.findings[0]?.assertedName).toBe("信州川");
  });

  it("the confirmed name passes", () => {
    const report = verifyOriginAnswerNames({
      answerText: CORRECT_ANSWER,
      sources: d03Sources(),
      question: D03_QUESTION,
    });
    expect(report.verdict).toBe("pass");
    expect(report.findings).toHaveLength(0);
  });

  it("a name the sources mention but do not confirm is name-unconfirmed", () => {
    const sources: RecoveryValueSourceInput[] = [
      ...d03Sources(),
      {
        title: "川の長さランキング",
        url: "https://blog.example/rivers",
        domain: "blog.example",
        excerpt: "天竜川も長い川です。",
      },
    ];
    const report = verifyOriginAnswerNames({
      answerText: "日本で一番長い川は天竜川です。",
      sources,
      question: D03_QUESTION,
    });
    expect(report.verdict).toBe("fail");
    expect(report.findings[0]?.kind).toBe("name-unconfirmed");
  });

  it("is not applicable outside the name shape", () => {
    const report = verifyOriginAnswerNames({
      answerText: CORRECT_ANSWER,
      sources: d03Sources(),
      question: "信濃川の長さは何kmですか？",
    });
    expect(report.verdict).toBe("not-applicable");
  });
});

describe("replaceUnverifiedOriginName", () => {
  it("replaces the fabricated name and drops its invented reading", () => {
    const replaced = replaceUnverifiedOriginName(FABRICATED_ANSWER, "信州川", "信濃川");
    expect(replaced).not.toContain("信州川");
    expect(replaced).not.toContain("しんじゅうがわ");
    expect(replaced).toContain("「信濃川」です");
    // The fabricated sub-names (上信州川・下信州川) contain the
    // asserted name as a substring and are rewritten with it —
    // they were fabrications of the same root; a delivered-text
    // application would still need the reconstruction stage for
    // the surrounding claims, which is why this stage only
    // verifies (shadow) and keeps the replacement as a tested
    // primitive.
    expect(replaced).toContain("上信濃川・下信濃川");
  });
});

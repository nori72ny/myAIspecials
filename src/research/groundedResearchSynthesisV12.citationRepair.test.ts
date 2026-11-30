import { describe, expect, it } from "vitest";
import {
  adoptGroundedResearchSynthesis,
  repairBareCitationMarkers,
  validateGroundedResearchSynthesis,
} from "./groundedResearchSynthesisV12";

// DR-P08 citation stage (2026-11-30): production discarded a fully
// supported answer as INSUFFICIENT_SOURCE_COVERAGE because the model
// wrote bare "[S1]" markers instead of full "[S1](URL)" tokens
// (0 of 11 units cited; every numeric token "unsupported" against
// the empty cited-evidence union). The adoption gate now completes
// the FORM deterministically; the validator itself is unchanged and
// every fact still passes the same gates.
const URL1 = "https://ja.wikipedia.org/wiki/夏目漱石";
const source = {
  title: "夏目漱石",
  url: URL1,
  excerpt: [
    "夏目漱石（1867年2月9日 - 1916年12月9日）は、日本の小説家・英文学者である。",
    "帝国大学英文科を卒業後、愛媛県や熊本県で英語教師を務めた。",
    "1900年にイギリスへ留学し、1903年に帰国した。",
    "1905年に『吾輩は猫である』を発表した。",
    "1907年に朝日新聞社に入社し、専属作家となった。",
  ].join(""),
  retrievedAt: "2026-11-30T03:00:00.000Z",
  freshness: "recent",
  evidenceLevel: "page-verified",
} as const;

const supportedSentences = [
  "夏目漱石（1867年2月9日 - 1916年12月9日）は、日本の小説家・英文学者です。",
  "帝国大学英文科を卒業後、愛媛県や熊本県で英語教師を務めました。",
  "1900年にイギリスへ留学し、1903年に帰国しました。",
  "1905年に『吾輩は猫である』を発表しました。",
  "1907年に朝日新聞社に入社し、専属作家となりました。",
];

describe("repairBareCitationMarkers", () => {
  it("completes bare markers with the named source's own URL", () => {
    const repair = repairBareCitationMarkers("留学した。[S1]", [source]);
    expect(repair.markersRepaired).toBe(1);
    expect(repair.text).toBe(`留学した。[S1](${URL1})`);
  });

  it("closes up a spaced token whose URL already matches its source", () => {
    const repair = repairBareCitationMarkers(`留学した。[S1] (${URL1})`, [source]);
    expect(repair.markersRepaired).toBe(1);
    expect(repair.text).toBe(`留学した。[S1](${URL1})`);
  });

  it("leaves unknown ids, mismatched URLs and fenced code untouched", () => {
    const text = [
      "不明な出典。[S9]",
      "違うURL。[S1] (https://example.com/other)",
      "```",
      "例: [S1]",
      "```",
    ].join("\n");
    const repair = repairBareCitationMarkers(text, [source]);
    expect(repair.markersRepaired).toBe(0);
    expect(repair.text).toBe(text);
  });

  it("does not touch already-complete tokens", () => {
    const text = `留学した。[S1](${URL1})`;
    const repair = repairBareCitationMarkers(text, [source]);
    expect(repair.markersRepaired).toBe(0);
    expect(repair.text).toBe(text);
  });
});

describe("adoption with citation-form repair (DR-P08)", () => {
  it("a bare-marker draft that validate() alone rejects is adopted after form repair", () => {
    const bareDraft = supportedSentences.map((line) => `${line}[S1]`).join("\n");
    // The unchanged validator still rejects the bare form outright.
    const raw = validateGroundedResearchSynthesis(bareDraft, [source]);
    expect(raw.ok).toBe(false);
    if (raw.ok === false) expect(raw.code).toBe("INSUFFICIENT_SOURCE_COVERAGE");

    const adoption = adoptGroundedResearchSynthesis(bareDraft, [source]);
    expect(adoption.adopted).toBe(true);
    if (adoption.adopted) {
      expect(adoption.citationMarkersRepaired).toBe(5);
      expect(adoption.salvaged).toBe(false);
      expect(adoption.text).toContain(`[S1](${URL1})`);
      expect(adoption.text).not.toContain("[S1]\n");
    }
  });

  it("the repair never invents support: a fabricated year is still removed by salvage", () => {
    const draft = [
      ...supportedSentences.slice(0, 3).map((line) => `${line}[S1]`),
      "1899年にフランスへ留学しました。[S1]",
      ...supportedSentences.slice(3).map((line) => `${line}[S1]`),
    ].join("\n");
    const adoption = adoptGroundedResearchSynthesis(draft, [source]);
    expect(adoption.adopted).toBe(true);
    if (adoption.adopted) {
      expect(adoption.text).not.toContain("1899");
      expect(adoption.salvaged).toBe(true);
    }
  });

  it("a draft citing an unknown source id is still discarded", () => {
    const draft = supportedSentences.map((line) => `${line}[S9]`).join("\n");
    const adoption = adoptGroundedResearchSynthesis(draft, [source]);
    expect(adoption.adopted).toBe(false);
  });
});

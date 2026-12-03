import { describe, expect, it } from "vitest";
import { computeOriginExcerptLandingReason } from "./originChatRouter";

// DR-P38 (§50 proposal 2) unit tests: the excerpt-landing reason
// codes. Only codes with a deterministic signal in scope are
// emitted; UNIT_MISSING / SOURCE_ATTRIBUTION_ERROR /
// QUESTION_DRIFT are defined by the adjudication but not emitted in
// v1 and have no test here.
const RICH_EXCERPT =
  "2026年10月の完全失業率は2.4%でした。前月と比べて0.1ポイント低下し、総務省統計局が11月28日に公表した労働力調査の結果によるものです。";

describe("computeOriginExcerptLandingReason (DR-P38, §50)", () => {
  it("ANSWER_MISSING when no sources were kept", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "2026年10月の完全失業率は？",
        sourceCount: 0,
        evidenceCount: 0,
        conflictCount: 0,
        excerpts: [],
        landingOutcome: "ABSTAIN",
      }),
    ).toBe("ANSWER_MISSING");
  });

  it("ANSWER_MISSING when the landing abstained even with sources", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "2026年10月の完全失業率は？",
        sourceCount: 2,
        evidenceCount: 2,
        conflictCount: 0,
        excerpts: [RICH_EXCERPT, RICH_EXCERPT],
        landingOutcome: "ABSTAIN",
      }),
    ).toBe("ANSWER_MISSING");
  });

  it("CITATION_MISSING when sources exist but the answer carries no evidence list", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "2026年10月の完全失業率は？",
        sourceCount: 2,
        evidenceCount: 0,
        conflictCount: 0,
        excerpts: [RICH_EXCERPT, RICH_EXCERPT],
        landingOutcome: "PARTIAL",
      }),
    ).toBe("CITATION_MISSING");
  });

  it("CONFLICT_UNRESOLVED when the grounding recorded a conflict", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "直近の実質GDP成長率は？",
        sourceCount: 3,
        evidenceCount: 3,
        conflictCount: 1,
        excerpts: [RICH_EXCERPT, RICH_EXCERPT, RICH_EXCERPT],
        landingOutcome: "PARTIAL",
      }),
    ).toBe("CONFLICT_UNRESOLVED");
  });

  it("PERIOD_MISMATCH when the question's period appears in no kept excerpt", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "2026年10月の完全失業率を教えてください",
        sourceCount: 1,
        evidenceCount: 1,
        conflictCount: 0,
        excerpts: ["2026年9月の完全失業率は2.5%でした。総務省統計局が公表した労働力調査の結果によるものです。"],
        landingOutcome: "PARTIAL",
      }),
    ).toBe("PERIOD_MISMATCH");
  });

  it("does not report PERIOD_MISMATCH when an excerpt states the question's period", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "2026年10月の完全失業率を教えてください",
        sourceCount: 1,
        evidenceCount: 1,
        conflictCount: 0,
        excerpts: [RICH_EXCERPT],
        landingOutcome: "PARTIAL",
      }),
    ).toBe("EXCERPT_ONLY");
  });

  it("CONTEXT_MISSING when the kept excerpts are too thin to carry an answer", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "日経平均株価を教えてください",
        sourceCount: 1,
        evidenceCount: 1,
        conflictCount: 0,
        excerpts: ["日経平均株価について。"],
        landingOutcome: "PARTIAL",
      }),
    ).toBe("CONTEXT_MISSING");
  });

  it("EXCERPT_ONLY by default when the synthesis simply was not adopted", () => {
    expect(
      computeOriginExcerptLandingReason({
        question: "日経平均株価を教えてください",
        sourceCount: 2,
        evidenceCount: 2,
        conflictCount: 0,
        excerpts: [RICH_EXCERPT, RICH_EXCERPT],
        landingOutcome: "PARTIAL",
      }),
    ).toBe("EXCERPT_ONLY");
  });
});

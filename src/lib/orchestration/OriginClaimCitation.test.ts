import { describe, expect, it } from "vitest";
import { extractExplicitOriginClaimCitations, removeDanglingOriginCitationFragments } from "./OriginClaimCitation";

describe("extractExplicitOriginClaimCitations", () => {
  it("links only an explicitly marked statement to its public HTTPS source", () => {
    expect(extractExplicitOriginClaimCitations(
      "公式資料では無料枠があります。〔出典: [料金資料](https://docs.example.com/pricing)〕",
    )).toEqual([{
      label: "料金資料",
      sourceUrl: "https://docs.example.com/pricing",
      claim: "公式資料では無料枠があります。",
      claimBinding: "explicit-inline-citation",
      evidenceLevel: "provided",
      checks: {
        safeUrl: "passed",
        content: "not-run",
        freshness: "not-run",
        claimSupport: "not-run",
      },
    }]);
  });

  it("supports Japanese full-width and English citation markers", () => {
    const result = extractExplicitOriginClaimCitations([
      "日本語の主張です。〔出典： [日本語資料](https://ja.example.com/source)〕",
      "This is an English claim. 〔Source: [English source](https://en.example.com/source)〕",
    ].join("\n"));

    expect(result.map((item) => item.claim)).toEqual([
      "日本語の主張です。",
      "This is an English claim.",
    ]);
  });

  it("removes a Markdown list prefix without rewriting the claim meaning", () => {
    expect(extractExplicitOriginClaimCitations(
      "- 対象機能は準備中です。〔出典: [仕様](https://docs.example.com/status)〕",
    )[0]?.claim).toBe("対象機能は準備中です。");
  });

  it.each([
    "〔出典: [資料](https://docs.example.com/source)〕",
    "主張です。 [資料](https://docs.example.com/source)",
    "主張です。〔出典: [資料](https://docs.example.com/source)〕 追加文",
    "主張です。〔出典: [資料](https://127.0.0.1/source)〕",
    "主張です。〔出典: [資料](https://docs.example.com/source?api_key=synthetic)〕",
    "Authorization: Bearer synthetic_claim_secret_123456〔出典: [資料](https://docs.example.com/source)〕",
  ])("does not infer a claim from invalid or non-explicit text: %s", (content) => {
    expect(extractExplicitOriginClaimCitations(content)).toEqual([]);
  });

  it("keeps separate claims for the same source and removes exact duplicates", () => {
    const first = "主張Aです。〔出典: [資料](https://docs.example.com/source)〕";
    const second = "主張Bです。〔出典: [資料](https://docs.example.com/source)〕";
    const result = extractExplicitOriginClaimCitations([first, first, second].join("\n"));

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.claim)).toEqual(["主張Aです。", "主張Bです。"]);
  });

  it("caps explicit mappings without scanning an unbounded result set", () => {
    const content = Array.from(
      { length: 20 },
      (_, index) => `主張${index}です。〔出典: [資料${index}](https://docs.example.com/${index})〕`,
    ).join("\n");

    expect(extractExplicitOriginClaimCitations(content)).toHaveLength(10);
  });
});

describe("removeDanglingOriginCitationFragments (DR-P31)", () => {
  it("removes the production F5 shape: an unclosed citation opening at the end of the answer", () => {
    const result = removeDanglingOriginCitationFragments("明治維新は **1868年** に起きました。〔出典: ");
    expect(result.text).toBe("明治維新は **1868年** に起きました。");
    expect(result.removedCount).toBe(1);
  });

  it("removes an empty citation bracket (the unverified-URL strip's residue)", () => {
    const result = removeDanglingOriginCitationFragments("明治維新は1868年に起きました。〔出典: 〕");
    expect(result.text).toBe("明治維新は1868年に起きました。");
    expect(result.removedCount).toBe(1);
  });

  it("removes an unclosed opening mid-answer and keeps the following lines", () => {
    const result = removeDanglingOriginCitationFragments(
      "一行目です。〔出典: [資料\n二行目です。",
    );
    expect(result.text).toBe("一行目です。\n二行目です。");
    expect(result.removedCount).toBe(1);
  });

  it("never touches a complete citation", () => {
    const complete = "公式資料では無料枠があります。〔出典: [料金資料](https://docs.example.com/pricing)〕";
    const result = removeDanglingOriginCitationFragments(complete);
    expect(result.text).toBe(complete);
    expect(result.removedCount).toBe(0);
  });

  it("leaves citation-like text inside a complete fenced code block alone", () => {
    const fenced = "例:\n```\nconst s = \"〔出典: \";\n```\n以上です。";
    const result = removeDanglingOriginCitationFragments(fenced);
    expect(result.text).toBe(fenced);
    expect(result.removedCount).toBe(0);
  });

  it("returns plain text unchanged", () => {
    const plain = "出典のない通常の回答です。";
    expect(removeDanglingOriginCitationFragments(plain)).toEqual({ text: plain, removedCount: 0 });
  });
});

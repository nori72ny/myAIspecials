import { describe, expect, it } from "vitest";
import type { OriginResearchSource } from "../legacy/originResearchSource.js";
import {
  isRankOrderQuestion,
  rankOrderSynthesisContract,
  tryBuildRankListAnswer,
} from "./groundedResearchRankList.js";
import { tryGroundedResearchReconstruction } from "./groundedResearchReconstruction.js";
import { buildGroundedResearchSynthesisPrompt } from "./groundedResearchSynthesisV12.js";

/**
 * 2027-01-01 production remeasurement (lake ranking L1/L2): the
 * excerpts stated the ranking but the landing was a verbatim
 * excerpt dump with out-of-scope lakes mixed in. These tests pin
 * the deterministic rank list over the same excerpt shapes:
 * confirmed ranks only, elimination only when forced, unresolved
 * upper groups named, qualified superlatives excluded, gaps and
 * the unconfirmed tail stated, and non-rank questions untouched.
 */
function source(
  partial: Partial<OriginResearchSource> & { title: string; url: string; excerpt: string },
): OriginResearchSource {
  return {
    sourceType: "encyclopedia",
    rank: 1,
    evidenceLevel: "page-verified",
    retrievedAt: "2027-01-01T00:00:00.000Z",
    freshness: "recent",
    domain: "ja.wikipedia.org",
    ...partial,
  };
}

const L1_QUESTION = "日本で一番大きい湖は？面積の大きい順に教えてください。";
const L2_QUESTION = "日本の湖を面積の大きい順に教えてください。";

// Excerpt shapes as quoted in the 2027-01-01 production answers.
const saroma = () => source({
  title: "サロマ湖",
  url: "https://ja.wikipedia.org/wiki/サロマ湖",
  excerpt:
    "面積は約152平方キロメートルで、北海道内で最も大きな湖であり、琵琶湖、霞ヶ浦に次いで日本で3番目に大きく（日本の湖沼の面積順の一覧参照）、汽水湖では日本最大である。サロマ湖（サロマこ）は、北海道にまたがる日本最大の汽水湖。",
});
const biwa = () => source({
  title: "琵琶湖",
  url: "https://ja.wikipedia.org/wiki/琵琶湖",
  excerpt: "琵琶湖（びわこ）は、滋賀県にある 日本 最大の面積と貯水量を持つ 湖 。",
});
const greatLakes = () => source({
  title: "五大湖",
  url: "https://ja.wikipedia.org/wiki/五大湖",
  excerpt: "スペリオル湖：五大 湖 のうち面積が最大でチェコの国土よりも広く、北海道本島の面積より 大きい 。",
});
const hibara = () => source({
  title: "桧原湖",
  url: "https://ja.wikipedia.org/wiki/桧原湖",
  excerpt: "この崩壊で生まれた湖沼では同 湖 が最大であり 日本 で 最も 大きい 火山性の堰止 湖 でもある。",
});
const suwa = () => source({
  title: "諏訪湖",
  url: "https://ja.wikipedia.org/wiki/諏訪湖",
  excerpt: "面積 は12.81平方キロメートルで、長野県内最大 の 湖沼である。",
});

describe("isRankOrderQuestion", () => {
  it("detects rank-order requests and rejects bare numeric sorts / ordinary questions", () => {
    expect(isRankOrderQuestion(L1_QUESTION)).toBe(true);
    expect(isRankOrderQuestion(L2_QUESTION)).toBe(true);
    expect(isRankOrderQuestion("日本の湖を面積順に教えてください")).toBe(true);
    expect(isRankOrderQuestion("3、1、2を小さい順に並べてください。")).toBe(false);
    expect(isRankOrderQuestion("琵琶湖の面積はどれくらいですか？")).toBe(false);
    expect(isRankOrderQuestion("レギュラーガソリンの全国平均価格は今いくらくらいですか？")).toBe(false);
  });
});

describe("tryBuildRankListAnswer", () => {
  it("L1 shape: 1位/2位（消去法）/3位 with the stated value, no foreign or subcategory lakes", () => {
    const answer = tryBuildRankListAnswer({
      question: L1_QUESTION,
      sources: [greatLakes(), hibara(), biwa(), saroma()],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).toContain("- 1位 琵琶湖 [S3]");
    expect(answer!.text).toContain("- 2位 霞ヶ浦 [S4]");
    expect(answer!.text).toContain("- 3位 サロマ湖（約152平方キロメートル） [S4]");
    expect(answer!.text).not.toContain("スペリオル湖");
    expect(answer!.text).not.toContain("桧原湖");
    // No invented value for 琵琶湖/霞ヶ浦, unconfirmed tail named.
    expect(answer!.text).not.toMatch(/1位 琵琶湖（/);
    expect(answer!.text).toContain("4位以降は、取得した出典では確認できませんでした");
    expect(answer!.entryCount).toBe(3);
  });

  it("L2 shape: without a rank-1 statement the upper group stays unresolved, never order-guessed", () => {
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [suwa(), saroma()],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).toContain("- 3位 サロマ湖（約152平方キロメートル） [S2]");
    expect(answer!.text).toContain("3位より上位（順位の内訳は出典で確認できず）: 琵琶湖、霞ヶ浦");
    expect(answer!.text).not.toContain("- 1位");
    expect(answer!.text).not.toContain("- 2位");
    expect(answer!.text).not.toContain("諏訪湖");
  });

  it("abstains when no excerpt states a rank at the asked scope", () => {
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [greatLakes(), hibara(), suwa()],
      language: "ja",
    });
    expect(answer).toBeNull();
  });

  it("drops conflicting rank claims instead of picking a winner", () => {
    const conflict = source({
      title: "霞ヶ浦",
      url: "https://ja.wikipedia.org/wiki/霞ヶ浦",
      excerpt: "霞ヶ浦は日本で3番目に大きい湖である。",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [biwa(), saroma(), conflict],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).toContain("- 1位 琵琶湖");
    expect(answer!.text).not.toContain("3位 サロマ湖");
    expect(answer!.text).not.toContain("3位 霞ヶ浦");
  });

  it("reads an explicit list already present in an excerpt", () => {
    const list = source({
      title: "日本の湖沼一覧",
      url: "https://ja.wikipedia.org/wiki/日本の湖沼一覧",
      excerpt: "日本の湖は面積順に、1位 琵琶湖（670平方キロメートル）、2位 霞ヶ浦（220平方キロメートル）である。",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [list],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 琵琶湖（670平方キロメートル） [S1]");
    expect(answer!.text).toContain("- 2位 霞ヶ浦（220平方キロメートル） [S1]");
  });

  it("never fires for a non-rank question", () => {
    expect(tryBuildRankListAnswer({
      question: "琵琶湖について教えてください。",
      sources: [biwa(), saroma()],
      language: "ja",
    })).toBeNull();
  });
});

describe("reconstruction wiring", () => {
  it("rank question lands on the rank list with the unified source list", () => {
    const attempt = tryGroundedResearchReconstruction({
      question: L1_QUESTION,
      sources: [greatLakes(), hibara(), biwa(), saroma()],
      language: "ja",
      nowMs: Date.parse("2027-01-01T00:00:00.000Z"),
    });
    expect(attempt.established).toBe(true);
    expect(attempt.via).toBe("rank-list");
    expect(attempt.text).toContain("- 1位 琵琶湖");
    expect(attempt.text).toContain("## 出典");
    expect(attempt.text).not.toContain("そのままお伝えします");
  });

  it("ordinary question is unaffected (no rank-list landing)", () => {
    const attempt = tryGroundedResearchReconstruction({
      question: "琵琶湖について教えてください。",
      sources: [biwa()],
      language: "ja",
      nowMs: Date.parse("2027-01-01T00:00:00.000Z"),
    });
    expect(attempt.via).not.toBe("rank-list");
    expect(attempt.text ?? "").not.toContain("1位 琵琶湖");
  });
});

describe("synthesis contract", () => {
  it("rank question carries the rank-list contract; ordinary question is byte-identical (empty)", () => {
    expect(rankOrderSynthesisContract(L2_QUESTION, "ja")).toContain("1位 名称（値）");
    expect(rankOrderSynthesisContract("琵琶湖について教えてください。", "ja")).toBe("");
    const prompt = buildGroundedResearchSynthesisPrompt(L2_QUESTION, [], [], "ja");
    expect(prompt).toContain("順位リスト形式");
    const ordinary = buildGroundedResearchSynthesisPrompt("琵琶湖について教えてください。", [], [], "ja");
    expect(ordinary).not.toContain("順位リスト形式");
  });
});

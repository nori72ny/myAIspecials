import { describe, expect, it } from "vitest";
import type { OriginResearchSource } from "../legacy/originResearchSource.js";
import {
  composeRankTableExcerpt,
  isRankListPageTitle,
  isRankOrderQuestion,
  rankAnswerHasRankForm,
  rankOrderSynthesisContract,
  tryBuildRankListAnswer,
} from "./groundedResearchRankList.js";
import { selectOriginSearchSourcesWithObservation } from "../search/originSearchGrounding.js";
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
    // Elimination cites every source the derivation used (the
    // rank-1 source S3 AND the ahead-names source S4) and says
    // it is a derivation — never the サロマ湖 page alone
    // (2027-01-02 re-inspection, major defect).
    expect(answer!.text).toContain("- 2位 霞ヶ浦 [S3]");
    expect(answer!.text).toContain("[S4](https://ja.wikipedia.org/wiki/サロマ湖)（消去法で導出：");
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

/**
 * 2027-01-02 external inspection (ChatGPT, 6.2/10, no major
 * factual defect): Q1 lake superlative 9.1 (source correspondence
 * 7.5, unrelated sources, no area value), Q2 lake ranking 8.6
 * (source correspondence 7.0, no 1st/2nd breakdown, unrelated
 * sources), Q3 mountain ranking 5.0 (rank form 1.0: no explicit
 * rank sentence in evidence, fell to excerpt dump, 筑波山 mixed
 * in). Fixtures use the real rank-table shapes (日本の山一覧
 * （高さ順）/ 湖沼面積一覧: 順位・名称・読み・値の行) as
 * flattened excerpts.
 */
describe("2027-01-02 external inspection shapes", () => {
  const mountainTable = () => source({
    title: "日本の山一覧 (高さ順)",
    url: "https://ja.wikipedia.org/wiki/日本の山一覧_(高さ順)",
    excerpt:
      "日本の山一覧（高さ順）は、標高順の日本の山の一覧。高さ順の100山リストは、国土地理院発行の日本の山岳標高一覧に準拠した、標高順の100山の一覧。 順位 山名 よみ 標高/m 山系 都道府県 1 富士山 ふじさん 3776.14 独立峰 山梨県 静岡県 2 北岳 きただけ 3193.2 赤石山脈（南アルプス） 山梨県 3 奥穂高岳 おくほたかだけ 3190 飛騨山脈（北アルプス） 長野県 岐阜県 3 間ノ岳 あいのたけ 3190 赤石山脈（南アルプス） 山梨県 静岡県 5 槍ヶ岳 やりがたけ 3180 飛騨山脈（北アルプス） 長野県",
  });
  const tsukuba = () => source({
    title: "筑波山",
    url: "https://ja.wikipedia.org/wiki/筑波山",
    excerpt: "筑波山（つくばさん）は、茨城県つくば市にある標高877mの山で、日本百名山の一つである。",
  });

  it("Q3 shape: mountain rank-table rows become the rank list (ties kept), 筑波山 and its source excluded", () => {
    const attempt = tryGroundedResearchReconstruction({
      question: "日本の山を高い順に教えてください。",
      sources: [tsukuba(), mountainTable()],
      language: "ja",
      nowMs: Date.parse("2027-01-02T00:00:00.000Z"),
    });
    expect(attempt.established).toBe(true);
    expect(attempt.via).toBe("rank-list");
    expect(attempt.text).toContain("- 1位 富士山（標高3776.14m） [S2]");
    expect(attempt.text).toContain("- 2位 北岳（標高3193.2m） [S2]");
    expect(attempt.text).toContain("- 3位 奥穂高岳（標高3190m） [S2]");
    expect(attempt.text).toContain("- 3位 間ノ岳（標高3190m） [S2]");
    expect(attempt.text).toContain("- 5位 槍ヶ岳（標高3180m） [S2]");
    expect(attempt.text).not.toContain("筑波山");
    expect(attempt.text).not.toContain("そのままお伝えします");
    // Source list: only the contributing table page, S-number preserved.
    expect(attempt.text).toContain("- S2: 日本の山一覧 (高さ順)");
    expect(attempt.text).not.toContain("- S1:");
  });

  it("Q2 shape: lake area table gives the 1st/2nd breakdown with header unit and stated as-of date", () => {
    const lakeTable = source({
      title: "日本の湖沼一覧",
      url: "https://example.jp/lakes-ranking",
      excerpt:
        "日本の湖の面積の大きい順の一覧。面積は2025年10月1日時点の値。 順位 湖沼 読み方 都道府県 面積（km²） 最大の深さ（m） 1 琵琶湖 びわこ 滋賀県 669.26 103.8 2 霞ヶ浦 かすみがうら 茨城県 168.20 11.9 3 サロマ湖 さろまこ 北海道 151.63 19.6",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [greatLakes(), lakeTable],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).toContain("- 1位 琵琶湖（面積669.26km²、2025年10月1日時点） [S2]");
    expect(answer!.text).toContain("- 2位 霞ヶ浦（面積168.20km²、2025年10月1日時点） [S2]");
    expect(answer!.text).toContain("- 3位 サロマ湖（面積151.63km²、2025年10月1日時点） [S2]");
    expect(answer!.text).not.toContain("スペリオル湖");
    expect(answer!.usedSourceIndices).toEqual([1]);
  });

  it("Q1 shape: superlative rank 1 carries the area value stated in a sibling sentence of the same source", () => {
    const biwaWithArea = source({
      title: "琵琶湖",
      url: "https://ja.wikipedia.org/wiki/琵琶湖",
      excerpt: "琵琶湖（びわこ）は、滋賀県にある日本最大の湖である。面積は669.26平方キロメートルである。",
    });
    const attempt = tryGroundedResearchReconstruction({
      question: L1_QUESTION,
      sources: [greatLakes(), biwaWithArea],
      language: "ja",
      nowMs: Date.parse("2027-01-02T00:00:00.000Z"),
    });
    expect(attempt.via).toBe("rank-list");
    expect(attempt.text).toContain("- 1位 琵琶湖（669.26平方キロメートル） [S2]");
    expect(attempt.text).toContain("2位以降は、取得した出典では確認できませんでした");
    expect(attempt.text).not.toContain("五大湖");
    expect(attempt.text).not.toContain("- S1:");
  });

  it("reads 「N位は名称（値）」 list prose and 日本最高峰 superlative", () => {
    const prose = source({
      title: "日本の高い山",
      url: "https://example.jp/mountains",
      excerpt: "日本の山は、1位は富士山（3,776m）、2位は北岳（3,193m）である。富士山は日本最高峰である。",
    });
    const answer = tryBuildRankListAnswer({
      question: "日本の山を高い順に教えてください。",
      sources: [prose],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 富士山（3,776m） [S1]");
    expect(answer!.text).toContain("- 2位 北岳（3,193m） [S1]");
  });

  it("「琵琶湖に次ぐ」 states rank 2 and forces rank 1 by elimination", () => {
    const kasumigaura = source({
      title: "霞ヶ浦",
      url: "https://ja.wikipedia.org/wiki/霞ヶ浦",
      excerpt: "霞ヶ浦は、茨城県にある湖で、日本では琵琶湖に次ぐ大きさの湖である。面積は168.20km²である。",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [kasumigaura],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 琵琶湖 [S1]");
    expect(answer!.text).toContain("- 2位 霞ヶ浦（168.20km²） [S1]");
  });

  it("rank question with no stated rank abstains in rank form, never an excerpt dump", () => {
    const attempt = tryGroundedResearchReconstruction({
      question: "日本の山を高い順に教えてください。",
      sources: [tsukuba()],
      language: "ja",
      nowMs: Date.parse("2027-01-02T00:00:00.000Z"),
    });
    expect(attempt.established).toBe(true);
    expect(attempt.via).toBe("rank-list");
    expect(attempt.sentenceCount).toBe(0);
    expect(attempt.text).toContain("順位の形で確認できた項目がありませんでした");
    expect(attempt.text).toContain("1位以降の順位は、取得した出典では確認できませんでした");
    expect(attempt.text).not.toContain("筑波山");
    expect(attempt.text).not.toContain("そのままお伝えします");
    expect(attempt.text).not.toContain("## 出典");
  });

  it("a non-monotone or headerless number-name sequence is not read as a rank table", () => {
    const proseNumbers = source({
      title: "日本の山の話",
      url: "https://example.jp/mountain-talk",
      excerpt: "日本の山の話。順位 山名 標高 1 富士山 ふじさん 100 2 北岳 きただけ 9999",
    });
    const answer = tryBuildRankListAnswer({
      question: "日本の山を高い順に教えてください。",
      sources: [proseNumbers],
      language: "ja",
    });
    expect(answer).toBeNull();
  });

  it("packet-sentences landing lists only contributing sources", () => {
    const attempt = tryGroundedResearchReconstruction({
      question: "琵琶湖について教えてください。",
      sources: [biwa(), suwa()],
      language: "ja",
      nowMs: Date.parse("2027-01-02T00:00:00.000Z"),
    });
    expect(attempt.via).not.toBe("rank-list");
    if (attempt.established && attempt.via === "packet-sentences") {
      expect(attempt.text).not.toContain("- S2: 諏訪湖");
    }
  });
});

/**
 * 2027-01-02 re-inspection (ChatGPT, 7.7/10, one major
 * defect): Q1's elimination-derived 2位 霞ヶ浦 cited only the
 * サロマ湖 page (claim/citation mismatch); Q3 presented
 * 富士山's 三角点 elevation 3775.56m as the plain height;
 * confirmed ranges stayed narrow because the rank-table
 * reader missed common table/prose shapes. These tests pin
 * the structural fixes: mechanical citation correspondence,
 * elimination citing all derivation sources with the
 * derivation stated (or falling back to unconfirmed),
 * definition-noted values with 最高地点 preferred, and the
 * widened table/prose reading without guessing.
 */
describe("2027-01-02 re-inspection shapes (7.7/10, major 1)", () => {
  const MOUNTAIN_QUESTION = "日本の山を高い順に教えてください。";

  it("elimination without a verified rank-1 leg falls back to the unresolved group, never a lone mismatched link", () => {
    // Only the サロマ湖 page: 霞ヶ浦=2位 cannot be derived
    // (rank 1 unverified), so no 2位 claim and no citation
    // pretending the サロマ湖 page states it.
    const answer = tryBuildRankListAnswer({
      question: L1_QUESTION,
      sources: [saroma()],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).not.toContain("- 2位 霞ヶ浦");
    expect(answer!.text).toContain("3位より上位（順位の内訳は出典で確認できず）: 琵琶湖、霞ヶ浦 [S1]");
    expect(answer!.text).toContain("- 3位 サロマ湖（約152平方キロメートル） [S1]");
  });

  it("三角点 value yields to the 最高地点 value stated in the same source", () => {
    const fuji = source({
      title: "富士山",
      url: "https://ja.wikipedia.org/wiki/富士山",
      excerpt:
        "富士山（ふじさん）は、日本最高峰の山である。標高3775.56m（三角点）、最高地点3776.14mである。",
    });
    const answer = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [fuji],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 富士山（最高地点3776.14m） [S1]");
    expect(answer!.text).not.toContain("3775.56");
  });

  it("a lone 三角点 value rides only with its definition note, never as the plain height", () => {
    const fuji = source({
      title: "富士山",
      url: "https://ja.wikipedia.org/wiki/富士山",
      excerpt: "富士山は日本最高峰である。三角点の標高は3775.56mである。",
    });
    const answer = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [fuji],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 富士山（三角点の標高3775.56m） [S1]");
    expect(answer!.text).not.toContain("富士山（3775.56m）");
  });

  it("a value whose digits are not in the cited source is stripped, keeping the verified rank", () => {
    // The list sentence states a value; the sibling subject
    // value must not replace it with digits from elsewhere,
    // and a parenthetical without a number is not a value.
    const list = source({
      title: "日本の湖沼一覧",
      url: "https://example.jp/lakes",
      excerpt: "日本の湖は面積順に、1位 琵琶湖（滋賀県）、2位 霞ヶ浦（茨城県）である。",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [list],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 琵琶湖 [S1]");
    expect(answer!.text).toContain("- 2位 霞ヶ浦 [S1]");
    expect(answer!.text).not.toContain("（滋賀県）");
  });

  it("reads a table whose intro mentions 順位 before the real header, with wide rows", () => {
    const table = source({
      title: "日本の山一覧 (高さ順)",
      url: "https://example.jp/mountains-table",
      excerpt:
        "日本の山の順位は標高で決まる。順位 山名 よみ 山系 都道府県 緯度 経度 標高/m 備考 1 富士山 ふじさん 独立峰 山梨県 静岡県 35.36 138.73 3776.14 最高峰 2 北岳 きただけ 赤石山脈 山梨県 35.67 138.24 3193.2 なし 3 奥穂高岳 おくほたかだけ 飛騨山脈 長野県 岐阜県 36.29 137.65 3190 なし",
    });
    const answer = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [table],
      language: "ja",
    });
    // 緯度/経度 are not metric columns; the 標高 column value
    // is the first metric number in each wide row.
    expect(answer!.text).toContain("- 1位 富士山（標高3776.14m） [S1]");
    expect(answer!.text).toContain("- 2位 北岳（標高3193.2m） [S1]");
    expect(answer!.text).toContain("- 3位 奥穂高岳（標高3190m） [S1]");
  });

  it("reads glued rank-table rows (no spaces survived flattening)", () => {
    const table = source({
      title: "日本の山一覧 (高さ順)",
      url: "https://example.jp/mountains-glued",
      excerpt:
        "日本の山一覧（高さ順）。順位山名よみ標高/m1富士山ふじさん3776.142北岳きただけ3193.23奥穂高岳おくほたかだけ3190",
    });
    const answer = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [table],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).toContain("- 1位 富士山（標高3776.14m） [S1]");
    expect(answer!.text).toContain("- 2位 北岳（標高3193.2m） [S1]");
    expect(answer!.text).toContain("- 3位 奥穂高岳（標高3190m） [S1]");
  });

  it("prefers a 最高地点 table column and notes a 三角点 column", () => {
    const both = source({
      title: "日本の山一覧 (高さ順)",
      url: "https://example.jp/mountains-both",
      excerpt:
        "日本の山一覧（高さ順）。順位 山名 よみ 三角点標高/m 最高地点/m 1 富士山 ふじさん 3775.56 3776.14 2 北岳 きただけ 3192.0 3193.2",
    });
    const answer = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [both],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 富士山（最高地点3776.14m） [S1]");
    expect(answer!.text).not.toContain("3775.56");

    const triangulationOnly = source({
      title: "日本の山一覧 (高さ順)",
      url: "https://example.jp/mountains-tri",
      excerpt:
        "日本の山一覧（高さ順）。順位 山名 よみ 三角点標高/m 1 富士山 ふじさん 3775.56 2 北岳 きただけ 3192.0",
    });
    const noted = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [triangulationOnly],
      language: "ja",
    });
    expect(noted!.text).toContain("- 1位 富士山（三角点の標高3775.56m） [S1]");
  });

  it("reads name-before-rank and numbered-list prose, and 国内最大 superlative", () => {
    const prose = source({
      title: "日本の高い山",
      url: "https://example.jp/mountains-prose",
      excerpt: "日本の山では、富士山が1位、北岳が2位、奥穂高岳が3位である。",
    });
    const answer = tryBuildRankListAnswer({
      question: MOUNTAIN_QUESTION,
      sources: [prose],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 富士山 [S1]");
    expect(answer!.text).toContain("- 2位 北岳 [S1]");
    expect(answer!.text).toContain("- 3位 奥穂高岳 [S1]");

    const numbered = source({
      title: "日本の湖沼ランキング",
      url: "https://example.jp/lakes-numbered",
      excerpt: "日本の湖の面積ランキングは、1.琵琶湖（669.26平方キロメートル）、2.霞ヶ浦（168.20平方キロメートル）、3.サロマ湖（151.63平方キロメートル）である。",
    });
    const lakes = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [numbered],
      language: "ja",
    });
    expect(lakes!.text).toContain("- 1位 琵琶湖（669.26平方キロメートル） [S1]");
    expect(lakes!.text).toContain("- 2位 霞ヶ浦（168.20平方キロメートル） [S1]");
    expect(lakes!.text).toContain("- 3位 サロマ湖（151.63平方キロメートル） [S1]");

    const domestic = source({
      title: "琵琶湖",
      url: "https://ja.wikipedia.org/wiki/琵琶湖",
      excerpt: "琵琶湖は国内最大の湖である。面積は669.26平方キロメートルである。",
    });
    const domesticAnswer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [domestic],
      language: "ja",
    });
    expect(domesticAnswer!.text).toContain("- 1位 琵琶湖（669.26平方キロメートル） [S1]");
  });

  it("reads the name-after explicit and superlative forms", () => {
    const after = source({
      title: "日本の湖",
      url: "https://example.jp/lakes-after",
      excerpt: "日本最大の湖は琵琶湖である。日本で2番目に大きい湖は霞ヶ浦である。",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [after],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 琵琶湖 [S1]");
    expect(answer!.text).toContain("- 2位 霞ヶ浦 [S1]");
  });

  it("synthesis contract carries citation correspondence, elimination, and definition rules", () => {
    const contract = rankOrderSynthesisContract(L2_QUESTION, "ja");
    expect(contract).toContain("引用は主張と対応");
    expect(contract).toContain("消去法で導いた順位は、導出に使った全ての出典を併記");
    expect(contract).toContain("三角点の標高のように定義の異なる値");
    expect(contract).toContain("最高地点の値があればそちらを優先");
  });
});

/**
 * 2027-01-02 re-inspection (ChatGPT, 4.8/10, one major defect,
 * regressing from 7.7): Q1 landed on the source-excerpt list
 * (五大湖・桧原湖・氷底湖 mixed in, no rank form); Q2 confirmed
 * only 3位 + an unresolved upper group (1・2位の内訳なし); Q3
 * confirmed only 1位 富士山 (2位以降なし). Structural causes:
 * the rank landing was conditional in the router, the list
 * page was dropped at selection / its excerpt was intro prose
 * only, and an ahead group with stated values stayed
 * unresolved. These tests pin the fixes; the router-level
 * guarantee is pinned in originChatRouterRankGuarantee.test.ts.
 */
describe("2027-01-02 re-inspection shapes (4.8/10, major 1)", () => {
  it("Q2 completeness: ahead group with stated areas resolves 1位/2位 by value-ordered elimination", () => {
    const biwaArea = source({
      title: "琵琶湖",
      url: "https://ja.wikipedia.org/wiki/琵琶湖",
      excerpt: "琵琶湖は滋賀県にある湖である。面積は669.26平方キロメートルである。",
    });
    const kasumiArea = source({
      title: "霞ヶ浦",
      url: "https://ja.wikipedia.org/wiki/霞ヶ浦",
      excerpt: "霞ヶ浦は茨城県にある湖である。面積は168.20km²である。",
    });
    const answer = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [saroma(), biwaArea, kasumiArea],
      language: "ja",
    });
    expect(answer).not.toBeNull();
    expect(answer!.text).toContain("- 1位 琵琶湖（669.26平方キロメートル）");
    expect(answer!.text).toContain("- 2位 霞ヶ浦（168.20km²）");
    expect(answer!.text).toContain("- 3位 サロマ湖（約152平方キロメートル）");
    expect(answer!.text).toContain("消去法と値の比較で導出");
    // Derivation cites the ahead sentence (S1) and both value sources.
    expect(answer!.text).toContain("[S1]");
    expect(answer!.text).toContain("[S2]");
    expect(answer!.text).toContain("[S3]");
    expect(answer!.text).not.toContain("順位の内訳は出典で確認できず");
  });

  it("value-ordered elimination stays unresolved when a value is missing or tied", () => {
    const biwaArea = source({
      title: "琵琶湖",
      url: "https://ja.wikipedia.org/wiki/琵琶湖",
      excerpt: "琵琶湖は滋賀県にある湖である。面積は669.26平方キロメートルである。",
    });
    const missing = tryBuildRankListAnswer({
      question: L2_QUESTION,
      sources: [saroma(), biwaArea],
      language: "ja",
    });
    expect(missing!.text).not.toContain("- 1位");
    expect(missing!.text).toContain("3位より上位（順位の内訳は出典で確認できず）: 琵琶湖、霞ヶ浦");
  });

  it("rank-form detection: excerpt list is not rank form, rank list and abstention are", () => {
    expect(rankAnswerHasRankForm(
      "公開情報を5件取得しましたが、要約した回答を作成できなかったため、確認できた範囲と出典の一覧をお伝えします。\n\n### S1 · ja.wikipedia.org\n\n[五大湖](https://ja.wikipedia.org/wiki/五大湖)",
    )).toBe(false);
    expect(rankAnswerHasRankForm("- 1位 琵琶湖 [S1](https://example.jp)")).toBe(true);
    expect(rankAnswerHasRankForm(
      "取得した出典では、順位の形で確認できた項目がありませんでした。",
    )).toBe(true);
  });

  it("list-page titles are recognized; ordinary articles are not", () => {
    expect(isRankListPageTitle("日本の湖沼一覧")).toBe(true);
    expect(isRankListPageTitle("日本の山一覧 (高さ順)")).toBe(true);
    expect(isRankListPageTitle("国の面積順リスト")).toBe(true);
    expect(isRankListPageTitle("琵琶湖")).toBe(false);
    expect(isRankListPageTitle("五大湖")).toBe(false);
  });

  it("composeRankTableExcerpt reaches the table rows past the intro prose", () => {
    const intro = "日本の山一覧（高さ順）は、標高順の日本の山の一覧である。".repeat(60);
    const extract = `${intro}\n\n== 高さ順の100山リスト ==\n順位 山名 よみ 標高/m 山系 都道府県\n1 富士山 ふじさん 3776.12 独立峰 山梨県 静岡県\n2 北岳 きただけ 3193.2 赤石山脈 山梨県\n3 奥穂高岳 おくほたかだけ 3190 飛騨山脈 長野県 岐阜県`;
    const composed = composeRankTableExcerpt(extract);
    expect(composed).not.toBeNull();
    expect(composed).toContain("順位 山名 よみ 標高/m");
    expect(composed).toContain("2 北岳 きただけ 3193.2");
    // The composed excerpt feeds the rank reader end to end (Q3
    // completeness: 2位以降も提示される).
    const table = source({
      title: "日本の山一覧 (高さ順)",
      url: "https://ja.wikipedia.org/wiki/日本の山一覧_(高さ順)",
      excerpt: composed!,
    });
    const answer = tryBuildRankListAnswer({
      question: "日本の山を高い順に教えてください。",
      sources: [table],
      language: "ja",
    });
    expect(answer!.text).toContain("- 1位 富士山（標高3776.12m） [S1]");
    expect(answer!.text).toContain("- 2位 北岳（標高3193.2m） [S1]");
    expect(answer!.text).toContain("- 3位 奥穂高岳（標高3190m） [S1]");
    expect(composeRankTableExcerpt("表のない文章である。")).toBeNull();
  });

  it("selection prefers the list page for a rank-order question (Q1 pool shape)", () => {
    const candidate = (title: string, providerScore: number) => ({
      title,
      url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      excerpt: `${title}についての記述である。`,
      providerId: "wikipedia" as const,
      domain: "ja.wikipedia.org",
      authorityTier: "specialist" as const,
      evidenceLevel: "snippet" as const,
      providerScore,
    });
    const pool = [
      candidate("五大湖", 0.95),
      candidate("桧原湖", 0.9),
      candidate("氷底湖", 0.85),
      candidate("琵琶湖", 0.8),
      candidate("サロマ湖", 0.75),
      candidate("日本の湖沼一覧", 0.5),
    ];
    const { selected } = selectOriginSearchSourcesWithObservation(pool, 5, {
      perArticleWikipedia: true,
      rankOrderQuestion: true,
    });
    expect(selected.map((item) => item.title)).toContain("日本の湖沼一覧");
    expect(selected[0]?.title).toBe("日本の湖沼一覧");
    // Without the rank flag the standing order is unchanged.
    const plain = selectOriginSearchSourcesWithObservation(pool, 5, {
      perArticleWikipedia: true,
    });
    expect(plain.selected.map((item) => item.title)).not.toContain("日本の湖沼一覧");
  });
});

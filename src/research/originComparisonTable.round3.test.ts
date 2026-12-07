import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  partitionComparisonRows,
  type ComparisonTableEntityInput,
  type ComparisonTableSource,
} from "./originComparisonTable.js";

/**
 * Round-3 acceptance fixtures (register §100, ChatGPT design
 * 2026-12-07): defect A (a non-fee sentence with 無料 filled
 * the fee cell through the unqualified free tier) and defect B
 * (a flattened comparison table's chunk carried another
 * company's fees into a row through a contested service name).
 * Cases A1–A10 / B1–B10 follow the design's acceptance list.
 */

const ENTITIES: ComparisonTableEntityInput[] = [
  { name: "ベネフィット・ワン", key: "benefit-one", aliases: ["ベネフィット・ステーション"], officialDomains: ["benefit-one.co.jp"], dedicatedSourceIds: [] },
  { name: "リロクラブ", key: "relo", aliases: ["ライフサポート倶楽部", "福利厚生倶楽部"], contestedAliases: ["ライフサポート倶楽部"], officialDomains: ["reloclub.jp"], dedicatedSourceIds: [] },
  { name: "イーウェル", key: "ewel", aliases: ["WELBOX"], officialDomains: ["ewel.co.jp"], dedicatedSourceIds: [] },
  { name: "JTBベネフィット", key: "jtb", aliases: ["えらべる倶楽部"], officialDomains: ["jtb-benefit.co.jp"], dedicatedSourceIds: [] },
];

function rowsFrom(sources: ComparisonTableSource[], entities = ENTITIES) {
  return buildComparisonRows(entities, sources, { genreTerms: ["福利厚生"] });
}
function rowOf(rows: ReturnType<typeof rowsFrom>, name: string) {
  return rows.find((row) => row.name === name);
}

describe("§100 round 3 — defect A: free-tier qualification (A1–A10)", () => {
  const ewelOnly = ENTITIES.filter((entity) => entity.key === "ewel");
  const feeOf = (sentence: string) => {
    const rows = rowsFrom([{
      id: "S1", title: "WELBOXの料金と特徴", url: "https://example.com/welbox",
      excerpt: sentence,
    }], ewelOnly.map((entity) => ({ ...entity, dedicatedSourceIds: ["S1"] })));
    return rowOf(rows, "イーウェル");
  };

  it("A1: 月額利用料無料 is a fee statement", () => {
    expect(feeOf("WELBOXは月額利用料無料で導入できます。")?.price?.text).toContain("無料");
  });
  it("A2: 初期費用0円 is a fee statement", () => {
    expect(feeOf("WELBOXの初期費用は0円です。")?.price?.text).toContain("0円");
  });
  it("A3: 1人あたり月額0円 is a fee statement", () => {
    expect(feeOf("WELBOXは1人あたり月額0円で利用できます。")?.price).not.toBeNull();
  });
  it("A4: a feature sentence about free use is not", () => {
    expect(feeOf("WELBOXは無料で利用できる点が特徴です。")?.price).toBeNull();
  });
  it("A5: a free seminar is not a fee", () => {
    expect(feeOf("WELBOXの無料セミナーを開催しています。")?.price).toBeNull();
  });
  it("A6: the production Freshers sentence is not a fee", () => {
    expect(feeOf("内定者向けの「WELBOX for Freshers」も無料で利用でき、入社前から福利厚生に触れられる点も特徴です。")?.price).toBeNull();
  });
  it("A7: a fee main clause inside a feature-shaped sentence still counts", () => {
    expect(feeOf("WELBOXは月額料金無料で利用できる点が特徴です。")?.price?.text).toContain("月額料金無料");
  });
  it("A8: a plan-scoped free fee clause counts (the text carries the scope)", () => {
    expect(feeOf("WELBOXのライトプランは月額料金が無料です。")?.price?.text).toContain("無料");
  });
  it("A9: a campaign-scoped free fee clause counts", () => {
    expect(feeOf("キャンペーン期間中はWELBOXの月額料金が無料になります。")?.price?.text).toContain("無料");
  });
  it("A10: a bare free mention is not a fee statement", () => {
    expect(feeOf("WELBOXは無料です。")?.price).toBeNull();
  });
});

describe("§100 round 3 — defect B: table structure, headers, contested alias (B1–B10)", () => {
  it("B1: the production relotimes chunk — Risol's fees never reach the Relo row", () => {
    const rows = rowsFrom([{
      id: "S8",
      title: "福利厚生サービス（代行）人気の7社を徹底比較！企業規模別の選び方も解説",
      url: "https://www.reloclub.jp/relotimes/article/13561",
      excerpt: "1名から加入可（10名以下は10名分の会費） ｜ ｜ リソルライフサポート：ライフサポート倶楽部 ｜ 公式サイトに 記載なし ｜ 公式サイトに 記載なし ｜ パッケージ型（カフェテリア型のオプションプランあり） ｜ 月額500円／600円〜／800円〜（3プラン） ｜ イーウェル：WELBOX ｜ 約1,000団体 ｜ 500万人以上 ｜ パッケージ型（カフェテリアプランも提供） ｜ 月会費1人あたり300〜600円（税別・従業員規模別）。",
    }]);
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price).toBeNull();
    const ewel = rowOf(rows, "イーウェル");
    expect(ewel?.price?.text).toContain("月会費1人あたり300〜600円");
  });

  it("B2: pipe and tab delimiters split companies the same way", () => {
    for (const delimiter of ["|", "\t"]) {
      const rows = rowsFrom([{
        id: "S1", title: "福利厚生サービスの比較", url: "https://example.com/cmp",
        excerpt: ["リロクラブ：福利厚生倶楽部", "月額800円", "イーウェル：WELBOX", "月会費1人あたり300〜600円"].join(delimiter),
      }]);
      expect(rowOf(rows, "リロクラブ")?.price?.text).toContain("月額800円");
      expect(rowOf(rows, "イーウェル")?.price?.text).toContain("300〜600円");
    }
  });

  it("B3: newline rows with bare-name headers keep the header association", () => {
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生サービスの比較表", url: "https://example.com/table",
      excerpt: "リロクラブ\n月額800円\nイーウェル\n月会費1人あたり300〜600円",
    }]);
    expect(rowOf(rows, "リロクラブ")?.price?.text).toContain("月額800円");
    expect(rowOf(rows, "イーウェル")?.price?.text).toContain("300〜600円");
  });

  it("B4: an unregistered company header marks its segments as another company's", () => {
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生サービスの比較", url: "https://example.com/cmp",
      excerpt: "リソルライフサポート：ライフサポート倶楽部 ｜ 月額500円",
    }]);
    expect(rowOf(rows, "リロクラブ")?.price).toBeNull();
  });

  it("B4b: an unknown header also blocks the dedicated blanket on the company's own page", () => {
    const entities = ENTITIES.map((entity) => entity.key === "relo"
      ? { ...entity, dedicatedSourceIds: ["S1"] }
      : entity);
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生倶楽部のご案内", url: "https://www.reloclub.jp/guide",
      excerpt: "提携プランの例 ｜ リソルライフサポート：ライフサポート倶楽部 ｜ 月額500円",
    }], entities);
    expect(rowOf(rows, "リロクラブ")?.price).toBeNull();
  });

  it("B5: the contested alias alone holds attribution", () => {
    const rows = rowsFrom([{
      id: "S1", title: "ライフサポート倶楽部の評判", url: "https://example.com/review",
      excerpt: "ライフサポート倶楽部は月額500円から利用できます。",
    }]);
    expect(rowOf(rows, "リロクラブ")?.price).toBeNull();
  });

  it("B6: another company's header plus the shared service name attributes away from Relo", () => {
    const rows = rowsFrom([{
      id: "S8", title: "福利厚生サービス7社を徹底比較", url: "https://www.reloclub.jp/relotimes/article/1",
      excerpt: "リソルライフサポート：ライフサポート倶楽部 ｜ 月額500円／600円〜／800円〜（3プラン）",
    }]);
    expect(rowOf(rows, "リロクラブ")?.price).toBeNull();
  });

  it("B7: Relo's own header plus its service name attributes to Relo", () => {
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生サービスの比較", url: "https://example.com/cmp",
      excerpt: "リロクラブ：福利厚生倶楽部 ｜ 月額800円",
    }]);
    expect(rowOf(rows, "リロクラブ")?.price?.text).toContain("月額800円");
  });

  it("B8: one multi-company source, zero cross-contamination", () => {
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生サービス3社を徹底比較", url: "https://example.com/cmp",
      excerpt: "ベネフィット・ワン：ベネフィット・ステーション ｜ 月額1,000円 ｜ リロクラブ：福利厚生倶楽部 ｜ 月額800円 ｜ イーウェル：WELBOX ｜ 月会費1人あたり300〜600円",
    }]);
    expect(rowOf(rows, "ベネフィット・ワン")?.price?.text).toContain("月額1,000円");
    expect(rowOf(rows, "リロクラブ")?.price?.text).toContain("月額800円");
    expect(rowOf(rows, "イーウェル")?.price?.text).toContain("300〜600円");
  });

  it("B9: a unit carrying an unknown company header inline is held", () => {
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生サービスの比較", url: "https://example.com/cmp",
      excerpt: "リロクラブの月額800円、リソルライフサポート：月額500円という料金体系です。",
    }]);
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price?.text ?? "").not.toContain("500円");
  });

  it("B10: the contested alias on the company's own non-article page still binds", () => {
    const rows = rowsFrom([{
      id: "S1", title: "福利厚生倶楽部のご案内", url: "https://www.reloclub.jp/guide",
      excerpt: "ライフサポート倶楽部は月額800円からご利用いただけます。",
    }]);
    expect(rowOf(rows, "リロクラブ")?.price?.text).toContain("月額800円");
  });
});

describe("§100 round 3 — composite", () => {
  it("other-company fees, the contested alias, an audience-scoped free text and a feeless company together", () => {
    const rows = rowsFrom([
      {
        id: "S1", title: "福利厚生サービスを徹底比較", url: "https://example.com/cmp",
        excerpt: "ベネフィット・ワン：ベネフィット・ステーション ｜ 月額1,000円 ｜ リソルライフサポート：ライフサポート倶楽部 ｜ 月額500円 ｜ イーウェル：WELBOX ｜ 内定者向けの「WELBOX for Freshers」も無料で利用でき、入社前から福利厚生に触れられる点も特徴です。",
      },
      {
        id: "S2", title: "WELBOXの料金", url: "https://example.com/welbox-fee",
        excerpt: "イーウェル：WELBOX ｜ 月会費1人あたり300〜600円（税別・従業員規模別）。WELBOXは大企業の導入実績が豊富な福利厚生サービスです。",
      },
    ]);
    expect(rowOf(rows, "ベネフィット・ワン")?.price?.text).toContain("月額1,000円");
    expect(rowOf(rows, "リロクラブ")?.price).toBeNull();
    const ewel = rowOf(rows, "イーウェル");
    expect(ewel?.price?.text).toContain("300〜600円");
    expect(ewel?.price?.text).not.toContain("Freshers");
    const { complete, exclusions } = partitionComparisonRows(rows);
    expect(complete.map((row) => row.name)).not.toContain("JTBベネフィット");
    expect(exclusions).toContainEqual({ name: "JTBベネフィット", reason: "fee" });
    for (const row of complete) {
      expect(row.price?.text ?? "").not.toContain("月額500円");
    }
  });
});

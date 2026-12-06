import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  renderComparisonTableAnswer,
  validateComparisonCell,
  type ComparisonTableEntityInput,
  type ComparisonTableSource,
} from "./originComparisonTable.js";

// Register §100 follow-up (external design adopted 2026-12-07, §4):
// the deterministic table is built before synthesis, every cell a
// verbatim substring of a cited sentence, unit-less numbers never
// fee facts, and a company whose fee is not public gets the
// sourced 要見積 cell or the honest no-statement cell.

const ENTITIES: ComparisonTableEntityInput[] = [
  { name: "ベネフィット・ワン", key: "ベネフィットワン", dedicatedSourceIds: ["S1"] },
  { name: "リロクラブ", key: "リロクラブ", dedicatedSourceIds: ["S2"] },
  { name: "えらべる倶楽部", key: "えらべる倶楽部", dedicatedSourceIds: ["S3"] },
];

const SOURCES: ComparisonTableSource[] = [
  {
    id: "S1",
    title: "福利厚生サービス「ベネフィット・ステーション」｜ベネフィット・ワン",
    url: "https://www.benefit-one.co.jp/service/",
    excerpt:
    "ベネフィット・ワンの福利厚生サービス「ベネフィット・ステーション」の料金は、会員1人あたり月額1,000円から。特徴は、旅行・レジャーを中心とした140万件以上のメニューと、導入企業1万社超の実績です。",
  },
  {
    id: "S2",
    title: "福利厚生倶楽部｜リロクラブ",
    url: "https://www.reloclub.jp/service/",
    excerpt:
    "リロクラブの福利厚生倶楽部の料金は、従業員1人あたり月額500円から。特徴は、中小企業向けの導入しやすい価格設定と、全国提携施設の多さです。",
  },
  {
    id: "S3",
    title: "えらべる倶楽部｜JTBベネフィット",
    url: "https://www.jtb-benefit.co.jp/service/",
    excerpt:
    "JTBベネフィットのえらべる倶楽部の料金は個別見積のため非公開です。お問い合わせください。特徴は、JTBグループの旅行商品に強いラインアップと、育児・介護支援メニューです。",
  },
  {
    id: "S4",
    title: "福利厚生サービスのおすすめ比較｜料金と特徴を徹底解説",
    url: "https://media.example.jp/welfare-service-compare",
    excerpt:
    "福利厚生サービスの導入を検討する企業向けに、主要サービスの料金と特徴を比較します。本記事では、ベネフィット・ワン、リロクラブ、えらべる倶楽部を取り上げ、各社の料金体系と特徴を整理します。市場規模は39兆円とも言われ、6割の企業が導入しています。",
  },
];

describe("buildComparisonRows (deterministic row builder)", () => {
    it("builds one row per company with verbatim fee and feature cells", () => {
        const rows = buildComparisonRows(ENTITIES, SOURCES);
        expect(rows.map((row) => row.name)).toEqual(["ベネフィット・ワン", "リロクラブ", "えらべる倶楽部"]);
        const benefit = rows[0];
        expect(benefit.priceKind).toBe("amount");
        expect(benefit.price?.text).toContain("月額1,000円");
        expect(benefit.price?.sourceId).toBe("S1");
        expect(benefit.feature?.text).toContain("140万件以上");
        const relo = rows[1];
        expect(relo.priceKind).toBe("amount");
        expect(relo.price?.text).toContain("月額500円");
        expect(relo.price?.sourceId).toBe("S2");
      });

    it("treats a sourced 要見積／非公開 statement as a valid fee cell", () => {
        const rows = buildComparisonRows(ENTITIES, SOURCES);
        const eraberu = rows[2];
        expect(eraberu.priceKind).toBe("quote");
        expect(eraberu.price?.text).toContain("個別見積");
        expect(eraberu.price?.sourceId).toBe("S3");
        expect(eraberu.feature?.text).toContain("旅行商品");
      });

    it("never harvests unit-less numbers from roundup prose as fees", () => {
        // A pool whose only "numbers" near a company are the
        // fragmentary unit-less values production produced ("39",
        // "6", "100", "1"): the fee cell must stay honestly empty.
        const sources: ComparisonTableSource[] = [
          {
            id: "S1",
            title: "福利厚生サービス比較",
            url: "https://media.example.jp/x",
            excerpt: "ベネフィット・ワンの数値は39で、6つの区分と100の指標と1つの条件があります。",
          },
        ];
        const rows = buildComparisonRows([ENTITIES[0]], sources);
        expect(rows[0].priceKind).toBe("none");
        expect(rows[0].price).toBeNull();
      });

    it("does not bind another company's fee sentence to this company", () => {
        const sources: ComparisonTableSource[] = [
          {
            id: "S1",
            title: "2社の比較",
            url: "https://media.example.jp/y",
            excerpt: "リロクラブの料金は月額500円からです。ベネフィット・ワンは会員制の福利厚生サービスです。",
          },
        ];
        const rows = buildComparisonRows([ENTITIES[0], ENTITIES[1]], sources);
        // The only fee sentence names Relo Club: Benefit One must not
        // inherit it even though the sentence sits in a shared source.
        expect(rows[0].priceKind).toBe("none");
        expect(rows[1].priceKind).toBe("amount");
        expect(rows[1].price?.text).toContain("月額500円");
      });

    it("every produced cell passes the verbatim validation against its sentence", () => {
        const rows = buildComparisonRows(ENTITIES, SOURCES);
        const byId = new Map(SOURCES.map((source) => [source.id, source]));
        for (const row of rows) {
          for (const cell of [row.price, row.feature]) {
            if (!cell) continue;
            const source = byId.get(cell.sourceId);
            expect(source).toBeDefined();
            // The cell text (minus the clipping ellipsis) is a
            // substring of the source text.
            const bare = cell.text.replace(/…$/, "");
            expect(`${source?.title}\n${source?.excerpt}`.replace(/\s+/g, " ")).toContain(bare);
            expect(validateComparisonCell(cell, `${source?.title} ${source?.excerpt}`)).toBe(true);
          }
        }
      });
  });

describe("renderComparisonTableAnswer", () => {
    it("renders a three-row markdown table with citations and the honest none-cell", () => {
        const rows = buildComparisonRows(ENTITIES, SOURCES);
        const answer = renderComparisonTableAnswer(rows, SOURCES, "ja");
        expect(answer).toContain("| 会社 | 料金 | 特徴 |");
        expect(answer).toContain("| ベネフィット・ワン |");
        expect(answer).toContain("月額1,000円");
        expect(answer).toContain("[S1]");
        expect(answer).toContain("## 出典");
        expect(answer).toContain("https://www.benefit-one.co.jp/service/");
        // The sources-only status line of the old landing never appears.
        expect(answer).not.toContain("要約した答えは作れませんでした");
      });

    it("renders the no-statement cell when a company has no fee anywhere", () => {
        const rows = buildComparisonRows([ENTITIES[0]], [SOURCES[3]]);
        const answer = renderComparisonTableAnswer(rows, [SOURCES[3]], "ja");
        expect(answer).toContain("取得した出典に料金の記載なし");
      });
  });

describe("de-duplication and tax-basis annotation (ChatGPT audit 2026-12-07)", () => {
    it("never renders the same company twice", () => {
        const duplicated: ComparisonTableEntityInput[] = [
          ...ENTITIES,
          { name: "リロクラブ", key: "リロクラブ", dedicatedSourceIds: ["S2"] },
          { name: "ベネフィット・ワン（福利厚生）", key: "ベネフィットワン", dedicatedSourceIds: ["S1"] },
        ];
        const rows = buildComparisonRows(duplicated, SOURCES);
        expect(rows.map((row) => row.name)).toEqual(["ベネフィット・ワン", "リロクラブ", "えらべる倶楽部"]);
        const answer = renderComparisonTableAnswer(rows, SOURCES, "ja");
        expect(answer.match(/\| リロクラブ \|/g)).toHaveLength(1);
      });

    it("lists a duplicated source URL once and remaps its citations", () => {
        const sources: ComparisonTableSource[] = [
          {
            id: "S4",
            title: "福利厚生サービスのおすすめ比較",
            url: "https://media.example.jp/welfare-service-compare",
            excerpt: "ベネフィット・ワンは会員制の福利厚生サービスです。",
          },
          {
            id: "S5",
            title: "福利厚生サービスのおすすめ比較（転載）",
            url: "https://media.example.jp/welfare-service-compare/",
            excerpt: "ベネフィット・ワンの料金は月額1,000円からです。特徴はメニューの多さです。",
          },
        ];
        const rows = buildComparisonRows(
          [{ name: "ベネフィット・ワン", key: "ベネフィットワン", dedicatedSourceIds: ["S5"] }],
          sources,
        );
        expect(rows[0].price?.sourceId).toBe("S5");
        const answer = renderComparisonTableAnswer(rows, sources, "ja");
        expect(answer).not.toContain("[S5]");
        expect(answer).toContain("[S4]");
        expect(answer.match(/welfare-service-compare/g)).toHaveLength(1);
      });

    it("annotates the fee cell with the tax basis stated in the same source", () => {
        const sources: ComparisonTableSource[] = [
          {
            id: "S1",
            title: "ベネフィット・ワン料金",
            url: "https://www.benefit-one.co.jp/price/",
            excerpt: "ベネフィット・ワンの料金は月額330円からです。表示価格はすべて税別です。特徴はメニューの多さです。",
          },
        ];
        const rows = buildComparisonRows([ENTITIES[0]], sources);
        expect(rows[0].priceKind).toBe("amount");
        expect(rows[0].price?.text).toContain("月額330円");
        expect(rows[0].price?.text).toContain("（税別）");
        expect(rows[0].price && validateComparisonCell(rows[0].price, sources[0].excerpt)).toBe(true);
      });

    it("does not double-annotate a marker already inside the fee sentence", () => {
        const sources: ComparisonTableSource[] = [
          {
            id: "S2",
            title: "リロクラブ料金",
            url: "https://www.reloclub.jp/price/",
            excerpt: "リロクラブの料金は月額330円（税込）からです。特徴は提携施設の多さです。",
          },
        ];
        const rows = buildComparisonRows([ENTITIES[1]], sources);
        expect(rows[0].price?.text).toContain("月額330円");
        expect(rows[0].price?.text.match(/税込/g)).toHaveLength(1);
      });

    it("annotates nothing when the same source mixes tax bases", () => {
        const sources: ComparisonTableSource[] = [
          {
            id: "S1",
            title: "ベネフィット・ワン料金",
            url: "https://www.benefit-one.co.jp/price/",
            excerpt: "ベネフィット・ワンの料金は月額330円からです。基本プランは税込、オプションは税別です。",
          },
        ];
        const rows = buildComparisonRows([ENTITIES[0]], sources);
        expect(rows[0].priceKind).toBe("amount");
        expect(rows[0].price?.text).not.toContain("（税込）");
        expect(rows[0].price?.text).not.toContain("（税別）");
      });
  });

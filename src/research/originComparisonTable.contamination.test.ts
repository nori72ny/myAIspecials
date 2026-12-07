import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  partitionComparisonRows,
  type ComparisonTableEntityInput,
  type ComparisonTableSource,
} from "./originComparisonTable.js";

/**
 * Contamination fixtures (register §100, second production
 * re-measurement 2026-12-07): the production shapes that mixed
 * one company's facts into another's row, rebuilt with the
 * registry's alias sets and official domains. The second
 * design's binding and delivery checks must DROP every
 * contaminating sentence — never repair it into the wrong row.
 *
 * Production shapes reproduced:
 * - a comparison article whose sections are headed by SERVICE
 *   names (ベネフィット・ステーション / ライフサポート倶楽部),
 *   so the formal-name-only binding lost Benefit One's row and
 *   spilled Relo's service sentences into other rows;
 * - a group company's service-list page (dedicated to Relo
 *   Club) whose monitoring-app fee sentence blanket-bound into
 *   Relo Club's fee cell;
 * - another company's feature sentence sitting inside Ewel's
 *   dedicated page.
 */
const ENTITIES: ComparisonTableEntityInput[] = [
  {
    name: "ベネフィット・ワン",
    key: "ベネフィットワン",
    dedicatedSourceIds: ["S1"],
    aliases: ["ベネフィット・ステーション"],
    officialDomains: ["benefit-one.co.jp"],
  },
  {
    name: "リロクラブ",
    key: "リロクラブ",
    dedicatedSourceIds: ["S3"],
    aliases: ["ライフサポート倶楽部", "福利厚生倶楽部"],
    officialDomains: ["reloclub.jp"],
  },
  {
    name: "イーウェル",
    key: "イーウェル",
    dedicatedSourceIds: ["S4"],
    aliases: ["WELBOX"],
    officialDomains: ["ewel.co.jp"],
  },
];

const GENRE_TERMS = ["福利厚生サービス", "福利厚生"];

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
    title: "福利厚生サービスおすすめ3選を徹底比較",
    url: "https://media.example.jp/welfare-compare/",
    excerpt:
      "ベネフィット・ステーションは会員数最大級のサービスです。ベネフィット・ステーションの料金は月額900円から利用できます。ライフサポート倶楽部は、全国の提携施設で使える優待メニューの多さと会員特典が特徴です。",
  },
  {
    id: "S3",
    title: "リロクラブのサービス一覧｜リロクラブ",
    url: "https://www.reloclub.jp/services/",
    excerpt:
      "福利厚生倶楽部の料金は、従業員1人あたり月額500円からです。高齢者見守りアプリ「あんしん見守り」の料金は月額980円です。福利厚生倶楽部の特徴は、全国各地の提携施設の多さです。",
  },
  {
    id: "S4",
    title: "福利厚生サービス「WELBOX」｜イーウェル",
    url: "https://www.ewel.co.jp/service/",
    excerpt:
      "イーウェルのWELBOXの料金は、会員1人あたり月額300円からです。ライフサポート倶楽部は、全国の提携施設で使える優待メニューの多さと会員特典が特徴です。WELBOXの特徴は、健康支援メニューの充実とストレスチェックの実施支援です。",
  },
];

describe("contamination fixtures (second design checks must drop, never misplace)", () => {
  it("keeps the monitoring-app fee out of Relo Club's fee cell", () => {
    const rows = buildComparisonRows(ENTITIES, SOURCES, { genreTerms: GENRE_TERMS });
    const relo = rows.find((row) => row.name === "リロクラブ")!;
    // The genuine welfare fee (500円, named by its service name)
    // fills the cell; the group company's monitoring app (980円)
    // fails the genre-fit check and is dropped.
    expect(relo.price?.text).toContain("月額500円");
    expect(relo.price?.text).not.toContain("980円");
    expect(relo.price?.text).not.toContain("見守り");
    for (const row of rows) {
      expect(row.price?.text ?? "").not.toContain("見守り");
      expect(row.feature?.text ?? "").not.toContain("見守り");
    }
  });

  it("keeps Relo's service feature sentence out of Ewel's row", () => {
    const rows = buildComparisonRows(ENTITIES, SOURCES, { genreTerms: GENRE_TERMS });
    const ewel = rows.find((row) => row.name === "イーウェル")!;
    // The ライフサポート倶楽部 sentence names another company
    // (by alias): it binds to Relo Club, never to Ewel, even
    // though it sits inside Ewel's dedicated page.
    expect(ewel.feature?.text ?? "").not.toContain("ライフサポート倶楽部");
    expect(ewel.feature?.text).toContain("WELBOX");
    const relo = rows.find((row) => row.name === "リロクラブ")!;
    expect(relo.feature?.text ?? "").not.toContain("見守り");
  });

  it("fills Benefit One's row from service-named evidence instead of leaving it blank", () => {
    const rows = buildComparisonRows(ENTITIES, SOURCES, { genreTerms: GENRE_TERMS });
    const benefitOne = rows.find((row) => row.name === "ベネフィット・ワン")!;
    expect(benefitOne.priceKind).toBe("amount");
    expect(benefitOne.feature).not.toBeNull();
    const { complete, exclusions } = partitionComparisonRows(rows);
    expect(complete.map((row) => row.name)).toEqual(
      expect.arrayContaining(["ベネフィット・ワン", "リロクラブ", "イーウェル"]),
    );
    expect(exclusions).toEqual([]);
  });

  it("excludes a company whose only fee candidate is another service's fee", () => {
    // Relo Club's genuine fee sentence removed: the monitoring
    // app's fee is the only amount left on its dedicated page.
    // The checks drop it, the row is incomplete, and the company
    // is excluded with the fee reason — the app fee never
    // becomes the welfare service's fee.
    const sources = SOURCES.map((source) =>
      source.id === "S3"
        ? {
          ...source,
          excerpt:
            "高齢者見守りアプリ「あんしん見守り」の料金は月額980円です。福利厚生倶楽部の特徴は、全国各地の提携施設の多さです。",
        }
        : source);
    const rows = buildComparisonRows(ENTITIES, sources, { genreTerms: GENRE_TERMS });
    const relo = rows.find((row) => row.name === "リロクラブ")!;
    expect(relo.priceKind).toBe("none");
    const { complete, exclusions } = partitionComparisonRows(rows);
    expect(complete.map((row) => row.name)).not.toContain("リロクラブ");
    expect(exclusions).toContainEqual({ name: "リロクラブ", reason: "fee" });
  });

  it("does not let the same evidence sentence fill two rows", () => {
    // A shared sentence naming both services' shared wording
    // pattern: one nameless feature sentence on a dedicated page
    // can only be one company's.
    const sources: ComparisonTableSource[] = [
      {
        id: "S1",
        title: "福利厚生サービス「ベネフィット・ステーション」｜ベネフィット・ワン",
        url: "https://www.benefit-one.co.jp/service/",
        excerpt:
          "ベネフィット・ステーションの料金は、会員1人あたり月額1,000円から。特徴は、全国の提携施設で使える優待メニューの多さです。",
      },
      {
        id: "S3",
        title: "福利厚生倶楽部｜リロクラブ",
        url: "https://www.reloclub.jp/service/",
        excerpt:
          "福利厚生倶楽部の料金は、従業員1人あたり月額500円から。特徴は、全国の提携施設で使える優待メニューの多さです。",
      },
    ];
    const rows = buildComparisonRows([ENTITIES[0], ENTITIES[1]], sources, { genreTerms: GENRE_TERMS });
    const featureTexts = rows.map((row) => row.feature?.text ?? "");
    // Both feature sentences are identical apart from the
    // company naming, which the cells do not carry (the naming
    // sits in the fee sentences): the second row must not reuse
    // the first row's exact cell text.
    expect(featureTexts[0]).toContain("優待メニューの多さ");
    expect(featureTexts[1]).not.toBe(featureTexts[0]);
  });
});

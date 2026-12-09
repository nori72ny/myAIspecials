import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  createComparisonBuildDiagnostics,
  isPricingTableDebris,
  quoteStatementOk,
  validateComparisonTableDelivery,
  type ComparisonTableEntityInput,
  type ComparisonTableRow,
  type ComparisonTableSource,
} from "./originComparisonTable.js";
import {
  comparisonGenreTerms,
  comparisonKnownExternalCompanies,
  ORIGIN_COMPARISON_REGISTRY,
} from "../search/originComparisonRegistry.js";
import { comparisonEntityKey } from "../search/originComparisonDiscovery.js";

// Register §100 sixth design (2026-12-09): defect 2 — the quote
// tier (要問い合わせ) must be a fee statement, not any sentence
// containing 問い合わせ. Acceptance shapes are Claude's table
// (EXTERNAL_ADVICE_S100_ROUND6_CLAUDE_2026-12-09): a support-desk
// sentence, a fee-inquiry desk sentence and a menu string stay
// blank; "料金はお問い合わせください" is a quote.

const GENRE = "福利厚生サービス";
const OPTIONS = {
  genreTerms: comparisonGenreTerms(GENRE),
  knownOtherCompanies: comparisonKnownExternalCompanies(GENRE),
};

function entity(name: string, dedicatedSourceIds: string[]): ComparisonTableEntityInput {
  const company = ORIGIN_COMPARISON_REGISTRY[0]!.companies.find((c) => c.name === name)!;
  return {
    name: company.name,
    key: comparisonEntityKey(company.name),
    dedicatedSourceIds,
    aliases: company.aliases,
    officialDomains: company.officialDomains,
  };
}

const CALL_CENTER = "各サービスに関する問い合わせは、420席体制の専用コールセンターが受け付けています。";

describe("§100 round 6 defect 2: quoteStatementOk", () => {
  it("rejects sentences whose topic is not the fee", () => {
    // The production cell (round 6): a support-desk sentence.
    expect(quoteStatementOk(CALL_CENTER)).toBe(false);
    // The inquiry about fees is the topic; the fee is not
    // stated to be by-inquiry (Claude's acceptance table).
    expect(quoteStatementOk("料金に関するお問い合わせは専用窓口で受け付けています")).toBe(false);
    // A menu / navigation string: no predication at all.
    expect(quoteStatementOk("料金プラン 導入事例 お見積り")).toBe(false);
    // The undisclosed thing is the document, not the fee.
    expect(quoteStatementOk("料金が記載された資料は非公開です")).toBe(false);
    // A reception statement with the fee as topic is still a
    // desk statement.
    expect(quoteStatementOk("料金はお問い合わせを受け付けています")).toBe(false);
  });

  it("accepts statements that predicate the fee itself", () => {
    expect(quoteStatementOk("料金はお問い合わせください")).toBe(true);
    expect(quoteStatementOk("WELBOXの料金は、企業ごとに異なるため要問い合わせです。")).toBe(true);
    expect(quoteStatementOk("えらべる倶楽部の料金は個別見積のため非公開です。お問い合わせください。")).toBe(true);
    expect(quoteStatementOk("初期費用はお問い合わせでご確認ください")).toBe(true);
    expect(quoteStatementOk("月額料金の詳細はお問い合わせください")).toBe(true);
    expect(quoteStatementOk("料金プランについてはお問い合わせください")).toBe(true);
    expect(quoteStatementOk("ジンジャー勤怠の料金は要問い合わせです。")).toBe(true);
  });
});

describe("§100 round 6 defect 2: the quote tier at builder level", () => {
  it("leaves the fee cell blank for the production call-center shape", () => {
    const source: ComparisonTableSource = {
      id: "S1",
      title: "WELBOXとは？価格や評判、機能｜人事DX最強ナビ",
      url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
      excerpt: [
        "WELBOXの仕様・サポート対応について、各サービスに関する問い合わせは、420席体制の専用コールセンターが受け付けています。",
        "全国の宿泊施設やレジャー施設を会員優待価格で利用できる豊富なメニューが特徴です。",
      ].join("\n"),
    };
    const diagnostics = createComparisonBuildDiagnostics();
    const rows = buildComparisonRows([entity("イーウェル", ["S1"])], [source], { ...OPTIONS, diagnostics });
    expect(rows[0]?.priceKind).toBe("none");
    expect(rows[0]?.price).toBeNull();
    expect(diagnostics.priceRejections["イーウェル"]?.["quote-not-statement"]).toBeGreaterThanOrEqual(1);
  });

  it("leaves the fee cell blank for the fee-inquiry desk sentence and the menu string", () => {
    const desk: ComparisonTableSource = {
      id: "S1",
      title: "WELBOXとは？価格や評判、機能｜人事DX最強ナビ",
      url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
      excerpt: [
        "WELBOXの料金に関するお問い合わせは専用窓口で受け付けています。",
        "全国の宿泊施設やレジャー施設を会員優待価格で利用できる豊富なメニューが特徴です。",
      ].join("\n"),
    };
    const deskRows = buildComparisonRows([entity("イーウェル", ["S1"])], [desk], OPTIONS);
    expect(deskRows[0]?.price).toBeNull();
    const menu: ComparisonTableSource = {
      id: "S1",
      title: "WELBOX｜イーウェル",
      url: "https://www.ewel.co.jp/welbox/",
      excerpt: [
        "WELBOX 料金プラン 導入事例 お見積り",
        "全国の宿泊施設やレジャー施設を会員優待価格で利用できる豊富なメニューが特徴です。",
      ].join("\n"),
    };
    const menuRows = buildComparisonRows([entity("イーウェル", ["S1"])], [menu], OPTIONS);
    expect(menuRows[0]?.price).toBeNull();
  });

  it("fills the quote tier for a real by-inquiry fee statement", () => {
    const source: ComparisonTableSource = {
      id: "S1",
      title: "WELBOXとは？価格や評判、機能｜人事DX最強ナビ",
      url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
      excerpt: [
        "WELBOXの料金はお問い合わせください。",
        "全国の宿泊施設やレジャー施設を会員優待価格で利用できる豊富なメニューが特徴です。",
      ].join("\n"),
    };
    const rows = buildComparisonRows([entity("イーウェル", ["S1"])], [source], OPTIONS);
    expect(rows[0]?.priceKind).toBe("quote");
    // Seventh design: the quote cell is the canonical token.
    expect(rows[0]?.price?.text).toBe("要問合せ");
  });
});

describe("§100 round 6 defect 2: the delivery gate uses the strict quote definition", () => {
  const source: ComparisonTableSource = {
    id: "S1",
    title: "WELBOXとは？価格や評判、機能｜人事DX最強ナビ",
    url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
    excerpt: `${CALL_CENTER} WELBOXの料金はお問い合わせください。健康支援メニューの充実が特徴です。`,
  };
  const feature = { text: "健康支援メニューの充実が特徴です。", sourceId: "S1" };

  it("fails a quote cell holding the call-center sentence", () => {
    const row: ComparisonTableRow = {
      name: "イーウェル",
      priceKind: "quote",
      price: { text: CALL_CENTER, sourceId: "S1" },
      feature,
    };
    expect(validateComparisonTableDelivery([row], [source])).toEqual({ ok: false, reason: "cell-shape-failed" });
  });

  it("passes a quote cell holding a real by-inquiry statement", () => {
    const row: ComparisonTableRow = {
      name: "イーウェル",
      priceKind: "quote",
      price: { text: "WELBOXの料金はお問い合わせください。", sourceId: "S1" },
      feature,
    };
    expect(validateComparisonTableDelivery([row], [source])).toEqual({ ok: true, reason: "ok" });
  });
});

const BOXIL_BENEFIT_ONE =
  "ベネフィット・ステーションの料金/プラン 1,250円/ユーザー 月額/ユーザー ー 初期費用 ー 利用人数 1 人〜 最低利用期間 1 年 Netflixプランでご利用いただけるのは、Netflixベーシックなどが対象です。";
const BOXIL_RELO =
  "福利厚生倶楽部の料金/プラン 無料プラン:なし 無料トライアル:なし ー 月額/ユーザー 800 円 初期費用 ー 利用人数 ー 最低利用期間 ー ※詳細は要問い合わせ";
const FEATURE_LINE = "家族を含めた全社員が利用可能な140万件を超える豊富な優待ラインナップを備えているのが強みです。";

describe("§100 round 6 defect 1: pricing-table debris fills no cell", () => {
  it("detects the production debris shapes", () => {
    expect(isPricingTableDebris(BOXIL_BENEFIT_ONE)).toBe(true);
    expect(isPricingTableDebris(BOXIL_RELO)).toBe(true);
    expect(isPricingTableDebris("月額料金は1人あたり300円から600円です。初期費用は無料です。")).toBe(false);
    expect(isPricingTableDebris("料金は、従業員1名につき月額1,000円〜です。")).toBe(false);
  });

  it("leaves the fee cell blank when the only price material is the debris run", () => {
    const source: ComparisonTableSource = {
      id: "S1",
      title: "ベネフィット・ステーションの料金・機能・導入事例 | BOXIL",
      url: "https://boxil.jp/service/4682",
      excerpt: [BOXIL_BENEFIT_ONE, FEATURE_LINE].join("\n"),
    };
    const diagnostics = createComparisonBuildDiagnostics();
    const rows = buildComparisonRows([entity("ベネフィット・ワン", ["S1"])], [source], { ...OPTIONS, diagnostics });
    expect(rows[0]?.price).toBeNull();
    expect(diagnostics.priceRejections["ベネフィット・ワン"]?.["price-table-debris"]).toBeGreaterThanOrEqual(1);
  });

  it("the official range statement beats the third-party amount debris (リロ)", () => {
    const official: ComparisonTableSource = {
      id: "S1",
      title: "福利厚生倶楽部｜リロクラブ",
      url: "https://www.reloclub.jp/service/",
      excerpt: "福利厚生倶楽部の料金は、1名あたり月額数百円からご利用いただけます。",
    };
    const boxil: ComparisonTableSource = {
      id: "S2",
      title: "福利厚生倶楽部の料金・機能・導入事例 | BOXIL",
      url: "https://boxil.jp/service/6372",
      excerpt: BOXIL_RELO,
    };
    const rows = buildComparisonRows([entity("リロクラブ", ["S1", "S2"])], [official, boxil], OPTIONS);
    // Seventh design: the digit-less official range is not
    // a component either — both candidates are refused and
    // the cell honestly stays empty.
    expect(rows[0]?.priceKind).toBe("none");
    expect(rows[0]?.price).toBeNull();
  });

  it("an official amount statement outranks a third-party amount statement", () => {
    const thirdParty: ComparisonTableSource = {
      id: "S1",
      title: "福利厚生代行おすすめ比較｜メディア",
      url: "https://media.example.jp/welfare/",
      excerpt: "ベネフィット・ステーションの料金は月額2,000円です。導入実績も豊富です。",
    };
    const official: ComparisonTableSource = {
      id: "S2",
      title: "ベネフィット・ステーション｜ベネフィット・ワン",
      url: "https://www.benefit-one.co.jp/service/",
      excerpt: "ベネフィット・ステーションの料金は、会員1人あたり月額1,000円から。特徴は、140万件以上のメニューです。",
    };
    // The third-party source comes FIRST in pool order; the
    // official statement must still win within the tier.
    const rows = buildComparisonRows([entity("ベネフィット・ワン", ["S2"])], [thirdParty, official], OPTIONS);
    expect(rows[0]?.priceKind).toBe("amount");
    expect(rows[0]?.price?.sourceId).toBe("S2");
    expect(rows[0]?.price?.text).toContain("1,000円");
  });

  it("the delivery gate fails a debris price cell and a debris feature cell", () => {
    const source: ComparisonTableSource = {
      id: "S1",
      title: "ベネフィット・ステーションの料金・機能・導入事例 | BOXIL",
      url: "https://boxil.jp/service/4682",
      excerpt: `${BOXIL_BENEFIT_ONE} ${FEATURE_LINE}`,
    };
    const debrisPrice: ComparisonTableRow = {
      name: "ベネフィット・ワン",
      priceKind: "amount",
      price: { text: BOXIL_BENEFIT_ONE, sourceId: "S1" },
      feature: { text: FEATURE_LINE, sourceId: "S1" },
    };
    expect(validateComparisonTableDelivery([debrisPrice], [source])).toEqual({ ok: false, reason: "cell-shape-failed" });
    const debrisFeature: ComparisonTableRow = {
      name: "ベネフィット・ワン",
      priceKind: "amount",
      price: { text: "ベネフィット・ステーションの料金は、会員1人あたり月額1,000円から。", sourceId: "S1" },
      feature: { text: BOXIL_BENEFIT_ONE, sourceId: "S1" },
    };
    const source2: ComparisonTableSource = {
      ...source,
      excerpt: `ベネフィット・ステーションの料金は、会員1人あたり月額1,000円から。 ${BOXIL_BENEFIT_ONE}`,
    };
    expect(validateComparisonTableDelivery([debrisFeature], [source2])).toEqual({ ok: false, reason: "cell-shape-failed" });
  });
});

describe("§100 round 6 defect 1: amounts that are not the fee", () => {
  function simEntity(name: string): ComparisonTableEntityInput {
    return { name, key: name, dedicatedSourceIds: ["S1"], aliases: [], officialDomains: [] };
  }
  const NO_GENRE = { genreTerms: [], knownOtherCompanies: [] };

  it("a price-increase figure does not fill the fee cell (X5 ahamo shape)", () => {
    const source: ComparisonTableSource = {
      id: "S1",
      title: "ドコモ「ahamo」が12月から値上げも月額165円と小幅なのは他キャリア対抗を意識か!?",
      url: "https://weekly.ascii.jp/elem/000/004/437/4437477",
      excerpt: [
        "ドコモ「ahamo」が12月から値上げも月額165円と小幅なのは他キャリア対抗を意識か!?（税込）",
        "ahamoは大容量データ通信が特徴のオンライン専用プランです。",
      ].join("\n"),
    };
    const rows = buildComparisonRows([simEntity("ahamo")], [source], NO_GENRE);
    expect(rows[0]?.price).toBeNull();
  });

  it("another carrier's fee does not fill the fee cell; the free statement does (X5 rakuten shape)", () => {
    const source: ComparisonTableSource = {
      id: "S1",
      title: "楽天モバイルの体験談",
      url: "https://example.jp/rakuten-mobile/",
      excerpt: [
        "他社ではMNP転入の事務手数料として3,300円かかることが多いですが、楽天モバイルは初期費用がなんと無料です。",
        "楽天モバイルはポイント還元が特徴のプランです。",
      ].join("\n"),
    };
    const rows = buildComparisonRows([simEntity("楽天モバイル")], [source], NO_GENRE);
    expect(rows[0]?.priceKind).toBe("free");
    const onlyRival: ComparisonTableSource = {
      id: "S1",
      title: "MNP手数料の比較",
      url: "https://example.jp/mnp/",
      excerpt: "他社ではMNP転入の事務手数料として3,300円かかります。楽天モバイルはポイント還元が特徴のプランです。",
    };
    const rows2 = buildComparisonRows([simEntity("楽天モバイル")], [onlyRival], NO_GENRE);
    expect(rows2[0]?.price).toBeNull();
  });

  it("a plan-named amount is adopted only with its plan name in view", () => {
    const attached: ComparisonTableSource = {
      id: "S1",
      title: "ベネフィット・ステーションの料金｜公式",
      url: "https://www.benefit-one.co.jp/service/",
      excerpt: [
        "Netflixプランの料金は月額1,250円です。",
        FEATURE_LINE,
      ].join("\n"),
    };
    const rows = buildComparisonRows([entity("ベネフィット・ワン", ["S1"])], [attached], OPTIONS);
    expect(rows[0]?.priceKind).toBe("amount");
    expect(rows[0]?.price?.text).toContain("Netflixプラン");
    expect(rows[0]?.price?.text).toContain("1,250円");
  });

  it("a plan-named amount the cell cannot show with its plan name is not adopted bare", () => {
    // One long clause: the plan name sits far before the
    // amount, outside the centred clip window, so the cell
    // would present the plan's price as the base fee.
    const longClause =
      "Netflixプランは映画もドラマもアニメもスポーツ中継も音楽ライブもバラエティもドキュメンタリーも海外作品も国内作品も新作も旧作もキッズ向け作品も大人向け作品も見放題で家族みんなで楽しめる充実した内容が大きな魅力となっており多くの会員に長く選ばれ続けている大変人気のプランで月額1,250円です";
    expect(longClause.length).toBeGreaterThan(140);
    const source: ComparisonTableSource = {
      id: "S1",
      title: "ベネフィット・ステーションの料金｜公式",
      url: "https://www.benefit-one.co.jp/service/",
      excerpt: [longClause, FEATURE_LINE].join("\n"),
    };
    const rows = buildComparisonRows([entity("ベネフィット・ワン", ["S1"])], [source], OPTIONS);
    // Seventh design: the template always carries the plan
    // name, so the plan price is adopted WITH its label —
    // never bare, which is the invariant both cases protect.
    expect(rows[0]?.price?.text).toContain("Netflixプラン");
    expect(rows[0]?.price?.text).toContain("1,250円");
  });
});

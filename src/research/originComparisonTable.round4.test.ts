import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  type ComparisonTableEntityInput,
  type ComparisonTableSource,
} from "./originComparisonTable.js";

/**
 * Round-4 acceptance fixtures (register §100, Claude design
 * 2026-12-08): the 350円 misattribution is a company-attribution
 * error — 350円 is Resol's ライフサポート倶楽部 fee (verified
 * against the BIZee and bizresearch originals), not Relo Club's —
 * and the contested-name self-reference let a BIZee article
 * dedicated through the contested name alone bind its sentences
 * to Relo Club. Cases B11–B16 / Q3 is covered at the grounding
 * level / D1–D4 follow Claude's acceptance list; B17 pins the
 * 350円 row itself.
 *
 * The fixtures pass the registry's current entities (Relo Club's
 * aliases are ["福利厚生倶楽部"] only) except where a case
 * exercises the generic contested-origin / provider machinery,
 * which needs a contested alias on the entity (B11–B13 note it).
 */
const ENTITIES: ComparisonTableEntityInput[] = [
  { name: "ベネフィット・ワン", key: "benefit-one", aliases: ["ベネフィット・ステーション"], officialDomains: ["benefit-one.co.jp"], dedicatedSourceIds: [] },
  { name: "リロクラブ", key: "relo", aliases: ["福利厚生倶楽部"], officialDomains: ["reloclub.jp"], dedicatedSourceIds: [] },
  { name: "イーウェル", key: "ewel", aliases: ["WELBOX"], officialDomains: ["ewel.co.jp"], dedicatedSourceIds: [] },
  { name: "JTBベネフィット", key: "jtb", aliases: ["えらべる倶楽部"], officialDomains: ["jtb-benefit.co.jp"], dedicatedSourceIds: [] },
];

const KNOWN_OTHER = [{ name: "リソルライフサポート", aliases: ["ライフサポート倶楽部", "リソルライフサポート株式会社"] }];

function rowsFrom(
  sources: ComparisonTableSource[],
  entities = ENTITIES,
  knownOther = KNOWN_OTHER,
) {
  return buildComparisonRows(entities, sources, { genreTerms: ["福利厚生"], knownOtherCompanies: knownOther });
}
function rowOf(rows: ReturnType<typeof rowsFrom>, name: string) {
  return rows.find((row) => row.name === name);
}

/** Relo with a contested alias, for the machinery B11–B13 exercise. */
function reloWithContested(dedicatedSourceIds: string[], dedicatedSourceOrigins?: Record<string, "contested_only" | "plain_alias">) {
  return ENTITIES.map((entity) => entity.key === "relo"
    ? {
      ...entity,
      aliases: ["ライフサポート倶楽部", "福利厚生倶楽部"],
      contestedAliases: ["ライフサポート倶楽部"],
      dedicatedSourceIds,
      ...(dedicatedSourceOrigins ? { dedicatedSourceOrigins } : {}),
    }
    : entity);
}

describe("§100 round 4 — contested origin and provider phrases (B11–B16)", () => {
  it("B11: BIZee shape — provider phrase plus contested title, nothing binds to Relo", () => {
    const rows = rowsFrom([{
      id: "S4",
      title: "ライフサポート倶楽部の料金プランと契約条件",
      url: "https://bizee.jp/business-service/life-support-club-detail",
      excerpt: "ライフサポート倶楽部は、リソルライフサポート株式会社が提供する総合的な福利厚生パッケージサービスです。基本プランはSMILE 500円／STANDARD 600円〜／PREMIUM 800円〜の3段階です。ライフサポート倶楽部の特徴は、リソルグループの施設と組み合わせた福利厚生です。",
    }], reloWithContested(["S4"], { S4: "contested_only" }));
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price).toBeNull();
    expect(relo?.feature).toBeNull();
  });

  it("B12: contested title alone, no provider phrase — still binds to nobody", () => {
    const rows = rowsFrom([{
      id: "S4",
      title: "ライフサポート倶楽部の料金プランと契約条件",
      url: "https://bizee.jp/business-service/life-support-club-detail",
      excerpt: "ライフサポート倶楽部は月額500円から利用できます。ライフサポート倶楽部の特徴は、全国の提携施設の多さです。",
    }], reloWithContested(["S4"]));
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price).toBeNull();
    expect(relo?.feature).toBeNull();
  });

  it("B13: bare provider name (no 株式会社) voids the contested binding", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "福利厚生倶楽部の料金プラン",
      url: "https://www.reloclub.jp/guide",
      excerpt: "ライフサポート倶楽部は、リソルライフサポートが提供する総合的な福利厚生パッケージサービスです。ライフサポート倶楽部は月額500円から利用できます。",
    }], reloWithContested(["S1"], { S1: "plain_alias" }));
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price).toBeNull();
    expect(relo?.feature).toBeNull();
  });

  it("B14: Relo's own 福利厚生倶楽部 description is adopted", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "福利厚生倶楽部のご案内",
      url: "https://www.reloclub.jp/guide",
      excerpt: "福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さと会員特典です。福利厚生倶楽部の料金は従業員1人あたり月額数百円からです。",
    }], ENTITIES.map((entity) => entity.key === "relo" ? { ...entity, dedicatedSourceIds: ["S1"] } : entity));
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.feature?.text).toContain("優待メニューの多さ");
    // Seventh design: a digit-less range is not a price
    // component, so the fee cell stays empty.
    expect(relo?.price).toBeNull();
  });

  it("B15: a partnership mention does not void the company's own sentences", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "WELBOXのご案内",
      url: "https://www.ewel.co.jp/service/",
      excerpt: "WELBOXの特徴は、健康支援メニューの充実とストレスチェックの実施支援です。当社はY株式会社が提供する健診サービスと連携しています。",
    }], ENTITIES.map((entity) => entity.key === "ewel" ? { ...entity, dedicatedSourceIds: ["S1"] } : entity));
    const ewel = rowOf(rows, "イーウェル");
    expect(ewel?.feature?.text).toContain("健康支援");
    expect(ewel?.feature?.text ?? "").not.toContain("健診サービス");
  });

  it("B16: the official digit-less range is not a price component (seventh design)", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "福利厚生倶楽部のご案内",
      url: "https://www.reloclub.jp/guide",
      excerpt: "福利厚生倶楽部の料金は、従業員1人あたり月額数百円からです。福利厚生倶楽部の特徴は、全国の提携施設の多さです。",
    }], ENTITIES.map((entity) => entity.key === "relo" ? { ...entity, dedicatedSourceIds: ["S1"] } : entity));
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.priceKind).toBe("none");
    expect(relo?.price).toBeNull();
  });

  it("B17: the bizresearch table's 350円 row never reaches Relo (seventh design: 数百円〜 is not a component)", () => {
    const rows = rowsFrom([{
      id: "S6",
      title: "福利厚生サービス比較6選",
      url: "https://bizresearch.net/blog/article/152",
      excerpt: "サービス ｜ 運営会社 ｜ 料金（公式の記載） ｜ 条件など ｜ 福利厚生倶楽部 ｜ 株式会社リロクラブ ｜ 1名あたり月額「数百円〜」（人数区分とコースで決定） ｜ 法人なら1名から契約可能 ｜ ライフサポート倶楽部 ｜ リソルライフサポート株式会社 ｜ 基本料金 1名あたり月額350円（税別・2024年11月の発表時点） ｜ 現在の料金は公式サイトで確認",
    }]);
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price).toBeNull();
    expect(relo?.price?.text ?? "").not.toContain("350円");
    for (const row of rows) {
      expect(row.price?.text ?? "").not.toContain("350円");
    }
  });
});

describe("§100 round 4 — markdown debris (D1–D4)", () => {
  it("D1: BOXIL shape — a link remnant and heading mark leave no debris in the cell", () => {
    // The BOXIL page is Benefit One's dedicated source (its
    // per-company search returned it). The price sentence names
    // the service, so it binds by name — the debris was at the
    // unit's edge, in front of the sentence, not in the
    // sentence's naming.
    const rows = rowsFrom([{
      id: "S1",
      title: "ベネフィット・ステーションの料金",
      url: "https://boxil.jp/service/welfare/",
      excerpt: "ベネフィット・ステーションの料金プラン] ## ベネフィット・ステーションは月額1,000円から利用できます。\nベネフィット・ステーションの特徴は、旅行・レジャーのメニューが豊富です。",
    }], ENTITIES.map((entity) => entity.key === "benefit-one" ? { ...entity, dedicatedSourceIds: ["S1"] } : entity));
    const benefitOne = rowOf(rows, "ベネフィット・ワン");
    expect(benefitOne?.price?.text).toContain("月額1,000円");
    expect(benefitOne?.price?.text ?? "").not.toContain("]");
    expect(benefitOne?.price?.text ?? "").not.toContain("#");
    expect(benefitOne?.feature?.text).toContain("旅行・レジャー");
  });

  it("D2: a heading line plus a body line — the cell is the body only", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "ベネフィット・ステーションの料金",
      url: "https://example.com/benefit-one",
      excerpt: "## ベネフィット・ステーションの料金\nベネフィット・ステーションは月額1,000円から利用できます。特徴は、旅行・レジャーのメニューが豊富です。",
    }]);
    const benefitOne = rowOf(rows, "ベネフィット・ワン");
    expect(benefitOne?.price?.text).toContain("月額1,000円");
    expect(benefitOne?.feature?.text).toContain("旅行・レジャー");
    expect(benefitOne?.feature?.text ?? "").not.toContain("##");
    expect(benefitOne?.feature?.text ?? "").not.toContain("ベネフィット・ステーションの料金");
  });

  it("D3: a price stated in the heading alone is adopted", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "福利厚生倶楽部の料金",
      url: "https://www.reloclub.jp/guide",
      excerpt: "## 月額500円から\n福利厚生倶楽部の特徴は、全国の提携施設の多さです。",
    }], ENTITIES.map((entity) => entity.key === "relo" ? { ...entity, dedicatedSourceIds: ["S1"] } : entity));
    const relo = rowOf(rows, "リロクラブ");
    expect(relo?.price?.text).toContain("月額500円");
    expect(relo?.price?.text ?? "").not.toContain("#");
  });

  it("D4: a trailing 、[S4] citation marker is not trimmed", () => {
    const rows = rowsFrom([{
      id: "S1",
      title: "ベネフィット・ステーションの料金",
      url: "https://example.com/benefit-one",
      excerpt: "ベネフィット・ステーションは月額1,000円から利用できます、[S4]。特徴は、旅行・レジャーのメニューが豊富です。",
    }]);
    const benefitOne = rowOf(rows, "ベネフィット・ワン");
    // Seventh design: the cell is generated from the fact;
    // the marker stays in the evidence chain, not the cell.
    expect(benefitOne?.price?.text).toBe("月額1,000円〜");
    expect(benefitOne?.price?.evidence).toContain("月額1,000円から");
  });
});

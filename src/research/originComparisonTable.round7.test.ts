import { describe, expect, it} from "vitest";
import {
buildComparisonRows,
createComparisonBuildDiagnostics,
featureCellShapeOk,
priceCellMatchesKind,
validateComparisonTableDelivery,
type ComparisonTableEntityInput,
type ComparisonTableSource,
} from "./originComparisonTable.js";
import {
comparisonGenreTerms,
comparisonKnownExternalCompanies,
ORIGIN_COMPARISON_REGISTRY,
} from "../search/originComparisonRegistry.js";
import { comparisonEntityKey} from "../search/originComparisonDiscovery.js";

// Seventh design acceptance (register §100 round 7, Claude
// advice corpus): the PRODUCTION round-7 cell texts are fixed
// fixtures. Price cells are generated from PriceFacts; source
// prose never enters a cell.
const GENRE = "福利厚生サービス";
const OPTIONS = {
genreTerms: comparisonGenreTerms(GENRE),
knownOtherCompanies: comparisonKnownExternalCompanies(GENRE),
};
function welfareEntity(name: string, dedicatedSourceIds: string[]): ComparisonTableEntityInput {
const company = ORIGIN_COMPARISON_REGISTRY[0]!.companies.find((c) => c.name === name)!;
return {
name: company.name,
key: comparisonEntityKey(company.name),
dedicatedSourceIds,
aliases: company.aliases,
officialDomains: company.officialDomains,
};
}

// Production Q1-cont / X1 (S1, Orico partner page).
const ORICO_SOURCE: ComparisonTableSource = {
id: "S1",
title: "福利厚生サービス「ベネフィット・ステーション」｜ビジネスカードのオリコ",
url: "https://www.orico.co.jp/business/creditcard/service/benefitstation",
excerpt: [
"月額1,000円/名(定価1,200円) 福利厚生パッケージ「ベネフィット・ステーション」 利用促進サービス(5000ベネポ付) 健康支援サービス 教育研修サービス 得々プラン 国内最大のメニュー数・会員数を誇るベネフィット・ステーションに、健康支援のサービスが付帯したプラン。",
"検索 福利厚生サービス「ベネフィット・ステーション」 充実した福利厚生制度を優待価格で導入 株式会社ベネフィット・ワンとの提携により、ビジネスカード契約者さまに対して、福利厚生サービス「ベネフィット・ステーション」をオリコ優待価格にてご提供いたします。",
].join("\n"),
};

describe("§100 round 7 acceptance (production corpus)", () => {
it("A: a partner page's price fills no general price cell, and its nav-headed feature is rejected", () => {
const diagnostics = createComparisonBuildDiagnostics();
const rows = buildComparisonRows([welfareEntity("ベネフィット・ワン", ["S1"])], [ORICO_SOURCE], {...OPTIONS, diagnostics});
expect(rows[0]!.price).toBeNull();
expect(rows[0]!.feature).toBeNull();
expect(diagnostics.priceRejections["ベネフィット・ワン"]?.["partner-scope"]).toBeGreaterThanOrEqual(1);
});

it("A runner-up: with the partner page voided, the official digit statement is adopted as a generated cell", () => {
const official: ComparisonTableSource = {
id: "S2",
title: "ベネフィット・ステーションの料金",
url: "https://www.benefit-one.co.jp/service/benefit-station/price",
excerpt: "ベネフィット・ステーションの月額料金は1,000円/名（税別）です。導入実績は国内最大級です。",
};
const rows = buildComparisonRows(
[welfareEntity("ベネフィット・ワン", ["S1", "S2"])],
[ORICO_SOURCE, official],
OPTIONS,
);
expect(rows[0]!.price?.text).toBe("月額料金1,000円/1名（税別）");
expect(rows[0]!.price?.fact?.provenance).toBe("official");
expect(validateComparisonTableDelivery(rows.filter((r) => r.price || r.feature), [ORICO_SOURCE, official]).ok).toBe(true);
});

it("B: the Relo title fragment never becomes a feature cell; a real feature sentence is the runner-up", () => {
const fragmentOnly: ComparisonTableSource = {
id: "S4",
title: "リロの婚活（ベルブライド） - 福利厚生倶楽部（リロクラブ | RELO CLUB）",
url: "https://www.fukuri.jp/lp/search/5058466.html",
excerpt: "リロクラブの会員は全国の提携施設を優待価格で利用できます。",
};
const rows = buildComparisonRows([welfareEntity("リロクラブ", ["S4"])], [fragmentOnly], OPTIONS);
expect(rows[0]!.feature?.text).toContain("優待価格で利用できます");
expect(featureCellShapeOk("リロの婚活(ベルブライド) - 福利厚生倶楽部(リロクラブ")).toBe(false);
});

it("B: a digit-less range in a rival's article binds to nobody — not even as the rival-subject page's guest mention", () => {
const bizee: ComparisonTableSource = {
id: "S6",
title: "WELBOX（ウェルボックス）の料金と契約条件｜月額300〜600円・25名分の最低費用・実績精算を公式情報で確認 | BIZee",
url: "https://bizee.jp/business-service/welbox-detail",
excerpt: [
"他社との比較では、リロクラブは「月額は1会員あたり数百円台から」の目安表示となっています。",
"WELBOXの料金は月額300円から600円です。",
].join("\n"),
};
const rows = buildComparisonRows(
[welfareEntity("リロクラブ", ["S6"]), welfareEntity("イーウェル", ["S6"])],
[bizee],
OPTIONS,
);
const relo = rows.find((r) => r.name === "リロクラブ")!;
const ewell = rows.find((r) => r.name === "イーウェル")!;
expect(relo.price).toBeNull();
expect(ewell.price?.text).toBe("月額300〜600円");
});

it("B collision: the same band stated for WELBOX inside Relo's own comparison article is voided for Relo", () => {
const reloArticle: ComparisonTableSource = {
id: "S7",
title: "福利厚生倶楽部の料金プラン",
url: "https://www.reloclub.jp/relotimes/article/13561",
excerpt: [
"WELBOXの月会費は1人あたり300〜600円です。",
"月会費1人あたり300〜600円(税別・従業員規模別)。",
].join("\n"),
};
const diagnostics = createComparisonBuildDiagnostics();
const rows = buildComparisonRows(
[welfareEntity("リロクラブ", ["S7"]), welfareEntity("イーウェル", [])],
[reloArticle],
{...OPTIONS, diagnostics},
);
const relo = rows.find((r) => r.name === "リロクラブ")!;
const ewell = rows.find((r) => r.name === "イーウェル")!;
expect(ewell.price?.text).toBe("月会費300〜600円（1人あたり）");
expect(relo.price).toBeNull();
expect(diagnostics.priceRejections["リロクラブ"]?.["collision"]).toBeGreaterThanOrEqual(1);
});

it("C: the Ewell hero block yields only the fee fact — no statistics, no navigation text", () => {
const hero: ComparisonTableSource = {
id: "S1",
title: "福利厚生サービス「WELBOX」 │ サービス情報",
url: "https://www.ewel.co.jp/products/welbox",
excerpt: "導入団体継続率96%・サービス利用者数500万人、月会費1人あたり300円〜 HOME サービス情報 福利厚生サービス「WELBOX」 充実した福利厚生を目指すなら パッケージサービス『WELBOX』",
};
const rows = buildComparisonRows([welfareEntity("イーウェル", ["S1"])], [hero], OPTIONS);
expect(rows[0]!.price?.text).toBe("月会費300円〜（1人あたり）");
});

it("C: SIM prose decomposes into plan tiers; the recommendation prose is discarded", () => {
const linemo: ComparisonTableEntityInput = {
name: "LINEMO",
key: comparisonEntityKey("LINEMO"),
dedicatedSourceIds: ["S3"],
aliases: ["LINEMO", "ラインモ"],
officialDomains: ["linemo.jp"],
};
const source: ComparisonTableSource = {
id: "S3",
title: "外国人でも契約できるSIMカード！LINEMOの契約方法と本人確認のポイント",
url: "https://japanlifesupport.com/internet/linemo.html",
excerpt: "LINEMOは通信データ容量3GBで月額990円、10GBで月額2,090円とリーズナブルな価格を実現しており、LINEアプリの通話やトークをよく利用する外国人の方におすすめ。（税込）",
};
const rows = buildComparisonRows([linemo], [source], {
genreTerms: comparisonGenreTerms("格安SIM"),
knownOtherCompanies: comparisonKnownExternalCompanies("格安SIM"),
});
expect(rows[0]!.price?.text).toBe("月額990円（3GB）／2,090円（10GB）（税込）");
expect(rows[0]!.price?.fact?.tiers).toHaveLength(2);
});

it("C: a demerit list never fills the feature cell", () => {
const linemo: ComparisonTableEntityInput = {
name: "LINEMO",
key: comparisonEntityKey("LINEMO"),
dedicatedSourceIds: ["S5"],
aliases: ["LINEMO", "ラインモ"],
officialDomains: ["linemo.jp"],
};
const source: ComparisonTableSource = {
id: "S5",
title: "LINEMOベストプランの評判とデメリット＆料金プランまとめ",
url: "https://kakuyasu-sim.jp/linemo",
excerpt: "LINEMOのデメリットは、オンライン契約のみ、対面サポートや電話サポートなし、格安SIMの中ではそこまで安くない、スマホ販売なしなど。LINEMOはLINEアプリのデータ通信がカウントフリーになる特典があります。",
};
const rows = buildComparisonRows([linemo], [source], {
genreTerms: comparisonGenreTerms("格安SIM"),
knownOtherCompanies: comparisonKnownExternalCompanies("格安SIM"),
});
expect(rows[0]!.feature?.text).toContain("カウントフリー");
expect(rows[0]!.feature?.text).not.toContain("デメリット");
});

it("canonical forms: quote renders as 要問合せ, free renders as the fee noun + 無料", () => {
const ewell: ComparisonTableSource = {
id: "S1",
title: "WELBOXの料金",
url: "https://www.ewel.co.jp/products/welbox/price",
excerpt: "WELBOXの料金はお問い合わせください。導入費用は無料です。",
};
const rows = buildComparisonRows([welfareEntity("イーウェル", ["S1"])], [ewell], OPTIONS);
// The amount pass finds nothing; the free pass precedes
// the quote pass in tier order.
expect(rows[0]!.price?.text).toBe("導入費用無料");
const quoteOnly: ComparisonTableSource = {
...ewell,
excerpt: "WELBOXの料金はお問い合わせください。",
};
const quoteRows = buildComparisonRows([welfareEntity("イーウェル", ["S1"])], [quoteOnly], OPTIONS);
expect(quoteRows[0]!.priceKind).toBe("quote");
expect(quoteRows[0]!.price?.text).toBe("要問合せ");
expect(priceCellMatchesKind("quote", "要問合せ")).toBe(true);
});

it("a digit-less official range no longer becomes a fact (seventh design: unverifiable expressions are not components)", () => {
const reloOfficial: ComparisonTableSource = {
id: "S1",
title: "福利厚生倶楽部の料金",
url: "https://www.reloclub.jp/price",
excerpt: "福利厚生倶楽部の月額料金は1名あたり数百円からです。",
};
const diagnostics = createComparisonBuildDiagnostics();
const rows = buildComparisonRows([welfareEntity("リロクラブ", ["S1"])], [reloOfficial], {...OPTIONS, diagnostics});
expect(rows[0]!.price).toBeNull();
expect(diagnostics.priceRejections["リロクラブ"]?.["vague-no-digit"]).toBeGreaterThanOrEqual(1);
});
});

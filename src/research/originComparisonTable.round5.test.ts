import { describe, expect, it} from "vitest";
import {
buildComparisonRows,
createComparisonBuildDiagnostics,
partitionComparisonRows,
priceCellMatchesKind,
renderComparisonShortfallAnswer,
validateComparisonTableDelivery,
type ComparisonTableEntityInput,
type ComparisonTableRow,
type ComparisonTableSource,
} from "./originComparisonTable";
import {
comparisonGenreTerms,
comparisonKnownExternalCompanies,
ORIGIN_COMPARISON_REGISTRY,
} from "../search/originComparisonRegistry";
import { comparisonEntityKey} from "../search/originComparisonDiscovery";

// Register §100 fifth design (2026-12-08, Claude advice):
// acceptance tests — acquisition (rows appear when the
// material grounds them) AND invariants (every cell is a
// contiguous substring of its cited source and satisfies its
// item judgment; a named company always appears as a row or
// an exclusion), over the production round-5 shapes and the
// advice's poison inputs.

const GENRE = "福利厚生サービス";

function entities(dedicated: Record<string, string[]> = {}): ComparisonTableEntityInput[] {
return ORIGIN_COMPARISON_REGISTRY[0]!.companies.map((company) => ({
name: company.name,
key: comparisonEntityKey(company.name),
dedicatedSourceIds: dedicated[company.name]?? [],
aliases: company.aliases,
officialDomains: company.officialDomains,
}));
}

const OPTIONS = {
genreTerms: comparisonGenreTerms(GENRE),
knownOtherCompanies: comparisonKnownExternalCompanies(GENRE),
};

function flat(text: string): string {
return text.normalize("NFKC").replace(/\s+/g, " ").replace(/\|/g, "｜").trim();
}

function expectInvariants(rows: ComparisonTableRow[], sources: ComparisonTableSource[]) {
const byId = new Map(sources.map((source) => [source.id, source]));
const { complete, exclusions} = partitionComparisonRows(rows);
// Every entity appears as a row or an exclusion.
expect(new Set([...complete.map((row) => row.name),...exclusions.map((e) => e.name)]))
.toEqual(new Set(rows.map((row) => row.name)));
for (const row of complete) {
for (const cell of [row.price, row.feature]) {
if (!cell) continue;
const source = byId.get(cell.sourceId);
expect(source).toBeDefined();
// Contiguous substring of the cited source (title or
// excerpt, NFKC-folded and flattened as the builder does),
// modulo the ellipsis cut markers and the tax annotation.
// Seventh design: a generated price cell is validated at
// its evidence substring; a feature cell stays verbatim.
const body = (cell.evidence ?? cell.text).replace(/^…/, "").replace(/…$/, "").replace(/（(?:税込|税別|税抜)）$/, "");
expect(flat(source!.title).includes(body) || flat(source!.excerpt).includes(body)).toBe(true);
}
// The price cell itself states a price of its kind.
expect(priceCellMatchesKind(row.priceKind, row.price!.text.replace(/(（(?:税込|税別|税抜|第三者記事の目安)）)+$/, ""))).toBe(true);
}
return { complete, exclusions};
}

const JITSUZO_DEEP: ComparisonTableSource = {
id: "S1",
title: "福利厚生代行おすすめ14選〖2026年・比較表付き〗料金相場と選び方も解説｜ジツゾウ",
url: "https://jitsuzo.jp/categories/backoffice-daiko/articles/fukuri-kosei-daiko-osusume/",
excerpt: [
"### ベネフィット・ステーション",
"| 運営会社 | 株式会社ベネフィット・ワン（東京都新宿区、1996年設立） |",
"| 頼める内容（型） | 総合福利厚生（宿泊・グルメ・レジャー・ショッピング・学習・育児・介護など140万件以上の優待）／健康支援／毎年5,000ポイントの付与（プランによる）／カフェテリアプラン |",
"| 料金 | 従業員1名につき月額1,000円～ 契約期間は1年間の自動更新 |",
"ベネフィット・ステーションは、株式会社ベネフィット・ワンが提供する総合福利厚生のサービスです。",
"### 福利厚生倶楽部",
"| 運営会社 | 株式会社リロクラブ（東京都新宿区、2001年設立） |",
"| 頼める内容（型） | パッケージ型の優待（余暇・日常・健康・学習。宿泊・レジャー・グルメ・スポーツクラブ・一時保育補助・介護補助・eラーニングなど）／カフェテリアプラン |",
"| 料金 | 月額は1会員あたり数百円台から （コースグレード・従業員規模・オプションで決まる） 初期費用はお問い合わせでご確認ください |",
"福利厚生倶楽部は、株式会社リロクラブが運営する法人・団体向けの福利厚生アウトソーシングのサービスです。従業員とその家族が、会員証1枚で宿泊やレジャー、飲食店、映画館、スポーツクラブなどを割引・優待価格で使えます。",
"### WELBOX",
"| 運営会社 | 株式会社イーウェル（東京都千代田区、2000年設立） |",
"| 頼める内容（型） | パッケージ型（宿泊約43,000施設・飲食約84,000店舗など全国約180万件の優待、育児・介護の補助）／利用実績ダッシュボード |",
"| 料金 | 初期導入費用：1,000名未満50,000円/社、1,000名以上100,000円/社 運用費用（1人あたり月額・税別）：100名未満600円、100名以上〜1,000名未満500円、1,000名以上〜5,000名未満400円、5,000名以上300円 |",
"WELBOXは、株式会社イーウェルが提供するパッケージ型の福利厚生サービスです。",
].join("\n"),
};

const BIZEE_WELBOX: ComparisonTableSource = {
id: "S2",
title: "WELBOX（ウェルボックス）の料金と契約条件｜月額300〜600円・25名分の最低費用・実績精算を公式情報で確認 | BIZee",
url: "https://bizee.jp/business-service/welbox-detail",
excerpt: "WELBOXは会社がパッケージを契約して従業員が優待を自由に使う形、カフェテリアプランは会社がポイント（補助枠）を付与して従業員がその枠内で選ぶ形です。\n見積書・請求書の名義と一致するか確認する 設立,2000年10月2日,WELBOXのサービス開始は2001年度と沿革に記載 資本金,499,992,500円,2010年度に増資して現在額 従業員数,1,096名（2026年4月現在）,運用代行と対応センターを自社で持つ規模を有し、月額料金は1人あたり300円から600円です。",
};

describe("§100 round 5 acceptance: acquisition and invariants", () => {
it("acquires all three rows from a deep per-company article and keeps every invariant", () => {
const rows = buildComparisonRows(entities(), [JITSUZO_DEEP], OPTIONS);
const { complete, exclusions} = expectInvariants(rows, [JITSUZO_DEEP]);
// Seventh design: Relo's only fee statement in the article
// is digit-less （数百円台から), which is not a component.
expect(complete.map((row) => row.name)).toEqual(["ベネフィット・ワン", "イーウェル"]);
expect(exclusions).toEqual([{ name: "リロクラブ", reason: "fee"}, { name: "JTBベネフィット", reason: "fee"}]);
expect(validateComparisonTableDelivery(complete, [JITSUZO_DEEP])).toEqual({ ok: true, reason: "ok"});
});

it("an unrelated added document never reduces the rows (variation)", () => {
const unrelated: ComparisonTableSource = {
id: "S9",
title: "明日の天気と週末の行楽情報",
url: "https://example.jp/weather",
excerpt: "明日は全国的に晴れで、行楽日和になるでしょう。料金は月額500円の有料プランもあります。",
};
const before = partitionComparisonRows(buildComparisonRows(entities(), [JITSUZO_DEEP], OPTIONS)).complete;
const after = partitionComparisonRows(buildComparisonRows(entities(), [JITSUZO_DEEP, unrelated], OPTIONS)).complete;
expect(after.map((row) => row.name)).toEqual(before.map((row) => row.name));
});

it("defect B poison: the fee glued to a company-overview block is shown, the overview is not", () => {
const rows = buildComparisonRows(entities({ "イーウェル": ["S2"]}), [BIZEE_WELBOX], OPTIONS);
const ewel = rows.find((row) => row.name === "イーウェル");
expect(ewel?.priceKind).toBe("amount");
expect(ewel?.price?.text).toContain("月額料金300〜600円");
expect(ewel?.price?.text).not.toContain("資本金");
expect(ewel?.price?.text).not.toContain("設立");
const { complete} = expectInvariants(rows, [BIZEE_WELBOX]);
expect(complete.map((row) => row.name)).toEqual(["イーウェル"]);
});

it("B2: an overview block alone never fills a price cell (its capital figure is not a fee)", () => {
const overviewOnly: ComparisonTableSource = {
id: "S1",
title: "WELBOXの会社概要 | BIZee",
url: "https://bizee.jp/business-service/welbox-detail",
excerpt: "会社名,株式会社イーウェル 設立,2000年10月2日 資本金,499,992,500円 従業員数,1,096名（2026年4月現在） 所在地,東京都千代田区",
};
const rows = buildComparisonRows(entities({ "イーウェル": ["S1"]}), [overviewOnly], OPTIONS);
const ewel = rows.find((row) => row.name === "イーウェル");
expect(ewel?.priceKind).toBe("none");
expect(ewel?.price).toBeNull();
});

it("B1 at the gate: a hand-built row whose fee cell is an overview fragment fails as cell-shape-failed", () => {
const rows: ComparisonTableRow[] = [
{
name: "イーウェル",
priceKind: "amount",
price: { text: "見積書・請求書の名義と一致するか確認する 設立,2000年10月2日,WELBOXのサービス開始は2001年度と沿革に記載 資本金,499,992,500円,2010年度に増資して現在額 従業員数,1,096名（2026年4月現在）,運用代行と対応センターを自社で持つ規模…", sourceId: "S2"},
feature: { text: "WELBOXは会社がパッケージを契約して従業員が優待を自由に使う形です。", sourceId: "S2"},
},
];
expect(validateComparisonTableDelivery(rows, [BIZEE_WELBOX])).toEqual({ ok: false, reason: "cell-shape-failed"});
});

it("condition clauses survive match-centred clipping (poison: condition cut-off)", () => {
const longPreamble = "このプランは全国の拠点で働く従業員を対象として設計されており、導入にあたっては人事部門との調整や社内への周知、就業規則との整合確認など複数の手順を踏む必要があるため、申し込みから利用開始までには一定の期間を見込むことが推奨されています。";
const source: ComparisonTableSource = {
id: "S1",
title: "福利厚生倶楽部の料金プラン",
url: "https://example.jp/relo-price",
excerpt: `${longPreamble}従業員数が100名未満の場合、福利厚生倶楽部の月額料金は1人あたり600円です。福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さです。`,
};
const rows = buildComparisonRows(entities(), [source], OPTIONS);
const relo = rows.find((row) => row.name === "リロクラブ");
expect(relo?.price?.text).toContain("従業員数が100名未満の場合");
expect(relo?.price?.text).toContain("月額料金600円");
});

it("member-price poison: an end-user member discount is not the company's fee", () => {
const source: ComparisonTableSource = {
id: "S1",
title: "福利厚生倶楽部の会員向け特典",
url: "https://example.jp/relo-member",
excerpt: "福利厚生倶楽部の会員は、会員価格800円で映画チケットを購入できます。福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さです。",
};
const rows = buildComparisonRows(entities(), [source], OPTIONS);
const relo = rows.find((row) => row.name === "リロクラブ");
expect(relo?.priceKind).toBe("none");
expect(relo?.feature?.text).toContain("優待メニュー");
});

it("a nav fragment on a roundup never fills the quote tier (poison: 料金 お問い合わせ）", () => {
const source: ComparisonTableSource = {
id: "S1",
title: "福利厚生サービスの比較まとめ",
url: "https://example.jp/roundup",
excerpt: "料金 お問い合わせ アクセス 会社概要\n福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さです。",
};
const rows = buildComparisonRows(entities(), [source], OPTIONS);
const relo = rows.find((row) => row.name === "リロクラブ");
expect(relo?.priceKind).toBe("none");
});

it("an excerpt joining two companies with … keeps each statement with its own company", () => {
const source: ComparisonTableSource = {
id: "S1",
title: "福利厚生サービスの料金比較",
url: "https://example.jp/fees",
excerpt: "福利厚生倶楽部の料金は従業員1人あたり月額数百円からです。…ベネフィット・ステーションの料金は月額1,000円から利用できます。福利厚生倶楽部の特徴は、全国の提携施設で使える優待メニューの多さです。ベネフィット・ステーションの特徴は、旅行・レジャーのメニューが豊富です。",
};
const rows = buildComparisonRows(entities(), [source], OPTIONS);
const { complete} = expectInvariants(rows, [source]);
// Relo's fee here is digit-less: excluded under the
// seventh design; the …-join still keeps B-One's own
// statement with B-One.
expect(complete.map((row) => row.name)).toEqual(["ベネフィット・ワン"]);
expect(complete.find((row) => row.name === "ベネフィット・ワン")?.price?.text).toContain("1,000円");
});

it("NFKC: full-width service names and amounts bind and fold", () => {
const source: ComparisonTableSource = {
id: "S1",
title: "ＷＥＬＢＯＸの料金と特徴",
url: "https://example.jp/welbox",
excerpt: "ＷＥＬＢＯＸの料金は1人あたり月額３００円から６００円です。ＷＥＬＢＯＸの特徴は、健康支援メニューの充実です。",
};
const rows = buildComparisonRows(entities(), [source], OPTIONS);
const ewel = rows.find((row) => row.name === "イーウェル");
expect(ewel?.priceKind).toBe("amount");
expect(ewel?.price?.text).toContain("300〜600円");
expect(ewel?.feature?.text).toContain("健康支援メニュー");
});

it("half-width middle dot in a service name still binds (NFKC)", () => {
const source: ComparisonTableSource = {
id: "S1",
title: "ベネフィット･ステーションの料金",
url: "https://example.jp/benefit",
excerpt: "ベネフィット･ステーションは月額1,000円から利用できます。ベネフィット･ステーションの特徴は、旅行・レジャーのメニューが豊富です。",
};
const rows = buildComparisonRows(entities(), [source], OPTIONS);
const benefit = rows.find((row) => row.name === "ベネフィット・ワン");
expect(benefit?.priceKind).toBe("amount");
expect(benefit?.feature).not.toBeNull();
});

it("diagnostics: the shallow production shape records zero bound units for the dropped companies", () => {
const shallow: ComparisonTableSource = {
id: "S1",
title: "福利厚生代行おすすめ14選｜ジツゾウ",
url: "https://jitsuzo.jp/x",
excerpt: "福利厚生代行は、優待・ポイント・食事補助などの用意と運用を外部のサービスに任せる仕組みで、パッケージ型・カフェテリアプラン・特化型の3つに分かれること が分かる",
};
const diagnostics = createComparisonBuildDiagnostics();
buildComparisonRows(entities({ "イーウェル": ["S2"]}), [shallow, BIZEE_WELBOX], {...OPTIONS, diagnostics});
expect(diagnostics.boundCounts["リロクラブ"]).toBe(0);
expect(diagnostics.boundCounts["ベネフィット・ワン"]).toBe(0);
expect((diagnostics.bindingRejections["リロクラブ"]?.["unbound-source"]?? 0)).toBeGreaterThan(0);
});

it("shortfall answer: named companies, one survivor — prose with reasons, never a table", () => {
const rows = buildComparisonRows(entities({ "イーウェル": ["S2"]}), [BIZEE_WELBOX], OPTIONS);
const { complete, exclusions} = partitionComparisonRows(rows);
const answer = renderComparisonShortfallAnswer(complete, exclusions, [BIZEE_WELBOX], "ja");
expect(answer).toContain("比較表を作成できませんでした");
expect(answer).toContain("イーウェル");
expect(answer).toContain("リロクラブについては");
expect(answer).not.toContain("| 会社 | 料金 | 特徴 |");
});
});

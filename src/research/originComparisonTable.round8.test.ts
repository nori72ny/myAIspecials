import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  createComparisonBuildDiagnostics,
  renderComparisonTableAnswer,
  sanitizeComparisonRowsForDelivery,
  stripLeadingHeadingChunks,
  validateComparisonTableDelivery,
  verifiedComparisonSources,
  type ComparisonTableEntityInput,
  type ComparisonTableRow,
  type ComparisonTableSource,
} from "./originComparisonTable.js";
import { comparisonCatalogForCompanies, WELFARE_SERVICE_CATALOG } from "./originComparisonCatalog.js";
import {
  extractBareComparisonEnumeration,
  extractOriginUnnamedEnumeration,
} from "../search/originSearchClassifier.js";
import {
  comparisonGenreTerms,
  comparisonKnownExternalCompanies,
  ORIGIN_COMPARISON_REGISTRY,
} from "../search/originComparisonRegistry.js";
import { comparisonEntityKey } from "../search/originComparisonDiscovery.js";

// Eighth design regression corpus (register §100 round 8):
// the defect materials of production rounds 3–8, FIXED as
// question-independent fixtures (material + expectation).
// Every change to the comparison pipeline must pass this
// corpus before it goes to production re-measurement. The
// metrics are cell-level: mis-attributed cells, fabricated
// cells, and format-violating cells must all be 0.
const GENRE = "福利厚生サービス";
const OPTIONS = {
  genreTerms: comparisonGenreTerms(GENRE),
  knownOtherCompanies: comparisonKnownExternalCompanies(GENRE),
};
const CATALOG_OPTIONS = { ...OPTIONS, catalog: WELFARE_SERVICE_CATALOG };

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

function withVerified(
  entities: ComparisonTableEntityInput[],
  sources: ComparisonTableSource[],
): ComparisonTableSource[] {
  return [...sources, ...verifiedComparisonSources(entities, WELFARE_SERVICE_CATALOG)];
}

/** Cell-level defect metrics for one built table. */
function defectCells(rows: ComparisonTableRow[], forbidden: Record<string, string[]>): number {
  let defects = 0;
  for (const row of rows) {
    for (const token of forbidden[row.name] ?? []) {
      if (row.price?.text.includes(token)) defects += 1;
      if (row.feature?.text.includes(token)) defects += 1;
    }
  }
  return defects;
}

// Round-8 production Q1-new S2: the adopter association's own
// page. The 750円 is the ASSOCIATION's membership fee; the
// company is named as one of three co-providers.
const HAPPYWORK_SOURCE: ComparisonTableSource = {
  id: "S2",
  title: "10/1(木)より『ベネフィット・ステーション』が始まります! | ハッピーワークいわき",
  url: "https://www.happywork-iwaki.com/2026/07/28/benefit-station",
  excerpt: [
    "この度、福利厚生サービスの見直しを行い、１０月１日よりベネフィット・ワンが運営する『ベネフィット・ステーション』を導入することとなりました。",
    "会費は変わらず１会員につき月額７５０円で、①ハッピーワークいわき・②全福センター・③ベネフィット・ワンの３つの団体にて提供する福利厚生サービスをご利用いただくことができ、これまでより更にお得となります！",
  ].join("\n"),
};
const EDENRED_SOURCE: ComparisonTableSource = {
  id: "S1",
  title: "ベネフィット・ワンとは？特徴・料金・メリットを解説｜エデンレッド",
  url: "https://edenred.jp/article/benefit-one",
  excerpt: "ベネフィット・ステーション カフェテリアプラン(選択型) ベネフィット・ワンは、140万件以上の優待メニューを備えた福利厚生サービスです。",
};

describe("§100 round 8 corpus — defect 1 (750円, another party's fee)", () => {
  it("with the catalog, the verified official plans fill the cell and 750 never appears", () => {
    const entities = [welfareEntity("ベネフィット・ワン", ["S1", "S2"]), welfareEntity("リロクラブ", []), welfareEntity("イーウェル", [])];
    const sources = withVerified(entities, [EDENRED_SOURCE, HAPPYWORK_SOURCE]);
    const rows = buildComparisonRows(entities, sources, CATALOG_OPTIONS);
    const benefit = rows.find((row) => row.name === "ベネフィット・ワン")!;
    expect(benefit.price?.text).toContain("1,050円");
    expect(benefit.price?.text).toContain("940円");
    expect(benefit.price?.fact?.bindingStrength).toBe("verified");
    const relo = rows.find((row) => row.name === "リロクラブ")!;
    expect(relo.price?.text).toContain("数百円から");
    expect(defectCells(rows, { "ベネフィット・ワン": ["750"], "リロクラブ": ["750"] })).toBe(0);
    expect(validateComparisonTableDelivery(rows, sources).ok).toBe(true);
  });

  it("without verified sources, the 750 fact is rejected as another party's fee", () => {
    const entities = [welfareEntity("ベネフィット・ワン", ["S1", "S2"])];
    const diagnostics = createComparisonBuildDiagnostics();
    const rows = buildComparisonRows(entities, [EDENRED_SOURCE, HAPPYWORK_SOURCE], { ...CATALOG_OPTIONS, diagnostics });
    expect(rows[0]!.price).toBeNull();
    expect(rows[0]!.priceMissing).toBe("PRICE_REJECTED_OTHER_PRODUCT");
    expect(diagnostics.priceRejections["ベネフィット・ワン"]?.["other-product"]).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.feature).not.toBeNull();
  });

  it("a sibling product's price is rejected even when the company is named", () => {
    const sibling: ComparisonTableSource = {
      id: "S3",
      title: "ベネフィット・ワンのサービス紹介",
      url: "https://example-media.jp/benefit-one-services",
      excerpt: "ベネフィット・ワンのスマートライフサポートは、月額750円で端末の修理費用を補償するサービスです。",
    };
    const entities = [welfareEntity("ベネフィット・ワン", ["S3"])];
    const rows = buildComparisonRows(entities, [sibling], CATALOG_OPTIONS);
    expect(rows[0]!.price).toBeNull();
    expect(rows[0]!.priceMissing).toBe("PRICE_REJECTED_OTHER_PRODUCT");
  });

  it("the verified record wins over a conflicting live third-party price", () => {
    const live: ComparisonTableSource = {
      id: "S4",
      title: "ベネフィット・ステーションの料金まとめ",
      url: "https://example-media.jp/benefit-price",
      excerpt: "ベネフィット・ステーションの料金は月額1,200円です。",
    };
    const entities = [welfareEntity("ベネフィット・ワン", ["S4"])];
    const sources = withVerified(entities, [live]);
    const rows = buildComparisonRows(entities, sources, CATALOG_OPTIONS);
    expect(rows[0]!.price?.text).toContain("1,050円");
    expect(rows[0]!.price?.text).not.toContain("1,200円");
  });

  it("a nameless fee on a roundup page is adopted only as a labelled reference value", () => {
    const roundup: ComparisonTableSource = {
      id: "S5",
      title: "福利厚生サービスの料金まとめ",
      url: "https://example-media.jp/welfare-roundup",
      excerpt: "ベネフィット・ワンを含む大手各社の月額料金は1,100円程度が相場です。",
    };
    const entities = [welfareEntity("ベネフィット・ワン", [])];
    const rows = buildComparisonRows(entities, [roundup], CATALOG_OPTIONS);
    // The sentence names the company but not the service, on a
    // multi-company page: weak binding, labelled as such.
    if (rows[0]!.price) {
      expect(rows[0]!.price.text).toContain("参考値");
      expect(rows[0]!.price.fact?.bindingStrength).toBe("weak");
    }
  });
});

// Round-8 production Q1-cont S5: the heading stack of the
// jinji-dx WELBOX page, plus the page's real feature prose.
const JINJI_DX_SOURCE: ComparisonTableSource = {
  id: "S5",
  title: "WELBOX（ウェルボックス）の特徴・料金・評判｜人事DX最強ナビ",
  url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
  excerpt: [
    "WELBOXのイメージ画像 WELBOXとは WELBOXの特徴・メリット WELBOXの特徴やメリットをご紹介します。",
    "WELBOXは従業員満足度向上から採用や定着支援まで、人事課題の解決をサポートする福利厚生サービスです。ログイン数や分野ごとの利用傾向を24時間365日確認できるダッシュボードを持ち、使われた分だけを精算して未利用分を企業へ返金する仕組みです。",
  ].join("\n"),
};

describe("§100 round 8 corpus — defect 2 (navigation fragment)", () => {
  it("the heading stack never becomes the feature cell; the real prose does", () => {
    const entities = [welfareEntity("イーウェル", ["S5"])];
    const rows = buildComparisonRows(entities, [JINJI_DX_SOURCE], CATALOG_OPTIONS);
    expect(rows[0]!.feature?.text).toContain("サポートする");
    expect(rows[0]!.feature?.text).not.toContain("イメージ画像");
    expect(rows[0]!.feature?.text).not.toContain("ご紹介します");
    expect(defectCells(rows, { "イーウェル": ["イメージ画像", "WELBOXとは"] })).toBe(0);
  });

  it("with only the heading stack available, the feature is FRAGMENT_ONLY", () => {
    const fragmentOnly: ComparisonTableSource = {
      ...JINJI_DX_SOURCE,
      excerpt: "WELBOXのイメージ画像 WELBOXとは WELBOXの特徴・メリット WELBOXの特徴やメリットをご紹介します。",
    };
    const entities = [welfareEntity("イーウェル", ["S5"])];
    const rows = buildComparisonRows(entities, [fragmentOnly], CATALOG_OPTIONS);
    expect(rows[0]!.feature).toBeNull();
    expect(rows[0]!.featureMissing).toBe("FRAGMENT_ONLY");
  });

  // The three escapes the round-8 diagnosis isolated, as
  // standalone acceptance shapes (coordinator addition
  // 2026-12-09): (a) heading forms carry particles, so the
  // list-run ratio never drops; (b) the nav-word list is
  // head-anchored, so "<product>のイメージ画像" escapes it;
  // (c) a meta lead sentence passes on the cue alone.
  it("(a) a heading-form run alone (particles included) yields no feature", () => {
    const headingsOnly: ComparisonTableSource = {
      id: "S5",
      title: "WELBOX（ウェルボックス）の特徴・料金・評判｜人事DX最強ナビ",
      url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
      excerpt: "WELBOXとは WELBOXの特徴・メリット WELBOXの導入事例",
    };
    const entities = [welfareEntity("イーウェル", ["S5"])];
    const rows = buildComparisonRows(entities, [headingsOnly], CATALOG_OPTIONS);
    expect(rows[0]!.feature).toBeNull();
    expect(rows[0]!.featureMissing).toBe("FRAGMENT_ONLY");
  });

  it("(b) a caption chunk glued to a real sentence peels off; the sentence becomes the feature", () => {
    const captioned: ComparisonTableSource = {
      id: "S5",
      title: "WELBOX（ウェルボックス）の特徴・料金・評判｜人事DX最強ナビ",
      url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
      excerpt: "WELBOXのイメージ画像 WELBOXは全国の提携施設で使える優待メニューが特徴です。",
    };
    const entities = [welfareEntity("イーウェル", ["S5"])];
    const rows = buildComparisonRows(entities, [captioned], CATALOG_OPTIONS);
    expect(rows[0]!.feature?.text).toContain("優待メニュー");
    expect(rows[0]!.feature?.text).not.toContain("イメージ画像");
    expect(defectCells(rows, { "イーウェル": ["イメージ画像"] })).toBe(0);
  });

  it("(c) a meta lead sentence alone is not a feature", () => {
    const metaOnly: ComparisonTableSource = {
      id: "S5",
      title: "WELBOX（ウェルボックス）の特徴・料金・評判｜人事DX最強ナビ",
      url: "https://jinji-dx-sainavi.com/categories/employee-benefits-service/services/2256",
      excerpt: "WELBOXの特徴やメリットをご紹介します。",
    };
    const entities = [welfareEntity("イーウェル", ["S5"])];
    const rows = buildComparisonRows(entities, [metaOnly], CATALOG_OPTIONS);
    expect(rows[0]!.feature).toBeNull();
    expect(rows[0]!.featureMissing).toBe("FRAGMENT_ONLY");
  });

  it("sanitation: one malformed cell is voided and the rest of the table still delivers", () => {
    // Production-log shape (re-measurement 8): rows formed,
    // one cell failed the gate's shape revalidation, and the
    // WHOLE table was dropped. Sanitation voids the cell.
    const entities = [
      welfareEntity("ベネフィット・ワン", ["S1", "S2"]),
      welfareEntity("リロクラブ", []),
      welfareEntity("イーウェル", ["S8"]),
    ];
    const bizresearch: ComparisonTableSource = {
      id: "S8",
      title: "福利厚生サービス比較6選｜ビズリサーチ",
      url: "https://bizresearch.net/welfare-comparison",
      excerpt: "イーウェルが運営するWELBOXの月額料金は、目安として300円から600円程度です。WELBOXは、全国の提携施設で使える優待メニューが特徴です。",
    };
    const sources = withVerified(entities, [EDENRED_SOURCE, HAPPYWORK_SOURCE, bizresearch]);
    const rows = buildComparisonRows(entities, sources, CATALOG_OPTIONS);
    // Corrupt one cell the way the S5 fragment corrupted it:
    // a meta lead sentence in the feature cell. The gate's
    // shape revalidation fails the whole table on it.
    const corrupted = rows.map((row) => row.name === "イーウェル"
      ? { ...row, feature: row.feature ? { ...row.feature, text: "WELBOXの特徴やメリットをご紹介します。" } : row.feature }
      : row);
    expect(validateComparisonTableDelivery(corrupted, sources).ok).toBe(false);
    const { rows: sanitized, voided } = sanitizeComparisonRowsForDelivery(corrupted, sources);
    expect(voided).toEqual([{ name: "イーウェル", cell: "feature", problem: "cell-shape-failed" }]);
    const ewell = sanitized.find((row) => row.name === "イーウェル")!;
    expect(ewell.feature).toBeNull();
    expect(ewell.featureMissing).toBe("FRAGMENT_ONLY");
    expect(ewell.price).not.toBeNull();
    expect(validateComparisonTableDelivery(sanitized, sources).ok).toBe(true);
  });
});

describe("§100 round 8 corpus — X3 arming (bare count + comparison cue)", () => {
  const X3 = "社員100人の会社が福利厚生を外注するときの費用感を3社で比較して";
  it("the qualified extractor alone does not see the bare count (the round 7–8 gap)", () => {
    expect(extractOriginUnnamedEnumeration(X3)).toBeNull();
  });
  it("the bare-count extractor arms on the count when a comparison cue is present", () => {
    expect(extractBareComparisonEnumeration(X3)).toEqual({ count: 3 });
    expect(extractBareComparisonEnumeration("福利厚生の3社を比べてください")).toEqual({ count: 3 });
  });
  it("a bare count without a comparison cue stays prose", () => {
    expect(extractBareComparisonEnumeration("3社から見積もりを取りました")).toBeNull();
    expect(extractBareComparisonEnumeration("社員100人の会社です")).toBeNull();
  });
});

describe("§100 round 8 corpus — defect 3 (partial success)", () => {
  it("X4 shape: a company with no sources keeps its row as SOURCE_MISSING and the table still delivers", () => {
    const entities = [welfareEntity("イーウェル", ["S5"]), welfareEntity("JTBベネフィット", [])];
    const sources = withVerified(entities, [JINJI_DX_SOURCE]);
    const rows = buildComparisonRows(entities, sources, CATALOG_OPTIONS);
    const jtb = rows.find((row) => row.name === "JTBベネフィット")!;
    expect(jtb.price).toBeNull();
    expect(jtb.priceMissing).toBe("SOURCE_MISSING");
    const ewell = rows.find((row) => row.name === "イーウェル")!;
    expect(ewell.feature).not.toBeNull();
    // One valued cell is enough: the gate passes and the
    // rendered answer is a table, not a source list.
    expect(validateComparisonTableDelivery(rows, sources).ok).toBe(true);
    const answer = renderComparisonTableAnswer(rows, sources, "ja");
    expect(answer).toContain("| 会社 | 料金 | 特徴 |");
    expect(answer).toContain("JTBベネフィット");
    expect(answer).toContain("出典を取得できなかったため");
  });

  it("Q2 shape: all three majors complete — verified, statement, and live estimate side by side", () => {
    const bizresearch: ComparisonTableSource = {
      id: "S8",
      title: "福利厚生サービス比較6選｜ビズリサーチ",
      url: "https://bizresearch.net/welfare-comparison",
      excerpt: "イーウェルが運営するWELBOXの月額料金は、目安として300円から600円程度です。WELBOXは、全国の提携施設で使える優待メニューが特徴です。",
    };
    const entities = [
      welfareEntity("ベネフィット・ワン", ["S1", "S2"]),
      welfareEntity("リロクラブ", []),
      welfareEntity("イーウェル", ["S8"]),
    ];
    const sources = withVerified(entities, [EDENRED_SOURCE, HAPPYWORK_SOURCE, bizresearch]);
    const rows = buildComparisonRows(entities, sources, CATALOG_OPTIONS);
    expect(rows.find((row) => row.name === "ベネフィット・ワン")!.price?.text).toContain("940円");
    expect(rows.find((row) => row.name === "リロクラブ")!.price?.text).toContain("数百円から");
    expect(rows.find((row) => row.name === "イーウェル")!.price?.text).toContain("300〜600円");
    expect(defectCells(rows, { "ベネフィット・ワン": ["750"], "リロクラブ": ["350", "750"] })).toBe(0);
    expect(validateComparisonTableDelivery(rows, sources).ok).toBe(true);
  });
});

describe("§100 round 8 corpus — earlier rounds' materials stay closed", () => {
  it("round 4/8: the 350円 in a comparison table binds to Risol, never to Relo", () => {
    const table: ComparisonTableSource = {
      id: "S6",
      title: "福利厚生サービス比較6選｜ビズリサーチ",
      url: "https://bizresearch.net/welfare-comparison-350",
      excerpt: "リソルライフサポート ライフサポート倶楽部 基本料金 1名あたり月額350円 リロクラブ 福利厚生倶楽部 料金は要問合せ ベネフィット・ワン ベネフィット・ステーション 月額1,000円〜",
    };
    // Risol is a known-external company in the registry (not
    // a ranked company), so its entity input is built the way
    // discovery builds it.
    const resol: ComparisonTableEntityInput = {
      name: "リソルライフサポート",
      key: comparisonEntityKey("リソルライフサポート"),
      dedicatedSourceIds: ["S6"],
      aliases: ["ライフサポート倶楽部", "リソルライフサポート株式会社"],
      officialDomains: ["resol.jp"],
    };
    const entities = [
      welfareEntity("リロクラブ", ["S6"]),
      resol,
    ];
    const sources = withVerified(entities, [table]);
    const rows = buildComparisonRows(entities, sources, CATALOG_OPTIONS);
    const relo = rows.find((row) => row.name === "リロクラブ")!;
    expect(relo.price?.text).toContain("数百円から");
    expect(relo.price?.text).not.toContain("350");
    expect(defectCells(rows, { "リロクラブ": ["350"] })).toBe(0);
  });

  it("round 8 (production log): a 1,000,000円 digit-error estimate is out of the catalog band at any binding strength", () => {
    // The sentence names the service itself, so proximity
    // binding confirms it — only the final range sanity check
    // can catch a figure two orders of magnitude off.
    const digitError: ComparisonTableSource = {
      id: "S9",
      title: "福利厚生サービス比較｜料金まとめ",
      url: "https://example-media.jp/welfare-digit-error",
      excerpt: "ベネフィット・ステーションの料金は月額1,000,000円が目安です。",
    };
    const entities = [welfareEntity("ベネフィット・ワン", ["S9"])];
    const diagnostics = createComparisonBuildDiagnostics();
    const rows = buildComparisonRows(entities, [digitError], { ...CATALOG_OPTIONS, diagnostics });
    expect(rows[0]!.price).toBeNull();
    expect(rows[0]!.priceMissing).toBe("NO_PRICE_PUBLIC");
    expect(diagnostics.priceRejections["ベネフィット・ワン"]?.["range-out-of-band"]).toBeGreaterThanOrEqual(1);
    expect(defectCells(rows, { "ベネフィット・ワン": ["1,000,000"] })).toBe(0);
  });

  it("round 5: a company-overview block yields no price cell", () => {
    const overview: ComparisonTableSource = {
      id: "S7",
      title: "株式会社イーウェル 会社概要",
      url: "https://www.ewel.co.jp/company/",
      excerpt: "株式会社イーウェル 設立，2000年10月2日 資本金，499,992,500円 従業員数，1,096名 事業内容，福利厚生代行サービスの提供 WELBOXの月額料金は人数に応じて変わります。",
    };
    const entities = [welfareEntity("イーウェル", ["S7"])];
    const rows = buildComparisonRows(entities, [overview], CATALOG_OPTIONS);
    expect(rows[0]!.price).toBeNull();
  });
});

describe("§100 ninth design (remeasurement 9): heading prefix, structural title fees, catalog activation", () => {
  it("remeasurement 9 defect: a heading stack glued to a definition sentence is stripped from the feature cell", () => {
    // The production unit (Q2-new / Q2-cont / X1, Edenred
    // article): a section heading and a sub-heading flattened
    // in front of the definition sentence. The delivered
    // cell carried both headings verbatim.
    const edenred: ComparisonTableSource = {
      id: "S2",
      title: "福利厚生のベネフィット・ワンとは？特徴と“使われる制度”に変える方法を解説",
      url: "https://edenred.jp/article/employee-benefits/282",
      excerpt: "選択型のベネフィット・ステーション カフェテリアプラン カフェテリアプランとは、従業員のさまざまなニーズに対応可能な「選択型福利厚生制度」のことです。",
    };
    const entities = [welfareEntity("ベネフィット・ワン", ["S2"])];
    const rows = buildComparisonRows(entities, [edenred], CATALOG_OPTIONS);
    expect(rows[0]!.feature?.text).toBe("カフェテリアプランとは、従業員のさまざまなニーズに対応可能な「選択型福利厚生制度」のことです。");
    expect(defectCells(rows, { "ベネフィット・ワン": ["選択型のベネフィット・ステーション カフェテリアプラン"] })).toBe(0);
    expect(validateComparisonTableDelivery(rows, [edenred]).ok).toBe(true);
  });

  it("a pure heading stack with no statement after it stays a fragment", () => {
    const headingsOnly: ComparisonTableSource = {
      id: "S2",
      title: "ベネフィット・ワン",
      url: "https://edenred.jp/article/employee-benefits/282",
      excerpt: "選択型のベネフィット・ステーション カフェテリアプラン",
    };
    const entities = [welfareEntity("ベネフィット・ワン", ["S2"])];
    const rows = buildComparisonRows(entities, [headingsOnly], CATALOG_OPTIONS);
    expect(rows[0]!.feature).toBeNull();
    expect(rows[0]!.featureMissing).toBe("FRAGMENT_ONLY");
  });

  it("stripLeadingHeadingChunks: statement prose is left untouched", () => {
    expect(stripLeadingHeadingChunks("ベネフィット・ステーションは、全国の提携施設で使える優待メニューです。")).toBe("ベネフィット・ステーションは、全国の提携施設で使える優待メニューです。");
    expect(stripLeadingHeadingChunks("選択型のベネフィット・ステーション カフェテリアプラン カフェテリアプランとは、選択型福利厚生制度のことです。")).toBe("カフェテリアプランとは、選択型福利厚生制度のことです。");
    // A heading stack with no statement after it is not stripped.
    expect(stripLeadingHeadingChunks("WELBOXとは WELBOXの特徴")).toBe("WELBOXとは WELBOXの特徴");
  });

  it("remeasurement 9 quality 2: a fee stated in the dedicated article's TITLE becomes the price cell", () => {
    // The production source (Q1/Q3/Q4/Q5-cont/X3): the BIZee
    // WELBOX article states 月額300〜600円 in its title; the
    // body excerpt carried the feature but no fee sentence.
    // The title splits into units, so the fee unit names
    // nobody — the structural rule (dedicated + title names
    // only this company) is what binds it.
    const bizee: ComparisonTableSource = {
      id: "S5",
      title: "WELBOX（ウェルボックス）の料金と契約条件｜月額300〜600円・25名分の最低費用・実績精算を公式情報で確認【2026年】 | BIZee",
      url: "https://bizee.jp/business-service/welbox-detail",
      excerpt: "WELBOXは会社がパッケージを契約して従業員が優待を自由に使う形、カフェテリアプランは会社がポイント(補助枠)を付与して従業員がその枠内で選ぶ形です。導入企業は1万社を超えています。",
    };
    const entities = [welfareEntity("イーウェル", ["S5"])];
    const rows = buildComparisonRows(entities, [bizee], CATALOG_OPTIONS);
    expect(rows[0]!.price?.text).toContain("月額300〜600円");
    expect(rows[0]!.feature?.text).toContain("パッケージを契約して");
    expect(defectCells(rows, { "イーウェル": ["25名分", "実績精算"] })).toBe(0);
  });

  it("structural binding requires a dedicated source: the same title fee is not adopted from a non-dedicated source", () => {
    const bizee: ComparisonTableSource = {
      id: "S5",
      title: "WELBOX（ウェルボックス）の料金と契約条件｜月額300〜600円・25名分の最低費用・実績精算を公式情報で確認【2026年】 | BIZee",
      url: "https://bizee.jp/business-service/welbox-detail",
      excerpt: "WELBOXは会社がパッケージを契約して従業員が優待を自由に使う形です。",
    };
    const entities = [welfareEntity("イーウェル", [])];
    const rows = buildComparisonRows(entities, [bizee], CATALOG_OPTIONS);
    expect(rows[0]!.price).toBeNull();
  });

  it("structural binding requires the title to name ONLY this company", () => {
    const mixed: ComparisonTableSource = {
      id: "S5",
      title: "WELBOXとベネフィット・ステーションの料金比較｜月額300〜600円",
      url: "https://bizee.jp/business-service/welbox-detail",
      excerpt: "WELBOXは会社がパッケージを契約して従業員が優待を自由に使う形です。",
    };
    const entities = [welfareEntity("イーウェル", ["S5"]), welfareEntity("ベネフィット・ワン", [])];
    const rows = buildComparisonRows(entities, [mixed], CATALOG_OPTIONS);
    expect(rows.find((row) => row.name === "イーウェル")!.price).toBeNull();
  });

  it("ninth design: the catalog also activates from the compared companies (router fallback)", () => {
    expect(comparisonCatalogForCompanies(["ベネフィット・ワン"])).toBe(WELFARE_SERVICE_CATALOG);
    expect(comparisonCatalogForCompanies(["WELBOX"])).toBe(WELFARE_SERVICE_CATALOG);
    expect(comparisonCatalogForCompanies(["格安SIM"])).toBeUndefined();
    expect(comparisonCatalogForCompanies([])).toBeUndefined();
  });
});

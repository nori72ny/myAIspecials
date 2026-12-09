/**
 * Service-level catalog for comparison tables (register §100,
 * eighth design 2026-12-09 — ChatGPT structural advice +
 * Claude implementation advice, coordinator adjudication).
 *
 * The mole-whacking rounds 3–7 all traced back to one design
 * gap: prices were bound to COMPANIES, while the web states
 * prices for SERVICES — and one company sells several. This
 * catalog is the service-level registry for the welfare
 * genre's majors: company → its compared service (name
 * variants), the same company's OTHER products (siblings —
 * their prices must never fill the service's cell), official
 * domains, a loose sanity range, and VERIFIED price/feature
 * records taken from official sources (URL + verbatim
 * evidence + confirmation date). Verified records are the
 * primary source for a cell; live retrieval only supplements.
 *
 * Curation rule (Claude advice): the catalog is hand-written
 * and grown one line at a time — a sibling is added when a
 * mis-binding is actually observed; completeness is not
 * required. A price is recorded ONLY when an official source
 * states it; anything unconfirmed stays unrecorded (never
 * filled by inference).
 */

export interface VerifiedPriceRecord {
  /** Plan tiers when the official source prices named plans. */
  tiers?: readonly { label: string; amount: number }[];
  /** A single amount (monthly, per person) when not tiered. */
  amount?: number;
  /** A digit-less official statement ("月額数百円から"). */
  statement?: string;
  period: string;
  basis: string | null;
  tax: "税込" | "税別" | "税抜" | null;
  /** Verbatim substring of the official source. */
  evidenceText: string;
  sourceUrl: string;
  sourceTitle: string;
  /** ISO date the record was confirmed against the source. */
  verifiedAt: string;
}

export interface VerifiedFeatureRecord {
  text: string;
  evidenceText: string;
  sourceUrl: string;
  sourceTitle: string;
  verifiedAt: string;
}

export interface ComparisonServiceCatalogEntry {
  companyName: string;
  serviceName: string;
  serviceAliases: readonly string[];
  /** The same company's other products: price-binding poison. */
  siblings: readonly string[];
  officialDomains: readonly string[];
  /** Loose sanity band for a monthly per-person price (yen). */
  priceRange: readonly [number, number] | null;
  /** Set when the service itself has ended (no current price). */
  serviceEnded?: string;
  verifiedPrices: readonly VerifiedPriceRecord[];
  verifiedFeature?: VerifiedFeatureRecord;
}

export const WELFARE_SERVICE_CATALOG: readonly ComparisonServiceCatalogEntry[] = [
  {
    companyName: "ベネフィット・ワン",
    serviceName: "ベネフィット・ステーション",
    serviceAliases: ["ベネフィットステーション", "ベネ・ステ"],
    siblings: [
      // Observed mis-binding family: the round-8 production
      // verdict first suspected this product's price behind the
      // 750円 cell; it is the same company's separate product.
      "スマートライフサポート",
      "ベネ・ステ学割",
      "ベネフィット・ステーション学割",
      "ベネステ光",
    ],
    officialDomains: ["benefit-one.co.jp", "benefit-one.inc"],
    priceRange: [500, 3000],
    verifiedPrices: [
      {
        // Official plan page (bs.benefit-one.inc), confirmed
        // 2026-12-09: 「プラン名 料金（月額/1名） 学トクプラン
        // 1,050円 得々プラン 940円 ※料金は税別表記です」.
        tiers: [
          { label: "学トクプラン", amount: 1050 },
          { label: "得々プラン", amount: 940 },
        ],
        period: "月額",
        basis: "1名",
        tax: "税別",
        evidenceText: "学トクプラン 1,050円 得々プラン 940円",
        sourceUrl: "https://bs.benefit-one.inc/contents/lp/sorimachi-gakutoku/",
        sourceTitle: "学トクプラン・得々プラン｜株式会社ベネフィット・ワン",
        verifiedAt: "2026-12-09",
      },
    ],
    verifiedFeature: {
      text: "生活のあらゆるシーンでご利用いただける、会員制割引サービスです。サービス数は140万件以上、地域・世代間格差なく何度でもご利用いただけます。",
      evidenceText: "生活のあらゆるシーンでご利用いただける、会員制割引サービスです。サービス数は140万件以上、地域・世代間格差なく何度でもご利用いただけます。",
      sourceUrl: "https://bs.benefit-one.inc/contents/lp/sorimachi-gakutoku/",
      sourceTitle: "学トクプラン・得々プラン｜株式会社ベネフィット・ワン",
      verifiedAt: "2026-12-09",
    },
  },
  {
    companyName: "リロクラブ",
    serviceName: "福利厚生倶楽部",
    serviceAliases: ["福利厚生クラブ"],
    siblings: ["リロケーション"],
    officialDomains: ["reloclub.jp"],
    priceRange: [100, 3000],
    verifiedPrices: [
      {
        // The official site's own summary statement, adopted
        // as a verified record by coordinator adjudication
        // 2026-12-09 (the 2026-12-07 pass definition counts an
        // official statement like this as a correct fee cell).
        // The numeric tier tables in sales brochures are
        // plan-pack specific and are NOT recorded here.
        statement: "数百円から",
        period: "月額",
        basis: "1人あたり",
        tax: null,
        evidenceText: "従業員1人あたり月額数百円から",
        sourceUrl: "https://www.reloclub.jp/",
        sourceTitle: "リロクラブ公式サイト（福利厚生倶楽部）",
        verifiedAt: "2026-12-09",
      },
    ],
  },
  {
    companyName: "イーウェル",
    serviceName: "WELBOX",
    serviceAliases: ["ウェルボックス"],
    siblings: [],
    officialDomains: ["ewel.co.jp"],
    priceRange: [100, 3000],
    // No verified price: the official site does not publish a
    // price page that could be confirmed (checked 2026-12-09);
    // third-party transcriptions of the tier table exist but
    // are not recorded as verified. Live binding supplies the
    // cell, labelled as the source states it.
    verifiedPrices: [],
  },
  {
    companyName: "JTBベネフィット",
    serviceName: "えらべる倶楽部",
    serviceAliases: ["えらべるクラブ"],
    siblings: [],
    officialDomains: ["jtb-benefit.co.jp", "elavel-club.com"],
    priceRange: [100, 3000],
    // The service ended in March 2023 (absorbed into
    // Benefit-One); there is no current official price.
    serviceEnded: "2023-03",
    verifiedPrices: [],
  },
  {
    companyName: "リソルライフサポート",
    serviceName: "ライフサポート倶楽部",
    serviceAliases: [],
    siblings: [],
    officialDomains: ["resol-lifesupport.co.jp"],
    priceRange: [100, 3000],
    // Recorded so the 350円 family binds HERE and never to
    // Relo Club; the 350円 figure itself is third-party stated
    // (2024-11), so no verified price is recorded.
    verifiedPrices: [],
  },
];

/** The catalog applies to the welfare genre only (for now). */
export function comparisonCatalogForGenre(
  genre: string,
): readonly ComparisonServiceCatalogEntry[] | undefined {
  return genre.includes("福利厚生") ? WELFARE_SERVICE_CATALOG : undefined;
}

/**
 * The catalog covering any of the given company / service
 * names, when one is registered (ninth design): the
 * entity-based fallback for outcomes whose genre string is
 * empty or non-standard — the verified layer must activate
 * from WHO is being compared, not only from how the
 * question was phrased.
 */
export function comparisonCatalogForCompanies(
  names: readonly string[],
): readonly ComparisonServiceCatalogEntry[] | undefined {
  for (const name of names) {
    if (catalogEntryForCompany(WELFARE_SERVICE_CATALOG, name)) return WELFARE_SERVICE_CATALOG;
  }
  return undefined;
}

function catalogKeyOf(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s・･]/g, "")
    .replace(/株式会社|有限会社|合同会社/g, "");
}

/** Find the catalog entry for a compared company, by company
 * name or by its service name. */
export function catalogEntryForCompany(
  catalog: readonly ComparisonServiceCatalogEntry[] | undefined,
  companyName: string,
): ComparisonServiceCatalogEntry | undefined {
  if (!catalog) return undefined;
  const key = catalogKeyOf(companyName);
  return catalog.find((entry) =>
    catalogKeyOf(entry.companyName) === key
    || catalogKeyOf(entry.serviceName) === key
    || entry.serviceAliases.some((alias) => catalogKeyOf(alias) === key));
}

import { describe, expect, it} from "vitest";
import {
  discoverComparisonEntities,
  extractComparisonGenre,
  extractNamedComparisonEntities,
  isComparisonNameLike,
} from "./originComparisonDiscovery.js";

// Register §100 (Stage B follow-up, external design adopted
// 2026-12-07): the production discovery returned six prose
// fragments and no company names. Those fragments are the fixed
// negative fixtures; the seven companies in the Relo Club article
// title are the fixed positives.

const PRODUCTION_FRAGMENTS = [
  "ス提供に注力しており",
  "中小企業でも大企業並",
  "健康診断データ管理な",
  "利用した分だけ補助す",
  "料をとらない仕組みで",
  "他社の約3倍の割引率",
] as const;

const RELOCLUB_TITLE =
"福利厚生サービス（代行）人気の7社を徹底比較！企業規模別の選び方も解説【リロクラブ、イーウェル、ベネフィット・ワン、リソルライフサポート、Wantedly、miive、HQ】 | 株式会社リロクラブ";

const SEVEN_COMPANIES = [
  "リロクラブ",
  "イーウェル",
  "ベネフィット・ワン",
  "リソルライフサポート",
  "Wantedly",
  "miive",
  "HQ",
] as const;

const QUESTION = "福利厚生サービスの主要3社の料金と特徴を比較してください";

function productionPool() {
  return [
    {
      domain: "aspicjapan.org",
      title: "福利厚生サービス比較17選｜料金相場・独自ランキング・選び方も紹介 | アスピック｜SaaS比較サイト",
      excerpt:
      "福利厚生サービス比較17選。各社はサービス提供に注力しており、中小企業でも大企業並の福利厚生が実現できます。ベネフィット・ワンは会員数が多く、リロクラブは全国の提携施設が豊富です。イーウェルは健康支援に強みがあります。料金は月額制が中心です。",
    },
    {
      domain: "boxil.jp",
      title: "福利厚生サービスの費用相場と料金比較・おすすめサービス",
      excerpt:
      "福利厚生サービスの費用相場と料金比較。利用した分だけ補助する仕組みで、月額料をとらない仕組みのサービスもあります。他社の約3倍の割引率をうたうサービスも。ベネフィット・ワン、リロクラブ、イーウェルが大手です。",
    },
    {
      domain: "reloclub.jp",
      title: RELOCLUB_TITLE,
      excerpt:
      "リロクラブは全国の提携施設で使える福利厚生サービスです。月額料金は1人あたり数百円から。ベネフィット・ワンやイーウェルと比較されることが多いサービスです。",
    },
    {
      domain: "cone-c-slide.com",
      title: "福利厚生代行サービスおすすめ10選比較。メリットや選び方のポイントを徹底解説 | slide lib",
      excerpt: "福利厚生代行サービスおすすめ10選比較。リソルライフサポートはカフェテリアプランが特徴です。",
    },
    {
      domain: "kigyolog.com",
      title: "福利厚生サービス21選！人気ランキングや選び方、料金も解説 - 起業LOG",
      excerpt: "福利厚生サービス21選を解説。料金や特徴を比較します。",
    },
  ];
}

describe("isComparisonNameLike (adopted design R2)", () => {
    it("rejects every measured production fragment", () => {
        for (const fragment of PRODUCTION_FRAGMENTS) {
          expect(isComparisonNameLike(fragment, true)).toBe(false);
          expect(isComparisonNameLike(fragment, false)).toBe(false);
        }
      });

    it("accepts all seven companies from the Relo Club title", () => {
        for (const name of SEVEN_COMPANIES) {
          expect(isComparisonNameLike(name, true)).toBe(true);
        }
      });
  });

describe("discoverComparisonEntities", () => {
    it("admits the real majors from the production-shaped pool and no fragments", () => {
        const admitted = discoverComparisonEntities(productionPool(), QUESTION);
        const names = admitted.map((entity) => entity.name);
        expect(admitted.length).toBe(5);
        expect(new Set(names.slice(0, 3))).toEqual(new Set(["リロクラブ", "イーウェル", "ベネフィット・ワン"]));
        for (const fragment of PRODUCTION_FRAGMENTS) {
          expect(names).not.toContain(fragment);
        }
        for (const entity of admitted) {
          expect(entity.df).toBeGreaterThanOrEqual(1);
        }
        const reloclub = admitted.find((entity) => entity.name === "リロクラブ");
        expect(reloclub?.tier).toBe(1);
        expect(reloclub?.df).toBeGreaterThanOrEqual(3);
      });

    it("finds the bracket enumeration even when the pool is fragments plus the title", () => {
        const pool = [
          {
            domain: "aspicjapan.org",
            title: "福利厚生サービス比較17選",
            excerpt: "各社はサービス提供に注力しており、中小企業でも大企業並の福利厚生を実現できます。健康診断データ管理など、幅広いメニューを用意しています。",
          },
          { domain: "reloclub.jp", title: RELOCLUB_TITLE, excerpt: "リロクラブは全国の提携施設で使える福利厚生サービスです。"},
        ];
        const names = discoverComparisonEntities(pool, QUESTION).map((entity) => entity.name);
        expect(names).toContain("リロクラブ");
        expect(names).toContain("ベネフィット・ワン");
        for (const fragment of PRODUCTION_FRAGMENTS) {
          expect(names).not.toContain(fragment);
        }
      });

    it("does not invent names when the pool holds no enumeration", () => {
        const pool = [
          { domain: "example.jp", title: "福利厚生サービスの費用相場", excerpt: "料金は月額制が中心です。導入には初期費用がかかります。"},
        ];
        expect(discoverComparisonEntities(pool, QUESTION)).toEqual([]);
      });

    it("admits a triggered enumeration (T4) with corpus support", () => {
        const pool = [
          {
            domain: "a.jp",
            title: "会計ソフト比較",
            excerpt: "freee、マネーフォワード、弥生会計などの料金を比較します。freeeは月額料金が分かりやすいです。",
          },
          {
            domain: "b.jp",
            title: "クラウド会計の選び方",
            excerpt: "freeeとマネーフォワードは導入実績が多く、弥生会計はサポートが手厚いです。",
          },
        ];
        const names = discoverComparisonEntities(pool, "クラウド会計ソフトの主要3社の料金を比較してください").map((entity) => entity.name);
        expect(names).toContain("freee");
        expect(names).toContain("マネーフォワード");
      });
  });

describe("extractComparisonGenre", () => {
    it("strips enumeration, attributes, comparison and politeness words", () => {
        expect(extractComparisonGenre("福利厚生サービスの主要3社の料金と特徴を比較してください")).toBe("福利厚生サービス");
        expect(extractComparisonGenre("福利厚生代行サービスの大手3社の違いを教えてください")).toBe("福利厚生代行サービス");
        expect(extractComparisonGenre("クラウド会計ソフトの主要3社を比較してください")).toBe("クラウド会計ソフト");
        expect(extractComparisonGenre("勤怠管理システム大手3社の料金を比較")).toBe("勤怠管理システム");
      });
  });

describe("extractNamedComparisonEntities (production re-measurement 2026-12-07, Q2)", () => {
    it("keeps ・ inside names on a bare と-joined run", () => {
        expect(
          extractNamedComparisonEntities("ベネフィット・ワンとリロクラブとイーウェルの違いを教えて"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ", "イーウェル"]);
        expect(
          extractNamedComparisonEntities("ベネフィット・ワンとリロクラブの料金を比較して"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ"]);
        expect(
          extractNamedComparisonEntities("freeeとマネーフォワードと弥生会計の違いを教えて"),
        ).toEqual(["freee", "マネーフォワード", "弥生会計"]);
      });

    it("reads a parenthesised list without splitting ・-names", () => {
        expect(
          extractNamedComparisonEntities("（ベネフィット・ワン、リロクラブ、イーウェル）の料金を比較して"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ", "イーウェル"]);
      });

    it("strips a genre prefix from the first member", () => {
        expect(
          extractNamedComparisonEntities("福利厚生サービスのベネフィット・ワンとリロクラブの違いを教えて"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ"]);
      });

    it("returns [] for unnamed questions", () => {
        expect(extractNamedComparisonEntities("大手3社の違い")).toEqual([]);
        expect(extractNamedComparisonEntities("福利厚生サービスの大手3社を比較して")).toEqual([]);
      });

    it("cuts the tail at the first keyword (CodeQL #994/#995 rewrite)", () => {
        // The cut is at the FIRST attribute/comparison keyword, so a
        // second keyword later in the tail never survives into a name.
        expect(
          extractNamedComparisonEntities("ベネフィット・ワンとリロクラブの特徴と料金を比較して"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ"]);
        // The politeness tail is cut the same way.
        expect(
          extractNamedComparisonEntities("ベネフィット・ワンとリロクラブを教えて"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ"]);
        expect(
          extractNamedComparisonEntities("ベネフィット・ワンとリロクラブを比較してください"),
        ).toEqual(["ベネフィット・ワン", "リロクラブ"]);
      });

    it("skips a keyword whose tail crosses a newline, like the old .* $ form", () => {
        // The old `.replace(/KEYWORD.*$/, "")` form could only cut
        // when the rest of the string held no newline (`.` excludes
        // newlines, `$` needs the end of the string), so a keyword
        // before a newline was skipped in favour of the next one.
        // A naive search-and-slice would cut at the first keyword
        // and return リロクラブ here; the preserved behaviour is
        // the first and last names only.
        expect(
          extractNamedComparisonEntities(
            "ベネフィット・ワンとリロクラブの違いを教えて\nイーウェルとWELBOXの料金を比較して",
          ),
        ).toEqual(["ベネフィット・ワン", "WELBOX"]);
        // The repeated keyword is cut only at its last occurrence
        // (the only one whose tail holds no newline), leaving the
        // fragments behind — and fragments name nothing.
        expect(extractNamedComparisonEntities(`${"の違い\n".repeat(50)}ベネフィット・ワンとリロクラブ`)).toEqual([]);
      });
  });

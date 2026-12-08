import { describe, it, expect } from "vitest";
import {
  comparisonGenreTerms,
  comparisonRegistryCompanyByName,
  comparisonRegistryForGenre,
  comparisonRegistryLookup,
  resolveComparisonSessionGenre,
} from "./originComparisonRegistry.js";

/**
 * Register §100, second external design (Claude, adopted
 * 2026-12-07): the company registry with alias integration, and
 * the session genre resolution (explicit > inherited > ask).
 */
describe("comparison registry", () => {
  it("resolves the welfare genre by label and by term", () => {
    expect(comparisonRegistryForGenre("福利厚生サービス")?.genre).toBe("福利厚生サービス");
    expect(comparisonRegistryForGenre("福利厚生")?.genre).toBe("福利厚生サービス");
    expect(comparisonRegistryForGenre("携帯キャリア")).toBeNull();
    expect(comparisonRegistryForGenre("")).toBeNull();
  });

  it("carries the canonical companies in tier order with aliases and domains", () => {
    const entry = comparisonRegistryForGenre("福利厚生サービス")!;
    expect(entry.companies.map((company) => company.name)).toEqual([
      "ベネフィット・ワン",
      "リロクラブ",
      "イーウェル",
      "JTBベネフィット",
    ]);
    const benefitOne = entry.companies[0]!;
    expect(benefitOne.aliases).toContain("ベネフィット・ステーション");
    expect(benefitOne.officialDomains).toContain("benefit-one.co.jp");
    const relo = entry.companies[1]!;
    // Fourth design (2026-12-08): ライフサポート倶楽部 is Resol's
    // service, not Relo Club's — it is no longer a Relo alias at
    // all. Relo Club's own service name is 福利厚生倶楽部.
    expect(relo.aliases).toEqual(["福利厚生倶楽部"]);
    expect(relo.contestedAliases ?? []).not.toContain("ライフサポート倶楽部");
    expect(entry.companies[2]!.aliases).toContain("WELBOX");
    expect(entry.companies[3]!.aliases).toContain("えらべる倶楽部");
  });

  it("registers Resol Life Support as known but out of scope", () => {
    const entry = comparisonRegistryForGenre("福利厚生サービス")!;
    const resol = entry.knownExternalCompanies?.find((company) => company.companyId === "resol-life-support");
    expect(resol?.name).toBe("リソルライフサポート");
    expect(resol?.aliases).toEqual(expect.arrayContaining(["ライフサポート倶楽部", "リソルライフサポート株式会社"]));
    expect(resol?.officialDomains).toContain("resol.jp");
    // The known-external company contributes no comparison row.
    expect(entry.companies.map((company) => company.companyId)).not.toContain("resol-life-support");
  });

  it("reverse-looks-up a company by any of its service names", () => {
    expect(comparisonRegistryLookup("ベネフィット・ステーションの料金")?.company.companyId).toBe("benefit-one");
    // ライフサポート倶楽部 names Resol's service, not a compared
    // company: the reverse lookup no longer resolves it to Relo.
    expect(comparisonRegistryLookup("ライフサポート倶楽部の特徴")).toBeNull();
    expect(comparisonRegistryLookup("福利厚生倶楽部について")?.company.companyId).toBe("relo-club");
    expect(comparisonRegistryLookup("WELBOXの料金")?.company.companyId).toBe("ewel");
    expect(comparisonRegistryLookup("えらべる倶楽部とは")?.company.companyId).toBe("jtb-benefit");
    expect(comparisonRegistryLookup("ドコモの料金")).toBeNull();
  });

  it("matches a stated name to its registry company through an alias", () => {
    const entry = comparisonRegistryForGenre("福利厚生サービス")!;
    expect(comparisonRegistryCompanyByName(entry, "ベネフィット・ステーション")?.companyId).toBe("benefit-one");
    expect(comparisonRegistryCompanyByName(entry, "リロクラブ")?.companyId).toBe("relo-club");
    expect(comparisonRegistryCompanyByName(entry, "WELBOX")?.companyId).toBe("ewel");
    expect(comparisonRegistryCompanyByName(entry, "無関係な会社")).toBeNull();
  });

  it("gives the genre terms for the table's genre-fit check", () => {
    expect(comparisonGenreTerms("福利厚生サービス")).toEqual(expect.arrayContaining(["福利厚生サービス", "福利厚生"]));
    expect(comparisonGenreTerms("生命保険")).toEqual(["生命保険"]);
    expect(comparisonGenreTerms("")).toEqual([]);
  });
});

describe("session genre resolution", () => {
  const session = (...userTexts: string[]) =>
    userTexts.map((content) => ({ role: "user", content }));

  it("reads an explicit genre from the current message", () => {
    expect(resolveComparisonSessionGenre(session("福利厚生サービスの大手3社を比較して")))
      .toEqual({ kind: "explicit", genre: "福利厚生サービス" });
  });

  it("reads an explicit genre from named registry members", () => {
    expect(resolveComparisonSessionGenre(session("ベネフィット・ワンとリロクラブとイーウェルの違いを教えて")))
      .toEqual({ kind: "explicit", genre: "福利厚生サービス" });
    expect(resolveComparisonSessionGenre(session("ベネフィット・ステーションと他社の違い")))
      .toEqual({ kind: "explicit", genre: "福利厚生サービス" });
  });

  it("inherits the genre of the most recent genre-fixing user message", () => {
    expect(resolveComparisonSessionGenre(session("福利厚生サービスの料金を教えて", "大手3社の違い")))
      .toEqual({ kind: "inherited", genre: "福利厚生サービス" });
    expect(resolveComparisonSessionGenre(session("ベネフィット・ワンとリロクラブの違いを教えて", "大手3社の違い")))
      .toEqual({ kind: "inherited", genre: "福利厚生サービス" });
    expect(resolveComparisonSessionGenre(session("福利厚生サービスの大手3社を比較して", "生命保険の大手3社を比較して", "大手3社の違い")))
      .toEqual({ kind: "inherited", genre: "生命保険" });
  });

  it("returns none for a genre-less comparison in a new session", () => {
    expect(resolveComparisonSessionGenre(session("大手3社の違い"))).toEqual({ kind: "none" });
  });

  it("does not inherit across a topic-change marker", () => {
    expect(resolveComparisonSessionGenre(session("福利厚生サービスの料金を教えて", "話は変わって、大手3社の違いは？")))
      .toEqual({ kind: "none" });
  });

  it("ignores assistant messages when looking back", () => {
    const messages = [
      { role: "user", content: "こんにちは" },
      { role: "assistant", content: "福利厚生サービスについてですね" },
      { role: "user", content: "大手3社の違い" },
    ];
    expect(resolveComparisonSessionGenre(messages)).toEqual({ kind: "none" });
  });
});

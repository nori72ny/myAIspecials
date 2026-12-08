/**
 * Comparison company registry (register §100, second external
 * design adopted 2026-12-07 — Claude): "fix the companies first,
 * then isolate the evidence per company."
 *
 * The production re-measurement on 0ea4e714 showed why discovery
 * alone cannot carry a comparison: the welfare corpus speaks in
 * SERVICE names （ベネフィット・ステーション / ライフサポート
 * 倶楽部 / 福利厚生倶楽部 / WELBOX), never in the legal company
 * names the rows must carry, and one company's service carries
 * two name forms in the wild, so an entity built from the corpus
 * either misses its own evidence (empty row) or absorbs another
 * company's (contamination). The registry fixes, per genre, the
 * canonical companies with their aliases (service / brand names
 * and spelling variants), official domains and tier order, so
 * the pipeline determines the companies BEFORE collecting, and
 * every later stage (per-company search, classification,
 * binding, gate checks) resolves names through the same alias
 * sets.
 *
 * Seeded for the welfare genre from the adopted production
 * corpus (the comparison articles and official pages the §100
 * measurements actually retrieved; official domains as they
 * appear in those sources, 2026-12-07). Genres without a
 * registry entry keep the discovery path — the registry is
 * extended from measured corpora, never invented.
 */
import {
  comparisonEntityKey,
  extractComparisonGenre,
  extractNamedComparisonEntities,
} from "./originComparisonDiscovery.js";

export interface OriginComparisonRegistryCompany {
  /** Stable identity, attached to evidence from acquisition on. */
  companyId: string;
  /** Canonical (formal) company name — the row label. */
  name: string;
  /** Service / brand names and spelling variants of the name. */
  aliases: readonly string[];
  /**
   * Contested aliases (register §100, third design 2026-12-07):
   * surface forms that ANOTHER real company also uses for its
   * own service. A contested form alone never attributes a
   * sentence to this company — attribution needs a company
   * header, the formal name, or the company's own (official /
   * dedicated, non-article) source speaking.
   */
  contestedAliases?: readonly string[];
  /** Official domains (host, no scheme). */
  officialDomains: readonly string[];
  /** Tier within the genre (1 = the largest major). */
  tier: number;
}

/**
 * A company the genre knows about but does NOT compare (register
 * §100, fourth design 2026-12-08): its service name collides
 * with a compared company's, so its name forms must be recognised
 * as another company's — never as the compared company's alias,
 * and never as an unknown string. It contributes no row and no
 * dedicated source; it only fixes attribution (a header or a
 * provider phrase naming it marks another company's territory).
 */
export interface OriginComparisonKnownExternalCompany {
  /** Stable identity. */
  companyId: string;
  /** Canonical (formal) company name. */
  name: string;
  /** Service / brand names and spelling variants of the name. */
  aliases: readonly string[];
  /** Official domains (host, no scheme). */
  officialDomains: readonly string[];
}

export interface OriginComparisonRegistryGenre {
  /** Canonical genre label, as extractComparisonGenre returns it. */
  genre: string;
  /** Terms that fix this genre in a message (for reverse lookup
   * and the table's genre-fit check). */
  genreTerms: readonly string[];
  /** Companies in tier order. */
  companies: readonly OriginComparisonRegistryCompany[];
  /** Known companies outside the comparison set (see above). */
  knownExternalCompanies?: readonly OriginComparisonKnownExternalCompany[];
}

export const ORIGIN_COMPARISON_REGISTRY: readonly OriginComparisonRegistryGenre[] = [
  {
    genre: "福利厚生サービス",
    genreTerms: ["福利厚生"],
    companies: [
      {
        companyId: "benefit-one",
        name: "ベネフィット・ワン",
        aliases: ["ベネフィット・ステーション"],
        officialDomains: ["benefit-one.co.jp"],
        tier: 1,
      },
      {
        companyId: "relo-club",
        name: "リロクラブ",
        // Fourth design (2026-12-08, Claude): ライフサポート倶楽部
        // is NOT Relo Club's service — it is リソルライフサポート's
        // (verified against the BIZee and bizresearch originals,
        // 2026-12-08: the 350円 figure sits in ライフサポート倶楽部's
        // row, under リソルライフサポート株式会社, while Relo Club's
        // own row states "1名あたり月額「数百円〜」"). The name was
        // removed from Relo Club's aliases entirely (not kept as a
        // contested alias): Relo Club's own service name is
        // 福利厚生倶楽部. The 350円 in Relo Club's production row
        // was a misattribution of Resol's fee, not a correct fee.
        aliases: ["福利厚生倶楽部"],
        officialDomains: ["reloclub.jp"],
        tier: 2,
      },
      {
        companyId: "ewel",
        name: "イーウェル",
        aliases: ["WELBOX"],
        officialDomains: ["ewel.co.jp"],
        tier: 3,
      },
      {
        companyId: "jtb-benefit",
        name: "JTBベネフィット",
        aliases: ["えらべる倶楽部"],
        officialDomains: ["jtb-benefit.co.jp"],
        tier: 4,
      },
    ],
    knownExternalCompanies: [
      {
        companyId: "resol-life-support",
        name: "リソルライフサポート",
        // リソルライフサポート株式会社's service. Never a Relo
        // Club alias (fourth design 2026-12-08): a header or a
        // provider phrase naming it marks Resol's territory.
        aliases: ["ライフサポート倶楽部", "リソルライフサポート株式会社"],
        officialDomains: ["resol.jp"],
      },
    ],
  },
];

/** Every surface form of a registry company (formal name first). */
export function comparisonCompanyNameForms(
  company: OriginComparisonRegistryCompany,
): string[] {
  return [company.name, ...company.aliases];
}

/** Identity keys of every surface form (alias merging). */
export function comparisonCompanyKeys(
  company: OriginComparisonRegistryCompany,
): string[] {
  return comparisonCompanyNameForms(company).map((form) => comparisonEntityKey(form));
}

/**
 * The registry entry for a genre label, or null. Matching is by
 * genre term containment, so "福利厚生" and "福利厚生サービス"
 * resolve to the same entry.
 */
export function comparisonRegistryForGenre(
  genre: string,
): OriginComparisonRegistryGenre | null {
  const text = (genre ?? "").normalize("NFKC");
  if (!text) return null;
  for (const entry of ORIGIN_COMPARISON_REGISTRY) {
    if (entry.genre === text) return entry;
    if (entry.genreTerms.some((term) => text.includes(term))) return entry;
  }
  return null;
}

/**
 * Reverse lookup: the registry company a text names, by formal
 * name or by any alias, and its genre. Used to fix the genre of
 * a message that names a company but no genre word.
 */
export function comparisonRegistryLookup(
  text: string,
): { genre: OriginComparisonRegistryGenre; company: OriginComparisonRegistryCompany } | null {
  const raw = (text ?? "").normalize("NFKC");
  if (!raw) return null;
  const compact = raw.replace(/[・\s　]/g, "");
  for (const genre of ORIGIN_COMPARISON_REGISTRY) {
    for (const company of genre.companies) {
      for (const form of comparisonCompanyNameForms(company)) {
        if (raw.includes(form) || compact.includes(comparisonEntityKey(form))) {
          return { genre, company };
        }
      }
    }
  }
  return null;
}

/**
 * The registry company matching a name the question states (by
 * formal name or alias), or null. Lets a named comparison over
 * registry companies inherit their aliases and domains.
 */
export function comparisonRegistryCompanyByName(
  genre: OriginComparisonRegistryGenre,
  name: string,
): OriginComparisonRegistryCompany | null {
  const key = comparisonEntityKey(name ?? "");
  if (!key) return null;
  for (const company of genre.companies) {
    if (comparisonCompanyKeys(company).includes(key)) return company;
  }
  return null;
}

/** Known-but-out-of-scope companies for a genre (empty when none). */
export function comparisonKnownExternalCompanies(
  genre: string,
): readonly OriginComparisonKnownExternalCompany[] {
  return comparisonRegistryForGenre(genre)?.knownExternalCompanies ?? [];
}

/**
 * Why a source was attributed to an entity (register §100, fourth
 * design 2026-12-08, Claude Q1): the classification side records
 * the provenance, the binding side judges by it — "由来は認定側で
 * 作り、判断は束縛側でする".
 *
 * - official_domain: the source sits on the entity's official
 *   domain (and names the entity by a non-contested form);
 * - canonical_name: the source names the entity by its formal
 *   name;
 * - plain_alias: the source names the entity by a non-contested
 *   alias only;
 * - contested_only: the source names the entity ONLY through a
 *   contested alias — the dedication is self-referential (the
 *   BIZee article titled ライフサポート倶楽部 became Relo Club's
 *   dedicated source through the contested name alone). A
 *   contested_only source is never the entity's own voice: the
 *   binding side gives it no official / dedicated blanket.
 */
export type OriginComparisonClassificationOrigin =
  | "official_domain"
  | "canonical_name"
  | "plain_alias"
  | "contested_only";

function classificationSourceHost(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The classification origin of a source for an entity, or null
 * when the source does not name the entity at all. Computed from
 * the source's title + excerpt and the entity's name forms, so
 * the grounding (which classifies raw search results) and the
 * table (which binds adopted sources) derive the same judgment
 * from the same text; the grounding's recorded value wins when
 * it is carried through.
 */
export function comparisonClassificationOrigin(
  entity: {
    name: string;
    aliases?: readonly string[];
    contestedAliases?: readonly string[];
    officialDomains?: readonly string[];
  },
  source: { title?: string; url?: string; excerpt?: string },
): OriginComparisonClassificationOrigin | null {
  const text = `${source.title ?? ""}\n${source.excerpt ?? ""}`.normalize("NFKC");
  const compact = text.replace(/[・\s　]/g, "");
  const names = (forms: readonly string[]): boolean =>
    forms.some((form) => text.includes(form) || (form.length > 0 && compact.includes(comparisonEntityKey(form))));
  const contested = new Set((entity.contestedAliases ?? []).map((form) => comparisonEntityKey(form)));
  const formalForms = [entity.name, ...(entity.aliases ?? [])]
    .filter((form) => !contested.has(comparisonEntityKey(form)));
  const contestedForms = (entity.contestedAliases ?? []).filter((form) => form.length > 0);
  const namesFormal = names(formalForms);
  const namesContested = names(contestedForms);
  if (!namesFormal && !namesContested) return null;
  if (!namesFormal && namesContested) return "contested_only";
  const host = classificationSourceHost(source.url);
  const officialDomains = (entity.officialDomains ?? []).map((domain) => domain.replace(/^www\./, ""));
  if (officialDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) return "official_domain";
  if (text.includes(entity.name) || compact.includes(comparisonEntityKey(entity.name))) return "canonical_name";
  return "plain_alias";
}

/** Genre terms for the table's genre-fit check. */
export function comparisonGenreTerms(genre: string): string[] {
  const entry = comparisonRegistryForGenre(genre);
  if (entry) return [entry.genre, ...entry.genreTerms];
  const text = (genre ?? "").normalize("NFKC").trim();
  return text ? [text] : [];
}

/**
 * Session genre resolution (external design §4): the genre of a
 * comparison is structured session state, never something the
 * model infers from history.
 *
 * - explicit: the current message fixes a genre itself — a genre
 *   phrase, two or more named members, or a registry company's
 *   name / alias (reverse lookup).
 * - inherited: the current message fixes nothing, carries no
 *   topic-change marker, and an earlier user message in this
 *   session fixed a genre (the most recent one wins). The caller
 *   states the interpretation at the head of the answer.
 * - none: neither — the caller asks which genre, without
 *   searching (a correct confirmation is the right answer when
 *   there is no basis, 2026-11-29 measurement definition).
 *
 * Inheritance looks back over at most the last 10 user messages
 * before the current one (the deterministic expiry).
 */
export type ComparisonGenreResolution =
  | { kind: "explicit"; genre: string }
  | { kind: "inherited"; genre: string }
  | { kind: "none" };

const TOPIC_CHANGE_MARKERS: readonly RegExp[] = [
  /話は変わ(る|って)/,
  /別の話/,
  /話題を変(え|えて)/,
  /それはさておき/,
  /ちなみに/,
];

const INHERITANCE_LOOKBACK_USER_MESSAGES = 10;

/**
 * Sanity gate for a raw genre extraction: extractComparisonGenre
 * returns residue for almost any text ("こんにちは" → "こんにち",
 * "話は変わって、大手3社の違いは？" → "話は変わって、?"), so a
 * residue is a genre label only when it is short, carries no
 * sentence punctuation or name-joining particles, and the
 * message is shaped like a domain question (a comparison, or a
 * fee / feature / overview question about a field).
 */
function saneGenreExtraction(message: string): string | null {
  const genre = extractComparisonGenre(message);
  if (!genre || genre.length > 12) return null;
  if (/[、？?]|と|って$/.test(genre)) return null;
  if (
    !/(比較|違い|差|料金|価格|費用|特徴|特長|相場|仕組み|おすすめ|大手|主要|各社)/.test(message)
  ) {
    return null;
  }
  return genre;
}

/**
 * The genre label a message fixes, or null. Registry signals
 * win (a genre term, or a named registry company — reverse
 * lookup); otherwise the genre phrase is read with any named
 * members removed (the grounding's own convention — the names
 * are not a genre) and must pass the sanity gate.
 */
function genreLabelOf(message: string): string | null {
  for (const entry of ORIGIN_COMPARISON_REGISTRY) {
    if (entry.genreTerms.some((term) => message.includes(term))) return entry.genre;
  }
  const lookup = comparisonRegistryLookup(message);
  if (lookup) return lookup.genre.genre;
  const named = extractNamedComparisonEntities(message);
  const rest = named.reduce((text, name) => text.split(name).join(""), message);
  return saneGenreExtraction(rest);
}

function explicitGenreOf(message: string): string | null {
  const label = genreLabelOf(message);
  if (label !== null) return label;
  // Two or more named members fix the domain even when no genre
  // label can be read: the comparison is explicit, it just has
  // no label to inherit or prefix.
  if (extractNamedComparisonEntities(message).length >= 2) return "";
  return null;
}

export function resolveComparisonSessionGenre(
  messages: readonly { role: string; content: string }[],
): ComparisonGenreResolution {
  const userMessages = messages.filter((message) => message.role === "user");
  const current = userMessages[userMessages.length - 1]?.content ?? "";
  const explicit = explicitGenreOf(current);
  if (explicit !== null) return { kind: "explicit", genre: explicit };
  if (TOPIC_CHANGE_MARKERS.some((marker) => marker.test(current))) {
    return { kind: "none" };
  }
  const prior = userMessages.slice(0, -1).slice(-INHERITANCE_LOOKBACK_USER_MESSAGES);
  for (let index = prior.length - 1; index >= 0; index -= 1) {
    const genre = genreLabelOf(prior[index]!.content);
    if (genre) return { kind: "inherited", genre };
  }
  return { kind: "none" };
}

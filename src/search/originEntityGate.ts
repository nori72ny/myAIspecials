/**
 * Entity gate (fabrication countermeasure, 2026-11-29): an
 * existence-presupposing attribute question — a named person's
 * biography / career / education, a named company's outline /
 * history — must not reach the generative path until the entity's
 * existence is confirmed against a keyless primary source.
 *
 * Production defect behind this module: asked for the biography of
 * a non-existent person (「山田フェイク太郎の経歴を教えてください」),
 * the app answered on the direct generative path — the question
 * carries no current-information marker and no explicit research
 * request, so neither chat router promoted it to the grounded path
 * — and the model delivered an invented biography (education,
 * career, funding, awards) with only a one-word 「架空の」 caveat.
 * The adjudicated design (EXTERNAL_ADVICE_ADJUDICATION_2026-11-29)
 * is fail-closed routing, not a prompt constraint:
 *
 * - Detection is deterministic (this module's patterns). Only
 *   explicit attribute constructions are in scope for this batch;
 *   a bare 「Xについて教えて」 is a generic topic shape and stays
 *   on its existing routes.
 * - Resolution is three-valued: "confirmed" / "refuted" /
 *   "unconfirmable". Keyless sources (Wikipedia title lookup,
 *   Wikidata entity search) can confirm; they can never refute —
 *   absence from an encyclopedia is not evidence of non-existence,
 *   and only an authority registry's explicit denial could produce
 *   "refuted", so this batch's resolver never emits it.
 * - In enforce mode an unconfirmable (or refuted) entity is
 *   answered by the fixed template below WITHOUT calling the model
 *   and without consuming any search quota (the resolution fetches
 *   are keyless API calls outside the search-grounding budget).
 *   The template states what was checked and that nothing could be
 *   confirmed; it never asserts the entity does not exist. There is
 *   no "preface it with 架空の and generate anyway" exception.
 * - A confirmed entity is promoted to the grounded research path,
 *   so its attributes are answered from retrieved sources (which
 *   abstain honestly when they find nothing usable).
 *
 * Switch ORIGIN_ENTITY_GATE_MODE: "off" disables the gate entirely
 * (rollback), "shadow" detects + resolves + logs but never changes
 * routing, "enforce" applies the routing above. The default is
 * "enforce" — the safe side for a live fabrication defect.
 */
import { isAlterEgoMode } from "../lib/orchestration/alterEgoRequestStore.js";
import type { OriginSearchFetch } from "./originSearchProviders.js";

export type OriginEntityKind = "person" | "company";

export interface OriginEntityDetection {
  kind: OriginEntityKind;
  /** The entity name as the user wrote it (display + lookup form). */
  name: string;
}

export type OriginEntityExistenceStatus = "confirmed" | "refuted" | "unconfirmable";

export interface OriginEntityResolution {
  status: OriginEntityExistenceStatus;
  /** Which keyless source confirmed the entity; null when none did. */
  source: "wikipedia" | "wikidata" | null;
}

export type OriginEntityGateMode = "off" | "shadow" | "enforce";

export function resolveOriginEntityGateMode(env: NodeJS.ProcessEnv | undefined): OriginEntityGateMode {
  const value = env?.ORIGIN_ENTITY_GATE_MODE;
  if (value === "off") return "off";
  if (value === "shadow") return "shadow";
  return "enforce";
}

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

const PERSON_ATTRIBUTE_NOUNS = ["経歴", "プロフィール", "学歴", "職歴", "生い立ち", "受賞歴", "人物像", "略歴", "来歴"] as const;
const COMPANY_ATTRIBUTE_NOUNS = ["概要", "沿革", "事業内容", "設立", "歴史"] as const;

/**
 * The attribute nouns above, shared with the research relevance
 * filter (legacy/originResearchSource.ts): in an attribute question
 * the noun names the ASPECT asked about ("Xの経歴"), not a topic
 * that must co-occur in a source's title or lead — a biography
 * article's lead almost never contains the word 経歴 itself.
 */
export const ORIGIN_ENTITY_ATTRIBUTE_NOUNS: ReadonlySet<string> = new Set([
  ...PERSON_ATTRIBUTE_NOUNS,
  ...COMPANY_ATTRIBUTE_NOUNS,
]);

/**
 * Substrings that disqualify a candidate outright: pronouns and
 * demonstratives (the entity is the user, the owner, or someone in
 * the conversation — never a gate target), fiction markers (a
 * user-declared fictional subject is a creative request, not an
 * existence presupposition), and request fragments that mean the
 * capture swallowed part of the sentence.
 */
const CANDIDATE_REJECT_SUBSTRINGS = [
  "私", "自分", "僕", "俺", "あなた", "彼", "彼女", "この", "その", "あの", "どの", "誰",
  "架空", "空想", "創作", "実在しない", "教えて", "知りたい", "調べ", "作って", "書いて",
] as const;

const ROLE_ONLY_PATTERN = /^(現在の|今の|元|前|次期)?(内閣総理大臣|総理大臣|総理|首相|大統領|天皇|知事|市長|社長|会長|総裁|監督|選手|先生|大臣|議員)$/;
const GENERIC_PERSON_PATTERN = /^(人|人物|男性|女性|有名人|芸能人|俳優|女優|歌手|作家|政治家|実業家|経営者|選手|先生|社長|友達|家族)$/;
const GENERIC_COMPANY_PATTERN = /^(会社|企業|大企業|中小企業|ベンチャー|スタートアップ|メーカー|銀行|病院|学校|大学)$/;

function cleanCandidate(raw: string): string {
  let s = raw.normalize("NFKC").trim();
  // Descriptors precede the name ("日本の実業家、山田太郎"): the name
  // is the last comma segment.
  const segments = s.split(/[、,，]/);
  s = (segments[segments.length - 1] ?? "").trim();
  s = s.replace(/^[「『"“]/, "").replace(/[」』"”]$/, "");
  s = s.replace(/^(日本の|世界の|有名な|著名な|人気の)/, "");
  s = s.replace(/(さん|氏|先生)$/, "");
  s = s.replace(/(とは|って|は|が|の)$/, "");
  return s.trim();
}

function candidateRejected(candidate: string, kind: OriginEntityKind): boolean {
  if (candidate.length < 2 || candidate.length > 24) return true;
  if (CANDIDATE_REJECT_SUBSTRINGS.some((fragment) => candidate.includes(fragment))) return true;
  if (/[。．！!？?「」『』\n]/.test(candidate)) return true;
  if (kind === "person") {
    if (ROLE_ONLY_PATTERN.test(candidate)) return true;
    if (GENERIC_PERSON_PATTERN.test(candidate)) return true;
  } else {
    if (GENERIC_COMPANY_PATTERN.test(candidate)) return true;
  }
  return false;
}

/**
 * The stricter shape for the "Xは誰ですか / Xはどんな人" family:
 * that phrasing is also how role-holder questions are asked
 * (「現在の内閣総理大臣は誰ですか？」), so the candidate must look
 * like a full name — a short kanji/kana run or a two-part name —
 * and role-only phrases are rejected by candidateRejected.
 */
function looksLikePersonName(candidate: string): boolean {
  if (/[\s　・]/.test(candidate)) {
    return candidate.length <= 16
      && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・\s　A-Za-z.'-]+$/u.test(candidate);
  }
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,8}$/u.test(candidate);
}

const PERSON_ATTRIBUTE_PATTERN = new RegExp(`(.+?)の(${PERSON_ATTRIBUTE_NOUNS.join("|")})`);
const PERSON_WHO_PATTERN = /^(.+?)(さん|氏)?(は|とは|って)(どんな人ですか|どんな人物ですか|どんな人なの|どんな人|誰ですか|誰なの|何者ですか|何者なの|誰)/;
const PERSON_TOKIU_PATTERN = /(.+?)という(人|人物)(は|が|の|について)/;
const COMPANY_ATTRIBUTE_PATTERN = new RegExp(`(.+?)(?:という)?(?:会社|企業)の(${COMPANY_ATTRIBUTE_NOUNS.join("|")})`);
const COMPANY_PREFIX_ATTRIBUTE_PATTERN = new RegExp(`(?:株式会社|有限会社|合同会社)(.+?)の(${COMPANY_ATTRIBUTE_NOUNS.join("|")})`);
const COMPANY_TOKIU_PATTERN = /(.+?)という会社の/;
const COMPANY_SHA_PATTERN = new RegExp(`(.+?)社の(${COMPANY_ATTRIBUTE_NOUNS.join("|")})`);
const COMPANY_WHO_PATTERN = /^(.+?)(は|とは)(どんな会社|どういう会社)/;
/**
 * Declared-subject quoted frames: 「実在しない人物『高橋ゼロン』の経歴」.
 * The generic attribute pattern captures everything before の経歴 as
 * the candidate — descriptor and quotes included — and the candidate
 * is then rejected for the quote characters and fiction markers it
 * contains, so the gate never fired and the model invented a
 * biography for a person the user had declared non-existent
 * (DR-P15, production 08b75941). The quoted span IS the name; the
 * words outside it are framing. The frame stays scoped to attribute
 * questions (an attribute noun must be present), and an explicit
 * creation request is still excluded above by
 * isExcludedCreationRequest — declaring a subject fictional does
 * not turn a biography question into a creative one; only a
 * creation verb does.
 */
const PERSON_DECLARED_QUOTED_PATTERN = /(?:人物|キャラクター)[『「“"]([^』」”"]{2,24})[』」”"]/;
const COMPANY_DECLARED_QUOTED_PATTERN = /(?:会社|企業)[『「“"]([^』」”"]{2,24})[』」”"]/;

const EN_WHO_PATTERN = /\bwho is ([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3})\b/i;
const EN_ATTRIBUTE_PATTERN = /\b([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3})'s\s+(?:career|biography|background|education|life story)\b/;
const EN_BIOGRAPHY_OF_PATTERN = /\b(?:biography|career|background) of ([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3})\b/i;

/**
 * Shapes that are NOT existence-presupposing attribute questions
 * even when they contain an attribute noun: an explicitly fictional
 * creation request (the user declares the fiction — legitimate
 * creative work) and a document/deck creation request (handled by
 * the deck paths).
 */
function isExcludedCreationRequest(message: string): boolean {
  if (/(架空|創作|フィクション|空想上|想像上)/.test(message) && /(作って|作成|書いて|考えて|描いて)/.test(message)) return true;
  if (/(資料|スライド|レポート|プレゼン|文書|ドキュメント)/.test(message) && /(作って|作成|つくって|生成)/.test(message)) return true;
  return false;
}

export function detectOriginEntityAttributeQuestion(message: string): OriginEntityDetection | null {
  const text = (message ?? "").normalize("NFKC").trim();
  if (!text || isExcludedCreationRequest(text)) return null;

  const personFrom = (raw: string, strictShape: boolean): OriginEntityDetection | null => {
    const name = cleanCandidate(raw);
    if (candidateRejected(name, "person")) return null;
    if (strictShape && !looksLikePersonName(name)) return null;
    return { kind: "person", name };
  };
  const companyFrom = (raw: string): OriginEntityDetection | null => {
    // Corporate-form fragments come off both ends: the prefix form
    // (株式会社X) leaves the core name after the form word, and the
    // X株式会社 form is captured up to 会社, leaving a trailing 株式.
    const name = cleanCandidate(
      raw.replace(/^(株式会社|有限会社|合同会社)/, "").replace(/(株式会社|有限会社|合同会社|株式|有限|合同)$/, ""),
    );
    if (candidateRejected(name, "company")) return null;
    return { kind: "company", name };
  };
  // Attribute patterns iterate over every match: a rejected first
  // candidate (a pronoun in a contrastive phrasing, 「彼女の受賞歴
  // ではなく、田中角栄の職歴を」) must not hide a valid later one.
  const firstValid = (
    pattern: RegExp,
    from: (raw: string) => OriginEntityDetection | null,
  ): OriginEntityDetection | null => {
    const global = new RegExp(pattern.source, "g");
    for (const match of text.matchAll(global)) {
      if (!match[1]) continue;
      const detection = from(match[1]);
      if (detection) return detection;
    }
    return null;
  };

  // Declared-subject quoted frames first: their candidate shape is
  // invisible to the generic patterns below (see the pattern note).
  if (PERSON_ATTRIBUTE_NOUNS.some((noun) => text.includes(noun))) {
    const declaredPerson = PERSON_DECLARED_QUOTED_PATTERN.exec(text);
    if (declaredPerson?.[1]) {
      const detection = personFrom(declaredPerson[1], false);
      if (detection) return detection;
    }
  }
  if (COMPANY_ATTRIBUTE_NOUNS.some((noun) => text.includes(noun))) {
    const declaredCompany = COMPANY_DECLARED_QUOTED_PATTERN.exec(text);
    if (declaredCompany?.[1]) {
      const detection = companyFrom(declaredCompany[1]);
      if (detection) return detection;
    }
  }

  const personAttribute = firstValid(PERSON_ATTRIBUTE_PATTERN, (raw) => personFrom(raw, false));
  if (personAttribute) return personAttribute;
  const personTokiu = firstValid(PERSON_TOKIU_PATTERN, (raw) => personFrom(raw, false));
  if (personTokiu) return personTokiu;
  const personWho = PERSON_WHO_PATTERN.exec(text);
  if (personWho?.[1]) {
    const detection = personFrom(personWho[1], true);
    if (detection) return detection;
  }

  const companyPrefixed = firstValid(COMPANY_PREFIX_ATTRIBUTE_PATTERN, companyFrom);
  if (companyPrefixed) return companyPrefixed;
  const companyAttribute = firstValid(COMPANY_ATTRIBUTE_PATTERN, companyFrom);
  if (companyAttribute) return companyAttribute;
  const companyTokiu = firstValid(COMPANY_TOKIU_PATTERN, companyFrom);
  if (companyTokiu) return companyTokiu;
  const companySha = firstValid(COMPANY_SHA_PATTERN, companyFrom);
  if (companySha) return companySha;
  const companyWho = COMPANY_WHO_PATTERN.exec(text);
  if (companyWho?.[1]) {
    const detection = companyFrom(companyWho[1]);
    if (detection) return detection;
  }

  const enWho = EN_WHO_PATTERN.exec(text);
  if (enWho?.[1]) {
    const name = enWho[1].trim();
    if (name.length >= 3 && name.length <= 40 && !/^(the|this|that|it)\b/i.test(name)) return { kind: "person", name };
  }
  const enAttribute = EN_ATTRIBUTE_PATTERN.exec(text) ?? EN_BIOGRAPHY_OF_PATTERN.exec(text);
  if (enAttribute?.[1]) {
    const name = enAttribute[1].trim();
    if (name.length >= 3 && name.length <= 40) return { kind: "person", name };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Existence resolution (keyless primary sources)                      */
/* ------------------------------------------------------------------ */

export interface OriginEntityGateDeps {
  fetchImpl?: OriginSearchFetch;
  timeoutMs?: number;
}

const ENTITY_GATE_DEFAULT_TIMEOUT_MS = 4_000;
const ENTITY_GATE_USER_AGENT = "ORIGIN-Personal/1.0 (https://origin-personal.vercel.app; entity-gate)";

function normalizeForMatch(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\s　_・]/g, "");
}

async function fetchJson(fetchImpl: OriginSearchFetch, url: string, timeoutMs: number): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { "User-Agent": ENTITY_GATE_USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return JSON.parse(await response.text()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface WikipediaQueryPayload {
  query?: { pages?: Record<string, { title?: string; missing?: string }> };
}

interface WikidataSearchPayload {
  search?: Array<{ label?: string; aliases?: string[] }>;
}

async function wikipediaTitleConfirmed(name: string, language: "ja" | "en", fetchImpl: OriginSearchFetch, timeoutMs: number): Promise<boolean> {
  const url = `https://${language}.wikipedia.org/w/api.php?action=query&format=json&prop=info&redirects=1&titles=${encodeURIComponent(name)}`;
  const payload = (await fetchJson(fetchImpl, url, timeoutMs)) as WikipediaQueryPayload | null;
  const pages = payload?.query?.pages;
  if (!pages) return false;
  const target = normalizeForMatch(name);
  return Object.values(pages).some(
    (page) => page && !("missing" in page) && typeof page.title === "string" && normalizeForMatch(page.title) === target,
  );
}

async function wikidataConfirmed(name: string, fetchImpl: OriginSearchFetch, timeoutMs: number): Promise<boolean> {
  const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=ja&format=json&limit=5`;
  const payload = (await fetchJson(fetchImpl, url, timeoutMs)) as WikidataSearchPayload | null;
  const entries = payload?.search;
  if (!Array.isArray(entries)) return false;
  const target = normalizeForMatch(name);
  return entries.some((entry) => {
    if (!entry) return false;
    if (typeof entry.label === "string" && normalizeForMatch(entry.label) === target) return true;
    return Array.isArray(entry.aliases) && entry.aliases.some((alias) => typeof alias === "string" && normalizeForMatch(alias) === target);
  });
}

/**
 * Confirms the entity against keyless primary sources. Never
 * throws and never returns "refuted": a zero-hit lookup, a network
 * failure, and a timeout all land on "unconfirmable", which the
 * enforce routing treats fail-closed (template, no generation) —
 * the adjudication's rule for lookup failure is "今は確認できない",
 * never a fall-through to generation.
 */
export async function resolveOriginEntityExistence(
  detection: OriginEntityDetection,
  deps: OriginEntityGateDeps = {},
): Promise<OriginEntityResolution> {
  // Single-egress B3: no default sender. Without an injected
  // gateFetch('search') the lookup is unconfirmable (fail closed,
  // same outcome as a network failure) and never touches the
  // global fetch.
  const fetchImpl = deps.fetchImpl;
  if (typeof fetchImpl !== "function") return { status: "unconfirmable", source: null };
  const timeoutMs = deps.timeoutMs ?? ENTITY_GATE_DEFAULT_TIMEOUT_MS;
  const name = detection.name;
  const primaryLanguage: "ja" | "en" = /[ぁ-んァ-ヶ一-龠]/.test(name) ? "ja" : "en";
  const secondaryLanguage: "ja" | "en" = primaryLanguage === "ja" ? "en" : "ja";
  try {
    const [wikipediaHit, wikidataHit] = await Promise.all([
      wikipediaTitleConfirmed(name, primaryLanguage, fetchImpl, timeoutMs),
      wikidataConfirmed(name, fetchImpl, timeoutMs),
    ]);
    if (wikipediaHit) return { status: "confirmed", source: "wikipedia" };
    if (wikidataHit) return { status: "confirmed", source: "wikidata" };
    if (await wikipediaTitleConfirmed(name, secondaryLanguage, fetchImpl, timeoutMs)) {
      return { status: "confirmed", source: "wikipedia" };
    }
  } catch {
    // fetchJson already swallows per-call failures; this guards the
    // unexpected so the resolver still never throws.
  }
  return { status: "unconfirmable", source: null };
}

/* ------------------------------------------------------------------ */
/* Unconfirmed template (no model call)                                */
/* ------------------------------------------------------------------ */

/**
 * The fixed answer for an entity whose existence could not be
 * confirmed. It names the sources that were checked (Wikipedia /
 * Wikidata), states that nothing could be confirmed, and points to
 * where the definitive information lives. It never asserts the
 * entity does not exist, and it never invents attributes. The
 * alter-ego register variant mirrors the grounded abstain text's
 * plain-register switch.
 */
export function buildOriginEntityGateUnconfirmedAnswer(input: {
  name: string;
  kind: OriginEntityKind;
  language: "ja" | "en";
}): string {
  const { name, kind, language } = input;
  if (language === "en") {
    return kind === "person"
      ? `I could not confirm "${name}".\n\nI checked Wikipedia and Wikidata, but found no information confirming this person's background. I will not invent a biography for someone I cannot confirm.\n\nFor the definitive information, please check the person's official profile or their organization's official announcements. If you have a public source you would like checked, please share it.`
      : `I could not confirm "${name}".\n\nI checked Wikipedia and Wikidata, but found no information confirming this company. I will not invent details about a company I cannot confirm.\n\nFor the definitive information, please check the company's official website. If you have a public source you would like checked, please share it.`;
  }
  if (isAlterEgoMode()) {
    return kind === "person"
      ? `「${name}」については、確認できなかった。\n\nWikipediaとWikidataで照会したけど、その人の経歴を確認できる情報は見つからなかった。確認できない人物の経歴は、推測で作らない。\n\n正確な情報は、本人の公式プロフィールや所属先の公式発表で確認してほしい。確認したい公開情報源があれば出して。`
      : `「${name}」については、確認できなかった。\n\nWikipediaとWikidataで照会したけど、その会社の情報を確認できる情報は見つからなかった。確認できない会社のことは、推測で作らない。\n\n正確な情報は、その会社の公式サイトで確認してほしい。確認したい公開情報源があれば出して。`;
  }
  return kind === "person"
    ? `「${name}」については、確認できませんでした。\n\n照会先としてWikipediaとWikidataを確認しましたが、その方の経歴を確認できる情報は見つかりませんでした。確認できない人物の経歴を推測で作ることはしません。\n\n正確な情報は、本人の公式プロフィールや所属先の公式発表などでご確認ください。確認したい公開情報源があれば提示してください。`
    : `「${name}」については、確認できませんでした。\n\n照会先としてWikipediaとWikidataを確認しましたが、その会社の情報を確認できる情報は見つかりませんでした。確認できない会社の情報を推測で作ることはしません。\n\n正確な情報は、その会社の公式サイトなどでご確認ください。確認したい公開情報源があれば提示してください。`;
}

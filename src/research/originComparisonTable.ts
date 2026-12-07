/**
 * Deterministic comparison table (register §100 follow-up,
 * external design adopted 2026-12-07, §4): for a comparison,
 * the table is built FIRST, from the adopted evidence alone,
 * with no model in the loop. Every cell is a verbatim substring
 * of a cited source sentence, so the citation gate passes by
 * construction. Since the production re-measurement (2026-12-07,
 * 1/5 passed) the table is also the FINAL answer for this shape:
 * the synthesis stage does not run for a comparison, so it can
 * no longer rewrite cells or drop the source list (ChatGPT
 * diagnosis P3/P4); the source list is generated programmatically
 * from the cited cells below.
 *
 * Fee facts are restricted to the four adopted shapes — an amount
 * with a unit, a free/0円 statement, or a 要見積／非公開
 * statement from the company's own (dedicated) source. A
 * roundup's claim of non-disclosure is not an official
 * confirmation. Unit-less numbers (the "39" / "6" fragments the
 * old structured extraction harvested from roundup prose) are
 * never fee facts.
 *
 * Second design (Claude, adopted 2026-12-07 after the second
 * production re-measurement): companies are fixed by a registry
 * with alias integration before collecting; binding and the
 * delivery checks resolve every name form; and a row is shown
 * only when complete — a fee fact (amount / free / confirmed
 * quote-or-undisclosed, the latter two counting as valid fee
 * states with their source) plus a grounded feature. A company
 * whose row cannot be completed is excluded and named with its
 * reason; the earlier "no statement" placeholder cell is no
 * longer a valid row state.
 */
import { splitGroundedResearchSentences } from "./groundedResearchSynthesisV12.js";
import { comparisonEntityKey } from "../search/originComparisonDiscovery.js";

export interface ComparisonTableSource {
/** Citation id in pool order: "S1", "S2", … */
  id: string;
  title: string;
  url: string;
  excerpt: string;
}

export interface ComparisonTableEntityInput {
  name: string;
/** Identity key (・・whitespace/legal forms removed). */
  key: string;
/** Citation ids of this entity's dedicated per-company sources. */
  dedicatedSourceIds: readonly string[];
/**
 * Service / brand name aliases of the same company, when a
 * company registry entry fixed this entity (register §100,
 * second design 2026-12-07). Binding and the delivery checks
 * resolve a sentence's company through every form — the corpus
 * speaks in service names, and a formal-name-only binding both
 * emptied rows (the company's own service-named evidence bound
 * to nobody) and contaminated them (a service-named sentence
 * counted as nameless and blanket-bound to another company).
 */
  aliases?: readonly string[];
/** Official domains of the company, when registry-fixed. */
  officialDomains?: readonly string[];
}

export type ComparisonPriceKind = "amount" | "free" | "quote" | "none";

export interface ComparisonTableCell {
  text: string;
  sourceId: string;
}

export interface ComparisonTableRow {
  name: string;
  priceKind: ComparisonPriceKind;
  price: ComparisonTableCell | null;
  feature: ComparisonTableCell | null;
}

const PRICE_AMOUNT_PATTERNS: readonly RegExp[] = [
  /(?:月額|年額|月々|初期費用|導入費用|入会金|年会費|基本料金|利用料|会費|料金)[^。\n]{0,24}?\d[\d,.]*\s*(?:万?円)(?:\s*[／/]\s*(?:月|年|人|名|会員))?/u,
  /\d[\d,.]*\s*万?円\s*(?:[／/]\s*(?:月|年|人|名|会員)|から|〜|~|以上)/u,
];
const PRICE_FREE_PATTERN = /(?:初期費用|入会金|年会費|導入費用)?\s*(?:無料|0円|ゼロ円)/u;
const PRICE_QUOTE_PATTERN = /(?:要|ご)?(?:お?問い合わせ|見積(?:もり|り)?|個別見積|非公開)/u;
const FEATURE_CUE_PATTERN = /(特徴|強み|メリット|優待|割引|特典|メニュー|カフェテリア|ポイント|会員数|導入実績|実績|サポート|提携)/u;

const CELL_MAX_CHARS = 140;

function clipCellText(sentence: string, maxChars = CELL_MAX_CHARS): string {
  const flat = sentence.replace(/\s+/g, " ").replace(/\|/g, "｜").trim();
  if (flat.length <= maxChars) return flat;
  const window = flat.slice(0, maxChars);
  const boundary = Math.max(window.lastIndexOf("、"), window.lastIndexOf("。"), window.lastIndexOf(" "));
  const cut = boundary >= 40 ? window.slice(0, boundary) : window;
  return `${cut}…`;
}

function numericTokens(text: string): string[] {
  return [...text.matchAll(/\d[\d,.]*\s*(?:万?円|円|%|％)?/g)].map((match) => match[0].replace(/\s+/g, ""));
}

/**
 * Per-cell verbatim validation: every numeric token in a cell must
 * appear in the cited sentence. Cells are substrings of their
 * sentences by construction, so this holds unless clipping cut a
 * token — in which case the cell is dropped rather than repaired
 * with invented text.
 */
export function validateComparisonCell(cell: ComparisonTableCell, sentence: string): boolean {
  const haystack = sentence.replace(/\s+/g, "");
  return numericTokens(cell.text).every((token) => haystack.includes(token));
}

interface BoundSentence {
  text: string;
  sourceId: string;
  dedicated: boolean;
  order: number;
  /** The sentence names this company (formal name or alias). */
  namesSelf: boolean;
  /** The source sits on one of the company's official domains. */
  official: boolean;
}

/** A title that marks a comparison / roundup article: its body
 * describes several companies, so a sentence that names nobody
 * cannot be attributed to the page's owner by the dedicated
 * blanket alone (production re-measurement 2026-12-07, Q3: a
 * 「10名以下は定額」 note from one company's comparison guide
 * landed in another company's row). The marker set matches the
 * collector's list-title definition （まとめ／一覧 included):
 * the two modules disagreeing about what a list article is let
 * "まとめ"-titled pages take the dedicated blanket in binding
 * while the collector treated them as lists (second
 * re-measurement, 2026-12-07). */
const COMPARISON_ARTICLE_TITLE_PATTERN = /(比較|おすすめ|選|ランキング|徹底|まとめ|一覧)/;

/** Every surface form of a company: formal name plus aliases. */
function entityNameForms(entity: ComparisonTableEntityInput): string[] {
  return [entity.name, ...(entity.aliases ?? [])];
}

function sentenceNamesCompany(
  sentence: string,
  compact: string,
  forms: readonly string[],
): boolean {
  return forms.some(
    (form) => sentence.includes(form) || (form.length > 0 && compact.includes(comparisonEntityKey(form))),
  );
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Binding (register §100, second design §2 — extraction is per
 * (company, document), and a sentence is adopted for a row only
 * under these rules):
 *
 * - a sentence naming ANOTHER company (any of its forms) never
 *   binds here;
 * - a sentence naming THIS company (formal name or alias)
 *   binds;
 * - a sentence naming nobody binds only from the company's own
 *   dedicated, non-article source (its own page speaks about
 *   itself). Third-party pages contribute name-bearing sentences
 *   only — the earlier section-based attribution (a nameless
 *   sentence follows the last-named company) is superseded by
 *   the design: it is exactly what let one company's service-
 *   named section flow into another company's row when the
 *   section heading used the service name.
 */
function boundSentences(
  entity: ComparisonTableEntityInput,
  allEntities: readonly ComparisonTableEntityInput[],
  sources: readonly ComparisonTableSource[],
): BoundSentence[] {
  const dedicatedIds = new Set(entity.dedicatedSourceIds);
  const selfForms = entityNameForms(entity);
  const otherForms = allEntities
    .filter((other) => other.key !== entity.key)
    .map((other) => entityNameForms(other));
  const officialDomains = (entity.officialDomains ?? []).map((domain) => domain.replace(/^www\./, ""));
  const bound: BoundSentence[] = [];
  let order = 0;
  for (const source of sources) {
    const isDedicated = dedicatedIds.has(source.id);
    const isComparisonArticle = COMPARISON_ARTICLE_TITLE_PATTERN.test(source.title);
    const host = sourceHost(source.url);
    const isOfficial = officialDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
    for (const segmentText of [source.title, source.excerpt]) {
      for (const sentence of splitGroundedResearchSentences(segmentText)) {
        order += 1;
        const compact = sentence.replace(/[・\s　]/g, "");
        const namesSelf = sentenceNamesCompany(sentence, compact, selfForms);
        const namesOther = otherForms.some((forms) => sentenceNamesCompany(sentence, compact, forms));
        if (namesOther) continue;
        if (namesSelf) {
          bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order, namesSelf, official: isOfficial });
        } else if (isDedicated && !isComparisonArticle) {
          bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order, namesSelf, official: isOfficial });
        }
      }
    }
  }
  // Dedicated sources first (a company's own page speaks about
  // itself even when a sentence does not repeat its name), then
  // document order.
  return bound.sort((a, b) => Number(b.dedicated) - Number(a.dedicated) || a.order - b.order);
}

const TAX_MARKER_PATTERN = /税込|税別|税抜/u;

/**
 * Tax-basis annotation (ChatGPT functional audit 2026-12-07,
 * production ce3a395b: one company's fee was 税込 and another's
 * 税別， so the raw excerpts did not compare on equal terms).
 * The marker is taken from the fee sentence itself first, then
 * from the other sentences of the SAME source bound to this
 * company; it is annotated only when that source speaks with
 * one voice (a source stating both 税込 and 税別 is ambiguous
 * and gets no annotation). The annotation is appended outside
 * the verbatim excerpt and carries no numeric token, so the
 * per-cell verbatim validation is unaffected.
 */
function taxMarkerFor(cellSentence: BoundSentence, bound: readonly BoundSentence[]): string | null {
  const own = new Set([...cellSentence.text.matchAll(new RegExp(TAX_MARKER_PATTERN.source, "g"))].map((match) => match[0]));
  if (own.size === 1) return [...own][0];
  if (own.size > 1) return null;
  const markers = new Set<string>();
  for (const sentence of bound) {
    if (sentence.sourceId !== cellSentence.sourceId) continue;
    for (const match of sentence.text.matchAll(new RegExp(TAX_MARKER_PATTERN.source, "g"))) markers.add(match[0]);
  }
  return markers.size === 1 ? [...markers][0] : null;
}

/**
 * The deterministic delivery checks of the second design §2,
 * applied at pick time (a failing sentence is excluded, never
 * repaired):
 *
 * - ② attribution: the sentence's source is on the company's
 *   official domain, or the sentence names the company, or —
 *   for companies without registered domains, where the domain
 *   cannot be verified — the source is the company's dedicated
 *   one.
 * - ④ genre fit: the sentence stays inside the compared
 *   service's scope. For a fee: a genre term, the company's own
 *   name, an official source, or member-scoped fee wording
 *   （会員／従業員／1人あたり） — a group company's OTHER service
 *   (the welfare group's monitoring app, production
 *   re-measurement 2026-12-07) has none of these and is dropped.
 *   For a feature: an official or dedicated source also counts
 *   as in-scope (the company's own page describes its service).
 * - ⑤ fee context: an amount must sit in fee context (a monthly
 *   / yearly / per-member frame), not be a bare number.
 * - ⑥ cross-row duplication: a sentence already used in an
 *   earlier row's cell is ineligible for later rows (tracked in
 *   the shared used-text set).
 * Check ① (provenance — the cell is a verbatim substring of its
 * cited source, under the row company's company_id) holds by
 * construction and is re-verified by the delivery gate; check
 * ③ (another company's name in a cell) is excluded by binding.
 */
interface CellCheckContext {
  genreTerms: readonly string[];
  usedTexts: Set<string>;
  hasOfficialDomains: boolean;
}

function attributionOk(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official || sentence.namesSelf || (!ctx.hasOfficialDomains && sentence.dedicated);
}

function genreFitPrice(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official
    || sentence.namesSelf
    || ctx.genreTerms.some((term) => term.length > 0 && sentence.text.includes(term))
    || /(会員|従業員|1人あたり|一人あたり)/.test(sentence.text);
}

function genreFitFeature(sentence: BoundSentence, ctx: CellCheckContext): boolean {
  return sentence.official
    || sentence.namesSelf
    || sentence.dedicated
    || ctx.genreTerms.some((term) => term.length > 0 && sentence.text.includes(term));
}

const PRICE_CONTEXT_PATTERN = /(月額|年額|月々|初期費用|導入費用|入会金|年会費|基本料金|利用料|会費|1人あたり|一人あたり|／\s*(?:月|年|人|名|会員))/;

function pickPriceCell(
  bound: readonly BoundSentence[],
  ctx: CellCheckContext,
): { kind: ComparisonPriceKind; cell: ComparisonTableCell | null } {
  // The quote tier （要見積／非公開) is an official-confirmation
  // claim (ChatGPT diagnosis P2, production re-measurement
  // 2026-12-07): a roundup merely asserting non-disclosure is not
  // confirmation, so only a sentence from the company's own
  // (dedicated) source may fill it. Without one, the cell falls
  // through to "no statement in the retrieved sources" — the
  // honest "could not be confirmed", never an asserted 非公開.
  const tiers: { kind: ComparisonPriceKind; test: (sentence: string) => boolean; dedicatedOnly?: boolean }[] = [
    { kind: "amount", test: (s) => PRICE_AMOUNT_PATTERNS.some((pattern) => pattern.test(s)) },
    { kind: "free", test: (s) => PRICE_FREE_PATTERN.test(s) },
    { kind: "quote", test: (s) => PRICE_QUOTE_PATTERN.test(s), dedicatedOnly: true },
  ];
  for (const tier of tiers) {
    for (const sentence of bound) {
      if (tier.dedicatedOnly && !sentence.dedicated) continue;
      if (!tier.test(sentence.text)) continue;
      if (!attributionOk(sentence, ctx) || !genreFitPrice(sentence, ctx)) continue;
      if (tier.kind === "amount" && !PRICE_CONTEXT_PATTERN.test(sentence.text)) continue;
      const cell = { text: clipCellText(sentence.text), sourceId: sentence.sourceId };
      if (ctx.usedTexts.has(cell.text)) continue;
      if (validateComparisonCell(cell, sentence.text)) {
        if (tier.kind === "amount") {
          const marker = taxMarkerFor(sentence, bound);
          if (marker && !cell.text.includes(marker)) cell.text = `${cell.text}（${marker}）`;
        }
        ctx.usedTexts.add(cell.text.replace(/（(?:税込|税別|税抜)）$/, ""));
        return { kind: tier.kind, cell };
      }
    }
  }
  return { kind: "none", cell: null };
}

function pickFeatureCell(
  bound: readonly BoundSentence[],
  ctx: CellCheckContext,
): ComparisonTableCell | null {
  let best: { sentence: BoundSentence; score: number } | null = null;
  for (const sentence of bound) {
    if (!FEATURE_CUE_PATTERN.test(sentence.text)) continue;
    if (!attributionOk(sentence, ctx) || !genreFitFeature(sentence, ctx)) continue;
    if (ctx.usedTexts.has(clipCellText(sentence.text))) continue;
    const cues = (sentence.text.match(new RegExp(FEATURE_CUE_PATTERN.source, "g")) ?? []).length;
    const lengthScore = sentence.text.length >= 20 && sentence.text.length <= 120 ? 1 : 0;
    const score = cues * 2 + lengthScore + (sentence.dedicated ? 1 : 0);
    if (!best || score > best.score) best = { sentence, score };
  }
  if (!best) return null;
  const cell = { text: clipCellText(best.sentence.text), sourceId: best.sentence.sourceId };
  if (!validateComparisonCell(cell, best.sentence.text)) return null;
  ctx.usedTexts.add(cell.text);
  return cell;
}

/**
 * Build the deterministic rows for the discovered entities from
 * the adopted sources. Pure and synchronous — it runs BEFORE the
 * synthesis attempt in the chat path.
 */
export function buildComparisonRows(
  entities: readonly ComparisonTableEntityInput[],
  sources: readonly ComparisonTableSource[],
  options?: { genreTerms?: readonly string[] },
): ComparisonTableRow[] {
  // Row de-duplication (ChatGPT functional audit 2026-12-07,
  // production ce3a395b: the same two companies were rendered
  // twice). A repeated identity key — or a repeated display
  // name — keeps the first occurrence, whose dedicated sources
  // were adopted first.
  const seenKeys = new Set<string>();
  const seenNames = new Set<string>();
  const uniqueEntities = entities.filter((entity) => {
    if (seenKeys.has(entity.key) || seenNames.has(entity.name)) return false;
    seenKeys.add(entity.key);
    seenNames.add(entity.name);
    return true;
  });
  // One used-text set across all rows: check ⑥ (the same
  // evidence sentence may not fill two rows).
  const usedTexts = new Set<string>();
  return uniqueEntities.map((entity) => {
    const bound = boundSentences(entity, uniqueEntities, sources);
    const ctx: CellCheckContext = {
      genreTerms: options?.genreTerms ?? [],
      usedTexts,
      hasOfficialDomains: (entity.officialDomains?.length ?? 0) > 0,
    };
    const price = pickPriceCell(bound, ctx);
    const feature = pickFeatureCell(bound, ctx);
    return { name: entity.name, priceKind: price.kind, price: price.cell, feature };
  });
}

/**
 * Row completeness (second design §3): a row is complete only
 * with a fee state that is a fact — an amount, a free statement,
 * or a confirmed 要見積／非公開 (a "no statement" cell is NOT a
 * valid state any more) — plus a grounded feature and, by
 * construction, its cited sources. Incomplete rows are excluded
 * from the table and reported with the reason, never rendered
 * with a placeholder.
 */
export interface ComparisonRowExclusion {
  name: string;
  reason: "fee" | "feature";
}

export function partitionComparisonRows(
  rows: readonly ComparisonTableRow[],
): { complete: ComparisonTableRow[]; exclusions: ComparisonRowExclusion[] } {
  const complete: ComparisonTableRow[] = [];
  const exclusions: ComparisonRowExclusion[] = [];
  for (const row of rows) {
    if (row.priceKind === "none" || !row.price) {
      exclusions.push({ name: row.name, reason: "fee" });
    } else if (!row.feature) {
      exclusions.push({ name: row.name, reason: "feature" });
    } else {
      complete.push(row);
    }
  }
  return { complete, exclusions };
}

export type ComparisonTableGateReason =
  | "ok"
  | "too-few-rows"
  | "no-cited-sources"
  | "unknown-cited-source"
  | "duplicate-row"
  | "verbatim-failed"
  | "no-confirmed-fact";

export interface ComparisonTableGateResult {
  ok: boolean;
  reason: ComparisonTableGateReason;
}

/**
 * Final display gate (ChatGPT diagnosis P3/P4, production
 * re-measurement 2026-12-07 — the most important item): the
 * deterministic table is delivered as the final answer only
 * when it is structurally sound. A table that fails any check
 * is not shown as a completed comparison — the chat layer falls
 * back to the partial answer instead. The caller passes only
 * COMPLETE rows (partitionComparisonRows): since the second
 * design (2026-12-07), a "no statement" price cell is not a
 * valid row state — incomplete companies are excluded with
 * their reason stated, and the table stands on the complete
 * rows alone, even a single one when collection is exhausted.
 * The gate fails when no complete row remains, the table cites
 * no source or an unknown source, repeats a company, or a
 * cell's numbers no longer appear verbatim in its cited source.
 */
export function validateComparisonTableDelivery(
  rows: readonly ComparisonTableRow[],
  sources: readonly ComparisonTableSource[],
): ComparisonTableGateResult {
  if (rows.length < 1) return { ok: false, reason: "too-few-rows" };
  const byId = new Map(sources.map((source) => [source.id, source]));
  // The same URL canonicalisation as the renderer (a trailing
  // slash or a # fragment does not make a second source).
  const canonical = new Map<string, string>();
  const byUrl = new Map<string, string>();
  for (const source of sources) {
    const urlKey = source.url.split("#")[0].replace(/\/$/, "");
    const first = byUrl.get(urlKey);
    if (first) canonical.set(source.id, first);
    else {
      byUrl.set(urlKey, source.id);
      canonical.set(source.id, source.id);
    }
  }
  const canonicalId = (id: string): string => canonical.get(id) ?? id;
  const seenNames = new Set<string>();
  const citedIds = new Set<string>();
  let confirmedFact = false;
  for (const row of rows) {
    if (seenNames.has(row.name)) return { ok: false, reason: "duplicate-row" };
    seenNames.add(row.name);
    if (row.priceKind !== "none" || row.feature) confirmedFact = true;
    for (const cell of [row.price, row.feature]) {
      if (!cell) continue;
      const cited = canonicalId(cell.sourceId);
      citedIds.add(cited);
      const source = byId.get(cited);
      if (!source) return { ok: false, reason: "unknown-cited-source" };
      if (!validateComparisonCell(cell, `${source.title} ${source.excerpt}`)) {
        return { ok: false, reason: "verbatim-failed" };
      }
    }
  }
  if (citedIds.size === 0) return { ok: false, reason: "no-cited-sources" };
  if (!confirmedFact) return { ok: false, reason: "no-confirmed-fact" };
  return { ok: true, reason: "ok" };
}

const NO_PRICE_STATEMENT = "取得した出典に料金の記載なし";
const NO_FEATURE_STATEMENT = "取得した出典に特徴の記載なし";

/**
 * Render the rows as the answer body: a markdown comparison table
 * with per-cell citations, the mechanical-extraction note, and
 * the source list in the grounded answers' card idiom.
 */
export function renderComparisonTableAnswer(
  rows: readonly ComparisonTableRow[],
  sources: readonly ComparisonTableSource[],
  language: "ja" | "en",
  exclusions?: readonly ComparisonRowExclusion[],
): string {
  if (rows.length === 0) return "";
  // Source de-duplication (ChatGPT functional audit 2026-12-07,
  // production ce3a395b: the same roundup article appeared
  // twice in the source list). Two pool entries with the same
  // URL are one source: cell citations remap to the first
  // entry's id and the list shows the URL once.
  const canonical = new Map<string, string>();
  const byUrl = new Map<string, string>();
  for (const source of sources) {
    const urlKey = source.url.split("#")[0].replace(/\/$/, "");
    const first = byUrl.get(urlKey);
    if (first) canonical.set(source.id, first);
    else {
      byUrl.set(urlKey, source.id);
      canonical.set(source.id, source.id);
    }
  }
  const canonicalId = (id: string): string => canonical.get(id) ?? id;
  const citedIds = new Set<string>();
  for (const row of rows) {
    if (row.price) citedIds.add(canonicalId(row.price.sourceId));
    if (row.feature) citedIds.add(canonicalId(row.feature.sourceId));
  }
  const cellText = (cell: ComparisonTableCell | null, noneText: string): string =>
  cell ? `${cell.text} [${canonicalId(cell.sourceId)}]` : noneText;
  // Excluded companies are named with their reason (second
  // design §3): the reader learns who is missing and why,
  // instead of meeting a placeholder cell.
  const exclusionNotes = (exclusions ?? []).map((exclusion) =>
    language === "en"
      ? `${exclusion.name} is not included: no source statement grounding its ${exclusion.reason === "fee" ? "fee" : "features"} could be retrieved.`
      : `なお、${exclusion.name}については、${exclusion.reason === "fee" ? "料金" : "特徴"}の根拠となる出典の記述が取得できなかったため、この比較には含めていません。`);
  const exclusionBlock = exclusionNotes.length > 0 ? `\n\n${exclusionNotes.join("\n")}` : "";
  if (language === "en") {
    const lines = rows.map((row) =>
      `| ${row.name} | ${cellText(row.price, "No fee statement in the retrieved sources")} | ${cellText(row.feature, "No feature statement in the retrieved sources")} |`);
    const sourceList = sources
    .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
    .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
    .join("\n\n");
    return `Here is the comparison built from the retrieved sources.\n\n| Company | Fee | Features |\n| --- | --- | --- |\n${lines.join("\n")}${exclusionBlock}\n\nFees and features are mechanically excerpted from the sources; please check each company's official information for the latest terms.\n\n## Sources\n\n${sourceList}`;
  }
  const lines = rows.map((row) =>
    `| ${row.name} | ${cellText(row.price, NO_PRICE_STATEMENT)} | ${cellText(row.feature, NO_FEATURE_STATEMENT)} |`);
  const sourceList = sources
  .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
  .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
  .join("\n\n");
  return `取得した出典の記述から、料金と特徴を比較します。\n\n| 会社 | 料金 | 特徴 |\n| --- | --- | --- |\n${lines.join("\n")}${exclusionBlock}\n\n料金・特徴は出典の記述を機械的に抜き出したものです。金額は出典の記載時点のもので、最新の条件は各社の公式情報をご確認ください。\n\n## 出典\n\n${sourceList}`;
}

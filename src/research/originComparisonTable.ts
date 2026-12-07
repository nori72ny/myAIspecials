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
 * never fee facts. A company whose fee no adopted source states
 * gets the honest "no statement in the retrieved sources" cell,
 * which the acceptance criteria count as a valid cell (a fee
 * that is not public must not be invented).
 */
import { splitGroundedResearchSentences } from "./groundedResearchSynthesisV12.js";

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
}

/** A title that marks a comparison / roundup article: its body
 * describes several companies, so a sentence that names nobody
 * cannot be attributed to the page's owner by the dedicated
 * blanket alone (production re-measurement 2026-12-07, Q3: a
 * 「10名以下は定額」 note from one company's comparison guide
 * landed in another company's row). */
const COMPARISON_ARTICLE_TITLE_PATTERN = /(比較|おすすめ|選|ランキング|徹底)/;

function boundSentences(
  entity: ComparisonTableEntityInput,
  otherKeys: readonly string[],
  sources: readonly ComparisonTableSource[],
): BoundSentence[] {
  const dedicatedIds = new Set(entity.dedicatedSourceIds);
  const bound: BoundSentence[] = [];
  let order = 0;
  for (const source of sources) {
    const isDedicated = dedicatedIds.has(source.id);
    const isComparisonArticle = COMPARISON_ARTICLE_TITLE_PATTERN.test(source.title);
    // The company most recently named in this source (document
    // order): inside a comparison article, a nameless sentence
    // belongs to the section of the company named just before it,
    // not to the page's owner. The title does not set it — a
    // guide's title names its publisher, not the section that
    // follows.
    let lastNamedKey: string | null = null;
    const segments: { text: string; setsLastNamed: boolean }[] = [
      { text: source.title, setsLastNamed: false },
      { text: source.excerpt, setsLastNamed: true },
    ];
    for (const segment of segments) {
      for (const sentence of splitGroundedResearchSentences(segment.text)) {
        order += 1;
        const compact = sentence.replace(/[・\s　]/g, "");
        const namesEntity = sentence.includes(entity.name) || (entity.key.length > 0 && compact.includes(entity.key));
        const namedOtherKeys = otherKeys.filter((key) => key.length > 0 && compact.includes(key));
        if (segment.setsLastNamed) {
          if (namesEntity && namedOtherKeys.length === 0) lastNamedKey = entity.key;
          else if (!namesEntity && namedOtherKeys.length === 1) lastNamedKey = namedOtherKeys[0] ?? null;
        }
        if (namedOtherKeys.length > 0) continue;
        if (namesEntity) {
          bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order });
        } else if (isComparisonArticle) {
          // No blanket attribution on a comparison article: bind a
          // nameless sentence only to the company whose section it
          // sits in. A nameless sentence before any company is
          // named binds to nobody.
          if (lastNamedKey === entity.key) {
            bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order });
          }
        } else if (isDedicated) {
          bound.push({ text: sentence, sourceId: source.id, dedicated: isDedicated, order });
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

function pickPriceCell(bound: readonly BoundSentence[]): { kind: ComparisonPriceKind; cell: ComparisonTableCell | null } {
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
      const cell = { text: clipCellText(sentence.text), sourceId: sentence.sourceId };
      if (validateComparisonCell(cell, sentence.text)) {
        if (tier.kind === "amount") {
          const marker = taxMarkerFor(sentence, bound);
          if (marker && !cell.text.includes(marker)) cell.text = `${cell.text}（${marker}）`;
        }
        return { kind: tier.kind, cell };
      }
    }
  }
  return { kind: "none", cell: null };
}

function pickFeatureCell(bound: readonly BoundSentence[]): ComparisonTableCell | null {
  let best: { sentence: BoundSentence; score: number } | null = null;
  for (const sentence of bound) {
    if (!FEATURE_CUE_PATTERN.test(sentence.text)) continue;
    const cues = (sentence.text.match(new RegExp(FEATURE_CUE_PATTERN.source, "g")) ?? []).length;
    const lengthScore = sentence.text.length >= 20 && sentence.text.length <= 120 ? 1 : 0;
    const score = cues * 2 + lengthScore + (sentence.dedicated ? 1 : 0);
    if (!best || score > best.score) best = { sentence, score };
  }
  if (!best) return null;
  const cell = { text: clipCellText(best.sentence.text), sourceId: best.sentence.sourceId };
  return validateComparisonCell(cell, best.sentence.text) ? cell : null;
}

/**
 * Build the deterministic rows for the discovered entities from
 * the adopted sources. Pure and synchronous — it runs BEFORE the
 * synthesis attempt in the chat path.
 */
export function buildComparisonRows(
  entities: readonly ComparisonTableEntityInput[],
  sources: readonly ComparisonTableSource[],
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
  const keys = uniqueEntities.map((entity) => entity.key);
  return uniqueEntities.map((entity, index) => {
      const otherKeys = keys.filter((_, otherIndex) => otherIndex !== index);
      const bound = boundSentences(entity, otherKeys, sources);
      const price = pickPriceCell(bound);
      const feature = pickFeatureCell(bound);
      return { name: entity.name, priceKind: price.kind, price: price.cell, feature };
    });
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
 * back to the partial answer instead. An honest
 * "no statement" price cell is NOT a failure (a fee that is
 * not public must not be invented); the gate fails only when
 * the table carries no confirmed fact at all, cites no source,
 * cites an unknown source, repeats a company, or a cell's
 * numbers no longer appear verbatim in its cited source.
 */
export function validateComparisonTableDelivery(
  rows: readonly ComparisonTableRow[],
  sources: readonly ComparisonTableSource[],
): ComparisonTableGateResult {
  if (rows.length < 2) return { ok: false, reason: "too-few-rows" };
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
  if (language === "en") {
    const lines = rows.map((row) =>
      `| ${row.name} | ${cellText(row.price, "No fee statement in the retrieved sources")} | ${cellText(row.feature, "No feature statement in the retrieved sources")} |`);
    const sourceList = sources
    .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
    .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
    .join("\n\n");
    return `Here is the comparison built from the retrieved sources.\n\n| Company | Fee | Features |\n| --- | --- | --- |\n${lines.join("\n")}\n\nFees and features are mechanically excerpted from the sources; please check each company's official information for the latest terms.\n\n## Sources\n\n${sourceList}`;
  }
  const lines = rows.map((row) =>
    `| ${row.name} | ${cellText(row.price, NO_PRICE_STATEMENT)} | ${cellText(row.feature, NO_FEATURE_STATEMENT)} |`);
  const sourceList = sources
  .filter((source) => source.id === canonicalId(source.id) && citedIds.has(source.id))
  .map((source) => `### ${source.id}\n[${source.title}](${source.url})`)
  .join("\n\n");
  return `取得した出典の記述から、料金と特徴を比較します。\n\n| 会社 | 料金 | 特徴 |\n| --- | --- | --- |\n${lines.join("\n")}\n\n料金・特徴は出典の記述を機械的に抜き出したものです。金額は出典の記載時点のもので、最新の条件は各社の公式情報をご確認ください。\n\n## 出典\n\n${sourceList}`;
}

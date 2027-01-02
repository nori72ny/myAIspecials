/**
 * Deterministic reconstruction of a research answer from already
 * retrieved evidence (K-06 案A, SOURCES_ONLY_FALLBACK_DIAGNOSIS_
 * 2026-11-25).
 *
 * When the model synthesis is not adopted (provider failure or
 * citation-validation rejection), the chat path used to land
 * directly on the sources-only partial answer — a failure notice
 * plus a source list — even when the retrieved sources themselves
 * already state the answer. This module assembles an answer from
 * the existing verified assets only, with no new generation:
 *
 *  (a) the evidence packet's answer-bearing sentences
 *      (groundedResearchEvidencePacket.ts), restricted to
 *      excerpt-origin sentences that carry the question's own keys
 *      AND an answer-bearing signal of their own (a number, a value
 *      term, or two distinct key matches — a sentence that merely
 *      restates the question's framing is not an answer), presented
 *      as verbatim source statements under the partial answer's R-1
 *      hygiene (prepareGroundedResearchVerbatimSentence) — never
 *      truncated, because a truncated sentence is no longer
 *      verbatim; and
 *  (b) the PR-3/PR-4 value-vote template
 *      (groundedResearchTemplateFallback.ts), computed in enforce
 *      form: a scalar value confirmed across independent sources,
 *      stated directly with its as-of date.
 *
 * Establishment discipline: the reconstruction is established only
 * when the vote fires or at least one sentence survives every gate
 * above — plus the two explicit-abstention landings (rank-order,
 * and commercial-attribute asks whose retrieved sentences state no
 * such figure), where quoting the retrieved text would pose as an
 * answer it is not. Anything less returns not-established and the
 * caller falls back to the standing partial answer — the
 * reconstruction can only ever replace the sources-only template,
 * never an adopted synthesis, and never make a landing worse.
 * Numeric discipline
 * holds by construction: every number in the output comes from a
 * confirmed vote value or from inside a verbatim source sentence
 * cited to that source.
 *
 * Follow-up measure C (ANSWER_SOURCES_ONLY_DIAGNOSIS_2026-11-26)
 * adds an edition discipline to the packet-sentences selection:
 * when a sentence from an official-tier source at the pool's latest
 * stated edition is carried, sentences from sources stating a
 * strictly older edition are excluded, so a superseded edition's
 * value is never quoted alongside the current release.
 *
 * DR-P24 measure 3 (2026-12-01) supersedes that trigger: whenever
 * the pool states a target edition, a quoted sentence must match
 * it — its period read from its own statement first, then its
 * source's title — because the production failure quoted
 * snippets whose periods were readable in their own text but
 * whose sources stated no title edition, under a landing whose
 * carried sentences included no current official one.
 */
import type { OriginResearchSource } from "../legacy/originResearchSource.js";
import {
  buildGroundedResearchEvidencePacket,
  extractPacketQuestionKeys,
  packetSentenceHasAnswerBearingSignal,
  packetSentenceIsFileDescription,
} from "./groundedResearchEvidencePacket.js";
import {
  countRequestedIndicatorSlots,
  tryRecoveryTemplateFallback,
  type RecoveryTemplateFallbackResult,
} from "./groundedResearchTemplateFallback.js";
import { extractRecoveryValues } from "./groundedResearchValueExtraction.js";
import {
  buildRankOrderAbstention,
  tryBuildRankListAnswer,
} from "./groundedResearchRankList.js";
import {
  buildOriginFactRecords,
  type OriginFactRecord,
} from "./originFactLedger.js";
import { prepareGroundedResearchVerbatimSentence } from "./groundedResearchV11.js";
import {
  originQuotedValuePeriodAnnotation,
  originSourcePeriodAnnotation,
  parseOriginOfficialEdition,
} from "../search/originOfficialEdition.js";

/** At most this many verbatim sentences ride the reconstruction. */
export const GROUNDED_RESEARCH_RECONSTRUCTION_MAX_SENTENCES = 5;

/**
 * A prepared sentence longer than this is skipped, not truncated:
 * past this length the "sentence" is a page run, not a statement.
 */
export const GROUNDED_RESEARCH_RECONSTRUCTION_SENTENCE_MAX_CHARS = 240;

export type GroundedResearchReconstructionVia = "value-vote" | "ledger-partial" | "packet-sentences" | "rank-list" | "commercial-abstention";

export interface GroundedResearchReconstructionAttempt {
  established: boolean;
  /** Which component carries the answer (the vote wins when both fire). */
  via: GroundedResearchReconstructionVia | null;
  /** The assembled answer body (present only when established). */
  text?: string;
  /** Verbatim sentences included in the body. */
  sentenceCount: number;
  /** The value-vote outcome, for observability (codes only). */
  voteFired: boolean;
  voteType: RecoveryTemplateFallbackResult["type"];
  voteReason?: string;
  /** Fact-ledger L0 observation, passed through from the vote (shadow). */
  factLedger?: RecoveryTemplateFallbackResult["factLedger"];
}

/**
 * The period a sentence itself states, as a sort key
 * (year * 100 + month): the formal edition label when the
 * sentence carries one (parseOriginOfficialEdition), else a
 * year-bearing year-month mention in either calendar
 * (2025年9月度 / 令和7年12月の — the prose forms aggregator and
 * listing-page snippets actually use, which the title-edition
 * patterns, built on 月分 forms, do not read). Null when the
 * sentence states no year-bearing period.
 */
function statedPeriodSortKeyOf(sentenceText: string): number | null {
  const edition = parseOriginOfficialEdition(sentenceText);
  if (edition) return edition.sortKey;
  const normalized = (sentenceText ?? "").normalize("NFKC");
  const seireki = normalized.match(/(20\d{2})年(\d{1,2})月/);
  if (seireki) return Number(seireki[1]) * 100 + Number(seireki[2]);
  const wareki = normalized.match(/令和(元|\d{1,2})年(\d{1,2})月/);
  if (wareki) return (2018 + (wareki[1] === "元" ? 1 : Number(wareki[1]))) * 100 + Number(wareki[2]);
  return null;
}

function sourceDomain(source: OriginResearchSource): string {
  if (source.domain) return source.domain;
  try {
    return new URL(source.url).hostname;
  } catch {
    return "";
  }
}

/**
 * The source's publication/revision date as a reader-facing
 * annotation (round-8 measure E: F_GROUP_ROUND8_PROBE_2026-11-26 /
 * ROUND8_AGGREGATION_2026-11-26, the F-03 shape). The packet-
 * sentences landing quotes sources of different vintages side by
 * side; without a date, a stale value ("現在 1.00%") reads as
 * current simply because it is quoted prominently. The annotation
 * sits OUTSIDE the quote, so the quoted sentence stays verbatim —
 * it labels the source's date, it does not edit its statement. A
 * source with no parseable date gets no annotation: an unknown
 * vintage is shown as unknown, never dressed up with a guessed
 * date. The vote line needs none — the template already states its
 * value with its as-of date.
 */
function sourceDateAnnotation(source: OriginResearchSource, language: "ja" | "en"): string {
  // Follow-up measure 3: the annotation names the source's
  // EDITION when its title states one （対象：令和○年○月分） —
  // a statistics release is current or stale by the period it
  // reports, not by the day its page was posted — and falls back
  // to the measure-E date rule otherwise. The shared reader
  // (originSourcePeriodAnnotation) keeps both landings on one
  // rule: edition first, stated date second, nothing when the
  // source states neither.
  return originSourcePeriodAnnotation(source, language);
}

/**
 * The unified source list (grounded numbering). When
 * `onlyIndices` is given, only the sources that actually
 * contributed to the displayed answer are listed — retrieved
 * but unused sources (out-of-scope excerpts that rode along on
 * relevance alone) no longer pad the list (2027-01-02 external
 * inspection Q1/Q2). Original S-numbers are preserved, so body
 * citations still resolve.
 */
function buildReconstructionSourceList(
  sources: readonly OriginResearchSource[],
  language: "ja" | "en",
  onlyIndices?: readonly number[],
): string {
  const shown = onlyIndices
    ? [...new Set(onlyIndices)].sort((a, b) => a - b)
        .filter((index) => sources[index] !== undefined)
        .map((index) => ({ source: sources[index], index }))
    : sources.map((source, index) => ({ source, index }));
  const lines = shown.map(({ source, index }) => {
    const id = `S${index + 1}`;
    const domain = sourceDomain(source);
    const head = language === "en"
      ? (domain ? `- ${id}: ${source.title} (${domain})` : `- ${id}: ${source.title}`)
      : (domain ? `- ${id}: ${source.title}（${domain}）` : `- ${id}: ${source.title}`);
    const annotation = sourceDateAnnotation(source, language);
    return `${annotation ? `${head} ${annotation}` : head}\n  ${source.url}`;
  });
  return `${language === "en" ? "## Sources" : "## 出典"}\n${lines.join("\n")}`;
}

/**
 * Fact-ledger L4 (slice (a)): the partial-answer stage of the
 * fallback ladder, between the template reconstruction and the
 * raw packet sentences. When the vote cannot settle the pool,
 * the answer is assembled from CONFIRMED facts only — a value
 * stated as a headline, published fact by an official source, or
 * as a headline by two or more independent domains — and what
 * could not be confirmed is said so, in words, instead of being
 * dumped as raw excerpts. Two forms:
 *
 * - one confirmed value: it is presented, quoted from its own
 *   statement, with the unconfirmed values named as unconfirmed.
 *   The statement must state its own period (or its source's
 *   title an edition): a fact whose period cannot be read is not
 *   presented as the answer's confirmed range.
 * - several confirmed values that disagree: the disagreement
 *   itself is the finding — each value is quoted from its own
 *   statement and the text says the pool does not settle it.
 *
 * Returns null when no fact is confirmed; the caller then falls
 * to the packet sentences exactly as before.
 */
function buildLedgerPartialAnswer(input: {
  question: string;
  sources: readonly OriginResearchSource[];
  language: "ja" | "en";
}): { text: string; sentenceCount: number; usedSourceIndices: number[] } | null {
  const { question, sources, language } = input;
  // A multi-indicator question is not one fact's question: the
  // vote declines it by design (multi-indicator-question) and
  // the packet sentences carry all of its indicators. The
  // partial stage, which settles a single value, must not
  // pre-empt that landing.
  if (countRequestedIndicatorSlots(question) > 1) return null;
  const records = buildOriginFactRecords(
    extractRecoveryValues(sources, question, { includeForecast: true }),
    null,
  );
  // A record's statementId indexes the packet the extractor built
  // PER SOURCE (one packet per source), not a combined packet —
  // the statement text is recovered from that same per-source
  // packet, cached here per source.
  const packetBySource = new Map<number, ReturnType<typeof buildGroundedResearchEvidencePacket>>();
  const statementTextOf = (record: OriginFactRecord): string | null => {
    const match = /^stmt-(\d+)-(\d+)$/.exec(record.statementId);
    if (!match) return null;
    const sourceIndex = Number(match[1]);
    const source = sources[sourceIndex];
    if (!source) return null;
    let packet = packetBySource.get(sourceIndex);
    if (!packet) {
      packet = buildGroundedResearchEvidencePacket([source], question);
      packetBySource.set(sourceIndex, packet);
    }
    const sentence = packet.sentences[Number(match[2])];
    return sentence ? sentence.text : null;
  };
  // The pool's edition discipline (DR-P24 measure 3, the same
  // rule the packet sentences ride under): when any source's
  // title names an edition, a fact rides only when its own
  // period — read from its statement first, then its source's
  // title — matches the pool's latest edition. Without it, a
  // superseded edition's value would be presented as the
  // confirmed range next to the current release.
  const sourceEditions = sources.map((source) => {
    const edition = parseOriginOfficialEdition(source.title ?? "");
    return edition ? edition.sortKey : null;
  });
  const latestEdition = sourceEditions.reduce<number | null>(
    (latest, sortKey) => (sortKey !== null && (latest === null || sortKey > latest) ? sortKey : latest),
    null,
  );
  const periodOf = (record: OriginFactRecord): number | null => {
    const statementText = statementTextOf(record);
    if (statementText) {
      const period = statedPeriodSortKeyOf(statementText);
      if (period !== null) return period;
    }
    const match = /^stmt-(\d+)-/.exec(record.statementId);
    return match ? sourceEditions[Number(match[1])] : null;
  };
  const headlinePublished = records.filter((record) => {
    if (record.role !== "headline" || record.informationStatus !== "published") return false;
    if (latestEdition === null) return true;
    return periodOf(record) === latestEdition;
  });
  if (headlinePublished.length === 0) return null;

  interface ConfirmedGroup {
    key: string;
    displayValue: string;
    records: OriginFactRecord[];
    domains: Set<string>;
    official: boolean;
  }
  const groups = new Map<string, ConfirmedGroup>();
  for (const record of headlinePublished) {
    const key = `${record.value}\u0000${record.unit ?? ""}`;
    const domain = record.sourceId.slice(record.sourceId.indexOf(":") + 1);
    const group = groups.get(key) ?? {
      key,
      displayValue: record.displayValue,
      records: [],
      domains: new Set<string>(),
      official: false,
    };
    group.records.push(record);
    group.domains.add(domain);
    if (record.authorityTier === "official") group.official = true;
    groups.set(key, group);
  }
  const confirmed = [...groups.values()].filter(
    (group) => group.official || group.domains.size >= 2,
  );
  if (confirmed.length === 0) return null;

  const quoteOf = (record: OriginFactRecord): { line: string; record: OriginFactRecord } | null => {
    const match = /^stmt-(\d+)-(\d+)$/.exec(record.statementId);
    if (!match) return null;
    const sourceIndex = Number(match[1]);
    const statementText = statementTextOf(record);
    if (!statementText) return null;
    const prepared = prepareGroundedResearchVerbatimSentence(statementText);
    if (!prepared || prepared.length > GROUNDED_RESEARCH_RECONSTRUCTION_SENTENCE_MAX_CHARS) return null;
    const source = sources[sourceIndex];
    if (!source) return null;
    const citation = `[S${sourceIndex + 1}](${source.url})`;
    return {
      line: language === "en" ? `"${prepared}" ${citation}` : `「${prepared}」 ${citation}`,
      record,
    };
  };
  const sourceIndexOf = (record: OriginFactRecord): number =>
    Number(record.sourceId.slice(4, record.sourceId.indexOf(":")));
  const bestQuoteOf = (group: ConfirmedGroup) => {
    const ordered = [...group.records].sort(
      (a, b) =>
        Number(b.authorityTier === "official") - Number(a.authorityTier === "official")
        || sourceIndexOf(a) - sourceIndexOf(b),
    );
    for (const record of ordered) {
      const quote = quoteOf(record);
      if (quote) return quote;
    }
    return null;
  };

  const blocks: string[] = [];
  if (confirmed.length === 1) {
    const group = confirmed[0];
    const quote = bestQuoteOf(group);
    if (!quote) return null;
    // The confirmed fact must carry a readable period: its own
    // (quoted) statement states one, or its source's title names
    // an edition.
    const statementPeriod = (() => {
      const match = /^stmt-(\d+)-(\d+)$/.exec(quote.record.statementId);
      if (!match) return null;
      const statementText = statementTextOf(quote.record);
      if (statementText) {
        const period = statedPeriodSortKeyOf(statementText);
        if (period !== null) return period;
      }
      const source = sources[Number(match[1])];
      const edition = source ? parseOriginOfficialEdition(source.title ?? "") : null;
      return edition ? edition.sortKey : null;
    })();
    if (statementPeriod === null) return null;
    blocks.push(language === "en"
      ? "Here is the range that could be confirmed from the retrieved sources:"
      : "取得した出典から確認できた範囲でお伝えします。");
    blocks.push(quote.line);
    const unconfirmedValues = [
      ...new Set(
        records
          .filter((record) => `${record.value}\u0000${record.unit ?? ""}` !== group.key)
          .map((record) => record.displayValue),
      ),
    ];
    if (unconfirmedValues.length > 0) {
      blocks.push(language === "en"
        ? `(Other values (${unconfirmedValues.join(", ")}) also appear in the sources, but they could not be confirmed, so they are not stated as the answer.)`
        : `（このほかに ${unconfirmedValues.join("、")} という記述もありましたが、裏付けが取れなかったため、答えとしては確定できませんでした。）`);
    }
    const usedSourceIndices = [Number(/^stmt-(\d+)-/.exec(quote.record.statementId)?.[1] ?? -1)]
      .filter((index) => index >= 0);
    blocks.push(buildReconstructionSourceList(sources, language, usedSourceIndices));
    return { text: blocks.join("\n\n"), sentenceCount: 1, usedSourceIndices };
  }

  // Confirmed values that disagree: the disagreement is the
  // finding, stated as such — never a silent pick.
  const quotes: string[] = [];
  const quoteSourceIndices: number[] = [];
  for (const group of confirmed.slice(0, 3)) {
    const quote = bestQuoteOf(group);
    if (quote) {
      quotes.push(quote.line);
      const index = Number(/^stmt-(\d+)-/.exec(quote.record.statementId)?.[1] ?? -1);
      if (index >= 0) quoteSourceIndices.push(index);
    }
  }
  if (quotes.length < 2) return null;
  blocks.push(language === "en"
    ? "The retrieved sources state different values, so the value could not be settled. The confirmed statements are:"
    : "取得した出典によって値が分かれており、確定できませんでした。確認できた記述は次のとおりです。");
  blocks.push(quotes.join("\n"));
  blocks.push(buildReconstructionSourceList(sources, language, quoteSourceIndices));
  return { text: blocks.join("\n\n"), sentenceCount: quotes.length, usedSourceIndices: quoteSourceIndices };
}

/**
 * Commercial-attribute ask (2027-01-02 external re-inspection Q4):
 * 「○○カードの年会費はいくらですか」 retrieved a generic
 * credit-card article, synthesis was blocked, and the packet
 * landing quoted sentences that merely contained カード (and, in
 * one, an unrelated 「約150年」) — no fee was stated, yet no
 * abstention was stated either: an unrelated quote dump posed as
 * the answer. For a question that asks FOR a named commercial
 * figure (fee / price / rate …), a quoted sentence may ride only
 * when it states that attribute (or a synonym) together with a
 * commercial value; when no selected sentence does, the landing
 * is an explicit abstention, not the quote dump. Generic asks
 * （価格・料金・費用） accept any yen/dollar value statement, since
 * the value sentence often omits the generic noun; specific
 * attributes （年会費・還元率・手数料…) must be named, so a
 * sentence stating a DIFFERENT figure （入会金5,000円 answering a
 * 年会費 question) cannot ride. 「無料」 is a stated value, and so
 * is an explicitly undecided/unannounced figure （価格は未定です):
 * the source HAS stated the figure's status, so abstaining with
 * 「確認できませんでした」 would contradict it — the abstention
 * therefore never fires when a quotable excerpt sentence states
 * the figure/status, even if the packet relevance gate dropped
 * that sentence from the quote pool. A compound ask that also
 * asks a non-commercial facet （発売日と価格を教えて) keeps the
 * unfiltered quote pool: filtering to the price sentence — or
 * abstaining on the whole answer — would discard the other
 * facet the sources state.
 */
const COMMERCIAL_ATTRIBUTE_ASKS: readonly {
  ask: RegExp;
  stated: RegExp;
  labelJa: string;
  labelEn: string;
}[] = [
  { ask: /年会費/, stated: /年会費|年額/, labelJa: "年会費", labelEn: "annual fee" },
  { ask: /月額料金|月額/, stated: /月額|月々|毎月/, labelJa: "月額料金", labelEn: "monthly fee" },
  { ask: /還元率|ポイント還元/, stated: /還元率|ポイント還元|還元/, labelJa: "還元率", labelEn: "return rate" },
  { ask: /割引率/, stated: /割引率|割引/, labelJa: "割引率", labelEn: "discount rate" },
  { ask: /手数料/, stated: /手数料/, labelJa: "手数料", labelEn: "fee" },
  { ask: /入会金/, stated: /入会金/, labelJa: "入会金", labelEn: "joining fee" },
  { ask: /利用料金|利用料/, stated: /利用料金|利用料/, labelJa: "利用料金", labelEn: "usage fee" },
  { ask: /会費/, stated: /会費/, labelJa: "会費", labelEn: "membership fee" },
  { ask: /送料/, stated: /送料/, labelJa: "送料", labelEn: "shipping fee" },
  { ask: /参加費/, stated: /参加費/, labelJa: "参加費", labelEn: "participation fee" },
  { ask: /保険料/, stated: /保険料/, labelJa: "保険料", labelEn: "insurance premium" },
  { ask: /家賃/, stated: /家賃/, labelJa: "家賃", labelEn: "rent" },
  { ask: /学費|授業料/, stated: /学費|授業料/, labelJa: "学費・授業料", labelEn: "tuition" },
  { ask: /宿泊費|宿泊料金/, stated: /宿泊費|宿泊料金|宿泊料/, labelJa: "宿泊料金", labelEn: "lodging fee" },
  { ask: /annual fee/i, stated: /annual fee/i, labelJa: "年会費", labelEn: "annual fee" },
  { ask: /monthly fee/i, stated: /monthly fee/i, labelJa: "月額料金", labelEn: "monthly fee" },
  { ask: /cashback|return rate/i, stated: /cashback|return rate/i, labelJa: "還元率", labelEn: "cashback rate" },
  // Generic price asks last: a value statement alone may ride.
  { ask: /価格|値段|料金|費用|代金/, stated: /価格|値段|料金|費用|代金|円|ドル|\$|無料/, labelJa: "料金・価格", labelEn: "price" },
  { ask: /\bprice\b|\bcost\b/i, stated: /\bprice\b|\bcost\b|\$|dollars?|yen|free/i, labelJa: "料金・価格", labelEn: "price" },
];

const COMMERCIAL_VALUE_STATEMENT =
  /(?:\d[\d,]*(?:\.\d+)?\s*(?:万|億|千)?\s*(?:円|ドル|ユーロ|ポイント|パーセント|%|％|yen|dollars?|points?)|[$¥]\s*\d|無料|未定|未発表|未公表|\bfree\b|not (?:yet )?(?:announced|disclosed|decided))/i;

function commercialAttributeAsk(question: string) {
  const normalized = (question ?? "").normalize("NFKC");
  // Only a question asking FOR the figure: a calculation that
  // supplies its own numbers is the deterministic branch's, and a
  // comparison/recommendation ask is not settled by one figure.
  if (!/(?:いくら|何円|何%|何％|何パーセント|何ポイント|教えて|ですか|でしょうか|how much|what (?:is|are) the)/i.test(normalized)) {
    return null;
  }
  if (/おすすめ|比較|ランキング|選び方|どっち|どちら/.test(normalized)) return null;
  return COMMERCIAL_ATTRIBUTE_ASKS.find((entry) => entry.ask.test(normalized)) ?? null;
}

/** Compound ask also asking a non-commercial facet （発売日と価格）. */
const NON_COMMERCIAL_FACETS: readonly { ask: RegExp; stated: RegExp }[] = [
  { ask: /発売日|発売時期|release date/i, stated: /発売|release/i },
  { ask: /いつ|日程|スケジュール|when (?:is|does|will)/i, stated: /予定|発売|開催|実施/ },
  { ask: /仕様|スペック|specifications?/i, stated: /仕様|スペック/ },
  { ask: /機能/, stated: /機能/ },
  { ask: /性能/, stated: /性能/ },
  { ask: /方法|やり方/, stated: /方法|手順/ },
  { ask: /理由/, stated: /理由/ },
  { ask: /原因/, stated: /原因/ },
  { ask: /違い/, stated: /違い|異なる/ },
  { ask: /期限/, stated: /期限/ },
  { ask: /営業時間/, stated: /営業時間/ },
];

function asksNonCommercialFacet(question: string): boolean {
  const normalized = (question ?? "").normalize("NFKC");
  return NON_COMMERCIAL_FACETS.some((facet) => facet.ask.test(normalized));
}

function sentenceStatesCommercialAttribute(
  sentence: string,
  ask: (typeof COMMERCIAL_ATTRIBUTE_ASKS)[number],
): boolean {
  const normalized = sentence.normalize("NFKC");
  return ask.stated.test(normalized) && COMMERCIAL_VALUE_STATEMENT.test(normalized);
}

/**
 * Try the deterministic reconstruction over the kept grounded
 * sources. Pure and deterministic: no model, no network; the only
 * clock read is the caller-supplied `nowMs` handed to the value
 * vote's freshness discipline.
 */
export function tryGroundedResearchReconstruction(input: {
  question: string;
  sources: readonly OriginResearchSource[];
  language: "ja" | "en";
  nowMs?: number;
}): GroundedResearchReconstructionAttempt {
  const { question, sources, language } = input;
  // (b) The value vote, in enforce form: this landing exists
  // precisely for the cases the synthesis could not answer, and a
  // confirmed multi-source scalar is the strongest deterministic
  // answer the retrieved evidence can carry. (The PR-4 router sites
  // keep their own env-mode discipline; when that mode is enforce
  // the router's template site fires first and this module is never
  // reached.)
  const vote: RecoveryTemplateFallbackResult = tryRecoveryTemplateFallback({
    question,
    sources,
    mode: "enforce",
    nowMs: input.nowMs,
    language,
  });

  // (a) Packet sentences: excerpt-origin only (a title is a label,
  // not a statement), carrying at least one of the question's own
  // keys (the relevance gate — a sentence the packet scored on
  // answer-bearing signals alone, like a stray digit, is not shown
  // to answer this question), hygienic and complete or skipped.
  // Bare-number keys (the "1" of a product name like "X1") are not
  // relevance evidence: they substring-match almost any sentence
  // that contains a digit ("17時"), so the gate only honors word
  // keys and number-with-unit keys.
  const keys = extractPacketQuestionKeys(question)
    .filter((key) => !/^[\d,.]+$/.test(key.text));
  const packet = buildGroundedResearchEvidencePacket(sources, question);
  const seenPrepared = new Set<string>();
  const sentences: { prepared: string; sourceIndex: number; score: number; order: number }[] = [];
  packet.sentences.forEach((sentence, order) => {
    if (sentence.origin !== "excerpt") return;
    // Substance gate: a single key match is not enough on its own —
    // the sentence must also carry an answer-bearing signal (a
    // number or a value term) or match two distinct keys. Without
    // this, a sentence that merely restates the question's framing
    // (現在確認できた公開情報です for 今日の公開情報を調査して
    // ください) would pose as an answer.
    const matchedKeys = keys.filter((key) => sentence.text.includes(key.text));
    if (matchedKeys.length === 0) return;
    if (matchedKeys.length < 2 && !packetSentenceHasAnswerBearingSignal(sentence.text)) return;
    const prepared = prepareGroundedResearchVerbatimSentence(sentence.text);
    if (!prepared) return;
    if (prepared.length > GROUNDED_RESEARCH_RECONSTRUCTION_SENTENCE_MAX_CHARS) return;
    if (seenPrepared.has(prepared)) return;
    seenPrepared.add(prepared);
    sentences.push({ prepared, sourceIndex: sentence.sourceIndex, score: sentence.score, order });
  });
  // Round-5 measure 5-3b: file-description sentences (file guides
  // carrying no value) sort after every value-bearing sentence, so
  // the 5-sentence cap spends itself on statements before guides.
  // Demotion only — a pool whose sentences are all guide-shaped
  // keeps them, in the same score order as before.
  sentences.sort(
    (a, b) =>
      Number(packetSentenceIsFileDescription(a.prepared))
        - Number(packetSentenceIsFileDescription(b.prepared))
      || (b.score - a.score)
      || (a.order - b.order),
  );
  // DR-P24 measure 3 (supersedes the measure-C trigger of
  // ANSWER_SOURCES_ONLY_DIAGNOSIS_2026-11-26): when the pool states
  // a target edition — the newest edition any source's title
  // names — a quoted sentence rides only when its own period
  // MATCHES that edition. The period is read from the sentence's
  // own statement first (a quote is placed by the period it itself
  // names: the production snippets stated 2025年9月度 / 2025年12月
  // in their own text while their sources' titles named no
  // edition at all), then from its source's title edition. A
  // sentence whose period is older, or that states no period
  // while the pool names one, does not ride: the 2026-12-01
  // production landing quoted 2025 snippets from a keyword
  // listing page under a current-value head precisely because
  // unreadable vintages were treated as neutral and the old
  // trigger additionally required a current official sentence to
  // be carried first. With no edition anywhere in the pool the
  // filter is inert, exactly as before.
  const editionSortKeys = sources.map((source) => {
    const edition = parseOriginOfficialEdition(source.title ?? "");
    return edition ? edition.sortKey : null;
  });
  const latestEditionSortKey = editionSortKeys.reduce<number | null>(
    (latest, sortKey) =>
      sortKey !== null && (latest === null || sortKey > latest) ? sortKey : latest,
    null,
  );
  const eligible = latestEditionSortKey === null
    ? sentences
    : sentences.filter((sentence) => {
        const period = statedPeriodSortKeyOf(sentence.prepared)
          ?? editionSortKeys[sentence.sourceIndex]
          ?? null;
        return period === latestEditionSortKey;
      });
  const commercialAsk = vote.fired ? null : commercialAttributeAsk(question);
  // Compound facet ask （発売日と価格）: keep the unfiltered pool so
  // the non-commercial facet's sentences are not discarded.
  const eligibleForAsk = commercialAsk && !asksNonCommercialFacet(question)
    ? eligible.filter((sentence) => sentenceStatesCommercialAttribute(sentence.prepared, commercialAsk))
    : eligible;
  // The abstention claims the sources do not state the figure; that
  // claim is false when a quotable excerpt sentence states the
  // figure or its undecided status （価格は未定です), even if the
  // relevance/substance gate kept it out of the quote pool.
  const excerptStatesCommercialFigure = commercialAsk !== null && packet.sentences.some(
    (sentence) => sentence.origin === "excerpt"
      && sentence.text.length <= GROUNDED_RESEARCH_RECONSTRUCTION_SENTENCE_MAX_CHARS
      && sentenceStatesCommercialAttribute(sentence.text, commercialAsk),
  );
  // Same discipline for the compound facet: when an excerpt states
  // the asked non-commercial facet （発売されます), abstaining on
  // the whole answer would discard it; the partial landing stands.
  const askedFacets = NON_COMMERCIAL_FACETS.filter((facet) => facet.ask.test(question.normalize("NFKC")));
  const excerptStatesAskedFacet = askedFacets.length > 0 && packet.sentences.some(
    (sentence) => sentence.origin === "excerpt"
      && sentence.text.length <= GROUNDED_RESEARCH_RECONSTRUCTION_SENTENCE_MAX_CHARS
      && askedFacets.some((facet) => facet.stated.test(sentence.text.normalize("NFKC"))),
  );
  const selected = eligibleForAsk.slice(0, GROUNDED_RESEARCH_RECONSTRUCTION_MAX_SENTENCES);

  const base: GroundedResearchReconstructionAttempt = {
    established: false,
    via: null,
    sentenceCount: selected.length,
    voteFired: vote.fired,
    voteType: vote.type,
    ...(vote.reason ? { voteReason: vote.reason } : {}),
    ...(vote.factLedger ? { factLedger: vote.factLedger } : {}),
  };
  // Rank-order questions (2027-01-01 lake remeasurement): the
  // requested shape is a rank list, and neither the scalar vote
  // nor the excerpt dump answers in that shape. When the excerpts
  // state explicit ranks, the deterministic rank list
  // (groundedResearchRankList.ts) carries the landing — confirmed
  // ranks only, unresolved upper groups and gaps named, nothing
  // filled from memory. It precedes the ledger/packet stages for
  // this shape only; non-rank questions never reach it.
  if (sources.length > 0) {
    const rankList = tryBuildRankListAnswer({ question, sources, language });
    if (rankList) {
      return {
        ...base,
        established: true,
        via: "rank-list",
        text: `${rankList.text}\n\n${buildReconstructionSourceList(sources, language, rankList.usedSourceIndices)}`,
        sentenceCount: rankList.entryCount,
      };
    }
    // Rank-order question, no rank stated at the asked scope:
    // keep the asked shape and abstain in rank form instead of
    // falling through to the verbatim excerpt dump, which mixed
    // out-of-scope excerpts into a non-answer (2027-01-02
    // external inspection Q3). No source contributed a rank, so
    // no source list rides.
    const abstention = buildRankOrderAbstention(question, language);
    if (abstention) {
      return {
        ...base,
        established: true,
        via: "rank-list",
        text: abstention,
        sentenceCount: 0,
      };
    }
  }
  // Fact-ledger L4: the partial-answer stage sits between the
  // vote and the raw packet sentences — when the vote cannot
  // settle the pool but the ledger holds confirmed facts, the
  // landing is the confirmed range (or the stated disagreement),
  // not an undifferentiated excerpt dump.
  if (!vote.fired && sources.length > 0) {
    const partial = buildLedgerPartialAnswer({ question, sources, language });
    if (partial) {
      return {
        ...base,
        established: true,
        via: "ledger-partial",
        text: partial.text,
        sentenceCount: partial.sentenceCount,
      };
    }
  }
  // Commercial-attribute ask with no sentence stating the figure:
  // explicit abstention. Returning not-established would land on
  // the sources-only partial (the same unrelated excerpts), and
  // quoting them would pose as an answer — the Q4 defect. No
  // source list rides: none of the retrieved sources stated the
  // asked figure.
  if (commercialAsk && sources.length > 0 && selected.length === 0 && !excerptStatesCommercialFigure && !excerptStatesAskedFacet) {
    return {
      ...base,
      established: true,
      via: "commercial-abstention",
      text: language === "en"
        ? `The retrieved sources do not state the ${commercialAsk.labelEn} you asked about, so I cannot confirm it and will not state a figure. Please check the official source.`
        : `取得した出典からは、ご質問の${commercialAsk.labelJa}を確認できませんでした。具体的な数値は断定できないため、お答えしません。お手数ですが、公式の情報源でご確認ください。`,
      sentenceCount: 0,
    };
  }
  if (!vote.fired && selected.length === 0) return base;
  if (sources.length === 0) return base;

  const sentenceLines = selected.map((sentence) => {
    const source = sources[sentence.sourceIndex];
    const citation = `[S${sentence.sourceIndex + 1}](${source.url})`;
    // Measure E: the carrying source's date rides after the
    // citation, so a quoted value's vintage is visible at the
    // point where the value is read (see sourceDateAnnotation).
    // Certainty-display systematization (REFERENCE_EVALUATION_
    // MAXIMUM_2026-11-27 推奨2): when the source's vintage cannot
    // be read at all, a value-bearing quote that does not date
    // itself carries the explicit unknown marker instead of
    // silence — silence was indistinguishable from "current",
    // which is how undated stale values posed as the latest
    // figure (F-03 shape). The marker sits outside the quote,
    // like every annotation here, so the quote stays verbatim.
    const annotation = originQuotedValuePeriodAnnotation(
      source,
      language,
      sentence.prepared,
      packetSentenceHasAnswerBearingSignal(sentence.prepared),
    );
    const line = language === "en"
      ? `"${sentence.prepared}" ${citation}`
      : `「${sentence.prepared}」 ${citation}`;
    return annotation ? `${line} ${annotation}` : line;
  });

  // The vote's answer line carries no S-numbers (it names its
  // confirming domains in prose), so it composes safely with the
  // unified grounded numbering used by the sentence citations and
  // the source list. The template's own confirming-source list is
  // replaced by that unified list; if the template text ever loses
  // its source-section shape, the whole text is kept as-is instead
  // (defensive: never mangle a confirmed direct answer).
  let voteLine: string | null = null;
  if (vote.fired && vote.text) {
    const splitAt = vote.text.indexOf("\n\n## ");
    if (splitAt < 0) {
      // No recognizable source section to replace: keep the vote
      // text whole and let it stand alone rather than mixing two
      // numberings (or two source lists) into one body.
      return { ...base, established: true, via: "value-vote", text: vote.text, sentenceCount: 0 };
    }
    voteLine = vote.text.slice(0, splitAt);
  }

  const blocks: string[] = [];
  if (voteLine) {
    blocks.push(voteLine);
  } else {
    blocks.push(language === "en"
      ? "Here is what the retrieved sources themselves state on your question:"
      : "取得した出典の記述から、ご質問に関係する内容をそのままお伝えします。");
  }
  if (sentenceLines.length > 0) {
    blocks.push(sentenceLines.join("\n"));
  }
  // Packet-sentences landing: list only the sources whose
  // sentences are actually shown. The vote landing keeps the
  // full list — its confirming sources are named in prose, not
  // by index, so they cannot be narrowed here honestly.
  blocks.push(voteLine
    ? buildReconstructionSourceList(sources, language)
    : buildReconstructionSourceList(
        sources,
        language,
        selected.map((sentence) => sentence.sourceIndex),
      ));

  return {
    ...base,
    established: true,
    via: vote.fired ? "value-vote" : "packet-sentences",
    text: blocks.join("\n\n"),
  };
}

/**
 * Stable-fact table (STABLE_FACTS_AND_ESTAT_DESIGN_2026-11-28 §1;
 * claim-class routing per EXTERNAL_ADVICE_ADJUDICATION_2026-11-29:
 * S1 stable / S2 slow-moving facts are served from this bundled
 * table as the ONLY source of their numbers — never generated).
 *
 * A small set of institutional facts whose value changes only by
 * a public act (a statute, an announced policy decision), always
 * with a known effective date and a single authoritative
 * publisher. Those facts are not a search-and-synthesise target:
 * they are held with an applicability period and a review
 * deadline, answered deterministically while the entry is current,
 * and returned to the research route the moment the review
 * deadline passes — a stale value is never served as current
 * (the provider catalog's verifiedAt discipline, applied to the
 * facts themselves).
 *
 * Matching is whole-question strict and runs BEFORE any model:
 * a normalized alias dictionary names the subject, and what
 * remains of the question after the subject must reduce to a
 * bare current-value ask (frame words only). History, reasons,
 * outlook, comparisons and calculations never match — the
 * calculation parser upstream owns supplied-number shapes, and
 * everything else keeps its existing route.
 *
 * Rendering is template-only ({値, 時点, 出典, 法域}): the answer
 * is assembled from the entry, and verifyOriginStableFactAnswer
 * restores the template if any other path produced different
 * numbers for a table question.
 *
 * Rollout switch ORIGIN_STABLE_FACT_TABLE_MODE: "off" disables,
 * "shadow" records matches without serving, anything else
 * (including unset) serves the table. Default-on was adopted
 * 2026-12-20 after the Preview decisive-question failure: the
 * bundled entries are evidence-reviewed with review deadlines,
 * and leaving serving to a production-only env registration made
 * Preview (no Tavily/Groq keys) fall back to a slow model call
 * with no official source for a stable facility fact.
 */
import { originJstCivilDate } from "../lib/orchestration/OriginDateWeekdayVerification.js";

export type OriginStableFactClaimClass = "S1" | "S2";

export interface OriginStableFact {
  id: string;
  claimClass: OriginStableFactClaimClass;
  /** The subject as the answer names it (jurisdiction included). */
  displayName: string;
  /** The value phrase, exactly as the template states it. */
  valueText: string;
  /** First JST civil date the value applies ("YYYY-MM-DD"). */
  effectiveFrom: string;
  /** First JST civil date the value no longer applies, when a
   * successor is already fixed; null while open-ended. */
  effectiveUntil: string | null;
  /** When ORIGIN last confirmed the value on the official page. */
  confirmedAt: string;
  /** Last JST civil date the entry may be served; past it the
   * question falls back to the research route. */
  reviewAfter: string;
  sourcePublisher: string;
  sourceTitle: string;
  sourceUrl: string;
  supplement?: string;
  /** Normalized subject aliases (see normalizeStableFactText):
   * the question's subject must be one of these. */
  aliases: readonly string[];
}

export const ORIGIN_STABLE_FACTS: readonly OriginStableFact[] = [
  {
    id: "consumption-tax-rate",
    claimClass: "S1",
    displayName: "日本の消費税率",
    valueText: "10%（軽減税率の対象品目は8%）",
    effectiveFrom: "2019-10-01",
    effectiveUntil: null,
    // Confirmed on the National Tax Agency page below on
    // 2026-11-29 (standard 10% / reduced 8%, with the reduced
    // rate's scope as stated in the supplement).
    confirmedAt: "2026-11-29T05:33:00+09:00",
    // A temporary reduction of the food-and-beverage rate from
    // 2027-04-01 is published as a cabinet-approved outline
    // (2026-09-15) but is NOT enacted law yet (the NTA special
    // site says so itself), so no successor entry is registered.
    // Instead the review deadline is the last day the current
    // rates are certain: past 2027-03-31 this entry expires and
    // the question returns to the research route rather than
    // risk serving a superseded rate as current.
    reviewAfter: "2027-03-31",
    sourcePublisher: "国税庁",
    sourceTitle: "消費税の基本的なしくみ",
    sourceUrl: "https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6101.htm",
    supplement: "2019年10月1日から適用されています。軽減税率の対象は、酒類・外食を除く飲食料品と、定期購読契約が締結された週2回以上発行される新聞です。",
    aliases: [
      "消費税率",
      "消費税の税率",
      "消費税の標準税率",
      "消費税の軽減税率",
      "標準税率と軽減税率",
      "消費税の標準税率と軽減税率",
      "軽減税率",
      "標準税率",
    ],
  },
  {
    id: "boj-policy-rate",
    claimClass: "S2",
    displayName: "日銀の政策金利（無担保コール翌日物の誘導目標）",
    valueText: "1.25%程度",
    // Decided at the 2026-09-18 Monetary Policy Meeting; the
    // statement's own footnote puts the new guideline into
    // effect on 2026-09-24. Maintained at the 2026-10-30 meeting.
    effectiveFrom: "2026-09-24",
    // Superseded by the 2026-12-18 decision below, applicable
    // from the next business day, 2026-12-21.
    effectiveUntil: "2026-12-21",
    // Confirmed first-hand on boj.or.jp on 2026-11-29 (the
    // 2026-10-30 statement: "around 1.25 percent", 8-1 vote).
    confirmedAt: "2026-11-29T05:32:00+09:00",
    // Next meeting is 2026-12-17/18 (the Bank's published
    // schedule); the review deadline is its final day + 3 days.
    // Past it the entry expires even if the rate was in fact
    // held — re-confirmation is the price of serving it again.
    reviewAfter: "2026-12-21",
    sourcePublisher: "日本銀行",
    sourceTitle: "金融政策決定会合の運営",
    sourceUrl: "https://www.boj.or.jp/mopo/mpmsche_minu/index.htm",
    supplement: "2026年9月18日の金融政策決定会合で決定され、2026年10月30日の会合でも据え置かれました。",
    aliases: [
      "日銀の政策金利",
      "日銀政策金利",
      "日本銀行の政策金利",
      "日銀の誘導目標",
      "政策金利",
      "無担保コール翌日物の誘導目標",
      "無担保コールレートの誘導目標",
      "コールレートの誘導目標",
      "日銀の金利",
    ],
  },
  {
    id: "boj-policy-rate",
    claimClass: "S2",
    displayName: "日銀の政策金利（無担保コール翌日物の誘導目標）",
    valueText: "1.5%程度",
    // Decided at the 2026-12-18 Monetary Policy Meeting
    // (7-2 vote); the statement's footnote puts the new
    // guideline into effect on the next business day,
    // 2026-12-21.
    effectiveFrom: "2026-12-21",
    effectiveUntil: null,
    // Confirmed first-hand on boj.or.jp on 2026-12-20
    // (k261218a.pdf: "around 1.5 percent").
    confirmedAt: "2026-12-20T08:52:00+09:00",
    // Next meeting is 2027-01-21/22; the review deadline is
    // its final day + 3 days, as with the predecessor.
    reviewAfter: "2027-01-25",
    sourcePublisher: "日本銀行",
    sourceTitle: "金融政策決定会合の運営",
    sourceUrl: "https://www.boj.or.jp/mopo/mpmsche_minu/index.htm",
    supplement: "2026年12月18日の金融政策決定会合で決定され、2026年12月21日から適用されています。",
    aliases: [
      "日銀の政策金利",
      "日銀政策金利",
      "日本銀行の政策金利",
      "日銀の誘導目標",
      "政策金利",
      "無担保コール翌日物の誘導目標",
      "無担保コールレートの誘導目標",
      "コールレートの誘導目標",
      "日銀の金利",
    ],
  },
  {
    id: "tokyo-skytree-height",
    claimClass: "S1",
    displayName: "東京スカイツリーの高さ",
    valueText: "634m",
    effectiveFrom: "2012-05-22",
    effectiveUntil: null,
    // Confirmed first-hand on the operator's official outline
    // page on 2026-12-20 ("高さ634メートル" / "タワーの高さ
    // 634 m"). The same page is the curated official-source
    // release page in originOfficialSourceRouting.
    confirmedAt: "2026-12-20T14:26:00+09:00",
    reviewAfter: "2027-12-20",
    sourcePublisher: "東京スカイツリー公式サイト",
    sourceTitle: "アウトライン",
    sourceUrl: "https://www.tokyo-skytree.jp/about/outline/",
    supplement: "世界一の高さを誇る自立式電波塔です。",
    aliases: [
      "東京スカイツリーの高さ",
      "スカイツリーの高さ",
      "東京スカイツリー",
      "スカイツリー",
    ],
  },
];

export type OriginStableFactTableMode = "off" | "shadow" | "on";

/** The rollout switch. Only the exact values "off" / "shadow"
 * leave the default; everything else — including unset — serves
 * the table ("on"), so Preview and production answer bundled
 * stable facts identically without an env registration. */
export function resolveOriginStableFactTableMode(
  env: NodeJS.ProcessEnv | undefined,
): OriginStableFactTableMode {
  if (env?.ORIGIN_STABLE_FACT_TABLE_MODE === "off") return "off";
  if (env?.ORIGIN_STABLE_FACT_TABLE_MODE === "shadow") return "shadow";
  return "on";
}

/** Normalization shared by the alias dictionary and the question:
 * width folded, separators and whitespace removed, case folded —
 * the same discipline as the wake-phrase matcher. */
export function normalizeStableFactText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s、。,．・!！?？:：;；'"「」『』（）()]/g, "")
    .toLowerCase();
}

/** Tokens that disqualify a question outright: it is about the
 * fact's history, reasons, outlook, a comparison, or another
 * jurisdiction — never a bare current-value ask. */
const STABLE_FACT_EXCLUSIONS: readonly string[] = [
  "歴史", "当初", "当時", "導入", "いつから", "なぜ", "理由", "今後",
  "見通し", "引き上げ", "引き下", "上が", "下が", "差", "比較", "比べ",
  "推移", "変遷", "改定", "改正", "予定", "アメリカ", "米国", "frb",
  "欧州", "ecb", "韓国", "イギリス", "boe", "中国",
];

/** Leading modifiers that still ask only for the current value
 * (the design's adjudicated call: on this route the table IS the
 * authority on "current", and staleness is guarded by
 * reviewAfter, not by refusing the word 最新). */
const STABLE_FACT_LEADING_MODIFIERS: readonly string[] = [
  "現在の", "今の", "最新の", "現行の",
];

/** Frame fragments that may surround the subject; after removing
 * them (repeatedly, both ends) nothing may remain. */
const STABLE_FACT_FRAME_TOKENS: readonly string[] = [
  "を教えてください", "について教えて", "を教えて", "教えて",
  // Weekly quality 2026-12-28 Q1: asking for the source alongside
  // the value is exactly what the table answer carries; it must
  // not disqualify the bare ask.
  "出典も教えてください", "出典も教えて", "出典付きで教えて", "出典付きで",
  "出典も", "出典を", "出典",
  "は何パーセント", "は何%", "は何", "はいくら", "はどのくらい", "はどれくらい", "は何メートル", "何メートル", "メートル",
  "を知りたい", "を聞きたい", "ですか", "ますか",
  "ください", "パーセント", "は", "が", "を", "に", "何", "%", "か",
];

export interface OriginStableFactMatch {
  fact: OriginStableFact;
  alias: string;
}

/** Question → fact, by the alias dictionary alone (no clock, no
 * mode). Whole-question strict: digits anywhere (amounts, years,
 * stated rates) disqualify, as does any exclusion token; the
 * subject must appear once, and the rest of the question must
 * reduce to frame words around it. */
export function matchOriginStableFactQuestion(message: string): OriginStableFactMatch | null {
  const text = normalizeStableFactText((message ?? "").normalize("NFKC").trim());
  if (!text) return null;
  if (/\d/.test(text)) return null;
  if (STABLE_FACT_EXCLUSIONS.some((token) => text.includes(token))) return null;

  let rest = text;
  for (const modifier of STABLE_FACT_LEADING_MODIFIERS) {
    if (rest.startsWith(modifier)) {
      rest = rest.slice(modifier.length);
      break;
    }
  }
  // A leading 日本の belongs to the jurisdiction, not the alias.
  const body = rest.startsWith("日本の") ? rest.slice("日本の".length) : rest;

  for (const fact of ORIGIN_STABLE_FACTS) {
    for (const alias of fact.aliases) {
      const at = body.indexOf(alias);
      if (at < 0) continue;
      if (body.indexOf(alias, at + alias.length) >= 0) continue; // subject twice: not a bare ask
      let remainder = body.slice(0, at) + body.slice(at + alias.length);
      let changed = true;
      while (changed && remainder.length > 0) {
        changed = false;
        for (const token of STABLE_FACT_FRAME_TOKENS) {
          if (remainder.startsWith(token)) {
            remainder = remainder.slice(token.length);
            changed = true;
          } else if (remainder.endsWith(token)) {
            remainder = remainder.slice(0, remainder.length - token.length);
            changed = true;
          }
        }
      }
      if (remainder === "") return { fact, alias };
    }
  }
  return null;
}

export type OriginStableFactResolution =
  | { status: "hit"; fact: OriginStableFact; answer: string }
  | { status: "expired"; fact: OriginStableFact; reason: "before-effective" | "after-effective-until" | "review-past" }
  | { status: "none" };

function jstCivilDateString(nowMs: number): string {
  const { year, month, day } = originJstCivilDate(nowMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

function formatJapaneseCivilDate(civilDate: string): string {
  const [year, month, day] = civilDate.split("-").map((part) => Number(part));
  return `${year}年${month}月${day}日`;
}

/** The template: {値, 時点, 出典, 法域} and nothing else. The
 * jurisdiction rides in displayName; the point in time is the
 * supplement (decision / applicability) the entry carries. */
export function buildOriginStableFactAnswer(fact: OriginStableFact): string {
  const confirmedDate = formatJapaneseCivilDate(fact.confirmedAt.slice(0, 10));
  const supplement = fact.supplement ? `${fact.supplement}` : "";
  return `${fact.displayName}は **${fact.valueText}** です。${supplement}\n出典：${fact.sourcePublisher}「${fact.sourceTitle}」 ${fact.sourceUrl} （ORIGIN確認日：${confirmedDate}）`;
}

/** Match + freshness: an entry serves only inside its
 * applicability period and up to its review deadline (JST civil
 * dates). Past either bound the resolution is "expired" and the
 * question keeps its legacy (research) route. */
export function resolveOriginStableFactAnswer(message: string, nowMs: number): OriginStableFactResolution {
  const match = matchOriginStableFactQuestion(message);
  if (!match) return { status: "none" };
  const today = jstCivilDateString(nowMs);
  // Successor entries share the id and aliases; serve the one
  // whose applicability period contains today. Before the
  // first period / after the last, fall through to the
  // matched entry so expiry reasons stay accurate.
  const fact = ORIGIN_STABLE_FACTS.find((entry) =>
    entry.id === match.fact.id
    && today >= entry.effectiveFrom
    && (entry.effectiveUntil === null || today < entry.effectiveUntil),
  ) ?? match.fact;
  if (today < fact.effectiveFrom) return { status: "expired", fact, reason: "before-effective" };
  if (fact.effectiveUntil !== null && today >= fact.effectiveUntil) {
    return { status: "expired", fact, reason: "after-effective-until" };
  }
  if (today > fact.reviewAfter) return { status: "expired", fact, reason: "review-past" };
  return { status: "hit", fact, answer: buildOriginStableFactAnswer(fact) };
}

/** The verification rule for table questions: if any path
 * produced an answer whose numbers differ from the template for
 * a question the table currently serves, the template replaces
 * it. Non-table questions (and expired entries) pass through
 * untouched. */
export function verifyOriginStableFactAnswer(message: string, candidate: string, nowMs: number): string {
  const resolution = resolveOriginStableFactAnswer(message, nowMs);
  if (resolution.status !== "hit") return candidate;
  return candidate === resolution.answer ? candidate : resolution.answer;
}

/** The shadow record: what WOULD have happened, for the routers
 * to log while answers keep their legacy route. Null when the
 * question is not a table question at all. */
export function originStableFactShadowRecord(
  message: string,
  nowMs: number,
): { rule: "stable-fact-table"; factId: string; outcome: "would-hit" | "expired"; reason?: string } | null {
  const resolution = resolveOriginStableFactAnswer(message, nowMs);
  if (resolution.status === "none") return null;
  if (resolution.status === "hit") {
    return { rule: "stable-fact-table", factId: resolution.fact.id, outcome: "would-hit" };
  }
  return { rule: "stable-fact-table", factId: resolution.fact.id, outcome: "expired", reason: resolution.reason };
}

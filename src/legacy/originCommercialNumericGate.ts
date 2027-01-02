/**
 * Commercial numeric assertion gate (defect register §110 DR-P92).
 *
 * Production shape (§100 round 6, X1/X4): a question that leaked past
 * the comparison-intent classifier fell onto the direct generation
 * route and delivered concrete commercial figures — point return
 * rates, partner hotel counts, annual fees — with zero sources. The
 * existing safety nets do not cover this shape: the ungrounded
 * assertion gate fires only on volatile topics （首相・金利・人口…),
 * and the prose quantitative claims checker covers multipliers /
 * percentage changes in shadow (log-only) mode.
 *
 * Design (Claude advice EXTERNAL_ADVICE_S100_ROUND6, 出口検査）: on
 * the direct route, which by construction holds no retrieved
 * sources, a sentence asserting a commercial figure (fee / price /
 * return rate / partner count …) has nothing behind it. Such
 * sentences are removed before delivery; when removal hollows the
 * answer out, the whole answer is replaced with the honest
 * could-not-confirm form. 「約」を付けて残すことはしない — an
 * approximate fabricated figure is still fabricated.
 *
 * Rebase hardening (2027-01-02, PR #1764 onto main 3b592d31):
 * unseen-paraphrase measurement of the original gate showed
 * contamination 25/28 and false deletion 8/18, so the structure —
 * not just the keyword list — changed:
 *  - Keyword / unit coverage extended (参加費・送料・時給・月謝・
 *    会費・利用料・割引率・加入者数・提携先・売上・値段・費用・
 *    サブスク代, ドル・ポイント・か所・店, English fee/price/
 *    cashback/stores, full-width digits, kanji numerals).
 *  - Vague attribution / hearsay / 相場 / bare ranges no longer
 *    exempt: on a route with no retrieved sources, 「公式サイトに
 *    よると」「と言われています」 is itself unverifiable model
 *    text, so exempting it was an evasion hole. The only backing
 *    that counts is a source the question itself supplied (a URL
 *    present in the question); an explicit source line carrying
 *    such a URL also covers the following sentences of its
 *    paragraph (出典前文）. Figures the user pasted into the
 *    question stay via the question-value exemption.
 *  - Table header / label-line carry: when the commercial keyword
 *    sits in a table header row or a label line and the figure in
 *    the data row / next line, the figure row is still removed.
 *  - Calculation false-deletion guard: a figure derivable from
 *    the question's own numbers by one elementary step （四則・
 *    ×12/÷12・割引・税率換算） is the user's arithmetic, not a
 *    fabricated market figure, and stays — this replaces reliance
 *    on the question containing 計算/税込/税抜. Question values
 *    are parsed with 万/億/千 scaling and full-width digits, so
 *    1.2万円 in the question covers 12,000円 in the answer.
 *  - General-guidance ranges （一般的に…相場 with a range, 目安+
 *    程度） and hypothetical / example framing stay exempt; a
 *    single definite figure dressed as 相場 does not.
 *
 * Mode: enforce by default (the PR's contract). Setting
 * ORIGIN_COMMERCIAL_NUMERIC_GATE_MODE=shadow logs the would-be
 * removals and delivers the text unchanged; =off disables. The
 * switch exists for rollback / shadow measurement, not as the
 * default posture.
 */

const COMMERCIAL_NUMERIC_KEYWORD =
  /(?:年会費|月額|月謝|会費|利用料金|利用料|料金|価格|値段|代金|費用|参加費|送料|時給|給与|還元率|還元額|ポイント還元|割引率|提携(?:施設|店舗|ホテル|宿|先)数?|会員数|加入者数|導入(?:社数|実績)|店舗数|店舗(?=[はが])|施設数|契約数|利用者数|従業員数|売上高?|資本金|初期費用|入会金|手数料|サブスク代|入場料|宿泊費|交通費|保険料|学費|授業料|家賃|チケット代|電気代|ガス代|水道代|キャッシュバック|付与率|契約者数|割引額|annual fee|monthly fee|membership fee|subscription fee|service fee|handling fee|discount rate|return rate|cashback|price|number of (?:stores|members|users)|stores|members|subscribers)/i;

// Numeric value with a commercial unit. Capture: 1=value,
// 2=scale （万/億/千）, 3=unit. $100 and kanji numerals are separate
// shapes handled in extractCommercialValues.
const NUMERIC_VALUE_WITH_UNIT =
  /(\d[\d,]*(?:\.\d+)?)\s*(万|億|千)?\s*(円|ドル|ユーロ|ウォン|ポイント|パーセント|%|割|店舗|施設|件|社|人|か所|箇所|店|名|yen|JPY|dollars?|points?)/gi;
const DOLLAR_VALUE = /[$¥]\s*(\d[\d,]*(?:\.\d+)?)/g;
// Kanji-numeral values are scanned by extractKanjiValues below, not
// by a regular expression: /([一…億]+)\s*(円|…)/ on a long kanji run
// with no following unit backtracks at every start position inside
// the run, which is polynomial in the run length on uncontrolled
// answer/question text (CodeQL js/polynomial-redos, alert 1070).

const HYPOTHETICAL_FRAMING =
  /仮定|前提として|想定|シナリオ|仮に|もし|の場合|ならば/;
const EXAMPLE_FRAMING = /例えば|たとえば|例として/;
const EXAMPLE_CONDITION = /なら|場合|とすると|仮に|程度|目安|一般/;
const GENERAL_GUIDANCE = /一般的に|相場|目安/;
const APPROXIMATE = /程度|くらい|ぐらい|ほど|前後/;
const RANGE_PATTERN = /\d[\d,]*(?:\.\d+)?\s*(?:万|億|千)?\s*(?:円|%|％)?\s*[〜~～\-–—]\s*\d/;

export const ORIGIN_COMMERCIAL_NUMERIC_FALLBACK_JA =
  "確認できる出典を取得できなかったため、料金・還元率・件数などの具体的な数値はお答えしません。お手数ですが、公式の情報源でご確認ください。";
export const ORIGIN_COMMERCIAL_NUMERIC_FALLBACK_EN =
  "I could not retrieve a verifiable source, so I will not state specific figures such as fees, rates, or counts. Please check an official source.";
export const ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_JA =
  "※出典で確認できない数値の記述は除きました。";
export const ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_EN =
  "Note: figures that could not be verified against a source were removed.";

export type OriginCommercialNumericGateMode = "enforce" | "shadow" | "off";

export function resolveOriginCommercialNumericGateMode(
  env: NodeJS.ProcessEnv,
): OriginCommercialNumericGateMode {
  const raw = env.ORIGIN_COMMERCIAL_NUMERIC_GATE_MODE?.trim().toLowerCase();
  if (raw === "shadow" || raw === "off") return raw;
  return "enforce";
}

/**
 * Streaming arming predicate: buffer answers to questions that name
 * a commercial figure, a commercial entity, or simply ask what
 * something costs, so the gate can run before release. Arming only
 * costs progressive display; other questions keep streaming. The
 * non-streaming router gates every direct answer.
 */
const COMMERCIAL_QUESTION_MARKER =
  /(?:年会費|月額|月謝|会費|料金|価格|値段|代金|費用|参加費|送料|時給|還元|割引|提携|会員数|加入者|店舗|施設数|導入社数|売上|いくら|何円|株式会社|（株）|サービス|プラン|カード|annual fee|monthly fee|membership fee|price|cost|how much)/i;

export function originAnswerMayCarryCommercialNumeric(question: string): boolean {
  return COMMERCIAL_QUESTION_MARKER.test(question);
}

/** Full-width digits/punctuation to half-width, for detection only. */
function normalizeForDetection(text: string): string {
  return text.replace(/[０-９．，％]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
}

const KANJI_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const KANJI_SMALL: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const KANJI_BIG: Record<string, number> = { 万: 10_000, 億: 100_000_000 };

function parseKanjiNumeral(text: string): number | null {
  let total = 0;
  let section = 0;
  let current = 0;
  let seen = false;
  for (const ch of text) {
    if (ch in KANJI_DIGITS) {
      current = KANJI_DIGITS[ch];
      seen = true;
    } else if (ch in KANJI_SMALL) {
      section += (current || 1) * KANJI_SMALL[ch];
      current = 0;
      seen = true;
    } else if (ch in KANJI_BIG) {
      total += (section + current || 1) * KANJI_BIG[ch];
      section = 0;
      current = 0;
      seen = true;
    } else {
      return null;
    }
  }
  return seen ? total + section + current : null;
}

const KANJI_NUMERAL_CHARS = new Set("一二三四五六七八九十百千万億");
const KANJI_VALUE_UNITS = ["円", "ドル", "ポイント", "人", "件", "社", "店", "施設"];

/** The exact character set JavaScript's \s matches, checked by code. */
function isRegexWhitespace(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    code === 0x09 || code === 0x0a || code === 0x0b || code === 0x0c ||
    code === 0x0d || code === 0x20 || code === 0xa0 || code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) || code === 0x2028 ||
    code === 0x2029 || code === 0x202f || code === 0x205f ||
    code === 0x3000 || code === 0xfeff
  );
}

/**
 * Kanji-numeral values followed by a commercial unit, in one
 * left-to-right pass. This preserves the old
 * /([一二三四五六七八九十百千万億]+)\s*(円|ドル|ポイント|人|件|社|店|施設)/g
 * semantics exactly: a maximal kanji run, optional whitespace, then
 * a unit. A run not followed by a unit cannot match at any inner
 * start position either (the next character there is still a kanji
 * numeral, never whitespace or a unit head), so the whole run is
 * skipped at once and total work stays linear in the input length.
 * After a match, scanning resumes right after the unit, as with
 * matchAll. Unit heads are all distinct, so check order is moot.
 */
function extractKanjiValues(text: string): number[] {
  const values: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (!KANJI_NUMERAL_CHARS.has(text[i])) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < text.length && KANJI_NUMERAL_CHARS.has(text[i])) i += 1;
    let j = i;
    while (j < text.length && isRegexWhitespace(text[j])) j += 1;
    const unit = KANJI_VALUE_UNITS.find((u) => text.startsWith(u, j));
    if (unit === undefined) continue; // i already past the whole run
    const value = parseKanjiNumeral(text.slice(start, i));
    if (value !== null) values.push(value);
    i = j + unit.length;
  }
  return values;
}

const SCALE: Record<string, number> = { 千: 1_000, 万: 10_000, 億: 100_000_000 };

/** Commercial-unit values stated in a sentence (scaled to base units). */
function extractCommercialValues(sentence: string): number[] {
  const text = normalizeForDetection(sentence);
  const values: number[] = [];
  for (const match of text.matchAll(NUMERIC_VALUE_WITH_UNIT)) {
    const base = Number(match[1].replace(/,/g, ""));
    values.push(match[2] ? base * SCALE[match[2]] : base);
  }
  for (const match of text.matchAll(DOLLAR_VALUE)) {
    values.push(Number(match[1].replace(/,/g, "")));
  }
  values.push(...extractKanjiValues(text));
  return values;
}

/** Every number the question itself supplied, scaled （万/億/千）. */
function questionNumericValues(question: string): number[] {
  const text = normalizeForDetection(question).replace(/,/g, "");
  const values: number[] = [];
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(万|億|千)?/g)) {
    const base = Number(match[1]);
    // A calendar year in the question ("2026年の年会費は") is not a
    // figure the answer may echo as a fee.
    if (base >= 1900 && base <= 2100 &&
      text[(match.index ?? 0) + match[0].length] === "年") continue;
    values.push(match[2] ? base * SCALE[match[2]] : base);
    // The unscaled reading also counts (e.g. "2万" answering "2").
    if (match[2]) values.push(base);
  }
  values.push(...extractKanjiValues(text));
  return values.slice(0, 16);
}

/**
 * Values reachable from the question's numbers by one elementary
 * step: the user's own arithmetic (totals, monthly↔annual,
 * discount / tax conversions). A fabricated market figure that
 * coincidentally equals such a derivation also stays — the
 * accepted cost of not deleting correct calculations.
 */
function derivableValues(questionValues: number[]): number[] {
  const derived = [...questionValues];
  for (const a of questionValues) {
    derived.push(a * 12, a / 12, a * 1.1, a * 1.08, a / 1.1, a / 1.08);
    derived.push((a * 52) / 12, (a * 12) / 52, a * 30, a / 30);
    for (const b of questionValues) {
      derived.push(a + b, a - b, a * b, b !== 0 ? a / b : NaN);
      derived.push(a * (1 - b / 100), a * (1 + b / 100), (a * b) / 100);
    }
  }
  // One more step against the question's own operands covers
  // two-step arithmetic (500x12-500 for a free first month).
  const firstStep = derived.filter((v) => Number.isFinite(v));
  for (const d of firstStep) {
    for (const b of questionValues) {
      derived.push(d + b, d - b, b !== 0 ? d / b : NaN);
    }
  }
  return derived.filter((v) => Number.isFinite(v));
}

function isDerivable(value: number, derived: number[]): boolean {
  return derived.some(
    (d) => Math.abs(value - d) <= Math.max(1, Math.abs(value) * 0.001),
  );
}

function questionUrls(question: string): string[] {
  return [...question.matchAll(/https?:\/\/[^\s)）」】]+/g)].map((m) => m[0]);
}

interface GateContext {
  derived: number[];
  suppliedUrls: string[];
}

function hasSuppliedBacking(sentence: string, ctx: GateContext): boolean {
  return ctx.suppliedUrls.some((url) => sentence.includes(url));
}

function sentenceIsCommercialNumericAssertion(
  sentence: string,
  ctx: GateContext,
  keywordCarried: boolean,
): boolean {
  const text = normalizeForDetection(sentence);
  if (!keywordCarried && !COMMERCIAL_NUMERIC_KEYWORD.test(text)) return false;
  if (hasSuppliedBacking(sentence, ctx)) return false;
  if (HYPOTHETICAL_FRAMING.test(text)) return false;
  // 「例えばこのカードの年会費は12,000円です」 is a definite claim
  // wearing an example marker; examples exempt only with a
  // conditional / general marker in the same sentence.
  if (EXAMPLE_FRAMING.test(text) && EXAMPLE_CONDITION.test(text)) return false;
  // General guidance stays only as a range or an approximation,
  // never as a single definite figure for a specific target.
  if (
    GENERAL_GUIDANCE.test(text) &&
    (RANGE_PATTERN.test(text) || APPROXIMATE.test(text))
  ) {
    return false;
  }
  if (/[？?]$/.test(text.trim())) return false;
  const values = extractCommercialValues(sentence);
  return values.some((value) => !isDerivable(value, ctx.derived));
}

export interface OriginCommercialNumericGateResult {
  text: string;
  removedCount: number;
  replaced: boolean;
  mode: OriginCommercialNumericGateMode;
}

/**
 * Applies the gate to a finished direct-route answer. Answers with
 * no commercial numeric assertion pass through byte-identical.
 */
export function applyOriginCommercialNumericGate(
  question: string,
  answer: string,
  options: { mode?: OriginCommercialNumericGateMode } = {},
): OriginCommercialNumericGateResult {
  const mode = options.mode ?? "enforce";
  if (mode === "off") {
    return { text: answer, removedCount: 0, replaced: false, mode };
  }
  // Calculation requests derive their figures from the question's
  // own numbers; the numeric consistency gate owns those. The
  // derivable-value guard below covers paraphrases that never say
  // 計算/税込/税抜.
  if (/計算|税込|税抜/.test(question)) {
    return { text: answer, removedCount: 0, replaced: false, mode };
  }
  const ctx: GateContext = {
    derived: derivableValues(questionNumericValues(question)),
    suppliedUrls: questionUrls(question),
  };
  const lines = answer.split("\n");
  const kept: string[] = [];
  let removedCount = 0;
  let substantiveKeptChars = 0;
  let inFence = false;
  // Carry state: a commercial keyword in a table header row or a
  // label line covers the figure rows/lines that follow it; an
  // explicit source line carrying a question-supplied URL covers
  // the rest of its paragraph.
  let tableKeywordCarried = false;
  let pendingLabelKeptIndex = -1;
  let backingCarried = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (inFence) {
      kept.push(line);
      continue;
    }
    if (!trimmed) {
      kept.push(line);
      tableKeywordCarried = false;
      pendingLabelKeptIndex = -1;
      backingCarried = false;
      continue;
    }
    const isTableRow = trimmed.startsWith("|") && trimmed.endsWith("|");
    if (!isTableRow) tableKeywordCarried = false;

    if (isTableRow) {
      const isSeparator = /^\|[\s:|-]+\|$/.test(trimmed);
      if (!isSeparator && !backingCarried &&
        sentenceIsCommercialNumericAssertion(trimmed, ctx, tableKeywordCarried)) {
        removedCount += 1;
        continue;
      }
      if (COMMERCIAL_NUMERIC_KEYWORD.test(normalizeForDetection(trimmed)) &&
        extractCommercialValues(trimmed).length === 0) {
        tableKeywordCarried = true;
      }
      kept.push(line);
      substantiveKeptChars += trimmed.length;
      continue;
    }

    // Label line ("年会費：") whose figure sits on the next line.
    if (pendingLabelKeptIndex >= 0) {
      const labelIndex = pendingLabelKeptIndex;
      pendingLabelKeptIndex = -1;
      if (!backingCarried &&
        sentenceIsCommercialNumericAssertion(trimmed, ctx, true)) {
        removedCount += 1;
        kept.splice(labelIndex, 1);
        continue;
      }
    }

    const sentences = line.split(/(?<=[。！？])|(?<=[.!?])\s+/);
    const keptSentences: string[] = [];
    let labelSentenceCarried = false;
    for (const sentence of sentences) {
      if (!sentence.trim()) {
        keptSentences.push(sentence);
        continue;
      }
      if (hasSuppliedBacking(sentence, ctx)) backingCarried = true;
      const carried = labelSentenceCarried;
      labelSentenceCarried =
        COMMERCIAL_NUMERIC_KEYWORD.test(normalizeForDetection(sentence)) &&
        extractCommercialValues(sentence).length === 0 &&
        /(?:とおり|以下|次)(?:です|になります)?[。！？]?$/.test(sentence.trim());
      if (!backingCarried &&
        sentenceIsCommercialNumericAssertion(sentence, ctx, carried)) {
        removedCount += 1;
        continue;
      }
      keptSentences.push(sentence);
    }
    const nextLine = keptSentences.join(
      /[ぁ-んァ-ヶ一-龠]/.test(line) ? "" : " ",
    );
    if (nextLine.trim()) {
      kept.push(nextLine);
      substantiveKeptChars += nextLine.trim().length;
      // Arm the label carry when this line is just a commercial
      // label with no figure of its own.
      if (trimmed.length <= 24 &&
        COMMERCIAL_NUMERIC_KEYWORD.test(normalizeForDetection(trimmed)) &&
        extractCommercialValues(trimmed).length === 0 &&
        /[：:]$/.test(trimmed)) {
        pendingLabelKeptIndex = kept.length - 1;
      }
    }
  }

  if (removedCount === 0) {
    return { text: answer, removedCount: 0, replaced: false, mode };
  }
  if (mode === "shadow") {
    return { text: answer, removedCount, replaced: false, mode };
  }
  const isEnglish = !/[ぁ-んァ-ヶ一-龠]/.test(question);
  // Removal hollowed the answer out: replace with the honest form
  // instead of delivering a shell.
  if (substantiveKeptChars < 20) {
    return {
      text: isEnglish
        ? ORIGIN_COMMERCIAL_NUMERIC_FALLBACK_EN
        : ORIGIN_COMMERCIAL_NUMERIC_FALLBACK_JA,
      removedCount,
      replaced: true,
      mode,
    };
  }
  const note = isEnglish
    ? ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_EN
    : ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_JA;
  return {
    text: `${kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n\n${note}`,
    removedCount,
    replaced: false,
    mode,
  };
}

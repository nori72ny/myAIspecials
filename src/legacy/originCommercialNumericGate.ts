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
 * Scope cut (§110, 2026-12-12): sentence-level removal for the
 * commercial keyword + numeric value shape only. Not covered:
 * qualitative fabrications, conclusion-vs-evidence contradictions
 * (the comparison route's own gates), and figures on the grounded
 * route (its citation gate owns those). Exempt: sentences carrying
 * a citation/attribution, hearsay hedges, assumption / conditional
 * / example framing, ranges stated as general guidance, and values
 * the question itself supplied.
 */

const COMMERCIAL_NUMERIC_KEYWORD =
  /(?:年会費|月額|利用料金|料金|価格|還元率|ポイント還元|提携(?:施設|店舗|ホテル|宿)数|会員数|導入(?:社数|実績)|店舗数|施設数|契約数|利用者数|従業員数|売上高|資本金|初期費用|入会金|手数料)/;

const NUMERIC_VALUE_WITH_UNIT =
  /\d[\d,]*(?:\.\d+)?\s*(?:円|%|％|パーセント|店舗|施設|件|社|人|万|億)/;

const BACKING_PATTERN =
  /\[\s*S?\d+\s*\]|https?:\/\/|出典|によると|の調査|のデータ|の統計|の発表|公式(?:サイト|ページ|情報)/;
const HEDGE_PATTERN = /と言われ|とされる|という説|俗説|通説/;
const FRAMING_PATTERN =
  /仮定|前提として|想定|シナリオ|仮に|もし|の場合|ならば|例えば|たとえば|例として|一般的に|目安|相場/;
const RANGE_PATTERN = /\d[\d,]*(?:\.\d+)?\s*(?:円|%|％)?\s*[〜~～\-–—]\s*\d/;

export const ORIGIN_COMMERCIAL_NUMERIC_FALLBACK_JA =
  "確認できる出典を取得できなかったため、料金・還元率・件数などの具体的な数値はお答えしません。お手数ですが、公式の情報源でご確認ください。";
export const ORIGIN_COMMERCIAL_NUMERIC_FALLBACK_EN =
  "I could not retrieve a verifiable source, so I will not state specific figures such as fees, rates, or counts. Please check an official source.";
export const ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_JA =
  "※出典で確認できない数値の記述は除きました。";
export const ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_EN =
  "Note: figures that could not be verified against a source were removed.";

/**
 * Streaming arming predicate: buffer answers to questions that name
 * a commercial figure or a commercial entity, so the gate can run
 * before release. Other questions keep progressive streaming; the
 * non-streaming router gates every direct answer.
 */
const COMMERCIAL_QUESTION_MARKER =
  /(?:年会費|月額|料金|価格|還元|提携|会員数|店舗数|施設数|導入社数|株式会社|（株）|サービス|プラン|カード)/;

export function originAnswerMayCarryCommercialNumeric(question: string): boolean {
  return COMMERCIAL_QUESTION_MARKER.test(question);
}

function questionNumericValues(question: string): Set<number> {
  const values = new Set<number>();
  for (const match of question.replace(/,/g, "").matchAll(/\d+(?:\.\d+)?/g)) {
    values.add(Number(match[0]));
  }
  return values;
}

function sentenceIsCommercialNumericAssertion(
  sentence: string,
  questionValues: Set<number>,
): boolean {
  if (!COMMERCIAL_NUMERIC_KEYWORD.test(sentence)) return false;
  if (BACKING_PATTERN.test(sentence)) return false;
  if (HEDGE_PATTERN.test(sentence)) return false;
  if (FRAMING_PATTERN.test(sentence)) return false;
  if (RANGE_PATTERN.test(sentence)) return false;
  if (/[？?]$/.test(sentence.trim())) return false;
  for (const match of sentence.matchAll(new RegExp(NUMERIC_VALUE_WITH_UNIT.source, "g"))) {
    const value = Number(match[0].replace(/[^\d.]/g, ""));
    if (!questionValues.has(value)) return true;
  }
  return false;
}

export interface OriginCommercialNumericGateResult {
  text: string;
  removedCount: number;
  replaced: boolean;
}

/**
 * Applies the gate to a finished direct-route answer. Answers with
 * no commercial numeric assertion pass through byte-identical.
 */
export function applyOriginCommercialNumericGate(
  question: string,
  answer: string,
): OriginCommercialNumericGateResult {
  // Calculation requests derive their figures from the question's
  // own numbers; the numeric consistency gate owns those.
  if (/計算|税込|税抜/.test(question)) {
    return { text: answer, removedCount: 0, replaced: false };
  }
  const questionValues = questionNumericValues(question);
  const lines = answer.split("\n");
  const kept: string[] = [];
  let removedCount = 0;
  let substantiveKeptChars = 0;
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (inFence || !trimmed) {
      kept.push(line);
      continue;
    }
    // Markdown table row: drop the row when a cell asserts a
    // commercial figure (header and separator rows carry no
    // numeric value and survive by construction).
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      if (sentenceIsCommercialNumericAssertion(trimmed, questionValues)) {
        removedCount += 1;
        continue;
      }
      kept.push(line);
      substantiveKeptChars += trimmed.length;
      continue;
    }
    const sentences = line.split(/(?<=[。！？])/);
    const keptSentences = sentences.filter((sentence) => {
      if (!sentence.trim()) return true;
      if (sentenceIsCommercialNumericAssertion(sentence, questionValues)) {
        removedCount += 1;
        return false;
      }
      return true;
    });
    const nextLine = keptSentences.join("");
    if (nextLine.trim()) {
      kept.push(nextLine);
      substantiveKeptChars += nextLine.trim().length;
    }
  }

  if (removedCount === 0) {
    return { text: answer, removedCount: 0, replaced: false };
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
    };
  }
  const note = isEnglish
    ? ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_EN
    : ORIGIN_COMMERCIAL_NUMERIC_REMOVED_NOTE_JA;
  return {
    text: `${kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n\n${note}`,
    removedCount,
    replaced: false,
  };
}

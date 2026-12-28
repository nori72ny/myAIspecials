// Weekly quality inspection 2026-12-28, major defects 1-2.
//
// Major 1: a sourced-fact question failed with the generic error only, and
//   the error vanished from the conversation log after the next send
//   (App.tsx appendFailure only set the composer-area attachmentError,
//   which the next send clears; no assistant error message was appended).
// Major 2: a correct budget breakdown (items sum to the stated total) was
//   followed by a self-contradicting "auto-check could not find the
//   breakdown/total" note and an unrelated code not-executed disclosure.
//   Neither sentence exists as a fixed string in the codebase; both are
//   model-generated mimicry, removed deterministically before delivery.

export type WeeklyQualityCleanupCode =
  | "unrelated-code-disclosure-removed"
  | "false-auto-check-note-removed";

export interface WeeklyQualityCleanupResult {
  text: string;
  removed: WeeklyQualityCleanupCode[];
}

const CODE_REQUEST = /コード|プログラム|関数|SQL|バグ|レビュー|スクリプト|実装/i;
const CODE_FENCE = /```/;
const DISCLOSURE_HEADING = /^#{1,3}\s*未実行の開示\s*$/;
const DISCLOSURE_LINE = /^未実行の開示[:：]/;
const FALSE_CHECK_LINE = /自動チェック.*(見当たりません|見当たらなかった|確認できませんでした)/;

function yenAmounts(line: string): number[] {
  const amounts: number[] = [];
  for (const match of line.matchAll(/([0-9][0-9,]*)\s*円/g)) {
    amounts.push(Number(match[1].replace(/,/g, "")));
  }
  return amounts;
}

/** True when item amounts on non-total lines sum exactly to a stated total. */
export function breakdownSumsToTotal(answerText: string): boolean {
  let total: number | null = null;
  const items: number[] = [];
  for (const line of answerText.split("\n")) {
    const amounts = yenAmounts(line);
    if (amounts.length === 0) continue;
    if (/合計|総額|総計/.test(line)) {
      total = amounts[amounts.length - 1];
    } else {
      items.push(...amounts);
    }
  }
  if (total === null || items.length < 2) return false;
  return items.reduce((sum, value) => sum + value, 0) === total;
}

export function cleanWeeklyQualityAnswer(input: {
  requestText: string;
  answerText: string;
}): WeeklyQualityCleanupResult {
  const removed: WeeklyQualityCleanupCode[] = [];
  let lines = input.answerText.split("\n");

  const codeContext = CODE_REQUEST.test(input.requestText) || CODE_FENCE.test(input.answerText);
  if (!codeContext) {
    const kept: string[] = [];
    let skipping = false;
    let removedAny = false;
    for (const line of lines) {
      if (DISCLOSURE_LINE.test(line.trim())) {
        removedAny = true;
        continue;
      }
      if (DISCLOSURE_HEADING.test(line.trim())) {
        skipping = true;
        removedAny = true;
        continue;
      }
      if (skipping && /^#{1,3}\s/.test(line)) skipping = false;
      if (!skipping) kept.push(line);
    }
    if (removedAny) {
      lines = kept;
      removed.push("unrelated-code-disclosure-removed");
    }
  }

  if (breakdownSumsToTotal(lines.join("\n"))) {
    const kept = lines.filter((line) => !FALSE_CHECK_LINE.test(line));
    if (kept.length !== lines.length) {
      lines = kept;
      removed.push("false-auto-check-note-removed");
    }
  }

  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd(), removed };
}

/**
 * Streaming arming: a budget/planning answer is buffered so the cleanup
 * above can run before release (an emitted delta cannot be retracted).
 * Other requests keep progressive streaming untouched.
 */
export function weeklyQualityCleanupMayArm(requestText: string): boolean {
  return /予算|内訳|合計|企画|費用/.test(requestText) && !CODE_REQUEST.test(requestText);
}

// --- Major 1: persistent failure log entry -------------------------------

export interface ChatFailureLogEntry {
  id: string;
  role: "assistant";
  content: string;
  deliveryState: "error";
  retryable: boolean;
}

const PLAIN_REASONS: Record<string, { ja: string; retryable: boolean }> = {
  PROVIDER_RATE_LIMITED: { ja: "無料AIの利用上限に達したため、回答を表示できませんでした。少し時間をおいて、もう一度お試しください。", retryable: true },
  PROVIDER_TIMEOUT: { ja: "回答の生成に時間がかかりすぎたため、表示できませんでした。もう一度お試しください。", retryable: true },
  PROVIDER_UNAVAILABLE: { ja: "無料AIに一時的に接続できなかったため、回答を表示できませんでした。もう一度お試しください。", retryable: true },
  PROVIDER_INTERNAL_ERROR: { ja: "無料AI側で問題が起きたため、回答を表示できませんでした。もう一度お試しください。", retryable: true },
};

export function buildChatFailureLogEntry(input: {
  id: string;
  code?: string | null;
  /** Caller-localized plain reason; wins over the code table. */
  content?: string;
}): ChatFailureLogEntry {
  const reason = (input.code && PLAIN_REASONS[input.code]) || {
    ja: "問題が起きて、回答を表示できませんでした。入力した内容は残っています。もう一度お試しください。",
    retryable: true,
  };
  return {
    id: input.id,
    role: "assistant",
    content: input.content?.trim() ? input.content : reason.ja,
    deliveryState: "error",
    retryable: reason.retryable,
  };
}

/**
 * Append a failure entry to the conversation log. Existing error entries
 * are never dropped by later sends (the 2026-12-28 defect), and the same
 * entry id is never duplicated.
 */
export function appendFailureToLog<T extends { id: string }>(
  messages: readonly T[],
  entry: ChatFailureLogEntry,
): (T | ChatFailureLogEntry)[] {
  if (messages.some((message) => message.id === entry.id)) return [...messages];
  return [...messages, entry];
}

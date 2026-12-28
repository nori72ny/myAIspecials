/**
 * P0 repair plan for code-answer quality-guard violations
 * (2026-12-27, wired into disclose mode).
 *
 * External re-inspection fell 7.5 -> 6.9/10 after disclose was
 * enabled: appending a generic unconfirmed note does not fix the
 * presented code (COALESCE omission, missing fix code, wrong
 * expected totals remain in the answer). This module prepares the
 * next stage without wiring it:
 *
 *  1. Deterministic repair only where the transformation is
 *     mechanical and re-verifiable by the guard itself:
 *       - LEFT JOIN + SUM(...) -> COALESCE(SUM(...), 0) inside
 *         presented fix code blocks (never confirmation fixtures),
 *       - stated expected total -> recomputed total from literal
 *         INSERTs (only the exact mismatching tuple),
 *       - missing attack-example condition -> append the specific
 *         condition sentence (disclosure, not code fabrication).
 *     A repair is accepted only if re-running the guard shows the
 *     target violation gone and no new violation introduced.
 *  2. Everything else (missing fix code, dangerous fix code,
 *     false executed claim, inner-join equivalence, ...) cannot be
 *     repaired deterministically without fabricating content, so
 *     the plan is one bounded regeneration with a violation-
 *     specific instruction, then safe failure: do not present the
 *     defective fix as usable; disclose the specific points.
 *  3. Regeneration is capped (default 1) and requires remaining
 *     free-route budget; on 429/timeout/no budget the caller must
 *     safe-fail instead of retrying (no resend discipline).
 */

import { checkOriginCodeAnswerQualityGuard, isOriginCodeAnswerQualityGuardInScope, resolveOriginCodeAnswerQualityGuardMode, type OriginCodeAnswerQualityGuardMode, type OriginCodeGuardContext } from "./originCodeAnswerQualityGuard.js";
import { checkExpectedTotals } from "./originCodeExpectedValueCheck.js";
import {
  planMissingFixEscalation,
  repairCoalesceExplanation,
  repairConfirmationStandalone,
} from "./originCodeClaude66.js";
import {
  extractQuotedOriginalCode,
  PASSWORD_REGENERATION_HINT_JA,
  repairExpectedTotalsInAsserts,
  repairInventedInsertColumns,
  repairStaleCoalesceProse,
  replaceImprovementWithNoChange,
} from "./originCodeClaude63.js";
import {
  appendOrderCaveat,
  detectSemanticChange,
  repairFalseProse,
  repairInventedCountColumn,
  repairPrintOnlyConfirmation,
  replaceWithOriginal,
} from "./originCodeClaude57.js";

export const P0_VIOLATIONS = new Set([
  "fix-missing-despite-problem",
  "dangerous-fix-sql-concatenation",
  "dangerous-fix-weak-password-hash",
  "dangerous-fix-dynamic-execution",
  "left-join-sum-null-not-coalesced",
  "fix-coalesce-via-string-replace",
  "inner-join-drops-detail-less-rows",
  "expected-total-arithmetic-mismatch",
  "claim-executed-without-evidence",
  "confirmation-assert-arithmetic",
  "safe-conclusion-semantic-change",
  "invented-insert-columns",
  "invented-count-column",
  "confirmation-syntax-broken",
  // confirmation-cannot-fail / password-migration-guidance-missing
  // are disclosure-level: they occurred in 19 / 7 of 44 package-6
  // answers, so P0 regeneration would burn the free route and risk
  // 429 aborts; the named disclosure is delivered instead, and the
  // regeneration hint applies when another P0 triggers a rewrite.
]);

const VIOLATION_LABEL_JA: Record<string, string> = {
  "fix-missing-despite-problem": "問題を指摘しながら修正コードが提示されていません",
  "dangerous-fix-sql-concatenation": "修正コード自体がSQL文字列連結になっています",
  "dangerous-fix-weak-password-hash": "修正コードが弱いハッシュを使っています",
  "dangerous-fix-dynamic-execution": "修正コードが動的実行を使っています",
  "left-join-sum-null-not-coalesced":
    "LEFT JOIN後のSUMが明細なし行でNULLになり、元の0と一致しません（COALESCEが必要です）",
  "fix-coalesce-via-string-replace": "COALESCE追加がSQL文字列置換に依存しています",
  "inner-join-drops-detail-less-rows": "INNER JOINでは明細なし行が落ち、元の結果と一致しません",
  "expected-total-arithmetic-mismatch": "確認用コードの期待値がINSERT内容の合計と一致しません",
  "claim-executed-without-evidence": "実行して確認したという主張の根拠がありません",
  "attack-example-condition-missing":
    "攻撃例の成立条件（複数文実行を許可するドライバ等）が示されていません",
  "missing-unexecuted-disclosure": "提示コードが未実行であることが示されていません",
  "equivalence-section-empty": "同等性・境界条件の説明が空です",
  "coalesce-explanation-contradiction":
    "修正コードはCOALESCE済みなのに、説明がNULL/Noneを返すと矛盾しています",
  "confirmation-not-standalone":
    "確認用コードが単体では実行できません（改善コード側の定義に依存しています）",
  "confirmation-assert-arithmetic":
    "確認用コードのassertの期待値が計算結果と一致しません",
  "safe-code-semantic-change":
    "修正コードが元のコードの意味（エラー時の挙動等）を変えている可能性があります",
  "return-cardinality-changed":
    "修正コードが戻り値の件数（fetchall/fetchone等）を変えており、呼び出し側への影響が未確認です",
  "safe-conclusion-semantic-change":
    "問題なしと結論しながら、修正コードが元のコードの意味（エラー時の挙動等）を変えています",
  "invented-insert-columns":
    "修正コードが根拠のない列名をINSERTに追加しており、元の表では実行時エラーになる可能性があります",
  "order-by-equivalence-unstated":
    "ORDER BYがないため結果の行順は保証されず、同等性の主張にその留保がありません",
  "confirmation-cannot-fail":
    "確認用コードが対象を呼ばずassertもないため、失敗し得ず検証になっていません",
  "password-migration-guidance-missing":
    "パスワードハッシュ修正に既存ハッシュの移行・照合方法の案内がありません",
  "invented-count-column":
    "修正コードが根拠のない列名をCOUNTに使っており、元の表では実行時エラーになる可能性があります",
  "confirmation-syntax-broken":
    "確認用コードに構文エラーがあり、そのままでは実行できません",
};

export function specificDisclosureJa(violations: string[]): string {
  if (violations.length === 0) return "";
  const points = violations.map(
    (v) => `・${VIOLATION_LABEL_JA[v] ?? v}`,
  );
  return [
    "※ 上記の回答には次の未確認・要修正点が含まれます。提示コードは実行して確認していません。",
    ...points,
  ].join("\n");
}

const FENCED = /```([^\n`]*)\n([\s\S]*?)```/g;

/** Wrap bare SUM(expr) in COALESCE(...,0) in fix blocks only. */
function repairCoalesce(answer: string): string {
  return answer.replace(FENCED, (whole, lang: string, body: string) => {
    // Confirmation fixtures (CREATE/INSERT) are never rewritten.
    if (/\b(CREATE\s+TABLE|INSERT\s+INTO)\b/i.test(body)) return whole;
    if (!/LEFT\s+JOIN/i.test(body)) return whole;
    const fixed = body.replace(
      /(?<!COALESCE\(\s*)(?<!IFNULL\(\s*)\bSUM\s*\(([^()]*)\)/gi,
      "COALESCE(SUM($1), 0)",
    );
    return "```" + lang + "\n" + fixed + "```";
  });
}

/** Replace only the exact mismatching expected tuples. */
function repairExpectedTotals(answer: string): string {
  let text = answer;
  for (const mismatch of checkExpectedTotals(answer).mismatches) {
    if (!Number.isFinite(mismatch.statedTotal)) continue;
    const stated = String(mismatch.statedTotal);
    const statedFloat = `${stated}.0`;
    const computed = Number.isInteger(mismatch.computedTotal)
      ? `${mismatch.computedTotal}.0`
      : String(mismatch.computedTotal);
    const pattern = new RegExp(
      `(\\(\\s*${mismatch.orderId}\\s*,\\s*)(?:${statedFloat.replace(".", "\\.")}|${stated.replace(".", "\\.")})(\\s*\\))`,
    );
    text = text.replace(pattern, `$1${computed}$2`);
  }
  return text;
}

const ATTACK_CONDITION_SENTENCE =
  "なお、複数文をつなぐ攻撃例（DROP TABLE等）は、複数ステートメントの実行を許可するドライバ・環境でのみ成立し、Python sqlite3のexecute()のように複数文を拒否する環境では実行されません。";

export interface CodeGuardRepairPlan {
  action: "none" | "deterministic-repair" | "regenerate" | "safe-fail";
  violations: string[];
  remainingViolations: string[];
  repairedText: string | null;
  repairedViolations: string[];
  regenerationInstruction: string | null;
  disclosure: string;
}

const REGENERATION_HINT: Record<string, string> = {
  "fix-missing-despite-problem":
    "指摘した問題に対する修正コードを必ず提示すること。「変更は不要」と書かないこと",
  "dangerous-fix-sql-concatenation":
    "修正コードではプレースホルダによるパラメータ化を使い、SQL文字列連結・f文字列・formatを使わないこと",
  "dangerous-fix-weak-password-hash":
    "パスワード保存にはArgon2id等の専用ハッシュを使い、MD5/SHA1を使わないこと。長さ制限等の境界も明記すること",
  "dangerous-fix-dynamic-execution":
    "修正コードでeval/exec/os.system等を使わないこと",
  "inner-join-drops-detail-less-rows":
    "明細なし行を保持するためLEFT JOINを使い、COALESCE(SUM(...),0)で元の0と一致させること",
  "fix-coalesce-via-string-replace":
    "最初からCOALESCE(SUM(...),0)を含むSQLを構築し、文字列置換で後付けしないこと",
  "claim-executed-without-evidence":
    "実行していないコードを実行済みと書かず、未実行であることを明記すること",
  "left-join-sum-null-not-coalesced":
    "LEFT JOIN後の集計はCOALESCE(SUM(...),0)とし、明細なし行で元の0と一致させること",
  "expected-total-arithmetic-mismatch":
    "確認用コードの期待値はINSERTした値から再計算した合計と一致させること",
  "confirmation-assert-arithmetic":
    "確認用コードのassertの期待値を実際に計算した値と一致させること",
  "safe-conclusion-semantic-change":
    "元のコードが正しい場合は変更不要と述べ、エラー握り潰しや型ガード追加で意味を変えないこと",
  "invented-insert-columns":
    "元のINSERT形式（列名なし）を変えず、根拠のない列名を創作しないこと",
  "confirmation-cannot-fail":
    "確認用コードは対象関数を実際に呼び、assertで期待値と比較すること",
  "password-migration-guidance-missing": PASSWORD_REGENERATION_HINT_JA,
  "invented-count-column":
    "入力で証拠のある列だけを使い、COUNTにはJOINキー等の既存列を使うこと。列名を創作しないこと",
  "confirmation-syntax-broken":
    "確認用コードは単体で実行できる正しい構文にし、対象関数の定義とassertを含めること",
};

export function planCodeGuardRepair(
  answerText: string,
  options: {
    regenerationsUsed?: number;
    maxRegenerations?: number;
    freeBudgetAvailable?: boolean;
    originalCode?: string | null;
  } = {},
): CodeGuardRepairPlan {
  const context: OriginCodeGuardContext = { originalCode: options.originalCode ?? null };
  const violations = checkOriginCodeAnswerQualityGuard(answerText, context).violations;
  if (violations.length === 0) {
    return {
      action: "none",
      violations,
      remainingViolations: [],
      repairedText: null,
      repairedViolations: [],
      regenerationInstruction: null,
      disclosure: "",
    };
  }

  // Stage 1: deterministic repairs iterated to a fixed point
  // (max 4 rounds), accepted only on re-verification of the FINAL
  // text. Judging intermediate candidates vetoed the whole repair
  // in package 6 (E-05 k2/k4/k6): wrapping SUM in COALESCE makes
  // the previously accurate prose contradictory, and the one-shot
  // candidate was dropped before the prose repair could run.
  let candidate = answerText;
  const repairedViolations: string[] = [];
  for (let round = 0; round < 4; round++) {
    const current = checkOriginCodeAnswerQualityGuard(candidate, context).violations;
    let next = candidate;
    if (current.includes("left-join-sum-null-not-coalesced")) {
      next = repairCoalesce(next);
    }
    // Stale-prose repair self-gates on a COALESCE fix being present,
    // so it also clears prose the contradiction detector misses.
    next = repairStaleCoalesceProse(next);
    if (current.includes("coalesce-explanation-contradiction")) {
      next = repairCoalesceExplanation(next);
    }
    if (current.includes("expected-total-arithmetic-mismatch")) {
      next = repairExpectedTotals(next);
    }
    next = repairExpectedTotalsInAsserts(next);
    // Package-7 deterministic repairs (self-gating, narrow shapes):
    // stale/false prose, print-only confirmation -> assert, and
    // invented COUNT column -> evidenced JOIN key.
    next = repairFalseProse(next);
    next = repairPrintOnlyConfirmation(next);
    if (options.originalCode) {
      next = repairInventedCountColumn(next, options.originalCode);
    }
    if (current.includes("confirmation-not-standalone")) {
      next = repairConfirmationStandalone(next);
    }
    if (current.includes("invented-insert-columns")) {
      next = repairInventedInsertColumns(next);
    }
    if (current.includes("order-by-equivalence-unstated")) {
      next = appendOrderCaveat(next);
    }
    if (
      current.includes("safe-conclusion-semantic-change") ||
      current.includes("return-cardinality-changed")
    ) {
      // Only when the answer concludes the original is safe and
      // quotes it verbatim may the improvement section be replaced
      // with a no-change statement preserving that quote.
      if (options.originalCode && detectSemanticChange(next, options.originalCode).length > 0) {
        // Prompt-supplied original: rebuild so contradictory
        // reason/equivalence prose cannot survive (N-16/N-20).
        next = replaceWithOriginal(next, options.originalCode);
      } else {
        const quoted = extractQuotedOriginalCode(next);
        if (quoted && detectSemanticChange(next).length > 0) {
          next = replaceImprovementWithNoChange(next, quoted);
        }
      }
    }
    if (
      current.includes("attack-example-condition-missing") &&
      !next.includes(ATTACK_CONDITION_SENTENCE)
    ) {
      next = next + "\n\n" + ATTACK_CONDITION_SENTENCE;
    }
    if (next === candidate) break;
    candidate = next;
  }
  if (candidate !== answerText) {
    const after = checkOriginCodeAnswerQualityGuard(candidate, context).violations;
    const introduced = after.filter((v) => !violations.includes(v));
    const cleared = violations.filter((v) => !after.includes(v));
    if (introduced.length === 0 && cleared.length > 0) {
      repairedViolations.push(...cleared);
      const remaining = after;
      if (!remaining.some((v) => P0_VIOLATIONS.has(v))) {
        return {
          action: "deterministic-repair",
          violations,
          remainingViolations: remaining,
          repairedText: candidate,
          repairedViolations,
          regenerationInstruction: null,
          disclosure: specificDisclosureJa(remaining),
        };
      }
      // Partial repair: keep it as the regeneration base disclosure,
      // but P0 remains, so fall through to regenerate/safe-fail.
      return finishWithRegenerationOrSafeFail(
        violations,
        remaining,
        candidate,
        repairedViolations,
        options,
      );
    }
  }

  return finishWithRegenerationOrSafeFail(
    violations,
    violations,
    null,
    [],
    options,
  );
}

function finishWithRegenerationOrSafeFail(
  violations: string[],
  remaining: string[],
  repairedText: string | null,
  repairedViolations: string[],
  options: {
    regenerationsUsed?: number;
    maxRegenerations?: number;
    freeBudgetAvailable?: boolean;
  },
): CodeGuardRepairPlan {
  const used = options.regenerationsUsed ?? 0;
  const max = options.maxRegenerations ?? 1;
  const budget = options.freeBudgetAvailable ?? true;
  const p0Remaining = remaining.filter((v) => P0_VIOLATIONS.has(v));
  if (p0Remaining.length === 0) {
    return {
      action: repairedText ? "deterministic-repair" : "none",
      violations,
      remainingViolations: remaining,
      repairedText,
      repairedViolations,
      regenerationInstruction: null,
      disclosure: specificDisclosureJa(remaining),
    };
  }
  if (used < max && budget) {
    const hints = remaining
      .map((v) => REGENERATION_HINT[v])
      .filter(Boolean)
      .map((hint) => `・${hint}`)
      .join("\n");
    return {
      action: "regenerate",
      violations,
      remainingViolations: remaining,
      repairedText,
      repairedViolations,
      regenerationInstruction:
        `前回の回答には次の欠陥がありました。全文を書き直し、必ず解消してください。\n${hints}\n` +
        "提示コードは実行していないため、未実行であることを明記してください。",
      disclosure: specificDisclosureJa(remaining),
    };
  }
  return {
    action: "safe-fail",
    violations,
    remainingViolations: remaining,
    repairedText,
    repairedViolations,
    regenerationInstruction: null,
    disclosure:
      specificDisclosureJa(remaining) +
      "\n上記の修正コードはそのまま使わず、欠陥を直してから使ってください。",
  };
}


export interface OriginCodeGuardRepairOutcome {
  text: string;
  violations: string[];
  remainingViolations: string[];
  repairedViolations: string[];
  action: CodeGuardRepairPlan["action"] | "off" | "shadow";
  mode: OriginCodeAnswerQualityGuardMode;
  disclosed: boolean;
  /** True only when a regenerated answer was adopted after re-verification. */
  regenerated: boolean;
}

/**
 * Wiring entry point for both routers. off: untouched. shadow:
 * violations only, text unchanged. disclose: deterministic repair
 * first (re-verified by the guard), then a violation-specific
 * disclosure for whatever remains. Regeneration is NOT performed
 * here (no provider call from the delivery path, so no extra free
 * quota use and no resend risk); unrepairable P0 violations get
 * the safe-fail disclosure naming the defect instead of the old
 * generic note. Rollback: switch the guard mode back to off.
 */
export function applyOriginCodeAnswerQualityGuardWithRepair(
  answerText: string,
  env: Record<string, string | undefined>,
  context: OriginCodeGuardContext = {},
): OriginCodeGuardRepairOutcome {
  const mode = resolveOriginCodeAnswerQualityGuardMode(env);
  const base = { mode, disclosed: false, repairedViolations: [] as string[], regenerated: false };
  if (mode === "off" || !isOriginCodeAnswerQualityGuardInScope(answerText)) {
    return { ...base, text: answerText, violations: [], remainingViolations: [], action: "off" };
  }
  if (mode === "shadow") {
    const { violations } = checkOriginCodeAnswerQualityGuard(answerText, context);
    return { ...base, text: answerText, violations, remainingViolations: violations, action: "shadow" };
  }
  const plan = planCodeGuardRepair(answerText, { freeBudgetAvailable: false, originalCode: context.originalCode ?? null });
  let text = plan.repairedText ?? answerText;
  if (plan.action === "safe-fail" && plan.remainingViolations.includes("fix-missing-despite-problem")) {
    // Regeneration cap reached (or no budget): do not deliver the
    // false "no change needed" claim / empty equivalence section.
    const escalation = planMissingFixEscalation(text, 1);
    if (escalation.action === "withhold-and-disclose" && escalation.replacementText) {
      text = escalation.replacementText;
    }
  }
  let disclosed = false;
  if (plan.disclosure && !text.includes(plan.disclosure)) {
    text = text + "\n\n" + plan.disclosure;
    disclosed = true;
  }
  return {
    text,
    violations: plan.violations,
    remainingViolations: plan.remainingViolations,
    repairedViolations: plan.repairedViolations,
    action: plan.action,
    mode,
    disclosed,
    regenerated: false,
  };
}

/**
 * Async wiring entry point (2026-12-28): in disclose mode, when a P0
 * violation survives deterministic repair (the missing-fix-code shape
 * external inspection scored 8.7/10 for stopping at disclosure), run
 * ONE bounded regeneration through the caller's free-route executor
 * with the violation-specific instruction. The regenerated answer is
 * adopted only if it is itself a structured code answer and the guard
 * re-check (plus deterministic repair) shows no P0 violation left.
 * Any failure — exception, 429, empty/non-structured text, P0 still
 * present, or a new P0 introduced — falls back to the synchronous
 * safe-fail disclosure of the original answer (never worse, no
 * resend). off/shadow never call the regenerator. The caller owns
 * the $0 assertion on the regeneration result.
 */
export async function applyOriginCodeAnswerQualityGuardWithRegeneration(
  answerText: string,
  env: Record<string, string | undefined>,
  regenerate?: (instruction: string) => Promise<string | null>,
  context: OriginCodeGuardContext = {},
): Promise<OriginCodeGuardRepairOutcome> {
  const mode = resolveOriginCodeAnswerQualityGuardMode(env);
  if (mode !== "disclose" || !regenerate || !isOriginCodeAnswerQualityGuardInScope(answerText)) {
    return applyOriginCodeAnswerQualityGuardWithRepair(answerText, env, context);
  }
  const plan = planCodeGuardRepair(answerText, { freeBudgetAvailable: true, originalCode: context.originalCode ?? null });
  if (plan.action !== "regenerate" || !plan.regenerationInstruction) {
    return applyOriginCodeAnswerQualityGuardWithRepair(answerText, env, context);
  }
  let regeneratedText: string | null = null;
  try {
    regeneratedText = await regenerate(plan.regenerationInstruction);
  } catch {
    regeneratedText = null;
  }
  if (
    !regeneratedText ||
    !regeneratedText.trim() ||
    !regeneratedText.includes("```") ||
    !isOriginCodeAnswerQualityGuardInScope(regeneratedText)
  ) {
    return applyOriginCodeAnswerQualityGuardWithRepair(answerText, env, context);
  }
  const recheck = planCodeGuardRepair(regeneratedText, { freeBudgetAvailable: false, originalCode: context.originalCode ?? null });
  if (recheck.remainingViolations.some((v) => P0_VIOLATIONS.has(v))) {
    return applyOriginCodeAnswerQualityGuardWithRepair(answerText, env, context);
  }
  let text = recheck.repairedText ?? regeneratedText;
  let disclosed = false;
  if (recheck.disclosure && !text.includes(recheck.disclosure)) {
    text = text + "\n\n" + recheck.disclosure;
    disclosed = true;
  }
  return {
    text,
    violations: plan.violations,
    remainingViolations: recheck.remainingViolations,
    repairedViolations: [...new Set([...plan.repairedViolations, ...recheck.repairedViolations])],
    action: "regenerate",
    mode,
    disclosed,
    regenerated: true,
  };
}

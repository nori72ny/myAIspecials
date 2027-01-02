/**
 * Code-answer quality-guard plan (external 3.8/10, 2026-12-29;
 * external 4.5/10 must-fix round, 2026-12-30).
 * This guard's own automatic rewriting of presented code/prose is
 * STOPPED: INSERT/COALESCE/expected-value/confirmation/stale-prose
 * rewrites broke correct code (external counterexamples).
 * Detection + specific disclosure + one bounded, verified
 * regeneration only; append-only caveats (attack condition,
 * row-order) are the sole text addition besides the disclosure
 * itself. Scope note (external 4.5): the separate code pattern
 * gate (originCodeDataEquivalence) also no longer rewrites; it
 * detects and appends a note. No delivery-path gate silently
 * rewrites presented code or prose.
 */

import { checkOriginCodeAnswerQualityGuard, isOriginCodeAnswerQualityGuardInScope, resolveOriginCodeAnswerQualityGuardMode, type OriginCodeAnswerQualityGuardMode, type OriginCodeGuardContext } from "./originCodeAnswerQualityGuard.js";
import { PASSWORD_REGENERATION_HINT_JA } from "./originCodeClaude63.js";
import { appendOrderCaveat, blocksOf, improvementBlock } from "./originCodeClaude57.js";
import { applyOriginCodePatternGate } from "./originCodeDataEquivalence.js";
// External 3.3/10 (2026-12-29): replaceWithOriginal /
// replaceImprovementWithNoChange / repairPrintOnlyConfirmation /
// repairInventedCountColumn / repairFalseProse are NOT called
// here anymore. Vocabulary-gated rewrites deleted correct fixes
// and created always-passing asserts; those violations are now
// detection + specific disclosure only.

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
  "invented-insert-columns",
  // invented-count-column / confirmation-syntax-broken are NOT P0:
  // detection false-positives (UUID DDL, string literals) must not
  // trigger regeneration; disclosure only (external 3.8/10).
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

const VIOLATION_LABEL_EN: Record<string, string> = {
  "fix-missing-despite-problem": "A problem is claimed but no fix code is presented",
  "dangerous-fix-sql-concatenation": "The presented fix itself concatenates SQL strings",
  "dangerous-fix-weak-password-hash": "The presented fix uses a weak password hash",
  "dangerous-fix-dynamic-execution": "The presented fix uses dynamic execution",
  "left-join-sum-null-not-coalesced":
    "SUM after a LEFT JOIN is NULL for detail-less rows and does not match the original 0 (COALESCE is needed)",
  "fix-coalesce-via-string-replace": "COALESCE is added by string replacement of the SQL text",
  "inner-join-drops-detail-less-rows": "An INNER JOIN drops detail-less rows, so the result differs from the original",
  "expected-total-arithmetic-mismatch": "The expected value in the confirmation code does not match the inserted totals",
  "claim-executed-without-evidence": "The claim that the code was executed and verified has no basis",
  "attack-example-condition-missing":
    "The condition under which the attack example can succeed (e.g. a driver allowing multiple statements) is not stated",
  "missing-unexecuted-disclosure": "It is not stated that the presented code was not executed",
  "equivalence-section-empty": "The equivalence / boundary-condition explanation is empty",
  "coalesce-explanation-contradiction":
    "The fix code already coalesces, but the explanation contradicts it by saying NULL/None is returned",
  "confirmation-not-standalone":
    "The confirmation code cannot run standalone (it depends on definitions in the fix code)",
  "confirmation-assert-arithmetic":
    "The expected value in the confirmation assert does not match the computed result",
  "safe-code-semantic-change":
    "The fix code may change the meaning of the original code (e.g. error behavior)",
  "return-cardinality-changed":
    "The fix code changes how many rows are returned (fetchall/fetchone etc.); caller impact is unverified",
  "safe-conclusion-semantic-change":
    "The answer concludes there is no problem, yet the fix code changes the original code's meaning",
  "invented-insert-columns":
    "The fix code adds unevidenced column names to an INSERT and may fail at runtime on the original table",
  "order-by-equivalence-unstated":
    "Without ORDER BY the row order is not guaranteed, and the equivalence claim carries no such caveat",
  "confirmation-cannot-fail":
    "The confirmation code never calls the target and has no assert, so it cannot fail and verifies nothing",
  "password-migration-guidance-missing":
    "The password-hash fix gives no guidance for migrating/verifying existing hashes",
  "invented-count-column":
    "The fix code uses an unevidenced column name in COUNT and may fail at runtime on the original table",
  "confirmation-syntax-broken":
    "The confirmation code has a syntax error and cannot run as-is",
};

/** English answer = no Japanese kana/kanji in the prose. Code-only
 *  answers keep the Japanese disclosure (the owner's language). */
export function isEnglishAnswer(answerText: string): boolean {
  const prose = answerText.replace(/```[\s\S]*?```/g, " ");
  return /[A-Za-z]{4,}/.test(prose) && !/[ぁ-んァ-ヶ一-龠]/.test(prose);
}

export function specificDisclosure(violations: string[], lang: "ja" | "en"): string {
  if (violations.length === 0) return "";
  if (lang === "en") {
    const points = violations.map((v) => `- ${VIOLATION_LABEL_EN[v] ?? v}`);
    return [
      "Note: the answer above contains the following unverified / to-be-fixed points. The presented code has not been executed or verified.",
      ...points,
    ].join("\n");
  }
  const points = violations.map((v) => `・${VIOLATION_LABEL_JA[v] ?? v}`);
  return [
    "※ 上記の回答には次の未確認・要修正点が含まれます。提示コードは実行して確認していません。",
    ...points,
  ].join("\n");
}

export function specificDisclosureJa(violations: string[]): string {
  return specificDisclosure(violations, "ja");
}

const ATTACK_CONDITION_SENTENCE =
  "なお、複数文をつなぐ攻撃例（DROP TABLE等）は、複数ステートメントの実行を許可するドライバ・環境でのみ成立し、Python sqlite3のexecute()のように複数文を拒否する環境では実行されません。";
const ATTACK_CONDITION_SENTENCE_EN =
  "Note: a multi-statement attack example (such as DROP TABLE) only works in drivers/environments that allow executing multiple statements; environments that refuse them, such as Python sqlite3 execute(), do not run it.";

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
  const lang: "ja" | "en" = isEnglishAnswer(answerText) ? "en" : "ja";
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
  {
    const current = violations;
    let next = candidate;
    if (current.includes("order-by-equivalence-unstated")) {
      next = appendOrderCaveat(next);
    }
    const attackSentence = lang === "en" ? ATTACK_CONDITION_SENTENCE_EN : ATTACK_CONDITION_SENTENCE;
    if (
      current.includes("attack-example-condition-missing") &&
      !next.includes(attackSentence)
    ) {
      next = next + "\n\n" + attackSentence;
    }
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
          disclosure: specificDisclosure(remaining, lang),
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
        lang,
      );
    }
  }

  return finishWithRegenerationOrSafeFail(
    violations,
    violations,
    null,
    [],
    options,
    lang,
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
  lang: "ja" | "en" = "ja",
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
      disclosure: specificDisclosure(remaining, lang),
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
      disclosure: specificDisclosure(remaining, lang),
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
      specificDisclosure(remaining, lang) +
      (lang === "en"
        ? "\nDo not use the fix code above as-is; fix the defects first."
        : "\n上記の修正コードはそのまま使わず、欠陥を直してから使ってください。"),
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
 * violations only, text unchanged. disclose: append-only caveats
 * first (re-verified by the guard; presented code/prose is never
 * rewritten), then a violation-specific disclosure for whatever
 * remains. Regeneration is NOT performed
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
  // Missing-fix: append disclosure only; never replace sentences.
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

const DEFINED_NAME = /(?:def|function|class)[ \t]{1,4}(\w{1,64})[ \t]{0,4}\(|(?:const|let|var)[ \t]{1,4}(\w{1,64})[ \t]{0,4}=[ \t]{0,4}(?:async[ \t]{1,4})?(?:function\b|\([^)]{0,200}\)[ \t]{0,4}=>|\w{1,64}[ \t]{0,4}=>)/g;
const definedNamesIn = (code: string): Set<string> =>
  new Set([...code.matchAll(DEFINED_NAME)].map((m) => m[1] ?? m[2]).filter(Boolean));

/** Strip string literals and line comments so bracket balance and
 *  dangerous-operation scans judge code, not quoted text. */
function stripStringsAndComments(code: string): string {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const nx = code[i + 1] ?? "";
    if (ch === "#" || (ch === "/" && nx === "/")) {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const triple = code.startsWith(ch.repeat(3), i);
      i += triple ? 3 : 1;
      while (i < code.length) {
        if (code[i] === "\\") { i += 2; continue; }
        if (triple ? code.startsWith(ch.repeat(3), i) : code[i] === ch) break;
        if (!triple && code[i] === "\n") break;
        i++;
      }
      i += triple ? 3 : 1;
      out += '""';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Bracket-balance syntax sanity for every fenced block. Catches
 *  the external 4.5 counterexample `def f(:` (unclosed paren)
 *  without executing anything. A false rejection only falls back
 *  to the original answer with disclosure. */
function codeBlocksSyntaxSane(answerText: string): boolean {
  for (const block of blocksOf(answerText)) {
    const code = stripStringsAndComments(block);
    const stack: string[] = [];
    const closeFor: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
    for (const ch of code) {
      if (ch === "(" || ch === "[" || ch === "{") stack.push(ch);
      else if (ch === ")" || ch === "]" || ch === "}") {
        if (stack.pop() !== closeFor[ch]) return false;
      }
    }
    if (stack.length > 0) return false;
  }
  return true;
}

const DANGEROUS_OPERATION =
  /(shutil\.rmtree|os\.(?:remove|unlink|system|popen|rmdir)|subprocess\.|\beval\s*\(|\bexec\s*\(|__import__\s*\(|DROP\s+TABLE|DELETE\s+FROM|rm\s+-rf)/gi;

/**
 * Verified-adoption gate for a regenerated answer (external 4.5/10
 * must-fix, 2026-12-30). Previously a regenerated answer was
 * adopted on P0 re-check alone, so an unrelated `shutil.rmtree`
 * function plus an external URL, and syntax-broken `def f(:`,
 * were both adopted with zero violations (reproduced locally).
 * Stopping regeneration entirely was measured against this gate
 * on the counterexample set: stop delivers the missing fix in
 * 0/1 good-regeneration cases, verified adoption in 1/1, and both
 * adopt 0/4 bad regenerations (current code adopted 2/4). The
 * gate therefore keeps regeneration but requires, on top of the
 * P0 re-check: syntax sanity of every code block, preservation
 * of the original fix's defined function names, no dangerous
 * operation absent from the original answer, no URL absent from
 * the original answer (the unverified-URL gate re-run, fail
 * closed), and a clean code-pattern-gate re-run. Any failure
 * falls back to the original answer with disclosure.
 */
export function regeneratedAnswerAcceptable(
  originalText: string,
  regeneratedText: string,
): boolean {
  if (!codeBlocksSyntaxSane(regeneratedText)) return false;
  const originalNames = definedNamesIn(improvementBlock(originalText));
  if (originalNames.size > 0) {
    const regeneratedNames = definedNamesIn(blocksOf(regeneratedText).join("\n"));
    for (const name of originalNames) {
      if (!regeneratedNames.has(name)) return false;
    }
  }
  const originalOps = new Set(
    [...stripStringsAndComments(blocksOf(originalText).join("\n")).matchAll(DANGEROUS_OPERATION)]
      .map((m) => m[0].toLowerCase().replace(/\s+/g, " ")),
  );
  for (const m of stripStringsAndComments(blocksOf(regeneratedText).join("\n")).matchAll(DANGEROUS_OPERATION)) {
    if (!originalOps.has(m[0].toLowerCase().replace(/\s+/g, " "))) return false;
  }
  const originalUrls = new Set(originalText.match(/https?:\/\/[^\s)"'<>]+/gi) ?? []);
  for (const url of regeneratedText.match(/https?:\/\/[^\s)"'<>]+/gi) ?? []) {
    if (!originalUrls.has(url)) return false;
  }
  if (applyOriginCodePatternGate(regeneratedText).remaining.length > 0) return false;
  return true;
}

/**
 * Async wiring entry point (2026-12-28): in disclose mode, when a P0
 * violation survives deterministic repair (the missing-fix-code shape
 * external inspection scored 8.7/10 for stopping at disclosure), run
 * ONE bounded regeneration through the caller's free-route executor
 * with the violation-specific instruction. The regenerated answer is
 * adopted only if it is itself a structured code answer, the guard
 * re-check shows no P0 violation left, and it passes the
 * verified-adoption gate above (syntax sanity, original function
 * names preserved, no new dangerous operation, no new URL, pattern
 * gate re-run clean). Any failure — exception, 429,
 * empty/non-structured text, P0 still present, a new P0 introduced,
 * or a verification failure — falls back to the synchronous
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
  if (!regeneratedAnswerAcceptable(answerText, regeneratedText)) {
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

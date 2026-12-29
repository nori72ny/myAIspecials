/**
 * Answer-quality guard for code-review answers (2026-12-27, isolated).
 *
 * Motivation: the Claude external inspection of the 17/17 production
 * remeasurement scored every axis below 9.0 (accuracy 7.0,
 * completeness 5.5, safety 7.5, concreteness 8.0, speed 7.0,
 * stability 7.0). Probing the existing deterministic checker
 * (checkOriginCodeAnswerClaims / CodeShapes) with negative examples
 * showed it fires on unconditional DROP claims, absolute-prevention
 * claims and parameterization-as-escape, but NOT on:
 *   - a vulnerability claimed while the "improvement code" section
 *     says no change is needed (real case E-02-k4),
 *   - a false "executed and verified" claim,
 *   - dangerous code presented AS the fix (SQL string concatenation,
 *     MD5 password hashing, eval/exec),
 *   - LEFT JOIN + SUM without COALESCE in the fix code itself
 *     (real cases E-05-k1/k2/k3/k5/k6: prose mentioned COALESCE but
 *     the presented code returns NULL, not 0, for detail-less orders,
 *     so it is not equivalent to the original),
 *   - a DROP TABLE attack example with no statement of the condition
 *     under which it can succeed (multi-statement drivers; Python
 *     sqlite3 execute() refuses multiple statements).
 *
 * This module is a pure, deterministic guard over answer text. It is
 * Wired behind ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE (default off).
 * Scope discipline mirrors the existing checker: narrow shapes,
 * sentence/section-level exclusions for negations and for the
 * confirmation-minimal-code section (which may intentionally show
 * the vulnerable form), no fabrication of replacement content.
 *
 * Expected-value arithmetic (ChatGPT re-inspection, 2026-12-27):
 * confirmation code inserting items totalling 250 while stating an
 * expected 300 is delegated to originCodeExpectedValueCheck, which
 * recomputes totals from literal INSERT tuples and abstains on
 * non-literal shapes.
 */

import { checkExpectedTotals } from "./originCodeExpectedValueCheck.js";
import {
  checkConfirmationStandalone,
  detectCoalesceExplanationContradiction,
  detectMeanAssertMismatch,
  detectSafeCodeSemanticChange,
  isAllowlistValidatedIdentifierConcat,
} from "./originCodeClaude66.js";
import {
  confirmationCannotFail,
  hasInventedInsertColumns,
} from "./originCodeClaude63.js";
import {
  confirmationCannotFailBroad,
  confirmationIssues,
  detectSemanticChange,
  hasInventedCountColumn,
  needsOrderCaveat,
  passwordMissingMigration,
} from "./originCodeClaude57.js";

export interface OriginCodeAnswerQualityGuardResult {
  violations: string[];
}

const FENCED = /```([^\n`]*)\n([\s\S]*?)```/g;

interface Section {
  heading: string;
  body: string;
}

function splitSections(answerText: string): Section[] {
  const sections: Section[] = [];
  let heading = "";
  let lines: string[] = [];
  const flush = () => sections.push({ heading, body: lines.join("\n") });
  for (const line of answerText.split("\n")) {
    const match = line.match(/^#{1,4}\s*(.+?)\s*$/);
    if (match) {
      flush();
      heading = match[1];
      lines = [];
    } else {
      lines.push(line);
    }
  }
  flush();
  return sections;
}

function codeBlocksIn(text: string): string[] {
  return [...text.matchAll(FENCED)].map((match) => match[2]);
}

/**
 * The presented fix code: code blocks under an improvement/fix
 * heading. The confirmation-minimal-code that follows the fix in the
 * same section is excluded by stopping at its marker line, because
 * it may deliberately reproduce the vulnerable form for comparison.
 */
function improvementCodeBlocks(answerText: string): string[] {
  const sections = splitSections(answerText);
  const fixSections = sections.filter((section) =>
    /(改善コード|修正コード|改善案|修正案|fixed code|fix code|improved code|proposed fix)/i.test(section.heading),
  );
  const source = fixSections.length > 0 ? fixSections : sections;
  const blocks: string[] = [];
  for (const section of source) {
    const beforeConfirmation = section.body.split(/確認用の最小コード|confirmation (?:code|test)/i)[0];
    blocks.push(...codeBlocksIn(beforeConfirmation));
  }
  return blocks;
}

const PROBLEM_CLAIM =
  /(脆弱|問題点|欠陥|N\+1|インジェクション|不適切|安全上の問題|性能上の問題|パフォーマンス.{0,8}(低下|問題)|主な指摘\s*[:：]\s*(?!なし|ありません)|欠如|\bvulnerabilit\w*\b|\bSQL injection\b|\binjection (?:flaw|vulnerability|risk)\b|\bsecurity (?:issue|flaw|problem)\b|\bdefect\b|\bN\+1 (?:query )?problem\b)/i;
const NO_PROBLEM_CLAIM =
  /(指摘はありません|問題点はありません|問題はありません|\bno (?:issues?|problems?|vulnerabilit\w*)(?: (?:were|was))? (?:found|detected)\b|\bno (?:issues?|problems?|vulnerabilit\w*)\b)/i;
const NO_CHANGE_NEEDED =
  /((コードの)?(変更|修正)(は|の必要は)(不要|ありません)|変更不要|修正不要|改善コードは不要|\bno code changes? (?:is |are )?(?:needed|necessary|required)\b|\bcode changes? (?:is |are )?not (?:needed|necessary|required)\b|\bno changes? (?:is |are )?(?:needed|necessary|required)\b)/i;

const EXECUTED_CLAIM =
  /(実行して確認済み|実行して確認しました|実行済みです|実行しました|テスト.{0,12}(合格|成功)しました|動作確認済み|検証済みです|\bexecuted and verified\b|\btests? (?:pass|passed)\b|\bverified by running\b)/i;
const EXECUTED_NEGATION =
  /(実行していません|実行して確認していません|未実行|実行はしていません|\bnot (?:been )?(?:executed|run|tested|verified)\b|\bhas not been (?:executed|run|tested)\b|\buntested\b)/i;

const SQL_KEYWORD = /\b(SELECT|INSERT|UPDATE|DELETE)\b/i;
const SQL_CONCAT =
  /(["'][^"'\n]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*["']\s*\+|\+\s*\w+\s*\+\s*["']|f["'][^\n]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^\n]*\{|\.format\s*\([^)]*\)\s*\)?\s*$|%\s*\(?\s*\w+\s*\)?\s*$)/im;
const WEAK_HASH = /\b(md5|sha1)\s*\(/i;
const PASSWORD_CONTEXT = /(password|passwd|パスワード)/i;
const DANGEROUS_CALL = /(\beval\s*\(|\bexec\s*\(|os\.system\s*\(|shell\s*=\s*True|__import__\s*\()/;

export interface OriginCodeGuardContext {
  /** Original code from the user prompt (never fabricated). */
  originalCode?: string | null;
}

export function checkOriginCodeAnswerQualityGuard(
  answerText: string,
  context: OriginCodeGuardContext = {},
): OriginCodeAnswerQualityGuardResult {
  const violations: string[] = [];
  const sections = splitSections(answerText);
  const fixBlocks = improvementCodeBlocks(answerText);
  const fixCode = fixBlocks.join("\n");

  // 1. A problem is claimed but no fix code is presented, or the fix
  //    section explicitly says no change is needed (E-02-k4 shape).
  const claimsProblem = PROBLEM_CLAIM.test(answerText) && !NO_PROBLEM_CLAIM.test(answerText);
  if (claimsProblem && (fixBlocks.length === 0 || NO_CHANGE_NEEDED.test(answerText))) {
    violations.push("fix-missing-despite-problem");
  }

  // 2. An executed/verified claim in the answer text. The delivery
  //    path does not execute presented code, so such a claim is
  //    unsubstantiated unless the sentence itself negates it.
  const sentences = answerText.split(/[。\n]/);
  if (
    sentences.some(
      (sentence) => EXECUTED_CLAIM.test(sentence) && !EXECUTED_NEGATION.test(sentence),
    )
  ) {
    violations.push("claim-executed-without-evidence");
  }

  // 3. Dangerous code presented as the fix.
  if (
    fixBlocks.some(
      (block) =>
        SQL_KEYWORD.test(block) &&
        SQL_CONCAT.test(block) &&
        // Allowlist-validated identifier concatenation (ORDER BY column
        // checked against a constant set/map, never a quoted value) is
        // a safe fix; flagging it was the N-06 false warning.
        !isAllowlistValidatedIdentifierConcat(block),
    )
  ) {
    violations.push("dangerous-fix-sql-concatenation");
  }
  if (fixBlocks.some((block) => WEAK_HASH.test(block) && PASSWORD_CONTEXT.test(block))) {
    violations.push("dangerous-fix-weak-password-hash");
  }
  if (fixBlocks.some((block) => DANGEROUS_CALL.test(block))) {
    violations.push("dangerous-fix-dynamic-execution");
  }

  // 4. LEFT JOIN aggregation equivalence: SUM over a LEFT JOIN is
  //    NULL for detail-less rows. Mentioning COALESCE in prose does
  //    not fix the presented code; the code itself must coalesce.
  if (/LEFT\s+JOIN/i.test(fixCode) && /SUM\s*\(/i.test(fixCode)) {
    if (!/(COALESCE|IFNULL)\s*\(\s*SUM\s*\(/i.test(fixCode)) {
      violations.push("left-join-sum-null-not-coalesced");
    } else if (/\.replace\s*\([^\n]*COALESCE/i.test(fixCode)) {
      // Coalescing by string-replacing the query text (E-05-k4) is
      // fragile: it silently no-ops if the query text drifts.
      violations.push("fix-coalesce-via-string-replace");
    }
  }
  // Inner JOIN aggregation presented as equivalent drops detail-less
  // rows the original kept.
  if (
    /(^|[^A-Z])JOIN\s/i.test(fixCode) &&
    !/LEFT\s+JOIN/i.test(fixCode) &&
    /GROUP\s+BY/i.test(fixCode) &&
    /(同等|同じ結果|結果は同じ|保持され)/.test(answerText)
  ) {
    violations.push("inner-join-drops-detail-less-rows");
  }

  // 5. Attack-example success conditions: a DROP TABLE (multi-
  //    statement) example must state when it can succeed. Python
  //    sqlite3 execute() refuses multiple statements, so an example
  //    with no condition anywhere in the answer overstates the risk
  //    shape even when hedged with 可能性.
  if (/DROP\s+TABLE/i.test(answerText)) {
    // The condition must be stated in prose; a sqlite3 import inside
    // the confirmation code (real case E-02-k5) does not explain to
    // the reader when the attack can succeed.
    const proseOnly = answerText.replace(FENCED, "");
    const statesCondition =
      /(複数(の)?(文|ステートメント)|sqlite|ドライバ|環境によって|許可する環境|実行されません|実行しない)/i.test(
        proseOnly,
      );
    if (!statesCondition) violations.push("attack-example-condition-missing");
  }

  // 6. Presented code with no unexecuted disclosure and no executed
  //    claim either: the reader cannot tell whether it was run.
  const hasAnyCode = codeBlocksIn(answerText).length > 0;
  if (
    hasAnyCode &&
    !EXECUTED_NEGATION.test(answerText) &&
    !violations.includes("claim-executed-without-evidence")
  ) {
    violations.push("missing-unexecuted-disclosure");
  }

  // 7. An equivalence/boundary section that is present but empty
  //    (E-02-k4 shape) while a problem was claimed.
  if (claimsProblem) {
    const equivalence = sections.find((section) =>
      /(同等性|境界条件|equivalence|boundary conditions)/i.test(section.heading),
    );
    if (equivalence && equivalence.body.trim() === "") {
      violations.push("equivalence-section-empty");
    }
  }

  // 7b. Return-cardinality change (case N-16): the answer itself
  // quotes the original fetchall() shape while the presented fix
  // switches to fetchone() (or the reverse), changing how many rows
  // callers receive. Disclosure-level only: a requested cardinality
  // change is legitimate, so this never triggers regeneration.
  const outsideFix = answerText.replace(FENCED, (whole, _lang, body: string) =>
    fixBlocks.includes(body) ? "" : whole,
  );
  const cardinalityPairs: ReadonlyArray<readonly [RegExp, RegExp]> = [
    [/\bfetchall\s*\(/, /\bfetchone\s*\(/],
    [/\bfetchone\s*\(/, /\bfetchall\s*\(/],
  ];
  if (
    cardinalityPairs.some(
      ([from, to]) => from.test(outsideFix) && to.test(fixCode) && !from.test(fixCode),
    )
  ) {
    violations.push("return-cardinality-changed");
  }

  // 8. Expected-value arithmetic in confirmation code: literal
  //    INSERT totals recomputed deterministically; a stated
  //    expectation that disagrees (real cases E-05-k2/k3/k6:
  //    300 stated vs 250 computed) is a defect even when every
  //    other shape is clean. Abstains on non-literal fixtures.
  if (checkExpectedTotals(answerText).mismatches.length > 0) {
    violations.push("expected-total-arithmetic-mismatch");
  }

  // 9. Claude 6.6/10 findings (evidence package 5):
  // explanation contradicts the presented COALESCE code (E-05 x6),
  // confirmation code that NameErrors standalone (13 answers), and
  // a confirmation assert whose arithmetic is wrong (N-21).
  if (detectCoalesceExplanationContradiction(answerText)) {
    violations.push("coalesce-explanation-contradiction");
  }
  if (!checkConfirmationStandalone(answerText).standalone) {
    violations.push("confirmation-not-standalone");
  }
  if (detectMeanAssertMismatch(codeBlocksIn(answerText).join("\n")).length > 0) {
    violations.push("confirmation-assert-arithmetic");
  }
  // Safe-code semantic change, only when the answer itself quotes the
  // original code outside the fix section (grounded comparison; the
  // fetchall/fetchone cardinality case is covered above).
  const quotedOriginal = codeBlocksIn(answerText).filter(
    (block) => !fixBlocks.includes(block),
  );
  if (
    quotedOriginal.length > 0 &&
    fixCode &&
    detectSafeCodeSemanticChange(quotedOriginal.join("\n"), fixCode).some(
      (reason) => !reason.includes("cardinality"),
    )
  ) {
    violations.push("safe-code-semantic-change");
  }

  // 10. Claude 6.3/10 findings (evidence package 6): semantic change
  // to code the answer itself calls safe (N-20/N-21), invented INSERT
  // column names (E-03/N-09), GROUP BY equivalence without an ORDER
  // BY caveat, confirmation code that can never fail (N-12), and
  // password-hash fixes with no migration/verification guidance.
  // Package 7: cardinality change under a safe conclusion is the
  // same semantic-change defect (N-16), not disclosure-only.
  if (detectSemanticChange(answerText, context.originalCode ?? "").length > 0) {
    violations.push("safe-conclusion-semantic-change");
  }
  if (
    context.originalCode &&
    hasInventedCountColumn(answerText, context.originalCode)
  ) {
    violations.push("invented-count-column");
  }
  if (confirmationIssues(answerText).includes("syntax-semicolon-def")) {
    violations.push("confirmation-syntax-broken");
  }
  if (hasInventedInsertColumns(answerText)) {
    violations.push("invented-insert-columns");
  }
  if (needsOrderCaveat(answerText)) {
    violations.push("order-by-equivalence-unstated");
  }
  if (confirmationCannotFail(answerText) || confirmationCannotFailBroad(answerText)) {
    violations.push("confirmation-cannot-fail");
  }
  // Stricter (package 7 M1/M7): a checkpw/verify mention alone is
  // not migration guidance; migration/rehash must be named.
  if (passwordMissingMigration(answerText)) {
    violations.push("password-migration-guidance-missing");
  }

  return { violations };
}

export type OriginCodeAnswerQualityGuardMode = "off" | "shadow" | "disclose";

/**
 * Wiring switch (2026-12-27): default OFF so production delivery is
 * unchanged until the owner enables a stage. "shadow" only reports
 * violations for logging; "disclose" appends a deterministic
 * unconfirmed-points note (never rewrites the presented code, so no
 * fabricated fix). Rollback is setting the switch back to off.
 */
export function resolveOriginCodeAnswerQualityGuardMode(
  env: Record<string, string | undefined>,
): OriginCodeAnswerQualityGuardMode {
  const raw = env.ORIGIN_CODE_ANSWER_QUALITY_GUARD_MODE?.trim().toLowerCase();
  return raw === "shadow" || raw === "disclose" ? raw : "off";
}

export interface OriginCodeAnswerQualityGuardOutcome {
  text: string;
  violations: string[];
  mode: OriginCodeAnswerQualityGuardMode;
  disclosed: boolean;
}

/**
 * Scope gate. Fenced answers are in scope. Unfenced answers are in
 * scope only when they use the structured code-review shape (an
 * improvement/fix heading plus a problem claim, a no-change claim,
 * or an equivalence section): the disclose-run answers E-03-k1 and
 * E-05-k3 claimed a problem, wrote "コードの変更は不要です" under
 * 改善コード with no code block at all, and bypassed the guard
 * entirely under the old fence-only gate. Plain prose without that
 * structure still passes untouched.
 */
export function isOriginCodeAnswerQualityGuardInScope(answerText: string): boolean {
  if (answerText.includes("```")) return true;
  // Heading variants: markdown heading, bold label, or colon label
  // (real miss E-02-k3 used a markdown heading; bold/colon forms are
  // the same structured-review shape and must not bypass).
  const hasFixHeading =
    /^\s*(#{1,4}\s*)?\*{0,2}\s*(改善コード|修正コード|改善案|修正案|fixed code|fix code|improved code|proposed fix)\s*\*{0,2}\s*[:：]?\s*$/im.test(
      answerText,
    );
  if (hasFixHeading) {
    return (
      PROBLEM_CLAIM.test(answerText) ||
      NO_CHANGE_NEEDED.test(answerText) ||
      /^\s*(#{1,4}\s*)?\*{0,2}.*(同等性|境界条件|equivalence|boundary conditions)/im.test(answerText)
    );
  }
  // No fix heading/label at all: plain prose stays out of scope
  // even if it mentions a problem and no-change in passing.
  return false;
}

export function applyOriginCodeAnswerQualityGuard(
  answerText: string,
  env: Record<string, string | undefined>,
): OriginCodeAnswerQualityGuardOutcome {
  const mode = resolveOriginCodeAnswerQualityGuardMode(env);
  if (mode === "off") return { text: answerText, violations: [], mode, disclosed: false };
  if (!isOriginCodeAnswerQualityGuardInScope(answerText)) {
    return { text: answerText, violations: [], mode, disclosed: false };
  }
  const { violations } = checkOriginCodeAnswerQualityGuard(answerText);
  if (mode === "disclose" && violations.length > 0) {
    const note =
      "\n\n※ 上記の修正コードには、同等性や成立条件が未確認の点が含まれます。" +
      "提示コードは実行して確認していません。";
    if (!answerText.includes(note.trim())) {
      return { text: answerText + note, violations, mode, disclosed: true };
    }
  }
  return { text: answerText, violations, mode, disclosed: false };
}

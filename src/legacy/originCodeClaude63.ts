// Claude external reinspection (6.3/10, major 7 types) findings,
// wired into the code-answer quality guard / repair plan
// (2026-12-28). Deterministic post-checks / repairs only: no
// generation, no execution of presented code, no fabricated content.
//
// Findings addressed (verified against evidence package 6 answers):
//  1. E-05 k2/k4/k6: improvement code still lacked COALESCE and the
//     guard only disclosed. Root cause: planCodeGuardRepair applied
//     all deterministic repairs once, then rejected the whole
//     candidate if ANY new violation was introduced. Wrapping SUM in
//     COALESCE turns the previously accurate prose "improved version
//     returns None / COALESCE is needed" into a contradiction, so
//     the candidate was dropped and the expected-total / standalone
//     repairs in the same candidate were lost too. The repair plan
//     now iterates to a fixed point and judges only the final
//     violation set (strict subset of the original).
//  2. Safe-code semantic change delivered with disclosure only or
//     undetected (N-16 fetchall->fetchone, N-21 except-TypeError
//     return 0, N-20 Array.isArray throw added to correct code).
//  3. Invented column names: original `INSERT INTO t VALUES (?,?)`
//     became `INSERT INTO t (user, password_hash) VALUES (?,?)`
//     (E-03, N-09) with no schema in evidence.
//  4. GROUP BY equivalence asserted without ORDER BY: row order is
//     not guaranteed.
//  5. Confirmation code that can never fail (N-12: setup plus an
//     expected-value comment, no target call, no assert).
//  6. Password-hash fixes without migration/verification guidance
//     (existing hashes, rehash on login, verify function, bcrypt
//     72-byte limit).

const FENCED = /```([^\n`]*)\n([\s\S]*?)```/g;

export function extractAnswerBlocks(text: string): string[] {
  return [...text.matchAll(FENCED)].map((m) => m[2]);
}

function proseOnly(text: string): string {
  return text.replace(FENCED, " ");
}

/** First code block under the improvement heading (a quoted original
 *  may precede it); falls back to the first block overall. */
export function improvementBlock(answer: string): string {
  const headingAt = answer.search(/^#{1,4}\s*(改善コード|修正コード|改善案|修正案)/m);
  if (headingAt >= 0) {
    const blocks = extractAnswerBlocks(answer.slice(headingAt));
    if (blocks.length > 0) return blocks[0];
  }
  return extractAnswerBlocks(answer)[0] ?? "";
}

// ---------------------------------------------------------------------------
// 2. Safe-conclusion semantic change
// ---------------------------------------------------------------------------

export type SafeConclusionChangeKind =
  | "return-cardinality"
  | "error-swallowed-to-zero"
  | "type-guard-throw-added";

const SAFE_CONCLUSION =
  /(安全であり|重大な問題はありません|論理的に正しく|機能的に正しく|問題はありません)/;

/** Semantic changes in the presented fix while the answer itself
 *  concludes the original code is safe/correct. Narrow shapes only;
 *  a requested behavior change with a problem claim does not fire. */
export function detectSafeConclusionSemanticChange(
  answer: string,
): SafeConclusionChangeKind[] {
  const kinds: SafeConclusionChangeKind[] = [];
  const fix = improvementBlock(answer);
  const prose = proseOnly(answer);
  if (!SAFE_CONCLUSION.test(prose)) return kinds;
  if (/fetchone\s*\(/.test(fix) && /fetchall/.test(prose)) {
    kinds.push("return-cardinality");
  }
  if (
    /except\s+(?:TypeError|ValueError)\s*:\s*\n\s*return\s+(0|\[\]|None)/.test(fix)
  ) {
    kinds.push("error-swallowed-to-zero");
  }
  if (/Array\.isArray\([^)]*\)\s*\)\s*\{\s*\n?\s*throw/.test(fix)) {
    kinds.push("type-guard-throw-added");
  }
  return kinds;
}

/** The original code quoted before the improvement heading, if any.
 *  Only this verbatim quote may be restored; never fabricate it. */
export function extractQuotedOriginalCode(answer: string): string | null {
  const headingAt = answer.search(/^#{1,4}\s*(改善コード|修正コード|改善案|修正案)/m);
  const head = headingAt >= 0 ? answer.slice(0, headingAt) : "";
  const blocks = extractAnswerBlocks(head);
  return blocks.length > 0 ? blocks[blocks.length - 1] : null;
}

/** Replace the improvement section with a no-change statement that
 *  preserves the quoted original code verbatim. */
export function replaceImprovementWithNoChange(
  answer: string,
  originalCode: string,
): string {
  if (!originalCode.trim()) return answer;
  const section = /##\s*(?:改善コード|修正コード)[\s\S]*?(?=\n## |\n※ |$)/;
  if (!section.test(answer)) return answer;
  const disclosure = /実行して確認していません/.test(answer)
    ? "実行して確認していません。\n"
    : "";
  return answer.replace(
    section,
    "## 改善コード\nコードの変更は不要です。元のコードをそのまま示します。\n```\n" +
      originalCode.replace(/\n?$/, "\n") +
      "```\n" +
      disclosure,
  );
}

// ---------------------------------------------------------------------------
// 3. Invented INSERT column names
// ---------------------------------------------------------------------------

/** True when the fix invents a column list for a table whose bare
 *  `INSERT INTO t VALUES` form is evidenced elsewhere in the answer
 *  (quoted original), so the schema assumption is unevidenced. */
export function hasInventedInsertColumns(answer: string): boolean {
  const invented = [
    ...answer.matchAll(/INSERT\s+INTO\s+(\w+)\s*\([^)]*\)\s*VALUES/gi),
  ].map((m) => m[1]);
  return invented.some((table) =>
    new RegExp(`INSERT\\s+INTO\\s+${table}\\s+VALUES`, "i").test(answer),
  );
}

// ---------------------------------------------------------------------------
// 4. ORDER BY caveat
// ---------------------------------------------------------------------------

export const ORDER_CAVEAT_JA =
  "なお、ORDER BYがないため結果の行順は保証されません。同等性は順序を除いた集合として比較してください。";

export function needsOrderCaveat(answer: string): boolean {
  const fix = improvementBlock(answer);
  if (!/GROUP\s+BY/i.test(fix) || /ORDER\s+BY/i.test(fix)) return false;
  if (/ORDER BYがない|行順は保証されません/.test(answer)) return false;
  return /(結果は同一|全く同じ|assert\s+\w+\s*==\s*\[)/.test(answer);
}

export function appendOrderCaveat(answer: string): string {
  return needsOrderCaveat(answer)
    ? answer.replace(/\n?$/, "\n\n") + ORDER_CAVEAT_JA + "\n"
    : answer;
}

// ---------------------------------------------------------------------------
// 5. Confirmation code that can never fail
// ---------------------------------------------------------------------------

/** A confirmation block with neither a target call nor an assert
 *  proves nothing (N-12 shape). Direct-query confirmations with an
 *  assert, and target calls without an assert, are not flagged. */
export function confirmationCannotFail(answer: string): boolean {
  const blocks = [...answer.matchAll(FENCED)];
  if (blocks.length < 2) return false;
  const markerAt = answer.search(/確認用/);
  let confIdx = blocks.length - 1;
  if (markerAt >= 0) {
    const after = blocks.findIndex((b) => (b.index ?? 0) > markerAt);
    if (after >= 0) confIdx = after;
  }
  const confirmation = blocks[confIdx][2];
  if (!/(CREATE\s+TABLE|INSERT\s+INTO|期待値|Expected)/i.test(confirmation)) {
    return false;
  }
  const defined = blocks
    .slice(0, confIdx + 1)
    .flatMap((b) => [...b[2].matchAll(/^\s*def\s+(\w+)\s*\(/gm)])
    .map((x) => x[1]);
  const bodyWithoutDefs = confirmation.replace(
    /^\s*def\s+\w+\s*\([^)]*\):/gm,
    "",
  );
  const callsTarget = defined.some((name) =>
    new RegExp(`\\b${name}\\s*\\(`).test(bodyWithoutDefs),
  );
  const hasAssert = /\bassert\b|console\.assert/.test(confirmation);
  return !callsTarget && !hasAssert;
}

// ---------------------------------------------------------------------------
// 6. Password migration guidance
// ---------------------------------------------------------------------------

export function passwordFixMissingMigration(answer: string): boolean {
  const fix = improvementBlock(answer);
  if (!/(argon2|bcrypt|scrypt)/i.test(fix)) return false;
  const mentionsMigration =
    /(移行|再ハッシュ|rehash|ログイン成功時|既存.*ハッシュ|verify|checkpw|照合)/i.test(
      proseOnly(answer) + fix,
    );
  return !mentionsMigration;
}

export const PASSWORD_REGENERATION_HINT_JA =
  "既存ハッシュの移行（ログイン成功時の再ハッシュ）、照合関数の提示、bcryptの72バイト制限等の境界まで含めること。元のINSERT形式（列名なし）を変えないこと";

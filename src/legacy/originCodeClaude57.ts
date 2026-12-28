// Claude external reinspection package 7 (5.7/10, major 8 types
// incl. 1 critical) findings, wired into the code-answer quality
// guard / repair plan (2026-12-28). Deterministic detection/repair
// only: no generation, no execution of presented code, no
// fabricated content. Defects were proven by executing/auditing
// package-7 answers offline and reconciled with Claude's M1-M8:
// M1/M7 password migration, M2 invented columns, M3 behavior
// change, M4 non-equivalent aggregation, M5 broken confirmation,
// M6 false statements, M8 availability (retryDecision is a pure
// decision function; route restoration is out of scope here).
//
// Root causes vs PR #1968 guard (originCodeClaude63.ts):
//  R1 replaceImprovementWithNoChange needs the original quoted in the
//     answer; package-7 answers never quote it, so N-16/N-20 semantic
//     changes were disclosure-only. Fix: caller passes the prompt's
//     original code in; replacement then always possible.
//  R2 needsOrderCaveat only fired on 結果は同一/全く同じ/assert==[ ;
//     answers say 同一になります/集合は同一/整合性は保たれます.
//  R3 confirmationCannotFail required no-call AND no-assert; print-only
//     confirmations with an expected comment can never fail either.
//  R4 invented-column check covered INSERT lists only, not
//     COUNT(c.id) where input evidences only c.post_id/body.
//  R5 password migration: checkpw mention counted as migration
//     guidance (N-09); require migration/rehash wording itself.
//  R6 stale expected/boundary prose: "or [(1,250.0),(2,None)]" and
//     "items empty -> both empty list" survived COALESCE wrapping.
//  R7 false explanations (N-19 SUM/NULL, GROUP BY) had no detector.
//  R8 confirmation syntax/standalone breakage (N-09 `; def`, N-20/N-04
//     undefined target) had no detector.
//  R9 availability: 10/47 HTTP 503 pool-exhausted after 37 successes;
//     no quota-aware pacing / bounded-retry decision function.

const FENCED = /```([^\n`]*)\n([\s\S]*?)```/g;
export const blocksOf = (t: string): string[] =>
  [...t.matchAll(FENCED)].map((m) => m[2]);
const proseOf = (t: string) => t.replace(FENCED, " ");
export function improvementBlock(answer: string): string {
  const at = answer.search(/^#{1,4}\s*(改善コード|修正コード|改善案|修正案)/m);
  const bs = blocksOf(at >= 0 ? answer.slice(at) : answer);
  return bs[0] ?? "";
}
export function confirmationBlock(answer: string): string {
  const bs = blocksOf(answer);
  return bs.length >= 2 ? bs[bs.length - 1] : "";
}

// R1: semantic change under safe conclusion, original supplied by caller
const SAFE = /(安全であり|重大な問題はありません|論理的に正しく|機能的に正しく|問題はありません|文法的に正しく)/;
export function detectSemanticChange(answer: string, originalCode = ""): string[] {
  const fix = improvementBlock(answer);
  const prose = proseOf(answer);
  const kinds: string[] = [];
  if (!SAFE.test(prose)) return kinds;
  if (/fetchone\s*\(/.test(fix) && (/fetchall/.test(prose) || /fetchall\s*\(/.test(originalCode))) kinds.push("return-cardinality");
  if (/except[ \t]+(?:TypeError|ValueError)[ \t]*:[ \t]*\n[ \t]{0,16}return[ \t]+(0|\[\]|None)/.test(fix)) kinds.push("error-swallowed");
  if (/Array\.isArray\([^()\n]{0,80}\)[ \t]*\)[ \t]*\{[ \t]*\n?[ \t]{0,16}throw/.test(fix)) kinds.push("type-guard-throw");
  if (/typeof\s+\w+\s*!==\s*'number'/.test(fix)) kinds.push("element-type-guard");
  return kinds;
}
/** Replace improvement+confirmation sections with verbatim original.
 *  originalCode MUST come from the user prompt, never fabricated. */
export function replaceWithOriginal(answer: string, originalCode: string): string {
  if (!originalCode.trim() || detectSemanticChange(answer, originalCode).length === 0) return answer;
  // Rebuild: reason/equivalence prose describes the removed change and
  // would contradict the verbatim original if kept (proven on N-16).
  const conclusion = answer.match(/##\s*結論\n([^\n]+)/)?.[1] ?? "";
  const firstSentence = conclusion.split("。")[0] + "。";
  return (
    "## 結論\n" + firstSentence + "\n\n" +
    "## 改善コード\nコードの変更は不要です。元のコードをそのまま示します。\n```\n" +
    originalCode.replace(/\n?$/, "\n") + "```\n\n" +
    "## 未実行の開示\n上記のコードは実行して確認していません。\n"
  );
}

// R2: ORDER BY caveat, broadened equivalence wording
export const ORDER_CAVEAT =
  "なお、ORDER BYがないため結果の行順は保証されません。同等性は順序を除いた集合として比較してください。";
export function needsOrderCaveat(answer: string): boolean {
  const fix = improvementBlock(answer);
  if (!/GROUP\s+BY/i.test(fix) || /ORDER\s+BY/i.test(fix)) return false;
  if (/行順は保証されません/.test(answer)) return false;
  return /(同等性|同一|同じ|整合性|等価)/.test(proseOf(answer));
}
export const appendOrderCaveat = (a: string) =>
  needsOrderCaveat(a) ? a.replace(/\n?$/, "\n\n") + ORDER_CAVEAT + "\n" : a;

// R3+R8: confirmation that cannot fail / is broken standalone
export function confirmationIssues(answer: string): string[] {
  const conf = confirmationBlock(answer);
  if (!conf) return [];
  const issues: string[] = [];
  const hasAssert = /\bassert\b|console\.assert|throw new Error/.test(conf);
  if (!hasAssert) issues.push("cannot-fail-no-assert");
  if (/;\s*def\s+\w+\s*\(/.test(conf)) issues.push("syntax-semicolon-def");
  // target defined in improvement block but not in confirmation, yet called
  const definedFix = [...improvementBlock(answer).matchAll(/(?:def|function)\s+(\w+)\s*\(/g)].map((m) => m[1]);
  const definedConfNames = new Set(
    [...conf.matchAll(/(?:def|function)[ \t]+(\w+)[ \t]*\(/g)].map((m) => m[1]),
  );
  const confTokens = new Set(conf.split(/[^A-Za-z0-9_$]+/).filter(Boolean));
  for (const name of definedFix) {
    if (!definedConfNames.has(name) && confTokens.has(name)) {
      issues.push(`undefined-target:${name}`);
    }
  }
  return issues;
}
/** Deterministic repair: print(expr) + expected comment -> assert.
 *  Only when the expected literal is on the same/adjacent comment. */
export function repairPrintOnlyConfirmation(answer: string): string {
  return answer.replace(
    /^([ \t]*)print\((.+)\)[ \t]*#[ \t]*(?:Expected|期待値)[:：][ \t]*(\[.*\])[ \t]*$/gm,
    (_w, indent: string, expr: string, expected: string) =>
      `${indent}assert ${expr} == ${expected}`,
  );
}

// R4: invented COUNT(alias.col); repair to the JOIN key column
export function repairInventedCountColumn(answer: string, inputCode: string): string {
  // columns evidenced in input: alias-less names in SELECT/WHERE
  const evidenced = new Set(
    [...inputCode.matchAll(/\b(?:SELECT|WHERE|ON)\b[^'"]*?\b(\w+)\b/gi)].map((m) => m[1].toLowerCase()),
  );
  const joinKeys = [...answer.matchAll(/ON\s+(\w+)\.(\w+)\s*=\s*(\w+)\.(\w+)/gi)];
  let out = answer;
  for (const m of answer.matchAll(/COUNT\(\s*(\w+)\.(\w+)\s*\)/gi)) {
    const [, alias, col] = m;
    if (evidenced.has(col.toLowerCase())) continue;
    const key = joinKeys.find((j) => j[1] === alias || j[3] === alias);
    if (!key) continue;
    const keyCol = key[1] === alias ? key[2] : key[4];
    if (keyCol.toLowerCase() === col.toLowerCase()) continue;
    out = out.split(m[0]).join(`COUNT(${alias}.${keyCol})`);
  }
  return out;
}

// R5: password migration guidance must name migration itself
export function passwordMissingMigration(answer: string): boolean {
  if (!/(argon2|bcrypt|scrypt)/i.test(improvementBlock(answer))) return false;
  return !/(移行|再ハッシュ|rehash|ログイン成功時|既存.*(ハッシュ|ユーザー)|旧形式)/.test(proseOf(answer));
}

// R6+R7: stale / false prose repairs (narrow, proven shapes only)
export function repairFalseProse(answer: string): string {
  let out = answer;
  // expected "or ... None" after COALESCE wrapping
  out = out.replace(/(\(2,\s*0\))\s*or\s*\(2,\s*None\)/g, "$1");
  out = out.replace(/Expected:\s*(\[\(1,\s*250\.0\),\s*\(2,\s*0\)\])\s*or\s*\[\(1,\s*250\.0\),\s*\(2,\s*None\)\]/g, "Expected: $1");
  out = out.replace(/print\(order_totals\(db\)\)\s*#\s*Expected:\s*\[\(1,\s*250\.0\),\s*\(2,\s*None\)\]\s*or\s*\(2,\s*0\)/g,
    "assert order_totals(db) == [(1, 250.0), (2, 0)]");
  // items empty but orders exist -> not empty list
  out = out.replace(/itemが空のテーブル:\s*元は空リスト、改善案も空リスト。/g,
    "itemが空でも注文があれば、元・改善案とも各注文に0を返します。");
  // N-19: SUM ignores NULL rows; NULL only if every row is NULL
  out = out.replace(/i\.price \* i\.qty は NULL になり、SUM\(\) の結果も NULL になる可能性があります/g,
    "i.price * i.qty は NULL になりますが、SUM() は NULL の行を無視するため、全行が NULL の場合にのみ SUM() は NULL になります");
  out = out.replace(/元のコードは、i\.price または i\.qty が NULL の場合に SUM が NULL を返し/g,
    "元のコードは、全ての行で i.price または i.qty が NULL の場合にのみ SUM が NULL を返し");
  // N-19: o.id alone in GROUP BY is standard-compliant
  out = out.replace(/- \*\*GROUP BY の非決定的な挙動（SQL標準準拠）\*\*[^\n]*\n[^\n]*\n/g, "");
  return out;
}

// R9: availability pacing / bounded retry decision (pure)
export interface UpstreamOutcome { http: number; poolExhausted?: boolean; retryable?: boolean }
export function retryDecision(
  o: UpstreamOutcome, attempt: number, mode: "user" | "measurement",
): { retry: boolean; waitSec: number; reason: string } {
  if (mode === "measurement") return { retry: false, waitSec: 0, reason: "measurement-no-resend" };
  if (o.http === 429) return { retry: false, waitSec: 0, reason: "429-stop" };
  if (o.http !== 503 || !o.retryable) return { retry: false, waitSec: 0, reason: "not-retryable" };
  if (attempt >= 2) return { retry: false, waitSec: 0, reason: "retry-cap" };
  // pool exhaustion recovers on quota windows, not seconds: long backoff,
  // and surface a wait state instead of silently failing.
  return { retry: true, waitSec: o.poolExhausted ? 60 * (attempt + 1) : 5 * (attempt + 1),
           reason: o.poolExhausted ? "pool-exhausted-backoff" : "503-backoff" };
}
/** Preflight: refuse to start a batch that cannot fit the known budget.
 *  Unknown budget -> proceed but pace; never fabricate a quota number. */
export function batchPacing(plannedCalls: number, knownRemaining: number | null, intervalSec = 12) {
  if (knownRemaining !== null && plannedCalls > knownRemaining)
    return { start: false, reason: "planned-exceeds-known-remaining", etaSec: 0 };
  return { start: true, reason: knownRemaining === null ? "budget-unknown-paced" : "within-budget",
           etaSec: plannedCalls * intervalSec };
}

/** Largest fenced block in the user prompt = the original code the
 *  user asked about. Null when the prompt carries no code block;
 *  callers must then not fabricate an original. */
export function extractPromptOriginalCode(prompt: string): string | null {
  const blocks = blocksOf(prompt).filter((b) => b.trim().length > 0);
  if (blocks.length === 0) return null;
  return blocks.reduce((a, b) => (b.length > a.length ? b : a));
}

/** True when repairInventedCountColumn would change the answer
 *  given the prompt-evidenced columns (guard violation form). */
export function hasInventedCountColumn(answer: string, inputCode: string): boolean {
  return !!inputCode && repairInventedCountColumn(answer, inputCode) !== answer;
}

/** Broad cannot-fail: a confirmation-shaped last block (marker,
 *  fixture, or expected-value comment) with no assert can never
 *  fail, even when it calls the target (package-7: 21/37). */
export function confirmationCannotFailBroad(answer: string): boolean {
  const conf = confirmationBlock(answer);
  if (!conf) return false;
  // Only blocks that purport to verify a result (expected value /
  // print of a result); a confirmation merely showing the
  // vulnerable form is not a failed verification.
  if (!/(期待値|Expected|print\s*\()/i.test(conf)) return false;
  return confirmationIssues(answer).includes("cannot-fail-no-assert");
}

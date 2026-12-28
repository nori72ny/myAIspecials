// Claude external reinspection (6.6/10) findings, wired into the
// code-answer quality guard / repair plan (2026-12-28). Deterministic post-checks / repairs only: no generation,
// no execution of presented code, no fabricated conclusions.
//
// Findings addressed (verified against evidence package 5 answers):
//  1. Allowlist-validated ORDER BY concatenation falsely flagged dangerous
//     (N-06: guard appended "do not use as-is" to a safe fix).
//  2. Explanation/code contradiction: fix code already has
//     COALESCE(SUM(...), 0) while prose says the improved version returns
//     None/NULL and COALESCE is still needed (E-05 x6).
//  3. Confirmation code not standalone: it calls functions defined only in
//     the improvement block (NameError when run alone; E-02/E-05/N-02/N-06/
//     N-10/N-13 in package 5). Repair = prepend the improvement code.
//  4. Confirmation assert arithmetic wrong (N-21: average([0.1]*10)==1.0).
//  5. Safe code semantically changed (N-16 fetchall->fetchone already in
//     guard; N-20 error -> [] via default param + Array.isArray guard).
//  6. Missing fix code after regeneration (N-12): "no change needed" plus
//     empty equivalence section must not be delivered as-is; escalate to
//     withhold-and-disclose instead of repeating the false claim.
//  7. Explanation tasks carrying internal unexecuted-disclosure wording
//     (N-22/N-23/E-04 tail).

export interface CodeBlock {
  lang: string;
  code: string;
  start: number;
  end: number;
}

export function extractCodeBlocks(text: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const re = /```([A-Za-z0-9_-]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    blocks.push({ lang: m[1], code: m[2], start: m.index, end: m.index + m[0].length });
  }
  return blocks;
}

function proseOnly(text: string): string {
  return text.replace(/```[A-Za-z0-9_-]*\n[\s\S]*?```/g, " ");
}

// ---------------------------------------------------------------------------
// 1. Allowlist-validated identifier concatenation (ORDER BY column etc.)
// ---------------------------------------------------------------------------

/**
 * True when every interpolated identifier in SQL construction is provably
 * constrained to a constant allowlist before use:
 *   allowed = {'id', 'name'}
 *   if sort_col not in allowed: raise ValueError(...)
 *   q = f'... ORDER BY {sort_col}'
 * or a constant-map lookup: col = ALLOWED[sort_col] / ALLOWED.get(sort_col)
 * with a None check, interpolating only the mapped value.
 * Any other interpolation (e.g. WHERE name = '{name}') returns false.
 */
export function isAllowlistValidatedIdentifierConcat(code: string): boolean {
  // Collect interpolated variables in SQL-looking f-strings / concatenations.
  const interpolated = new Set<string>();
  const sqlStringRe = /(?:f["'][^"']*(?:SELECT|INSERT|UPDATE|DELETE|ORDER\s+BY|WHERE|FROM)[^"']*["']|["'][^"']*(?:SELECT|INSERT|UPDATE|DELETE|ORDER\s+BY|WHERE|FROM)[^"']*["']\s*\+)/gi;
  let sm: RegExpExecArray | null;
  let sawSqlConcat = false;
  while ((sm = sqlStringRe.exec(code)) !== null) {
    sawSqlConcat = true;
    for (const vm of sm[0].matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      interpolated.add(vm[1]);
    }
    // "... ORDER BY " + sort_col  form
    const tail = code.slice(sm.index + sm[0].length, sm.index + sm[0].length + 40);
    const plusVar = tail.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (sm[0].trimEnd().endsWith("+") && plusVar) interpolated.add(plusVar[1]);
  }
  if (!sawSqlConcat || interpolated.size === 0) return false;

  for (const v of interpolated) {
    // Pattern A: membership check against a constant collection, rejecting
    // before use:  if v not in {...} / ALLOWED: raise/return
    const membership = new RegExp(
      `if\\s+${v}\\s+not\\s+in\\s+(?:\\{[^}]*\\}|\\[[^\\]]*\\]|\\([^)]*\\)|[A-Za-z_][A-Za-z0-9_]*)\\s*:[\\s\\S]{0,120}?(?:raise|return)`,
    );
    // Pattern B: constant-map lookup assigned back / to the interpolated var
    const mapLookup = new RegExp(
      `\\b${v}\\s*=\\s*[A-Z_][A-Z0-9_]*\\s*(?:\\[\\s*[A-Za-z_][A-Za-z0-9_]*\\s*\\]|\\.get\\s*\\()`,
    );
    if (!membership.test(code) && !mapLookup.test(code)) return false;
    // The validated variable must only appear in identifier position
    // (ORDER BY / GROUP BY / table or column slot), never inside quotes
    // as a value:  WHERE name = '{v}'  is never allowlist-safe here.
    const quotedValue = new RegExp(`['"]\\s*\\{${v}\\}\\s*['"]|=\\s*['"]?\\{${v}\\}`);
    if (quotedValue.test(code)) return false;
  }
  return true;
}

/** Dangerous SQL string construction, excluding allowlist-validated forms. */
export function hasDangerousSqlConcat(code: string): boolean {
  const looksLikeSqlConcat =
    /f["'][^\n]*(?:SELECT|INSERT|UPDATE|DELETE)[^\n]*\{[A-Za-z_]/i.test(code) ||
    /["'][^"'\n]*(?:SELECT|INSERT|UPDATE|DELETE)[^"'\n]*["']\s*\+/i.test(code) ||
    /["'][^"'\n]*(?:SELECT|INSERT|UPDATE|DELETE)[^"'\n]*%[sd][^"'\n]*["']\s*%/i.test(code);
  if (!looksLikeSqlConcat) return false;
  return !isAllowlistValidatedIdentifierConcat(code);
}

// ---------------------------------------------------------------------------
// 2. COALESCE explanation/code contradiction
// ---------------------------------------------------------------------------

export function detectCoalesceExplanationContradiction(answer: string): boolean {
  const code = extractCodeBlocks(answer).map((b) => b.code).join("\n");
  if (!/COALESCE\s*\(\s*SUM\s*\(/i.test(code)) return false;
  const prose = proseOnly(answer);
  // Final-result claims only: "SUM may be NULL, so COALESCE guarantees 0"
  // is a correct explanation and must not fire.
  return (
    /改善(?:案|コード|版)?(?:\(COALESCEなし\))?は\s*`?\([A-Za-z_][A-Za-z0-9_]*,\s*(?:None|NULL)\)/.test(prose) ||
    /改善(?:案|版)は\s*(?:None|NULL)/.test(prose) ||
    /COALESCE[^。\n]{0,60}(?:必要があります|修正が必要)/.test(prose)
  );
}

export function repairCoalesceExplanation(answer: string): string {
  if (!detectCoalesceExplanationContradiction(answer)) return answer;
  let out = answer;
  // Whole contradictory sentence pair in prose (not inside code fences:
  // these patterns contain Japanese prose, so code is untouched).
  out = out.replace(
    /改善(?:コード|案)では[^。]*NULL`?\s*になります。[^。]*COALESCE[^。]*必要があります。/g,
    "改善コードではCOALESCE(SUM(...), 0)により、アイテムがない注文でも0を返し、元のsum()の結果と一致します。",
  );
  out = out.replace(
    /改善\(COALESCEなし\)は\s*`?\(id,\s*(?:None|NULL)\)`?/g,
    "改善(COALESCE適用済み)は `(id, 0)`",
  );
  out = out.replace(
    /改善コードの[^。]*COALESCE[^。]*必要があります。/g,
    "改善コードはCOALESCE(SUM(...), 0)により、対象がない場合でも0を返し、元のsum()の結果と一致します。",
  );
  out = out.replace(
    /(改善(?:案|版)は\s*`?\([A-Za-z_][A-Za-z0-9_]*,\s*)(?:None|NULL)(\)`?)\s*※COALESCEが必要。?/g,
    "$10$2 ※COALESCE適用済み。",
  );
  out = out.replace(
    /改善案はNULL（COALESCEで0に修正が必要）/g,
    "改善案は0（COALESCE適用済み）",
  );
  out = out.replace(
    /(改善(?:案|コード)?(?:\(COALESCEなし\))?は\s*\(id,\s*)(?:None|NULL)(\))/g,
    "$10$2",
  );
  out = out.replace(
    /(改善(?:案|コード)?は\s*)(?:None|NULL)(?=[、。\s])/g,
    "$10",
  );
  return out;
}

// ---------------------------------------------------------------------------
// 3. Confirmation code standalone check + repair
// ---------------------------------------------------------------------------

function definedNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const m of code.matchAll(/^\s*(?:def|function|const|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
    names.add(m[1]);
  }
  for (const m of code.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:lambda|\()/gm)) {
    names.add(m[1]);
  }
  return names;
}

function calledNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const m of code.matchAll(/(?<![.\w])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    names.add(m[1]);
  }
  return names;
}

const BUILTINS = new Set([
  "print", "len", "sum", "range", "list", "dict", "set", "tuple", "str",
  "int", "float", "bool", "abs", "min", "max", "sorted", "isinstance",
  "ValueError", "TypeError", "Exception", "assert", "console", "require",
]);

export interface StandaloneCheck {
  standalone: boolean;
  missingNames: string[];
  confirmationBlockIndex: number;
}

/**
 * The confirmation block is the last code block after a 確認用 marker.
 * It is not standalone when it calls a function defined only in an earlier
 * (improvement) block.
 */
export function checkConfirmationStandalone(answer: string): StandaloneCheck {
  const blocks = extractCodeBlocks(answer);
  if (blocks.length < 2) return { standalone: true, missingNames: [], confirmationBlockIndex: -1 };
  const markerAt = answer.search(/確認用/);
  let confIdx = blocks.length - 1;
  if (markerAt >= 0) {
    const after = blocks.findIndex((b) => b.start > markerAt);
    if (after >= 0) confIdx = after;
  }
  const conf = blocks[confIdx];
  const earlierDefined = new Set<string>();
  for (let i = 0; i < confIdx; i++) {
    for (const n of definedNames(blocks[i].code)) earlierDefined.add(n);
  }
  const confDefined = definedNames(conf.code);
  const missing = [...calledNames(conf.code)].filter(
    (n) => earlierDefined.has(n) && !confDefined.has(n) && !BUILTINS.has(n),
  );
  return { standalone: missing.length === 0, missingNames: missing, confirmationBlockIndex: confIdx };
}

/** Prepend the improvement code into the confirmation block when needed. */
export function repairConfirmationStandalone(answer: string): string {
  const check = checkConfirmationStandalone(answer);
  if (check.standalone) return answer;
  const blocks = extractCodeBlocks(answer);
  const conf = blocks[check.confirmationBlockIndex];
  // Improvement block = first earlier block defining a missing name.
  const improvement = blocks
    .slice(0, check.confirmationBlockIndex)
    .find((b) => check.missingNames.some((n) => definedNames(b.code).has(n)));
  if (!improvement) return answer;
  const repairedBlock =
    "```" + conf.lang + "\n" + improvement.code.trimEnd() + "\n\n" + conf.code + "```";
  return answer.slice(0, conf.start) + repairedBlock + answer.slice(conf.end);
}

// ---------------------------------------------------------------------------
// 4. Confirmation assert arithmetic (mean-like functions)
// ---------------------------------------------------------------------------

/**
 * Detects assert FUNC([numbers]) == value where FUNC is defined in the same
 * block as a mean (sum/fsum divided by len) and value is not the mean.
 * Returns the offending assert lines. Deliberately narrow: unknown shapes
 * are not judged.
 */
export function detectMeanAssertMismatch(code: string): string[] {
  const bad: string[] = [];
  const meanFuncs = new Set<string>();
  for (const m of code.matchAll(/def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*:([\s\S]*?)(?=\ndef\s|\nassert\s|$)/g)) {
    if (/(?:sum|fsum)\s*\([^)]*\)\s*\/\s*len\s*\(/.test(m[2])) meanFuncs.add(m[1]);
  }
  if (meanFuncs.size === 0) return bad;
  for (const m of code.matchAll(/assert\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\[([^\]]*)\]\s*(?:\*\s*(\d+))?\s*\)\s*==\s*(-?[\d.]+)/g)) {
    if (!meanFuncs.has(m[1])) continue;
    const nums = m[2].split(",").map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n));
    if (nums.length === 0) continue;
    const repeat = m[3] ? Number(m[3]) : 1;
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    void repeat; // repeating a list does not change its mean
    if (Math.abs(mean - Number(m[4])) > 1e-9) bad.push(m[0]);
  }
  return bad;
}

// ---------------------------------------------------------------------------
// 5. Safe-code semantic change
// ---------------------------------------------------------------------------

export function detectSafeCodeSemanticChange(original: string, improved: string): string[] {
  const reasons: string[] = [];
  if (/\bfetchall\s*\(/.test(original) && /\bfetchone\s*\(/.test(improved) && !/\bfetchall\s*\(/.test(improved)) {
    reasons.push("fetchall->fetchone cardinality change");
  }
  if (/\bfetchone\s*\(/.test(original) && /\bfetchall\s*\(/.test(improved) && !/\bfetchone\s*\(/.test(improved)) {
    reasons.push("fetchone->fetchall cardinality change");
  }
  // Error -> empty/default: new default parameter or type guard returning
  // an empty value where the original raised.
  if (!/=\s*\[\]/.test(original) && /\(\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*\[\]/.test(improved)) {
    reasons.push("new default [] changes missing-argument behavior");
  }
  if (/Array\.isArray\([^)]*\)\s*\)?\s*return\s*\[\]/.test(improved) && !/Array\.isArray/.test(original)) {
    reasons.push("non-array input now returns [] instead of raising");
  }
  if (/except[^:]*:\s*\n\s*return\s+(?:0|\[\]|None)\b/.test(improved) && !/except/.test(original)) {
    reasons.push("exception swallowed into empty/zero return");
  }
  if (/catch\s*(?:\([^)]*\))?\s*\{\s*return\s+(?:0|\[\]|null)/.test(improved) && !/catch/.test(original)) {
    reasons.push("exception swallowed into empty/zero return");
  }
  return reasons;
}

// ---------------------------------------------------------------------------
// 6. Missing fix code escalation
// ---------------------------------------------------------------------------

export type MissingFixAction = "none" | "regenerate-once" | "withhold-and-disclose";

export function planMissingFixEscalation(
  answer: string,
  regenerationAttempts: number,
): { action: MissingFixAction; replacementText?: string } {
  const prose = proseOnly(answer);
  const claimsProblem = /(脆弱性|問題点|主な指摘|N\+1|インジェクション)/.test(prose);
  const saysNoChange = /(コードの変更は不要|変更は不要|変更の必要はありません)/.test(prose);
  const hasFixBlock = extractCodeBlocks(answer).length > 0;
  if (!claimsProblem || hasFixBlock || !saysNoChange) return { action: "none" };
  if (regenerationAttempts < 1) return { action: "regenerate-once" };
  // Regeneration already failed: do not deliver the false "no change
  // needed" claim or the empty equivalence section.
  const replacementText = answer
    .replace(/コードの変更は不要です。?/g, "修正コードを生成できませんでした（再生成でも提示できませんでした）。")
    .replace(/変更は不要です。?/g, "修正コードを生成できませんでした。")
    .replace(/(##\s*結果の同等性と境界条件)\s*\n\s*(?=##|$)/g, "$1\n修正コード未提示のため同等性は未確認です。\n");
  return { action: "withhold-and-disclose", replacementText };
}

// ---------------------------------------------------------------------------
// 7. Explanation-task disclosure wording
// ---------------------------------------------------------------------------

export function stripExplanationUnexecutedDisclosure(answer: string, taskKind: string): string {
  if (taskKind !== "explain") return answer;
  return answer.replace(/\n*このコードは実行して確認していません。?\s*$/g, "\n");
}

// ---------------------------------------------------------------------------
// Aggregate audit
// ---------------------------------------------------------------------------

export interface Claude66Violation {
  code: string;
  detail: string;
}

export function auditClaude66Answer(
  answer: string,
  opts: { originalCode?: string; taskKind?: string; regenerationAttempts?: number } = {},
): Claude66Violation[] {
  const violations: Claude66Violation[] = [];
  const blocks = extractCodeBlocks(answer);
  const allCode = blocks.map((b) => b.code).join("\n");
  if (hasDangerousSqlConcat(allCode)) {
    violations.push({ code: "dangerous-sql-concat", detail: "SQL string construction without allowlist validation" });
  }
  if (detectCoalesceExplanationContradiction(answer)) {
    violations.push({ code: "coalesce-explanation-contradiction", detail: "code has COALESCE but prose says improved returns None/NULL" });
  }
  const standalone = checkConfirmationStandalone(answer);
  if (!standalone.standalone) {
    violations.push({ code: "confirmation-not-standalone", detail: `missing definitions: ${standalone.missingNames.join(", ")}` });
  }
  for (const line of detectMeanAssertMismatch(allCode)) {
    violations.push({ code: "confirmation-assert-arithmetic", detail: line });
  }
  if (opts.originalCode && blocks.length > 0) {
    for (const reason of detectSafeCodeSemanticChange(opts.originalCode, blocks[0].code)) {
      violations.push({ code: "safe-code-semantic-change", detail: reason });
    }
  }
  const missing = planMissingFixEscalation(answer, opts.regenerationAttempts ?? 0);
  if (missing.action !== "none") {
    violations.push({ code: "missing-fix-code", detail: missing.action });
  }
  return violations;
}

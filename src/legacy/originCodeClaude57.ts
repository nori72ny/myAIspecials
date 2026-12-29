// Claude external reinspection package 7 (5.7/10) findings, wired
// into the code-answer quality guard / repair plan (2026-12-28),
// then corrected after the PR #1969 pre-publish external inspection
// (4.3/10, NO-GO) and the F1-F8 offline audit of that PR.
// Deterministic detection/repair only: no generation, no execution
// of presented code, no fabricated content.
//
// Corrections from the PR #1969 inspection (all proven by executing
// the previous functions on synthetic inputs):
//  C1 print repair created always-passing asserts for multi-arg
//     print("total:", f()) -> repair only a single expression.
//  C2 a safe phrase anywhere ("this part is fine") replaced a real
//     bug fix with the buggy original -> safe verdict must be in
//     the conclusion section, and any stated defect blocks it.
//  C3 correct security fixes were labelled unsafe for the same
//     reason as C2 -> same conclusion/defect gate.
//  C4 valid COUNT(c.id) was rewritten (schema comment / evidenced
//     column missed; COUNT(p.published_at) semantics changed) ->
//     evidenced set is alias-aware and only an invented COUNT
//     alias.id is repaired to the JOIN key; other invented COUNT
//     columns are flagged, never rewritten.
//  C5 false-prose repairs were fitted to fixture literals and one
//     deleted a bullet unconditionally -> only generic patterns.
//  C6 retryDecision/batchPacing had no production caller while the
//     PR described them as a change -> removed; availability (M8,
//     10/47 HTTP 503 pool-exhausted) stays an open structural item.
//  F1-F8: evidenced columns, first code block (not largest),
//     empty-conclusion fallback, negated safe phrase, migration
//     code in the fix block, scalar/tuple/dict expected values,
//     arrow-function targets, subquery ORDER BY.
// Second offline audit of this PR (2026-12-29, G1-G9, all proven
// by executing the previous functions): bare `id` in a clause no
// longer evidences another alias's id; negated defect phrases do
// not block a safe verdict; literal print is not assert-repaired;
// import/function-expression/lambda definitions count in the
// confirmation block; lowercase SQL is extracted; tuple/Exception
// except and double-quoted typeof are semantic changes; a COUNT
// rewrite requires an evidenced JOIN key; ORDER BY inside a
// subquery after GROUP BY does not suppress the caveat; negated
// migration prose ("cannot migrate") is not migration guidance.
// Third pre-publish external inspection (2026-12-29, 3.3/10,
// public release not allowed): vocabulary-gated automatic rewrites
// still deleted correct security fixes (B1), print repair created
// always-passing asserts / syntax errors (B2), COUNT rewrite used
// unevidenced columns on multi-line DDL (H2), and prose repair
// deleted correct text (H3). Those rewrites are now DISABLED:
// detection + specific disclosure only, never silent rewriting of
// the presented fix. extractPromptOriginalCode returns null when
// several code blocks compete (H1) and accepts tsx/jsx.

const FENCED = /```([^\n`]*)\n([\s\S]*?)```/g;
export interface CodeBlock { lang: string; body: string }
export const codeBlocksOf = (t: string): CodeBlock[] =>
  [...t.matchAll(FENCED)].map((m) => ({ lang: m[1].trim().toLowerCase(), body: m[2] }));
export const blocksOf = (t: string): string[] => codeBlocksOf(t).map((b) => b.body);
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

// C2/C3/F4: explicit whole-code safe verdict in the conclusion
// section only; negated forms and any stated defect block it.
const SAFE = /(安全であり|重大な問題はありません|論理的に正しく|機能的に正しく|問題はありません|文法的に正しく)(?!とは言え|とはいえ|わけでは|とは限)/;
const SAFE_PHRASES = /(安全であり|重大な問題はありません|論理的に正しく|機能的に正しく|問題はありません|文法的に正しく)(とは言えません|とはいえません|わけではありません|とは限りません)?/g;
const DEFECT = /(脆弱性|欠陥|バグ|不具合|問題があります|問題がある|安全ではありません|危険な|クラッシュ|例外が発生)/;
const NEGATED_DEFECT = /(脆弱性|欠陥|バグ|不具合|危険な箇所|問題)(は|が)?(ありません|見当たりません|ない|なし)/g;
export function conclusionSection(answer: string): string {
  const m = answer.match(/^#{1,4}\s*(結論|Conclusion)[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|(?![\s\S]))/m);
  if (m) return m[2];
  // No heading: only the first prose paragraph can carry the verdict.
  return proseOf(answer).trim().split(/\n\s*\n/)[0] ?? "";
}
export function hasSafeConclusion(answer: string): boolean {
  if (!SAFE.test(conclusionSection(answer))) return false;
  // A defect stated anywhere (outside the safe phrases themselves)
  // means this is a mixed answer: never replace its fix.
  return !DEFECT.test(proseOf(answer).replace(SAFE_PHRASES, " ").replace(NEGATED_DEFECT, " "));
}
export function detectSemanticChange(answer: string, originalCode = ""): string[] {
  const fix = improvementBlock(answer);
  const prose = proseOf(answer);
  const kinds: string[] = [];
  if (!hasSafeConclusion(answer)) return kinds;
  if (/fetchone\s*\(/.test(fix) && (/fetchall/.test(prose) || /fetchall\s*\(/.test(originalCode))) kinds.push("return-cardinality");
  if (/except[ \t]+(?:\([^()\n]{0,80}\)|TypeError|ValueError|Exception)[ \t]*:[ \t]*\n[ \t]{0,16}return[ \t]+(0|\[\]|None)/.test(fix)) kinds.push("error-swallowed");
  if (/Array\.isArray\([^()\n]{0,80}\)[ \t]*\)[ \t]*\{[ \t]*\n?[ \t]{0,16}throw/.test(fix)) kinds.push("type-guard-throw");
  if (/typeof\s+\w+\s*!==\s*(?:'number'|"number")/.test(fix)) kinds.push("element-type-guard");
  return kinds;
}
/** DISABLED (external 3.3/10 B1): replacing a fix with the
 *  original deleted correct security fixes whenever the safe-
 *  verdict vocabulary missed a defect phrasing. Kept as a no-op
 *  so no caller can re-enable silent replacement; the guard
 *  discloses safe-conclusion-semantic-change instead. */
export function replaceWithOriginal(answer: string, _originalCode: string): string {
  return answer;
}

// F8: ORDER BY only counts at the outer level (after GROUP BY).
export const ORDER_CAVEAT =
  "なお、ORDER BYがないため結果の行順は保証されません。同等性は順序を除いた集合として比較してください。";
export function needsOrderCaveat(answer: string): boolean {
  const fix = improvementBlock(answer);
  const groupAt = fix.search(/GROUP\s+BY/i);
  if (groupAt < 0) return false;
  // Only an ORDER BY at paren depth 0 (outer query) guarantees order.
  let depth = 0;
  const rest = fix.slice(groupAt);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "(") depth++;
    else if (rest[i] === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && /^ORDER\s+BY/i.test(rest.slice(i, i + 12))) return false;
  }
  if (/行順は保証されません/.test(answer)) return false;
  return /(同等性|同一|同じ|整合性|等価)/.test(proseOf(answer));
}
export const appendOrderCaveat = (a: string) =>
  needsOrderCaveat(a) ? a.replace(/\n?$/, "\n\n") + ORDER_CAVEAT + "\n" : a;

// F7 + assert-in-comment: confirmation that cannot fail / broken.
const DEFINED = /(?:def|function)[ \t]{1,4}(\w{1,64})[ \t]{0,4}\(|(?:const|let|var)[ \t]{1,4}(\w{1,64})[ \t]{0,4}=[ \t]{0,4}(?:async[ \t]{1,4})?(?:\([^)]{0,200}\)|\w{1,64})[ \t]{0,4}=>/g;
const definedNames = (code: string): string[] => {
  const names = [...code.matchAll(DEFINED)].map((m) => m[1] ?? m[2]);
  for (const m of code.matchAll(/(?:const|let|var)[ \t]{1,4}(\w{1,64})[ \t]{0,4}=[ \t]{0,4}(?:async[ \t]{1,4})?function\b/g))
    names.push(m[1]);
  for (const m of code.matchAll(/^[ \t]{0,32}(\w{1,64})[ \t]{0,4}=[ \t]{0,4}lambda\b/gm))
    names.push(m[1]);
  for (const m of code.matchAll(/from[ \t]{1,32}[\w.]{1,128}[ \t]{1,32}import[ \t]{1,32}([^\n]{1,500})/g))
    for (const part of m[1].replace(/[()]/g, " ").split(","))
      names.push(part.trim().split(/[ \t]{1,32}as[ \t]{1,32}/).pop()?.trim() ?? "");
  for (const m of code.matchAll(/^[ \t]{0,32}import[ \t]{1,32}([\w.]{1,128})(?:[ \t]{1,32}as[ \t]{1,32}(\w{1,64}))?/gm))
    names.push(m[2] ?? m[1].split(".")[0]);
  for (const m of code.matchAll(/import[ \t]{1,32}(?:\{([^}]{1,500})\}|(\w{1,64}))[ \t]{1,32}from\b/g)) {
    if (m[2]) names.push(m[2]);
    else for (const part of m[1].split(","))
      names.push(part.trim().split(/[ \t]{1,32}as[ \t]{1,32}/).pop()?.trim() ?? "");
  }
  return names.filter(Boolean);
};
const stripComments = (code: string) =>
  code.replace(/#[^\n]*/g, " ").replace(/\/\/[^\n]*/g, " ");
export function confirmationIssues(answer: string): string[] {
  const conf = confirmationBlock(answer);
  if (!conf) return [];
  const issues: string[] = [];
  if (!/\bassert\b|assertEqual|assertRaises|assertAlmostEqual|console\.assert|throw new Error|expect\s*\([^\n]{0,200}\)\s*\.\s*(toBe|toEqual|toThrow|toBeCloseTo)|pytest\.raises|XCTAssert/.test(stripComments(conf)))
    issues.push("cannot-fail-no-assert");
  if (/;\s*def\s+\w+\s*\(/.test(conf)) issues.push("syntax-semicolon-def");
  const definedConf = new Set(definedNames(conf));
  const confTokens = new Set(conf.split(/[^A-Za-z0-9_$]+/).filter(Boolean));
  for (const name of definedNames(improvementBlock(answer))) {
    if (!definedConf.has(name) && confTokens.has(name))
      issues.push(`undefined-target:${name}`);
  }
  return issues;
}

export function repairPrintOnlyConfirmation(answer: string): string {
  // DISABLED (external 3.3/10 B2): print(f(1) or 0) became an
  // always-passing assert, chained comparisons failed correct
  // code, and multiple prints became a SyntaxError. The guard
  // discloses confirmation-cannot-fail instead of rewriting.
  return answer;
}

// C4/F1: evidenced columns are alias-aware (p.id does not evidence
// c.id); bare names come from SELECT/WHERE/ON/GROUP BY/HAVING
// clauses and schema-style column lists such as comments(id, ...).
export function evidencedColumns(inputCode: string): Set<string> {
  const out = new Set<string>();
  for (const m of inputCode.matchAll(/\b(\w+)\.(\w+)\b/g))
    out.add(`${m[1].toLowerCase()}.${m[2].toLowerCase()}`);
  for (const m of inputCode.matchAll(/\b(?:SELECT|WHERE|ON|GROUP\s+BY|HAVING)\b([^;()]*)/gi))
    for (const w of m[1].matchAll(/(?<![\w.])([A-Za-z_]\w*)(?![\w.])/g))
      out.add(`bare:${w[1].toLowerCase()}`);
  // Multi-line CREATE TABLE: every column definition line inside
  // the parentheses evidences that column name (external H2:
  // a multi-line DDL id was judged invented).
  for (const m of inputCode.matchAll(/CREATE[ \t]{1,8}TABLE[ \t]{1,8}(?:IF[ \t]{1,8}NOT[ \t]{1,8}EXISTS[ \t]{1,8})?\w{1,64}[ \t]{0,8}\(([\s\S]{0,4000}?)\)[ \t]{0,8};/gi))
    for (const line of m[1].split("\n")) {
      const cm = line.trim().match(/^"?([A-Za-z_]\w*)"?\s+(?:INTEGER|INT|TEXT|VARCHAR|REAL|BLOB|NUMERIC|BOOLEAN|DATETIME|TIMESTAMP|SERIAL|BIGINT|SMALLINT|FLOAT|DOUBLE|CHAR|DATE|TIME)\b/i);
      if (cm) out.add(`schema:${cm[1].toLowerCase()}`);
    }
  // Schema-style column lists only in comments / CREATE TABLE, so a
  // plain function call f(a, b) never evidences columns a and b.
  for (const line of inputCode.split("\n")) {
    if (!/^\s*(--|#|\/\/)/.test(line) && !/CREATE\s+TABLE/i.test(line)) continue;
    for (const m of line.matchAll(/\b\w+[ \t]*\(([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)+)\)/g))
      for (const w of m[1].split(",")) out.add(`schema:${w.trim().toLowerCase()}`);
  }
  return out;
}
const isEvidenced = (evidenced: Set<string>, alias: string, col: string) => {
  const c = col.toLowerCase();
  // Bare clause names evidence distinctive columns, never a bare
  // `id`: SELECT id FROM departments does not prove comments.id.
  return evidenced.has(`${alias.toLowerCase()}.${c}`) ||
    evidenced.has(`schema:${c}`) ||
    (c !== "id" && evidenced.has(`bare:${c}`));
};
/** DISABLED (external 3.3/10 H2): COUNT rewriting used columns
 *  the input did not evidence (multi-line CREATE TABLE id was
 *  judged invented and rewritten). Detection only:
 *  hasInventedCountColumn flags it for disclosure. */
export function repairInventedCountColumn(answer: string, _inputCode: string): string {
  return answer;
}
/** True when any COUNT(alias.col) column is absent from the input
 *  evidence (guard violation form; repair may or may not apply). */
export function hasInventedCountColumn(answer: string, inputCode: string): boolean {
  if (!inputCode) return false;
  const evidenced = evidencedColumns(inputCode);
  return [...answer.matchAll(/COUNT\(\s*(\w+)\.(\w+)\s*\)/gi)]
    .some((m) => !isEvidenced(evidenced, m[1], m[2]));
}

// F5: migration present if prose names it (not negated) OR the
// improvement code itself rehashes and UPDATEs the stored hash.
// An INSERT/save of a new row is not migration (package-7 M1).
export function passwordMissingMigration(answer: string): boolean {
  const fix = improvementBlock(answer);
  if (!/(argon2|bcrypt|scrypt)/i.test(fix)) return false;
  const prose = proseOf(answer)
    .replace(/(既存(ハッシュ|ユーザー)[^。\n]{0,20})?(移行|再ハッシュ)(は|を)?(不要|できません|しない|行いません|行わない|必要ありません|考慮していません)/g, " ")
    .replace(/既存(ユーザー|ハッシュ)への影響はありません/g, " ")
    .replace(/\b(no|not|cannot|can't|never)\b[^.\n]{0,40}\b(migrat\w*|rehash\w*)\b[^.\n]*/gi, " ")
    .replace(/\b(migrat\w*|rehash\w*)\b[^.\n]{0,30}\b(not needed|not required|unnecessary|is not|are not)\b[^.\n]*/gi, " ");
  if (/(移行|再ハッシュ|rehash|ログイン成功時|既存.*(ハッシュ|ユーザー)|旧形式|migrat\w*|existing (hash|user|password))/i.test(prose)) return false;
  const rehashInCode = /(hashpw|argon2\.hash|scrypt\()/.test(fix) &&
    /(UPDATE\s+\w+\s+SET|\.hash\s*=)/i.test(fix);
  return !rehashInCode;
}

// DISABLED (external 3.3/10 H3): deleting "or (3, None)" prose
// without seeing the code removed correct explanations. The
// contradiction is disclosed, never silently edited away.
export function repairFalseProse(answer: string): string {
  return answer;
}

// F2: first code-language block with code-like content; example /
// traceback / text blocks never win over it. Null when none, so
// callers never fabricate an original.
const CODE_LANGS = new Set(["python", "py", "javascript", "js", "typescript", "ts", "tsx", "jsx", "mjs", "cjs", "sql", "java", "go", "rust", "c", "cpp", "csharp", "php", "ruby", "rb", ""]);
const CODE_HINT = /(def |function |=>|class |import |const |let |var |return |^[ \t]{0,32}\w{1,64}[ \t]{0,8}=)/m;
const SQL_HINT = /\b(select\s{1,32}[\w*.,\s]{1,500}?\s{1,32}from\s|insert\s{1,32}into\s|update\s{1,32}\w{1,64}\s{1,32}set\s|delete\s{1,32}from\s)/i;
export function extractPromptOriginalCode(prompt: string): string | null {
  const code = codeBlocksOf(prompt).filter(
    (b) => b.body.trim().length > 0 && CODE_LANGS.has(b.lang) &&
      (CODE_HINT.test(b.body) || SQL_HINT.test(b.body)),
  );
  // Several competing code blocks: the first may be a reference
  // example, not the original (external H1). Ambiguous -> null,
  // so no caller treats an example as the user's original code.
  return code.length === 1 ? code[0].body : null;
}

/** Broad cannot-fail: a confirmation-shaped last block (expected
 *  value / print of a result) with no assert can never fail. */
export function confirmationCannotFailBroad(answer: string): boolean {
  const conf = confirmationBlock(answer);
  if (!conf) return false;
  if (!/(期待値|Expected|print\s*\()/i.test(conf)) return false;
  return confirmationIssues(answer).includes("cannot-fail-no-assert");
}

/**
 * Single-batch findings-JSON contract for review/security on the
 * Cloudflare route (2026-12-26, E-05 method shift).
 *
 * Measured failure shapes this replaces: at the 4,096 cap reasoning
 * generation ran past the 90s route timeout (HTTP 504, no body); at
 * the 2,048 cap the completion was fully consumed before any body
 * text appeared (HTTP 502, finishReason=length, content-empty,
 * prompt 1,633 tokens). Moving the cap only swaps the failure type,
 * so the cap stays 2,048 and the shape of the work changes instead:
 * the model no longer plans and writes a five-section prose answer
 * under a dense rulebook. It emits one small JSON object (at most
 * five findings, every field length-capped), and the five-section
 * answer is rendered deterministically here — no second LLM call,
 * no synthesis pass that could re-expand. This is the single-batch
 * application of the split-review design (findings JSON, max five
 * per call, deterministic rendering as the default form); splitting
 * itself cannot help a one-function request such as E-05.
 *
 * Contract violations are never silently repaired into prose.
 * Deterministic partial adoption (2026-12-26): measured E-05 returned
 * stop/575 tokens yet was labelled content-empty, because any single
 * contract violation (one over-cap field, a sixth finding, a bad
 * severity, a malformed selfReport) rejected the whole payload and
 * the diagnostic could not tell a truly empty body from a non-empty
 * contract violation. Over-cap fields are now truncated, missing
 * optional fields default to "", findings beyond five are dropped,
 * an invalid severity becomes "medium", and an invalid selfReport
 * becomes null. Only an empty body, unreadable JSON, or an empty
 * conclusion still rejects, with a reason code (empty / not-json /
 * schema) plus the body length recorded — never the body itself.
 *
 * Residual-failure widening (2026-12-27): after that rescue the
 * 17-item remeasurement reached 14/17; the remaining three bodies
 * (1,247-1,572 chars, finishReason=stop) were schema x2 (an object
 * parsed, but no non-empty string conclusion) and not-json x1 (no
 * object parsed and the prose rescue did not apply). Bodies are
 * never stored, so the exact shapes stay UNVERIFIED; the widening
 * below is deterministic and content-preserving only: alternate
 * conclusion/findings keys, one wrapper level, a conclusion derived
 * from the first finding's own title, single-finding objects,
 * longest-candidate-first scanning, Python-literal / unquoted-key /
 * single-quoted-string repairs, and bullet-structured prose. A
 * fixed-enum rejectDetail now records which sub-shape rejected, so
 * the next failure is attributable without storing the body.
 *
 * E-02 residual widening (2026-12-27, second round): the next
 * 17-item run stayed 14/17 with all three failures on E-02
 * (1,298-1,520 chars, stop): broken-json x2 (body starts with "{"
 * yet no object parsed) and conclusion-missing x1. Bodies are
 * still never stored (UNVERIFIED shapes). Deterministic,
 * content-preserving additions only: comment stripping and
 * invalid-escape normalisation in repairJson, truncation
 * completion (close an unterminated string/bracket stack, drop a
 * trailing comma, null after a trailing colon) as an extra
 * candidate, a top-level array of findings, wider
 * conclusion/findings/title key sets, findings as a record map
 * or as plain strings, and a conclusion derived from the first
 * finding's mechanism when it has no title. A placeholder
 * conclusion is never inserted: that would fabricate a pass.
 *
 * Last-failure widening (2026-12-27, third round): that round
 * moved the run 14/17 -> 16/17; the one remaining body
 * (E-02-k5, 1,570 chars, stop) still parsed as no object at all
 * (broken-json), so its shape escapes every repair above. The
 * body is not stored (UNVERIFIED), so a probe of candidate
 * shapes against the round-2 parser fixed the uncovered set:
 * unescaped double quotes inside a string (code/SQL samples),
 * smart/fullwidth punctuation, missing commas/colons, "=" and
 * ";" separators, NaN/undefined literals, malformed \u escapes,
 * raw control characters, Japanese unquoted keys, unquoted
 * values, backtick and multi-line single-quoted strings, "#"
 * comments, mismatched closing brackets, and "..." placeholders.
 * repairJsonLoose below is a token-level pass covering exactly
 * that set, tried only after every earlier attempt failed, so
 * bodies that already parse are never reinterpreted. It only
 * normalises punctuation/quoting; content text is preserved and
 * no conclusion is invented.
 */

export const ORIGIN_REVIEW_FINDINGS_JSON_MARKER =
  "ORIGIN-REVIEW-FINDINGS-JSON-V1";

export const ORIGIN_REVIEW_FINDINGS_MAX = 5;

const FIELD_CAPS = {
  conclusion: 320,
  location: 120,
  title: 160,
  mechanism: 480,
  fix: 480,
  improvedCode: 4_000,
  equivalence: 800,
  boundary: 800,
  verificationCheck: 2_400,
} as const;

const SEVERITIES = ["critical", "high", "medium", "low"] as const;
/** Severity synonyms incl. Japanese labels: an unmapped label used to
 * downgrade silently to medium, erasing the stated severity. */
const SEVERITY_SYNONYMS: Record<string, (typeof SEVERITIES)[number]> = {
  critical: "critical", blocker: "critical", urgent: "critical",
  "重大": "critical", "致命的": "critical", "緊急": "critical",
  "最高": "critical", "最重要": "critical",
  high: "high", major: "high", "高": "high", "重要": "high",
  medium: "medium", moderate: "medium", normal: "medium", "中": "medium",
  low: "low", minor: "low", info: "low", "低": "low", "軽微": "low",
};
/** Alternate severity keys (2027-01-02 major re-fix: severity拾う).
 * A stated severity under 重要度/priority/level etc. used to be
 * dropped and silently downgraded to medium. */
const SEVERITY_KEYS = [
  "severity", "重要度", "深刻度", "重大度", "priority", "優先度",
  "level", "レベル", "criticality", "risk", "リスク", "rank",
] as const;

function severityFromValue(
  value: unknown,
): (typeof SEVERITIES)[number] | undefined {
  if (typeof value === "number" && Number.isInteger(value)) {
    // 5-scale only (5=critical … 1=low); other numbers state nothing.
    return value === 5 ? "critical" : value === 4 ? "high"
      : value === 3 ? "medium" : value === 2 || value === 1 ? "low"
      : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  if (!text) return undefined;
  const exact = SEVERITY_SYNONYMS[text];
  if (exact) return exact;
  const priority = /^p([0-3])$/.exec(text);
  if (priority) {
    return (["critical", "high", "medium", "low"] as const)[Number(priority[1])];
  }
  if (/^[1-5]$/.test(text)) return severityFromValue(Number(text));
  // Embedded label ("high（重大）", "severity: high", "重要度：高"):
  // the highest severity actually stated wins, never a downgrade.
  if (/(重大|致命的|緊急|最重要)|\b(critical|blocker|urgent)\b/.test(text)) return "critical";
  if (/重要|\b(high|major)\b/.test(text)) return "high";
  if (/\b(medium|moderate|normal)\b/.test(text)) return "medium";
  if (/軽微|\b(low|minor|info)\b/.test(text)) return "low";
  return undefined;
}

/** Severity stated inside a finding title ("【重大】…", "[critical] …",
 * "重要度：高 …"). Single-kanji labels count only when bracketed, so
 * ordinary words (高さ, 中身) never fabricate a severity. */
function severityFromTitle(
  title: string,
): (typeof SEVERITIES)[number] | undefined {
  const bracketed = /^\s*(?:【([^】]+)】|\[([^\]]+)\]|\(([^)]+)\))/.exec(title);
  if (bracketed) {
    const found = severityFromValue(bracketed[1] ?? bracketed[2] ?? bracketed[3]);
    if (found) return found;
  }
  const labelled = /(?:severity|重要度|深刻度|重大度|priority|優先度)\s*[:：]\s*([^\s、,）)\]]+)/i.exec(title);
  if (labelled) {
    const found = severityFromValue(labelled[1]);
    if (found) return found;
  }
  if (/(重大|致命的|緊急)/.test(title)) return "critical";
  if (/軽微/.test(title)) return "low";
  return undefined;
}

function findingSeverity(
  raw: Record<string, unknown>,
  title: string,
): (typeof SEVERITIES)[number] {
  let stated = false;
  for (const key of SEVERITY_KEYS) {
    if (key in raw && raw[key] !== null && raw[key] !== "") stated = true;
    const found = severityFromValue(raw[key]);
    if (found) return found;
  }
  // An explicitly stated but unmapped severity ("fatal") stays
  // medium; the title must not override the stated field.
  if (stated) return "medium";
  return severityFromTitle(title) ?? "medium";
}

/** Leading bracketed severity token, stripped from the displayed
 * title because the renderer re-states it as a label. */
function stripLeadingSeverityToken(title: string): string {
  const bracketed = /^\s*(?:【([^】]+)】|\[([^\]]+)\]|\(([^)]+)\))\s*/.exec(title);
  if (bracketed && severityFromValue(bracketed[1] ?? bracketed[2] ?? bracketed[3])) {
    return title.slice(bracketed[0].length).trim() || title.trim();
  }
  return title.trim();
}
export type OriginReviewFindingSeverity = (typeof SEVERITIES)[number];

export interface OriginReviewFinding {
  severity: OriginReviewFindingSeverity;
  location: string;
  title: string;
  mechanism: string;
  fix: string;
}

export interface OriginReviewFindingsPayload {
  conclusion: string;
  findings: OriginReviewFinding[];
  improvedCode: string;
  equivalence: string;
  boundary: string;
  verificationCheck: string;
  selfReport: Record<string, unknown> | null;
  /** Set only for the structured-prose rescue tier (see parser). */
  rescuedProse?: string;
  /** Findings present in the model output that could not be rendered
   * (unrenderable shape or over the findings cap). The renderer
   * discloses the count instead of letting findings silently vanish
   * or claiming there were none. */
  droppedFindingsCount?: number;
  /** True when the payload came from completing truncated JSON: the
   * tail (possibly further findings) never arrived, so the renderer
   * discloses incompleteness instead of presenting a partial list
   * as the complete result. */
  incompleteResponse?: boolean;
  /** Unknown top-level string fields (e.g. "note") preserved verbatim
   * instead of vanishing when a JSON fragment is adopted. */
  extraNotes?: string[];
  /** True when a field exceeded its length cap and was truncated;
   * the renderer discloses the omission instead of hiding it. */
  truncatedFields?: boolean;
}

/**
 * Minimal instruction replacing the dense lightweight rulebook on
 * this route. Only rules that decide the answer survive, each in
 * one short line; the output shape itself carries the discipline
 * (five findings, capped fields, JSON only, first character "{").
 */
export const ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION = [
  ORIGIN_REVIEW_FINDINGS_JSON_MARKER,
  "You review code/security. Reply with ONE JSON object only. First character must be {. No prose, no code fence, no reasoning text.",
  'Schema: {"conclusion":string,"findings":[{"severity":"critical|high|medium|low","location":string,"title":string,"mechanism":string,"fix":string}],"improvedCode":string,"equivalence":string,"boundary":string,"verificationCheck":string,"selfReport":object|null}',
  "- At most 5 findings, most consequential first. Report only problems the supplied code actually has, each traceable to a line/behavior; no generic checklist padding. If none, findings=[] and say so in conclusion.",
  "- Trace the original first, including empty/missing/zero boundaries; never attribute behavior it does not have. mechanism states the concrete failure mechanism for this code, not a generic weakness.",
  "- Attack examples state preconditions precisely: separate attacks that succeed as written from those needing multi-statement execution (sqlite3 execute() refuses them); never assert a conditional effect unconditionally. Input validation supplements parameterization, never substitutes for it; parameterization separates statement structure from values, it is not escaping.",
  "- improvedCode: complete replacement keeping the original API conventions and exact placeholder token (sqlite3 ?, psycopg %s, named :name); every name defined before use, nothing unused, try-assigned names initialized before try. Empty string only when no code change is needed.",
  "- equivalence: same results/values on traced boundaries (rows with no detail rows stay, aggregate from the full set with an outer join), with sameness premises (key uniqueness, NULL, numeric type/rounding, shape/order) or scoped to the traced example. Name any case that differs.",
  "- boundary: boundary cases traced and their results. verificationCheck: smallest complete runnable check (schema, traced data, presented code inline, expected results); empty string when no code is presented.",
  "- selfReport: when replacement code processes a set of input records, an object with keys inputCount, outputCount, missingIds, addedIds, duplicateIds, zeroDetailInputCount, zeroDetailAllRetained, inputIds, outputIds, outputValues, concrete correctly-typed values from one traced example covering boundaries; otherwise null.",
  "- Write field text in the user's language. Length caps: conclusion 320 chars, each finding field 480, equivalence/boundary 800. Never invent facts or claim execution. Never expose credentials.",
].join("\n");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SELF_REPORT_KEYS = [
  "inputCount",
  "outputCount",
  "missingIds",
  "addedIds",
  "duplicateIds",
  "zeroDetailInputCount",
  "zeroDetailAllRetained",
  "inputIds",
  "outputIds",
  "outputValues",
] as const;

function validSelfReport(value: unknown): Record<string, unknown> | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  for (const key of SELF_REPORT_KEYS) {
    if (!(key in value) || value[key] === null || value[key] === undefined) return undefined;
  }
  if (typeof value.zeroDetailAllRetained !== "boolean") return undefined;
  for (const key of ["inputCount", "outputCount", "zeroDetailInputCount"] as const) {
    if (typeof value[key] !== "number" || !Number.isFinite(value[key])) return undefined;
  }
  for (const key of ["missingIds", "addedIds", "inputIds", "outputIds"] as const) {
    if (!Array.isArray(value[key]) || !value[key].every((item) => typeof item === "string")) return undefined;
  }
  if (!Array.isArray(value.duplicateIds) || !isRecord(value.outputValues)) return undefined;
  return value;
}

export type OriginReviewFindingsRejectReason = "empty" | "not-json" | "schema";

/** Fixed-enum sub-shape of a rejection; never body-derived text. */
export type OriginReviewFindingsRejectDetail =
  | "conclusion-missing"
  | "conclusion-empty"
  | "conclusion-non-string"
  | "no-object"
  | "broken-json"
  | "prose-refusal"
  | "prose-unstructured";

/** Plain-prose sub-shapes eligible for the structural plain-text
 * fallback (2027-01-01): the model answered in prose instead of
 * findings JSON, so the caller returns that prose as the ordinary
 * answer instead of HTTP 502. Broken JSON, schema violations,
 * refusals and empty bodies are NOT eligible and keep rejecting. */
export type OriginReviewFindingsPlainTextFallbackDetail =
  | "no-object"
  | "prose-unstructured";

export interface OriginReviewFindingsParseResult {
  payload: OriginReviewFindingsPayload | null;
  /** Rescue tier that produced the payload, when not plain JSON. */
  rescued?: "extracted-json" | "repaired-json" | "completed-json" | "structured-prose";
  /** Set only when payload is null. */
  rejectReason?: OriginReviewFindingsRejectReason;
  /** Set only when payload is null; fixed enum, never body text. */
  rejectDetail?: OriginReviewFindingsRejectDetail;
  /** Trimmed body length in chars; the body itself is never recorded. */
  bodyChars: number;
}

/**
 * Structural plain-text fallback predicate (2027-01-01, PR #1995):
 * true only when the findings parse rejected a non-empty prose body
 * as not-json with a plain-prose sub-shape. This is the safety net
 * under the genuine-review classifier: even when a request was
 * routed into the findings contract, a plain answer is an answer,
 * never a 502. Attempted-but-broken JSON (broken-json), a parsed
 * object without a conclusion (schema), refusal prose
 * (prose-refusal) and empty bodies keep the previous rejection.
 */
export function isOriginReviewFindingsPlainTextFallback(
  result: OriginReviewFindingsParseResult | null | undefined,
): result is OriginReviewFindingsParseResult & {
  rejectReason: "not-json";
  rejectDetail: OriginReviewFindingsPlainTextFallbackDetail;
} {
  return result?.payload === null
    && result.rejectReason === "not-json"
    && (result.rejectDetail === "no-object"
      || result.rejectDetail === "prose-unstructured");
}

export const ORIGIN_REVIEW_FINDINGS_UNSTRUCTURED_NOTICE =
  "※構造化された指摘形式では取得できなかったため、通常の文章として表示しています。指摘の件数・重要度は集計できません。";

/**
 * Explicit unstructured disclosure (2027-01-01, Claude re-inspection):
 * a long unstructured answer, or a short one that reads as a review
 * (結論/指摘/脆弱性 cues), is labelled as unstructured so degraded
 * quality is visible and countable, never silently presented as a
 * structured findings result. A short plain answer with no review
 * cues (the misrouted-normal-question case this PR fixes) is returned
 * unchanged.
 */
export function renderOriginReviewFindingsPlainTextFallback(
  text: string,
  detail: OriginReviewFindingsPlainTextFallbackDetail,
): string {
  const body = text.trim();
  const reviewCue = /(結論|指摘|脆弱性|問題点|改善コード|修正コード)/.test(body);
  if (detail !== "prose-unstructured" && !reviewCue) return body;
  if (body.includes(ORIGIN_REVIEW_FINDINGS_UNSTRUCTURED_NOTICE)) return body;
  return `${body}\n\n${ORIGIN_REVIEW_FINDINGS_UNSTRUCTURED_NOTICE}`;
}

function truncatedString(value: unknown, cap: number): string {
  return typeof value === "string" ? value.slice(0, cap) : "";
}


/** String-aware balanced-object span starting at index, or null. */
function balancedObjectSpan(text: string, start: number): string | null {
  let depth = 0; let inString = false; let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") { depth -= 1; if (depth === 0) return text.slice(start, i + 1); }
  }
  return null;
}

/** Deterministic JSON repairs: trailing commas, raw control
 * characters inside strings, Python literals (True/False/None),
 * unquoted keys, and single-quoted strings. Applied only after a
 * plain parse already failed; never invents or drops content. */
function repairJson(candidate: string): string {
  let out = ""; let inString = false; let escaped = false;
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) { out += ch; escaped = false; continue; }
      if (ch === "\\") {
        // Invalid escapes (\' in SQL samples, \x, \d ...) make
        // JSON.parse reject the whole object; dropping the stray
        // backslash preserves the visible character.
        const next = candidate[i + 1] ?? "";
        if (!'"\\/bfnrtu'.includes(next)) continue;
        out += ch; escaped = true; continue;
      }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") { out += "\\r"; continue; }
      if (ch === "\t") { out += "\\t"; continue; }
      out += ch; continue;
    }
    if (ch === "/" && candidate[i + 1] === "/") {
      // Line comment outside a string: skip to the newline.
      while (i < candidate.length && candidate[i] !== "\n") i += 1;
      i -= 1; continue;
    }
    if (ch === "/" && candidate[i + 1] === "*") {
      const end = candidate.indexOf("*/", i + 2);
      if (end !== -1) { i = end + 1; continue; }
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === "'") {
      // Single-quoted string: re-emit as a JSON string, escaping any
      // inner double quotes and unescaping \' sequences.
      let j = i + 1; let value = ""; let closed = false;
      while (j < candidate.length) {
        const c = candidate[j];
        if (c === "\\" && candidate[j + 1] === "'") { value += "'"; j += 2; continue; }
        if (c === "'") { closed = true; break; }
        if (c === "\n" || c === "\r") break;
        value += c; j += 1;
      }
      if (closed) { out += JSON.stringify(value); i = j; continue; }
      out += ch; continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < candidate.length && /\s/.test(candidate[j])) j += 1;
      if (candidate[j] === "}" || candidate[j] === "]") continue;
    }
    out += ch;
  }
  // Outside-string token repairs run on the result with strings
  // masked by the scan above having normalised them; a second
  // string-aware pass keeps code samples inside string values intact.
  let repaired = ""; inString = false; escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    if (inString) {
      repaired += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; repaired += ch; continue; }
    const rest = out.slice(i);
    const literal = /^(True|False|None)(?=[\s,\]}])/.exec(rest);
    if (literal) {
      repaired += literal[1] === "True" ? "true" : literal[1] === "False" ? "false" : "null";
      i += literal[1].length - 1; continue;
    }
    const key = /^([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(rest);
    if (key && /[{,]\s*$/.test(repaired)) {
      repaired += JSON.stringify(key[1]) + ":";
      i += key[0].length - 1; continue;
    }
    repaired += ch;
  }
  return repaired;
}

/**
 * Truncation completion: a body that starts with "{" or "[" but
 * stops mid-object (finishReason=stop, ~1.3k chars on E-02) has no
 * balanced span, so no candidate ever parses. Close an
 * unterminated string, drop a trailing comma, supply null after a
 * trailing colon, then append the bracket closers the stack
 * requires. Content already present is untouched; nothing is
 * invented beyond closers/null. Returns null when the body is
 * already balanced (nothing to complete).
 */
function completeTruncatedJson(body: string): string | null {
  if (!body.startsWith("{") && !body.startsWith("[")) return null;
  const stack: string[] = [];
  let inString = false; let escaped = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      if (stack.length === 0) return null;
      stack.pop();
    }
  }
  if (!inString && stack.length === 0) return null;
  let completed = body;
  if (escaped) completed = completed.slice(0, -1);
  if (inString) completed += '"';
  completed = completed.replace(/[\s,]+$/, "");
  if (completed.endsWith(":")) completed += "null";
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    completed += stack[i] === "{" ? "}" : "]";
  }
  return completed;
}

/**
 * Token-level loose repair, tried only after every stricter
 * attempt failed (see header, third round). Normalises quoting
 * and punctuation only: smart/fullwidth delimiters, unescaped
 * quotes inside strings (a quote closes only when what follows
 * can legally follow a string), missing commas/colons, "=" and
 * ";" separators, NaN/Infinity/undefined, malformed \u escapes,
 * raw control characters, unquoted (incl. Japanese) keys and
 * values, backtick / multi-line single-quoted strings, "#"
 * comments, mismatched closers, and "..." placeholders. Text
 * content is preserved verbatim; nothing is invented.
 */
function repairJsonLoose(body: string): string | null {
  if (!body.startsWith("{") && !body.startsWith("[")) return null;
  // No key/value separator at all (e.g. "{broken"): not a review
  // object in any shape; do not manufacture structure for it.
  if (!/[:：=]/.test(body)) return null;
  const out: string[] = [];
  const stack: string[] = [];
  // prev: last emitted token kind. Assigned only via setPrev so
  // control-flow narrowing does not drop "key"/"value" (set in
  // closures) from the union.
  type Prev = "open" | "close" | "comma" | "colon" | "key" | "value" | "none";
  const state = { prev: "none" as Prev };
  const setPrev = (value: Prev): void => { state.prev = value; };
  const keyPosition = (): boolean =>
    stack[stack.length - 1] === "{" && (state.prev === "open" || state.prev === "comma");
  const beforeValue = (): boolean => {
    // Returns true when the coming token sits in key position.
    if (state.prev === "key") { out.push(":"); setPrev("colon"); return false; }
    if (state.prev === "value" || state.prev === "close") { out.push(","); setPrev("comma"); }
    return keyPosition();
  };
  const emitString = (json: string): void => {
    const isKey = beforeValue();
    out.push(json);
    setPrev(isKey ? "key" : "value");
  };
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === "#" || (ch === "/" && body[i + 1] === "/")) {
      while (i < body.length && body[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && body[i + 1] === "*") {
      const end = body.indexOf("*/", i + 2);
      i = end === -1 ? body.length : end + 2;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (state.prev === "key") { out.push(":"); }
      else if (state.prev === "value" || state.prev === "close") { out.push(","); }
      out.push(ch); stack.push(ch); setPrev("open"); i += 1; continue;
    }
    if (ch === "}" || ch === "]") {
      i += 1;
      if (stack.length === 0) continue; // extra closer: drop
      if (out[out.length - 1] === ",") out.pop();
      if (state.prev === "key") out.push(":", "null");
      else if (state.prev === "colon") out.push("null");
      const open = stack.pop() as string;
      out.push(open === "{" ? "}" : "]");
      setPrev("close"); continue;
    }
    if (ch === "," || ch === ";" || ch === "；" || ch === "，") {
      i += 1;
      if (state.prev === "value" || state.prev === "close") { out.push(","); setPrev("comma"); }
      continue;
    }
    if (ch === ":" || ch === "=" || ch === "：") {
      i += 1;
      if (state.prev === "key" || state.prev === "value") { out.push(":"); setPrev("colon"); }
      continue;
    }
    if (ch === "." && body.startsWith("...", i)) {
      i += 3;
      emitString("null");
      continue;
    }
    if (ch === '"' || ch === "“") {
      const smart = ch === "“";
      let j = i + 1; let content = ""; let closed = false;
      while (j < body.length) {
        const c = body[j];
        if (c === "\\") {
          const next = body[j + 1] ?? "";
          if (next === "u" && /^[0-9a-fA-F]{4}$/.test(body.slice(j + 2, j + 6))) {
            content += body.slice(j, j + 6); j += 6; continue;
          }
          if ('"\\/bfnrt'.includes(next)) { content += c + next; j += 2; continue; }
          j += 1; continue; // stray backslash: drop, keep the char
        }
        if ((smart && c === "”") || (!smart && c === '"')) {
          // A quote closes only when what follows can legally
          // follow a string; otherwise it is literal text (an
          // unescaped quote inside a code/SQL sample).
          let k = j + 1;
          while (k < body.length && /\s/.test(body[k])) k += 1;
          const n = body[k] ?? "";
          let closes = k >= body.length || n === "}" || n === "]"
            || n === ":" || n === "：" || n === "="
            // A following string/object/array start means this
            // quote closed and a comma/colon is missing; a
            // following bare character means literal quote text.
            || '"“‘\'`{['.includes(n);
          if (!closes && (n === "," || n === ";" || n === "，" || n === "；")) {
            let m = k + 1;
            while (m < body.length && /\s/.test(body[m])) m += 1;
            const after = body[m] ?? "";
            closes = m >= body.length || '"“{[#/'.includes(after)
              || /[0-9A-Za-z_぀-ヿ一-鿿-]/.test(after)
              || after === "}" || after === "]";
          }
          if (closes) { closed = true; j += 1; break; }
          content += '\\"'; j += 1; continue;
        }
        if (c < " ") {
          content += c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t"
            : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
          j += 1; continue;
        }
        content += c; j += 1;
      }
      void closed;
      emitString(`"${content}"`);
      i = j; continue;
    }
    if (ch === "'" || ch === "‘" || ch === "`") {
      const closer = ch === "‘" ? "’" : ch;
      let j = i + 1; let value = "";
      while (j < body.length && body[j] !== closer) {
        if (body[j] === "\\" && body[j + 1] === closer) { value += closer; j += 2; continue; }
        value += body[j]; j += 1;
      }
      emitString(JSON.stringify(value));
      i = j < body.length ? j + 1 : j; continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(body[i + 1] ?? ""))) {
      const num = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(body.slice(i)) as RegExpExecArray;
      emitString(num[0]);
      i += num[0].length; continue;
    }
    // Bare word: unquoted key or value (incl. Japanese prose).
    const isKey = state.prev !== "key" && keyPosition();
    let j = i;
    while (j < body.length && !",}]；，\n".includes(body[j])
      && !(isKey && (body[j] === ":" || body[j] === "：" || body[j] === "=" || /\s/.test(body[j])))) {
      j += 1;
    }
    const word = body.slice(i, j).trim();
    i = j;
    if (!word) { i += 1; continue; }
    const literal = word === "true" || word === "false" || word === "null" ? word
      : word === "True" ? "true" : word === "False" ? "false"
      : word === "None" || word === "NaN" || word === "Infinity"
        || word === "-Infinity" || word === "undefined" ? "null"
      : null;
    emitString(literal ?? JSON.stringify(word));
  }
  if (out[out.length - 1] === ",") out.pop();
  if (state.prev === "key") out.push(":", "null");
  else if (state.prev === "colon") out.push("null");
  while (stack.length > 0) {
    const open = stack.pop() as string;
    out.push(open === "{" ? "}" : "]");
  }
  return out.join("");
}

const PROSE_HEADINGS = ["結論", "理由", "指摘", "改善コード", "修正コード", "境界", "同等性", "未実行", "概要", "問題点", "脆弱性", "対策", "修正案", "検証"];

/**
 * JSON-attempt opening shape (2027-01-01, Claude re-inspection):
 * "{..."/"[{..."/"[\"...\"..." openings are attempted JSON, while
 * prose openings that merely start with a bracket — "[結論] …",
 * "{1, 2} が答えです", "[1, 2, 3] です" — are ordinary answers and
 * must not 502. A bare "{broken"/"[broken" (ASCII word, no closing
 * bracket) stays an attempted-JSON shape.
 */
function isJsonOpeningShape(body: string): boolean {
  if (/^\{\s*(?:["']|[A-Za-z_][\w-]*\s*:|\}|$)/.test(body)) return true;
  // "{ x | x > 0 } が集合です" / "{userName} を置換します": a closed
  // brace group without a key colon, followed by prose, is an
  // ordinary answer. An unclosed "{broken" stays attempted JSON.
  if (/^\{\s*[A-Za-z_]/.test(body)) {
    const close = body.indexOf("}");
    if (close !== -1 && !body.slice(0, close).includes(":")
      && body.slice(close + 1).trim().length > 0) return false;
    return true;
  }
  if (/^\[\s*(?:\{|["'])/.test(body)) return true;
  if (/^\[[A-Za-z_][\w-]*$/.test(body.trim())) return true;
  if (/^\[[A-Za-z_][\w-]*\s/.test(body) && !body.includes("]")) return true;
  return false;
}

/**
 * Attempted-JSON fragment anywhere in the body: a quoted-key object
 * fragment ({"severity": …) or an unquoted findings-key fragment
 * ({conclusion: …), wherever it appears. A preamble must not turn
 * broken JSON into a plain-text "success" that leaks the raw
 * fragment; mentioning a key in prose ("\"conclusion\": は…") without
 * an object fragment is an ordinary answer.
 */
function hasJsonObjectFragment(body: string): boolean {
  return /\{\s*["'][A-Za-z_][\w-]*["']\s*:/.test(body)
    || /\{\s*(?:conclusion|findings|improvedCode|verificationCheck|severity|title|mechanism|fix)\s*:/.test(body)
    || /^\s*["'](?:conclusion|findings|improvedCode|verificationCheck)["']\s*:/.test(body);
}

/** Filler with no content: one repeated character, or nothing but
 * punctuation/space. Length never decides (2027-01-02 major re-fix:
 * 文字数判定廃止) — a short factual remainder is an answer, and a
 * long filler remainder is not. */
function isFillerOnly(text: string): boolean {
  const meaningful = text.replace(/[\s、,。.・\-—:：;；!！?？'"「」『』()（）[\]{}<>]/g, "");
  if (!meaningful) return true;
  return new Set(meaningful).size === 1;
}

/**
 * Surrounding prose of an extracted JSON span: the body with the
 * span removed, minus fences/labels/punctuation. Any real
 * surrounding prose must never vanish by adopting the fragment
 * alone (2027-01-02 major: JSON-fragment adoption erased the body);
 * such bodies fall back to plain text with the full body intact.
 * Only fixed preamble/postscript templates ("確認しました。",
 * "以上です。", an error/refusal preamble) and other JSON spans are
 * not prose — no character-count threshold decides this.
 */
function surroundingProse(body: string, span: string): string {
  const at = body.indexOf(span);
  const rest = at === -1 ? body : body.slice(0, at) + body.slice(at + span.length);
  return rest.replace(/```(?:json)?/gi, "").trim();
}
const SURROUNDING_TEMPLATES = [
  /(?:確認|レビュー|検証)しました[。.]?/g,
  /(?:レビュー|確認)?結果です[。.]?/g,
  /結論です[。.]?/g,
  /以上です[。.]?/g,
  /以下(?:が|の)?(?:結果|内容)?です[。.]?/g,
  /エラーが発生(?:します|しました|しています|したため|のため)[。.]?/g,
  /申し訳(?:ありません|ございません)(?:が|。|、|,)?/g,
  /(?:対応|お答え|回答)(?:は)?(?:できません|いたしかねます)[。.]?/g,
];
function isSubstantiveSurrounding(rest: string): boolean {
  let cleaned = rest.replace(/```(?:json)?/gi, "");
  // Other JSON/object spans around the candidate are not prose.
  let previous = "";
  while (previous !== cleaned) {
    previous = cleaned;
    cleaned = cleaned.replace(/\{[^{}]*\}/g, " ").replace(/\[[^\[\]]*\]/g, " ");
  }
  for (const template of SURROUNDING_TEMPLATES) cleaned = cleaned.replace(template, " ");
  return !isFillerOnly(cleaned);
}
const wholeJsonShaped = (body: string): boolean =>
  (body.startsWith("{") && body.endsWith("}"))
  || (body.startsWith("[") && body.endsWith("]"));

/**
 * Refusal/error template-only detection (2027-01-02 major re-fix:
 * 拒否/エラー定型のみ却下, 文字数判定廃止). A body rejects only when
 * nothing remains after stripping the fixed refusal/error template
 * phrases, however short the factual remainder is ("申し訳ありま
 * せんが、閉店しました。", "エラーが発生しました。原因は上限
 * です。") and however long a filler remainder is. Error wording as
 * a topic ("エラーが発生する条件は…") matches no template.
 */
const REFUSAL_TEMPLATES = [
  /申し訳(?:ありません|ございません)(?:が|。|、|,)?/g,
  /恐れ入りますが[、,]?/g,
  /(?:その|この)?(?:リクエスト|ご依頼|ご要望)(?:には|は)?(?:お応え|対応|ご対応)?(?:できません|いたしかねます|できかねます)[。.]?/g,
  /(?:対応|お答え|回答|ご対応|お手伝い)(?:は)?(?:できません|いたしかねます|できかねます|しかねます)[。.]?/g,
  /ご希望に添え(?:ません|かねます)[。.]?/g,
  /エラーが発生(?:しました|しています|したため|のため)[。.]?/g,
  /問題が発生(?:しました|しています)[。.]?/g,
  /処理(?:に失敗しました|できませんでした)[。.]?/g,
  /(?:しばらくしてから|時間をおいて|後ほど)?(?:再度|もう一度)?お試しください[。.]?/g,
  /再試行してください[。.]?/g,
  /\bsorry[,.]?\s*/gi,
  /\bi (?:cannot|can't|can not|am unable to|won't be able to)\b[^.!?\n]*?(?=(?:,?\s*(?:but|however)\b)|[.!?\n]|$)/gi,
  /\bas an ai(?: language model)?\b[^.!?\n]*?(?=(?:,?\s*(?:but|however)\b)|[.!?\n]|$)/gi,
  /\ban error occurred[.!]?/gi,
  /\bsomething went wrong[.!]?/gi,
  /\bplease try again(?: later)?[.!]?/gi,
];
const REFUSAL_DETECTION =
  /(申し訳(?:ありません|ございません)|恐れ入りますが|(?:対応|お答え|回答|ご対応|お手伝い)(?:は)?(?:できません|いたしかねます|できかねます|しかねます)|ご希望に添え(?:ません|かねます)|エラーが発生(?:しました|しています|したため|のため)|問題が発生(?:しました|しています)|処理(?:に失敗しました|できませんでした)|お試しください|再試行してください|\bsorry\b|\bi (?:cannot|can't|can not|am unable to|won't be able to)\b|\bas an ai\b|\ban error occurred\b|\bsomething went wrong\b|\bplease try again\b)/i;
function isRefusalOnly(body: string): boolean {
  if (!REFUSAL_DETECTION.test(body)) return false;
  let rest = body;
  for (const template of REFUSAL_TEMPLATES) rest = rest.replace(template, " ");
  rest = rest.replace(/(?:^|\s)(?:but|however)\b[,.]?\s*/gi, " ");
  rest = rest.replace(/(?:ただし|しかし|なお)[、,]?\s*/g, " ");
  return isFillerOnly(rest);
}

/**
 * Structured-prose rescue (2026-12-27): prose instead of JSON with
 * recognisable review structure (at least two review headings, or a
 * code fence plus bullet findings) is adopted at any length
 * (2027-01-02: the 300-6,000 char gate is abolished — short and
 * long structured reviews are equally structured). Refusal/error
 * template-only bodies and broken-JSON shapes never rescue; refusal
 * wording inside a substantive structured review is content.
 * The renderer appends the unexecuted disclosure deterministically.
 */
function structuredProseRescue(body: string): OriginReviewFindingsPayload | null {
  if (isJsonOpeningShape(body)) return null;
  if (isRefusalOnly(body)) return null;
  // A findings-JSON fragment inside prose is attempted JSON, not a
  // structured review; let the reject classification handle it.
  if (/\{\s*["'](?:conclusion|findings|severity)["']\s*:/.test(body)) return null;
  // Headings must be headings (line-anchored), not mere mentions:
  // explaining the words 結論/指摘 is ordinary prose, not structure.
  const headingHits = PROSE_HEADINGS.filter((h) =>
    new RegExp(`(?:^|\\n)\\s*(?:#{1,4}\\s*)?(?:【${h}】|${h}(?:\\s*[:：]|\\s*$|\\s))`).test(body)).length;
  const hasCodeFence = body.includes("```");
  const bulletCount = (body.match(/^\s*[-*・]\s/gm) ?? []).length;
  const markdownHeadings = (body.match(/^#{1,4}\s+\S/gm) ?? []).length;
  const structured = headingHits >= 2
    || markdownHeadings >= 2
    || (hasCodeFence && bulletCount >= 1)
    || (bulletCount >= 3 && (hasCodeFence || headingHits >= 1 || markdownHeadings >= 1))
    || bulletCount >= 5;
  if (!structured) return null;
  const lines = body.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).filter(Boolean);
  const firstLine = lines.find((l) => !PROSE_HEADINGS.includes(l)) ?? lines[0] ?? "";
  if (!firstLine) return null;
  return {
    conclusion: firstLine.slice(0, FIELD_CAPS.conclusion),
    findings: [], improvedCode: "", equivalence: "", boundary: "",
    verificationCheck: "", selfReport: null, rescuedProse: body,
  };
}


const CONCLUSION_KEYS = ["conclusion", "summary", "overview", "result", "verdict", "assessment", "結論", "要約", "概要", "判定", "評価"] as const;
const FINDINGS_KEYS = ["findings", "issues", "problems", "vulnerabilities", "observations", "items", "results", "checks", "指摘事項", "指摘", "問題点"] as const;
/**
 * Strong vs generic keys (2027-01-02 major re-fix: items等単独で
 * findings扱いしない). Generic keys (items/results/checks/
 * observations/issues/problems, summary/overview/result/…) are
 * ordinary data keys: alone they never make a findings payload, so
 * {"items":[{"name":"りんご"}]} stays the model's ordinary answer
 * instead of being rendered as review findings. A generic key
 * counts only with corroboration from a different signal — a
 * strong conclusion/findings key, improvedCode/verificationCheck,
 * or a generic conclusion paired with finding-shaped items.
 */
const STRONG_CONCLUSION_KEYS = ["conclusion", "verdict", "結論", "判定"] as const;
const STRONG_FINDINGS_KEYS = ["findings", "vulnerabilities", "指摘事項", "指摘", "問題点"] as const;
const WRAPPER_KEYS = ["payload", "data", "review", "result", "output"] as const;
const TITLE_KEYS = ["title", "name", "issue", "problem", "headline", "summary"] as const;

/** "No findings" stated as a value (なし/None空配列): an empty
 * findings list, never a finding titled なし/None. */
function isNoneLikeString(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim().toLowerCase().replace(/[。.!！]$/, "");
  return [
    "なし", "特になし", "指摘なし", "指摘はありません", "問題なし",
    "問題ありません", "該当なし", "ありません", "0件", "ゼロ件",
    "none", "null", "nil", "n/a", "na", "no findings", "no issues",
    "no problems", "empty", "-", "―", "—",
  ].includes(text);
}

function findingTitle(item: Record<string, unknown>): string {
  for (const key of TITLE_KEYS) {
    const title = truncatedString(item[key], FIELD_CAPS.title);
    if (title.trim()) return title.trim();
  }
  return "";
}

/** Unambiguously a finding: a severity/mechanism/fix signal, not
 * merely a name/description data record. */
function isFindingShapedItem(item: unknown): boolean {
  if (!isRecord(item)) return false;
  const hasSignal = SEVERITY_KEYS.some((key) => severityFromValue(item[key]) !== undefined)
    || typeof item.mechanism === "string"
    || typeof item.fix === "string"
    || typeof item.recommendation === "string";
  return hasSignal && Boolean(
    findingTitle(item)
    || typeof item.mechanism === "string"
    || typeof item.fix === "string");
}

function hasStrongReviewSignal(record: Record<string, unknown>): boolean {
  return STRONG_CONCLUSION_KEYS.some((key) => key in record)
    || STRONG_FINDINGS_KEYS.some((key) => key in record)
    || "improvedCode" in record || "improved_code" in record
    || "verificationCheck" in record || "verification_check" in record;
}

function genericFindingsValueShaped(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isFindingShapedItem);
  if (isRecord(value)) {
    return isFindingShapedItem(value)
      || Object.values(value).some(isFindingShapedItem);
  }
  return false;
}

function normalizeFindingsValue(value: unknown): unknown[] | null {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    // None-like entries state "no findings"; they are not dropped
    // findings and must not be counted or rendered as titles.
    return value.filter((item) => item !== null && !isNoneLikeString(item));
  }
  if (typeof value === "string") {
    // A lone finding written as prose ("findings": "指摘文…") is one
    // finding, not zero; "なし"/"None" is zero findings.
    if (!value.trim() || isNoneLikeString(value)) return [];
    return [value];
  }
  if (isRecord(value)) {
    // A single finding object ({title, mechanism, …}) is one
    // finding; Object.values would shred it into dropped strings.
    if (isFindingShapedItem(value)
      || findingTitle(value) && (typeof value.mechanism === "string" || typeof value.fix === "string")) {
      return [value];
    }
    // Findings as a record map ({f1:{...}, f2:{...}}).
    return Object.values(value).filter(
      (item) => item !== null && !isNoneLikeString(item));
  }
  return null;
}

function findingsArray(record: Record<string, unknown>): unknown[] | null {
  for (const key of FINDINGS_KEYS) {
    if (!(key in record)) continue;
    const value = record[key];
    if ((STRONG_FINDINGS_KEYS as readonly string[]).includes(key)) {
      return normalizeFindingsValue(value);
    }
    // Generic key: corroboration from a different signal required.
    const corroborated = hasStrongReviewSignal(record)
      || (CONCLUSION_KEYS.some((k) => k in record)
        && genericFindingsValueShaped(value));
    if (corroborated) return normalizeFindingsValue(value);
  }
  return null;
}

function loneFindingTitle(record: Record<string, unknown>): string {
  // A lone finding object (title plus mechanism/fix/severity, no
  // findings array). A name+description data record is not one.
  if (!isFindingShapedItem(record)) return "";
  const title = ["title", "issue", "problem", "headline"]
    .map((key) => truncatedString(record[key], FIELD_CAPS.title).trim())
    .find(Boolean) ?? "";
  return title;
}

function firstFindingTitle(record: Record<string, unknown>): string {
  const raw = findingsArray(record);
  if (raw) {
    for (const item of raw) {
      // Plain-string findings carry their own title text.
      if (typeof item === "string" && item.trim()) {
        return stripLeadingSeverityToken(item.trim()).slice(0, FIELD_CAPS.title);
      }
      if (isRecord(item)) {
        const title = findingTitle(item);
        if (title) return stripLeadingSeverityToken(title);
      }
    }
    // No titled finding: derive from the first finding's own
    // mechanism/description text (still the model's words only).
    for (const item of raw) {
      if (isRecord(item)) {
        const mechanism = truncatedString(
          item.mechanism ?? item.description ?? item.detail, FIELD_CAPS.title);
        if (mechanism.trim()) return mechanism.trim();
      }
    }
    return "";
  }
  return loneFindingTitle(record);
}

/**
 * Conclusion from the model's own text only: the contract key, a
 * corroborated synonymous key, a string array, a
 * {text|summary|conclusion} object, or — when findings exist — a
 * deterministic label built from the first finding's title.
 * A generic conclusion key alone ({"result":"2です"}) is ordinary
 * data, not a review conclusion. Nothing is invented.
 */
function extractConclusion(record: Record<string, unknown>): string {
  for (const key of CONCLUSION_KEYS) {
    if (!(key in record)) continue;
    const strong = (STRONG_CONCLUSION_KEYS as readonly string[]).includes(key);
    if (!strong && !hasStrongReviewSignal(record) && findingsArray(record) === null) {
      continue;
    }
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value)) {
      const joined = value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).join(" ");
      if (joined.trim()) return joined;
    }
    if (isRecord(value)) {
      for (const inner of ["text", "summary", "conclusion"] as const) {
        if (typeof value[inner] === "string" && (value[inner] as string).trim()) return value[inner] as string;
      }
    }
  }
  const title = firstFindingTitle(record);
  return title ? `主な指摘: ${title}` : "";
}

/** One wrapper level ({payload:{...}} etc.) when the inner record
 * carries the review shape and the outer does not. */
function unwrapRecord(record: Record<string, unknown>): Record<string, unknown> {
  if (extractConclusion(record) || findingsArray(record)) return record;
  for (const key of WRAPPER_KEYS) {
    const inner = record[key];
    if (isRecord(inner) && (extractConclusion(inner) || findingsArray(inner))) return inner;
  }
  return record;
}

function conclusionRejectDetail(record: Record<string, unknown>): OriginReviewFindingsRejectDetail {
  if (!("conclusion" in record)) return "conclusion-missing";
  const value = record.conclusion;
  if (typeof value === "string") return "conclusion-empty";
  return "conclusion-non-string";
}

/**
 * Parses one findings-JSON response with deterministic partial
 * adoption (see header). Rejects only an empty body ("empty"),
 * unreadable/non-object JSON ("not-json"), or a missing/empty
 * conclusion ("schema").
 */
export function parseOriginReviewFindingsJsonWithDiagnostic(
  text: string,
): OriginReviewFindingsParseResult {
  let body = text.trim();
  const bodyChars = body.length;
  if (!body) return { payload: null, rejectReason: "empty", bodyChars };
  if (body.startsWith("```")) {
    body = body.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  let parsed: Record<string, unknown> | null = null;
  let rescued: OriginReviewFindingsParseResult["rescued"];
  let sawParsedObject = false;
  let sawFindingsShapedObject = false;
  let sawExtractedFragmentWithProse = false;
  let schemaDetail: OriginReviewFindingsRejectDetail | null = null;
  // Longest span first: the outer object is the payload, while the
  // nested finding objects that follow it in document order used to
  // exhaust the four-candidate budget before the payload was tried
  // when prose or code braces preceded it.
  const spans = new Set<string>();
  for (let i = body.indexOf("{"); i !== -1 && spans.size < 24; i = body.indexOf("{", i + 1)) {
    const span = balancedObjectSpan(body, i);
    if (span) spans.add(span);
  }
  const candidates = [...spans].sort((a, b) => b.length - a.length).slice(0, 12);
  // A truncated body has no balanced outer span; its completed
  // form is tried last so intact candidates always win.
  const completed = completeTruncatedJson(body);
  const attempts: Array<{ text: string; tier?: OriginReviewFindingsParseResult["rescued"]; span?: string }> =
    candidates.flatMap((candidate) => [
      { text: candidate, tier: candidate !== body ? "extracted-json" as const : undefined, span: candidate },
      { text: repairJson(candidate), tier: "repaired-json" as const, span: candidate },
    ]);
  if (completed) {
    attempts.push({ text: completed, tier: "completed-json" });
    attempts.push({ text: repairJson(completed), tier: "completed-json" });
  }
  // Top-level array: either [{...payload...}] or a bare findings
  // array [{finding}, ...] / ["finding", ...].
  if (body.startsWith("[")) {
    // Array first: span candidates inside would otherwise adopt the
    // first object alone and erase its siblings.
    attempts.unshift(
      { text: body, tier: "extracted-json" },
      { text: repairJson(body), tier: "repaired-json" },
    );
  }
  // Last resort (third round): token-level loose repair of the
  // whole body, only reached when every stricter attempt failed
  // to yield a conclusion, so parseable bodies are unaffected.
  const loose = repairJsonLoose(body);
  if (loose && loose !== body) {
    attempts.push({ text: loose, tier: "repaired-json" });
  }
  for (const attempt of attempts) {
    let value: unknown = null;
    try { value = JSON.parse(attempt.text); } catch { value = null; }
    let record: Record<string, unknown> | null = null;
    if (isRecord(value)) record = unwrapRecord(value);
    else if (Array.isArray(value) && value.length > 0) {
      const payloads = value.filter(
        (item): item is Record<string, unknown> =>
          isRecord(item) && Boolean(extractConclusion(unwrapRecord(item))));
      if (payloads.length >= 2) {
        // Several payload objects: merge instead of adopting the
        // first and erasing the rest.
        const unwrapped = payloads.map((item) => unwrapRecord(item));
        record = {
          conclusion: unwrapped.map((item) => extractConclusion(item)).join(" "),
          findings: unwrapped.flatMap((item) => findingsArray(item) ?? []),
          improvedCode: unwrapped.map((item) => item.improvedCode).find(
            (v) => typeof v === "string" && v.trim()) ?? "",
        };
      } else if (payloads.length === 1) {
        record = unwrapRecord(payloads[0]);
      } else if (value.every((item) => isFindingShapedItem(item))) {
        record = { findings: value };
      }
      // A plain data array (["りんご","みかん"], [{"name":…}]) is an
      // ordinary answer, not findings: leave record null so the
      // plain-text fallback returns the body unchanged.
      if (!record) sawParsedObject = true;
    }
    if (!record) continue;
    // Fragment adoption must not erase substantive surrounding
    // prose: skip this candidate; classification then falls back
    // to plain text with the full body preserved.
    if (attempt.span && attempt.span !== body && !wholeJsonShaped(body)
      && isSubstantiveSurrounding(surroundingProse(body, attempt.span))) {
      sawExtractedFragmentWithProse = true;
      continue;
    }
    sawParsedObject = true;
    // Generic keys alone (items/results/summary/…) are ordinary
    // data, not a findings-shaped schema violation.
    if (hasStrongReviewSignal(record)
      || findingsArray(record) !== null
      || loneFindingTitle(record)) {
      sawFindingsShapedObject = true;
    }
    if (extractConclusion(record)) {
      parsed = record;
      rescued = attempt.tier;
      break;
    }
    schemaDetail ??= conclusionRejectDetail(record);
  }
  if (!parsed) {
    const prose = structuredProseRescue(body);
    if (prose) return { payload: prose, rescued: "structured-prose", bodyChars };
    if (sawParsedObject && sawFindingsShapedObject) {
      return { payload: null, rejectReason: "schema", rejectDetail: schemaDetail ?? "conclusion-missing", bodyChars };
    }
    // Classification (2027-01-01, Claude re-inspection — major: normal
    // review prose still 502; high: broken JSON counted as success):
    // - Attempted JSON anywhere (JSON opening shape, or an object
    //   fragment after a preamble) stays broken-json and rejects, so
    //   the plain-text fallback never adopts raw broken fragments.
    // - A parsed non-findings object embedded in prose (a JSON
    //   example inside a review answer) is prose, not a schema
    //   violation: it falls through to the plain-text fallback.
    // - Refusal/error wording rejects only when the body is not
    //   substantive prose; inside a substantive review it is content
    //   ("エラーが発生する条件は…", "申し訳ありませんが、結論は…").
    // - Bracket-opening prose ("[結論] …", "{1, 2} が答えです") and
    //   findings-key mentions in prose are ordinary answers.
    // Detail by structure, never by character count: multi-sentence
    // or structured prose is unstructured; a single plain sentence
    // is the ordinary short answer.
    const sentenceCount = (body.match(/[。．.!?！？]/g) ?? []).length;
    const proseDetail: OriginReviewFindingsRejectDetail =
      sentenceCount >= 2
        || PROSE_HEADINGS.filter((h) => body.includes(h)).length >= 2
        || /^#{1,4}\s+\S/m.test(body)
        || (body.match(/^\s*[-*・]\s/gm) ?? []).length >= 2
        ? "prose-unstructured" : "no-object";
    if (sawExtractedFragmentWithProse) {
      // A valid fragment inside substantive prose: return the whole
      // body as plain text instead of adopting the fragment alone.
      return { payload: null, rejectReason: "not-json", rejectDetail: proseDetail, bodyChars };
    }
    if (sawParsedObject && !sawFindingsShapedObject) {
      // A parsed non-findings object ({"answer":2}, {"name":"太郎"})
      // is the model's ordinary answer in JSON form, not a findings
      // contract violation: plain-text fallback, never a 502.
      // Findings-shaped schema violations reject above.
      return { payload: null, rejectReason: "not-json", rejectDetail: proseDetail, bodyChars };
    }
    if (isJsonOpeningShape(body) || hasJsonObjectFragment(body)) {
      // Broken fragment embedded in substantive prose (an invalid-JSON
      // example being explained) is an ordinary answer; a fragment
      // after a mere preamble stays broken-json for failover.
      const withoutFragments = body.replace(/\{[^{}]*\}/g, "").replace(/\{[^}]*$/, "");
      if (!isJsonOpeningShape(body) && isSubstantiveSurrounding(withoutFragments)) {
        return { payload: null, rejectReason: "not-json", rejectDetail: proseDetail, bodyChars };
      }
      return { payload: null, rejectReason: "not-json", rejectDetail: "broken-json", bodyChars };
    }
    if (isRefusalOnly(body)) {
      return { payload: null, rejectReason: "not-json", rejectDetail: "prose-refusal", bodyChars };
    }
    return { payload: null, rejectReason: "not-json", rejectDetail: proseDetail, bodyChars };
  }
  const conclusion = extractConclusion(parsed).slice(0, FIELD_CAPS.conclusion);
  if (!conclusion.trim()) {
    return { payload: null, rejectReason: "schema", rejectDetail: conclusionRejectDetail(parsed), bodyChars };
  }
  const findings: OriginReviewFinding[] = [];
  const seen = new Set<string>();
  const rawArray = findingsArray(parsed);
  const rawFindings = rawArray
    ? rawArray.slice(0, ORIGIN_REVIEW_FINDINGS_MAX)
    : firstFindingTitle(parsed) ? [parsed] : [];
  // Findings that cannot be rendered (unrenderable shape, or over the
  // cap) are counted and disclosed by the renderer; duplicates are
  // not counted, their content is already shown once.
  let droppedFindingsCount = rawArray
    ? Math.max(0, rawArray.length - ORIGIN_REVIEW_FINDINGS_MAX)
    : 0;
  for (const raw of rawFindings) {
    if (typeof raw === "string") {
      const stated = raw.trim().slice(0, FIELD_CAPS.title);
      const title = stripLeadingSeverityToken(stated);
      if (!title) { droppedFindingsCount += 1; continue; }
      if (seen.has(`\n${title}`)) continue;
      seen.add(`\n${title}`);
      findings.push({
        severity: severityFromTitle(stated) ?? "medium",
        location: "", title, mechanism: "", fix: "",
      });
      continue;
    }
    if (!isRecord(raw)) { droppedFindingsCount += 1; continue; }
    const title = findingTitle(raw)
      || truncatedString(raw.mechanism ?? raw.description ?? raw.detail, FIELD_CAPS.title).trim()
      || truncatedString(raw.fix ?? raw.recommendation ?? raw.suggestion, FIELD_CAPS.title).trim();
    if (!title.trim()) { droppedFindingsCount += 1; continue; }
    const severity = findingSeverity(raw, title);
    const location = truncatedString(raw.location ?? raw.line, FIELD_CAPS.location);
    const mechanism = truncatedString(raw.mechanism ?? raw.description ?? raw.detail, FIELD_CAPS.mechanism);
    const fix = truncatedString(raw.fix ?? raw.recommendation ?? raw.suggestion, FIELD_CAPS.fix);
    const displayTitle = stripLeadingSeverityToken(title);
    const dedupeKey = `${location}\n${displayTitle}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    findings.push({ severity, location, title: displayTitle, mechanism, fix });
  }
  const selfReport = validSelfReport(parsed.selfReport);
  const knownKeys = new Set<string>([
    ...CONCLUSION_KEYS, ...FINDINGS_KEYS, ...WRAPPER_KEYS,
    "improvedCode", "improved_code", "fixedCode", "code",
    "equivalence", "boundary", "boundaries",
    "verificationCheck", "verification_check", "verification",
    "selfReport", ...SEVERITY_KEYS, "location", "line", "title", "name",
    "mechanism", "description", "detail", "fix", "recommendation",
    "suggestion",
  ]);
  const extraNotes = Object.entries(parsed)
    .filter(([key, value]) => !knownKeys.has(key)
      && typeof value === "string" && value.trim().length > 0)
    .map(([key, value]) => `${key}: ${(value as string).trim().slice(0, 800)}`)
    .slice(0, 5);
  const rawConclusion = extractConclusion(parsed);
  const overCap = (value: unknown, cap: number): boolean =>
    typeof value === "string" && value.length > cap;
  const truncatedFields = rawConclusion.length > FIELD_CAPS.conclusion
    || overCap(parsed.improvedCode, FIELD_CAPS.improvedCode)
    || overCap(parsed.equivalence, FIELD_CAPS.equivalence)
    || overCap(parsed.boundary, FIELD_CAPS.boundary)
    || overCap(parsed.verificationCheck, FIELD_CAPS.verificationCheck)
    || (rawArray ?? []).some((item) => isRecord(item) && (
      overCap(item.title, FIELD_CAPS.title)
      || overCap(item.mechanism, FIELD_CAPS.mechanism)
      || overCap(item.fix, FIELD_CAPS.fix)));
  return {
    payload: {
      conclusion,
      findings,
      improvedCode: truncatedString(parsed.improvedCode ?? parsed.improved_code ?? parsed.fixedCode ?? parsed.code, FIELD_CAPS.improvedCode),
      equivalence: truncatedString(parsed.equivalence, FIELD_CAPS.equivalence),
      boundary: truncatedString(parsed.boundary ?? parsed.boundaries, FIELD_CAPS.boundary),
      verificationCheck: truncatedString(parsed.verificationCheck ?? parsed.verification_check ?? parsed.verification, FIELD_CAPS.verificationCheck),
      selfReport: selfReport === undefined ? null : selfReport,
      ...(droppedFindingsCount > 0 ? { droppedFindingsCount } : {}),
      ...(extraNotes.length > 0 ? { extraNotes } : {}),
      ...(truncatedFields ? { truncatedFields: true } : {}),
      ...(rescued === "completed-json" ? { incompleteResponse: true } : {}),
    },
    ...(rescued ? { rescued } : {}),
    bodyChars,
  };
}

/** Parses one findings-JSON response (partial adoption; see above). */
export function parseOriginReviewFindingsJson(
  text: string,
): OriginReviewFindingsPayload | null {
  return parseOriginReviewFindingsJsonWithDiagnostic(text).payload;
}

const SEVERITY_ORDER: Record<OriginReviewFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * Deterministic five-section rendering. The unexecuted-work
 * disclosure is added here, never left to the model, so it cannot
 * be dropped when generation runs short.
 */
export function renderOriginReviewFindings(payload: OriginReviewFindingsPayload): string {
  if (payload.rescuedProse) {
    const prose = payload.rescuedProse.trim();
    const labelled = prose.includes(ORIGIN_REVIEW_FINDINGS_UNSTRUCTURED_NOTICE)
      ? prose
      : `${prose}\n\n${ORIGIN_REVIEW_FINDINGS_UNSTRUCTURED_NOTICE}`;
    return labelled.includes("実行していません")
      ? labelled
      : `${labelled}\n\n## 未実行の開示\n上記のコードは実行していません。結果は机上でたどった期待値であり、観測した結果ではありません。`;
  }
  const findings = [...payload.findings].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const lines: string[] = ["## 結論", payload.conclusion.trim(), "", "## 理由"];
  if (findings.length === 0 && !(payload.droppedFindingsCount ?? 0)) {
    lines.push("対象範囲に指摘はありません。");
  } else {
    for (const finding of findings) {
      const where = finding.location.trim() ? `（${finding.location.trim()}）` : "";
      const severityLabel = { critical: "重大", high: "高", medium: "中", low: "低" }[finding.severity];
      lines.push(`- **【${severityLabel}】${finding.title.trim()}**${where}: ${finding.mechanism.trim()}`);
      if (finding.fix.trim()) lines.push(`  - 対処: ${finding.fix.trim()}`);
    }
  }
  if ((payload.droppedFindingsCount ?? 0) > 0) {
    lines.push(`※形式不備または件数上限のため、指摘${payload.droppedFindingsCount}件を表示できていません。`);
  }
  if (payload.incompleteResponse) {
    lines.push("※応答が途中で途切れたため、後続の指摘が欠けている可能性があります。表示は完全な一覧ではありません。");
  }
  if (payload.truncatedFields) {
    lines.push("※長さの上限のため、一部の文章を省略して表示しています。");
  }
  for (const note of payload.extraNotes ?? []) {
    lines.push(`※補足: ${note}`);
  }
  lines.push("", "## 改善コード");
  if (payload.improvedCode.trim()) {
    lines.push("```", payload.improvedCode.trim(), "```");
    lines.push("このコードは実行して確認していません。");
    if (payload.verificationCheck.trim()) {
      lines.push("", "確認用の最小コード（未実行）:", "```", payload.verificationCheck.trim(), "```");
    }
  } else {
    lines.push("コードの変更は不要です。");
  }
  lines.push("", "## 結果の同等性と境界条件");
  if (payload.equivalence.trim()) lines.push(payload.equivalence.trim());
  if (payload.boundary.trim()) lines.push(payload.boundary.trim());
  lines.push("", "## 未実行の開示");
  lines.push("上記のコードと確認用コードは実行していません。同等性と境界条件の結果は机上でたどった期待値であり、観測した結果ではありません。");
  if (payload.selfReport !== null) {
    lines.push("", "```self-report", JSON.stringify(payload.selfReport), "```");
  }
  return lines.join("\n");
}

/** True when a route-2 system instruction carries the JSON contract. */
export function isOriginReviewFindingsJsonInstruction(instruction: string | undefined): boolean {
  return typeof instruction === "string"
    && instruction.startsWith(ORIGIN_REVIEW_FINDINGS_JSON_MARKER);
}

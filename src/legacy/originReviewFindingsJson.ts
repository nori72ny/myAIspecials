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

export interface OriginReviewFindingsParseResult {
  payload: OriginReviewFindingsPayload | null;
  /** Rescue tier that produced the payload, when not plain JSON. */
  rescued?: "extracted-json" | "repaired-json" | "structured-prose";
  /** Set only when payload is null. */
  rejectReason?: OriginReviewFindingsRejectReason;
  /** Trimmed body length in chars; the body itself is never recorded. */
  bodyChars: number;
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

/** Deterministic JSON repairs: trailing commas and raw control
 * characters inside strings. Never invents or drops content. */
function repairJson(candidate: string): string {
  let out = ""; let inString = false; let escaped = false;
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) { out += ch; escaped = false; continue; }
      if (ch === "\\") { out += ch; escaped = true; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") { out += "\\r"; continue; }
      if (ch === "\t") { out += "\\t"; continue; }
      out += ch; continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ",") {
      let j = i + 1;
      while (j < candidate.length && /\s/.test(candidate[j])) j += 1;
      if (candidate[j] === "}" || candidate[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

const PROSE_REFUSAL = /(対応できません|お答えできません|エラーが発生|申し訳ありませんが|I (?:cannot|can't|am unable)|as an AI)/i;
const PROSE_HEADINGS = ["結論", "理由", "指摘", "改善コード", "修正コード", "境界", "同等性", "未実行"];

/**
 * Structured-prose rescue (2026-12-27): 5/17 measured responses were
 * 1,299-1,733 chars of prose instead of JSON and all became 502.
 * Prose is never adopted unconditionally: only a bounded body with
 * recognisable review structure (at least two review headings, or a
 * code fence plus bullet findings), no refusal/error wording, and
 * no broken-JSON shape. The renderer appends the unexecuted
 * disclosure deterministically, as for JSON payloads.
 */
function structuredProseRescue(body: string): OriginReviewFindingsPayload | null {
  if (body.length < 300 || body.length > 6_000) return null;
  if (body.startsWith("{") || body.startsWith("[")) return null;
  if (PROSE_REFUSAL.test(body)) return null;
  const headingHits = PROSE_HEADINGS.filter((h) => body.includes(h)).length;
  const hasCodeFence = body.includes("```");
  const bulletCount = (body.match(/^\s*[-*・]\s/gm) ?? []).length;
  if (headingHits < 2 && !(hasCodeFence && bulletCount >= 1)) return null;
  const firstLine = body.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find((l) => l.length >= 8) ?? "";
  if (!firstLine) return null;
  return {
    conclusion: firstLine.slice(0, FIELD_CAPS.conclusion),
    findings: [], improvedCode: "", equivalence: "", boundary: "",
    verificationCheck: "", selfReport: null, rescuedProse: body,
  };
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
  let parsed: unknown = null;
  let rescued: OriginReviewFindingsParseResult["rescued"];
  let sawParsedObject = false;
  const candidates: string[] = [];
  for (let i = body.indexOf("{"); i !== -1 && candidates.length < 4; i = body.indexOf("{", i + 1)) {
    const span = balancedObjectSpan(body, i);
    if (span) candidates.push(span);
  }
  for (const candidate of candidates) {
    try { parsed = JSON.parse(candidate); } catch { parsed = null; }
    if (isRecord(parsed)) sawParsedObject = true;
    if (isRecord(parsed) && typeof parsed.conclusion === "string" && parsed.conclusion.trim()) {
      if (candidate !== body) rescued = "extracted-json";
      break;
    }
    parsed = null;
    try { parsed = JSON.parse(repairJson(candidate)); } catch { parsed = null; }
    if (isRecord(parsed)) sawParsedObject = true;
    if (isRecord(parsed) && typeof parsed.conclusion === "string" && parsed.conclusion.trim()) {
      rescued = "repaired-json";
      break;
    }
    parsed = null;
  }
  if (!isRecord(parsed)) {
    const prose = structuredProseRescue(body);
    if (prose) return { payload: prose, rescued: "structured-prose", bodyChars };
    return { payload: null, rejectReason: sawParsedObject ? "schema" : "not-json", bodyChars };
  }
  const conclusion = truncatedString(parsed.conclusion, FIELD_CAPS.conclusion);
  if (!conclusion.trim()) return { payload: null, rejectReason: "schema", bodyChars };
  const findings: OriginReviewFinding[] = [];
  const seen = new Set<string>();
  const rawFindings = Array.isArray(parsed.findings) ? parsed.findings.slice(0, ORIGIN_REVIEW_FINDINGS_MAX) : [];
  for (const raw of rawFindings) {
    if (!isRecord(raw)) continue;
    const title = truncatedString(raw.title, FIELD_CAPS.title);
    if (!title.trim()) continue;
    const severity = SEVERITIES.find((candidate) => candidate === raw.severity) ?? "medium";
    const location = truncatedString(raw.location, FIELD_CAPS.location);
    const mechanism = truncatedString(raw.mechanism, FIELD_CAPS.mechanism);
    const fix = truncatedString(raw.fix, FIELD_CAPS.fix);
    const dedupeKey = `${location}\n${title}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    findings.push({ severity, location, title, mechanism, fix });
  }
  const selfReport = validSelfReport(parsed.selfReport);
  return {
    payload: {
      conclusion,
      findings,
      improvedCode: truncatedString(parsed.improvedCode, FIELD_CAPS.improvedCode),
      equivalence: truncatedString(parsed.equivalence, FIELD_CAPS.equivalence),
      boundary: truncatedString(parsed.boundary, FIELD_CAPS.boundary),
      verificationCheck: truncatedString(parsed.verificationCheck, FIELD_CAPS.verificationCheck),
      selfReport: selfReport === undefined ? null : selfReport,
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
    return prose.includes("実行していません")
      ? prose
      : `${prose}\n\n## 未実行の開示\n上記のコードは実行していません。結果は机上でたどった期待値であり、観測した結果ではありません。`;
  }
  const findings = [...payload.findings].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const lines: string[] = ["## 結論", payload.conclusion.trim(), "", "## 理由"];
  if (findings.length === 0) {
    lines.push("対象範囲に指摘はありません。");
  } else {
    for (const finding of findings) {
      const where = finding.location.trim() ? `（${finding.location.trim()}）` : "";
      lines.push(`- **${finding.title.trim()}**${where}: ${finding.mechanism.trim()}`);
      if (finding.fix.trim()) lines.push(`  - 対処: ${finding.fix.trim()}`);
    }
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

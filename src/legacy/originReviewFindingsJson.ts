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
 * Contract violations are never silently repaired into prose: the
 * executor surfaces them as an invalid provider response.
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

function cappedString(value: unknown, cap: number): string | null {
  return typeof value === "string" && value.length <= cap ? value : null;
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

/** Parses and strictly validates one findings-JSON response. */
export function parseOriginReviewFindingsJson(
  text: string,
): OriginReviewFindingsPayload | null {
  let body = text.trim();
  if (body.startsWith("```")) {
    body = body.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  if (!body.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const conclusion = cappedString(parsed.conclusion, FIELD_CAPS.conclusion);
  const improvedCode = cappedString(parsed.improvedCode, FIELD_CAPS.improvedCode);
  const equivalence = cappedString(parsed.equivalence, FIELD_CAPS.equivalence);
  const boundary = cappedString(parsed.boundary, FIELD_CAPS.boundary);
  const verificationCheck = cappedString(parsed.verificationCheck, FIELD_CAPS.verificationCheck);
  if (
    conclusion === null || !conclusion.trim()
    || improvedCode === null || equivalence === null
    || boundary === null || verificationCheck === null
  ) return null;
  if (!Array.isArray(parsed.findings) || parsed.findings.length > ORIGIN_REVIEW_FINDINGS_MAX) return null;
  const findings: OriginReviewFinding[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.findings) {
    if (!isRecord(raw)) return null;
    const severity = SEVERITIES.find((candidate) => candidate === raw.severity);
    const location = cappedString(raw.location, FIELD_CAPS.location);
    const title = cappedString(raw.title, FIELD_CAPS.title);
    const mechanism = cappedString(raw.mechanism, FIELD_CAPS.mechanism);
    const fix = cappedString(raw.fix, FIELD_CAPS.fix);
    if (!severity || location === null || title === null || !title.trim() || mechanism === null || fix === null) return null;
    const dedupeKey = `${location}\n${title}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    findings.push({ severity, location, title, mechanism, fix });
  }
  const selfReport = validSelfReport(parsed.selfReport);
  if (selfReport === undefined) return null;
  return { conclusion, findings, improvedCode, equivalence, boundary, verificationCheck, selfReport };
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

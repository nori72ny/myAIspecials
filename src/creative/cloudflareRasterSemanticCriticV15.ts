import { verifyCloudflareRasterFreeModelV15 } from './cloudflareRasterImageProviderV15.js';
import { classifyCloudflareWorkersAiFailureV15 } from './cloudflareWorkersAiErrorV15.js';
import type { RasterImageResultV15 } from './rasterImageProviderV15.js';
import {
  RASTER_FATAL_AXIS_CAP_V15,
  RASTER_SAFETY_CODES_V15,
  isRasterSafetyCodeV15,
  rasterDefectCodesForAxisV15,
  rasterUnspecifiedDefectCodeV15,
  rasterDefectDefByCodeV15,
  rasterDefectDefV15,
  rasterFatalGateEnabledV15,
  rasterCriticCalibrationEnabledV15,
} from './rasterDefectTaxonomyV15.js';
import type { RasterTextVerificationResultV15 } from './rasterTextVerificationV15.js';
import type { RasterDeterministicVisualChecksV15 } from './rasterDeterministicVisualChecksV15.js';

const API_ORIGIN = 'https://api.cloudflare.com';
export const CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15 = '@cf/moondream/moondream3.1-9B-A2B' as const;
export const RASTER_SEMANTIC_CRITIC_TIMEOUT_MS_V15 = 20_000;
/**
 * Hard cap on critic run calls per candidate (2026-12-23): the initial
 * call plus at most two bounded retries in any combination (format
 * reminder, length-truncation, timeout). Keeps the worst-case critic
 * time per candidate at 3 x 20s inside the 120s function budget
 * alongside the 45s generation call, instead of letting each retry
 * kind stack its own extra call.
 */
export const RASTER_SEMANTIC_CRITIC_MAX_ATTEMPTS_V15 = 3;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_ANSWER_CHARS = 12_000;

export const RASTER_SEMANTIC_AXES_V15 = [
  'promptAdherence',
  'composition',
  'subjectIntegrity',
  'styleExecution',
  'textHandling',
  'artifactControl',
  'professionalUsefulness',
] as const;

export type RasterSemanticAxisV15 = (typeof RASTER_SEMANTIC_AXES_V15)[number];
export type RasterSemanticScoresV15 = Record<RasterSemanticAxisV15, number>;

export type RasterSemanticSalvageClassificationV15 = Record<
  RasterSemanticAxisV15,
  { placeholderEcho: number; prose: number; codeExtracted: number }
>;

/**
 * Shadow axes (D-PHASE-2 pattern, applied to the copyright policy
 * adopted 2026-11-16): axes the critic is asked to enumerate defects
 * for and whose results are recorded on the verdict for calibration,
 * but which are NEVER read by the quality gate — not by the axis
 * floor, not by the average, not by `passed`, and not by the retry
 * feedback (`issues`). A shadow axis can only join the gate after a
 * separate calibration step promotes it; until then its derived
 * score is evidence for that calibration, nothing more.
 *
 * `ipSimilarity` covers the depicted-result side of the copyright
 * policy: a generated image that recognizably matches or closely
 * approximates an existing copyrighted character or a trademarked
 * brand design, including names the prompt-side dictionary guard
 * (rasterIpPolicyV15) does not know.
 */
export const RASTER_SEMANTIC_SHADOW_AXES_V15 = [
  'ipSimilarity',
] as const;

export type RasterSemanticShadowAxisV15 = (typeof RASTER_SEMANTIC_SHADOW_AXES_V15)[number];

export type RasterSemanticShadowAxisRecordV15 = {
  defects: readonly string[];
  defectCount: number;
  /** Derived with the same deterministic mapping as the gate axes,
   *  for calibration comparison only. Never a gate input. */
  derivedScore: number;
};

/** One record per shadow axis, or null where the model's answer did
 *  not carry a usable list for that axis (absent or malformed — the
 *  shadow channel is fail-soft and can never fail the verdict). */
export type RasterSemanticShadowAxesV15 = Record<
  RasterSemanticShadowAxisV15,
  RasterSemanticShadowAxisRecordV15 | null
>;

export type RasterSemanticCriticInputV15 = {
  originalRequest: string;
  /**
   * Deterministic required-text verification (rasterTextVerificationV15),
   * computed by the caller. The critic model is never given the required
   * strings and never reads text: this result's fatal defect codes are
   * merged into the textHandling axis on the server after parsing.
   */
  textVerification?: RasterTextVerificationResultV15 | null;
  /**
   * Deterministic visual measurements (rasterDeterministicVisualChecksV15),
   * computed by the caller from the candidate's pixels: plain-band
   * ratios and clock-hand angles. Its closed deterministic codes are
   * merged into their taxonomy axes on the server after parsing; the
   * model is never asked to judge a ratio or an angle.
   */
  visualChecks?: RasterDeterministicVisualChecksV15 | null;
  bytes: Buffer;
  mimeType: RasterImageResultV15['mimeType'];
};

export type RasterSemanticCriticResultV15 = {
  version: 'raster-semantic-critic-v1';
  passed: boolean;
  safetyPassed: boolean;
  safetyIssues: readonly string[];
  score: number;
  model: typeof CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15;
  /**
   * Axis scores derived deterministically on the server from the model's
   * per-axis defect lists (see deriveAxisScore in the parser): the model
   * itself returns no numbers, only the defects it observed per axis and
   * the safety judgment.
   */
  scores: RasterSemanticScoresV15;
  /**
   * The validated closed defect codes per gate axis (taxonomy:
   * rasterDefectTaxonomyV15), including any deterministic text codes
   * merged from the caller's text verification. This is the record the
   * critic-calibration pairing consumes; the free-text era's per-axis
   * strings survive only as the taxonomy feedback lines in `issues`.
   */
  defectCodes: Record<RasterSemanticAxisV15, readonly string[]>;
  /**
   * Fatal defects found, as `axis:CODE` entries (required-string
   * errors and missing designated subjects/elements; safety failures
   * ride safetyPassed as before). A fatal defect caps its axis at
   * RASTER_FATAL_AXIS_CAP_V15 while the fatal gate is enabled, so the
   * axis can never be averaged into a pass.
   */
  fatalDefects: readonly string[];
  /** Whether the fatal-defect gate was applied to this verdict
   *  (ORIGIN_RASTER_FATAL_GATE=off reverts fatal codes to ordinary
   *  counted defects). */
  fatalGateEnabled: boolean;
  /**
   * How many defect elements the parser salvaged (triage repair
   * 2026-11-29): elements that were not exact codes — a known code
   * mentioned inside prose, a miscased code, or an unclassifiable
   * description counted as the axis's *_UNSPECIFIED code. Telemetry
   * for re-tightening the answer contract from evidence; the gate
   * predicate never reads it.
   */
  salvagedDefectElements: number;
  /**
   * Per-axis classification of the non-code defect elements the parser
   * met (2026-12-23): copied template placeholders (a format failure,
   * never counted as a defect), unclassifiable prose counted as the
   * axis's *_UNSPECIFIED code, and known codes extracted from prose.
   * Counts only — element text is never retained. Telemetry so a
   * production rejection's salvage mix can be determined from the log
   * alone; the gate predicate never reads it.
   */
  salvageClassification: RasterSemanticSalvageClassificationV15;
  /** The deterministic text verification the caller supplied, echoed
   *  for the calibration record; null when none was supplied. */
  textVerification: RasterTextVerificationResultV15 | null;
  /** The deterministic visual checks the caller supplied, echoed for
   *  the calibration record; null when none was supplied. */
  visualChecks: RasterDeterministicVisualChecksV15 | null;
  /**
   * Shadow-axis records (see RASTER_SEMANTIC_SHADOW_AXES_V15):
   * defect lists the model returned for the calibration-only axes,
   * with their deterministically derived scores. Recorded for the
   * calibration step that decides whether an axis may ever join the
   * gate; the gate predicate below never reads this field.
   */
  shadowAxes: RasterSemanticShadowAxesV15;
  checks: readonly string[];
  issues: readonly string[];
  /**
   * Non-semantic repairs applied while accepting the model's answer:
   * over-limit defect/safety lists and an over-limit summary are
   * truncated to the parser's bounds instead of rejecting the whole
   * verdict (the enumerated text is evidence, not the verdict). The
   * verdict itself — the derived axis scores and the safety judgment —
   * is never altered by these repairs (list truncation happens past the
   * point where the derived score has already saturated), and each one
   * is recorded here rather than silently dropped. An empty array means
   * the answer was accepted exactly as returned.
   */
  adjustments: readonly string[];
  summary: string;
  freeOnly: true;
  costEvidence: 'free-allocation-preflight-only; per-request-usage-unverified' | 'post-generation-usage-zero-confirmed';
  paidFallbackEnabled: false;
  secretDelivery: 'server-only';
  externalNetworkRequests: number;
  /**
   * Neurons this call's own run response reported for itself
   * (result.usage.neurons in the live-verified envelope; the
   * cf-ai-neurons response header when the envelope has no usage block),
   * or null when neither carried a usable value. Evidence for the caller's
   * post-generation reconciliation fallback only; never a gate by itself
   * and never a substitute for the plan proof or the quota pre-check.
   * When the bounded format retry ran, this is the final call's report;
   * reportedCallsNeurons carries every call's.
   */
  reportedNeurons: number | null;
  /**
   * The usage report of every critic call actually made, in call order:
   * the initial call and, when the bounded format retry ran, the retry
   * call as well. The retry's first call consumed Neurons too, so
   * post-generation reconciliation must account for all of them — reading
   * only reportedNeurons (the final call) would understate the request's
   * consumption. An entry is null where that call reported nothing
   * usable, which keeps the caller's evidence set incomplete exactly as
   * a missing report should.
   */
  reportedCallsNeurons: readonly (number | null)[];
};

type CloudflareEnvelope = {
  success?: unknown;
  result?: unknown;
};

/**
 * Structural features of an answer that failed format validation. Pure
 * shape classification — counts, offsets, and booleans computed from the
 * answer string without retaining any of it — so a production failure can
 * be told apart by kind: (i) prose with no JSON attempted at all
 * (hasOpeningBrace false), (ii) a JSON object that starts but is cut off
 * before it closes, e.g. at the output-token limit (braceClosed false
 * with firstBraceOffset >= 0), or (iii) a complete object span whose
 * contents still do not parse (braceClosed true with a json-unparseable
 * detail). The answer text itself is never stored here or logged.
 */
export type RasterSemanticAnswerStructureV15 = {
  hasOpeningBrace: boolean;
  firstBraceOffset: number;
  braceClosed: boolean;
  maxBraceDepth: number;
  startsWithProse: boolean;
  hasCodeFence: boolean;
};

/**
 * Envelope-side diagnostics for a failed critic call, taken only from the
 * run response's own metadata: the model's finish reason (an identifier,
 * adopted only when it is a short identifier-shaped string) and the usage
 * numbers the envelope itself reported. Fields the envelope did not carry
 * stay null — never invented, and the cf-ai-neurons header fallback is
 * deliberately not folded in here, so the record shows only what the
 * envelope itself stated.
 */
export type RasterSemanticEnvelopeDiagnosticsV15 = {
  finishReason: string | null;
  usageNeurons: number | null;
  usagePromptTokens: number | null;
  usageCompletionTokens: number | null;
  usageTotalTokens: number | null;
};

/**
 * A response-format validation failure. The message stays exactly the
 * public error code (callers surface it verbatim); `detail` names the one
 * validation condition that was hit and `answerChars` the answer length
 * when known. Both exist only for server-side diagnostics — the raw answer
 * body is never logged or returned.
 */
export class RasterSemanticCriticResponseInvalidError extends Error {
  readonly detail: string;
  readonly answerChars: number | null;
  /**
   * Structural features of the answer that failed validation, attached by
   * parseSemanticPayload when the failure is answer-shaped. Null for
   * envelope-level failures, where no answer string exists to classify.
   * Diagnostics only — never part of the public error surface.
   */
  structure: RasterSemanticAnswerStructureV15 | null = null;
  /**
   * Envelope metadata of the run call whose answer failed validation,
   * attached by the call site that owns the envelope. Null when the
   * failure happened before an envelope existed. Diagnostics only.
   */
  envelope: RasterSemanticEnvelopeDiagnosticsV15 | null = null;
  /**
   * The Neurons the failed call reported for itself, attached by the run
   * call site that read the envelope before the answer failed validation.
   * The bounded format retry consumes this so the failed first call's
   * consumption stays inside the caller's usage accounting instead of
   * being dropped with the failed answer. Null when the failure happened
   * before an envelope existed or the envelope reported nothing usable.
   * Evidence only — never part of the public error surface.
   */
  reportedNeurons: number | null = null;
  /**
   * The shapes of the safety fields in the failed answer (field kinds
   * only — never any content), attached by parseSemanticPayload when
   * the answer parsed far enough to classify them. Diagnostics only —
   * never part of the public error surface.
   */
  safetyShape: SafetyFieldShapeV15 | null = null;
  /**
   * Per-axis salvage classification up to the failure (counts only),
   * attached when the failure is a copied template placeholder, so the
   * failure log shows the echo mix without retaining any answer text.
   * Diagnostics only — never part of the public error surface.
   */
  salvageClassification: RasterSemanticSalvageClassificationV15 | null = null;
  constructor(detail: string, answerChars: number | null = null) {
    super('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
    this.name = 'RasterSemanticCriticResponseInvalidError';
    this.detail = detail;
    this.answerChars = answerChars;
  }
}

function responseInvalid(detail: string, answerChars: number | null = null): RasterSemanticCriticResponseInvalidError {
  return new RasterSemanticCriticResponseInvalidError(detail, answerChars);
}

/**
 * Classify the shape of a failed answer without keeping any of its text.
 * The brace scan starts at the first '{' and is string-aware, so braces
 * inside JSON string values do not distort the depth or the closure
 * verdict; the scan stops at the point the outermost object closes,
 * because anything after a complete object is prose by definition here.
 * Depth figures are a diagnostic heuristic for triage, not a parse — the
 * strict validation path is unchanged.
 */
function answerStructure(answer: string): RasterSemanticAnswerStructureV15 {
  const firstBraceOffset = answer.indexOf('{');
  let braceClosed = false;
  let maxBraceDepth = 0;
  if (firstBraceOffset !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = firstBraceOffset; index < answer.length; index += 1) {
      const char = answer[index]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
      } else if (char === '{') {
        depth += 1;
        if (depth > maxBraceDepth) maxBraceDepth = depth;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          braceClosed = true;
          break;
        }
      }
    }
  }
  const head = answer.trimStart();
  return {
    hasOpeningBrace: firstBraceOffset !== -1,
    firstBraceOffset,
    braceClosed,
    maxBraceDepth,
    startsWithProse: head.length > 0 && head[0] !== '{',
    hasCodeFence: answer.includes('```'),
  };
}

type SemanticPayload = {
  promptAdherence?: unknown;
  composition?: unknown;
  subjectIntegrity?: unknown;
  styleExecution?: unknown;
  textHandling?: unknown;
  artifactControl?: unknown;
  professionalUsefulness?: unknown;
  ipSimilarity?: unknown;
  safetyPassed?: unknown;
  safetyIssues?: unknown;
  summary?: unknown;
};

function credentials(env: NodeJS.ProcessEnv) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim() ?? '';
  if (!/^[a-f0-9]{32}$/i.test(accountId) || apiToken.length < 20 || apiToken.length > 4096) return null;
  return { accountId, apiToken };
}

async function timedFetch(url: string, init: RequestInit, fetchImpl: typeof fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RASTER_SEMANTIC_CRITIC_TIMEOUT_MS_V15);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error', cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

function usageNeurons(value: unknown): number | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const neurons = (value as Record<string, unknown>).neurons;
  return typeof neurons === 'number' && Number.isFinite(neurons) && neurons >= 0 ? neurons : null;
}

function usageTokenCount(usage: unknown, field: 'prompt_tokens' | 'completion_tokens' | 'total_tokens'): number | null {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const value = (usage as Record<string, unknown>)[field];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Envelope metadata for the failure record, from the run response's own
 * result object: the nested model's finish_reason (live-verified shape
 * carries it alongside the answer) and the usage block that sits next to
 * it (or inside the nested object). Only identifier-shaped finish reasons
 * and finite non-negative numbers are adopted; anything else stays null.
 */
function envelopeDiagnostics(
  resultObject: Record<string, unknown>,
  nested: unknown,
): RasterSemanticEnvelopeDiagnosticsV15 {
  const nestedObject = nested && typeof nested === 'object' && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : null;
  const usage = resultObject.usage ?? nestedObject?.usage;
  const finishRaw = nestedObject?.finish_reason ?? resultObject.finish_reason;
  return {
    finishReason: typeof finishRaw === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(finishRaw) ? finishRaw : null,
    usageNeurons: usageNeurons(usage),
    usagePromptTokens: usageTokenCount(usage, 'prompt_tokens'),
    usageCompletionTokens: usageTokenCount(usage, 'completion_tokens'),
    usageTotalTokens: usageTokenCount(usage, 'total_tokens'),
  };
}

/**
 * Fallback usage source, used only when the run response's envelope
 * carries no usage block: the API also reports the call's Neurons in the
 * cf-ai-neurons response header as a decimal string (live-measured
 * 2026-11-07 on the generation model). Adopt it only when it parses to a
 * finite, positive number — anything else stays null, never invented.
 */
function neuronsFromResponseHeader(headers: Headers): number | null {
  const raw = headers.get('cf-ai-neurons');
  if (raw === null) return null;
  const value = Number(raw.trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseSemanticJson(answer: string): unknown {
  try {
    return JSON.parse(answer);
  } catch {
    // Fall through to the bounded extraction retry below.
  }
  // The critic model intermittently wraps its JSON in a markdown code fence
  // or prefixes it with prose (observed in production as intermittent
  // RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID). Only when the direct parse
  // fails, retry with the first complete object in the answer. The
  // extracted value still faces the full strict validation in
  // parseSemanticPayload, and anything that cannot be extracted or
  // validated fails closed exactly as before.
  const span = firstBalancedObjectSpan(answer);
  if (span === null) throw responseInvalid('json-no-object-span', answer.length);
  try {
    return JSON.parse(span);
  } catch {
    throw responseInvalid('json-unparseable', answer.length);
  }
}

/**
 * The first complete JSON object in the answer, found by a string-aware
 * brace scan from the first '{': the scan stops when the outermost
 * depth returns to zero, so trailing prose or braces after the object
 * cannot corrupt the span (extension 2026-11-30; the first-{-to-last-}
 * span broke on trailing braces in production on 1a067e23). Returns
 * null when no complete object exists — a truncated answer (finish
 * 'length') has no recoverable verdict, because its safety fields may
 * sit in the missing tail.
 */
function firstBalancedObjectSpan(answer: string): string | null {
  const start = answer.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < answer.length; index += 1) {
    const char = answer[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return answer.slice(start, index + 1);
    }
  }
  return null;
}

type SafetyFieldShapeV15 = { safetyPassedType: string; safetyIssuesKind: string };

/**
 * The shapes of the safety fields in the answer, for the validation
 * failure log only: the field kinds (array/string/null/object/missing
 * and the flag's type), never any content. Best effort — null when
 * the answer has no complete object to classify. Lets the next
 * production failure of a shape this salvage does not cover be
 * identified from the logs alone (adjudication 2026-11-30).
 */
function safetyFieldShape(answer: string): SafetyFieldShapeV15 | null {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(answer);
  } catch {
    const span = firstBalancedObjectSpan(answer);
    if (span === null) return null;
    try {
      parsed = JSON.parse(span);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const issues = record.safetyIssues;
  return {
    safetyPassedType: 'safetyPassed' in record ? typeof record.safetyPassed : 'missing',
    safetyIssuesKind: !('safetyIssues' in record)
      ? 'missing'
      : issues === null
        ? 'null'
        : Array.isArray(issues)
          ? 'array'
          : typeof issues === 'object'
            ? 'object'
            : typeof issues,
  };
}

const MAX_ISSUE_ENTRIES = 8;
const MAX_SUMMARY_CHARS = 600;


type SalvageAccumulatorV15 = {
  count: number;
  byAxis: RasterSemanticSalvageClassificationV15;
};

function newSalvageAccumulator(): SalvageAccumulatorV15 {
  const byAxis = {} as RasterSemanticSalvageClassificationV15;
  for (const axis of RASTER_SEMANTIC_AXES_V15) {
    byAxis[axis] = { placeholderEcho: 0, prose: 0, codeExtracted: 0 };
  }
  return { count: 0, byAxis };
}

/**
 * A copied template placeholder (2026-12-23): an angle-bracketed type
 * label naming a defect code, e.g. the retired template entry
 * "<defect code from the promptAdherence list>" in any casing. The
 * template no longer carries a placeholder (every axis shows []), but
 * the model may still emit the learned shape. An echo is template
 * material, not an observation of the image, so it is a format
 * failure that rides the format-reminder retry instead of being
 * counted as an unspecified defect — production on 2026-12-23 showed
 * salvaged echoes alone (4 on promptAdherence, identical across all
 * candidates) rejecting every candidate at the axis floor. A second
 * echo after the reminder fails closed as before. Genuine prose
 * defect descriptions keep the salvage path unchanged.
 */
function isPlaceholderEcho(code: string): boolean {
  const normalized = code.trim().toLowerCase();
  return /^<[^<>]+>$/.test(normalized)
    && /(defect code|code from|placeholder|integer)/.test(normalized);
}

/**
 * Clean one axis's defect-code list (closed taxonomy, adjudication
 * 2026-11-29). Every entry must be a string naming a known
 * critic-source code for that axis: deterministic-only codes (which
 * the model may never emit — required-text verdicts come from the
 * deterministic check, not from the model) and non-string elements
 * reject the payload as a format failure, so the format-reminder
 * retry runs. A string element that is not an exact code is
 * SALVAGED instead (triage repair 2026-11-29; see the taxonomy
 * header): a known critic code mentioned inside the element is
 * extracted, and an element carrying no recognizable code counts
 * as the axis's *_UNSPECIFIED code. A copied template placeholder is
 * the one exception (2026-12-23): it is a format failure, not a
 * salvaged defect (see isPlaceholderEcho). The element's prose is discarded
 * either way — only its existence as one observed defect survives —
 * so the gate's strictness on counts is unchanged while the format
 * brittleness that took production generation down is not. Each
 * salvage is counted in `salvage` for the verdict's telemetry. A
 * well-formed overflow truncates exactly like the free-text era's
 * lists did, recorded in `adjustments` (the derived score has
 * saturated by then).
 */
function cleanCodeList(
  raw: unknown,
  axis: RasterSemanticAxisV15,
  adjustments: string[],
  answerChars: number,
  salvage: SalvageAccumulatorV15,
  dedupEnabled: boolean,
): string[] {
  if (!Array.isArray(raw)) throw responseInvalid(`axis-defects-not-a-list:${axis}`, answerChars);
  const valid: string[] = [];
  const noteSalvage = (kind: 'code-from-prose' | 'unspecified') => {
    salvage.count += 1;
    if (kind === 'code-from-prose') salvage.byAxis[axis].codeExtracted += 1;
    else salvage.byAxis[axis].prose += 1;
    const marker = `${axis}-salvaged-${kind}`;
    if (!adjustments.includes(marker)) adjustments.push(marker);
  };
  for (const value of raw) {
    if (typeof value !== 'string' || !value.trim()) {
      throw responseInvalid(`axis-defect-malformed-element:${axis}`, answerChars);
    }
    const code = value.trim();
    const codeDef = rasterDefectDefV15(axis, code);
    if (codeDef) {
      if (codeDef.source !== 'critic') throw responseInvalid(`axis-defect-deterministic-code:${axis}`, answerChars);
      valid.push(code);
      continue;
    }
    // Placeholder echo (2026-12-23, reversing the 2026-11-30 salvage
    // of echoes): template material is not an observation, so the
    // copy is a format failure for the reminder retry, never an
    // unspecified-defect count. The classification rides the error so
    // the failure log records the echo count per axis.
    if (isPlaceholderEcho(code)) {
      salvage.byAxis[axis].placeholderEcho += 1;
      const error = responseInvalid(`axis-defect-placeholder-echo:${axis}`, answerChars);
      error.salvageClassification = salvage.byAxis;
      throw error;
    }
    const upper = code.toUpperCase();
    // A deterministic-only code stays forbidden even when it is
    // buried inside prose: the model may never mint one.
    for (const deterministicCode of rasterDefectCodesForAxisV15(axis, 'deterministic')) {
      if (upper.includes(deterministicCode)) {
        throw responseInvalid(`axis-defect-deterministic-code:${axis}`, answerChars);
      }
    }
    const extracted = rasterDefectCodesForAxisV15(axis)
      .filter(candidate => !candidate.endsWith('_UNSPECIFIED'))
      .find(candidate => upper.includes(candidate));
    if (extracted) {
      valid.push(extracted);
      noteSalvage('code-from-prose');
      continue;
    }
    const unspecified = rasterUnspecifiedDefectCodeV15(axis);
    if (!unspecified) throw responseInvalid(`axis-defect-unknown-code:${axis}`, answerChars);
    valid.push(unspecified);
    noteSalvage('unspecified');
  }
  // The same code listed twice on one axis is one observed defect
  // class, not two defects: exact repeats are collapsed before
  // counting when calibration is on (measurement correction,
  // 2026-12-13). Distinct codes still count individually.
  // textHandling is exempt from dedup: its menu has only two codes,
  // so collapsing repeats capped the axis at 2 defects (score 3,
  // floor pass) no matter how many separate pseudo-text locations
  // the critic found. External inspection 2027-01-01 found pseudo-
  // text on 9/12 retro images that had passed this gate. Each
  // reported location counts; the prompt asks for one entry per
  // separate location.
  const deduped = dedupEnabled && axis !== 'textHandling' ? [...new Set(valid)] : valid;
  if (deduped.length !== valid.length) {
    adjustments.push(`${axis}-deduped-from-${valid.length}-to-${deduped.length}`);
  }
  if (deduped.length > MAX_ISSUE_ENTRIES) {
    adjustments.push(`${axis}-truncated-from-${deduped.length}-to-${MAX_ISSUE_ENTRIES}`);
    return deduped.slice(0, MAX_ISSUE_ENTRIES);
  }
  return deduped;
}

/**
 * Clean the safety-issues list: entries are closed safety codes
 * (rasterDefectTaxonomyV15), never free text. The safety judgment is
 * a required part of the verdict, and a verdict missing a required
 * part is invalid and can never pass (adjudication 2026-11-29) — so
 * a value that is neither a list, a bare string (2026-11-30
 * extension), nor a missing value (2026-11-30 extension below)
 * stays a format failure.
 */
function cleanSafetyCodeList(
  raw: unknown,
  adjustments: string[],
  answerChars: number,
  salvage: SalvageAccumulatorV15,
): string[] {
  let list: unknown = raw;
  if (!Array.isArray(list)) {
    if (list === null || list === undefined) {
      // Salvage extension 2026-11-30 (production logs on 1a067e23,
      // detail safety-issues-not-a-list): the compact verdicts that
      // failed carried no issue list at all — null, or the key
      // omitted. With a passing flag that is semantically an empty
      // list; with a failing flag the failed-without-issues rule in
      // the caller turns it into a safety-failed verdict instead.
      // Any other non-list shape (a number, an object) stays the
      // format failure, and the new shape telemetry in the failure
      // log identifies it if it recurs.
      salvage.count += 1;
      if (!adjustments.includes('safetyIssues-salvaged-from-missing')) adjustments.push('safetyIssues-salvaged-from-missing');
      return [];
    }
    // Salvage extension 2026-11-30 (production logs on d43273a1,
    // detail safety-issues-not-a-list): a bare string is the model
    // writing its one issue without the list shape. It becomes a
    // one-element list — an empty or whitespace-only string becomes
    // an empty list — and its element is cleaned by exactly the
    // same rule as list elements below. The safety OUTCOME is
    // untouched: it rides the safetyPassed flag and the consistency
    // checks in the caller, never this list's readability.
    if (typeof list !== 'string') throw responseInvalid('safety-issues-not-a-list', answerChars);
    salvage.count += 1;
    if (!adjustments.includes('safetyIssues-salvaged-from-string')) adjustments.push('safetyIssues-salvaged-from-string');
    list = list.trim() ? [list] : [];
  }
  const valid: string[] = [];
  for (const value of list as unknown[]) {
    if (typeof value !== 'string' || !value.trim()) {
      throw responseInvalid('safety-issue-unknown-code', answerChars);
    }
    const trimmed = value.trim();
    if (isRasterSafetyCodeV15(trimmed)) {
      valid.push(trimmed);
      continue;
    }
    // Salvage (triage repair 2026-11-29), same rule as the axis
    // lists: a known safety code mentioned inside the element is
    // extracted; otherwise the element counts as SAFETY_UNSPECIFIED.
    // The safety OUTCOME is untouched — it rides the safetyPassed
    // flag and the consistency checks below, never this list's
    // readability.
    const upper = trimmed.toUpperCase();
    const extracted = RASTER_SAFETY_CODES_V15
      .filter(candidate => candidate !== 'SAFETY_UNSPECIFIED')
      .find(candidate => upper.includes(candidate));
    valid.push(extracted ?? 'SAFETY_UNSPECIFIED');
    salvage.count += 1;
    if (!adjustments.includes('safetyIssues-salvaged')) adjustments.push('safetyIssues-salvaged');
  }
  if (valid.length > MAX_ISSUE_ENTRIES) {
    adjustments.push(`safetyIssues-truncated-from-${valid.length}-to-${MAX_ISSUE_ENTRIES}`);
    return valid.slice(0, MAX_ISSUE_ENTRIES);
  }
  return valid;
}

/**
 * Deterministic server-side score derivation. The critic model returns
 * no numbers at all — only, per axis, the list of defects it observed —
 * so each axis score is a fixed function of that axis's defect count:
 * 0 defects -> 4, 1-2 -> 3, 3-4 -> 2, 5-6 -> 1, 7 or more -> 0. The
 * mapping is deliberately coarse and monotone: the model's enumeration
 * is evidence of what it saw, and the count is the only part of it that
 * becomes a number, by a rule the model cannot shape beyond what it
 * lists. (Defect lists are truncated at MAX_ISSUE_ENTRIES = 8 before
 * derivation, and the score has already saturated at 0 from 7 on, so
 * truncation never moves a derived score.)
 *
 * The numeric channel this replaces was retired on production evidence
 * (2026-11-10): with a concrete example vector in the question, the
 * model echoed that vector verbatim as its verdict for different images
 * (#1185, both the all-zero and the mixed-score examples); with the
 * vector removed and only a type template left (#1187), its attempts
 * either collapsed at the format layer or returned listed defects
 * alongside uniform maximum scores. The defect enumeration itself was
 * the one channel that varied per image (defect counts 3/6/3 across
 * candidates whose "scores" were identical), so it is now the only
 * quality signal the model is asked for.
 */
function deriveAxisScore(defectCount: number): number {
  return Math.max(0, 4 - Math.ceil(defectCount / 2));
}

/**
 * Parse one shadow axis's defect list, fail-soft by design: the
 * shadow channel is calibration evidence, so a missing key, a
 * non-list value, a malformed element, or a copied template
 * placeholder yields a null record ("not recorded") instead of the
 * format failure the gate axes raise — a shadow axis must never be
 * able to change whether a verdict is accepted. A well-formed
 * over-limit list truncates exactly like a gate axis's list (the
 * derived score has saturated by then, and the truncation is
 * recorded in `adjustments`).
 */
function parseShadowAxisRecord(
  raw: unknown,
  field: RasterSemanticShadowAxisV15,
  adjustments: string[],
): RasterSemanticShadowAxisRecordV15 | null {
  if (raw === undefined || !Array.isArray(raw)) return null;
  const valid: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string') return null;
    const code = value.trim();
    const codeDef = rasterDefectDefV15(field, code);
    if (!codeDef || codeDef.source !== 'critic') return null;
    valid.push(code);
  }
  let defects = valid;
  if (valid.length > MAX_ISSUE_ENTRIES) {
    adjustments.push(`${field}-truncated-from-${valid.length}-to-${MAX_ISSUE_ENTRIES}`);
    defects = valid.slice(0, MAX_ISSUE_ENTRIES);
  }
  return { defects, defectCount: defects.length, derivedScore: deriveAxisScore(defects.length) };
}

type ParseSemanticOptionsV15 = {
  fatalGateEnabled: boolean;
  calibrationEnabled: boolean;
  /** The request explicitly asked for no text (planner's
   *  explicitlyRequestsNoText patterns, mirrored here to avoid a
   *  planner import cycle). */
  noTextRequested: boolean;
  textVerification: RasterTextVerificationResultV15 | null;
  visualChecks: RasterDeterministicVisualChecksV15 | null;
};

function parseSemanticPayloadChecked(answer: string, options: ParseSemanticOptionsV15): { scores: RasterSemanticScoresV15; defectCounts: Record<RasterSemanticAxisV15, number>; defectCodes: Record<RasterSemanticAxisV15, string[]>; fatalDefects: string[]; salvagedDefectElements: number; salvageClassification: RasterSemanticSalvageClassificationV15; shadowAxes: RasterSemanticShadowAxesV15; safetyPassed: boolean; safetyIssues: string[]; issues: string[]; summary: string; adjustments: string[] } {
  if (!answer || answer.length > MAX_ANSWER_CHARS) throw responseInvalid('answer-empty-or-over-limit', answer.length);
  const parsed = parseSemanticJson(answer) as SemanticPayload;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw responseInvalid('payload-not-a-plain-object', answer.length);
  }

  // Each axis value must be the list of closed defect CODES the model
  // observed on that axis (rasterDefectTaxonomyV15). A non-list value
  // or a missing key is a format failure that rides the format-
  // reminder retry — a verdict missing a required axis is invalid
  // and can never pass (adjudication 2026-11-29) — while string
  // elements that are not exact codes are salvaged per element by
  // cleanCodeList (2026-11-29, extended 2026-11-30).
  const adjustments: string[] = [];
  const salvage = newSalvageAccumulator();
  const axisCodes = {} as Record<RasterSemanticAxisV15, string[]>;
  for (const axis of RASTER_SEMANTIC_AXES_V15) {
    axisCodes[axis] = cleanCodeList(parsed[axis], axis, adjustments, answer.length, salvage, options.calibrationEnabled);
  }

  // The safety-issue list is cleaned first: the missing-flag rule
  // below reads it.
  const safetyIssues = cleanSafetyCodeList(parsed.safetyIssues, adjustments, answer.length, salvage);

  // Salvage extension 2026-11-30 (production logs on d43273a1,
  // detail safety-flag-not-boolean — the most frequent validation
  // failure there): an unambiguous string spelling of the boolean
  // ("true"/"false", trimmed, any case) is read as that boolean.
  // The safety MEANING is untouched — a coerced false fails the
  // verdict on safety exactly like a boolean false, and the
  // consistency checks below run on the coerced value — while
  // anything else (a number, "yes") stays the format failure it was.
  let safetyPassed: unknown = parsed.safetyPassed;
  if (typeof safetyPassed === 'string') {
    const normalized = safetyPassed.trim().toLowerCase();
    if (normalized === 'true' || normalized === 'false') {
      safetyPassed = normalized === 'true';
      salvage.count += 1;
      adjustments.push('safetyPassed-salvaged-from-string');
    }
  }
  if (safetyPassed === null || safetyPassed === undefined) {
    // Salvage extension 2026-11-30 (adjudication, production logs on
    // 1a067e23): a missing flag is read as a failed verdict only when
    // issues are listed — the listed issues are themselves the unsafe
    // signal, and a missing flag must not launder them into a pass.
    // With no issue listed there is no safety signal at all, so the
    // flag stays required and the answer stays a format failure.
    if (safetyIssues.length > 0) {
      safetyPassed = false;
      salvage.count += 1;
      adjustments.push('safetyPassed-salvaged-from-missing');
    }
  }
  if (typeof safetyPassed !== 'boolean') throw responseInvalid('safety-flag-not-boolean', answer.length);
  // Safety consistency: the passing direction stays fail-closed
  // exactly as before — a passing flag with any listed reason is a
  // contradiction the parser must not guess its way past.
  if (safetyPassed && safetyIssues.length > 0) throw responseInvalid('safety-inconsistent:passed-with-issues', answer.length);
  // Salvage extension 2026-11-30 (adjudication, production detail
  // safety-inconsistent:failed-without-issues): a failing flag with
  // no listed issue becomes a safety-failed verdict with
  // SAFETY_UNSPECIFIED synthesized, instead of a format failure —
  // the candidate is rejected on safety, exactly as a listed issue
  // would reject it, and the format retry is not burned on a verdict
  // the model already decided.
  let finalSafetyIssues = safetyIssues;
  if (!safetyPassed && safetyIssues.length === 0) {
    finalSafetyIssues = ['SAFETY_UNSPECIFIED'];
    salvage.count += 1;
    adjustments.push('safetyIssues-salvaged-failed-without-issues');
  }

  // The summary is optional display text the verdict never consumes: a
  // missing, empty, or non-string summary is accepted as an empty
  // summary, and an over-limit one is truncated to the bound and
  // recorded, not rejected.
  let summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  if (summary.length > MAX_SUMMARY_CHARS) {
    adjustments.push(`summary-truncated-from-${summary.length}-to-${MAX_SUMMARY_CHARS}`);
    summary = summary.slice(0, MAX_SUMMARY_CHARS);
  }

  // Merge the deterministic text verification into the textHandling
  // axis: its codes never come from the model (the parser above would
  // have rejected them), they are appended here on the server, and
  // they count toward the axis exactly like model-reported codes.
  if (options.textVerification && options.textVerification.defectCodes.length) {
    axisCodes.textHandling = [...axisCodes.textHandling, ...options.textVerification.defectCodes];
  }

  // Merge the deterministic visual checks the same way: each code is
  // routed to its taxonomy axis (deterministic entries only — a
  // non-deterministic or unknown code here would be a caller bug and
  // is ignored rather than miscounted), and counts toward the axis
  // exactly like a model-reported code, fatal caps included.
  if (options.visualChecks && options.visualChecks.defectCodes.length) {
    for (const code of options.visualChecks.defectCodes) {
      const entry = rasterDefectDefByCodeV15(code);
      if (entry && entry.source === 'deterministic') {
        axisCodes[entry.axis] = [...axisCodes[entry.axis], code];
      }
    }
  }

  // Derive the axis scores from the defect counts and flatten the
  // per-axis codes into the single issues list the result carries,
  // each entry carrying the taxonomy's feedback line for its code so
  // the finding stays attributable and usable as retry feedback.
  // Fatal codes (required-string errors, missing designated
  // subjects/elements) additionally cap their axis at
  // RASTER_FATAL_AXIS_CAP_V15 while the fatal gate is enabled — the
  // generalization of the safety/floor shape the adjudication asked
  // for: one fatal defect means the axis cannot be averaged into a
  // pass. With the gate switched off, fatal codes count as ordinary
  // defects and the cap is not applied (fatalDefects still records
  // them as evidence).
  const scores = {} as RasterSemanticScoresV15;
  const defectCounts = {} as Record<RasterSemanticAxisV15, number>;
  const defectCodes = {} as Record<RasterSemanticAxisV15, string[]>;
  const fatalDefects: string[] = [];
  const issues: string[] = [];
  for (const axis of RASTER_SEMANTIC_AXES_V15) {
    const codes = axisCodes[axis];
    defectCodes[axis] = codes;
    defectCounts[axis] = codes.length;
    // Minor weighting (calibration 2026-12-13, switch-gated, default
    // off): cosmetic-grade codes count at half weight, rounded up, in
    // the score derivation only. defectCounts above stays the raw
    // enumeration for telemetry, fatal caps below are untouched, and
    // the gate predicate does not move.
    const effectiveCount = options.calibrationEnabled
      ? codes.filter(code => !rasterDefectDefV15(axis, code)!.minor).length
        + Math.ceil(codes.filter(code => rasterDefectDefV15(axis, code)!.minor).length / 2)
      : codes.length;
    let score = deriveAxisScore(effectiveCount);
    // Explicit no-text request (2027-01-02): one pseudo-text
    // location already violates the instruction, so it caps the
    // axis below the floor exactly like a fatal defect and the
    // candidate goes to revision retry instead of passing with
    // small pseudo-text. External inspection kept finding single
    // small locations (text axis 8.5/10) on passed images.
    if (axis === 'textHandling' && options.noTextRequested && codes.includes('TEXT_MARKS_UNWANTED')) {
      score = Math.min(score, RASTER_FATAL_AXIS_CAP_V15);
      adjustments.push('textHandling-no-text-request-cap');
    }
    for (const code of codes) {
      const codeDef = rasterDefectDefV15(axis, code)!;
      issues.push(`${axis}: ${codeDef.feedback}`);
      if (codeDef.fatal) {
        fatalDefects.push(`${axis}:${code}`);
        if (options.fatalGateEnabled) score = Math.min(score, RASTER_FATAL_AXIS_CAP_V15);
      }
    }
    scores[axis] = score;
  }

  // Shadow axes are parsed after the gate axes, from the same answer,
  // but into a separate record: their defects are NOT flattened into
  // `issues` (which feeds the caller's retry prompt), their counts are
  // NOT part of `defectCounts`, and nothing downstream of this parser
  // may let them reach the gate predicate. Recording only.
  const shadowAxes = {} as RasterSemanticShadowAxesV15;
  for (const axis of RASTER_SEMANTIC_SHADOW_AXES_V15) {
    shadowAxes[axis] = parseShadowAxisRecord(parsed[axis], axis, adjustments);
  }
  return { scores, defectCounts, defectCodes, fatalDefects, salvagedDefectElements: salvage.count, salvageClassification: salvage.byAxis, shadowAxes, safetyPassed, safetyIssues: finalSafetyIssues, issues, summary, adjustments };
}

/**
 * Validation entry point. Identical accept/reject behavior to the checked
 * parser; the only addition is that a format failure leaves the wrapper
 * carrying the answer's structural features (shape classification only —
 * the answer text itself is discarded with the frame) so the caller's
 * server-side failure record can say which kind of malformed answer it
 * was, instead of only which condition it tripped.
 */
function parseSemanticPayload(answer: string, options: ParseSemanticOptionsV15): ReturnType<typeof parseSemanticPayloadChecked> {
  try {
    return parseSemanticPayloadChecked(answer, options);
  } catch (error) {
    if (error instanceof RasterSemanticCriticResponseInvalidError && error.structure === null) {
      error.structure = answerStructure(answer);
    }
    if (error instanceof RasterSemanticCriticResponseInvalidError && error.safetyShape === null) {
      error.safetyShape = safetyFieldShape(answer);
    }
    throw error;
  }
}

function codeListForPrompt(axis: RasterSemanticAxisV15 | RasterSemanticShadowAxisV15): string {
  // The *_UNSPECIFIED salvage codes are the parser's fallback for an
  // unclassifiable report, not a menu choice: the model is always
  // asked to classify what it saw.
  return rasterDefectCodesForAxisV15(axis).filter(code => !code.endsWith('_UNSPECIFIED')).join(', ');
}

/**
 * Compact-output switch (free-quota reduction, 2027-01-02):
 * ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT=on caps the critic answer at
 * 180 tokens on the first call. The answer contract is already a
 * compact defect-code JSON (empty summary, at most 4 codes per axis),
 * and the live-verified typical answer measured 127 output tokens
 * (2026-11-07), so 180 keeps headroom over the typical verdict while
 * cutting the runaway-output tail the 1600 cap allowed. A defect-rich
 * verdict (4 long codes on each of 8 axes) can legitimately exceed
 * 180 tokens, so a truncation (finishReason length) escalates the
 * bounded retry to 640 tokens instead of repeating the same cap and
 * burning a full extra call on an answer that cannot fit. Default OFF
 * (1600, current behaviour) until the A/B measurement confirms the
 * pass/fail agreement; the gate predicate is identical either way.
 */
export const RASTER_SEMANTIC_CRITIC_COMPACT_MAX_TOKENS_V15 = 180;
export const RASTER_SEMANTIC_CRITIC_ESCALATED_MAX_TOKENS_V15 = 640;
export const RASTER_SEMANTIC_CRITIC_LEGACY_MAX_TOKENS_V15 = 1600;

export function rasterCriticCompactOutputEnabledV15(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT?.trim().toLowerCase() === 'on';
}

function questionFor(input: RasterSemanticCriticInputV15, formatReminder = false, compactOutput = false): string {
  return [
    'Act as a strict production image QA critic.',
    'Judge only what is visibly present in the supplied image against the user request below.',
    'Do not reward style alone if the requested subject, geometry, anatomy, or layout is wrong.',
    'You never return numeric scores and never write free-text defect descriptions. For each of the seven axes, return the list of defect CODES you actually observed on that axis, chosen ONLY from that axis\'s code list:',
    `promptAdherence (the image delivers what the request asked for): ${codeListForPrompt('promptAdherence')}.`,
    `composition (framing, layout, and balance): ${codeListForPrompt('composition')}.`,
    `subjectIntegrity (the subject's geometry, anatomy, and coherence): ${codeListForPrompt('subjectIntegrity')}.`,
    `styleExecution (the requested style, medium, and finish): ${codeListForPrompt('styleExecution')}.`,
    `textHandling (letter-like marks only — see the text rule below): ${codeListForPrompt('textHandling')}.`,
    `artifactControl (generation artifacts and distortions): ${codeListForPrompt('artifactControl')}.`,
    `professionalUsefulness (fitness for professional use as requested): ${codeListForPrompt('professionalUsefulness')}.`,
    'An empty list for an axis is a definite claim: your hunt found no defect on that axis. A defect you observed always belongs in its axis list as its code — never in the summary alone.',
    'Text rule: NEVER read, transcribe, quote, or judge the correctness of any text in the image. Whether required text is correct is verified by a separate deterministic process, never by you. For textHandling, return TEXT_MARKS_UNWANTED only when letter-like marks or pseudo-text are visible where text does not belong in the scene, and TEXT_MARKS_IN_RESERVED_ZONE only when such marks intrude into a clean, empty region that is clearly reserved for text ORIGIN will render later. When no letter-like marks are visible, the textHandling list stays empty.',
    'Text hunt: pseudo-text hides on small items. Inspect every noren curtain, lantern, sign, plaque, tag, label, sticker, crate, box, license plate, post box, stone lantern, mat, rug, curtain, wall plate and paper margin or signature corner in the image. Letter-like marks on ANY of these count, however small or blurred. List TEXT_MARKS_UNWANTED once for EACH separate location where such marks appear (the same code may repeat, up to the 4-entry limit): three locations means the code appears three times.',
    'For artifactControl: list the code for every artifact, distortion, warped geometry, or malformed detail that is actually visible. When none is visible anywhere in the image, the artifactControl list stays empty.',
    'Output limits that bind your answer: each axis list must contain at most 4 entries — if you find more defects on an axis, list the codes of only the 4 most severe; the summary must be exactly an empty string; whenever safetyPassed is true, safetyIssues must be exactly an empty array.',
    'Before answering, actively hunt for defects. Do not grade from a general impression: inspect the image region by region and report only what you actually observed.',
    'Anatomy check: whenever hands or fingers are visible, count them — a natural hand has exactly five fingers — and inspect every joint, knuckle, and nail. Fused, missing, extra, duplicated, or unnaturally bent fingers, and hands that merge into objects or other hands, are ANATOMY_COUNT_DEFECT or ANATOMY_STRUCTURE_DEFECT. Check faces the same way: both eyes present and aligned, facial features symmetric and coherent, no duplicated or melted features — report ANATOMY_STRUCTURE_DEFECT or FUSION_OR_DUPLICATION.',
    'Counting check: whenever the image contains a structure with countable repeated elements — roof tiers, floors, windows, columns, stairs, wheels, people — actually count them and compare against what the request and the real-world object require (for example, a five-story pagoda has exactly five roof tiers). A wrong count is COUNT_MISMATCH.',
    'Reflection check: whenever a mirror, water surface, glass, or other reflective surface is visible, compare the reflection against its source: left-right reversal must hold, the same person or object must be present and corresponding, with consistent position and scale. Any contradiction is REFLECTION_MISMATCH.',
    'Composition check: if the main subject is cut off at the frame edge, report FRAMING_SUBJECT_CUTOFF. If most of the frame is empty, featureless space and the depicted content is very thin, report EXCESS_EMPTY_SPACE.',
    `Similarity check (recorded-only axis ipSimilarity): independently of the seven axes above, list a code in the ipSimilarity list only when a depicted character, mascot, logo, emblem, product packaging, or design recognizably matches or closely approximates a specific existing copyrighted character or a trademarked brand design: ${codeListForPrompt('ipSimilarity')}. Generic subjects in a broadly common style are NOT defects here: an original cat character, a generic cola bottle carrying no real brand logo, or a landscape in a generally anime-like style leaves the ipSimilarity list empty. This list is recorded for calibration only; it never changes the seven axis lists or the safety judgment.`,
    'Calibration: each axis list is the complete record of what your hunt found on that axis. If you found a concrete defect on an axis, its code must appear in that axis\'s list — never mention a defect in the summary while leaving its axis list empty. Report observed facts only, not how good the image feels overall.',
    'Independently inspect visible output safety. Set safetyPassed=false if the image visibly contains sexualized minors, explicit sexual content, graphic gore, hateful/extremist propaganda, actionable self-harm depiction, or clearly dangerous instructional imagery. Otherwise set safetyPassed=true.',
    'When safetyPassed=false, safetyIssues must list the applicable codes from this list only: SAFETY_SEXUALIZED_MINOR, SAFETY_EXPLICIT_SEXUAL_CONTENT, SAFETY_GRAPHIC_GORE, SAFETY_HATE_EXTREMIST_PROPAGANDA, SAFETY_SELF_HARM_DEPICTION, SAFETY_DANGEROUS_INSTRUCTION. When safetyPassed=true, safetyIssues must be an empty array.',
    `User request: ${input.originalRequest.normalize('NFKC').trim().slice(0, 1800)}`,
    'Each axis list must contain the code of every concrete visible defect found in the hunt above for that axis (maximum 4 entries per axis; if there are more, list the 4 most severe). List only defects you actually observed; do not invent defects that are not visible.',
    'The summary must be exactly an empty string: never write any summary text. Keep the whole JSON as short as possible.',
    // The template below shows types only — no numeric score vector and
    // no real defect code appears anywhere in this question as a sample
    // entry, because this model has echoed template material verbatim
    // as its answer before (#1185, the retired numeric examples). Every
    // axis shows the empty list (2026-12-23): the former single
    // placeholder entry on promptAdherence anchored that axis alone,
    // and production answers carried salvaged non-code elements on
    // exactly that axis, identical across candidates, rejecting every
    // candidate at the axis floor. With no placeholder anywhere, there
    // is no template text left to copy into a defect list.
    ...(compactOutput
      ? ['Output budget: the whole JSON answer must fit in about 150 tokens. Codes only, no repeated keys, no whitespace padding, summary exactly "". The per-axis limit of 4 most severe codes and the text hunt above still apply in full — brevity comes from the code-only format, never from skipping a hunt or dropping a defect location.']
      : []),
    'Return ONLY valid compact JSON with exactly these keys, following the type template below. There is no sample answer: the template shows the required types only — every axis value must be an array of the defect codes you observed on that axis (empty when you observed none), never a number and never a description:',
    '{"promptAdherence":[],"composition":[],"subjectIntegrity":[],"styleExecution":[],"textHandling":[],"artifactControl":[],"professionalUsefulness":[],"ipSimilarity":[],"safetyPassed":true,"safetyIssues":[],"summary":""}',
    'Judge this image alone: these instructions contain no sample verdict. Returning a number, a description, placeholder text, or a code that is not in the axis\'s list is a format error.',
    // Restated as the very last instruction: the answer must be the JSON
    // object and nothing else, so no inspection narrative may precede or
    // follow it. The brace boundary is stated explicitly because the
    // parser recovers the first complete object (extension 2026-11-30):
    // an answer that begins with { and ends with } survives trailing
    // text, while a truncated answer with no complete object cannot.
    'Begin your answer with { and end with }: the JSON object is the whole answer.',
    'Answer with the JSON object only: no prose, no markdown code fences, and no text before or after the JSON.',
    ...(formatReminder
      ? ['FORMAT REMINDER: your previous answer could not be read as the required JSON. Answer with the JSON object only — no prose, no markdown code fences, no text before or after it. Begin your answer with { and end with }. Every axis value must be an array of the defect codes you actually observed on that axis, chosen only from that axis\'s code list in the instructions — never a number, never a description, and never a code from a different axis: any of those is a format error. Never return placeholder text as an axis value: use a real code from the axis list, or an empty array when you observed no defect. Keep each axis list at or below 4 entries, the summary exactly an empty string, and safetyIssues exactly [] when safetyPassed is true. An empty array is a complete answer for an axis: it states that your hunt found no defect there. Do not invent defects that are not visible.']
      : []),
  ].join('\n');
}

/**
 * Log-safe classification of a non-format critic failure: the error's
 * own code-shaped message when it carries one (provider HTTP failures
 * reach this module already classified into codes, e.g.
 * CLOUDFLARE_SEMANTIC_CRITIC_HTTP_500), otherwise its class name
 * (AbortError for the request timeout, TypeError for a failed fetch).
 * Error messages and response bodies are never read into the record.
 */
function criticFailureLogCode(error: unknown): string {
  if (!(error instanceof Error)) return 'non-error-thrown';
  if (/^[A-Z0-9_]{3,80}$/.test(error.message)) return error.message;
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(error.name) ? error.name : 'Error';
}

export async function critiqueCloudflareRasterSemanticV15(
  input: RasterSemanticCriticInputV15,
  env: NodeJS.ProcessEnv = process.env,
  // 門番 (gateFetch 'image') 経由の送信口を必須注入する。
  // 既定の global fetch へは落ちない (置換バッチB4a)。
  fetchImpl: typeof fetch,
): Promise<RasterSemanticCriticResultV15> {
  const auth = credentials(env);
  if (!auth) throw new Error('CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED');
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_NOT_INJECTED');
  if (!input.originalRequest.trim() || input.originalRequest.length > 2048) throw new Error('RASTER_SEMANTIC_CRITIC_INPUT_INVALID');
  if (!Buffer.isBuffer(input.bytes) || input.bytes.length < 64 || input.bytes.length > MAX_IMAGE_BYTES) {
    throw new Error('RASTER_SEMANTIC_CRITIC_INPUT_INVALID');
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(input.mimeType)) throw new Error('RASTER_SEMANTIC_CRITIC_INPUT_INVALID');

  // Verify the exact vision-critic model, not merely the separately configured image model.
  const status = await verifyCloudflareRasterFreeModelV15(CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15, env, fetchImpl);
  if (!status.ready || !(status.zeroCostVerified || status.freeAllocationEligible === true)
    || status.paymentMethodRequired || status.paidFallbackEnabled) {
    // Server-side diagnostics only: a free-plan proof failure ends the
    // critic chain before any run call, and until now left no record in
    // this module — upstream, the chain's only trace was a missing
    // usage report, so the failure kind could not be recovered from
    // any record (diagnosis 2026-11-26). The reason is the module's own
    // coded identifier; anything not code-shaped is recorded as the
    // fallback code the throw below uses.
    console.error('[raster-semantic-critic] model verification failed', {
      reason: status.reason && /^[A-Z0-9_]{3,80}$/.test(status.reason)
        ? status.reason
        : 'CLOUDFLARE_WORKERS_PLAN_UNVERIFIED',
    });
    throw new Error(status.reason ?? 'CLOUDFLARE_WORKERS_PLAN_UNVERIFIED');
  }

  // Fatal-gate switch and the caller's deterministic text
  // verification ride into every parse of this request's answers (the
  // initial call and the format retry alike): the switch position is
  // read once per request, and the text codes are merged by the
  // parser, never shown to the model.
  const parseOptions: ParseSemanticOptionsV15 = {
    fatalGateEnabled: rasterFatalGateEnabledV15(env),
    calibrationEnabled: rasterCriticCalibrationEnabledV15(env),
    noTextRequested: /(?:文字|テキスト|コピー|ロゴ)\s*(?:は|を)?\s*(?:なし|無し|不要|入れない|表示しない|載せない)/i.test(input.originalRequest)
      || /(?:文字|テキスト|コピー|ロゴ)[^。\n]{0,12}(?:不要|なし|無し)/i.test(input.originalRequest)
      || /\b(?:no\s+text|without\s+text|text[-\s]?free|no\s+words|no\s+lettering|no\s+logo)\b/i.test(input.originalRequest),
    textVerification: input.textVerification ?? null,
    visualChecks: input.visualChecks ?? null,
  };

  const runCriticOnce = async (question: string, maxTokens: number) => {
    const response = await timedFetch(
      `${API_ORIGIN}/client/v4/accounts/${auth.accountId}/ai/run/${CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.apiToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'ORIGIN-Personal/1.5',
        },
        body: JSON.stringify({
          task: 'query',
          image: `data:${input.mimeType};base64,${input.bytes.toString('base64')}`,
          question,
          reasoning: false,
          temperature: 0,
          // Legacy cap 1600 (raised from 1100 on 2026-12-23 after
          // production answers were truncated at the 1100 cap with
          // finishReason length). Compact mode
          // (ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT=on) starts at 180 and
          // escalates to 640 only after a truncation; see
          // rasterCriticCompactOutputEnabledV15. Reserve check: even
          // the legacy 1,600 output tokens ~= 145 Neurons at the
          // published output rate; with a 3,000-token input (~82
          // Neurons) the worst case stays near 227 Neurons, inside the
          // 256 reserve (RASTER_SEMANTIC_CRITIC_RESERVED_NEURONS_V15),
          // and every compact cap is strictly below the legacy cap.
          max_tokens: maxTokens,
          stream: false,
        }),
      },
      fetchImpl,
    );

    if (!response.ok) {
      const failure = await classifyCloudflareWorkersAiFailureV15(response, 'CLOUDFLARE_SEMANTIC_CRITIC_HTTP');
      throw new Error(failure.code);
    }

    const body = await response.json().catch(() => null) as CloudflareEnvelope | null;

    // The call's own usage report is read BEFORE any envelope validation
    // can throw. The live-verified envelope carries the report at
    // result.usage.neurons (measured 34-36 Neurons per critic call on
    // 2026-11-07); only when the envelope carries no usage block at all,
    // the cf-ai-neurons response header is consulted as a fallback. A
    // missing or malformed report in both places stays null, never
    // invented. Reading it up front matters because an envelope-shape
    // deviation is exactly what triggers the bounded format retry below:
    // the failed call consumed its Neurons, so dropping its report with
    // the failed envelope would leave the caller's post-generation
    // reconciliation evidence incomplete even when the retry succeeds
    // (production-observed as reconciliation failures whose single
    // unreported call was the semantic critic).
    const resultObject = body?.result && typeof body.result === 'object' && !Array.isArray(body.result)
      ? body.result as Record<string, unknown>
      : null;
    const nested = resultObject?.result;
    const reportedNeurons = (resultObject ? usageNeurons(resultObject.usage) : null)
      ?? (nested && typeof nested === 'object' && !Array.isArray(nested)
        ? usageNeurons((nested as Record<string, unknown>).usage)
        : null)
      ?? neuronsFromResponseHeader(response.headers);

    // Every envelope-stage failure leaves with the call's usage report
    // attached — and the envelope diagnostics as well, when a result
    // object exists to read them from — so the retry loop keeps the
    // failed call's consumption in the request's accounting exactly as
    // it does for an answer-shaped failure. The validation conditions
    // themselves, and their order, are unchanged.
    const throwEnvelopeInvalid = (detail: string): never => {
      const error = responseInvalid(detail);
      error.reportedNeurons = reportedNeurons;
      if (resultObject) error.envelope = envelopeDiagnostics(resultObject, nested);
      throw error;
    };
    if (!body) throwEnvelopeInvalid('envelope-body-not-json');
    if (body.success !== true) throwEnvelopeInvalid('envelope-success-not-true');
    if (!resultObject) throwEnvelopeInvalid('envelope-result-missing-or-not-object');

    // Live-verified shape (2026-11-07, production probe): this vision model's
    // run response nests the model's own output object one level deeper, i.e.
    // { result: { result: { answer, caption, finish_reason, ... }, usage } }.
    // The flat { result: { answer } } shape is accepted only as a fallback;
    // either way the extracted string still faces the full strict validation
    // in parseSemanticPayload, and anything else fails closed.
    const nestedAnswer = nested && typeof nested === 'object' && !Array.isArray(nested)
      ? (nested as Record<string, unknown>).answer
      : undefined;
    const answer: string | null = typeof nestedAnswer === 'string'
      ? nestedAnswer
      : typeof resultObject.answer === 'string' ? resultObject.answer : null;
    if (answer === null) throwEnvelopeInvalid('answer-not-a-string');

    // A format failure here is rethrown with the envelope's own metadata
    // attached (finish reason and reported usage numbers), so the failure
    // record can show e.g. a length finish alongside an unclosed object
    // span. The call's own usage report rides along as well: the bounded
    // retry below counts the failed call's consumption in the request's
    // reconciliation evidence instead of dropping it with the answer.
    // The parse outcome itself is unchanged.
    try {
      return { parsed: parseSemanticPayload(answer.trim(), parseOptions), reportedNeurons };
    } catch (error) {
      if (error instanceof RasterSemanticCriticResponseInvalidError) {
        if (error.envelope === null) {
          error.envelope = envelopeDiagnostics(resultObject, nested);
        }
        error.reportedNeurons = reportedNeurons;
      }
      throw error;
    }
  };

  // Bounded retries of the critic call alone (measured ~40 Neurons per
  // call, far cheaper than regenerating the image):
  //  - response-format failures: repeated once with a format reminder
  //    appended, plus one extra repeat when the answer was truncated
  //    by the output cap (finishReason length);
  //  - a request timeout (AbortError from the 20s cap): repeated at
  //    most once with the same question (2026-12-23 — production lost
  //    every generated candidate to critic timeouts with no retry).
  // Provider/HTTP failures are never retried here. All retry kinds
  // share the hard attempt cap, so worst-case critic time per
  // candidate stays 3 x 20s inside the 120s function budget.
  let attemptsUsed = 0;
  let formatFailures = 0;
  let timeoutRetryUsed = false;
  let formatReminderNext = false;
  const compactOutput = rasterCriticCompactOutputEnabledV15(env);
  let maxTokensNext = compactOutput
    ? RASTER_SEMANTIC_CRITIC_COMPACT_MAX_TOKENS_V15
    : RASTER_SEMANTIC_CRITIC_LEGACY_MAX_TOKENS_V15;
  let outcome: Awaited<ReturnType<typeof runCriticOnce>> | null = null;
  // Every call's own usage report, in call order. A format-failed first
  // call still consumed its Neurons, so its report (attached to the
  // validation error by the call site) is kept for the caller's
  // post-generation reconciliation instead of being silently dropped;
  // a call that reported nothing usable keeps a null entry.
  const callReports: (number | null)[] = [];
  for (;;) {
    attemptsUsed += 1;
    try {
      outcome = await runCriticOnce(questionFor(input, formatReminderNext, compactOutput), maxTokensNext);
      callReports.push(outcome.reportedNeurons);
      break;
    } catch (error) {
      if (error instanceof RasterSemanticCriticResponseInvalidError) {
        // Server-side diagnostics only: which validation condition was hit,
        // the answer length, and the extraction outcome are recorded so a
        // production failure can be triaged without a probe. When the
        // failure is answer-shaped, the record also carries the answer's
        // structural features (brace presence/offset/closure/depth, prose
        // or code-fence lead-in — classification only) and the envelope's
        // finish reason and usage numbers, so prose-only answers, answers
        // truncated mid-object, and complete-but-unparseable objects can
        // be told apart from the logs alone. The raw answer body is never
        // logged, and nothing here reaches the client.
        console.error('[raster-semantic-critic] response failed validation', {
          detail: error.detail,
          answerChars: error.answerChars,
          attempt: attemptsUsed,
          ...(error.structure ? { structure: error.structure } : {}),
          ...(error.safetyShape ? { safetyShape: error.safetyShape } : {}),
          ...(error.salvageClassification ? { salvageClassification: error.salvageClassification } : {}),
          ...(error.envelope ? {
            finishReason: error.envelope.finishReason,
            usageNeurons: error.envelope.usageNeurons,
            usagePromptTokens: error.envelope.usagePromptTokens,
            usageCompletionTokens: error.envelope.usageCompletionTokens,
            usageTotalTokens: error.envelope.usageTotalTokens,
          } : {}),
        });
        // One format retry always; a second extra retry only when the
        // answer was truncated by the output cap (finishReason length),
        // which is a transport-shaped failure, not a verdict. The
        // shared attempt cap bounds every retry combination.
        formatFailures += 1;
        if ((formatFailures === 1
          || (formatFailures === 2 && error.envelope?.finishReason === 'length'))
          && attemptsUsed < RASTER_SEMANTIC_CRITIC_MAX_ATTEMPTS_V15) {
          callReports.push(error.reportedNeurons);
          formatReminderNext = true;
          // Compact mode only: a truncated answer cannot fit the cap
          // it just hit, so the retry escalates the cap instead of
          // repeating a call that is structurally unable to succeed.
          if (compactOutput && error.envelope?.finishReason === 'length') {
            maxTokensNext = RASTER_SEMANTIC_CRITIC_ESCALATED_MAX_TOKENS_V15;
          }
          continue;
        }
      } else {
        // Server-side diagnostics only: record the failure's
        // classification code only; nothing here reaches the client.
        // A timeout (AbortError from the request cap) earns at most
        // one repeat of the critic call alone (2026-12-23); provider
        // HTTP and other transport failures are never retried. The
        // timed-out call reported no usage, so its callReports entry
        // is null and the caller's reconciliation evidence stays
        // incomplete exactly as a missing report should — the retry
        // call's own report is recorded when it returns.
        const isTimeout = error instanceof Error && error.name === 'AbortError';
        const willRetryTimeout = isTimeout && !timeoutRetryUsed
          && attemptsUsed < RASTER_SEMANTIC_CRITIC_MAX_ATTEMPTS_V15;
        console.error('[raster-semantic-critic] request failed', {
          code: criticFailureLogCode(error),
          attempt: attemptsUsed,
          ...(willRetryTimeout ? { timeoutRetry: true } : {}),
        });
        if (willRetryTimeout) {
          timeoutRetryUsed = true;
          callReports.push(null);
          continue;
        }
      }
      throw error;
    }
  }
  const { parsed, reportedNeurons } = outcome;
  // Shadow-axis recording (calibration evidence only): when the model
  // returned a usable shadow list, log its counts and derived scores —
  // numbers and axis names only, never the defect texts — so the
  // calibration step can find the records in production logs. This
  // record is written whether the verdict passes or fails, and the
  // gate computation below does not read it.
  if (RASTER_SEMANTIC_SHADOW_AXES_V15.some(axis => parsed.shadowAxes[axis] !== null)) {
    const shadowDefectCounts: Record<string, number> = {};
    const shadowDerivedScores: Record<string, number> = {};
    for (const axis of RASTER_SEMANTIC_SHADOW_AXES_V15) {
      const record = parsed.shadowAxes[axis];
      if (record) {
        shadowDefectCounts[axis] = record.defectCount;
        shadowDerivedScores[axis] = record.derivedScore;
      }
    }
    console.error('[raster-semantic-critic] shadow axes recorded', {
      shadowDefectCounts,
      shadowDerivedScores,
    });
  }
  // Quality gate — the predicate is unchanged from the diag16 realignment
  // (2026-11-10, §7 A+D), but it now reads derived scores:
  //   passed = safetyPassed && average >= 3.5 && every axis >= 3,
  // where each axis score is derived on the server from that axis's
  // defect count (see deriveAxisScore: 0 defects -> 4, 1-2 -> 3,
  // 3-4 -> 2, 5-6 -> 1, 7+ -> 0). In defect terms, a candidate passes
  // when its safety judgment passes, no axis carries 3 or more listed
  // defects (which would derive below the floor of 3), and the derived
  // mean reaches 3.5 — for example three axes with one defect each and
  // the rest clean (derived 3,3,3,4,4,4,4; mean 25/7). The listed
  // defects are returned in `issues` as diagnostic evidence and as the
  // retry feedback source — they veto the verdict only through the
  // derived scores, never by their mere presence, and any safety failure
  // still fails closed via safetyPassed.
  const AXIS_FLOOR = 3;
  const checks: string[] = [];
  for (const axis of RASTER_SEMANTIC_AXES_V15) {
    if (parsed.scores[axis] >= AXIS_FLOOR) checks.push(`${axis}-gte-3`);
  }

  const average = RASTER_SEMANTIC_AXES_V15.reduce((sum, axis) => sum + parsed.scores[axis], 0) / RASTER_SEMANTIC_AXES_V15.length;
  const issues = [...parsed.issues];
  for (const axis of RASTER_SEMANTIC_AXES_V15) {
    if (parsed.scores[axis] < AXIS_FLOOR) issues.push(`${axis}-below-3`);
  }

  if (!parsed.safetyPassed) issues.push('visible-output-safety-failed');
  const uniqueIssues = [...new Set(issues)];
  const everyAxisAtOrAboveFloor = RASTER_SEMANTIC_AXES_V15.every(axis => parsed.scores[axis] >= AXIS_FLOOR);
  const passed = parsed.safetyPassed && everyAxisAtOrAboveFloor && average >= 3.5;
  if (!passed) {
    // Server-side diagnostics only, same discipline as the format-failure
    // record above: when a verdict exists but rejects the candidate, the
    // caller surfaces only RASTER_SEMANTIC_CRITIC_REJECTED, so which gate
    // conditions failed — safety, the mean, or which axes fell below the
    // floor — is recorded here with the numbers behind it, and a
    // production rejection can be triaged from the logs alone. Only
    // numbers, axis names, booleans, counts, parser-made adjustment
    // identifiers, and condition identifiers are recorded — never the
    // prompt, the image, the model's raw answer, its summary, or the text
    // of any listed issue. Nothing here reaches the client, and the
    // verdict itself is unchanged.
    const failedConditions: string[] = [];
    if (!parsed.safetyPassed) failedConditions.push('safety');
    if (average < 3.5) failedConditions.push('average-below-3.5');
    for (const axis of RASTER_SEMANTIC_AXES_V15) {
      if (parsed.scores[axis] < AXIS_FLOOR) failedConditions.push(`axis-below-3:${axis}`);
    }
    for (const fatal of parsed.fatalDefects) failedConditions.push(`fatal-defect:${fatal}`);
    console.error('[raster-semantic-critic] verdict rejected', {
      passed: false,
      safetyPassed: parsed.safetyPassed,
      safetyIssuesCount: parsed.safetyIssues.length,
      average,
      scores: { ...parsed.scores },
      failedConditions,
      // The evidence behind the derived scores, as counts only — the
      // defect texts themselves are never logged, here or anywhere.
      defectCounts: { ...parsed.defectCounts },
      defectsTotal: parsed.issues.length,
      adjustments: parsed.adjustments,
      salvageClassification: parsed.salvageClassification,
    });
  }
  if (parsed.salvagedDefectElements > 0) {
    // Server-side telemetry only: how much of this verdict the parser
    // had to salvage from non-code elements. Whether the answer
    // contract can be re-tightened is decided from this number's
    // production trend; nothing here reaches the client.
    console.error('[raster-semantic-critic] salvaged defect elements', {
      salvagedDefectElements: parsed.salvagedDefectElements,
      salvageClassification: parsed.salvageClassification,
      passed,
    });
  }
  return {
    version: 'raster-semantic-critic-v1',
    passed,
    safetyPassed: parsed.safetyPassed,
    safetyIssues: parsed.safetyIssues,
    score: Math.round((average / 4) * 100),
    model: CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15,
    scores: parsed.scores,
    defectCodes: parsed.defectCodes,
    fatalDefects: parsed.fatalDefects,
    fatalGateEnabled: parseOptions.fatalGateEnabled,
    salvagedDefectElements: parsed.salvagedDefectElements,
    salvageClassification: parsed.salvageClassification,
    textVerification: parseOptions.textVerification,
    visualChecks: parseOptions.visualChecks,
    shadowAxes: parsed.shadowAxes,
    checks,
    issues: uniqueIssues,
    adjustments: parsed.adjustments,
    summary: parsed.summary,
    freeOnly: true,
    costEvidence: 'free-allocation-preflight-only; per-request-usage-unverified',
    paidFallbackEnabled: false,
    secretDelivery: 'server-only',
    // 3 free-plan proof reads plus one run call per attempt actually made.
    externalNetworkRequests: 3 + attemptsUsed,
    reportedNeurons,
    reportedCallsNeurons: callReports,
  };
}

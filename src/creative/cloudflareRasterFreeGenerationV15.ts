/**
 * Guarded Cloudflare raster generation: the only path by which the V1.5
 * raster router may deliver an AI-generated image.
 *
 * A request is delivered only when every $0.00 proof stage passes, in order:
 *   0. Pricing evidence (Neuron rates / free allocation) is inside its
 *      verified window — stale evidence stops execution.
 *   1. Plan proof: the account is verifiably on the Workers Free bundled
 *      allocation with no active paid Workers subscription, and the fixed
 *      model schema is available on that plan.
 *   2. Quota pre-check: today's measured Neuron usage plus a deterministic
 *      upper-bound reserve for this exact request fits in the remaining free
 *      allocation. The reserve covers the full quality layer up front:
 *      (planned candidates + at most one retry) x (generation estimate +
 *      semantic-critic reserve). Inference is never sent when the reserve
 *      does not fit; candidate count shrinks to what the quota affords.
 *   3. Generation via the existing Cloudflare provider (which repeats the
 *      plan proof internally before inference).
 *   4. Delivery gates per candidate: the structural critic (local) and the
 *      semantic critic (Moondream on the same Free allocation) must pass.
 *      With multiple candidates, the highest-scoring passing candidate is
 *      delivered (best-of-N). If none passes and a retry was budgeted, one
 *      revised attempt is made with the best failed candidate's critic
 *      findings folded into the prompt/negative prompt. The technical pixel
 *      critic has no server-side decoder available and keeps running
 *      client-side through the existing inspectRasterBlobV15 path; it is not
 *      silently dropped, it is simply not a server gate (see PR notes).
 *   5. Post-generation reconciliation: the request's consumption must be
 *      attributable to the reserved bound. Primary evidence is the usage
 *      every inference call of this request reported for itself — complete
 *      reports only, total within the same reserved bound. The measured
 *      account-level Neuron delta is secondary evidence, consulted only
 *      when the request's own reports are incomplete: the analytics
 *      aggregation lags minutes behind inference and aggregates the whole
 *      account, so a delta landing inside one request's window routinely
 *      carries earlier requests' backlog and says nothing about this
 *      request (production batch 2026-11-07: the second half of 12
 *      consecutive generations all failed reconciliation on exactly this
 *      when the delta was still treated as a veto). When the reports are
 *      already complete at generation end, the aggregate polling window
 *      is skipped outright — it could only repeat what the reports prove,
 *      at up to 40s of pure wait — and the aggregate is recorded as
 *      unobserved. Otherwise the
 *      generated image is withheld — a generated-but-unproven image is
 *      never delivered — and the failure carries the observed usage
 *      snapshot so the block is diagnosable from the API response. The
 *      same snapshot is also recorded in the server log at the failure
 *      point: the API response used to be the only place it survived,
 *      and a client that reduces the failure to a fixed message loses it
 *      (production, 2026-11-12: an ordinary request was withheld and its
 *      reconciliation reason could no longer be recovered afterwards).
 *
 * Quality layer, all inside the same $0.00 proof:
 *   - Prompt enhancement (fail-soft): the user prompt is first rewritten by
 *     the free chat model for composition/texture/lighting. Any failure
 *     keeps the original prompt. See rasterPromptEnhancementV15.
 *   - Model choice: FLUX.2 Klein 4B is the default (~105 reserved Neurons
 *     per 1024x1024 candidate). FLUX.2 Klein 9B is an explicit opt-in via
 *     ORIGIN_CLOUDFLARE_IMAGE_MODEL (~1,373 Neurons per candidate, ~11x the
 *     cost for a higher-quality model). Models without published Neuron
 *     pricing encoded in the quota module fail closed.
 *   - Pollinations is never used: its credit system can draw from a paid
 *     balance, so a structural $0.00 proof is impossible there.
 */
import {
  generateCloudflareRasterImageV15,
  verifyCloudflareRasterFreeModelV15,
  type CloudflareRasterImageResultV15,
} from './cloudflareRasterImageProviderV15.js';
import { critiqueRasterStructureV15, type RasterStructuralCriticResultV15 } from './rasterImageCriticV15.js';
import {
  critiqueCloudflareRasterSemanticV15,
  type RasterSemanticCriticResultV15,
} from './cloudflareRasterSemanticCriticV15.js';
import type { RasterImageRequestV15, RasterImageResultV15 } from './rasterImageProviderV15.js';
import {
  assertCloudflareRasterPricingEvidenceCurrentV15,
  decideCloudflareUsageReconciliationV15,
  estimateCloudflareRasterGenerationNeuronsV15,
  fetchCloudflareDailyNeuronsUsedV15,
  reconcileCloudflareRasterUsageV15,
  CLOUDFLARE_FREE_DAILY_NEURONS_V15,
  CLOUDFLARE_RASTER_PRICED_MODELS_V15,
  RASTER_SEMANTIC_CRITIC_RESERVED_NEURONS_V15,
  type CloudflareRasterPricedModelV15,
  type CloudflareUsageReconciliationV15,
  type CloudflareUsageReconciliationDecisionV15,
  type CloudflareUsageReconciliationMethodV15,
  type CloudflareUsageReconciliationOptionsV15,
} from './cloudflareRasterFreeQuotaV15.js';
import { enhanceRasterPromptV15 } from './rasterPromptEnhancementV15.js';
import { verifyRasterTextDeterministicV15 } from './rasterTextVerificationV15.js';
import {
  runRasterDeterministicVisualChecksV15,
  type RasterClockHandSpecV15,
  type RasterRequestedPlainBandV15,
} from './rasterDeterministicVisualChecksV15.js';

export const CLOUDFLARE_RASTER_FREE_PROOF_DEFAULT_MODEL_V15 = '@cf/black-forest-labs/flux-2-klein-4b' as const;
const MAX_CANDIDATES_V15 = 2;

/**
 * Sequential-candidate switch (free-quota reduction, 2027-01-02):
 * ORIGIN_RASTER_SEQUENTIAL_CANDIDATES=on generates one candidate, runs
 * the unchanged delivery gates, and stops at the first passing
 * candidate instead of always generating every planned candidate in
 * parallel. The gate predicate itself is not touched; what changes is
 * only that a passing first candidate no longer pays for a second
 * generation + critic pair just to pick the higher score. Default OFF
 * (current parallel best-of-N) until the A/B measurement shows the
 * pass/fail agreement and Neuron saving, because sequential delivery
 * can return a lower-scoring passing candidate than best-of-N would.
 */
export function rasterSequentialCandidatesEnabledV15(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_RASTER_SEQUENTIAL_CANDIDATES?.trim().toLowerCase() === 'on';
}

export type CloudflareRasterFreeProofUsageV15 = {
  date: string;
  allocationNeurons: number;
  usedBeforeNeurons: number;
  reservedNeurons: number;
  estimatedGenerationNeurons: number;
  semanticCriticReservedNeurons: number;
  candidatesPlanned: number;
  candidatesGenerated: number;
  retryBudgeted: boolean;
  /**
   * Account-level aggregate delta observed during the Stage 5 polling
   * window, or null when no aggregate read succeeded. Informational on
   * the per-request path (the aggregate cannot attribute consumption to
   * this request); the delivery basis on the aggregate path.
   */
  observedDeltaNeurons: number | null;
  /** Aggregate daily total at the last successful Stage 5 read, if any. */
  usedAfterNeurons: number | null;
  /** Which evidence carried the delivery decision at Stage 5. */
  reconciliationMethod: CloudflareUsageReconciliationMethodV15;
  /**
   * Total accounted Neurons for the request's own inference calls: each
   * call's own report, with a non-winning candidate's verdict-less
   * semantic-critic call counted at the semantic-critic reserve it was
   * budgeted under (Stage 5 accounting, 案2 2026-11-26). Null when at
   * least one call that must report for itself — the winner's calls,
   * every generation call, any verdict-carrying critic call — reported
   * no usable number. The delivery basis on the per-request path;
   * informational on the aggregate path.
   */
  reportedNeurons: number | null;
};

/**
 * One inference call this request made, with the Neurons it reported for
 * itself — or null when it reported nothing usable. Stage 5 builds this
 * list alongside the flat report values the reconciliation decision
 * consumes, so the failure record can name exactly which calls are
 * missing their report instead of only that the set was incomplete.
 */
export type CloudflareRasterReportedCallV15 = {
  candidateIndex: number;
  retried: boolean;
  call: 'generation' | 'semantic-critic';
  reportedNeurons: number | null;
};

/**
 * Usage snapshot attached to a Stage 5 reconciliation failure, in the same
 * shape as the success usage (CloudflareRasterFreeProofUsageV15) as far as
 * values were observed: reconciliationMethod stays null (no evidence
 * carried the delivery), the observed aggregate values are included when
 * a read succeeded, and reconciliationReason names the decision's failure
 * mode. The router serializes this into the failure response so a
 * reconciliation block is diagnosable from outside.
 */
export type CloudflareRasterReconciliationFailureUsageV15 = {
  date: string;
  allocationNeurons: number;
  usedBeforeNeurons: number;
  reservedNeurons: number;
  estimatedGenerationNeurons: number;
  semanticCriticReservedNeurons: number;
  candidatesPlanned: number;
  candidatesGenerated: number;
  retryBudgeted: boolean;
  observedDeltaNeurons: number | null;
  usedAfterNeurons: number | null;
  reconciliationMethod: null;
  reportedNeurons: number | null;
  reconciliationReason: CloudflareUsageReconciliationDecisionV15['reason'];
  /**
   * The calls whose usage report was missing, named from the raw
   * reports before any Stage 5 accounting: a non-winning candidate's
   * verdict-less critic stays listed here even though the accounted
   * projection counts it at its reserve, so this list names reporting
   * gaps, not necessarily the operative blocker. One entry per missing
   * report, in call order: which candidate the call belonged to and
   * whether it was the generation or the semantic-critic call.
   */
  unreportedCalls: readonly {
    candidateIndex: number;
    retried: boolean;
    call: 'generation' | 'semantic-critic';
    /**
     * Classification of the error that ended the owning attempt's
     * chain, recorded when this call's report is missing BECAUSE the
     * chain threw at or before it: for a semantic-critic entry, the
     * chain was inside the critic call when it threw, so this is the
     * critic failure's own code (a classified provider HTTP failure, a
     * repeated format failure, a free-model proof failure, a timeout);
     * for a generation entry, the chain ended before the critic was
     * entered, where the generation call is the only inference call in
     * that span. errorDetail carries the sanitized sub-reason when the
     * code collapsed to the generic RASTER_GENERATION_FAILED fallback.
     * Both stay null when the gap has a different shape — the call
     * completed but reported nothing usable — because then no thrown
     * error explains it. Until this was recorded, the codes were
     * captured on the attempt and discarded, and the trigger kind of a
     * withheld delivery could not be recovered from any record
     * (diagnosis 2026-11-26: ten production reconciliation failures,
     * none attributable from the preserved records alone).
     */
    errorCode: string | null;
    errorDetail: string | null;
  }[];
  /**
   * Every attempt whose chain ended by throwing (the exception path),
   * with the classification captured at the throw: the coded error and,
   * when the code collapsed to the generic fallback, its sanitized
   * sub-reason. One entry per such attempt, in attempt order. Attempts
   * that returned normally — delivered, gate-rejected, structurally
   * rejected — are not listed: their outcomes are already named by
   * their own fields. This is the per-candidate companion to
   * unreportedCalls' error fields: it also covers an exception-path
   * attempt whose calls all happened to report (e.g. the local
   * structural check threw after the generation call had reported), so
   * no captured classification is silently dropped.
   */
  candidateErrors: readonly {
    candidateIndex: number;
    retried: boolean;
    errorCode: string;
    errorDetail: string | null;
  }[];
};

/**
 * Per-candidate diagnostics for a final failure (2026-12-23): numbers,
 * booleans, and machine identifiers only — no prompt text, no image
 * data, no critic free text. Carried on the thrown error so the router
 * can return it in the failure response; until now it existed only in
 * the server log, so a production final failure could not be attributed
 * (gate rejection vs transient) from the response alone.
 */
export type CloudflareRasterCandidateDiagnosticV15 = {
  index: number;
  retried: boolean;
  gate: 'semantic' | 'structural' | 'none';
  semanticScore: number | null;
  errorCode: string | null;
  errorDetail?: string;
  /**
   * Semantic-rejection attribution (2026-12-27, retro 422 diagnosis):
   * axis names below the floor, per-axis defect counts, and the safety
   * flag — identifiers and numbers only. The aggregate score alone
   * (e.g. 93) cannot distinguish one axis at 2 from a safety failure,
   * so a production 422 could not be triaged from the response.
   */
  semanticAxesBelowFloor?: readonly string[];
  semanticDefectCounts?: Readonly<Record<string, number>>;
  semanticSafetyPassed?: boolean;
};

export type CloudflareRasterFailureAttestationV15 = {
  /**
   * True only when every attempt collapsed to the generic
   * RASTER_GENERATION_FAILED AND each sanitized sub-reason carries a
   * coded network cause known to be transient (see
   * TRANSIENT_NETWORK_CAUSES_V15). A bare error class never attests:
   * it could be a local defect.
   */
  genericCauseAttestedTransient: boolean;
  /** Stage 1 free-plan proof passed for this request. */
  freeProofVerified: boolean;
  /** Pricing evidence still inside its freshness window at failure time. */
  priceEvidenceFresh: boolean;
};

/** Final failure: no candidate passed; diagnostics + attestation attached. */
export class CloudflareRasterCandidatesRejectedErrorV15 extends Error {
  readonly candidateDiagnostics: readonly CloudflareRasterCandidateDiagnosticV15[];
  readonly attestation: CloudflareRasterFailureAttestationV15;

  constructor(
    code: string,
    candidateDiagnostics: readonly CloudflareRasterCandidateDiagnosticV15[],
    attestation: CloudflareRasterFailureAttestationV15,
  ) {
    super(code);
    this.name = 'CloudflareRasterCandidatesRejectedErrorV15';
    this.candidateDiagnostics = candidateDiagnostics;
    this.attestation = attestation;
  }
}

/**
 * Coded network causes (undici / errno identifiers) that are transient
 * by nature: the connection never completed or was reset mid-flight.
 * Anything else — including a bare TypeError with no coded cause —
 * stays unattested and the client must not retry the generic code.
 */
const TRANSIENT_NETWORK_CAUSES_V15 = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function attestedTransientDetail(errorDetail: string | null): boolean {
  if (!errorDetail) return false;
  const separator = errorDetail.lastIndexOf(':');
  if (separator < 0) return false;
  return TRANSIENT_NETWORK_CAUSES_V15.has(errorDetail.slice(separator + 1));
}

/** Stage 5 failure: the image exists but its consumption is unproven. */
export class CloudflareRasterUsageReconciliationErrorV15 extends Error {
  readonly usage: CloudflareRasterReconciliationFailureUsageV15;

  constructor(usage: CloudflareRasterReconciliationFailureUsageV15) {
    super('CLOUDFLARE_USAGE_RECONCILIATION_FAILED');
    this.name = 'CloudflareRasterUsageReconciliationErrorV15';
    this.usage = usage;
  }
};

export type CloudflareRasterFreeProofQualityV15 = {
  promptEnhancement: { applied: boolean; model: string | null; reason: string | null };
  candidates: readonly {
    index: number;
    retried: boolean;
    semanticScore: number | null;
    passed: boolean;
    selected: boolean;
  }[];
  retryUsed: boolean;
  selectedCandidateIndex: number;
};

export type CloudflareRasterFreeProofResultV15 = {
  result: RasterImageResultV15;
  structural: RasterStructuralCriticResultV15;
  semantic: RasterSemanticCriticResultV15;
  usage: CloudflareRasterFreeProofUsageV15;
  quality: CloudflareRasterFreeProofQualityV15;
  externalNetworkRequests: number;
};

export type CloudflareRasterFreeProofOptionsV15 = {
  now?: () => number;
  usageVerification?: CloudflareUsageReconciliationOptionsV15;
  /** Upper bound for best-of-N, already policy-decided by the caller (1-2). */
  maxCandidates?: number;
  /** Budget one revised retry when every candidate fails the gates. */
  allowRetry?: boolean;
  /**
   * Plan context for the deterministic required-text verification:
   * the planner's exactText and whether the deterministic typography
   * overlay will render it. The semantic critic never sees the
   * strings; it only receives the verification result (fatal codes).
   */
  planContext?: {
    exactText?: readonly string[];
    requiresDeterministicTypography?: boolean;
    /** Plan typography zone and the request's own stated measurable
     *  requirements, for the deterministic visual checks. */
    typographyZone?: string;
    requestedPlainBand?: RasterRequestedPlainBandV15 | null;
    clockHandSpec?: RasterClockHandSpecV15 | null;
  };
};

function credentials(env: NodeJS.ProcessEnv): { accountId: string; apiToken: string } | null {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim() ?? '';
  if (!/^[a-f0-9]{32}$/i.test(accountId) || apiToken.length < 20 || apiToken.length > 4096) return null;
  return { accountId, apiToken };
}

function errorCode(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  return /^[A-Z0-9_]{3,80}$/.test(code) ? code : 'RASTER_GENERATION_FAILED';
}

/**
 * Sub-reason for an attempt failure whose error carried no code-shaped
 * message — the class errorCode() collapses into RASTER_GENERATION_FAILED
 * (observed in production, 2026-11-10, with no further breakdown). What
 * survives sanitization is identifiers only: the error's own class name
 * (e.g. TypeError for a failed fetch, AbortError for the request timeout)
 * plus, when the platform attaches a coded cause (undici's UND_ERR_* /
 * errno-style codes), that code. Error messages and response bodies are
 * never read into the record. HTTP failures of the run call itself do not
 * land here: they are classified upstream into code-shaped errors that
 * already carry their status (CLOUDFLARE_IMAGE_HTTP_<status> and the
 * named allocation/capacity/auth codes).
 */
function errorSubReason(error: unknown): string {
  if (!(error instanceof Error)) return 'non-error-thrown';
  const name = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(error.name) ? error.name : 'Error';
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Z0-9_]{3,80}$/.test(code)) return `${name}:${code}`;
  }
  return name;
}

type CandidateAttemptV15 = {
  index: number;
  retried: boolean;
  result: CloudflareRasterImageResultV15 | null;
  structural: RasterStructuralCriticResultV15 | null;
  semantic: RasterSemanticCriticResultV15 | null;
  errorCode: string | null;
  /**
   * Sanitized sub-reason, set only when errorCode collapsed to the
   * generic RASTER_GENERATION_FAILED fallback (see errorSubReason);
   * null whenever the error already identified itself by code.
   */
  errorDetail: string | null;
  externalNetworkRequests: number;
  /**
   * Exception-path evidence preservation, set only when the attempt's
   * chain threw after the generation call had already returned: the
   * generation call's own usage report was obtained before the throw and
   * belongs to the request's Stage 5 evidence, so it is kept here
   * instead of being discarded with the failed attempt (whose result
   * stays null — a failed attempt can never win, and no other field of
   * the attempt changes). criticAttempted records whether the
   * semantic-critic call had been entered before the throw: that call
   * reported nothing, so Stage 5 enters it as unreported and the
   * request's evidence stays incomplete exactly as before. Null on every
   * non-exception path.
   */
  preservedReports: {
    generationNeurons: number | null;
    criticAttempted: boolean;
  } | null;
};

export async function generateCloudflareRasterImageFreeProofV15(
  input: RasterImageRequestV15,
  env: NodeJS.ProcessEnv = process.env,
  // 門番 (gateFetch 'image') 経由の送信口を必須注入する。
  // 既定の global fetch へは落ちない (置換バッチB4a)。
  fetchImpl: typeof fetch,
  options: CloudflareRasterFreeProofOptionsV15 = {},
): Promise<CloudflareRasterFreeProofResultV15> {
  const auth = credentials(env);
  if (!auth) throw new Error('CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED');
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_NOT_INJECTED');

  const model = (env.ORIGIN_CLOUDFLARE_IMAGE_MODEL?.trim()
    || CLOUDFLARE_RASTER_FREE_PROOF_DEFAULT_MODEL_V15) as CloudflareRasterPricedModelV15;
  if (!(CLOUDFLARE_RASTER_PRICED_MODELS_V15 as readonly string[]).includes(model)) {
    throw new Error('CLOUDFLARE_MODEL_NOT_PRICED_FOR_FREE_PROOF');
  }
  if (input.model && input.model !== model) {
    throw new Error('CLOUDFLARE_MODEL_NOT_PRICED_FOR_FREE_PROOF');
  }

  const now = options.now ?? Date.now;
  assertCloudflareRasterPricingEvidenceCurrentV15(now());

  // Stage 1: plan proof (Workers Free, no paid subscription, model schema).
  const status = await verifyCloudflareRasterFreeModelV15(model, env, fetchImpl);
  if (
    !status.ready
    || status.freeAllocationEligible !== true
    || status.paidFallbackEnabled !== false
    || status.paymentMethodRequired !== false
    || status.secretDelivery !== 'server-only'
  ) {
    throw new Error(status.reason ?? 'CLOUDFLARE_WORKERS_PLAN_UNVERIFIED');
  }
  const planProofRequests = 3; // account settings + subscriptions + model schema, success path.

  const width = typeof input.width === 'number' ? input.width : 1024;
  const height = typeof input.height === 'number' ? input.height : 1024;

  // Quality layer (fail-soft): enhance the prompt with the free chat model.
  // Never throws; the original prompt is used whenever enhancement is
  // unavailable. Runs before the quota baseline because it consumes the
  // OpenRouter free pool, not the Cloudflare Neuron allocation.
  const enhancement = await enhanceRasterPromptV15(input.prompt, env, fetchImpl, now());
  const effectiveInput: RasterImageRequestV15 = { ...input, prompt: enhancement.prompt, width, height };

  // Stage 2: quota pre-check against today's measured usage. The reserve
  // covers every candidate and the possible retry up front.
  const baseline = await fetchCloudflareDailyNeuronsUsedV15(auth, fetchImpl, now());
  const estimatedGenerationNeurons = estimateCloudflareRasterGenerationNeuronsV15({
    width,
    height,
    model,
    referenceImages: (input.referenceImages ?? []).map(reference => ({
      width: reference.width,
      height: reference.height,
    })),
  });
  const perCandidateReserve = estimatedGenerationNeurons + RASTER_SEMANTIC_CRITIC_RESERVED_NEURONS_V15;
  const remainingNeurons = CLOUDFLARE_FREE_DAILY_NEURONS_V15 - baseline.usedNeurons;
  const requestedCandidates = Math.max(1, Math.min(MAX_CANDIDATES_V15, Math.floor(options.maxCandidates ?? 1)));
  const candidatesPlanned = Math.min(requestedCandidates, Math.floor(remainingNeurons / perCandidateReserve));
  if (candidatesPlanned < 1) throw new Error('CLOUDFLARE_FREE_ALLOCATION_INSUFFICIENT');
  const retryBudgeted = (options.allowRetry ?? true)
    && remainingNeurons - candidatesPlanned * perCandidateReserve >= perCandidateReserve;
  const reservedNeurons = (candidatesPlanned + (retryBudgeted ? 1 : 0)) * perCandidateReserve;

  const attempt = async (
    attemptInput: RasterImageRequestV15,
    index: number,
    retried: boolean,
  ): Promise<CandidateAttemptV15> => {
    // Tracked outside the try so the exception path can preserve what
    // the chain had already obtained (see preservedReports): the
    // generation result once its call returned, and whether the
    // semantic-critic call was entered.
    let generatedOrNull: CloudflareRasterImageResultV15 | null = null;
    let criticAttempted = false;
    try {
      const generated = await generateCloudflareRasterImageV15(attemptInput, env, fetchImpl);
      generatedOrNull = generated;
      const structural = critiqueRasterStructureV15(generated.bytes, generated.mimeType, width, height);
      if (!structural.passed) {
        return {
          index, retried, result: generated, structural, semantic: null,
          errorCode: 'RASTER_STRUCTURAL_CRITIC_REJECTED', errorDetail: null,
          externalNetworkRequests: generated.externalNetworkRequests,
          preservedReports: null,
        };
      }
      criticAttempted = true;
      // Deterministic required-text verification (adjudication
      // 2026-11-29): with an overlay plan the strings are rendered
      // later by the deterministic typography, so the base image is
      // judged pre-overlay (deferred); required text WITHOUT an
      // overlay plan has no local OCR reading at this stage and fails
      // closed as unverified — it must never pass on the critic
      // model's say-so, and the model is never shown the strings.
      const planExactText = options.planContext?.exactText ?? [];
      const textVerification = planExactText.length
        ? verifyRasterTextDeterministicV15({
          exactText: planExactText,
          route: options.planContext?.requiresDeterministicTypography ? 'overlay' : 'direct',
          overlayLines: null,
          ocrText: null,
        })
        : null;
      // Deterministic visual checks (adjudication 2026-11-30): plain
      // -band ratios and clock-hand angles are measured from the
      // candidate's pixels, never judged by the critic model. The
      // runner is inert unless the plan carries a measurable
      // requirement, and reports 'unsupported' for formats the
      // dependency-free decoder does not cover yet.
      const visualChecks = runRasterDeterministicVisualChecksV15({
        bytes: generated.bytes,
        mimeType: generated.mimeType,
        typographyZone: options.planContext?.typographyZone ?? null,
        requiresDeterministicTypography: options.planContext?.requiresDeterministicTypography,
        exactTextLines: planExactText.length,
        requestedBand: options.planContext?.requestedPlainBand ?? null,
        clockSpec: options.planContext?.clockHandSpec ?? null,
      });
      const semantic = await critiqueCloudflareRasterSemanticV15({
        originalRequest: input.prompt,
        textVerification,
        visualChecks,
        bytes: generated.bytes,
        mimeType: generated.mimeType,
      }, env, fetchImpl);
      return {
        index, retried, result: generated, structural, semantic,
        errorCode: semantic.passed ? null : 'RASTER_SEMANTIC_CRITIC_REJECTED', errorDetail: null,
        externalNetworkRequests: generated.externalNetworkRequests + semantic.externalNetworkRequests,
        preservedReports: null,
      };
    } catch (error) {
      const code = errorCode(error);
      return {
        index, retried, result: null, structural: null, semantic: null,
        errorCode: code,
        errorDetail: code === 'RASTER_GENERATION_FAILED' ? errorSubReason(error) : null,
        externalNetworkRequests: 0,
        preservedReports: {
          generationNeurons: generatedOrNull?.reportedNeurons ?? null,
          criticAttempted,
        },
      };
    }
  };

  // Stage 3+4: generate candidates and apply the delivery gates.
  // Default (parallel best-of-N): the candidates are independent, so
  // they run concurrently; Promise.all preserves the planned index
  // order regardless of completion order, so winner selection, the
  // retry reference, and the per-call usage report list observe the
  // same attempts in the same order as a serial loop.
  // Sequential mode (ORIGIN_RASTER_SEQUENTIAL_CANDIDATES=on): generate
  // one candidate, apply the same gates, and stop at the first
  // passing candidate; the next candidate is generated only when the
  // previous one failed. The Stage 2 reserve still covers every
  // planned candidate plus the retry up front, so the $0.00 proof and
  // the quota pre-check are unchanged — sequential mode only spends
  // less of the reserve. When every candidate fails, all planned
  // candidates have been attempted exactly as in parallel mode, so
  // candidateDiagnostics and the revised retry below are unchanged.
  const attempts: CandidateAttemptV15[] = [];
  if (rasterSequentialCandidatesEnabledV15(env)) {
    for (let index = 0; index < candidatesPlanned; index += 1) {
      const candidate = await attempt(effectiveInput, index, false);
      attempts.push(candidate);
      if (candidate.semantic?.passed) break;
    }
  } else {
    attempts.push(...await Promise.all(
      Array.from({ length: candidatesPlanned }, (_, index) => attempt(effectiveInput, index, false)),
    ));
  }

  const passing = attempts.filter(candidate => candidate.semantic?.passed);
  let winner: CandidateAttemptV15 | null = passing.length
    ? [...passing].sort((a, b) => (b.semantic?.score ?? 0) - (a.semantic?.score ?? 0))[0]!
    : null;

  // Quality layer: one revised retry when nothing passed and it was budgeted.
  let retryUsed = false;
  if (!winner && retryBudgeted) {
    const scored = attempts.filter(candidate => candidate.semantic);
    const reference = scored.length
      ? [...scored].sort((a, b) => (b.semantic?.score ?? 0) - (a.semantic?.score ?? 0))[0]!
      : attempts[0]!;
    const findings = reference.semantic
      ? [reference.semantic.summary, ...reference.semantic.issues].filter(Boolean).join('; ')
      : 'previous attempt failed the delivery gates';
    const retryInput: RasterImageRequestV15 = {
      ...effectiveInput,
      prompt: `${effectiveInput.prompt} (Revision: fix these problems from the previous attempt: ${findings})`.slice(0, 2048),
      negativePrompt: [input.negativePrompt, ...(reference.semantic?.issues ?? [])]
        .filter(Boolean)
        .join(', ')
        .slice(0, 1000) || undefined,
    };
    const retryAttempt = await attempt(retryInput, attempts.length, true);
    attempts.push(retryAttempt);
    retryUsed = true;
    if (retryAttempt.semantic?.passed) winner = retryAttempt;
  }

  if (!winner || !winner.result || !winner.structural || !winner.semantic) {
    // Server-side diagnostics only: every candidate (including the retry)
    // failed the delivery gates and the image is withheld. Record the
    // selection outcome — which gate carried the rejection, how many
    // candidates were attempted, and each attempt's gate, semantic score,
    // and error code — so the withhold can be triaged from the logs alone.
    // An attempt whose error collapsed to the generic
    // RASTER_GENERATION_FAILED additionally carries its sanitized
    // sub-reason (error class and coded cause; see errorSubReason).
    // Numbers, booleans, and machine identifiers only: no prompt text, no
    // image data, no critic free text. The per-candidate verdict numbers
    // behind a semantic rejection are in the semantic critic's own
    // '[raster-semantic-critic] verdict rejected' records. Nothing here
    // reaches the client, and the thrown error below is unchanged.
    const candidateDiagnostics: CloudflareRasterCandidateDiagnosticV15[] = attempts.map(candidate => ({
      index: candidate.index,
      retried: candidate.retried,
      gate: candidate.semantic ? 'semantic' : candidate.structural ? 'structural' : 'none',
      semanticScore: candidate.semantic?.score ?? null,
      errorCode: candidate.errorCode,
      ...(candidate.errorDetail ? { errorDetail: candidate.errorDetail } : {}),
      ...(candidate.semantic ? {
        semanticAxesBelowFloor: Object.entries(candidate.semantic.scores)
          .filter(([, axisScore]) => axisScore < 3)
          .map(([axis]) => axis),
        semanticDefectCounts: Object.fromEntries(
          Object.entries(candidate.semantic.defectCodes).map(([axis, codes]) => [axis, codes.length]),
        ),
        semanticSafetyPassed: candidate.semantic.safetyPassed,
      } : {}),
    }));
    console.error('[raster-free-generation] all candidates rejected', {
      rejection: attempts.some(candidate => candidate.semantic)
        ? 'semantic'
        : attempts.some(candidate => candidate.structural)
          ? 'structural'
          : 'generation-error',
      candidatesPlanned,
      candidatesAttempted: attempts.length,
      retryUsed,
      candidates: candidateDiagnostics,
    });
    // Failure attestation for the client's retry decision (2026-12-23).
    // Reaching this point means Stage 1 free-plan proof passed, so
    // freeProofVerified is factual, not assumed. Pricing freshness is
    // re-checked at failure time. The generic code is attested transient
    // only when EVERY attempt collapsed to it with a coded transient
    // network cause; a single unattested attempt closes the gate.
    let priceEvidenceFresh = true;
    try {
      assertCloudflareRasterPricingEvidenceCurrentV15(now());
    } catch {
      priceEvidenceFresh = false;
    }
    const attestation: CloudflareRasterFailureAttestationV15 = {
      genericCauseAttestedTransient: attempts.length > 0 && attempts.every(candidate =>
        candidate.errorCode === 'RASTER_GENERATION_FAILED'
        && attestedTransientDetail(candidate.errorDetail)),
      freeProofVerified: true,
      priceEvidenceFresh,
    };
    // Nothing deliverable. Prefer the most informative failure: a semantic
    // rejection over a structural one over the first provider error.
    const failureCode = attempts.some(candidate => candidate.semantic)
      ? 'RASTER_SEMANTIC_CRITIC_REJECTED'
      : attempts.some(candidate => candidate.structural)
        ? 'RASTER_STRUCTURAL_CRITIC_REJECTED'
        : (attempts[0]?.errorCode ?? 'RASTER_GENERATION_FAILED');
    throw new CloudflareRasterCandidatesRejectedErrorV15(failureCode, candidateDiagnostics, attestation);
  }

  // Stage 5: post-generation usage reconciliation. Images exist at this
  // point but are withheld unless their consumption is attributable to
  // the reserved free allocation. Primary evidence is the usage each
  // inference call of this request reported for itself; the aggregate
  // delta polled here is account-level, backlog-inclusive data that can
  // only carry the delivery secondarily, when the request's own reports
  // are incomplete — its size or absence alone never vetoes complete
  // in-bounds reports (see decideCloudflareUsageReconciliationV15).
  // One entry per inference call this request actually made, across every
  // candidate and the retry: the generation call, plus every
  // semantic-critic call whenever one ran (a critic that needed its
  // bounded format retry contributes both of its calls). A call whose
  // usage is unknown is entered as
  // null, which keeps the per-request fallback closed. Each entry also
  // carries which candidate it belonged to and which call it was, so the
  // failure record below can name the missing reports exactly; the flat
  // value list the decision consumes is projected from the same entries,
  // in the same order.
  //
  // One accounting exception applies to that projection (案2, diagnosis
  // 2026-11-26): a semantic-critic call that returned no verdict at all
  // (its chain threw, or its verdict never arrived) for a candidate that
  // did not win is counted at the semantic-critic reserve it was
  // budgeted under, instead of keeping the primary evidence incomplete.
  // The discarded candidate's critic cannot affect the delivered image,
  // and its consumption is bounded by the up-front reserve, whose total
  // the decision still enforces unchanged. Every other call — the
  // winner's generation and critic calls, and every generation call —
  // still counts only by its own report: a null there keeps the
  // per-request path closed exactly as before, as does a critic call
  // that returned a verdict but reported no usage. The raw entries
  // above stay null either way, so the failure record keeps naming
  // every missing report.
  const reportedCalls: CloudflareRasterReportedCallV15[] = [];
  // Indexes into reportedCalls of the verdict-less critic entries the
  // accounted projection below counts at the critic reserve (see the
  // Stage 5 header): non-winning candidates only, recorded as their
  // entries are pushed so the raw list and the projection cannot drift.
  const capAccountedCallIndexes = new Set<number>();
  for (const candidate of attempts) {
    reportedCalls.push({
      candidateIndex: candidate.index,
      retried: candidate.retried,
      call: 'generation',
      // An attempt whose chain threw after generation keeps the report
      // its generation call already gave (preservedReports); the value
      // is the call's own report either way, never an estimate.
      reportedNeurons: candidate.result?.reportedNeurons
        ?? candidate.preservedReports?.generationNeurons
        ?? null,
    });
    if (candidate.semantic) {
      // Every critic call counts, including the bounded format retry's
      // first call: it consumed Neurons too, and reading only the final
      // call's report would understate the request's consumption.
      const criticReports = candidate.semantic.reportedCallsNeurons
        ?? [candidate.semantic.reportedNeurons];
      for (const criticReportedNeurons of criticReports) {
        reportedCalls.push({
          candidateIndex: candidate.index,
          retried: candidate.retried,
          call: 'semantic-critic',
          reportedNeurons: criticReportedNeurons,
        });
      }
    } else if (candidate.preservedReports?.criticAttempted) {
      // The chain threw inside the semantic-critic call: the call was
      // made but reported nothing, so it is entered as unreported in
      // the raw record. When this candidate did not win, the accounted
      // projection counts the entry at the critic reserve instead of
      // letting a discarded candidate's failed critic veto the
      // delivery; the winner's own such entry would keep the evidence
      // incomplete exactly as before.
      if (candidate !== winner) capAccountedCallIndexes.add(reportedCalls.length);
      reportedCalls.push({
        candidateIndex: candidate.index,
        retried: candidate.retried,
        call: 'semantic-critic',
        reportedNeurons: null,
      });
    } else if (candidate.result && candidate.errorCode !== 'RASTER_STRUCTURAL_CRITIC_REJECTED') {
      // Generation produced an image but the semantic verdict (and its
      // usage report) is missing without a structural rejection to explain
      // the absence: count the critic call as unreported. As above, a
      // non-winning candidate's verdict-less entry is cap-accounted in
      // the projection; the raw entry stays null.
      if (candidate !== winner) capAccountedCallIndexes.add(reportedCalls.length);
      reportedCalls.push({
        candidateIndex: candidate.index,
        retried: candidate.retried,
        call: 'semantic-critic',
        reportedNeurons: null,
      });
    }
  }
  // The accounted projection the decision consumes: each call's own
  // report, except the verdict-less critic entries of non-winning
  // candidates recorded above, which count at the semantic-critic
  // reserve they were budgeted under. The reserve total the decision
  // enforces already includes that amount per candidate, so the
  // substitution can never raise the request's accounted consumption
  // past its up-front bound.
  const accountedCallsNeurons = reportedCalls.map((call, index) => (
    call.reportedNeurons
    ?? (capAccountedCallIndexes.has(index)
      ? RASTER_SEMANTIC_CRITIC_RESERVED_NEURONS_V15
      : null)
  ));
  // When every call is accounted for, the aggregate poll
  // can add no evidence: decide judges the complete reports on its
  // primary path, and the polling window (up to 40s) would be pure wait.
  // Skip it and record the aggregate as unobserved (nulls), exactly as
  // when every polling read fails. Only incomplete reports still run the
  // window, where the aggregate delta remains the secondary evidence.
  // The completeness predicate mirrors decide's own (non-empty, every
  // entry a finite number >= 0); totals that are zero or over the
  // reserve still fail closed inside decide, unchanged.
  const reportsComplete = accountedCallsNeurons.length > 0
    && accountedCallsNeurons.every(
      (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0,
    );
  const reconciliation: CloudflareUsageReconciliationV15 = reportsComplete
    ? { reconciled: false, observedDeltaNeurons: null, finalUsedNeurons: null, requests: 0 }
    : await reconcileCloudflareRasterUsageV15(
      auth,
      baseline.usedNeurons,
      reservedNeurons,
      fetchImpl,
      options.usageVerification,
    );
  const decision = decideCloudflareUsageReconciliationV15(
    reconciliation,
    reservedNeurons,
    accountedCallsNeurons,
  );
  if (
    !decision.deliver
    || decision.method === null
    // The aggregate path is carried by the measured delta itself, so it
    // still requires the observation to exist; the per-request path is
    // carried by the request's own reports and may deliver with the
    // aggregate unobserved (observed values then stay null in the usage).
    || (decision.method === 'aggregate-delta'
      && (reconciliation.observedDeltaNeurons === null
        || reconciliation.finalUsedNeurons === null))
  ) {
    const failureUsage: CloudflareRasterReconciliationFailureUsageV15 = {
      date: baseline.date,
      allocationNeurons: CLOUDFLARE_FREE_DAILY_NEURONS_V15,
      usedBeforeNeurons: baseline.usedNeurons,
      reservedNeurons,
      estimatedGenerationNeurons,
      semanticCriticReservedNeurons: RASTER_SEMANTIC_CRITIC_RESERVED_NEURONS_V15,
      candidatesPlanned,
      candidatesGenerated: attempts.filter(candidate => candidate.result).length,
      retryBudgeted,
      observedDeltaNeurons: reconciliation.observedDeltaNeurons,
      usedAfterNeurons: reconciliation.finalUsedNeurons,
      reconciliationMethod: null,
      reportedNeurons: decision.totalReportedNeurons,
      reconciliationReason: decision.reason,
      unreportedCalls: reportedCalls
        .filter((call) => call.reportedNeurons === null)
        .map((call) => {
          const attempt = attempts.find(
            (candidate) => candidate.index === call.candidateIndex && candidate.retried === call.retried,
          );
          // Attach the attempt's captured classification only where the
          // throw is what left this call without a report: the chain
          // was inside the semantic-critic call when it threw
          // (criticAttempted), or it ended before the critic was
          // entered, where the generation call is the only inference
          // call in that span. A call that completed but reported
          // nothing usable keeps nulls — no thrown error explains it.
          const chainError = attempt?.preservedReports
            && (call.call === 'semantic-critic'
              ? attempt.preservedReports.criticAttempted
              : !attempt.preservedReports.criticAttempted)
            ? attempt
            : null;
          return {
            candidateIndex: call.candidateIndex,
            retried: call.retried,
            call: call.call,
            errorCode: chainError?.errorCode ?? null,
            errorDetail: chainError?.errorDetail ?? null,
          };
        }),
      candidateErrors: attempts
        .filter((candidate) => candidate.preservedReports !== null)
        .map((candidate) => ({
          candidateIndex: candidate.index,
          retried: candidate.retried,
          // The exception path always captures a coded error; the
          // fallback only satisfies the type if that ever changed.
          errorCode: candidate.errorCode ?? 'RASTER_GENERATION_FAILED',
          errorDetail: candidate.errorDetail,
        })),
    };
    // Server-side diagnostics only: the snapshot above travels with the
    // thrown error into the failure response, but that response used to
    // be the only place the values survived — the app client reduces the
    // failure to a fixed message and keeps nothing, so a withheld
    // delivery could not be triaged after the fact (production,
    // 2026-11-12). Record the whole snapshot here as well, including
    // every call's own report, so the failure reason and the exact
    // missing reports are recoverable from the server log alone.
    // Numbers, booleans, and machine identifiers only: no prompt text,
    // no image data, no credentials.
    console.info('[raster-free-generation] usage reconciliation failed', {
      reconciliationReason: failureUsage.reconciliationReason,
      reconciliationMethod: failureUsage.reconciliationMethod,
      date: failureUsage.date,
      allocationNeurons: failureUsage.allocationNeurons,
      usedBeforeNeurons: failureUsage.usedBeforeNeurons,
      reservedNeurons: failureUsage.reservedNeurons,
      estimatedGenerationNeurons: failureUsage.estimatedGenerationNeurons,
      semanticCriticReservedNeurons: failureUsage.semanticCriticReservedNeurons,
      candidatesPlanned: failureUsage.candidatesPlanned,
      candidatesGenerated: failureUsage.candidatesGenerated,
      retryBudgeted: failureUsage.retryBudgeted,
      reportedNeurons: failureUsage.reportedNeurons,
      observedDeltaNeurons: failureUsage.observedDeltaNeurons,
      usedAfterNeurons: failureUsage.usedAfterNeurons,
      reportedCalls,
      unreportedCalls: failureUsage.unreportedCalls,
      candidateErrors: failureUsage.candidateErrors,
    });
    throw new CloudflareRasterUsageReconciliationErrorV15(failureUsage);
  }
  const reconciliationMethod = decision.method;
  const deliveryCostEvidence: RasterImageResultV15['costEvidence'] = reconciliationMethod === 'aggregate-delta'
    ? 'post-generation-usage-zero-confirmed'
    : 'per-request-usage-reported; aggregate-reconciliation-deferred';

  const attemptRequests = attempts.reduce((sum, candidate) => sum + candidate.externalNetworkRequests, 0);
  return {
    result: { ...winner.result, costEvidence: deliveryCostEvidence },
    structural: winner.structural,
    semantic: winner.semantic,
    usage: {
      date: baseline.date,
      allocationNeurons: CLOUDFLARE_FREE_DAILY_NEURONS_V15,
      usedBeforeNeurons: baseline.usedNeurons,
      reservedNeurons,
      estimatedGenerationNeurons,
      semanticCriticReservedNeurons: RASTER_SEMANTIC_CRITIC_RESERVED_NEURONS_V15,
      candidatesPlanned,
      candidatesGenerated: attempts.filter(candidate => candidate.result).length,
      retryBudgeted,
      observedDeltaNeurons: reconciliation.observedDeltaNeurons,
      usedAfterNeurons: reconciliation.finalUsedNeurons,
      reconciliationMethod,
      reportedNeurons: decision.totalReportedNeurons,
    },
    quality: {
      promptEnhancement: {
        applied: enhancement.applied,
        model: enhancement.model,
        reason: enhancement.reason,
      },
      candidates: attempts.map(candidate => ({
        index: candidate.index,
        retried: candidate.retried,
        semanticScore: candidate.semantic?.score ?? null,
        passed: Boolean(candidate.semantic?.passed),
        selected: candidate === winner,
      })),
      retryUsed,
      selectedCandidateIndex: winner.index,
    },
    externalNetworkRequests:
      planProofRequests
      + enhancement.externalNetworkRequests
      + 1 // quota baseline read
      + attemptRequests
      + reconciliation.requests,
  };
}

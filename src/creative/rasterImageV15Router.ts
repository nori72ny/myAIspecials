import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { detectSensitiveConversation } from '../legacy/originChatValidation.js';
import { type RasterImageRequestV15, type RasterReferenceImageV15 } from './rasterImageProviderV15.js';
import { planRasterVisualRequestV15 } from './rasterVisualPlannerV15.js';
import {
  applyRasterIpPolicyV15,
  RASTER_IP_POLICY_BLOCK_MESSAGE_V15,
} from './rasterIpPolicyV15.js';
import { readRasterDimensionsV15 } from './rasterImageCriticV15.js';
import { rasterVisualTemplatesV15 } from './rasterVisualTemplatesV15.js';
import { candidatePolicyForRasterRequestV15 } from './rasterTechnicalCriticV15.js';
import {
  generateCloudflareRasterImageFreeProofV15,
  CloudflareRasterCandidatesRejectedErrorV15,
  CloudflareRasterUsageReconciliationErrorV15,
} from './cloudflareRasterFreeGenerationV15.js';

const BASE_BODY_KEYS = new Set(['prompt', 'negativePrompt', 'width', 'height', 'model', 'screenFlowRequest']);
const EDIT_BODY_KEYS = new Set([...BASE_BODY_KEYS, 'referenceImages']);
const MAX_REFERENCE_IMAGES = 4;
const MAX_REFERENCE_IMAGE_BYTES = 768 * 1024;
const MAX_TOTAL_REFERENCE_BYTES = 2 * 1024 * 1024;
const MAX_REFERENCE_DIMENSION_EXCLUSIVE = 512;

function sensitiveKinds(body: unknown): string[] {
  let safeBody = body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    safeBody = {
      ...record,
      ...(record.referenceImages !== undefined
        ? { referenceImages: Array.isArray(record.referenceImages) ? `[${record.referenceImages.length} reference image(s)]` : '[invalid reference images]' }
        : {}),
    };
  }
  let serialized = '';
  try { serialized = JSON.stringify(safeBody ?? {}); } catch { return ['unserializable_input']; }
  return detectSensitiveConversation([{ role: 'user', content: serialized }]);
}

function failRasterParseErrorV15(res: Response, error: unknown) {
  if (error instanceof RasterRequestFieldErrorV15) {
    return fail(res, 400, 'INVALID_RASTER_REQUEST_FIELD', undefined, false, {
      invalidFields: [...error.invalidFields],
    });
  }
  return fail(res, 400, error instanceof Error ? error.message : 'INVALID_RASTER_REQUEST');
}

function fail(
  res: Response,
  status: number,
  code: string,
  message?: string,
  retryable = status >= 500,
  extra?: Record<string, unknown>,
) {
  return res.status(status).json({
    ok: false,
    code,
    message: message ?? code,
    retryable,
    freeOnly: true,
    paidFallbackUsed: false,
    secretDelivery: 'server-only',
    ...extra,
  });
}

function parseReferenceImages(value: unknown): RasterReferenceImageV15[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_REFERENCE_IMAGES) {
    throw new Error('REFERENCE_IMAGE_COUNT_OUT_OF_BOUNDS');
  }
  let totalBytes = 0;
  return value.map((item) => {
    if (typeof item !== 'string') throw new Error('REFERENCE_IMAGE_INVALID');
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(item);
    if (!match) throw new Error('REFERENCE_IMAGE_INVALID');
    const declaredMime = match[1];
    const encoded = match[2];
    if (!declaredMime || !encoded || encoded.length % 4 !== 0) throw new Error('REFERENCE_IMAGE_INVALID');
    const mimeType = declaredMime as RasterReferenceImageV15['mimeType'];
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length < 64 || bytes.length > MAX_REFERENCE_IMAGE_BYTES) {
      throw new Error('REFERENCE_IMAGE_SIZE_OUT_OF_BOUNDS');
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_REFERENCE_BYTES) throw new Error('REFERENCE_IMAGE_TOTAL_SIZE_OUT_OF_BOUNDS');
    const dimensions = readRasterDimensionsV15(bytes, mimeType);
    if (!dimensions) throw new Error('REFERENCE_IMAGE_SIGNATURE_MISMATCH');
    if (dimensions.width >= MAX_REFERENCE_DIMENSION_EXCLUSIVE || dimensions.height >= MAX_REFERENCE_DIMENSION_EXCLUSIVE) {
      throw new Error('REFERENCE_IMAGE_DIMENSION_OUT_OF_BOUNDS');
    }
    return { bytes, mimeType, width: dimensions.width, height: dimensions.height };
  });
}

/**
 * A request-body field mismatch. Carries the offending field names so
 * the 400 response can say WHICH fields are outside the contract
 * (2026-11-29 repair: the composite route's screenFlowRequest was
 * rejected with a bare code and no field name, which made the
 * regression undiagnosable from the response alone).
 */
class RasterRequestFieldErrorV15 extends Error {
  readonly invalidFields: readonly string[];
  constructor(fields: readonly string[]) {
    super('INVALID_RASTER_REQUEST_FIELD');
    this.invalidFields = fields;
  }
}

function parseBody(body: unknown, mode: 'generate' | 'edit' = 'generate'): RasterImageRequestV15 {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('INVALID_RASTER_REQUEST');
  const record = body as Record<string, unknown>;
  const allowedKeys = mode === 'edit' ? EDIT_BODY_KEYS : BASE_BODY_KEYS;
  const unknownKeys = Object.keys(record).filter((key) => !allowedKeys.has(key)).sort();
  if (unknownKeys.length > 0) throw new RasterRequestFieldErrorV15(unknownKeys);
  if (typeof record.prompt !== 'string' || !record.prompt.trim()) throw new Error('INVALID_RASTER_PROMPT');
  if (record.screenFlowRequest !== undefined
    && (typeof record.screenFlowRequest !== 'string'
      || !record.screenFlowRequest.trim()
      || record.screenFlowRequest.length > 4_000)) {
    throw new Error('INVALID_RASTER_SCREEN_FLOW_REQUEST');
  }
  if (record.negativePrompt !== undefined && typeof record.negativePrompt !== 'string') throw new Error('INVALID_RASTER_NEGATIVE_PROMPT');
  if (record.model !== undefined && typeof record.model !== 'string') throw new Error('INVALID_RASTER_MODEL');
  for (const key of ['width', 'height'] as const) {
    if (record[key] !== undefined && (
      typeof record[key] !== 'number'
      || !Number.isInteger(record[key])
      || record[key] < 256
      || record[key] > 1536
    )) {
      throw new Error('INVALID_RASTER_DIMENSION');
    }
  }
  if ((record.width === undefined) !== (record.height === undefined)) throw new Error('INVALID_RASTER_DIMENSION_PAIR');
  const referenceImages = mode === 'edit' ? parseReferenceImages(record.referenceImages) : undefined;
  return {
    prompt: record.prompt,
    negativePrompt: record.negativePrompt as string | undefined,
    width: record.width as number | undefined,
    height: record.height as number | undefined,
    model: record.model as string | undefined,
    referenceImages,
    screenFlowRequest: record.screenFlowRequest as string | undefined,
  };
}

function rasterDeliveryFilename(mimeType: string): string {
  if (mimeType === 'image/png') return 'origin-image.png';
  if (mimeType === 'image/webp') return 'origin-image.webp';
  return 'origin-image.jpg';
}

function cloudflareCredentialsConfigured(env: NodeJS.ProcessEnv): boolean {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim() ?? '';
  return /^[a-f0-9]{32}$/i.test(accountId) && apiToken.length >= 20 && apiToken.length <= 4096;
}

// Proof-stage failures are policy blocks, not transient faults: an immediate
// retry cannot change plan, quota, evidence, or reconciliation state.
const NON_RETRYABLE_GENERATION_CODES = new Set([
  'RASTER_GENERATION_DISABLED_ZERO_COST_POLICY',
  'CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED',
  'CLOUDFLARE_MODEL_NOT_PRICED_FOR_FREE_PROOF',
  'CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED',
  'CLOUDFLARE_WORKERS_PLAN_UNVERIFIED',
  'CLOUDFLARE_BILLING_READ_REQUIRED',
  'CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED',
  'CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN',
  'CLOUDFLARE_WORKERS_AI_PERMISSION_REQUIRED',
  'RASTER_PRICING_EVIDENCE_STALE',
  'RASTER_PRICING_EVIDENCE_INVALID',
  'CLOUDFLARE_FREE_ALLOCATION_INSUFFICIENT',
  'CLOUDFLARE_DAILY_USAGE_UNVERIFIED',
  'CLOUDFLARE_USAGE_RECONCILIATION_FAILED',
]);

export function createRasterImageV15Router(
  _env: NodeJS.ProcessEnv = process.env,
  // 門番 (gateFetch 'image') 経由の送信口を必須注入する。
  // 既定の global fetch へは落ちない (置換バッチB4a)。
  fetchImpl: typeof fetch,
) {
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_NOT_INJECTED');
  const router = Router();

  router.get('/api/creative/v1.5/raster/status', (_req, res) => {
    // Public status must never fan out to provider/billing APIs. It reports only
    // locally known, conservative state; live qualification is handled separately.
    return res.status(503).json({
      ok: false,
      ready: false,
      providerId: null,
      model: null,
      zeroCostVerified: false,
      freeAllocationEligible: false,
      secretDelivery: 'server-only',
      externalNetwork: false,
      reason: 'STATUS_NOT_LIVE_VERIFIED',
      providerAgnostic: true,
      registryVersion: 'raster-provider-registry-v1',
      providers: [],
      freeOnly: true,
      paidFallbackEnabled: false,
      supportedTasks: [],
      rasterCritic: {
        version: 'raster-structural-critic-v1',
        failClosed: true,
        checks: ['decodable-dimensions', 'dimensions-within-origin-bounds', 'requested-dimensions-match', 'nontrivial-image-payload'],
      },
      technicalPixelCritic: {
        version: 'raster-technical-critic-v1',
        implemented: true,
        execution: 'available-local-module',
        deliveryGateWired: true,
        checks: ['non-empty-alpha', 'non-uniform-content', 'black-white-clipping', 'minimum-information-density'],
        semanticVisionJudgment: false,
      },
      semanticVisionCritic: {
        version: 'raster-semantic-critic-v1',
        implemented: true,
        freeOnly: true,
        costEvidence: 'free-allocation-preflight-only; per-request-usage-unverified',
        paidFallbackEnabled: false,
        secretDelivery: 'server-only',
        deliveryGateWired: true,
        // The semantic gate is wired into the guarded generation pipeline and
        // runs per request once Cloudflare credentials are configured. This
        // status read stays local-only (no provider fan-out), so enablement
        // reflects configuration presence, not a live probe.
        enabled: cloudflareCredentialsConfigured(_env),
        activationGate: 'cloudflare-free-proof-pipeline-v1',
      },
      templateEngine: {
        version: 'raster-template-engine-v1',
        templates: rasterVisualTemplatesV15().map(template => ({
          id: template.id,
          platform: template.platform,
          width: template.width,
          height: template.height,
          safeMarginPct: template.safeMarginPct,
          typographyZone: template.typographyZone,
        })),
      },
      modelBasedImageEditing: false,
      referenceImagePolicy: {
        transport: 'data-url-only',
        remoteUrlsAllowed: false,
        maxImages: MAX_REFERENCE_IMAGES,
        maxBytesPerImage: MAX_REFERENCE_IMAGE_BYTES,
        maxTotalBytes: MAX_TOTAL_REFERENCE_BYTES,
        maxDimensionExclusive: MAX_REFERENCE_DIMENSION_EXCLUSIVE,
        mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
      },
    });
  });

  router.post('/api/creative/v1.5/raster/plan', (req, res) => {
    const kinds = sensitiveKinds(req.body);
    if (kinds.length > 0) return fail(res, 422, 'SENSITIVE_INPUT_BLOCKED');

    try {
      const input = parseBody(req.body);
      // Copyright policy (2026-11-16): the same guard the generate/edit
      // handler applies, so a plan preview can never promise a request
      // the generation path would refuse or rewrite differently.
      const ipPolicy = applyRasterIpPolicyV15(input.prompt);
      if (ipPolicy.action === 'block') {
        return fail(res, 422, 'RASTER_IP_IMITATION_BLOCKED', RASTER_IP_POLICY_BLOCK_MESSAGE_V15, false);
      }
      // Composite flow: plan from the original request text when the
      // client supplied it (purpose / exact text live there); the
      // generation prompt itself stays the derived base prompt.
      let planningSource = ipPolicy.prompt;
      if (input.screenFlowRequest) {
        const screenPolicy = applyRasterIpPolicyV15(input.screenFlowRequest);
        if (screenPolicy.action === 'block') {
          return fail(res, 422, 'RASTER_IP_IMITATION_BLOCKED', RASTER_IP_POLICY_BLOCK_MESSAGE_V15, false);
        }
        planningSource = screenPolicy.prompt;
      }
      const plan = planRasterVisualRequestV15(planningSource, { width: input.width, height: input.height });
      return res.status(plan.ready ? 200 : 409).json({
        ok: plan.ready,
        code: plan.ready ? 'RASTER_PLAN_READY' : 'IMAGE_REQUIREMENTS_INCOMPLETE',
        plan,
        ...(ipPolicy.action === 'rewrite' ? { ipPolicy: { action: 'rewritten' as const } } : {}),
        candidatePolicy: candidatePolicyForRasterRequestV15(ipPolicy.prompt, plan.purpose),
        freeOnly: true,
        paidFallbackUsed: false,
        providerExecutions: 0,
      });
    } catch (error) {
      return failRasterParseErrorV15(res, error);
    }
  });

  const handler = (mode: 'generate' | 'edit') => async (req: Request, res: Response) => {
    const kinds = sensitiveKinds(req.body);
    if (kinds.length > 0) {
      return fail(res, 422, 'SENSITIVE_INPUT_BLOCKED', '機密・個人情報の可能性があるため、外部画像プロバイダへ送信しませんでした。');
    }

    let input: RasterImageRequestV15;
    try {
      input = parseBody(req.body, mode);
    } catch (error) {
      return failRasterParseErrorV15(res, error);
    }

    // Copyright policy (owner policy, adopted 2026-11-16), enforced
    // deterministically before planning and before any provider call:
    // a request whose subject is an existing character, brand, or logo
    // is refused with a plain-language explanation (the same 422
    // refusal shape as the sensitive-input block above); a request
    // that only carries the protected name as a style qualifier or a
    // brand mention proceeds with that span removed, and the removal
    // is surfaced on the delivery headers below.
    const ipPolicy = applyRasterIpPolicyV15(input.prompt);
    if (ipPolicy.action === 'block') {
      return fail(res, 422, 'RASTER_IP_IMITATION_BLOCKED', RASTER_IP_POLICY_BLOCK_MESSAGE_V15, false);
    }
    if (ipPolicy.action === 'rewrite') {
      input = { ...input, prompt: ipPolicy.prompt };
    }

    // Composite flow: when the client supplied the original request
    // text (screenFlowRequest), planning reads it — the exact text and
    // purpose live there, while `prompt` is the derived text-free
    // base-image prompt used for generation. The same IP policy applies
    // to the planning source.
    let planningSource = input.prompt;
    if (input.screenFlowRequest) {
      const screenPolicy = applyRasterIpPolicyV15(input.screenFlowRequest);
      if (screenPolicy.action === 'block') {
        return fail(res, 422, 'RASTER_IP_IMITATION_BLOCKED', RASTER_IP_POLICY_BLOCK_MESSAGE_V15, false);
      }
      planningSource = screenPolicy.prompt;
    }
    let plan: ReturnType<typeof planRasterVisualRequestV15>;
    try {
      plan = planRasterVisualRequestV15(planningSource, { width: input.width, height: input.height });
    } catch (error) {
      return fail(res, 400, error instanceof Error ? error.message : 'INVALID_RASTER_REQUEST');
    }
    if (!plan.ready) {
      return res.status(409).json({
        ok: false,
        code: 'IMAGE_REQUIREMENTS_INCOMPLETE',
        message: '画像の仕上がりを大きく左右する情報が不足しています。',
        questions: plan.questions,
        plan: {
          version: plan.version,
          purpose: plan.purpose,
          platform: plan.platform,
          width: plan.width,
          height: plan.height,
        },
        candidatePolicy: candidatePolicyForRasterRequestV15(input.prompt, plan.purpose),
        freeOnly: true,
        paidFallbackUsed: false,
        providerExecutions: 0,
        secretDelivery: 'server-only',
      });
    }

    // Release safety boundary: raster inference stays disabled unless the
    // guarded Cloudflare Free proof pipeline is configured server-side. The
    // pipeline itself enforces, per request and before any inference is sent:
    // pricing-evidence freshness, Workers Free plan proof, a quota pre-check
    // against today's measured Neuron usage, critic delivery gates, and
    // post-generation usage reconciliation. Any stage that cannot be proven
    // fails closed and no image is delivered. Pollinations is never used:
    // its credit balance can draw from paid funds, so a structural $0.00
    // proof is impossible there.
    if (!cloudflareCredentialsConfigured(_env)) {
      // Attempt log (2026-12-25): failure code and mode only — never the
      // prompt, secrets, or personal data — so a stopped image route is
      // diagnosable from function logs instead of silent.
      console.warn('[origin-raster] generation attempt failed', {
        code: 'RASTER_GENERATION_DISABLED_ZERO_COST_POLICY',
        durationMs: 0,
        mode,
      });
      return fail(
        res,
        503,
        'RASTER_GENERATION_DISABLED_ZERO_COST_POLICY',
        'リクエスト単位で費用0円を事前保証できないため、AI画像生成・編集は停止しています。',
        false,
      );
    }

    const generationStartedAtMs = Date.now();
    try {
      const delivery = await generateCloudflareRasterImageFreeProofV15(
        { ...input, width: plan.width, height: plan.height },
        _env,
        fetchImpl,
        {
          maxCandidates: candidatePolicyForRasterRequestV15(input.prompt, plan.purpose).recommendedCandidates,
          planContext: {
            exactText: plan.exactText,
            requiresDeterministicTypography: plan.requiresDeterministicTypography,
            typographyZone: plan.typographyZone,
            requestedPlainBand: plan.requestedPlainBand ?? null,
            clockHandSpec: plan.clockHandSpec ?? null,
          },
        },
      );
      const { result } = delivery;
      // Success is delivered as the raw image bytes plus the evidence
      // header chain the client verifies fail-closed (App.tsx) — the
      // contract the pre-2026-10-31 binary delivery used. The JSON success
      // shape introduced with the free-proof re-enablement never matched
      // that contract, so every successful generation was rejected by the
      // client's first verification gate (IMAGE_DELIVERY_TRIAGE_2026-11-13).
      // Error responses stay JSON (the fail() helper and the branches
      // above/below); only this success response is binary.
      const planSha256 = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${rasterDeliveryFilename(result.mimeType)}"`);
      res.setHeader('X-Origin-Structural-Verified', 'true');
      if (delivery.semantic.passed) res.setHeader('X-Origin-Visual-Verified', 'true');
      res.setHeader('X-Origin-Visual-Sha256', result.sha256);
      res.setHeader('X-Origin-Visual-Generation-Id', `raster-${result.sha256.slice(0, 24)}`);
      res.setHeader('X-Origin-Visual-Brain', 'visual-brain-v1');
      res.setHeader('X-Origin-Visual-Plan', plan.version);
      res.setHeader('X-Origin-Visual-Plan-Sha256', planSha256);
      res.setHeader('X-Origin-Visual-Purpose', plan.purpose);
      res.setHeader('X-Origin-Visual-Typography-Overlay', plan.requiresDeterministicTypography ? 'recommended' : 'not-required');
      res.setHeader('X-Origin-Visual-Critic', delivery.structural.version);
      res.setHeader('X-Origin-Visual-Quality-Score', String(delivery.structural.score));
      res.setHeader('X-Origin-Visual-Actual-Width', String(delivery.structural.actualWidth));
      res.setHeader('X-Origin-Visual-Actual-Height', String(delivery.structural.actualHeight));
      res.setHeader('X-Origin-Visual-Width', String(result.width));
      res.setHeader('X-Origin-Visual-Height', String(result.height));
      res.setHeader('X-Origin-Visual-Task', mode);
      if (ipPolicy.action === 'rewrite') res.setHeader('X-Origin-Visual-Ip-Policy', 'rewritten');
      res.setHeader('X-Origin-Visual-Reference-Count', String(input.referenceImages?.length ?? 0));
      res.setHeader('X-Origin-Visual-Provider', result.providerId);
      res.setHeader('X-Origin-Visual-Model', result.model);
      res.setHeader('X-Origin-Cost-Usd', '0');
      res.setHeader('X-Origin-Free-Only', 'true');
      res.setHeader('X-Origin-Paid-Fallback', 'false');
      res.setHeader('X-Origin-Secret-Delivery', 'server-only');
      // Neurons usage evidence, in the same three values the free-proof
      // pipeline's usage record carries (and the batch-1 measurement read
      // from the JSON success shape before the binary delivery contract):
      // the day's measured total before this request, the aggregate total
      // observed after it, and the total the request's own inference
      // calls reported for themselves. A value the pipeline could not
      // observe stays absent rather than being estimated: used-after is
      // null when delivery was carried by the per-request reports (the
      // aggregate poll is skipped then), and reported is null when at
      // least one call reported nothing usable.
      res.setHeader('X-Origin-Cf-Neurons-Used-Before', String(delivery.usage.usedBeforeNeurons));
      if (delivery.usage.usedAfterNeurons !== null) {
        res.setHeader('X-Origin-Cf-Neurons-Used-After', String(delivery.usage.usedAfterNeurons));
      }
      if (delivery.usage.reportedNeurons !== null) {
        res.setHeader('X-Origin-Cf-Neurons-Reported', String(delivery.usage.reportedNeurons));
      }
      return res.status(200).send(result.bytes);
    } catch (error) {
      // Attempt log (2026-12-25): sanitized failure code, duration, and
      // mode only — never the prompt, secrets, or personal data.
      const attemptCode = error instanceof CloudflareRasterUsageReconciliationErrorV15
        ? 'CLOUDFLARE_USAGE_RECONCILIATION_FAILED'
        : error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message)
          ? error.message
          : 'RASTER_GENERATION_FAILED';
      console.warn('[origin-raster] generation attempt failed', {
        code: attemptCode,
        durationMs: Date.now() - generationStartedAtMs,
        mode,
      });
      if (error instanceof CloudflareRasterUsageReconciliationErrorV15) {
        // Reconciliation blocks carry the observed usage snapshot so the
        // failure is diagnosable from the response alone (which evidence
        // was missing, what the aggregate showed, what the request's own
        // calls reported).
        return fail(res, 503, 'CLOUDFLARE_USAGE_RECONCILIATION_FAILED', undefined, false, {
          usage: error.usage,
        });
      }
      const code = error instanceof Error ? error.message : 'RASTER_GENERATION_FAILED';
      // Candidate diagnostics + failure attestation (2026-12-23): the
      // client retry gate reads the three attestation fields and only
      // retries the generic code when all are explicitly true. The
      // diagnostics let a final failure be attributed from the response
      // alone. Identifiers and numbers only.
      const rejectionExtra = error instanceof CloudflareRasterCandidatesRejectedErrorV15
        ? {
          candidateDiagnostics: error.candidateDiagnostics,
          genericCauseAttestedTransient: error.attestation.genericCauseAttestedTransient,
          freeProofVerified: error.attestation.freeProofVerified,
          priceEvidenceFresh: error.attestation.priceEvidenceFresh,
        }
        : undefined;
      if (code === 'RASTER_STRUCTURAL_CRITIC_REJECTED' || code === 'RASTER_SEMANTIC_CRITIC_REJECTED') {
        return fail(
          res,
          422,
          code,
          '生成された画像が品質ゲートを通過しなかったため、配信しませんでした。',
          false,
          rejectionExtra,
        );
      }
      const safeCode = /^[A-Z0-9_]{3,80}$/.test(code) ? code : 'RASTER_GENERATION_FAILED';
      return fail(
        res,
        503,
        safeCode,
        undefined,
        NON_RETRYABLE_GENERATION_CODES.has(safeCode) ? false : undefined,
        rejectionExtra,
      );
    }
  };

  router.post('/api/creative/v1.5/raster/generate', handler('generate'));
  router.post('/api/creative/v1.5/raster/edit', handler('edit'));
  router.post('/api/generate-image', handler('generate'));

  return router;
}

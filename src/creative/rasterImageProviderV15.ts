import { createHash } from 'node:crypto';

const POLLINATIONS_ORIGIN = 'https://gen.pollinations.ai';
const DEFAULT_MODEL = 'tomdacatto/sana';
const AUDITED_ZERO_COST_MODELS = new Set(['tomdacatto/sana']);
const MAX_PROMPT_CHARS = 2_000;
const MAX_POLLEN_KEY_BUDGET = 5;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_RESPONSE_BYTES = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 64 * 1024;
const IMAGE_GENERATION_TIMEOUT_MS = 45_000;
const MODEL_DISCOVERY_TIMEOUT_MS = 10_000;
const USAGE_VERIFY_ATTEMPTS = 7;
const USAGE_VERIFY_DELAY_MS = 7_000;
const USAGE_VERIFY_TOTAL_MS = 50_000;
const USAGE_VERIFY_REQUEST_TIMEOUT_MS = 4_000;

export type RasterImageSizeV15 = {
  width: number;
  height: number;
};

export type RasterReferenceImageV15 = {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
};

export type RasterImageRequestV15 = {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  model?: string;
  referenceImages?: readonly RasterReferenceImageV15[];
  /**
   * The original free-form request the generation prompt was derived
   * from (the composite/typography flow: `prompt` carries the text-free
   * base-image prompt, this carries the user's original wording with
   * the exact text). When present, planning (purpose / exact text /
   * typography) reads this field; generation still uses `prompt`.
   * Accepted since the field-named-400 repair (2026-11-29): earlier
   * builds rejected it as an unknown field, which broke the composite
   * route with an opaque 400.
   */
  screenFlowRequest?: string;
};

export type RasterProviderStatusV15 = {
  configured: boolean;
  ready: boolean;
  providerId: 'pollinations-zero-cost' | 'cloudflare-workers-ai-free';
  model: string | null;
  // True only when an individual generation is correlated with a zero-cost usage record.
  zeroCostVerified: boolean;
  // Account-level non-billable Free allocation and hard-quota eligibility; not per-request cost proof.
  freeAllocationEligible?: boolean;
  paidFallbackEnabled: false;
  paymentMethodRequired: false;
  secretDelivery: 'server-only';
  externalNetwork: true;
  reason: string | null;
};

export type RasterImageResultV15 = {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  sha256: string;
  model: string;
  providerId: 'pollinations-zero-cost' | 'cloudflare-workers-ai-free';
  width: number;
  height: number;
  costEvidence: 'post-generation-usage-zero-confirmed' | 'free-allocation-preflight-only; per-request-usage-unverified' | 'per-request-usage-reported; aggregate-reconciliation-deferred';
  freeOnly: true;
  externalNetworkRequests: number;
};

type PollinationsImageModel = {
  id?: unknown;
  name?: unknown;
  aliases?: unknown;
  category?: unknown;
  title?: unknown;
  description?: unknown;
  community?: unknown;
  pricing?: unknown;
  pricing_variants?: unknown;
  paid_only?: unknown;
  input_modalities?: unknown;
  output_modalities?: unknown;
};

type PollinationsKeyInfoV15 = {
  valid?: unknown;
  type?: unknown;
  permissions?: unknown;
  pollenBudget?: unknown;
  questPollenOnly?: unknown;
};

function boundedInt(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback;
  return Math.max(256, Math.min(1536, value));
}

function pricingProof(value: unknown): 'numeric-zero' | 'explicit-free-marker' | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.currency !== 'pollen') return null;
  const priceEntries = Object.entries(record).filter(([key]) => key !== 'currency');
  if (priceEntries.length === 0) return 'explicit-free-marker';
  return priceEntries.every(([, item]) => {
    if (typeof item === 'number') return Number.isFinite(item) && item === 0;
    if (typeof item === 'string' && /^0(?:\.0+)?$/.test(item.trim())) return true;
    return false;
  }) ? 'numeric-zero' : null;
}

function modelAliases(model: PollinationsImageModel): string[] {
  if (!Array.isArray(model.aliases)) return [];
  return model.aliases.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map(value => value.trim());
}

function modelIsAudited(model: PollinationsImageModel): boolean {
  const names = [modelName(model), ...modelAliases(model)].filter((value): value is string => Boolean(value));
  return names.some(name => AUDITED_ZERO_COST_MODELS.has(name));
}

function modelIsVerifiedZeroCost(model: PollinationsImageModel): boolean {
  const name = modelName(model);
  if (!name || !modelIsAudited(model)) return false;
  if (model.category !== 'image' || model.paid_only === true) return false;
  const proof = pricingProof(model.pricing);
  if (!proof) return false;
  if (proof === 'explicit-free-marker') {
    const title = typeof model.title === 'string' ? model.title.toLowerCase() : '';
    const description = typeof model.description === 'string' ? model.description.toLowerCase() : '';
    if (model.community !== true || !title.includes('free') || !description.includes('free image model')) return false;
  }
  if (Array.isArray(model.pricing_variants) && model.pricing_variants.some((variant) => {
    if (!variant || typeof variant !== 'object') return true;
    return pricingProof((variant as Record<string, unknown>).pricing) !== 'numeric-zero';
  })) return false;
  const outputs = Array.isArray(model.output_modalities) ? model.output_modalities : [];
  return outputs.includes('image');
}

function modelName(model: PollinationsImageModel): string | null {
  if (typeof model.id === 'string' && model.id.trim()) return model.id.trim();
  return typeof model.name === 'string' && model.name.trim() ? model.name.trim() : null;
}

function catalogRows(value: unknown): PollinationsImageModel[] {
  const rows = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>).data)
      ? (value as Record<string, unknown>).data as unknown[]
      : [];
  return rows.filter((item): item is PollinationsImageModel => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
}

function preferredAuditedName(model: PollinationsImageModel, preferredModel: string): string | null {
  const canonical = modelName(model);
  if (!canonical || !modelIsVerifiedZeroCost(model)) return null;
  if (canonical === preferredModel || modelAliases(model).includes(preferredModel)) return preferredModel;
  return AUDITED_ZERO_COST_MODELS.has(canonical) ? canonical : null;
}

function detectImageMime(bytes: Buffer): RasterImageResultV15['mimeType'] | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

function readRasterDimensionsV15(bytes: Buffer, mimeType: RasterImageResultV15['mimeType']): RasterImageSizeV15 | null {
  if (mimeType === 'image/png') {
    if (bytes.length < 24) return null;
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mimeType === 'image/jpeg') {
    let offset = 2;
    const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    while (offset + 3 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) break;
      const marker = bytes[offset];
      offset += 1;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      if (offset + 1 >= bytes.length) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (sofMarkers.has(marker) && length >= 7) {
        const height = bytes.readUInt16BE(offset + 3);
        const width = bytes.readUInt16BE(offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += length;
    }
    return null;
  }

  if (mimeType === 'image/webp') {
    if (bytes.length < 30 || bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP') return null;
    const chunk = bytes.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + bytes.readUIntLE(24, 3);
      const height = 1 + bytes.readUIntLE(27, 3);
      return { width, height };
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const b1 = bytes[21], b2 = bytes[22], b3 = bytes[23], b4 = bytes[24];
      const width = 1 + (((b2 & 0x3f) << 8) | b1);
      const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      return { width, height };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = bytes.readUInt16LE(26) & 0x3fff;
      const height = bytes.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  return null;
}

export async function readBoundedProviderBodyV15(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('RASTER_RESPONSE_SIZE_OUT_OF_BOUNDS');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('RASTER_RESPONSE_SIZE_OUT_OF_BOUNDS');
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function decodeImageResponseBody(body: Buffer): { bytes: Buffer; mimeType: RasterImageResultV15['mimeType'] } {
  if (body.length <= 0 || body.length > MAX_IMAGE_RESPONSE_BYTES) throw new Error('RASTER_RESPONSE_SIZE_OUT_OF_BOUNDS');
  let parsed: unknown;
  try { parsed = JSON.parse(body.toString('utf8')); }
  catch { throw new Error('INVALID_RASTER_PROVIDER_JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('INVALID_RASTER_PROVIDER_JSON');
  const data = (parsed as Record<string, unknown>).data;
  if (!Array.isArray(data) || data.length !== 1 || !data[0] || typeof data[0] !== 'object' || Array.isArray(data[0])) {
    throw new Error('INVALID_RASTER_PROVIDER_PAYLOAD');
  }
  const row = data[0] as Record<string, unknown>;
  const encoded = typeof row.b64_json === 'string' ? row.b64_json : '';
  if (!encoded || encoded.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('INVALID_RASTER_BASE64');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length <= 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error('RASTER_IMAGE_SIZE_OUT_OF_BOUNDS');
  const detectedMime = detectImageMime(bytes);
  if (!detectedMime) throw new Error('RASTER_IMAGE_SIGNATURE_MISMATCH');
  if (typeof row.media_type === 'string' && row.media_type && row.media_type !== detectedMime) {
    throw new Error('RASTER_IMAGE_MIME_MISMATCH');
  }
  return { bytes, mimeType: detectedMime };
}

function normalizePrompt(input: RasterImageRequestV15): string {
  const prompt = input.prompt.normalize('NFKC').trim();
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) throw new Error('INVALID_RASTER_PROMPT');
  const negative = input.negativePrompt?.normalize('NFKC').trim();
  return negative ? `${prompt}\n\nAvoid: ${negative.slice(0, 1_000)}` : prompt;
}

async function timedFetch(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs = IMAGE_GENERATION_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' });
  } finally {
    clearTimeout(timer);
  }
}

function authHeaders(apiKey: string): HeadersInit {
  return {
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'ORIGIN-Personal/1.5',
    Accept: 'application/json',
  };
}

async function verifyScopedPollinationsKeyV15(
  apiKey: string,
  expectedModel: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const response = await timedFetch(
    `${POLLINATIONS_ORIGIN}/account/key`,
    { method: 'GET', headers: authHeaders(apiKey), cache: 'no-store' },
    fetchImpl,
    MODEL_DISCOVERY_TIMEOUT_MS,
  );
  if (!response.ok) return false;
  let parsed: PollinationsKeyInfoV15;
  try { parsed = await response.json() as PollinationsKeyInfoV15; }
  catch { return false; }
  if (parsed.valid !== true || parsed.type !== 'secret') return false;
  if (!parsed.permissions || typeof parsed.permissions !== 'object' || Array.isArray(parsed.permissions)) return false;
  const permissions = parsed.permissions as Record<string, unknown>;
  const models = permissions.models;
  if (!Array.isArray(models) || models.length !== 1 || models[0] !== expectedModel) return false;
  // A finite key budget caps worst-case exposure; questPollenOnly separately
  // prevents paid-wallet spending. Require both guards, not an unlimited key.
  if (typeof parsed.pollenBudget !== 'number'
    || !Number.isFinite(parsed.pollenBudget)
    || parsed.pollenBudget <= 0
    || parsed.pollenBudget > MAX_POLLEN_KEY_BUDGET
    || parsed.questPollenOnly !== true) return false;
  return true;
}

export async function discoverZeroCostPollinationsModelV15(
  apiKey: string,
  preferredModel = DEFAULT_MODEL,
  // 門番 (gateFetch 'image') 経由の送信口を必須注入する。
  // 既定の global fetch へは落ちない (置換バッチB4b)。
  fetchImpl: typeof fetch,
): Promise<string | null> {
  if (!apiKey.trim()) return null;
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_NOT_INJECTED');
  const response = await timedFetch(
    `${POLLINATIONS_ORIGIN}/v1/models`,
    { method: 'GET', headers: authHeaders(apiKey), cache: 'no-store' },
    fetchImpl,
    MODEL_DISCOVERY_TIMEOUT_MS,
  );
  if (!response.ok) return null;
  const parsed = await response.json() as unknown;
  const zeroCostModels = catalogRows(parsed)
    .filter(model => model.category === 'image')
    .map(model => preferredAuditedName(model, preferredModel))
    .filter((name): name is string => Boolean(name));
  return zeroCostModels.includes(preferredModel) ? preferredModel : null;
}

export async function getRasterProviderStatusV15(
  env: NodeJS.ProcessEnv = process.env,
  // 門番 (gateFetch 'image') 経由の送信口を必須注入する。
  // 既定の global fetch へは落ちない (置換バッチB4b)。
  fetchImpl: typeof fetch,
): Promise<RasterProviderStatusV15> {
  const apiKey = env.POLLINATIONS_API_KEY?.trim() ?? '';
  if (!apiKey) {
    return {
      configured: false,
      ready: false,
      providerId: 'pollinations-zero-cost',
      model: null,
      zeroCostVerified: false,
      paidFallbackEnabled: false,
      paymentMethodRequired: false,
      secretDelivery: 'server-only',
      externalNetwork: true,
      reason: 'POLLINATIONS_KEY_NOT_CONFIGURED',
    };
  }
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_NOT_INJECTED');

  try {
    const requestedModel = env.ORIGIN_IMAGE_MODEL || DEFAULT_MODEL;
    const scopedKey = await verifyScopedPollinationsKeyV15(apiKey, requestedModel, fetchImpl);
    if (!scopedKey) {
      return {
        configured: true,
        ready: false,
        providerId: 'pollinations-zero-cost',
        model: null,
        zeroCostVerified: false,
        paidFallbackEnabled: false,
        paymentMethodRequired: false,
        secretDelivery: 'server-only',
        externalNetwork: true,
        reason: 'POLLINATIONS_KEY_SCOPE_INVALID',
      };
    }
    const model = await discoverZeroCostPollinationsModelV15(apiKey, requestedModel, fetchImpl);
    return {
      configured: true,
      ready: Boolean(model),
      providerId: 'pollinations-zero-cost',
      model,
      // The scoped Quest-Pollen-only key and zero-priced model make this eligible for the free lane,
      // but the public usage API does not correlate a usage event to this exact generation request.
      zeroCostVerified: false,
      freeAllocationEligible: Boolean(model),
      paidFallbackEnabled: false,
      paymentMethodRequired: false,
      secretDelivery: 'server-only',
      externalNetwork: true,
      reason: model ? null : 'NO_VERIFIED_ZERO_COST_RASTER_MODEL',
    };
  } catch {
    return {
      configured: true,
      ready: false,
      providerId: 'pollinations-zero-cost',
      model: null,
      zeroCostVerified: false,
      paidFallbackEnabled: false,
      paymentMethodRequired: false,
      secretDelivery: 'server-only',
      externalNetwork: true,
      reason: 'PROVIDER_DISCOVERY_FAILED',
    };
  }
}

type PollinationsUsageRowV15 = Record<string, unknown>;

async function fetchKeyUsageRowsV15(
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<PollinationsUsageRowV15[] | null> {
  const response = await timedFetch(
    `${POLLINATIONS_ORIGIN}/account/key/usage?format=json&limit=50&days=1`,
    { method: 'GET', headers: authHeaders(apiKey), cache: 'no-store' },
    fetchImpl,
    timeoutMs,
  );
  if (!response.ok) return null;
  const parsed = await response.json() as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const usage = (parsed as Record<string, unknown>).usage;
  if (!Array.isArray(usage)) return null;
  return usage.filter((entry): entry is PollinationsUsageRowV15 =>
    Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry));
}

function usageEventId(row: PollinationsUsageRowV15): string | null {
  return typeof row.cursor_event_id === 'string' && row.cursor_event_id.trim()
    ? row.cursor_event_id.trim()
    : null;
}

async function captureUsageBaselineV15(
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<Set<string> | null> {
  const rows = await fetchKeyUsageRowsV15(apiKey, fetchImpl, USAGE_VERIFY_REQUEST_TIMEOUT_MS);
  if (!rows) return null;
  const ids = rows.map(usageEventId);
  if (ids.some((id) => id === null)) return null;
  const uniqueIds = new Set(ids as string[]);
  // Duplicate cursor IDs make the baseline internally inconsistent. Do not
  // proceed to a billable/externally executed generation with a corrupt baseline.
  if (uniqueIds.size !== ids.length) return null;
  return uniqueIds;
}

type UsageVerificationOptionsV15 = {
  attempts?: number;
  delayMs?: number;
  totalMs?: number;
};

async function observeLatestZeroCostUsageV15(
  apiKey: string,
  model: string,
  baselineEventIds: ReadonlySet<string>,
  fetchImpl: typeof fetch,
  options: UsageVerificationOptionsV15 = {},
): Promise<{ observed: boolean; requests: number }> {
  const attempts = Math.max(1, Math.min(10, options.attempts ?? USAGE_VERIFY_ATTEMPTS));
  const delayMs = Math.max(0, Math.min(10_000, options.delayMs ?? USAGE_VERIFY_DELAY_MS));
  const totalMs = Math.max(1_000, Math.min(55_000, options.totalMs ?? USAGE_VERIFY_TOTAL_MS));
  const deadline = Date.now() + totalMs;
  let requests = 0;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0 && delayMs > 0) {
      const remainingBeforeDelay = deadline - Date.now();
      if (remainingBeforeDelay <= delayMs) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let rows: PollinationsUsageRowV15[] | null = null;
    try {
      rows = await fetchKeyUsageRowsV15(
        apiKey,
        fetchImpl,
        Math.min(USAGE_VERIFY_REQUEST_TIMEOUT_MS, remaining),
      );
    } catch {
      // Usage reconciliation is read-only. A transient transport/JSON failure
      // must not escape as a retryable generation error after the image request.
      requests += 1;
      continue;
    }
    requests += 1;
    if (!rows) continue;
    const matching = rows.filter((row) => {
      const eventId = usageEventId(row);
      return eventId !== null
        && !baselineEventIds.has(eventId)
        && row.model === model
        && row.type === 'generate.image';
    });
    if (matching.length === 0) continue;
    // The usage API does not expose a generation-request correlation key here.
    // More than one new matching event is ambiguous; never aggregate it into a pass.
    if (matching.length !== 1) return { observed: false, requests };
    const [event] = matching;
    return {
      observed: typeof event.cost_usd === 'number'
        && Number.isFinite(event.cost_usd)
        && event.cost_usd === 0
        && event.meter_source === 'tier'
        && typeof event.output_image_tokens === 'number'
        && Number.isFinite(event.output_image_tokens)
        && event.output_image_tokens >= 1,
      requests,
    };
  }

  return { observed: false, requests };
}

export async function generateRasterImageV15(
  input: RasterImageRequestV15,
  env: NodeJS.ProcessEnv = process.env,
  // 門番 (gateFetch 'image') 経由の送信口を必須注入する。
  // 既定の global fetch へは落ちない (置換バッチB4b)。
  fetchImpl: typeof fetch,
  usageVerification: UsageVerificationOptionsV15 = {},
): Promise<RasterImageResultV15> {
  const apiKey = env.POLLINATIONS_API_KEY?.trim() ?? '';
  if (!apiKey) throw new Error('POLLINATIONS_KEY_NOT_CONFIGURED');
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_NOT_INJECTED');

  const prompt = normalizePrompt(input);
  const requestedModel = input.model?.trim() || env.ORIGIN_IMAGE_MODEL || DEFAULT_MODEL;
  const scopedKey = await verifyScopedPollinationsKeyV15(apiKey, requestedModel, fetchImpl);
  if (!scopedKey) throw new Error('POLLINATIONS_KEY_SCOPE_INVALID');
  const verifiedModel = await discoverZeroCostPollinationsModelV15(apiKey, requestedModel, fetchImpl);
  if (!verifiedModel) throw new Error('NO_VERIFIED_ZERO_COST_RASTER_MODEL');
  if (requestedModel !== verifiedModel && input.model) throw new Error('REQUESTED_IMAGE_MODEL_NOT_ZERO_COST');

  const baselineEventIds = await captureUsageBaselineV15(apiKey, fetchImpl);
  if (!baselineEventIds) throw new Error('USAGE_BASELINE_UNAVAILABLE');

  const size: RasterImageSizeV15 = {
    width: boundedInt(input.width, 1024),
    height: boundedInt(input.height, 1024),
  };
  const response = await timedFetch(
    `${POLLINATIONS_ORIGIN}/v1/images/generations`,
    {
      method: 'POST',
      headers: {
        ...authHeaders(apiKey),
        'Content-Type': 'application/json',
        'Pollinations-Safe': 'privacy,secrets,sexual,violence,shield',
      },
      body: JSON.stringify({
        prompt,
        model: verifiedModel,
        n: 1,
        size: `${size.width}x${size.height}`,
        quality: 'medium',
        response_format: 'b64_json',
        safe: true,
      }),
      cache: 'no-store',
    },
    fetchImpl,
  );
  if (!response.ok) {
    if (response.status === 402) throw new Error('PAID_OR_EXHAUSTED_PROVIDER_PATH_BLOCKED');
    if (response.status === 400) throw new Error('RASTER_PROVIDER_SAFETY_OR_REQUEST_BLOCKED');
    throw new Error(`RASTER_PROVIDER_HTTP_${response.status}`);
  }

  const responseType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (responseType !== 'application/json') throw new Error('UNEXPECTED_RASTER_CONTENT_TYPE');
  const decoded = decodeImageResponseBody(await readBoundedProviderBodyV15(response, MAX_IMAGE_RESPONSE_BYTES));
  const { bytes, mimeType: mime } = decoded;
  const actualSize = readRasterDimensionsV15(bytes, mime);
  if (!actualSize || actualSize.width !== size.width || actualSize.height !== size.height) {
    throw new Error('RASTER_IMAGE_DIMENSION_MISMATCH');
  }
  const usageVerificationResult = await observeLatestZeroCostUsageV15(
    apiKey,
    verifiedModel,
    baselineEventIds,
    fetchImpl,
    usageVerification,
  );
  if (!usageVerificationResult.observed) throw new Error('ZERO_COST_USAGE_NOT_VERIFIED');

  return {
    bytes,
    mimeType: mime,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    model: verifiedModel,
    providerId: 'pollinations-zero-cost',
    width: actualSize.width,
    height: actualSize.height,
    // A new zero-cost usage row was observed, but the provider API exposes no request join key.
    // Do not claim that this row proves the cost of this exact generation.
    costEvidence: 'free-allocation-preflight-only; per-request-usage-unverified',
    freeOnly: true,
    externalNetworkRequests: 4 + usageVerificationResult.requests,
  };
}

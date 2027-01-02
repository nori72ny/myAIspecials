import { describe, expect, it, vi } from 'vitest';
import {
  generateCloudflareRasterImageV15,
  getCloudflareRasterStatusV15,
} from './cloudflareRasterImageProviderV15';

const TEST_TOKEN = `test-${'x'.repeat(40)}`;
const ENV: NodeJS.ProcessEnv = {
  CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CLOUDFLARE_API_TOKEN: TEST_TOKEN,
};

function json(result: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify({
    success: status >= 200 && status < 300,
    result,
    ...(Array.isArray(result) ? {
      result_info: { count: result.length, page: 1, per_page: 20, total_count: result.length },
    } : {}),
    errors: [],
    messages: [],
  }), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  });
}

function raw(body: string, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

// Verbatim payloads measured on the real account (2026-11-07, diag1/diag2):
// the settings endpoint is not offered (401/10023) and the subscriptions read
// is empty with no count/total_count fields, only next_page.
const REAL_SETTINGS_401_BODY = '{"result": null, "success": false, "errors": [{"code": 10023, "message": "You do not have access to this feature. Please ensure it is enabled. If you are an Enterprise user, reach out to your account team."}], "messages": []}';
const REAL_SUBSCRIPTIONS_EMPTY_BODY = '{"errors":[],"messages":[],"result":[],"result_info":{"page":1,"per_page":25,"next_page":false},"success":true}';

function failure(status: number, code: number) {
  return new Response(JSON.stringify({
    success: false,
    result: null,
    errors: [{ code, message: 'upstream failure' }],
    messages: [],
  }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function png(width: number, height: number) {
  const bytes = Buffer.alloc(64);
  Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(bytes,0);
  Buffer.from('IHDR','ascii').copy(bytes,12);
  bytes.writeUInt32BE(width,16);
  bytes.writeUInt32BE(height,20);
  return bytes;
}

function jpeg(width: number, height: number) {
  const bytes = Buffer.alloc(64, 0);
  bytes[0] = 0xff; bytes[1] = 0xd8;
  bytes[2] = 0xff; bytes[3] = 0xc0;
  bytes.writeUInt16BE(17, 4);
  bytes[6] = 8;
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  bytes[62] = 0xff; bytes[63] = 0xd9;
  return bytes;
}

function webp(width: number, height: number) {
  const bytes = Buffer.alloc(64, 0);
  Buffer.from('RIFF','ascii').copy(bytes,0);
  bytes.writeUInt32LE(56,4);
  Buffer.from('WEBP','ascii').copy(bytes,8);
  Buffer.from('VP8X','ascii').copy(bytes,12);
  bytes.writeUInt32LE(10,16);
  bytes.writeUIntLE(width - 1,24,3);
  bytes.writeUIntLE(height - 1,27,3);
  return bytes;
}

describe('cloudflareRasterImageProviderV15', () => {
  it('fails closed without server-only Cloudflare credentials', async () => {
    const fetchMock = vi.fn();
    await expect(getCloudflareRasterStatusV15({}, fetchMock as unknown as typeof fetch)).resolves.toMatchObject({
      configured: false,
      ready: false,
      zeroCostVerified: false,
      providerId: 'cloudflare-workers-ai-free',
      reason: 'CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED',
      paidFallbackEnabled: false,
      paymentMethodRequired: false,
      secretDelivery: 'server-only',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts only a non-paid Workers account state', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} })) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      configured: true,
      ready: true,
      model: '@cf/black-forest-labs/flux-2-klein-4b',
      zeroCostVerified: false,
      freeAllocationEligible: true,
      reason: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(['standard','unbound'])('rejects paid-capable Workers usage model %s before generation', async (usageModel) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ default_usage_model: usageModel })) as unknown as typeof fetch;
    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // v2: a missing/empty usage model is neutral — with a complete, empty
  // subscriptions read the proof stands on the subscriptions leg alone. The
  // pre-v2 version of this case expected PLAN_UNVERIFIED for undefined/''.
  it.each([undefined, ''])('treats a missing or empty usage model as neutral when the subscriptions read is completely empty (%s)', async (usageModel) => {
    const settings = usageModel === undefined ? {} : { default_usage_model: usageModel };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(settings))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} })) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: true,
      freeAllocationEligible: true,
      reason: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('fails closed on a non-empty unknown usage model', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'unknown' })) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_PLAN_UNVERIFIED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('accepts the verbatim real-account payloads: settings 401/10023 and an empty count-less subscriptions read', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(raw(REAL_SETTINGS_401_BODY, 401))
      .mockResolvedValueOnce(raw(REAL_SUBSCRIPTIONS_EMPTY_BODY))
      .mockResolvedValueOnce(json({ input: {}, output: {} })) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      configured: true,
      ready: true,
      freeAllocationEligible: true,
      reason: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('fails closed when a count-less subscriptions read still has a next page', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(raw(REAL_SETTINGS_401_BODY, 401))
      .mockResolvedValueOnce(raw('{"errors":[],"messages":[],"result":[],"result_info":{"page":1,"per_page":25,"next_page":true},"success":true}')) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_BILLING_READ_INCOMPLETE',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails closed on a subscription row with an unrecognized state', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(raw(REAL_SETTINGS_401_BODY, 401))
      .mockResolvedValueOnce(json([{ state: 'SomethingNew', price: 0, rate_plan: { id: 'free', public_name: 'Workers Free', scope: 'workers', sets: ['workers'], externally_managed: false, is_contract: false } }])) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_BILLING_SUBSCRIPTION_UNVERIFIED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('requires Billing Read evidence even when the settings read failed first', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(raw(REAL_SETTINGS_401_BODY, 401))
      .mockResolvedValueOnce(json({}, 403)) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      reason: 'CLOUDFLARE_BILLING_READ_REQUIRED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('accepts a missing usage model when an active explicitly free Workers subscription proves the plan', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json([{ state: 'Provisioned', price: 0, rate_plan: { id: 'free', public_name: 'Workers Free', sets: ['workers'], externally_managed: false, is_contract: false } }]))
      .mockResolvedValueOnce(json({ input: {}, output: {} })) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      configured: true,
      ready: true,
      freeAllocationEligible: true,
      reason: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('fails closed when the usage model is missing and only a non-Workers free subscription exists', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json([{ state: 'Provisioned', price: 0, rate_plan: { id: 'r2_free', public_name: 'R2 Free', sets: ['r2'] } }])) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_PLAN_UNVERIFIED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects an active paid Workers subscription even when the usage-model field is ambiguous', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json([{ state: 'Paid', rate_plan: { id: 'workers_paid', public_name: 'Workers Paid' } }])) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      reason: 'CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED',
    });
  });

  it('rejects any active Workers subscription with a positive billed price even when its label contains free', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([{ state: 'Paid', price: 5, rate_plan: { id: 'free', public_name: 'Workers Free + Paid', sets: ['workers'] } }])) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects an explicit paid Workers label even if another field also contains free', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([{ state: 'Provisioned', price: 0, rate_plan: { id: 'free', public_name: 'Workers Paid', sets: ['workers-free'] } }])) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('requires Billing Read evidence rather than assuming Free when subscription proof is unavailable', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json({}, 403)) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      reason: 'CLOUDFLARE_BILLING_READ_REQUIRED',
    });
  });

  it('requires Workers AI permission before reporting readiness', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({}, 403)) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      configured: true,
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_AI_PERMISSION_REQUIRED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reports when the exact image model itself requires a paid plan', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(failure(403, 5035)) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN',
    });
  });

  it('rejects an invalid exact-model schema instead of claiming readiness', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {} })) as unknown as typeof fetch;

    await expect(getCloudflareRasterStatusV15(ENV, fetchMock)).resolves.toMatchObject({
      ready: false,
      zeroCostVerified: false,
      reason: 'CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED',
    });
  });

  it('rejects an unapproved Cloudflare image model before any provider request', async () => {
    const fetchMock = vi.fn();
    await expect(getCloudflareRasterStatusV15({
      ...ENV,
      ORIGIN_CLOUDFLARE_IMAGE_MODEL: '@cf/unknown/frontier-model',
    }, fetchMock as unknown as typeof fetch)).resolves.toMatchObject({
      configured: true,
      ready: false,
      model: null,
      reason: 'CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates only after re-verifying the free-plan boundary immediately before inference', async () => {
    const bytes = png(768,1024);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json(bytes.toString('base64')));

    const result = await generateCloudflareRasterImageV15({
      prompt: '静かな湖と朝焼け',
      negativePrompt: 'text, watermark',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result).toMatchObject({
      providerId: 'cloudflare-workers-ai-free',
      model: '@cf/black-forest-labs/flux-2-klein-4b',
      mimeType: 'image/png',
      width: 768,
      height: 1024,
      costEvidence: 'free-allocation-preflight-only; per-request-usage-unverified',
      freeOnly: true,
      externalNetworkRequests: 4,
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const request = fetchMock.mock.calls[3];
    const init = request?.[1] as RequestInit;
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(String(form.get('prompt'))).toContain('静かな湖と朝焼け');
    expect(String(form.get('prompt'))).toContain('Avoid these visual elements when possible: text, watermark');
    expect(String(form.get('width'))).toBe('768');
    expect(String(form.get('height'))).toBe('1024');
    expect(new Headers(init.headers).get('content-type')).toBeNull();
    // The plain base64-string result carries no usage report.
    expect(result.reportedNeurons).toBeNull();
  });

  it('surfaces the Neurons the run response reports for the generation call', async () => {
    const bytes = png(768, 1024);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json({ image: bytes.toString('base64'), usage: { neurons: 110.5 } }));

    const result = await generateCloudflareRasterImageV15({
      prompt: 'usage reporting check',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBe(110.5);
  });

  it('reads reported Neurons from the cf-ai-neurons header (the live generation shape carries no body usage)', async () => {
    const bytes = png(1024, 1024);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      // Live-measured 2026-11-07: the flux-2-klein-4b run response body is
      // only { result: { image }, success, errors, messages }; the call's
      // 104.20 Neurons appear solely in the cf-ai-neurons header.
      .mockResolvedValueOnce(json({ image: bytes.toString('base64') }, 200, { 'cf-ai-neurons': '104.20' }));

    const result = await generateCloudflareRasterImageV15({
      prompt: 'header usage check',
      width: 1024,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBe(104.2);
  });

  it('prefers the cf-ai-neurons header over a usage block in the body', async () => {
    const bytes = png(768, 1024);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json(
        { image: bytes.toString('base64'), usage: { neurons: 110.5 } },
        200,
        { 'cf-ai-neurons': '104.20' },
      ));

    const result = await generateCloudflareRasterImageV15({
      prompt: 'header precedence check',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBe(104.2);
  });

  it('ignores a malformed cf-ai-neurons header and falls back to the body usage', async () => {
    const bytes = png(768, 1024);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json(
        { image: bytes.toString('base64'), usage: { neurons: 110.5 } },
        200,
        { 'cf-ai-neurons': 'not-a-number' },
      ));

    const result = await generateCloudflareRasterImageV15({
      prompt: 'malformed header fallback check',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBe(110.5);
  });

  it('reports null Neurons when the header is non-positive and the body carries no usage', async () => {
    const bytes = png(768, 1024);
    for (const headerValue of ['0', '-5']) {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(json([]))
        .mockResolvedValueOnce(json({ input: {}, output: {} }))
        .mockResolvedValueOnce(json({ image: bytes.toString('base64') }, 200, { 'cf-ai-neurons': headerValue }));

      const result = await generateCloudflareRasterImageV15({
        prompt: 'non-positive header check',
        width: 768,
        height: 1024,
      }, ENV, fetchMock as unknown as typeof fetch);

      expect(result.reportedNeurons).toBeNull();
    }
  });

  it('reads a top-level usage block when the result itself is a base64 string', async () => {
    const bytes = png(768, 1024);
    const runResponse = new Response(JSON.stringify({
      success: true,
      result: bytes.toString('base64'),
      usage: { neurons: 99 },
      errors: [],
      messages: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(runResponse);

    const result = await generateCloudflareRasterImageV15({
      prompt: 'top-level usage check',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBe(99);
  });

  it('reports null Neurons when the body usage block carries no neurons value', async () => {
    const bytes = png(768, 1024);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      // A usage block exists but reports only token counts, and the
      // response carries no cf-ai-neurons header: the call reported
      // nothing usable, so the report stays null — never invented.
      .mockResolvedValueOnce(json({
        image: bytes.toString('base64'),
        usage: { prompt_tokens: 120, completion_tokens: 0, total_tokens: 120 },
      }));

    const result = await generateCloudflareRasterImageV15({
      prompt: 'usage block without neurons check',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBeNull();
  });

  it('rejects oversized Cloudflare JSON image responses before buffering the body', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(new Response('{}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-length': String(17 * 1024 * 1024),
        },
      }));

    await expect(generateCloudflareRasterImageV15({
      prompt: 'bounded response test',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('RASTER_RESPONSE_SIZE_OUT_OF_BOUNDS');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('sends bounded reference images as indexed multipart inputs for editing', async () => {
    const output = png(768, 1024);
    const reference = png(320, 240);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json(output.toString('base64')));

    const result = await generateCloudflareRasterImageV15({
      prompt: '画像0の腕時計を残し、背景だけを夜の高級ホテルに変更してください',
      width: 768,
      height: 1024,
      referenceImages: [{
        bytes: reference,
        mimeType: 'image/png',
        width: 320,
        height: 240,
      }],
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result).toMatchObject({
      providerId: 'cloudflare-workers-ai-free',
      width: 768,
      height: 1024,
      freeOnly: true,
      externalNetworkRequests: 4,
    });
    const form = fetchMock.mock.calls[3]?.[1]?.body as FormData;
    expect(String(form.get('prompt'))).toContain('Reference images are attached in index order starting at image 0.');
    expect(String(form.get('prompt'))).toContain('Preserve subjects');
    expect(form.get('input_image_0')).toBeInstanceOf(Blob);
    const blob = form.get('input_image_0') as Blob;
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(reference.length);
  });

  it('rejects out-of-bounds reference images before any external Cloudflare request', async () => {
    const reference = png(512, 320);
    const fetchMock = vi.fn();

    await expect(generateCloudflareRasterImageV15({
      prompt: '背景だけ変更してください',
      referenceImages: [{
        bytes: reference,
        mimeType: 'image/png',
        width: 512,
        height: 320,
      }],
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('REFERENCE_IMAGE_DIMENSION_OUT_OF_BOUNDS');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['image/jpeg', jpeg(768, 1024)],
    ['image/webp', webp(768, 1024)],
  ] as const)('accepts verified %s dimensions instead of assuming PNG-only output', async (mimeType, bytes) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json(bytes.toString('base64')));

    const result = await generateCloudflareRasterImageV15({
      prompt: 'format compatibility check',
      width: 768,
      height: 1024,
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result).toMatchObject({ mimeType, width: 768, height: 1024, freeOnly: true });
  });

  it.each([
    [429, 3036, 'CLOUDFLARE_FREE_ALLOCATION_EXHAUSTED'],
    [429, 3040, 'CLOUDFLARE_WORKERS_AI_CAPACITY_UNAVAILABLE'],
    [403, 5035, 'CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN'],
  ] as const)('preserves Cloudflare failure semantics for HTTP %s / code %s', async (status, internalCode, expectedCode) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(failure(status, internalCode)) as unknown as typeof fetch;

    await expect(generateCloudflareRasterImageV15({ prompt: 'test' }, ENV, fetchMock))
      .rejects.toThrow(expectedCode);
  });

  it('keeps an ambiguous 429 failure fail-closed instead of assuming it is transient capacity', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ input: {}, output: {} }))
      .mockResolvedValueOnce(json({}, 429)) as unknown as typeof fetch;

    await expect(generateCloudflareRasterImageV15({ prompt: 'test' }, ENV, fetchMock))
      .rejects.toThrow('CLOUDFLARE_FREE_OR_CAPACITY_UNAVAILABLE');
  });
});

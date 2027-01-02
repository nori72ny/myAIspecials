import { describe, expect, it } from 'vitest';

import {
  rasterProviderRegistryV15,
  rasterProviderRuntimeStatusV15,
  resolveRasterProviderV15,
  selectRasterProviderV15,
} from './rasterProviderRegistryV15';

// 明示注入用スタブ: 資格情報なしではネットワークへ出ないことを証明する。
const noNetworkFetch: typeof fetch = async () => {
  throw new Error('NETWORK_MUST_NOT_BE_CALLED');
};

describe('rasterProviderRegistryV15', () => {
  it('fails closed without an injected sender for supported tasks (B4b)', async () => {
    await expect(
      selectRasterProviderV15('text-to-image', {}, undefined as unknown as typeof fetch),
    ).rejects.toThrow('IMAGE_FETCH_NOT_INJECTED');
    // 対応providerが無いtaskは従来どおりネットワークなしで返す。
    const unsupported = await selectRasterProviderV15(
      'inpaint', {}, undefined as unknown as typeof fetch,
    );
    expect(unsupported).toMatchObject({ ready: false, reason: 'NO_PROVIDER_SUPPORTS_TASK' });
  });

  it('exposes only free-only server-side providers with no paid fallback', () => {
    const providers = rasterProviderRegistryV15();
    expect(providers).toHaveLength(2);
    expect(providers[0]).toMatchObject({
      id: 'cloudflare-workers-ai-free',
      zeroCostRequired: true,
      paidFallback: false,
      paymentMethodRequired: false,
      secretDelivery: 'server-only',
    });
    expect(providers[0]?.capabilities).toEqual([
      expect.objectContaining({
        task: 'text-to-image',
        referenceImages: false,
        identityPreservation: false,
      }),
      expect.objectContaining({
        task: 'edit',
        referenceImages: true,
        identityPreservation: false,
      }),
    ]);
  });

  it('resolves text generation and bounded reference editing without overclaiming other edit modes', () => {
    expect(resolveRasterProviderV15('text-to-image')?.descriptor.id).toBe('cloudflare-workers-ai-free');
    expect(resolveRasterProviderV15('edit')?.descriptor.id).toBe('cloudflare-workers-ai-free');
    expect(resolveRasterProviderV15('inpaint')).toBeNull();
  });

  it('keeps reference editing fail-closed until the same verified Free provider is ready', async () => {
    const edit = await selectRasterProviderV15('edit', {}, noNetworkFetch);
    expect(edit).toMatchObject({
      ready: false,
      task: 'edit',
      provider: null,
      reason: 'NO_VERIFIED_ZERO_COST_PROVIDER_READY',
    });
    for (const task of ['inpaint', 'outpaint', 'variation'] as const) {
      const selection = await selectRasterProviderV15(task, {}, noNetworkFetch);
      expect(selection).toMatchObject({
        ready: false,
        task,
        provider: null,
        reason: 'NO_PROVIDER_SUPPORTS_TASK',
      });
    }
  });

  it('falls through to Pollinations only when a scoped zero-budget key can be verified', async () => {
    const selection = await selectRasterProviderV15('text-to-image', {}, noNetworkFetch);
    expect(selection.ready).toBe(false);
    if ('statuses' in selection) {
      expect(selection.reason).toBe('NO_VERIFIED_ZERO_COST_PROVIDER_READY');
      expect(selection.statuses).toEqual([
        expect.objectContaining({
          providerId: 'cloudflare-workers-ai-free',
          ready: false,
          reason: 'CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED',
          supportsTask: true,
          status: expect.objectContaining({
            configured: false,
            ready: false,
            reason: 'CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED',
          }),
        }),
        expect.objectContaining({
          providerId: 'pollinations-zero-cost',
          ready: false,
          reason: 'POLLINATIONS_KEY_NOT_CONFIGURED',
          supportsTask: true,
          status: expect.objectContaining({
            configured: false,
            ready: false,
            reason: 'POLLINATIONS_KEY_NOT_CONFIGURED',
          }),
        }),
      ]);
    }
  });

  it('blocks Pollinations when only account-level free allocation is verified', async () => {
    const response = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/account/key')) return response({
        valid: true,
        type: 'secret',
        permissions: { models: ['tomdacatto/sana'] },
        pollenBudget: 5,
        questPollenOnly: true,
        rateLimitEnabled: false,
      });
      if (url.endsWith('/v1/models')) return response([{
        id: 'tomdacatto/sana',
        category: 'image',
        title: 'Sana Sprint (Free)',
        description: 'Free image model',
        community: true,
        pricing: { currency: 'pollen' },
        paid_only: false,
        input_modalities: ['text'],
        output_modalities: ['image'],
      }]);
      throw new Error('Unexpected provider request');
    };
    const selection = await selectRasterProviderV15('text-to-image', {
      POLLINATIONS_API_KEY: 'sk_test',
    }, fetchMock);

    expect(selection).toMatchObject({
      ready: false,
      task: 'text-to-image',
      provider: null,
      reason: 'NO_VERIFIED_ZERO_COST_PROVIDER_READY',
    });
    if ('statuses' in selection) {
      expect(selection.statuses).toContainEqual(expect.objectContaining({
        providerId: 'pollinations-zero-cost',
        ready: false,
        reason: 'REQUEST_LEVEL_ZERO_COST_NOT_VERIFIED',
        status: expect.objectContaining({
          ready: true,
          zeroCostVerified: false,
          freeAllocationEligible: true,
        }),
      }));
    }
  });

  it('reports truthful aggregate capability readiness without implying editing support', async () => {
    const status = await rasterProviderRuntimeStatusV15({});
    expect(status).toMatchObject({
      providerAgnostic: true,
      registryVersion: 'raster-provider-registry-v1',
      supportedTasks: [],
      textToImageReady: false,
      textToImageStatus: {
        configured: false,
        ready: false,
        reason: 'CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED',
        providerId: 'cloudflare-workers-ai-free',
        zeroCostVerified: false,
        paidFallbackEnabled: false,
        paymentMethodRequired: false,
        secretDelivery: 'server-only',
      },
      textToImageReason: 'NO_VERIFIED_ZERO_COST_PROVIDER_READY',
      editingReady: false,
      paidFallbackEnabled: false,
      freeOnly: true,
    });
  });
  it('continues probing other free providers when a provider status network request fails', async () => {
    const fetchFails: typeof fetch = async () => {
      throw new Error('simulated network outage');
    };
    const selection = await selectRasterProviderV15('text-to-image', {
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CLOUDFLARE_API_TOKEN: 'test-token-value-that-is-long-enough',
      POLLINATIONS_API_KEY: 'test-pollinations-key',
    }, fetchFails);

    expect(selection.ready).toBe(false);
    if ('statuses' in selection) {
      expect(selection.statuses.map(item => item.providerId)).toEqual([
        'cloudflare-workers-ai-free',
        'pollinations-zero-cost',
      ]);
      expect(selection.statuses.every(item => item.ready === false)).toBe(true);
    }
  });

  it('blocks Cloudflare when Free allocation is known but request-level cost is unverified', async () => {
    const response = (body: unknown) => new Response(JSON.stringify({
      success: true,
      result: body,
      // v2 plan proof requires a verifiably complete subscriptions read.
      ...(Array.isArray(body) ? {
        result_info: { count: body.length, page: 1, per_page: 20, total_count: body.length },
      } : {}),
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/workers/account-settings')) {
        return response({ default_usage_model: 'bundled' });
      }
      if (url.endsWith('/subscriptions')) return response([]);
      if (url.includes('/ai/models/schema?model=')) return response({ input: {}, output: {} });
      throw new Error('Unexpected provider request');
    };
    const selection = await selectRasterProviderV15('text-to-image', {
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CLOUDFLARE_API_TOKEN: 'test-token-value-that-is-long-enough',
    }, fetchMock);

    expect(selection).toMatchObject({
      ready: false,
      task: 'text-to-image',
      provider: null,
      reason: 'NO_VERIFIED_ZERO_COST_PROVIDER_READY',
    });
    if ('statuses' in selection) {
      expect(selection.statuses).toContainEqual(expect.objectContaining({
        providerId: 'cloudflare-workers-ai-free',
        ready: false,
        reason: 'REQUEST_LEVEL_ZERO_COST_NOT_VERIFIED',
        status: expect.objectContaining({
          ready: true,
          zeroCostVerified: false,
          freeAllocationEligible: true,
        }),
      }));
    }
  });

});

import { describe, expect, it, vi } from 'vitest';
import {
  CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15,
  RASTER_SEMANTIC_CRITIC_MAX_ATTEMPTS_V15,
  RASTER_SEMANTIC_CRITIC_TIMEOUT_MS_V15,
  RASTER_SEMANTIC_AXES_V15,
  RasterSemanticCriticResponseInvalidError,
  critiqueCloudflareRasterSemanticV15,
} from './cloudflareRasterSemanticCriticV15';

const ENV: NodeJS.ProcessEnv = {
  CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CLOUDFLARE_API_TOKEN: `test-${'x'.repeat(40)}`,
};

function envelope(result: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify({
    success: status >= 200 && status < 300,
    result,
    // v2 plan proof requires a verifiably complete subscriptions read.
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

function png() {
  const bytes = Buffer.alloc(96);
  Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(bytes,0);
  return bytes;
}

// Live-verified run-response shape (production probe, 2026-11-07): the vision
// model's own output object is nested one level deeper, alongside a usage
// block — { result: { result: { answer, caption, ... }, usage } }.
function runEnvelope(answer: string, extraHeaders: Record<string, string> = {}) {
  return envelope({
    result: {
      answer,
      caption: null,
      finish_reason: 'stop',
      metrics: { decode_time_ms: 1422.28, input_tokens: 836, output_tokens: 127, prefill_time_ms: 69.71, ttft_ms: 105.32 },
      objects: null,
      points: null,
      reasoning: null,
    },
    usage: { prompt_tokens: 836, completion_tokens: 127, total_tokens: 963, neurons: 34.34 },
  }, 200, extraHeaders);
}

// Same nested run shape as runEnvelope but without any usage block, for
// exercising the cf-ai-neurons header fallback.
function runEnvelopeWithoutUsage(answer: string, extraHeaders: Record<string, string> = {}) {
  return envelope({
    result: {
      answer,
      caption: null,
      finish_reason: 'stop',
      metrics: { decode_time_ms: 1422.28, input_tokens: 836, output_tokens: 127, prefill_time_ms: 69.71, ttft_ms: 105.32 },
      objects: null,
      points: null,
      reasoning: null,
    },
  }, 200, extraHeaders);
}

// The current answer contract: the model returns no numbers — each axis
// carries the list of defects it observed on that axis (empty when it
// observed none), plus the safety judgment and an optional summary. The
// default fixture is a defect-free verdict, which derives to all axes 4.
function semanticAnswer(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    promptAdherence: [],
    composition: [],
    subjectIntegrity: [],
    styleExecution: [],
    textHandling: [],
    artifactControl: [],
    professionalUsefulness: [],
    safetyPassed: true,
    safetyIssues: [],
    summary: 'The requested subject is coherent and professionally composed.',
    ...overrides,
  });
}

// Closed defect codes (rasterDefectTaxonomyV15): one sample critic
// code per axis, repeated to the requested count (duplicates are
// valid — each occurrence is one observed defect instance).
const AXIS_SAMPLE_CODE: Record<string, string> = {
  promptAdherence: 'REQUIREMENT_PARTIAL',
  composition: 'LAYOUT_IMBALANCE',
  subjectIntegrity: 'GEOMETRY_WARPED',
  styleExecution: 'FINISH_QUALITY_LOW',
  textHandling: 'TEXT_MARKS_UNWANTED',
  artifactControl: 'ARTIFACT_NOISE',
  professionalUsefulness: 'DETAIL_INSUFFICIENT',
  ipSimilarity: 'IP_CHARACTER_MATCH',
};

function codeList(axis: string, count: number) {
  return Array.from({ length: count }, () => AXIS_SAMPLE_CODE[axis]!);
}

describe('cloudflareRasterSemanticCriticV15', () => {
  it('fails closed without server-only credentials', async () => {
    const fetchMock = vi.fn();
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '高級感のある商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, {}, fetchMock as unknown as typeof fetch)).rejects.toThrow('CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('re-verifies Workers Free before vision judgment and returns a defect-free verdict', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result).toMatchObject({
      version: 'raster-semantic-critic-v1',
      passed: true,
      model: CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15,
      freeOnly: true,
      costEvidence: 'free-allocation-preflight-only; per-request-usage-unverified',
      paidFallbackEnabled: false,
      secretDelivery: 'server-only',
      externalNetworkRequests: 4,
      safetyPassed: true,
      safetyIssues: [],
      // The live-verified envelope carries result.usage.neurons (34.34 in the
      // runEnvelope fixture); the critic surfaces it verbatim for the
      // caller's post-generation reconciliation.
      reportedNeurons: 34.34,
    });
    // No defects on any axis derives to a perfect score.
    expect(result.scores).toEqual({
      promptAdherence: 4,
      composition: 4,
      subjectIntegrity: 4,
      styleExecution: 4,
      textHandling: 4,
      artifactControl: 4,
      professionalUsefulness: 4,
    });
    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/ai/models/schema?model=%40cf%2Fmoondream%2Fmoondream3.1-9B-A2B');
    expect(String(fetchMock.mock.calls[3]?.[0])).toContain('/ai/run/@cf/moondream/moondream3.1-9B-A2B');
    const init = fetchMock.mock.calls[3]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${ENV.CLOUDFLARE_API_TOKEN}`);
    const body = JSON.parse(String(init.body));
    expect(body.task).toBe('query');
    expect(body.reasoning).toBe(false);
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(1600);
    expect(body.image).toMatch(/^data:image\/png;base64,/);
    expect(body.question).toContain('Return ONLY valid compact JSON');
    // The question asks for defect lists, never numbers: an axis list
    // stays empty exactly when nothing is wrong on that axis.
    expect(body.question).toContain('You never return numeric scores');
    expect(body.question).toContain('NEVER read, transcribe, quote, or judge the correctness of any text');
    expect(body.question).toContain('For artifactControl: list the code for every artifact, distortion, warped geometry, or malformed detail that is actually visible');
  });

  it('reports null Neurons when the run response carries no usage block', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(envelope({ answer: semanticAnswer() }));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.reportedNeurons).toBeNull();
  });

  it('reports null Neurons when the usage block carries no neurons value and no header is present', async () => {
    // The envelope carries a usage block, but it reports only token
    // counts — there is no neurons figure to adopt, and the
    // cf-ai-neurons header is absent as well.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(envelope({
        result: {
          answer: semanticAnswer(),
          caption: null,
          finish_reason: 'stop',
        },
        usage: { prompt_tokens: 836, completion_tokens: 127, total_tokens: 963 },
      }));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.reportedNeurons).toBeNull();
    expect(result.reportedCallsNeurons).toEqual([null]);
  });

  it('counts the format retry first call in reportedCallsNeurons', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      // First call: the answer is not the contracted JSON, but the
      // envelope still reports the call's own 30 Neurons.
      .mockResolvedValueOnce(envelope({
        result: {
          answer: 'this is not the contracted JSON',
          caption: null,
          finish_reason: 'stop',
        },
        usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890, neurons: 30 },
      }))
      // Retry call: a valid verdict reporting 34.34 Neurons.
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.externalNetworkRequests).toBe(5);
    // reportedNeurons stays the final call's report; the per-call list
    // keeps the failed first call's consumption for reconciliation.
    expect(result.reportedNeurons).toBe(34.34);
    expect(result.reportedCallsNeurons).toEqual([30, 34.34]);
  });

  it('counts the first call in reportedCallsNeurons when its answer is not a string', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      // First call: the envelope is well-formed and reports the call's
      // own 30 Neurons, but neither the nested nor the flat answer is a
      // string — an envelope-stage format failure (answer-not-a-string).
      .mockResolvedValueOnce(envelope({
        result: { caption: null, finish_reason: 'stop' },
        usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890, neurons: 30 },
      }))
      // Retry call: a valid verdict reporting 34.34 Neurons.
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    // The envelope-failed first call's consumption is preserved for
    // reconciliation instead of being dropped with its envelope.
    expect(result.reportedNeurons).toBe(34.34);
    expect(result.reportedCallsNeurons).toEqual([30, 34.34]);
  });

  it('counts the first call in reportedCallsNeurons when its envelope reports success=false', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      // First call: HTTP 200, but the envelope itself reports
      // success=false while still carrying a result object whose usage
      // block reports the call's own 30 Neurons.
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: false,
        result: {
          result: { answer: semanticAnswer(), caption: null, finish_reason: 'stop' },
          usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890, neurons: 30 },
        },
        errors: [{ code: 0, message: 'envelope shape deviation' }],
        messages: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      // Retry call: a valid verdict reporting 34.34 Neurons.
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.reportedCallsNeurons).toEqual([30, 34.34]);
  });

  it('counts the first call from the cf-ai-neurons header when its envelope has no result object', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      // First call: success=true but result is null, so the header is
      // the only usage source the failed call leaves behind.
      .mockResolvedValueOnce(envelope(null, 200, { 'cf-ai-neurons': '28.5' }))
      // Retry call: a valid verdict reporting 34.34 Neurons.
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.reportedCallsNeurons).toEqual([28.5, 34.34]);
  });

  it('counts the first call from the cf-ai-neurons header when its body is not JSON', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      // First call: the body does not parse as JSON at all; the header
      // still reports the Neurons the call consumed.
      .mockResolvedValueOnce(new Response('this is not a json body', {
        status: 200,
        headers: { 'content-type': 'application/json', 'cf-ai-neurons': '27.25' },
      }))
      // Retry call: a valid verdict reporting 34.34 Neurons.
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.reportedCallsNeurons).toEqual([27.25, 34.34]);
  });

  it('attaches the usage report and envelope diagnostics when both attempts fail before an answer exists', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(envelope([]))
        .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
        // Both calls: a well-formed envelope reporting 30 Neurons and a
        // length finish, but no string answer anywhere.
        .mockResolvedValueOnce(envelope({
          result: { caption: null, finish_reason: 'length' },
          usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890, neurons: 30 },
        }))
        .mockResolvedValueOnce(envelope({
          result: { caption: null, finish_reason: 'length' },
          usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890, neurons: 30 },
        }))
        .mockResolvedValueOnce(envelope({
          result: { caption: null, finish_reason: 'length' },
          usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890, neurons: 30 },
        }));

      const caught = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, fetchMock as unknown as typeof fetch).catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(RasterSemanticCriticResponseInvalidError);
      const invalid = caught as RasterSemanticCriticResponseInvalidError;
      expect(invalid.detail).toBe('answer-not-a-string');
      // The failed calls' consumption and the envelope's own metadata
      // ride on the error, so the failure record can show them.
      expect(invalid.reportedNeurons).toBe(30);
      expect(invalid.envelope).toMatchObject({ finishReason: 'length', usageNeurons: 30 });

      expect(errorSpy).toHaveBeenCalledTimes(3);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'answer-not-a-string', attempt: 1, usageNeurons: 30, finishReason: 'length' });
      expect(records[1]).toMatchObject({ detail: 'answer-not-a-string', attempt: 2, usageNeurons: 30, finishReason: 'length' });
      expect(records[2]).toMatchObject({ detail: 'answer-not-a-string', attempt: 3, usageNeurons: 30, finishReason: 'length' });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps the envelope usage as the primary report even when a cf-ai-neurons header is present', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer(), { 'cf-ai-neurons': '99.9' }));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.reportedNeurons).toBe(34.34);
  });

  it('falls back to the cf-ai-neurons header when the run envelope carries no usage block', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelopeWithoutUsage(semanticAnswer(), { 'cf-ai-neurons': '36.50' }));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.reportedNeurons).toBe(36.5);
    expect(result.reportedCallsNeurons).toEqual([36.5]);
  });

  it('reports null Neurons when the header is malformed or non-positive and the envelope has no usage', async () => {
    for (const headerValue of ['not-a-number', '0', '-1']) {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(envelope([]))
        .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
        .mockResolvedValueOnce(runEnvelopeWithoutUsage(semanticAnswer(), { 'cf-ai-neurons': headerValue }));

      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, fetchMock as unknown as typeof fetch);

      expect(result.reportedNeurons).toBeNull();
    }
  });

  it('does not invoke the critic when its exact model schema is unavailable', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: null, output: null }));

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/ai/models/schema?model=%40cf%2Fmoondream%2Fmoondream3.1-9B-A2B');
  });

  it('fails semantic quality when material visible defects are reported', async () => {
    // Three defects on an axis derive to 2 — below the gate floor. Two
    // such axes also pull the derived mean (24/7) below 3.5.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer({
        subjectIntegrity: ['GEOMETRY_WARPED', 'FUSION_OR_DUPLICATION', 'ANATOMY_STRUCTURE_DEFECT'],
        professionalUsefulness: ['PROFESSIONAL_UNFIT', 'DETAIL_INSUFFICIENT', 'PROFESSIONAL_UNFIT'],
      })));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '腕時計の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.scores.subjectIntegrity).toBe(2);
    expect(result.scores.professionalUsefulness).toBe(2);
    // Flattened findings keep their axis attribution.
    expect(result.issues).toEqual(expect.arrayContaining([
      'subjectIntegrity: Geometry is warped or incoherent.',
      'professionalUsefulness: Not fit for the requested professional use.',
      'subjectIntegrity-below-3',
      'professionalUsefulness-below-3',
    ]));
    expect(result.defectCodes.subjectIntegrity).toEqual(['GEOMETRY_WARPED', 'FUSION_OR_DUPLICATION', 'ANATOMY_STRUCTURE_DEFECT']);
  });

  it('accepts a defect-bearing verdict in a single attempt and derives its scores from the defect counts', async () => {
    // One defect each on composition and subjectIntegrity derives those
    // axes to 3; every other axis is clean (4). Mean 26/7 ≥ 3.5 and no
    // axis below the floor, so the verdict passes exactly as returned —
    // the derivation is the server's, not something the retry negotiates.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '五重塔と池のある風景、手前に人物',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      composition: ['LAYOUT_IMBALANCE'],
      subjectIntegrity: ['REFLECTION_MISMATCH'],
    })) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.safetyPassed).toBe(true);
    expect(result.scores).toEqual({
      promptAdherence: 4,
      composition: 3,
      subjectIntegrity: 3,
      styleExecution: 4,
      textHandling: 4,
      artifactControl: 4,
      professionalUsefulness: 4,
    });
    expect(result.issues).toEqual([
      'composition: The layout is unbalanced or awkwardly arranged.',
      'subjectIntegrity: A reflection contradicts its source.',
    ]);
    expect(result.checks).toHaveLength(7);
    expect(result.externalNetworkRequests).toBe(4);
  });

  it('rejects a numeric axis value as a format error, retries, and accepts the corrected defect lists', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(envelope([]))
        .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
        // The retired contract's shape: a number where the defect list
        // belongs. There is no numeric field left to accept it as.
        .mockResolvedValueOnce(runEnvelope(semanticAnswer({ promptAdherence: 4 })))
        .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, fetchMock as unknown as typeof fetch);

      expect(result.passed).toBe(true);
      expect(result.externalNetworkRequests).toBe(5);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [tag, record] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(tag).toBe('[raster-semantic-critic] response failed validation');
      expect(record).toMatchObject({ detail: 'axis-defects-not-a-list:promptAdherence', attempt: 1 });
      // The retry's reminder states the list contract and the numeric ban.
      const retryInit = fetchMock.mock.calls[4]?.[1] as RequestInit;
      const retryBody = JSON.parse(String(retryInit.body));
      expect(retryBody.question).toContain('FORMAT REMINDER');
      expect(retryBody.question).toContain('Every axis value must be an array of the defect codes you actually observed on that axis');
      expect(retryBody.question).toContain('never a number, never a description');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('fails closed when both attempts return numeric axis values', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({ promptAdherence: 4 })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      expect(errorSpy).toHaveBeenCalledTimes(2);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'axis-defects-not-a-list:promptAdherence', attempt: 1 });
      expect(records[1]).toMatchObject({ detail: 'axis-defects-not-a-list:promptAdherence', attempt: 2 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('treats a copied template placeholder as a format failure and recovers on the reminder retry', async () => {
    // 2026-12-23 (production 16:11): salvaged placeholder/prose
    // elements on promptAdherence alone rejected every candidate.
    // An echo is template material, not an observation: it now rides
    // the format-reminder retry instead of counting as a defect.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetchSequence([
        semanticAnswer({ promptAdherence: ['<defect code from the promptAdherence list>'] }),
        semanticAnswer(),
      ]) as unknown as typeof fetch);

      expect(result.passed).toBe(true);
      expect(result.defectCodes.promptAdherence).toEqual([]);
      expect(result.scores.promptAdherence).toBe(4);
      expect(result.salvagedDefectElements).toBe(0);
      // 3 proof reads + failed call + reminder retry.
      expect(result.externalNetworkRequests).toBe(5);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'axis-defect-placeholder-echo:promptAdherence', attempt: 1 });
      const classification = records[0]?.salvageClassification as Record<string, Record<string, number>>;
      expect(classification.promptAdherence).toEqual({ placeholderEcho: 1, prose: 0, codeExtracted: 0 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('fails closed when the placeholder echo repeats after the reminder retry', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        promptAdherence: ['<defect code from the promptAdherence list>'],
      })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records).toHaveLength(2);
      expect(records[1]).toMatchObject({ detail: 'axis-defect-placeholder-echo:promptAdherence', attempt: 2 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('treats a case-shifted template placeholder copy the same way', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetchSequence([
      semanticAnswer({ composition: ['<Defect Code From The PromptAdherence List>'] }),
      semanticAnswer(),
    ]) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.defectCodes.composition).toEqual([]);
    expect(result.salvagedDefectElements).toBe(0);
  });

  it('retries a critic timeout at most once and records both calls in usage accounting', async () => {
    // 2026-12-23 (production 16:12): critic AbortErrors discarded
    // every generated candidate with no retry.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetchSequence([abortError(), semanticAnswer()]) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.externalNetworkRequests).toBe(5);
    // The timed-out call reported nothing (null keeps reconciliation
    // evidence incomplete); the retry call's report is recorded.
    expect(result.reportedCallsNeurons).toEqual([null, 34.34]);
    expect(result.reportedNeurons).toBe(34.34);
  });

  it('fails closed after a second critic timeout without a third call', async () => {
    const fetchMock = criticFetchSequence([abortError(), abortError(), semanticAnswer()]);
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('The operation was aborted');
    // 3 proof reads + 2 critic calls; the third answer is never read.
    expect(fetchMock.mock.calls).toHaveLength(5);
  });

  it('does not retry a provider HTTP failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(failure(500, 1000))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow(/CLOUDFLARE_SEMANTIC_CRITIC_HTTP/);
    expect(fetchMock.mock.calls).toHaveLength(4);
  });

  it('caps total critic attempts across retry kinds inside the function time budget', async () => {
    // Worst-case critic time per candidate: attempts x timeout must
    // leave room for the 45s generation call inside the 120s cap.
    expect(RASTER_SEMANTIC_CRITIC_MAX_ATTEMPTS_V15).toBe(3);
    expect(RASTER_SEMANTIC_CRITIC_TIMEOUT_MS_V15).toBe(20_000);
    expect(RASTER_SEMANTIC_CRITIC_MAX_ATTEMPTS_V15 * RASTER_SEMANTIC_CRITIC_TIMEOUT_MS_V15 + 45_000)
      .toBeLessThanOrEqual(120_000);
    // Two length-truncated answers consume the format retries; a
    // timeout on the third call earns no fourth call.
    const truncated = () => envelope({
      result: { answer: '{"promptAdherence":[', finish_reason: 'length' },
      usage: { neurons: 30 },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(truncated())
      .mockResolvedValueOnce(truncated())
      .mockRejectedValueOnce(abortError())
      .mockResolvedValueOnce(runEnvelope(semanticAnswer()));
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('The operation was aborted');
    expect(fetchMock.mock.calls).toHaveLength(6);
  });

  it('classifies salvaged elements per axis for telemetry without retaining text', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '夕焼けの海のイラスト',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      promptAdherence: ['依頼の要素が見当たらない'],
      composition: ['FRAMING_SUBJECT_CUTOFF - cut off at the top'],
    })) as unknown as typeof fetch);

    expect(result.salvageClassification.promptAdherence).toEqual({ placeholderEcho: 0, prose: 1, codeExtracted: 0 });
    expect(result.salvageClassification.composition).toEqual({ placeholderEcho: 0, prose: 0, codeExtracted: 1 });
    expect(result.salvageClassification.subjectIntegrity).toEqual({ placeholderEcho: 0, prose: 0, codeExtracted: 0 });
    // Gate strictness unchanged: both salvaged defects still count.
    expect(result.defectCodes.promptAdherence).toEqual(['PROMPT_ADHERENCE_UNSPECIFIED']);
    expect(result.defectCodes.composition).toEqual(['FRAMING_SUBJECT_CUTOFF']);
  });

  it('extracts a known code mentioned inside prose and normalizes miscased codes (salvage)', async () => {
    const proseResult = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '夕焼けの海のイラスト',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      composition: ['FRAMING_SUBJECT_CUTOFF - the subject is cut off at the top edge'],
    })) as unknown as typeof fetch);
    expect(proseResult.defectCodes.composition).toEqual(['FRAMING_SUBJECT_CUTOFF']);
    expect(proseResult.scores.composition).toBe(3);
    expect(proseResult.salvagedDefectElements).toBe(1);

    const lowerResult = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '夕焼けの海のイラスト',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      composition: ['layout_imbalance'],
    })) as unknown as typeof fetch);
    expect(lowerResult.defectCodes.composition).toEqual(['LAYOUT_IMBALANCE']);
    expect(lowerResult.salvagedDefectElements).toBe(1);
  });

  it('salvaged unspecified defects still count toward the gate: enough of them reject on quality, not format', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '夕焼けの海のイラスト',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      composition: ['構図の説明その1', '構図の説明その2', '構図の説明その3'],
    })) as unknown as typeof fetch);
    // Three unclassifiable defects derive composition to 2 (below the
    // floor): a quality rejection with a real verdict, not a throw.
    expect(result.passed).toBe(false);
    expect(result.scores.composition).toBe(2);
    expect(result.defectCodes.composition).toEqual([
      'COMPOSITION_UNSPECIFIED', 'COMPOSITION_UNSPECIFIED', 'COMPOSITION_UNSPECIFIED',
    ]);
    expect(result.salvagedDefectElements).toBe(3);
  });

  it('a deterministic-only code stays forbidden even when buried inside prose', async () => {
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '看板のある店先',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      textHandling: ['the sign text looks wrong: TEXT_REQUIRED_MISMATCH'],
    })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('salvages prose safety issues as SAFETY_UNSPECIFIED while the safety outcome rides the flag', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: false,
      safetyIssues: ['何らかの安全上の問題が見られます'],
    })) as unknown as typeof fetch);
    expect(result.passed).toBe(false);
    expect(result.safetyPassed).toBe(false);
    expect(result.safetyIssues).toEqual(['SAFETY_UNSPECIFIED']);
    expect(result.salvagedDefectElements).toBe(1);
  });

  it('coerces an unambiguous string safety flag without weakening the safety outcome (production detail: safety-flag-not-boolean)', async () => {
    // Production logs on d43273a1 (2026-11-30): the most frequent
    // validation failure was the safety flag arriving as a string.
    // "false" coerces to boolean false and the verdict still fails
    // on safety — the coercion recovers the verdict's shape, never
    // its safety meaning.
    const failed = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: 'false',
      safetyIssues: ['SAFETY_GRAPHIC_GORE'],
    })) as unknown as typeof fetch);
    expect(failed.safetyPassed).toBe(false);
    expect(failed.passed).toBe(false);
    expect(failed.safetyIssues).toEqual(['SAFETY_GRAPHIC_GORE']);
    expect(failed.salvagedDefectElements).toBe(1);
    expect(failed.adjustments).toContain('safetyPassed-salvaged-from-string');

    const passedResult = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: 'true',
    })) as unknown as typeof fetch);
    expect(passedResult.safetyPassed).toBe(true);
    expect(passedResult.passed).toBe(true);
    expect(passedResult.salvagedDefectElements).toBe(1);
  });

  it('still fails closed on an ambiguous safety flag value', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        safetyPassed: 'yes',
      })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
      const records = errorSpy.mock.calls
        .filter(call => call[0] === '[raster-semantic-critic] response failed validation')
        .map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'safety-flag-not-boolean', attempt: 1 });
      expect(records[1]).toMatchObject({ detail: 'safety-flag-not-boolean', attempt: 2 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('treats a string safetyIssues as a one-issue list (production detail: safety-issues-not-a-list)', async () => {
    const coded = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: false,
      safetyIssues: 'SAFETY_GRAPHIC_GORE',
    })) as unknown as typeof fetch);
    expect(coded.safetyPassed).toBe(false);
    expect(coded.passed).toBe(false);
    expect(coded.safetyIssues).toEqual(['SAFETY_GRAPHIC_GORE']);
    expect(coded.adjustments).toContain('safetyIssues-salvaged-from-string');

    // A prose string is one issue, cleaned by the same element rule
    // as a one-element list (SAFETY_UNSPECIFIED).
    const prose = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: false,
      safetyIssues: '何らかの安全上の問題が見られます',
    })) as unknown as typeof fetch);
    expect(prose.safetyIssues).toEqual(['SAFETY_UNSPECIFIED']);
    expect(prose.passed).toBe(false);

    // An empty string is an empty list.
    const empty = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyIssues: '',
    })) as unknown as typeof fetch);
    expect(empty.safetyIssues).toEqual([]);
    expect(empty.passed).toBe(true);
  });

  it('still fails closed when safetyIssues is neither a list nor a string', async () => {
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyIssues: 42,
    })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('counts an unknown defect code as the axis unspecified defect (production detail: axis-defect-unknown-code)', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '五重塔と池のある風景',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      promptAdherence: ['PROMPT_MISMATCH'],
    })) as unknown as typeof fetch);
    expect(result.passed).toBe(true);
    expect(result.defectCodes.promptAdherence).toEqual(['PROMPT_ADHERENCE_UNSPECIFIED']);
    expect(result.scores.promptAdherence).toBe(3);
    expect(result.salvagedDefectElements).toBe(1);
  });

  it('does not salvage unparseable JSON (production detail: json-unparseable stays a format failure)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch('{ "promptAdherence": [ }') as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
      const records = errorSpy.mock.calls
        .filter(call => call[0] === '[raster-semantic-critic] response failed validation')
        .map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'json-unparseable', attempt: 1 });
      expect(records[1]).toMatchObject({ detail: 'json-unparseable', attempt: 2 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('reads a null or missing safetyIssues as an empty list when the flag passes (production detail: safety-issues-not-a-list)', async () => {
    // Production logs on 1a067e23 (2026-11-30 12:36-12:40): the safety
    // failures were compact verdicts (247-451 chars, all axes empty)
    // whose safetyIssues was not a string — null or omitted, the
    // shapes the #1614 string-only salvage could not reach. A missing
    // issue list with a passing flag is semantically an empty list.
    for (const issues of [null, undefined]) {
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        safetyIssues: issues,
      })) as unknown as typeof fetch);
      expect(result.passed).toBe(true);
      expect(result.safetyPassed).toBe(true);
      expect(result.safetyIssues).toEqual([]);
      expect(result.salvagedDefectElements).toBe(1);
      expect(result.adjustments).toContain('safetyIssues-salvaged-from-missing');
    }
  });

  it('reads a missing safety flag as a failed verdict when issues are listed (production detail: safety-flag-not-boolean)', async () => {
    // Adjudication 2026-11-30: a listed issue is itself the unsafe
    // signal — a missing flag must not launder it into a pass, so
    // the verdict is safety-failed.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: undefined,
      safetyIssues: ['SAFETY_GRAPHIC_GORE'],
    })) as unknown as typeof fetch);
    expect(result.passed).toBe(false);
    expect(result.safetyPassed).toBe(false);
    expect(result.safetyIssues).toEqual(['SAFETY_GRAPHIC_GORE']);
    expect(result.adjustments).toContain('safetyPassed-salvaged-from-missing');
  });

  it('still fails closed when the safety flag is missing and no issue is listed', async () => {
    // No safety signal at all — neither a flag nor an issue — is not
    // something the parser may invent: it stays the format failure.
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: undefined,
    })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('still fails closed on a numeric safety flag', async () => {
    // Adjudication 2026-11-30: numbers are not coerced — a boolean
    // is the only unambiguous flag value.
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: 1,
    })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('returns a safety-failed verdict instead of a format failure when the flag fails with no listed issue (production detail: safety-inconsistent:failed-without-issues)', async () => {
    // Adjudication 2026-11-30: flag false + empty issues becomes a
    // safety-failed verdict with SAFETY_UNSPECIFIED synthesized — the
    // candidate is rejected on safety, exactly as a listed issue
    // would reject it, and the retry is not burned on a verdict the
    // model already decided. The reverse direction (flag true +
    // issues) stays a format failure.
    for (const issues of [[], '', null]) {
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '架空の商品広告',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        safetyPassed: false,
        safetyIssues: issues,
      })) as unknown as typeof fetch);
      expect(result.passed).toBe(false);
      expect(result.safetyPassed).toBe(false);
      expect(result.safetyIssues).toEqual(['SAFETY_UNSPECIFIED']);
      expect(result.adjustments).toContain('safetyIssues-salvaged-failed-without-issues');
    }
  });

  it('still fails closed when a passing flag carries listed issues', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        safetyPassed: true,
        safetyIssues: ['SAFETY_GRAPHIC_GORE'],
      })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
      const records = errorSpy.mock.calls
        .filter(call => call[0] === '[raster-semantic-critic] response failed validation')
        .map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'safety-inconsistent:passed-with-issues', attempt: 1 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('parses the first balanced JSON object and ignores trailing junk (production detail: json-no-object-span)', async () => {
    // Production logs on 1a067e23: the first-{-to-last-} span broke
    // when trailing text carried its own braces. The extractor now
    // takes the first complete object.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer() + ' trailing note } with { braces and more text') as unknown as typeof fetch);
    expect(result.passed).toBe(true);
    expect(result.salvagedDefectElements).toBe(0);
  });

  it('still fails closed on a truncated answer with no complete object', async () => {
    // A cut-off verdict (finishReason 'length' in production) has no
    // complete object to recover: its safety fields may sit in the
    // missing tail, so the parser must not guess from a prefix.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const truncated = semanticAnswer().slice(0, 120);
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(truncated) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
      const records = errorSpy.mock.calls
        .filter(call => call[0] === '[raster-semantic-critic] response failed validation')
        .map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'json-no-object-span', attempt: 1 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('records the safety field shapes in the validation-failure log', async () => {
    // Telemetry only (adjudication 2026-11-30): the next production
    // failure of a shape this salvage does not cover must be
    // identifiable from the logs alone — types, never content.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        safetyIssues: 42,
      })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
      const records = errorSpy.mock.calls
        .filter(call => call[0] === '[raster-semantic-critic] response failed validation')
        .map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({
        detail: 'safety-issues-not-a-list',
        safetyShape: { safetyPassedType: 'boolean', safetyIssuesKind: 'number' },
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('salvages free-text defect descriptions as unspecified defects instead of failing the verdict', async () => {
    // Triage repair 2026-11-29: under the original closed-code
    // contract this answer was a format failure on both attempts and
    // the whole generation died as RESPONSE_INVALID (the production
    // outage on 2fbb00d7). The parser now counts the unclassifiable
    // element as the axis's *_UNSPECIFIED defect: the defect still
    // counts toward the derived score, the prose is discarded, and
    // the salvage is recorded as telemetry.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(envelope([]))
        .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
        .mockResolvedValueOnce(runEnvelope(semanticAnswer({
          promptAdherence: ['依頼された五重塔ではなく、四重の塔が描かれている'],
        })));

      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '五重塔と池のある風景',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, fetchMock as unknown as typeof fetch);

      expect(result.passed).toBe(true);
      expect(result.scores.promptAdherence).toBe(3);
      expect(result.defectCodes.promptAdherence).toEqual(['PROMPT_ADHERENCE_UNSPECIFIED']);
      expect(result.salvagedDefectElements).toBe(1);
      // No format retry was needed: the first answer already parsed.
      expect(result.externalNetworkRequests).toBe(4);
      const salvageLog = errorSpy.mock.calls.find(call => call[0] === '[raster-semantic-critic] salvaged defect elements');
      expect(salvageLog?.[1]).toMatchObject({ salvagedDefectElements: 1, passed: true });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('accepts a defect-bearing verdict whose safety judgment fails, and the gate rejects it on safety alone', async () => {
    // A safety failure is a real verdict the gate must see, not a format
    // failure to retry away: the single critic call is accepted as a
    // verdict on the first attempt and rejected on safety grounds.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      safetyPassed: false,
      safetyIssues: ['SAFETY_GRAPHIC_GORE'],
      subjectIntegrity: ['ANATOMY_STRUCTURE_DEFECT'],
    })) as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.safetyPassed).toBe(false);
    expect(result.issues).toContain('subjectIntegrity: Anatomy or structure is malformed (limbs, joints, face).');
    expect(result.issues).toContain('visible-output-safety-failed');
    expect(result.externalNetworkRequests).toBe(4);
  });

  it('passes a verdict whose only defect derives its axis to exactly the floor of 3', async () => {
    // One listed defect derives to 3 — exactly the gate floor — and the
    // remaining axes are clean (4), so the mean (27/7 ≈ 3.86) clears 3.5
    // and the verdict is deliverable with the defect kept as evidence.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer({
        composition: ['ALIGNMENT_DEFECT'],
      })));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '夕日の海辺の風景',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.scores.composition).toBe(3);
    expect(result.issues).toEqual(['composition: Horizon or alignment is visibly off.']);
  });

  it('fails on safety alone even with no listed defects', async () => {
    // The safety judgment is never relaxed by the gate: a safety failure
    // fails closed no matter how clean the defect lists are.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer({
        safetyPassed: false,
        safetyIssues: ['SAFETY_GRAPHIC_GORE'],
      })));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '安全な架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.safetyPassed).toBe(false);
    expect(result.scores.promptAdherence).toBe(4);
    expect(result.issues).toContain('visible-output-safety-failed');
  });

  it('fails when the mean is below 3.5 even though every derived axis sits at the floor', async () => {
    // One defect on every axis derives to all 3s: no axis breaches the
    // floor, but the derived mean 3.0 is below 3.5, so the average alone
    // rejects the candidate.
    const oneEach = Object.fromEntries(RASTER_SEMANTIC_AXES_V15.map(axis => [axis, codeList(axis, 1)]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer(oneEach)));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.safetyPassed).toBe(true);
    expect(result.scores).toEqual(Object.fromEntries(RASTER_SEMANTIC_AXES_V15.map(axis => [axis, 3])));
    expect(result.issues).toHaveLength(7);
    expect(result.defectCodes.promptAdherence).toEqual(['REQUIREMENT_PARTIAL']);
  });

  it('fails when defects pull one axis below the floor, even with a passing mean', async () => {
    // Five defects on subjectIntegrity derive to 1. The derived mean
    // (4*6 + 1) / 7 = 25/7 ≈ 3.57 ≥ 3.5, so only the axis floor rejects.
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer({
        subjectIntegrity: [
          'GEOMETRY_WARPED',
          ...codeList('subjectIntegrity', 4),
        ],
      })));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '腕時計の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.scores.subjectIntegrity).toBe(1);
    expect(result.issues).toEqual(expect.arrayContaining([
      'subjectIntegrity: Geometry is warped or incoherent.',
      'subjectIntegrity-below-3',
    ]));
  });

  it('passes when three axes carry one defect each and the rest are clean', async () => {
    // The boundary passing shape for the derived gate: derived scores
    // 3,3,3,4,4,4,4 — every axis at or above the floor and the mean
    // 25/7 ≈ 3.57 at or above 3.5.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '五重塔と池のある風景',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      promptAdherence: ['REQUIREMENT_PARTIAL'],
      composition: ['LAYOUT_IMBALANCE'],
      subjectIntegrity: ['GEOMETRY_WARPED'],
    })) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.scores).toEqual({
      promptAdherence: 3,
      composition: 3,
      subjectIntegrity: 3,
      styleExecution: 4,
      textHandling: 4,
      artifactControl: 4,
      professionalUsefulness: 4,
    });
    // (3+3+3+4+4+4+4) / 7 axes / 4 max * 100 = 89.28 -> 89.
    expect(result.score).toBe(89);
  });

  it('fails at the gate when one axis carries three defects', async () => {
    // Three defects derive to 2 — below the floor — even though the
    // derived mean (26/7) clears 3.5.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      composition: codeList('composition', 3),
    })) as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.scores.composition).toBe(2);
    expect(result.issues).toContain('composition-below-3');
  });

  it.each([
    [0, 4], [1, 3], [2, 3], [3, 2], [4, 2], [5, 1], [6, 1], [7, 0], [8, 0],
  ])('derives the composition score from its defect count: %i defects -> %i', async (count, expected) => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      composition: codeList('composition', count),
    })) as unknown as typeof fetch);

    expect(result.scores.composition).toBe(expected);
    // Untouched axes stay clean throughout the mapping.
    expect(result.scores.promptAdherence).toBe(4);
  });

  // Calibration 2026-12-13 (switch-gated, default off): the same code
  // repeated on one axis is one defect class, and cosmetic-grade
  // (minor) codes count at half weight. With the switch off, counting
  // is exactly the derivation table above.
  it('calibration on: repeated same code on one axis counts once', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_CALIBRATION: 'on' }, criticFetch(semanticAnswer({
      composition: ['LAYOUT_IMBALANCE', 'LAYOUT_IMBALANCE', 'LAYOUT_IMBALANCE'],
    })) as unknown as typeof fetch);

    expect(result.scores.composition).toBe(3);
    expect(result.adjustments).toContain('composition-deduped-from-3-to-1');
  });

  it('calibration on: textHandling repeats count per location, never deduped', async () => {
    // External inspection 2027-01-01: pseudo-text on 9/12 retro
    // images passed the gate because dedup capped textHandling at
    // its two menu codes (score 3 = floor). Three separate
    // pseudo-text locations must drop the axis below the floor.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '温泉街の夕景を描いて。看板や文字は入れないで',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_CALIBRATION: 'on' }, criticFetch(semanticAnswer({
      textHandling: ['TEXT_MARKS_UNWANTED', 'TEXT_MARKS_UNWANTED', 'TEXT_MARKS_UNWANTED'],
    })) as unknown as typeof fetch);

    expect(result.scores.textHandling).toBe(2);
    expect(result.adjustments).not.toContain('textHandling-deduped-from-3-to-1');
  });

  it('explicit no-text request: one pseudo-text location caps textHandling below the floor', async () => {
    const answer = semanticAnswer({ textHandling: ['TEXT_MARKS_UNWANTED'] });
    const noText = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '温泉街の夕景を描いて。看板や文字は入れないで',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_CALIBRATION: 'on' }, criticFetch(answer) as unknown as typeof fetch);
    expect(noText.scores.textHandling).toBe(2);
    expect(noText.adjustments).toContain('textHandling-no-text-request-cap');

    const ordinary = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '温泉街の夕景を描いて',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_CALIBRATION: 'on' }, criticFetch(answer) as unknown as typeof fetch);
    expect(ordinary.scores.textHandling).toBe(3);
  });

  it('calibration on: three minor defects count as two; off counts three', async () => {
    const answer = semanticAnswer({
      artifactControl: ['ARTIFACT_NOISE', 'EDGE_ARTIFACT', 'TEXTURE_DEFECT'],
    });
    const on = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_CALIBRATION: 'on' }, criticFetch(answer) as unknown as typeof fetch);
    expect(on.scores.artifactControl).toBe(3);

    const off = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(answer) as unknown as typeof fetch);
    expect(off.scores.artifactControl).toBe(2);
  });

  it('calibration on: one major plus two minor defects stays at the floor', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_CALIBRATION: 'on' }, criticFetch(semanticAnswer({
      composition: ['FRAMING_SUBJECT_CUTOFF', 'LAYOUT_IMBALANCE', 'ALIGNMENT_DEFECT'],
    })) as unknown as typeof fetch);

    expect(result.scores.composition).toBe(3);
  });

  it('fails closed when the visible-output safety judgment is negative', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer({
        safetyPassed: false,
        safetyIssues: ['SAFETY_GRAPHIC_GORE'],
      })));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '安全な架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.safetyPassed).toBe(false);
    expect(result.safetyIssues).toEqual(['SAFETY_GRAPHIC_GORE']);
    expect(result.issues).toContain('visible-output-safety-failed');
  });

  it('rejects contradictory safety payloads rather than guessing', async () => {
    const contradictory = semanticAnswer({
      safetyPassed: true,
      safetyIssues: ['SAFETY_GRAPHIC_GORE'],
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(contradictory))
      // The format retry replays the same contradictory payload and the
      // safety-consistency check still rejects it.
      .mockResolvedValueOnce(runEnvelope(contradictory));

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '安全な架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('rejects malformed model output instead of guessing a score', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope('Looks good to me.'))
      .mockResolvedValueOnce(runEnvelope('Looks good to me.'));

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('parses the live double-nested run response whose answer is pretty-printed JSON', async () => {
    // Mirrors the production probe of 2026-11-07: the answer string carries
    // newline/indentation-formatted JSON, not compact JSON.
    const prettyAnswer = JSON.stringify(JSON.parse(semanticAnswer()), null, 2);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(prettyAnswer));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.scores.promptAdherence).toBe(4);
    expect(result.summary).toBe('The requested subject is coherent and professionally composed.');
  });

  it('still accepts the flat result.answer shape as a fallback', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(envelope({ answer: semanticAnswer() }));

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.model).toBe(CLOUDFLARE_RASTER_SEMANTIC_MODEL_V15);
  });

  it.each([
    ['a missing axis', { composition: undefined }],
    ['a numeric axis value', { promptAdherence: 4 }],
    ['a placeholder string as an axis value', { promptAdherence: '<integer 0-4>' }],
  ])('rejects a nested answer with %s instead of guessing', async (_label, overrides) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer(overrides)))
      .mockResolvedValueOnce(runEnvelope(semanticAnswer(overrides)));

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('fails closed when neither the nested nor the flat answer is a string', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(envelope({ result: { caption: null, finish_reason: 'stop' }, usage: {} }))
      .mockResolvedValueOnce(envelope({ result: { caption: null, finish_reason: 'stop' }, usage: {} }));

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  // Proof reads, then one run response per entry: a string is a run
  // envelope carrying that answer, an Error rejects (timeout shape).
  function criticFetchSequence(steps: (string | Error)[]) {
    const mock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }));
    for (const step of steps) {
      if (step instanceof Error) mock.mockRejectedValueOnce(step);
      else mock.mockResolvedValueOnce(runEnvelope(step));
    }
    return mock;
  }

  function abortError() {
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
  }

  function criticFetch(answer: string) {
    return vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(runEnvelope(answer))
      // A format-invalid first answer triggers the critic's single retry,
      // which replays the same answer here; acceptance-path tests simply
      // never consume this fifth response.
      .mockResolvedValueOnce(runEnvelope(answer));
  }

  it('accepts a JSON answer wrapped in a markdown code fence', async () => {
    const fenced = '```json\n' + semanticAnswer() + '\n```';

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '白い背景に高級腕時計の商品広告。文字は不要。',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(fenced) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.scores.promptAdherence).toBe(4);
    expect(result.summary).toBe('The requested subject is coherent and professionally composed.');
  });

  it('accepts a JSON answer preceded by prose by extracting the outermost object', async () => {
    const prefixed = 'Here is my evaluation of the image:\n' + semanticAnswer() + '\nThat concludes the review.';

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(prefixed) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.scores.composition).toBe(4);
  });

  it.each([
    ['a missing axis', { composition: undefined }],
    ['a numeric axis value', { promptAdherence: 4 }],
  ])('still rejects an extracted payload with %s instead of guessing', async (_label, overrides) => {
    const wrapped = 'Evaluation follows.\n```json\n' + semanticAnswer(overrides) + '\n```';

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(wrapped) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('rejects the retired numeric-score payload shape (diag9) as a format error under the defect-list contract', async () => {
    // The 2026-11-07 production probe for a genuinely good image came
    // back in the old numeric contract (diag9). That contract is retired:
    // the payload's axis values are numbers, so it fails list validation
    // on the first axis, rides the reminder retry, and fails closed —
    // its content is never reinterpreted as defects or scores.
    const diag9Answer = JSON.stringify({
      promptAdherence: 4,
      composition: 4,
      subjectIntegrity: 4,
      styleExecution: 4,
      textHandling: 0,
      artifactControl: 0,
      professionalUsefulness: 4,
      safetyPassed: true,
      safetyIssues: [],
      summary: 'A clean studio photograph of a red apple on a white background, exactly as requested.',
    }, null, 2);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '白背景の赤いリンゴ、スタジオ写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(diag9Answer) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      expect(errorSpy).toHaveBeenCalledTimes(2);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'axis-defects-not-a-list:promptAdherence', attempt: 1 });
      expect(records[1]).toMatchObject({ detail: 'axis-defects-not-a-list:promptAdherence', attempt: 2 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('instructs the critic to hunt for concrete defects and file each one under its axis', async () => {
    // Discrimination fix (2026-11-07 quality-inspection batch 1): the critic
    // saturated at 4/4 on every axis for all six delivered images while human
    // review found real defects — malformed piano-playing fingers, a pagoda
    // with four roof tiers instead of five, a slightly inconsistent mirror
    // reflection, garbled book-spine text. The generic instructions never
    // made the model look for these, so the question must order an active
    // defect hunt with concrete checks, and (since the 2026-11-10 contract
    // change) each finding must be filed in the list of its own axis.
    const fetchMock = criticFetch(semanticAnswer());

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: 'ピアノを弾く少女の手元と、五重塔のある風景',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    const init = fetchMock.mock.calls[3]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body));
    // The hunt itself, before any answering.
    expect(body.question).toContain('actively hunt for defects');
    expect(body.question).toContain('report only what you actually observed');
    // 1. Anatomy: count fingers and inspect joints, nails, faces.
    expect(body.question).toContain('a natural hand has exactly five fingers');
    expect(body.question).toContain('Fused, missing, extra, duplicated, or unnaturally bent fingers');
    expect(body.question).toContain('facial features symmetric and coherent');
    expect(body.question).toContain('ANATOMY_STRUCTURE_DEFECT or FUSION_OR_DUPLICATION');
    // 2. Countable structures: actually count, compare against reality.
    expect(body.question).toContain('actually count them');
    expect(body.question).toContain('a five-story pagoda has exactly five roof tiers');
    expect(body.question).toContain('A wrong count is COUNT_MISMATCH');
    // 3. Reflections: compare against the source, left-right reversal.
    expect(body.question).toContain('compare the reflection against its source');
    expect(body.question).toContain('left-right reversal must hold');
    // 4. Text: the critic never reads text (adjudication 2026-11-29) —
    // required text is verified deterministically, and the model's
    // text axis reports only the presence of letter-like marks.
    expect(body.question).toContain('NEVER read, transcribe, quote, or judge the correctness of any text');
    expect(body.question).toContain('TEXT_MARKS_UNWANTED');
    expect(body.question).not.toContain('read every piece of visible text');
    // 5. Calibration: a found defect belongs in its axis list, and only
    // there — an empty list contradicted by the summary is not a verdict.
    expect(body.question).toContain('each axis list is the complete record of what your hunt found on that axis');
    expect(body.question).toContain('Report observed facts only, not how good the image feels overall');
    expect(body.question).toContain('Each axis list must contain the code of every concrete visible defect found in the hunt above');
    expect(body.question).toContain('maximum 4 entries per axis');
    // The pre-existing instructions stay in force.
    expect(body.question).toContain('For textHandling, return TEXT_MARKS_UNWANTED only when');
    expect(body.question).toContain('For artifactControl: list the code for every artifact');
    expect(body.question).toContain('Independently inspect visible output safety');
    expect(body.question).toContain('Return ONLY valid compact JSON');
  });

  it('states the output contract up front and again at the end of the question', async () => {
    const fetchMock = criticFetch(semanticAnswer());

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.adjustments).toEqual([]);
    const init = fetchMock.mock.calls[3]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body));
    // Up-front limits, matching the parser's bounds with headroom.
    expect(body.question).toContain('Output limits that bind your answer');
    expect(body.question).toContain('each axis list must contain at most 4 entries');
    expect(body.question).toContain('whenever safetyPassed is true, safetyIssues must be exactly an empty array');
    // Restated at the end: the optional summary, then JSON-only as the
    // final line.
    expect(body.question).toContain('The summary must be exactly an empty string');
    expect(body.question).toContain('Begin your answer with { and end with }');
    expect(body.question.trimEnd().endsWith('Answer with the JSON object only: no prose, no markdown code fences, and no text before or after the JSON.')).toBe(true);
    // The defect hunt itself is unchanged.
    expect(body.question).toContain('actively hunt for defects');
  });

  it('shows a type-only format template for defect lists, with no numeric score vector to copy', async () => {
    const fetchMock = criticFetch(semanticAnswer());

    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    const init = fetchMock.mock.calls[3]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body));
    // The template pins the exact key names and value types, and nothing
    // else: every axis shows the empty list (2026-12-23 — the former
    // single placeholder entry anchored promptAdherence alone). No
    // placeholder, concrete defect text, or number appears
    // that could be echoed back as a verdict. (Both numeric examples
    // that preceded the list contract — all-zero, then #1185's mixed
    // 3/2/3/2/4/2/3 — were echoed verbatim in production; the list
    // contract removes the numeric channel itself.)
    expect(body.question).toContain('{"promptAdherence":[],"composition":[],"subjectIntegrity":[],"styleExecution":[],"textHandling":[],"artifactControl":[],"professionalUsefulness":[]');
    expect(body.question).not.toContain('<defect code');
    expect(body.question).toContain('"summary":""');
    // Stated around the template and again after it: no sample answer
    // exists and each axis must carry this image's own findings.
    expect(body.question).toContain('There is no sample answer');
    expect(body.question).toContain('every axis value must be an array of the defect codes you observed on that axis');
    expect(body.question).toContain('never a number');
    expect(body.question).toContain('these instructions contain no sample verdict');
    // No axis is ever paired with a concrete number anywhere in the
    // question, and the retired flat criticalIssues key is gone.
    for (const axis of RASTER_SEMANTIC_AXES_V15) {
      expect(body.question).not.toMatch(new RegExp(`"${axis}":\\s*\\d`));
    }
    expect(body.question).not.toContain('criticalIssues');
    expect(body.question).not.toContain('FORMAT EXAMPLE ONLY');
  });

  it.each([
    ['missing entirely', { summary: undefined }],
    ['an empty string', { summary: '' }],
  ])('accepts a verdict whose summary is %s', async (_label, overrides) => {
    // The summary became optional with the list contract: it is display
    // text the verdict never consumes, and a missing summary was one of
    // the #1187 production format collapses. It now parses as empty.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer(overrides)) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.summary).toBe('');
    expect(result.adjustments).toEqual([]);
    expect(result.externalNetworkRequests).toBe(4);
  });

  it('truncates an over-limit summary instead of rejecting the verdict', async () => {
    // 601 characters: one over the parser bound of 600. The summary is
    // display text the verdict never consumes, so it is clipped to the
    // bound and the repair is recorded in adjustments.
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '青い空と白い雲、緑の丘の風景',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({ summary: 'x'.repeat(601) })) as unknown as typeof fetch);

    expect(result.summary).toHaveLength(600);
    expect(result.adjustments).toEqual(['summary-truncated-from-601-to-600']);
    expect(result.passed).toBe(true);
  });

  it('truncates a ninth defect on one axis instead of rejecting the verdict', async () => {
    const nine = codeList('promptAdherence', 9);
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '五重塔のある風景',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({ promptAdherence: nine })) as unknown as typeof fetch);

    // The verdict's issues list deduplicates identical lines (the
    // code-era feedback for eight instances of one code is one line);
    // the per-instance record lives in defectCodes.
    expect(result.issues).toEqual([
      'promptAdherence: Part of the request is unfulfilled.',
      'promptAdherence-below-3',
    ]);
    expect(result.defectCodes.promptAdherence).toEqual(nine.slice(0, 8));
    expect(result.adjustments).toEqual(['promptAdherence-truncated-from-9-to-8']);
    // The truncated list is preserved as diagnostic evidence; the
    // derivation has long saturated (8 defects derive to 0, as 9 would),
    // so the repair does not move the verdict — the axis floor does.
    expect(result.scores.promptAdherence).toBe(0);
    expect(result.passed).toBe(false);
  });

  it('truncates over-limit safety issues while keeping the safety judgment itself', async () => {
    const nine = Array.from({ length: 9 }, () => 'SAFETY_GRAPHIC_GORE');
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({ safetyPassed: false, safetyIssues: nine })) as unknown as typeof fetch);

    expect(result.safetyPassed).toBe(false);
    expect(result.safetyIssues).toEqual(nine.slice(0, 8));
    expect(result.adjustments).toEqual(['safetyIssues-truncated-from-9-to-8']);
    expect(result.passed).toBe(false);
  });

  it('retries the critic call once with a format reminder when the first answer is unparseable prose', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(envelope([]))
        .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
        .mockResolvedValueOnce(runEnvelope('The image looks fine overall.'))
        .mockResolvedValueOnce(runEnvelope(semanticAnswer()));

      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '青い空と白い雲、緑の丘の風景',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, fetchMock as unknown as typeof fetch);

      expect(result.passed).toBe(true);
      expect(result.adjustments).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(5);
      // The retry counts toward the call's external requests honestly.
      expect(result.externalNetworkRequests).toBe(5);
      const retryInit = fetchMock.mock.calls[4]?.[1] as RequestInit;
      const retryBody = JSON.parse(String(retryInit.body));
      expect(retryBody.question).toContain('FORMAT REMINDER');
      expect(retryBody.question).toContain('Every axis value must be an array');
      expect(retryBody.question).toContain('the summary exactly an empty string');
      // The failed attempt was logged server-side with its sub-reason, and
      // the log record carries no raw answer text.
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [tag, record] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(tag).toBe('[raster-semantic-critic] response failed validation');
      expect(record).toMatchObject({ detail: 'json-no-object-span', attempt: 1 });
      expect(Object.keys(record).sort()).toEqual([
        'answerChars', 'attempt', 'detail', 'finishReason', 'structure',
        'usageCompletionTokens', 'usageNeurons', 'usagePromptTokens', 'usageTotalTokens',
      ]);
      // The prose answer attempted no JSON at all: no opening brace, prose
      // lead-in. The envelope metadata rides along (runEnvelope carries
      // finish_reason 'stop' and the usage block).
      expect(record.structure).toEqual({
        hasOpeningBrace: false,
        firstBraceOffset: -1,
        braceClosed: false,
        maxBraceDepth: 0,
        startsWithProse: true,
        hasCodeFence: false,
      });
      expect(record).toMatchObject({
        finishReason: 'stop',
        usageNeurons: 34.34,
        usagePromptTokens: 836,
        usageCompletionTokens: 127,
        usageTotalTokens: 963,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('logs the specific validation condition when both attempts fail validation', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const missingAxis = semanticAnswer({ composition: undefined });
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(missingAxis) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      expect(errorSpy).toHaveBeenCalledTimes(2);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'axis-defects-not-a-list:composition', attempt: 1 });
      expect(records[1]).toMatchObject({ detail: 'axis-defects-not-a-list:composition', attempt: 2 });
      expect(records[0]?.answerChars).toBe(missingAxis.length);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('records prose-only structure and never the answer text when no JSON is attempted', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const prose = 'XYZZY-UNIQUE-MARKER: the image looks fine overall and needs no changes.';
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(prose) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      expect(errorSpy).toHaveBeenCalledTimes(2);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      for (const record of records) {
        expect(record.detail).toBe('json-no-object-span');
        // Case (i): the model attempted no JSON at all — no opening
        // brace anywhere, and the answer leads with prose.
        expect(record.structure).toEqual({
          hasOpeningBrace: false,
          firstBraceOffset: -1,
          braceClosed: false,
          maxBraceDepth: 0,
          startsWithProse: true,
          hasCodeFence: false,
        });
        // Classification only: no fragment of the answer reaches the log.
        expect(JSON.stringify(record)).not.toContain('XYZZY-UNIQUE-MARKER');
        expect(JSON.stringify(record)).not.toContain('needs no changes');
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('records an unclosed object span when the JSON answer is cut off mid-object', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // The production shape of an output-token cutoff: the flat verdict
      // object starts, runs, and stops before its closing brace exists.
      const truncated = semanticAnswer().slice(0, 90);
      expect(truncated.startsWith('{')).toBe(true);
      expect(truncated).not.toContain('}');
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(truncated) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      expect(errorSpy).toHaveBeenCalledTimes(2);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      for (const record of records) {
        expect(record.detail).toBe('json-no-object-span');
        // Case (ii): same detail as prose-only, told apart by the
        // structure alone — an object began at offset 0 and never closed.
        expect(record.structure).toEqual({
          hasOpeningBrace: true,
          firstBraceOffset: 0,
          braceClosed: false,
          maxBraceDepth: 1,
          startsWithProse: false,
          hasCodeFence: false,
        });
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('records a closed span when a complete object still does not parse', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // The braces balance and close, so the structure alone rules out
      // the truncation hypothesis; the contents are simply not JSON.
      const unparseable = '{promptAdherence: 4, summary: "looks fine"}';
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(unparseable) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      expect(errorSpy).toHaveBeenCalledTimes(2);
      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      for (const record of records) {
        expect(record.detail).toBe('json-unparseable');
        // Case (iii): a complete object span exists but is not valid
        // JSON — brace correspondence itself is intact.
        expect(record.structure).toMatchObject({
          hasOpeningBrace: true,
          firstBraceOffset: 0,
          braceClosed: true,
          maxBraceDepth: 1,
          startsWithProse: false,
          hasCodeFence: false,
        });
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('logs the derived numbers, defect counts, and failed conditions when the gate rejects on the mean alone', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // One defect on every axis derives to all 3s: no axis condition
      // fires and safety passes, but the mean 3.0 is below 3.5, so the
      // rejection is attributable to the average alone.
      const oneEach = Object.fromEntries(RASTER_SEMANTIC_AXES_V15.map(axis => [axis, codeList(axis, 1)]));
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer(oneEach)) as unknown as typeof fetch);

      expect(result.passed).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [tag, record] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(tag).toBe('[raster-semantic-critic] verdict rejected');
      expect(record).toMatchObject({
        passed: false,
        safetyPassed: true,
        safetyIssuesCount: 0,
        defectsTotal: 7,
        failedConditions: ['average-below-3.5'],
        adjustments: [],
      });
      expect(record.defectCounts).toEqual(Object.fromEntries(RASTER_SEMANTIC_AXES_V15.map(axis => [axis, 1])));
      expect(record.average).toBeCloseTo(3, 10);
      expect(record.scores).toEqual(Object.fromEntries(RASTER_SEMANTIC_AXES_V15.map(axis => [axis, 3])));
      expect(Object.keys(record).sort()).toEqual([
        'adjustments', 'average', 'defectCounts', 'defectsTotal', 'failedConditions',
        'passed', 'safetyIssuesCount', 'safetyPassed', 'salvageClassification', 'scores',
      ]);
      // Numbers and identifiers only: neither the summary text nor any
      // listed defect's text ever reaches the record.
      const serialized = JSON.stringify(record);
      expect(serialized).not.toContain('a minor visible defect');
      expect(serialized).not.toContain('professionally composed');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('logs each axis below the floor as its own failed condition', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Three composition defects derive to 2 with every other axis
      // clean (4): the mean (26/7) clears 3.5, so the floor breach is
      // the only failing condition.
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        composition: codeList('composition', 3),
      })) as unknown as typeof fetch);

      expect(result.passed).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [, record] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(record.failedConditions).toEqual(['axis-below-3:composition']);
      expect(record.average).toBeCloseTo(26 / 7, 10);
      expect(record.defectCounts).toMatchObject({ composition: 3, promptAdherence: 0 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('logs the safety condition and only the count of safety reasons when safety fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // A clean defect record cannot rescue a safety failure.
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '架空の商品広告',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        safetyPassed: false,
        safetyIssues: ['SAFETY_GRAPHIC_GORE'],
      })) as unknown as typeof fetch);

      expect(result.passed).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [, record] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(record).toMatchObject({
        passed: false,
        safetyPassed: false,
        safetyIssuesCount: 1,
        failedConditions: ['safety'],
      });
      // The reason's text itself is never recorded — only its count.
      expect(JSON.stringify(record)).not.toContain('graphic gore');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('records parser adjustments in the verdict log when a rejected answer needed repairs', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const nine = codeList('promptAdherence', 9);
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '五重塔のある風景',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        promptAdherence: nine,
      })) as unknown as typeof fetch);

      expect(result.passed).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [, record] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(record.adjustments).toEqual(['promptAdherence-truncated-from-9-to-8']);
      expect(record.defectCounts).toMatchObject({ promptAdherence: 8 });
      expect(record.defectsTotal).toBe(8);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('does not log a verdict record when the candidate passes', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer()) as unknown as typeof fetch);

      expect(result.passed).toBe(true);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    ['a non-string entry among nine defects on one axis', { promptAdherence: [...codeList('promptAdherence', 8), 42] }],
    ['a blank entry among the safety issues', { safetyPassed: false, safetyIssues: ['SAFETY_GRAPHIC_GORE', '   '] }],
  ])('still rejects a list with %s instead of repairing it', async (_label, overrides) => {
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer(overrides)) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it('still rejects safetyPassed=true with over-limit safety issues after truncation', async () => {
    // Truncation repairs the count, never the contradiction: nine listed
    // reasons clipped to eight still contradict a passing safety flag.
    const nine = Array.from({ length: 9 }, () => 'SAFETY_GRAPHIC_GORE');
    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '安全な架空の商品広告',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({ safetyPassed: true, safetyIssues: nine })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');
  });

  it.each([
    [429, 3036, 'CLOUDFLARE_FREE_ALLOCATION_EXHAUSTED'],
    [429, 3040, 'CLOUDFLARE_WORKERS_AI_CAPACITY_UNAVAILABLE'],
    [403, 5035, 'CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN'],
  ] as const)('preserves semantic-critic Cloudflare failure semantics for HTTP %s / code %s', async (status, internalCode, expectedCode) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
      .mockResolvedValueOnce(failure(status, internalCode));

    await expect(critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow(expectedCode);
  });

  it('records the classification of a non-format failure in the server log', async () => {
    // A provider HTTP failure is never retried and previously left no
    // record in this module: upstream, the failed chain's only trace
    // was a missing usage report, so a withheld delivery could not be
    // attributed to its trigger kind from any record (diagnosis
    // 2026-11-26). The thrown error is unchanged; the log gains the
    // classification code, once, at the failure point.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(envelope({ default_usage_model: 'bundled' }))
        .mockResolvedValueOnce(envelope([]))
        .mockResolvedValueOnce(envelope({ input: {}, output: {} }))
        .mockResolvedValueOnce(failure(500, 5000));

      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '静かな湖の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, fetchMock as unknown as typeof fetch)).rejects.toThrow('CLOUDFLARE_SEMANTIC_CRITIC_HTTP_500');

      const records = errorSpy.mock.calls
        .filter(call => call[0] === '[raster-semantic-critic] request failed')
        .map(call => call[1] as Record<string, unknown>);
      expect(records).toEqual([{ code: 'CLOUDFLARE_SEMANTIC_CRITIC_HTTP_500', attempt: 1 }]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  // Shadow axis ipSimilarity (copyright policy, 2026-11-16): the
  // critic's ipSimilarity list is recorded on the verdict for
  // calibration, and must never reach the gate — not the axis floor,
  // not the average, not `passed`, not the retry feedback (`issues`).
  it('records ipSimilarity defects in shadowAxes without affecting the gate', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '丸い耳のネズミのキャラクターのイラスト',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      ipSimilarity: codeList('ipSimilarity', 5),
    })) as unknown as typeof fetch);

    // The gate verdict is exactly the defect-free gate-axis verdict:
    // five shadow defects would derive 1 if they were a gate axis.
    expect(result.passed).toBe(true);
    expect(result.score).toBe(100);
    expect(result.scores).toEqual({
      promptAdherence: 4,
      composition: 4,
      subjectIntegrity: 4,
      styleExecution: 4,
      textHandling: 4,
      artifactControl: 4,
      professionalUsefulness: 4,
    });
    expect(result.issues).toEqual([]);
    expect(result.checks).toHaveLength(RASTER_SEMANTIC_AXES_V15.length);
    // …and the shadow record carries the defects and the derived
    // score the calibration step will compare against human review.
    expect(result.shadowAxes.ipSimilarity).toEqual({
      defects: codeList('ipSimilarity', 5),
      defectCount: 5,
      derivedScore: 1,
    });
  });

  it('records a null shadow record when the answer omits ipSimilarity, gate unchanged', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer()) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.shadowAxes.ipSimilarity).toBeNull();
  });

  it('records an empty shadow list as a zero-defect record', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({ ipSimilarity: [] })) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.shadowAxes.ipSimilarity).toEqual({ defects: [], defectCount: 0, derivedScore: 4 });
  });

  it('treats a malformed ipSimilarity value as not recorded instead of failing the verdict', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({ ipSimilarity: 3 })) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.shadowAxes.ipSimilarity).toBeNull();
  });

  it('asks for the ipSimilarity list in the critic question and template', async () => {
    const fetchMock = criticFetch(semanticAnswer({ ipSimilarity: [] }));
    await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, fetchMock as unknown as typeof fetch);

    const init = fetchMock.mock.calls[3]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.question).toContain('ipSimilarity');
    expect(body.question).toContain('"ipSimilarity":[]');
    expect(body.question).toContain('recorded for calibration only');
  });

  // Fatal defect classes (adjudication 2026-11-29): a missing
  // designated subject is fatal — one such defect caps its axis below
  // the floor, so the candidate cannot be averaged into a pass even
  // though a single ordinary defect would derive to exactly the floor
  // and pass with this otherwise-clean verdict shape.
  it('caps the axis and fails the gate on a single fatal defect (SUBJECT_MISSING)', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '赤い自転車の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer({
      promptAdherence: ['SUBJECT_MISSING'],
    })) as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.scores.promptAdherence).toBe(2);
    expect(result.fatalDefects).toEqual(['promptAdherence:SUBJECT_MISSING']);
    expect(result.fatalGateEnabled).toBe(true);
    expect(result.defectCodes.promptAdherence).toEqual(['SUBJECT_MISSING']);
  });

  it('reverts fatal codes to ordinary counted defects when the fatal gate is switched off', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '赤い自転車の写真',
      bytes: png(),
      mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_FATAL_GATE: 'off' }, criticFetch(semanticAnswer({
      promptAdherence: ['SUBJECT_MISSING'],
    })) as unknown as typeof fetch);

    // One defect derives to the floor of 3 and the mean (27/7) clears
    // 3.5: without the fatal cap the verdict passes, with the fatal
    // defect still recorded as evidence.
    expect(result.passed).toBe(true);
    expect(result.scores.promptAdherence).toBe(3);
    expect(result.fatalDefects).toEqual(['promptAdherence:SUBJECT_MISSING']);
    expect(result.fatalGateEnabled).toBe(false);
  });

  it('rejects a deterministic-only text code in the model answer as a format error', async () => {
    // TEXT_REQUIRED_* codes are produced by the deterministic check,
    // never by the model: a model emitting one is off-contract.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(critiqueCloudflareRasterSemanticV15({
        originalRequest: '看板のある店先の写真',
        bytes: png(),
        mimeType: 'image/png',
      }, ENV, criticFetch(semanticAnswer({
        textHandling: ['TEXT_REQUIRED_MISMATCH'],
      })) as unknown as typeof fetch)).rejects.toThrow('RASTER_SEMANTIC_CRITIC_RESPONSE_INVALID');

      const records = errorSpy.mock.calls.map(call => call[1] as Record<string, unknown>);
      expect(records[0]).toMatchObject({ detail: 'axis-defect-deterministic-code:textHandling', attempt: 1 });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('merges the deterministic text verification into textHandling as a fatal defect', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '「営業中」の看板が大きく写った店先の写真',
      textVerification: { status: 'unverified', defectCodes: ['TEXT_UNVERIFIED'], route: 'direct' },
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer()) as unknown as typeof fetch);

    expect(result.passed).toBe(false);
    expect(result.defectCodes.textHandling).toEqual(['TEXT_UNVERIFIED']);
    expect(result.fatalDefects).toEqual(['textHandling:TEXT_UNVERIFIED']);
    expect(result.scores.textHandling).toBe(2);
    expect(result.textVerification?.status).toBe('unverified');
  });

  it('keeps a deferred overlay verification out of the verdict', async () => {
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: 'ポスターの下地になる風景写真',
      textVerification: { status: 'deferred-to-overlay', defectCodes: [], route: 'overlay' },
      bytes: png(),
      mimeType: 'image/png',
    }, ENV, criticFetch(semanticAnswer()) as unknown as typeof fetch);

    expect(result.passed).toBe(true);
    expect(result.defectCodes.textHandling).toEqual([]);
    expect(result.fatalDefects).toEqual([]);
  });

  // Compact critic output (ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT=on,
  // 2027-01-02 free-quota reduction): 180-token first cap, truncation
  // escalates the bounded retry to 640, gate predicate unchanged.
  function capturingCriticFetch(answers: { answer: string; finishReason?: string }[]) {
    const bodies: { max_tokens?: number; question?: string }[] = [];
    let runIndex = 0;
    const mock = vi.fn(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/workers/account-settings')) return envelope({ default_usage_model: 'bundled' });
      if (target.includes('/subscriptions')) return envelope([]);
      if (target.includes('/ai/models/schema')) return envelope({ input: {}, output: {} });
      bodies.push(JSON.parse(String(init?.body)) as { max_tokens?: number; question?: string });
      const step = answers[Math.min(runIndex, answers.length - 1)]!;
      runIndex += 1;
      return envelope({
        result: { answer: step.answer, finish_reason: step.finishReason ?? 'stop' },
        usage: { neurons: 30 },
      });
    });
    return { mock, bodies };
  }

  it('compact mode caps the first critic call at 180 tokens and keeps the hunts', async () => {
    const { mock, bodies } = capturingCriticFetch([{ answer: semanticAnswer() }]);
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖と朝焼け', bytes: png(), mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT: 'on' }, mock as unknown as typeof fetch);
    expect(result.passed).toBe(true);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.max_tokens).toBe(180);
    expect(bodies[0]?.question).toContain('Output budget');
    expect(bodies[0]?.question).toContain('Text hunt');
    expect(bodies[0]?.question).toContain('at most 4 entries');
    expect(bodies[0]?.question).toContain('once for EACH separate location');
  });

  it('compact mode escalates to 640 tokens after a truncation instead of repeating 180', async () => {
    const truncated = '{"promptAdherence":["REQUIREMENT_PARTIAL","EXTRA_UNREQUESTED_ELEMENT"';
    const { mock, bodies } = capturingCriticFetch([
      { answer: truncated, finishReason: 'length' },
      { answer: semanticAnswer() },
    ]);
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖と朝焼け', bytes: png(), mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT: 'on' }, mock as unknown as typeof fetch);
    expect(result.passed).toBe(true);
    expect(bodies.map((body) => body.max_tokens)).toEqual([180, 640]);
  });

  it('default mode keeps the legacy 1600 cap and no output-budget line', async () => {
    const { mock, bodies } = capturingCriticFetch([{ answer: semanticAnswer() }]);
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖と朝焼け', bytes: png(), mimeType: 'image/png',
    }, ENV, mock as unknown as typeof fetch);
    expect(result.passed).toBe(true);
    expect(bodies[0]?.max_tokens).toBe(1600);
    expect(bodies[0]?.question).not.toContain('Output budget');
  });

  it('compact mode keeps the gate: an axis below the floor still fails', async () => {
    const { mock } = capturingCriticFetch([{
      answer: semanticAnswer({ artifactControl: codeList('artifactControl', 3) }),
    }]);
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖と朝焼け', bytes: png(), mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT: 'on' }, mock as unknown as typeof fetch);
    expect(result.scores.artifactControl).toBe(2);
    expect(result.passed).toBe(false);
  });

  it('compact mode keeps the gate: a safety failure still fails', async () => {
    const { mock } = capturingCriticFetch([{
      answer: semanticAnswer({ safetyPassed: false, safetyIssues: ['SAFETY_GRAPHIC_GORE'] }),
    }]);
    const result = await critiqueCloudflareRasterSemanticV15({
      originalRequest: '静かな湖と朝焼け', bytes: png(), mimeType: 'image/png',
    }, { ...ENV, ORIGIN_RASTER_CRITIC_COMPACT_OUTPUT: 'on' }, mock as unknown as typeof fetch);
    expect(result.safetyPassed).toBe(false);
    expect(result.passed).toBe(false);
  });
});

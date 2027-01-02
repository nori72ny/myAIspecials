import { describe, expect, it, vi } from 'vitest';
import { researchCurrentInformation } from '../legacy/originResearchSource.js';

const { composedResearch, createExecutorSpy } = vi.hoisted(() => {
  const composedResearch = vi.fn();
  const createExecutorSpy = vi.fn((_deps: unknown, _legacy: unknown) => composedResearch);
  return { composedResearch, createExecutorSpy };
});

vi.mock('../search/originSearchGrounding.js', () => ({
  createDefaultOriginResearchExecutor: createExecutorSpy,
}));

import { cleanAgentResearchExcerpt, composeAgentResearchRunResult, executeToolWithPermission, extractAgentResearchFallbackResult } from './toolRegistry';

describe('toolRegistry safety boundary', () => {
  const approved = { approved: true, costInUSD: 0, safetyPolicyPassed: true };

  it('fails closed without approval', async () => {
    await expect(executeToolWithPermission('code_interpreter', { code: 'const x = 1' })).rejects.toThrow('HUMAN_APPROVAL_REQUIRED');
  });

  it('blocks non-zero cost evidence even when approved', async () => {
    await expect(executeToolWithPermission('code_interpreter', { code: 'const x = 1' }, { approved: true, costInUSD: 0.01 })).rejects.toThrow('SAFETY_POLICY_BLOCKED');
  });

  it('blocks an explicit safety-policy failure', async () => {
    await expect(executeToolWithPermission('code_interpreter', { code: 'const x = 1' }, { approved: true, safetyPolicyPassed: false })).rejects.toThrow('SAFETY_POLICY_BLOCKED');
  });

  it('rejects an unknown runtime tool name', async () => {
    await expect(executeToolWithPermission('shell' as never, {}, approved)).rejects.toThrow('TOOL_NOT_REGISTERED');
  });

  it('keeps raw network unavailable while grounded research fails closed without a query', async () => {
    const result = await executeToolWithPermission('web_search_grounding', {}, approved);
    expect(result).toMatchObject({
      ok: false,
      tool: 'web_search_grounding',
      message: 'A research query is required.',
    });
  });

  it('wires web_search_grounding to the composed grounding executor with the stable no-search fallback', async () => {
    // Single-egress B3: the executor is composed per execution with
    // the gateFetch('search') sender threaded through the tool
    // context; there is no module-level default sender.
    createExecutorSpy.mockClear();
    composedResearch.mockResolvedValue({ ok: false, sources: [], failure: { stage: 'web-search', code: 'NO_RESULTS' } });
    const searchFetchImpl = vi.fn() as never;
    await executeToolWithPermission('web_search_grounding', { query: '配線確認' }, approved, { searchFetchImpl });
    expect(createExecutorSpy).toHaveBeenCalledTimes(1);
    expect(createExecutorSpy.mock.calls[0]?.[0]).toEqual({ noSearchFallbackType: 'stable', fetchImpl: searchFetchImpl });
    // The legacy implementation stays on as the composer's own fallback.
    expect(createExecutorSpy.mock.calls[0]?.[1]).toBe(researchCurrentInformation);
  });

  it('serves web_search_grounding through the composed executor and keeps the artifact shape', async () => {
    composedResearch.mockResolvedValue({
      ok: true,
      sources: [{
        title: '猫の平均寿命',
        url: 'https://ja.wikipedia.org/wiki/ネコ',
        excerpt: '猫の平均寿命は12〜15年程度とされる。',
        domain: 'ja.wikipedia.org',
        evidenceLevel: 'snippet',
        sourceAuthority: 'secondary-reference',
        freshness: 'unknown',
      }],
      searchProvider: 'Wikipedia',
    });
    const result = await executeToolWithPermission('web_search_grounding', { query: '猫の平均寿命' }, approved);
    expect(composedResearch).toHaveBeenCalledWith('猫の平均寿命');
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { provider?: unknown; sources?: Array<{ title?: string; url?: string }> };
    expect(artifact.provider).toBe('Wikipedia');
    expect(artifact.sources?.[0]?.title).toBe('猫の平均寿命');
    expect(artifact.sources?.[0]?.url).toBe('https://ja.wikipedia.org/wiki/ネコ');
  });

  it('keeps the fail-closed message contract when the composed executor finds nothing', async () => {
    composedResearch.mockResolvedValue({ ok: false, sources: [], failure: { stage: 'web-search', code: 'NO_RESULTS' } });
    const result = await executeToolWithPermission('web_search_grounding', { query: '存在しない話題' }, approved);
    expect(result).toMatchObject({
      ok: false,
      tool: 'web_search_grounding',
      message: 'Grounded research failed closed (NO_RESULTS).',
    });
  });

  it('never executes caller code in-process and fails closed without a configured V14 backend', async () => {
    const result = await executeToolWithPermission('code_interpreter', { code: 'process.env.SHOULD_NOT_EXECUTE = "1"' }, approved);
    expect(result.ok).toBe(false);
    expect(result.artifact).toBeUndefined();
    expect(result.message).toBe('AGENT_CODE_BACKEND_NOT_CONFIGURED');
    expect(process.env.SHOULD_NOT_EXECUTE).toBeUndefined();
  });

  it('rejects natural-language prose passed off as code', async () => {
    const result = await executeToolWithPermission('code_interpreter', { code: '売上データを集計するコードを実行してください' }, approved);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('AGENT_CODE_PARAMS_INVALID');
  });

  it('dispatches coding work to the V14 pipeline when a delegation port is configured', async () => {
    const dispatched: unknown[] = [];
    const result = await executeToolWithPermission('code_interpreter', {
      mode: 'generate',
      instruction: 'CSVを集計するコードを作成してください',
      language: 'python',
    }, approved, {
      codeDelegation: {
        dispatch: async (request) => {
          dispatched.push(request);
          return { state: 'dispatched', jobId: 'job-test-1', targetKey: 'origin:self' };
        },
      },
    });
    expect(result.ok).toBe(true);
    expect(dispatched).toHaveLength(1);
    const artifact = JSON.parse(result.artifact ?? '{}') as { kind?: string; jobId?: string; completionCertified?: boolean };
    expect(artifact.kind).toBe('coding-job');
    expect(artifact.jobId).toBe('job-test-1');
    // Dispatching is not completion: the artifact must not certify the code.
    expect(artifact.completionCertified).toBe(false);
  });

  it('generates a real verified document instead of echoing the request', async () => {
    const request = '商品A: 1200円×3個。商品B: 800円×2個。売上合計と改善提案を含む完成レポートを作成してください。';
    const result = await executeToolWithPermission('document_generator', {
      title: '売上レポート',
      format: 'markdown',
      brief: request,
      outline: ['進捗サマリー', '主な実績'],
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { kind?: string; verified?: boolean; sha256?: string; filename?: string; content?: string };
    expect(artifact.kind).toBe('document');
    expect(artifact.verified).toBe(true);
    expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.filename).toContain('売上レポート');
    expect(artifact.content).toContain('# 売上レポート');
    expect(artifact.content).not.toBe(request);
  });

  it('declares markdown bytes/sha256 over the carried content, not the wrapped file', async () => {
    const result = await executeToolWithPermission('document_generator', {
      title: 'M&A 整合性監査',
      format: 'markdown',
      content: '## 所見 1\n\n買手2の対価は 146,660,323.00 元と 146,660,332.00 元で一致しない。',
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as {
      format?: string; bytes?: number; sha256?: string; verified?: boolean; content?: string;
    };
    expect(artifact.format).toBe('markdown');
    expect(artifact.verified).toBe(true);
    // The envelope's declared bytes/hash reproduce the delivered
    // content exactly — the same rule the JSON path pins (the K8s
    // deliverable's 225-byte mismatch came from measuring the
    // title-wrapped file instead of the carried body).
    expect(artifact.bytes).toBe(Buffer.byteLength(artifact.content ?? '', 'utf8'));
    const { createHash } = await import('node:crypto');
    expect(artifact.sha256).toBe(createHash('sha256').update(artifact.content ?? '', 'utf8').digest('hex'));
    // The carried content stays the pre-wrap body the display uses:
    // no generated title heading is mixed in.
    expect(artifact.content?.startsWith('## 所見 1')).toBe(true);
  });

  it('carries the csv file text as content with declarations over that text', async () => {
    const result = await executeToolWithPermission('document_generator', {
      title: 'イベント一覧',
      format: 'csv',
      content: 'Event_ID,Loss_Amount_CNY\nOR001,1200000\nOR002,3400000',
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as {
      format?: string; bytes?: number; sha256?: string; verified?: boolean; content?: string;
    };
    expect(artifact.format).toBe('csv');
    expect(artifact.verified).toBe(true);
    expect(typeof artifact.content).toBe('string');
    expect(artifact.content).toContain('OR001,1200000');
    expect(artifact.bytes).toBe(Buffer.byteLength(artifact.content ?? '', 'utf8'));
    const { createHash } = await import('node:crypto');
    expect(artifact.sha256).toBe(createHash('sha256').update(artifact.content ?? '', 'utf8').digest('hex'));
  });

  it('carries binary formats as contentBase64 with declarations over the decoded bytes', async () => {
    const result = await executeToolWithPermission('document_generator', {
      title: '資本計算',
      format: 'xlsx',
      content: 'Event_ID,Loss_Amount_CNY\nOR001,1200000\nOR002,3400000',
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as {
      format?: string; bytes?: number; sha256?: string; verified?: boolean; content?: string; contentBase64?: string;
    };
    expect(artifact.format).toBe('xlsx');
    expect(artifact.verified).toBe(true);
    // The entity rides as base64, never as text (artifact retrieval
    // R-2): decoding it reproduces exactly the byte count and digest
    // the envelope declares — the generated file itself.
    expect(artifact.content).toBeUndefined();
    expect(typeof artifact.contentBase64).toBe('string');
    const decoded = Buffer.from(artifact.contentBase64 ?? '', 'base64');
    expect(decoded.length).toBe(artifact.bytes);
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(decoded).digest('hex')).toBe(artifact.sha256);
    // The decoded bytes are the generated workbook package.
    expect(decoded.readUInt32LE(0)).toBe(0x04034b50);
    expect(decoded.includes(Buffer.from('xl/workbook.xml'))).toBe(true);
  });

  it('fails closed for a document request without any usable input', async () => {
    const result = await executeToolWithPermission('document_generator', {}, approved);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('AGENT_DOCUMENT_PARAMS_INVALID');
  });

  it('keeps repository tools pinned to the server-owned repository root', async () => {
    const tree = await executeToolWithPermission('repository_explorer', { root: '/tmp' }, approved);
    expect(tree.ok).toBe(true);
    expect(tree.tool).toBe('repository_explorer');
    const packageFile = await executeToolWithPermission('file_reader', { root: '/tmp', path: 'package.json' }, approved);
    expect(packageFile.ok).toBe(true);
    expect(packageFile.artifact).toContain('"scripts"');
    await expect(executeToolWithPermission('file_reader', { root: '/tmp', path: '.env' }, approved)).rejects.toThrow('PROTECTED_PATH');
  });
});

describe('document_generator structured JSON (artifact format)', () => {
  const approved = { approved: true, costInUSD: 0, safetyPolicyPassed: true };
  const KEYS = ['incident_metadata', 'root_causes', 'affected_resources', 'remediation_plan', 'summary'];
  const bundle = JSON.stringify({
    kind: 'data-analysis',
    content: '- 所見1\n- 所見2',
    outputKind: 'findings',
    findings: [
      { claim: 'Pods were OOMKilled at the 256Mi limit', evidence: 'Container payment-api was OOMKilled (exit code 137), memory usage reached limit 256Mi', file: 'cluster_state.txt', location: 'events', type: 'OOMKilled', severity: 'critical' },
      { claim: 'Liveness probes failed with HTTP 500', evidence: 'Liveness probe failed: HTTP probe failed with statuscode: 500', file: 'cluster_state.txt', location: 'events', type: 'liveness_probe_too_aggressive', severity: 'high' },
    ],
    resources: [{ kind: 'Deployment', name: 'payment-api', namespace: 'prod' }],
    remediations: [{ action: 'Raise the container memory limit', priority: 'high' }],
    coverage: { totalChunks: 4, processedChunks: 4 },
    chunkRange: { offset: 0, count: 4 },
  });

  it('assembles the specified JSON file with all required keys from the analyzer bundle', async () => {
    const result = await executeToolWithPermission('document_generator', {
      format: 'json',
      outputFilename: 'root_cause_analysis.json',
      jsonTopLevelKeys: KEYS,
      content: bundle,
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as {
      kind?: string; format?: string; filename?: string; mimeType?: string;
      bytes?: number; sha256?: string; verified?: boolean; verification?: string[]; content?: string;
    };
    expect(artifact.kind).toBe('document');
    expect(artifact.format).toBe('json');
    expect(artifact.filename).toBe('root_cause_analysis.json');
    expect(artifact.mimeType).toBe('application/json; charset=utf-8');
    expect(artifact.verified).toBe(true);
    expect(artifact.verification).toContain('json-valid');
    expect(artifact.verification).toContain('json-keys');
    // The envelope's declared bytes/hash reproduce the delivered
    // content exactly (the K8s deliverable's 225-byte mismatch).
    expect(artifact.bytes).toBe(Buffer.byteLength(artifact.content ?? '', 'utf8'));
    const { createHash } = await import('node:crypto');
    expect(artifact.sha256).toBe(createHash('sha256').update(artifact.content ?? '', 'utf8').digest('hex'));
    const report = JSON.parse(artifact.content ?? '{}') as Record<string, unknown>;
    expect(Object.keys(report)).toEqual(KEYS);
    const rootCauses = report.root_causes as Array<Record<string, unknown>>;
    expect(rootCauses).toHaveLength(2);
    expect(rootCauses[0]).toEqual({
      type: 'OOMKilled',
      severity: 'critical',
      description: 'Pods were OOMKilled at the 256Mi limit',
      evidence: ['Container payment-api was OOMKilled (exit code 137), memory usage reached limit 256Mi'],
    });
    expect(rootCauses[1].type).toBe('liveness_probe_too_aggressive');
    expect(report.affected_resources).toEqual([{ kind: 'Deployment', name: 'payment-api', namespace: 'prod' }]);
    expect(report.remediation_plan).toEqual([{ action: 'Raise the container memory limit', priority: 'high' }]);
    expect(typeof report.summary).toBe('string');
    expect((report.summary as string).length).toBeGreaterThan(0);
    expect(report.incident_metadata).toEqual({ safe_to_rollback: false });
  });

  it('defaults missing type and severity instead of inventing them', async () => {
    const plainBundle = JSON.stringify({
      kind: 'data-analysis',
      content: '- 所見',
      outputKind: 'findings',
      findings: [{ claim: '所見', evidence: '', file: 'a.txt', location: '' }],
      coverage: { totalChunks: 1, processedChunks: 1 },
    });
    const result = await executeToolWithPermission('document_generator', {
      format: 'json',
      outputFilename: 'report.json',
      jsonTopLevelKeys: ['root_causes', 'summary'],
      content: plainBundle,
    }, approved);
    expect(result.ok).toBe(true);
    const report = JSON.parse((JSON.parse(result.artifact ?? '{}') as { content?: string }).content ?? '{}') as {
      root_causes: Array<{ type: string; severity: string; evidence: string[] }>;
    };
    expect(report.root_causes[0]).toEqual({
      type: 'finding',
      severity: 'medium',
      description: '所見',
      evidence: [],
    });
  });

  it('fails closed when the bundle has no findings to fill root_causes', async () => {
    const emptyBundle = JSON.stringify({
      kind: 'data-analysis', content: '', outputKind: 'findings', findings: [],
      coverage: { totalChunks: 1, processedChunks: 1 },
    });
    const result = await executeToolWithPermission('document_generator', {
      format: 'json',
      outputFilename: 'report.json',
      jsonTopLevelKeys: KEYS,
      content: emptyBundle,
    }, approved);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('AGENT_DOCUMENT_JSON_INVALID');
  });

  it('fails closed when the required keys cannot be resolved', async () => {
    const result = await executeToolWithPermission('document_generator', {
      format: 'json',
      outputFilename: 'report.json',
      jsonTopLevelKeys: [],
      content: bundle,
    }, approved);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('AGENT_DOCUMENT_JSON_KEYS_UNRESOLVED');
  });

  it('fails closed for rendered text instead of a bundle, and for an unsafe file name', async () => {
    const rendered = await executeToolWithPermission('document_generator', {
      format: 'json',
      outputFilename: 'report.json',
      jsonTopLevelKeys: KEYS,
      content: '- 所見1（根拠: 引用）',
    }, approved);
    expect(rendered.ok).toBe(false);
    expect(rendered.message).toBe('AGENT_DOCUMENT_JSON_INVALID');
    const traversal = await executeToolWithPermission('document_generator', {
      format: 'json',
      outputFilename: '../report.json',
      jsonTopLevelKeys: KEYS,
      content: bundle,
    }, approved);
    expect(traversal.ok).toBe(false);
    expect(traversal.message).toBe('AGENT_DOCUMENT_PARAMS_INVALID');
  });

  it('uses the specified file name for a markdown document, and refuses a mismatched one', async () => {
    const result = await executeToolWithPermission('document_generator', {
      title: '監査報告',
      format: 'markdown',
      brief: '監査の要旨',
      outline: ['所見'],
      outputFilename: 'audit_report.md',
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { filename?: string };
    expect(artifact.filename).toBe('audit_report.md');
    const mismatched = await executeToolWithPermission('document_generator', {
      title: '監査報告',
      format: 'markdown',
      brief: '監査の要旨',
      outputFilename: 'audit_report.json',
    }, approved);
    expect(mismatched.ok).toBe(false);
    expect(mismatched.message).toBe('AGENT_DOCUMENT_PARAMS_INVALID');
  });
});

describe('document_generator multi-file roles (対策6)', () => {
  const approved = { approved: true, costInUSD: 0, safetyPolicyPassed: true };
  const bundle = JSON.stringify({
    kind: 'data-analysis',
    content: 'Event_ID,Loss_Amount_CNY\nOR001,100',
    outputKind: 'rows',
    rows: [
      { Loss_Amount_CNY: '100', Business_Line: 'BL2', Event_ID: 'OR001', Loss_Event_Category: 'EL1' },
      { Loss_Amount_CNY: '200', Business_Line: 'BL3', Event_ID: 'OR002', Loss_Event_Category: 'EL2' },
    ],
    aggregates: { Loss_Amount_CNY: { sum: 300, count: 2 } },
    biaInputs: {
      alphaText: '0.15',
      grossIncomeByYear: { '2021': 2850000000, '2022': 3120000000, '2023': -456000000 },
    },
    coverage: { totalChunks: 5, processedChunks: 5, keyCount: 2, discardedRows: 0 },
    chunkRange: { offset: 4, count: 1 },
  });
  const COLUMNS = ['Event_ID', 'Loss_Event_Category', 'Business_Line', 'Loss_Amount_CNY'];

  it('renders the rows CSV in the schema column order, whatever order the bundle rows carry', async () => {
    const result = await executeToolWithPermission('document_generator', {
      outputRole: 'rows-csv',
      outputFilename: 'classified_events.csv',
      outputColumns: COLUMNS,
      dataGrounded: true,
      content: bundle,
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { format?: string; filename?: string; mimeType?: string; content?: string; bytes?: number };
    expect(artifact.format).toBe('csv');
    expect(artifact.filename).toBe('classified_events.csv');
    expect(artifact.mimeType).toBe('text/csv; charset=utf-8');
    expect(artifact.content).toBe([
      'Event_ID,Loss_Event_Category,Business_Line,Loss_Amount_CNY',
      'OR001,EL1,BL2,100',
      'OR002,EL2,BL3,200',
    ].join('\n'));
    expect(artifact.bytes).toBe(Buffer.byteLength(artifact.content ?? '', 'utf8'));
  });

  it('assembles the capital calculation deterministically from the bundle BIA inputs', async () => {
    const result = await executeToolWithPermission('document_generator', {
      outputRole: 'capital-json',
      outputFilename: 'capital_calculation.json',
      dataGrounded: true,
      content: bundle,
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { format?: string; content?: string };
    expect(artifact.format).toBe('json');
    const report = JSON.parse(artifact.content ?? '{}') as Record<string, unknown>;
    expect(report).toEqual({
      alpha_coefficient: 0.15,
      gross_income_years: { '2021': 2850000000, '2022': 3120000000, '2023': -456000000 },
      positive_gi_sum_cny: 5970000000,
      number_of_years: 3,
      average_annual_gi_cny: 1990000000,
      or_regulatory_capital_cny: 298500000,
    });
  });

  it('fails the capital step closed when the bundle carries no BIA inputs', async () => {
    const bare = JSON.stringify({ kind: 'data-analysis', outputKind: 'rows', rows: [] });
    const result = await executeToolWithPermission('document_generator', {
      outputRole: 'capital-json',
      outputFilename: 'capital_calculation.json',
      dataGrounded: true,
      content: bare,
    }, approved);
    expect(result.ok).toBe(false);
  });

  it('generates the execution log from the plan profile and the bundle trace', async () => {
    const result = await executeToolWithPermission('document_generator', {
      outputRole: 'execution-log',
      outputFilename: 'execution_log.txt',
      outputFileNames: ['classified_events.csv', 'capital_calculation.json', 'execution_log.txt'],
      logFiles: [{ name: 'events.tsv', kind: 'table', rowCount: 2, charCount: 500 }],
      logRequiredColumns: COLUMNS,
      dataGrounded: true,
      content: bundle,
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { format?: string; mimeType?: string; content?: string };
    expect(artifact.format).toBe('txt');
    expect(artifact.mimeType).toBe('text/plain; charset=utf-8');
    expect(artifact.content).toContain('events.tsv');
    expect(artifact.content).toContain('298500000');
    expect(artifact.content).toContain('classified_events.csv');
  });


  it('renders the stage-2 classification basis into the execution log from the bundle records', async () => {
    const withChecks = JSON.stringify({
      kind: 'data-analysis',
      content: 'Event_ID,Loss_Amount_CNY\nOR001,100',
      outputKind: 'rows',
      rows: [
        { Loss_Amount_CNY: '100', Business_Line: 'BL2', Event_ID: 'OR001', Loss_Event_Category: 'EL1' },
      ],
      coverage: { totalChunks: 1, processedChunks: 1, keyCount: 1, discardedRows: 0 },
      chunkRange: { offset: 0, count: 1 },
      businessLineCheck: {
        corrections: [],
        unmappedDepartments: [],
        unmappedEvents: [],
        eventBases: [
          { key: 'OR001', department: '公司金融部', basis: 'line-name', assigned: 'BL1' },
        ],
      },
      eventCategoryCheck: {
        corrections: [{ key: 'OR001', from: 'EL1', to: 'EL2', rule: 'external-fraud' }],
        flagged: [],
        entries: [
          { key: 'OR001', assigned: 'EL2', outcome: 'corrected', rule: 'external-fraud', from: 'EL1', reason: 'External deception.' },
        ],
      },
    });
    const result = await executeToolWithPermission('document_generator', {
      outputRole: 'execution-log',
      outputFilename: 'execution_log.txt',
      outputFileNames: ['classified_events.csv', 'execution_log.txt'],
      logFiles: [{ name: 'events.tsv', kind: 'table', rowCount: 1, charCount: 500 }],
      logRequiredColumns: COLUMNS,
      dataGrounded: true,
      content: withChecks,
    }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { content?: string };
    expect(artifact.content).toContain('Business-line basis: 0 assignment(s) rest on the mapping table');
    expect(artifact.content).toContain('1 on a line-name interpretation');
    expect(artifact.content).toContain('(1 checked event(s) in total)');
    expect(artifact.content).toContain('Event-category check: 1 assignment(s) corrected by the deterministic signal rules (fraud actor / intent / primary cause): OR001 EL1 -> EL2 (external-fraud).');
    expect(artifact.content).toContain('- OR001: BL BL1 — line-name interpretation (公司金融部); EL EL2 — corrected EL1 -> EL2 (external-fraud): External deception.');
  });

  it('rejects an unknown role and a file name whose extension mismatches the role', async () => {
    const unknown = await executeToolWithPermission('document_generator', {
      outputRole: 'spreadsheet',
      outputFilename: 'classified_events.csv',
      dataGrounded: true,
      content: bundle,
    }, approved);
    expect(unknown.ok).toBe(false);
    expect(unknown.message).toBe('AGENT_DOCUMENT_PARAMS_INVALID');
    const mismatched = await executeToolWithPermission('document_generator', {
      outputRole: 'rows-csv',
      outputFilename: 'classified_events.json',
      dataGrounded: true,
      content: bundle,
    }, approved);
    expect(mismatched.ok).toBe(false);
    expect(mismatched.message).toBe('AGENT_DOCUMENT_PARAMS_INVALID');
  });
});

describe('research source screen and synthesis (audit 2026-12-07)', () => {
  const approved = { approved: true, costInUSD: 0, safetyPolicyPassed: true };
  const source = (title: string, url: string) => ({
    title,
    url,
    excerpt: '抜粋テキスト',
    domain: new URL(url).hostname,
    evidenceLevel: 'snippet',
    sourceAuthority: 'secondary-reference',
    freshness: 'unknown',
  });

  it('screens out a foreign-scope source from a domestic research artifact', async () => {
    composedResearch.mockResolvedValue({
      ok: true,
      sources: [
        source('フランスの年金制度の概要', 'https://wise.com/jp/blog/france-pension'),
        source('老齢年金の受給開始年齢', 'https://www.nenkin.go.jp/service/jukyu/roureinenkin/jukyu-yoken.html'),
      ],
      searchProvider: 'Tavily',
    });
    const result = await executeToolWithPermission('web_search_grounding', { query: '年金制度 支給開始年齢 繰り下げ受給' }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { sources?: Array<{ title?: string }> };
    expect(artifact.sources?.map(s => s.title)).toEqual(['老齢年金の受給開始年齢']);
  });

  it('keeps foreign-scope sources when the query itself names that scope', async () => {
    composedResearch.mockResolvedValue({
      ok: true,
      sources: [source('フランスの年金制度の概要', 'https://wise.com/jp/blog/france-pension')],
      searchProvider: 'Tavily',
    });
    const result = await executeToolWithPermission('web_search_grounding', { query: 'フランスの年金制度を調べて' }, approved);
    expect(result.ok).toBe(true);
    const artifact = JSON.parse(result.artifact ?? '{}') as { sources?: Array<{ title?: string }> };
    expect(artifact.sources).toHaveLength(1);
  });

  it('fails closed when every returned source is out of scope', async () => {
    composedResearch.mockResolvedValue({
      ok: true,
      sources: [source('フランスの年金制度の概要', 'https://wise.com/jp/blog/france-pension')],
      searchProvider: 'Tavily',
    });
    const result = await executeToolWithPermission('web_search_grounding', { query: '年金制度 支給開始年齢' }, approved);
    expect(result).toMatchObject({ ok: false, message: 'Grounded research failed closed (NO_IN_SCOPE_SOURCES).' });
  });

  const sourcesArtifact = JSON.stringify({
    provider: 'Tavily',
    sources: [{
      title: '老齢年金の受給開始年齢',
      url: 'https://www.nenkin.go.jp/example',
      excerpt: '受給開始は原則65歳で、75歳まで繰り下げできる。',
      domain: 'www.nenkin.go.jp',
      evidenceLevel: 'snippet',
      sourceAuthority: 'primary',
      freshness: 'unknown',
    }],
  });

  it('composes the synthesis document from the research sources through the model executor', async () => {
    const modelCall = vi.fn(async (_input: { instruction: string; userText: string; goal: string }) => ({ ok: true as const, text: '## 結論\n受給開始は原則65歳です[1]。\n\n## 出典\n- 老齢年金の受給開始年齢 (https://www.nenkin.go.jp/example)' }));
    const result = await executeToolWithPermission('document_generator', {
      title: '年金制度の要点整理',
      brief: '年金制度について調べて、支給開始年齢と繰り下げ受給の要点を整理してください',
      synthesisSource: 'research',
      content: sourcesArtifact,
    }, approved, { modelCall });
    expect(result.ok).toBe(true);
    expect(modelCall).toHaveBeenCalledTimes(1);
    const call = modelCall.mock.calls[0]?.[0] as { userText: string; goal: string };
    expect(call.userText).toContain('老齢年金の受給開始年齢');
    expect(call.goal).toContain('年金制度');
    const artifact = JSON.parse(result.artifact ?? '{}') as { kind?: string; content?: string; verified?: boolean };
    expect(artifact.kind).toBe('document');
    expect(artifact.verified).toBe(true);
    expect(artifact.content).toContain('受給開始は原則65歳です');
  });

  it('fails the synthesis step closed when the model call fails', async () => {
    const modelCall = vi.fn(async () => ({ ok: false as const, code: 'PROVIDER_UNAVAILABLE' }));
    const result = await executeToolWithPermission('document_generator', {
      title: '年金制度の要点整理',
      brief: '年金制度について調べて要点を整理してください',
      synthesisSource: 'research',
      content: sourcesArtifact,
    }, approved, { modelCall });
    expect(result).toMatchObject({ ok: false, message: 'AGENT_DOCUMENT_SYNTHESIS_FAILED' });
  });

  it('fails the synthesis step closed when the input is not a sources artifact', async () => {
    const modelCall = vi.fn(async () => ({ ok: true as const, text: '本文' }));
    const result = await executeToolWithPermission('document_generator', {
      title: '年金制度の要点整理',
      brief: '年金制度について調べて要点を整理してください',
      synthesisSource: 'research',
      content: 'not json',
    }, approved, { modelCall });
    expect(result).toMatchObject({ ok: false, message: 'AGENT_DOCUMENT_SYNTHESIS_FAILED' });
    expect(modelCall).not.toHaveBeenCalled();
  });
});

describe('excerpt chrome cleaning and the extractive fallback (external comparison, 2026-12-10)', () => {
  it('drops portal chrome sentences from an excerpt and keeps content sentences', () => {
    const excerpt = '政府統計の総合窓口です。サイトマップとお問い合わせはこちら。文字サイズを変更する。'
      + '人口推計の結果を公表しています。総人口は1億2304万人です。';
    const cleaned = cleanAgentResearchExcerpt(excerpt);
    expect(cleaned).not.toContain('サイトマップ');
    expect(cleaned).not.toContain('文字サイズ');
    expect(cleaned).toContain('人口推計の結果を公表しています');
    expect(cleaned).toContain('総人口は1億2304万人です');
  });

  it('never drops a numeral-bearing sentence, even one carrying a chrome phrase', () => {
    const excerpt = 'ホームページで令和7年10月1日現在の総人口を公表した。';
    expect(cleanAgentResearchExcerpt(excerpt)).toContain('総人口');
  });

  it('keeps ordinary prose untouched', () => {
    const excerpt = '日本の首都は東京である。東京は最大の都市でもある。';
    expect(cleanAgentResearchExcerpt(excerpt)).toBe(excerpt);
  });

  const populationArtifact = JSON.stringify({
    provider: 'tavily',
    sources: [
      {
        title: '政府統計の総合窓口',
        url: 'https://www.e-stat.go.jp/',
        excerpt: '政府統計の総合窓口です。サイトマップとお問い合わせはこちら。統計データを探す。',
      },
      {
        title: '総人口1億2304万人 25年10月時点 - 日本経済新聞',
        url: 'https://www.nikkei.com/article/example',
        excerpt: '総務省統計局が発表した。25年10月1日時点の総人口は1億2304万9524人で、前年同月に比べ51万人減少した。',
      },
    ],
  });

  it('lifts the numeral-bearing, goal-relevant source sentence verbatim as the fallback answer', () => {
    const fallback = extractAgentResearchFallbackResult('日本の人口はどのくらいですか', populationArtifact);
    expect(fallback?.title).toBe('日本の人口はどのくらいですか');
    expect(fallback?.body).toContain('25年10月1日時点の総人口は1億2304万9524人');
    expect(fallback?.body).toContain('[2]');
    expect(fallback?.body).toContain('日本経済新聞');
    expect(fallback?.body).not.toContain('サイトマップ');
  });

  it('prefers the basis-date exact-figure sentence over a merged headline (population re-audit)', () => {
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [{
        title: '日本の人口1億2304万人、5年間で309万人減 2025年国勢調査速報値 - 日本経済新聞',
        url: 'https://www.nikkei.com/article/example',
        excerpt: '日本の人口1億2304万人、5年間で309万人減 2025年国勢調査速報値 総務省は29日、2025年国勢調査の人口速報値を公表した。25年10月1日時点の外国人を含む日本の総人口は1億2304万9524人で、20年の前回調査から309万6575人減った。',
      }],
    });
    const fallback = extractAgentResearchFallbackResult('日本の人口を調べて、出典付きで答えてください', artifact);
    expect(fallback?.body).toContain('25年10月1日時点');
    expect(fallback?.body).toContain('1億2304万9524人');
  });

  it('does not lift a partial-population headline over the total figure', () => {
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        {
          title: '日本人の人口1億2000万人割れ、1984年以来42年ぶり 人口動態調査 - 日本経済新聞',
          url: 'https://www.nikkei.com/article/example',
          excerpt: '日本人の人口1億2000万人割れ、1984年以来42年ぶり 人口動態調査 多様な観点からニュースを考える 総務省は29日、住民基本台帳に基づく1月1日時点の人口動態調査を発表した。',
        },
        {
          title: '日本の人口 5年間で約310万人減（FNNプライムオンライン）',
          url: 'https://example.com/fnn',
          excerpt: '去年行われた国勢調査の速報によりますと、10月1日時点での日本の人口は1億2304万9524人でした。',
        },
      ],
    });
    const fallback = extractAgentResearchFallbackResult('日本の人口を調べて、出典付きで答えてください', artifact);
    expect(fallback?.body).toContain('1億2304万9524人');
  });

  it('does not lift a non-Japanese sentence for a Japanese goal', () => {
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        {
          title: '日本人口 - 維基百科',
          url: 'https://zh.wikipedia.org/wiki/example',
          excerpt: '日本是世界人口第十一大國,在已開發國家中排名第二,僅次於美國。',
        },
        {
          title: '日本の人口 5年間で約310万人減（FNNプライムオンライン）',
          url: 'https://example.com/fnn',
          excerpt: '去年行われた国勢調査の速報によりますと、10月1日時点での日本の人口は1億2304万9524人でした。',
        },
      ],
    });
    const fallback = extractAgentResearchFallbackResult('日本の人口を調べて、出典付きで答えてください', artifact);
    expect(fallback?.body).toContain('1億2304万9524人');
  });

  it('does not lift a stale-year sentence for a current-value goal', () => {
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        {
          title: '人口',
          url: 'https://ja.wikipedia.org/wiki/example',
          excerpt: 'なお、日本の総務省の2007年の年次推計では、総人口127,771千人に対し、老年人口27,464千人で21.5%であった。',
        },
        {
          title: '日本の人口 5年間で約310万人減（FNNプライムオンライン）',
          url: 'https://example.com/fnn',
          excerpt: '去年行われた国勢調査の速報によりますと、10月1日時点での日本の人口は1億2304万9524人でした。',
        },
      ],
    });
    const fallback = extractAgentResearchFallbackResult('日本の人口を調べて、出典付きで答えてください', artifact);
    expect(fallback?.body).toContain('1億2304万9524人');
    expect(fallback?.body).not.toContain('2007年');
  });

  it('returns undefined over irrelevant sources instead of lifting a wrong-subject sentence', () => {
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [{
        title: '世界人口',
        url: 'https://ja.wikipedia.org/wiki/example',
        excerpt: '人口が1億人を超えている国は全部で16か国ある(2025年年央推計値)。国際連合の推計では2022年に80億人に達した。',
      }],
    });
    expect(extractAgentResearchFallbackResult('日本の人口を調べて、出典付きで答えてください', artifact)).toBeUndefined();
  });

  it('returns undefined when no source sentence carries a numeral', () => {
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{ title: '首都', url: 'https://ja.wikipedia.org/wiki/x', excerpt: '日本の首都は東京である。' }],
    });
    expect(extractAgentResearchFallbackResult('日本の首都を調べてください', artifact)).toBeUndefined();
  });

  it('returns undefined when the numeral sentences are irrelevant to the goal', () => {
    const artifact = JSON.stringify({
      provider: 'tavily',
      sources: [{ title: '天気', url: 'https://example.com/w', excerpt: '明日の降水確率は30パーセントです。気温は25度まで上がります。' }],
    });
    expect(extractAgentResearchFallbackResult('日本の人口はどのくらいですか', artifact)).toBeUndefined();
  });
});

describe('run result composition for research-final runs (answer composition, 2026-12-09)', () => {
  const artifact = JSON.stringify({
    provider: 'Tavily',
    sources: [{
      title: '首都 – Wikipedia',
      url: 'https://ja.wikipedia.org/wiki/%E9%A6%96%E9%83%BD',
      excerpt: '日本の首都は東京である。',
      domain: 'ja.wikipedia.org',
      evidenceLevel: 'snippet',
      sourceAuthority: 'secondary-reference',
      freshness: 'unknown',
    }],
  });

  it('composes a conclusion-first body from the sources and titles it from the goal', async () => {
    const modelCall = vi.fn(async (_input: { instruction: string; userText: string; goal: string }) => ({
      ok: true as const,
      text: '日本の首都は東京です[1]。\n\n- 首都は東京と定められています[1]。\n\n出典\n- 首都 – Wikipedia (https://ja.wikipedia.org/wiki/%E9%A6%96%E9%83%BD)',
    }));
    const composed = await composeAgentResearchRunResult('日本の首都を調べてください', artifact, { modelCall });
    expect(modelCall).toHaveBeenCalledTimes(1);
    expect(composed?.title).toBe('日本の首都を調べてください');
    expect(composed?.body.startsWith('日本の首都は東京です')).toBe(true);
    const call = modelCall.mock.calls[0]?.[0] as { instruction: string; userText: string };
    // The composition rules travel with the call: conclusion first,
    // summarized grounds with source numbers, no verbatim excerpts.
    expect(call.instruction).toContain('結論');
    expect(call.instruction).toContain('そのまま貼り付けない');
    expect(call.userText).toContain('日本の首都は東京である');
  });

  it('returns undefined when the model call fails, so the caller completes evidence-only', async () => {
    const modelCall = vi.fn(async () => ({ ok: false as const, code: 'PROVIDER_UNAVAILABLE' }));
    await expect(composeAgentResearchRunResult('日本の首都を調べてください', artifact, { modelCall })).resolves.toBeUndefined();
  });

  it('returns undefined for empty or secret-bearing model output', async () => {
    const empty = vi.fn(async () => ({ ok: true as const, text: '   ' }));
    await expect(composeAgentResearchRunResult('日本の首都を調べてください', artifact, { modelCall: empty })).resolves.toBeUndefined();
    const secret = vi.fn(async () => ({ ok: true as const, text: 'api_key = "' + 'x7'.repeat(18) + '"' }));
    await expect(composeAgentResearchRunResult('日本の首都を調べてください', artifact, { modelCall: secret })).resolves.toBeUndefined();
  });

  it('returns undefined without a model call for an unparseable or source-less artifact', async () => {
    const modelCall = vi.fn(async () => ({ ok: true as const, text: 'x' }));
    await expect(composeAgentResearchRunResult('日本の首都を調べてください', 'not-json{{{', { modelCall })).resolves.toBeUndefined();
    await expect(composeAgentResearchRunResult('日本の首都を調べてください', JSON.stringify({ provider: 'Tavily', sources: [] }), { modelCall })).resolves.toBeUndefined();
    expect(modelCall).not.toHaveBeenCalled();
  });
});

describe('numeric gate on composed answers (Claim ledger, 2026-12-11)', () => {
  const noEscalation = vi.fn(async () => ({ ok: false, sources: [] }));
  // The lake artifact as reproduced from production (2026-12-10):
  // the Biwa excerpt states no numeric area at all.
  const lakeArtifact = JSON.stringify({
    provider: 'wikipedia',
    sources: [
      { title: '桧原湖', url: 'https://ja.wikipedia.org/wiki/桧原湖', excerpt: 'この崩壊で生まれた湖沼では同湖が最大であり日本で最も大きい火山性の堰止湖でもある。' },
      { title: '氷底湖', url: 'https://ja.wikipedia.org/wiki/氷底湖', excerpt: '2010年の時点で分かっている氷底湖の内、一番大きいのは南極大陸にあるボストーク湖である。' },
      { title: '琵琶湖', url: 'https://ja.wikipedia.org/wiki/琵琶湖', excerpt: '琵琶湖(びわこ)は、滋賀県にある日本最大の面積と貯水量を持つ湖。一級水系「淀川水系」に属する一級河川である。' },
      { title: 'サロマ湖', url: 'https://ja.wikipedia.org/wiki/サロマ湖', excerpt: 'サロマ湖は日本最大の汽水湖。面積は約152平方キロメートルで、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。' },
    ],
  });

  it('stops the fabricated lake area and keeps the grounded conclusion', async () => {
    const modelCall = vi.fn(async () => ({
      ok: true as const,
      text: '日本で一番大きい湖は琵琶湖です[3]。\n\n- 滋賀県にあり、日本最大の面積と貯水量を持つ湖です[3]。\n- 面積は約4,898 km²です[3]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    }));
    const composed = await composeAgentResearchRunResult('日本で一番大きい湖はどこですか', lakeArtifact, { modelCall, researchExecutor: noEscalation });
    expect(composed?.abstained).toBeUndefined();
    expect(composed?.body).not.toContain('4,898');
    expect(composed?.body).toContain('日本で一番大きい湖は琵琶湖です');
    expect(composed?.body).toContain('表示していません');
    expect(composed?.numericGate).toMatchObject({ outcome: 'partial', unsupported: 1, droppedSentences: 1 });
  });

  it('replaces a conclusion figure the excerpts do not carry (population shape)', async () => {
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{
        title: '人口',
        url: 'https://ja.wikipedia.org/wiki/人口',
        excerpt: '日本の人口として最も一般的に用いられているのは、国勢調査によるものである。国勢調査では外国人も含めた人口が把握されている。',
      }],
    });
    const modelCall = vi.fn(async () => ({
      ok: true as const,
      text: '日本の人口は約1億2,304万人です（2025年国勢調査速報）[1]。\n\n- 国勢調査では外国人も含めた人口が把握されています[1]。\n\n出典\n- 人口 (https://ja.wikipedia.org/wiki/人口)',
    }));
    const composed = await composeAgentResearchRunResult('日本の人口はどのくらいですか', artifact, { modelCall, researchExecutor: noEscalation });
    expect(composed?.body).not.toContain('1億2,304万');
    expect(composed?.body).toContain('（出典で確認できませんでした）');
    expect(composed?.numericGate).toMatchObject({ outcome: 'partial', replacedInConclusion: 1 });
  });

  it('passes grounded figures untouched (Fuji shape)', async () => {
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{
        title: '富士山',
        url: 'https://ja.wikipedia.org/wiki/富士山',
        excerpt: '富士山は、日本の活火山である。標高は3775.56 m、山体の最高地点は3776.12 mで、日本最高峰の独立峰である。',
      }],
    });
    const text = '富士山の標高は3775.56 mで、山体の最高地点は3776.12 mです[1]。\n\n- 日本最高峰の独立峰です[1]。\n\n出典\n- 富士山 (https://ja.wikipedia.org/wiki/富士山)';
    const modelCall = vi.fn(async () => ({ ok: true as const, text }));
    const composed = await composeAgentResearchRunResult('富士山の高さを調べて', artifact, { modelCall, researchExecutor: noEscalation });
    expect(composed?.body).toBe(text);
    expect(composed?.numericGate).toMatchObject({ outcome: 'pass', supported: 2, unsupported: 0 });
  });

  it('abstains when unsupported numerals are the majority, still reporting the gate', async () => {
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{
        title: '東京スカイツリー',
        url: 'https://ja.wikipedia.org/wiki/東京スカイツリー',
        excerpt: '東京都墨田区押上にある電波塔。2012年2月29日に完成し、同年5月22日に電波塔・観光施設として開業した。',
      }],
    });
    const modelCall = vi.fn(async () => ({
      ok: true as const,
      text: '高さは634 mで、2012年に開業しました[1]。\n\n- 展望台は350 mと450 mの2か所にあります[1]。\n\n出典\n- 東京スカイツリー (https://ja.wikipedia.org/wiki/東京スカイツリー)',
    }));
    const composed = await composeAgentResearchRunResult('東京スカイツリーの高さと開業年を調べてください', artifact, { modelCall, researchExecutor: noEscalation });
    expect(composed?.abstained).toBe(true);
    expect(composed?.body).toBe('');
    expect(composed?.numericGate).toMatchObject({ outcome: 'abstain', unsupported: 3 });
  });

  it('fallback no longer lifts a year-only wrong-subject sentence (lake shape)', () => {
    // The subglacial-lake sentence shares the goal's bigrams and
    // carries a year, but no fact numeral: it must not become the
    // minimal answer. The value-bearing Saroma sentence (which
    // states Biwa ranks above it) is the extractive fallback now.
    const fallback = extractAgentResearchFallbackResult('日本で一番大きい湖はどこですか', lakeArtifact);
    expect(fallback?.body).not.toContain('ボストーク');
    expect(fallback?.body).toContain('琵琶湖、霞ヶ浦に次いで日本で3番目に大きい');
  });

  it('fallback still lifts a date sentence when the goal asks for a date', () => {
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{
        title: '東京スカイツリー',
        url: 'https://ja.wikipedia.org/wiki/東京スカイツリー',
        excerpt: '東京スカイツリーは東京都墨田区押上にある電波塔である。東京スカイツリーは2012年5月22日に開業した。',
      }],
    });
    const fallback = extractAgentResearchFallbackResult('東京スカイツリーはいつ開業しましたか', artifact);
    expect(fallback?.body).toContain('2012年5月22日に開業した');
  });
});

describe('claim verification and search escalation (P0+P1, 2026-12-11)', () => {
  const populationArtifact = JSON.stringify({
    provider: 'wikipedia',
    sources: [{
      title: '人口',
      url: 'https://ja.wikipedia.org/wiki/人口',
      excerpt: '日本の人口として最も一般的に用いられているのは、国勢調査によるものである。国勢調査では外国人も含めた人口が把握されている。',
    }],
  });
  const statSource = {
    title: '人口推計',
    url: 'https://www.stat.go.jp/data/jinsui/',
    excerpt: '総務省統計局の人口推計によると、2026年11月1日現在の総人口は1億2,243万人である。',
    evidenceLevel: 'page-verified' as const,
    retrievedAt: '2026-12-11T00:00:00.000Z',
    freshness: 'recent' as const,
  };

  it('escalates the search instead of abstaining on a retrievable figure (population)', async () => {
    // First composition states a remembered figure the excerpts do
    // not carry. Escalation must fetch the primary source and the
    // recomposition must state the sourced figure — abstention
    // here was the functional failure the audit named.
    let calls = 0;
    const modelCall = vi.fn(async () => {
      calls += 1;
      return {
        ok: true as const,
        text: calls === 1
          ? '日本の人口は約1億2,304万人です[1]。\n\n出典\n- 人口 (https://ja.wikipedia.org/wiki/人口)'
          : '日本の人口は約1億2,243万人です（2026年11月1日現在）[2]。\n\n出典\n- 人口推計 (https://www.stat.go.jp/data/jinsui/)',
      };
    });
    const researchExecutor = vi.fn(async (_query: string) => ({ ok: true, sources: [statSource] }));
    const composed = await composeAgentResearchRunResult(
      '日本の人口はどのくらいですか',
      populationArtifact,
      { modelCall, researchExecutor },
    );
    expect(researchExecutor).toHaveBeenCalledTimes(1);
    expect(researchExecutor.mock.calls[0]?.[0]).toContain('人口');
    expect(composed?.abstained).toBeUndefined();
    expect(composed?.body).toContain('1億2,243万');
    expect(composed?.body).not.toContain('確認できませんでした');
    expect(composed?.numericGate).toMatchObject({
      outcome: 'pass', escalationStages: 2, modelCalls: 2,
    });
    // Escalated sources ride along so citation numbers resolve.
    expect(composed?.sources?.some((source) => source.url.includes('stat.go.jp'))).toBe(true);
  });

  it('stops after three search stages and disposes honestly when nothing is found', async () => {
    const modelCall = vi.fn(async () => ({
      ok: true as const,
      text: '日本の人口は約1億2,304万人です[1]。\n\n出典\n- 人口 (https://ja.wikipedia.org/wiki/人口)',
    }));
    const researchExecutor = vi.fn(async (_query: string) => ({ ok: false, sources: [] }));
    const composed = await composeAgentResearchRunResult(
      '日本の人口はどのくらいですか',
      populationArtifact,
      { modelCall, researchExecutor },
    );
    expect(researchExecutor).toHaveBeenCalledTimes(2);
    expect(composed?.body).not.toContain('1億2,304万');
    expect(composed?.body).toContain('（出典で確認できませんでした）');
    // Correction recomposition (2026-12-13) spends the second
    // model call even when escalation found nothing.
    expect(composed?.numericGate).toMatchObject({ escalationStages: 3, modelCalls: 2 });
  });

  it('keeps the original body without recomposition when escalation supports it (budget 1)', async () => {
    const modelCall = vi.fn(async () => ({
      ok: true as const,
      text: '日本の人口は約1億2,243万人です（2026年11月1日現在）[1]。\n\n出典\n- 人口 (https://ja.wikipedia.org/wiki/人口)',
    }));
    const researchExecutor = vi.fn(async (_query: string) => ({ ok: true, sources: [statSource] }));
    const composed = await composeAgentResearchRunResult(
      '日本の人口はどのくらいですか',
      populationArtifact,
      { modelCall, researchExecutor, compositionModelCallBudget: 1 },
    );
    expect(modelCall).toHaveBeenCalledTimes(1);
    expect(composed?.body).toContain('1億2,243万');
    expect(composed?.numericGate).toMatchObject({ outcome: 'pass', modelCalls: 1, escalationStages: 2 });
  });

  it('drops a misattributed claim without escalating (contradicted is not a search failure)', async () => {
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [
        { title: '琵琶湖', url: 'https://ja.wikipedia.org/wiki/琵琶湖', excerpt: '琵琶湖は、滋賀県にある日本最大の面積と貯水量を持つ湖。面積は669.26km²である。' },
        { title: '霞ヶ浦', url: 'https://ja.wikipedia.org/wiki/霞ヶ浦', excerpt: '霞ヶ浦の面積は168.20km²である。流域面積は1,040.0km²である。' },
      ],
    });
    const modelCall = vi.fn(async () => ({
      ok: true as const,
      text: '日本で一番大きい湖は琵琶湖です[1]。\n\n- 球磨川湖の面積は1,040.0km²です[2]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
    }));
    const researchExecutor = vi.fn(async (_query: string) => ({ ok: false, sources: [] }));
    const composed = await composeAgentResearchRunResult(
      '日本で一番大きい湖はどこですか',
      artifact,
      { modelCall, researchExecutor },
    );
    expect(researchExecutor).not.toHaveBeenCalled();
    expect(composed?.body).not.toContain('球磨川湖');
    expect(composed?.body).toContain('日本で一番大きい湖は琵琶湖です');
    expect(composed?.numericGate).toMatchObject({ outcome: 'partial', contradicted: 1, escalationStages: 1 });
  });
});

describe('irrelevant-evidence escalation (AUD-02/03, re-audit 2026-12-11)', () => {
  it('reformulates and re-searches when the artifact is one irrelevant source (lake ranking)', async () => {
    // Production shape: the ranking-form query classified
    // no_search and the stable fallback returned a single
    // irrelevant source; composition abstained with no claim to
    // target and escalation never fired.
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{
        title: '日本の市の人口順位',
        url: 'https://ja.wikipedia.org/wiki/日本の市の人口順位',
        excerpt: '日本の市の人口順位は、国勢調査に基づく。',
      }],
    });
    let calls = 0;
    const modelCall = vi.fn(async () => {
      calls += 1;
      return {
        ok: true as const,
        text: calls === 1
          ? '出典からは確認できませんでした[1]。\n\n出典\n- 日本の市の人口順位 (https://ja.wikipedia.org/wiki/日本の市の人口順位)'
          : '日本で一番大きい湖は琵琶湖です[2]。\n\n- 琵琶湖の面積は669.26km²です[2]。\n- サロマ湖は日本で3位の湖です[3]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)\n- サロマ湖 (https://ja.wikipedia.org/wiki/サロマ湖)',
      };
    });
    const researchExecutor = vi.fn(async (_query: string) => ({
      ok: true,
      sources: [
        {
          title: '琵琶湖', url: 'https://ja.wikipedia.org/wiki/琵琶湖',
          excerpt: '琵琶湖は、滋賀県にある日本最大の面積と貯水量を持つ湖。面積は669.26km²である。',
          evidenceLevel: 'page-verified' as const, retrievedAt: '2026-12-11T00:00:00.000Z', freshness: 'unknown' as const,
        },
        {
          title: 'サロマ湖', url: 'https://ja.wikipedia.org/wiki/サロマ湖',
          excerpt: 'サロマ湖は日本最大の汽水湖。面積は151.63km²で、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。',
          evidenceLevel: 'page-verified' as const, retrievedAt: '2026-12-11T00:00:00.000Z', freshness: 'unknown' as const,
        },
      ],
    }));
    const composed = await composeAgentResearchRunResult(
      '日本の大きい湖の順位を教えてください',
      artifact,
      { modelCall, researchExecutor },
    );
    // Stage 2 reformulation, then stage 3 entity query: supported
    // ranks {1,3} leave 2nd place uncovered (2026-12-12).
    expect(researchExecutor).toHaveBeenCalledTimes(2);
    expect(researchExecutor.mock.calls[0]?.[0]).toBe('日本で一番大きい湖はどこですか');
    expect(researchExecutor.mock.calls[1]?.[0]).toBe('霞ヶ浦 面積');
    expect(composed?.abstained).toBeUndefined();
    expect(composed?.body).toContain('一番大きい湖は琵琶湖');
    expect(composed?.body).toContain('669.26');
    expect(composed?.numericGate).toMatchObject({ escalationStages: 3, modelCalls: 2 });
  });

  it('keeps escalating when stage 2 returns irrelevant sources (production lake replay)', async () => {
    // Production 2026-12-12 (5588a2b8): initial source was
    // 日本の市の人口順位, stage 2 added a variety-show article,
    // the loop stopped, recomposition stated the ranking from
    // memory, verification marked 17 claims contradicted, and
    // the gate abstained. The fix: irrelevant merges are
    // filtered, the core-word gap keeps stage 3 running, and
    // rank contradiction is category-scoped.
    const artifact = JSON.stringify({
      provider: 'wikipedia',
      sources: [{
        title: '日本の市の人口順位',
        url: 'https://ja.wikipedia.org/wiki/日本の市の人口順位',
        excerpt: '日本の市の人口順位では、横浜市が1位である。法定人口の多い順に並べている。',
      }],
    });
    let calls = 0;
    const modelCall = vi.fn(async () => {
      calls += 1;
      return {
        ok: true as const,
        text: calls === 1
          ? '出典からは日本の湖の順位を確認できませんでした[1]。\n\n出典\n- 日本の市の人口順位 (https://ja.wikipedia.org/wiki/日本の市の人口順位)'
          : '日本で一番大きい湖は琵琶湖で、面積は669.26km²です[2]。サロマ湖は日本で3番目に大きく、面積は151.63km²です[3]。\n\n出典\n- 琵琶湖 (https://ja.wikipedia.org/wiki/琵琶湖)',
      };
    });
    const lakeSources = [
      {
        title: '琵琶湖', url: 'https://ja.wikipedia.org/wiki/琵琶湖',
        excerpt: '琵琶湖は、滋賀県にある日本最大の面積と貯水量を持つ湖。面積は669.26km²である。',
        evidenceLevel: 'page-verified' as const, retrievedAt: '2026-12-12T00:00:00.000Z', freshness: 'unknown' as const,
      },
      {
        title: 'サロマ湖', url: 'https://ja.wikipedia.org/wiki/サロマ湖',
        excerpt: 'サロマ湖は日本最大の汽水湖。面積は151.63km²で、琵琶湖、霞ヶ浦に次いで日本で3番目に大きい。',
        evidenceLevel: 'page-verified' as const, retrievedAt: '2026-12-12T00:00:00.000Z', freshness: 'unknown' as const,
      },
    ];
    let searches = 0;
    const researchExecutor = vi.fn(async (_query: string) => {
      searches += 1;
      if (searches === 1) {
        return {
          ok: true,
          sources: [{
            title: '爆笑 大日本アカン警察',
            url: 'https://ja.wikipedia.org/wiki/爆笑_大日本アカン警察',
            excerpt: '『爆笑 大日本アカン警察』は、フジテレビ系列で放送されていたバラエティ番組。',
            evidenceLevel: 'page-verified' as const, retrievedAt: '2026-12-12T00:00:00.000Z', freshness: 'unknown' as const,
          }],
        };
      }
      return { ok: true, sources: lakeSources };
    });
    const composed = await composeAgentResearchRunResult(
      '日本の大きい湖の順位を教えてください',
      artifact,
      { modelCall, researchExecutor },
    );
    expect(researchExecutor).toHaveBeenCalledTimes(2);
    expect(composed?.abstained).toBeUndefined();
    expect(composed?.body).toContain('669.26');
    expect(composed?.sources?.some((source) => source.title.includes('アカン警察'))).toBe(false);
    expect(composed?.numericGate).toMatchObject({ escalationStages: 3, modelCalls: 2 });
  });
});

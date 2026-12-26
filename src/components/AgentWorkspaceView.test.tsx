import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { loadCheckpointsFromIndexedDB, saveCheckpointToIndexedDB } = vi.hoisted(() => ({
  loadCheckpointsFromIndexedDB: vi.fn(async () => []),
  saveCheckpointToIndexedDB: vi.fn(async () => undefined),
}));
vi.mock('../agent/indexedDbCheckpointStore', () => ({
  loadCheckpointsFromIndexedDB,
  saveCheckpointToIndexedDB,
}));

// Plan retention (adjudication 2026-11-29): the store's pure
// functions stay real; only its IO (IndexedDB and the URL) is
// mocked, so restore decisions in these tests are the
// production ones.
const planStoreMocks = vi.hoisted(() => ({
  loadAgentPlanFromIndexedDB: vi.fn(async () => null),
  saveAgentPlanToIndexedDB: vi.fn(async (_plan: unknown) => undefined),
  clearAgentPlanFromIndexedDB: vi.fn(async () => undefined),
  readAgentPlanIdFromUrl: vi.fn(() => null),
  writeAgentPlanIdToUrl: vi.fn(() => undefined),
}));
vi.mock('../agent/agentPlanStore', async (importActual) => {
  const actual = await importActual<typeof import('../agent/agentPlanStore')>();
  return {
    ...actual,
    loadAgentPlanFromIndexedDB: planStoreMocks.loadAgentPlanFromIndexedDB,
    saveAgentPlanToIndexedDB: planStoreMocks.saveAgentPlanToIndexedDB,
    clearAgentPlanFromIndexedDB: planStoreMocks.clearAgentPlanFromIndexedDB,
    readAgentPlanIdFromUrl: planStoreMocks.readAgentPlanIdFromUrl,
    writeAgentPlanIdToUrl: planStoreMocks.writeAgentPlanIdToUrl,
  };
});
import { buildStoredAgentPlan, type StoredAgentPlan } from '../agent/agentPlanStore';

import AgentWorkspaceView, { agentPlanFailureMessage, catStateForPhase } from './AgentWorkspaceView';
import { getAgentActivitySnapshot, reportAgentActivity } from '../agent/agentActivityStore';
import { setSessionCredential } from '../security/sessionCredentials';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

afterEach(() => {
  cleanup();
  setSessionCredential('admin', '');
  setSessionCredential('coding', '');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  loadCheckpointsFromIndexedDB.mockClear();
  saveCheckpointToIndexedDB.mockClear();
  planStoreMocks.loadAgentPlanFromIndexedDB.mockReset();
  planStoreMocks.loadAgentPlanFromIndexedDB.mockResolvedValue(null);
  planStoreMocks.saveAgentPlanToIndexedDB.mockClear();
  planStoreMocks.clearAgentPlanFromIndexedDB.mockClear();
  planStoreMocks.readAgentPlanIdFromUrl.mockReset();
  planStoreMocks.readAgentPlanIdFromUrl.mockReturnValue(null);
  planStoreMocks.writeAgentPlanIdToUrl.mockClear();
});

function readyStatus() {
  return {
    ok: true,
    protocolVersion: 3,
    ready: true,
    approvalSigningConfigured: true,
    replayProtectionConfigured: true,
    replayProtection: 'shared-atomic',
    freeOnly: true,
    costUsd: 0,
    paidFallbackEnabled: false,
    secretDelivery: 'server-only',
  };
}

function planResponse(selectedTool = 'document_generator') {
  return {
    ok: true,
    protocolVersion: 3,
    runId: 'run-test-1',
    status: 'awaiting_approval',
    planToken: 'signed-plan-token',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    freeOnly: true,
    costUsd: 0,
    paidFallbackUsed: false,
    selectedTool,
    params: selectedTool === 'code_interpreter' ? { code: 'このTypeScriptコードのバグを分析して' } : selectedTool === 'web_search_grounding' ? { query: '検索テスト' } : selectedTool === 'file_writer' ? { path: 'artifacts/request-draft.md', content: '# たたき台' } : { content: '文書案を作ってください' },
    plan: [
      { id: 'task-1', title: 'Goal analysis' },
      { id: 'task-2', title: 'Task decomposition' },
      { id: 'task-3', title: 'Self-critique' },
      { id: 'task-4', title: 'Execution' },
      { id: 'task-5', title: 'Verification' },
    ],
  };
}

describe('AgentWorkspaceView v3', () => {
  it('creates a signed v3 plan without claiming any tool ran', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ goal: '文書案を作ってください' });
        return json(planResponse(), 201);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));

    await screen.findByText('まだ実行していません · 承認待ち');
    expect(screen.getByText(/まだ作業は始めていません/)).toBeTruthy();
    // The progress log states the fact only; the step list itself is
    // shown once, in the plan section (summary box + step list), and
    // is not enumerated again in the log line.
    expect(screen.getByText('計画を作成しました。まだ作業は始めていません。')).toBeTruthy();
    expect(screen.queryByText(/行う作業:/)).toBeNull();
    expect(screen.getByLabelText('行う作業').textContent).toContain('文書を作る');
    expect((screen.getByLabelText('任せたいこと') as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/agent')).toBe(false);
  });

  it('offers a retry when the status check fails and recovers on the second attempt (batch 6, 案1)', async () => {
    let statusCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') {
        statusCalls += 1;
        if (statusCalls === 1) throw new Error('network unavailable');
        return json(readyStatus());
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    expect(await screen.findByText('エージェントは今は使えません')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'もう一度確認する' }));

    expect(await screen.findByText('エージェントを利用できます')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'もう一度確認する' })).toBeNull();
    expect(statusCalls).toBe(2);
  });

  it('states availability once and shows no empty progress frame (batch 9, D5)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') throw new Error('network unavailable');
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    expect(await screen.findByText('エージェントは今は使えません')).toBeTruthy();
    // 使えないことは一度だけ言う（右側の「利用できません」は出さない）。
    expect(screen.queryByText('利用できません')).toBeNull();
    // 記録が無い間は、進み具合の空の枠も出さない。
    expect(screen.queryByText('進み具合はここに表示されます。')).toBeNull();
    expect(screen.queryByLabelText('実行履歴')).toBeNull();
  });

  it('shows the phase next to the availability when ready (batch 9, D5)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    expect(await screen.findByText('エージェントを利用できます')).toBeTruthy();
    // 使える場合は、段階（新しい依頼を待っています）が右側に出る。
    expect(screen.getByText('新しい依頼を待っています')).toBeTruthy();
  });

  it('shows the guide intro, usage details, and example chips that only fill the input (2026-12-16)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    // 見出し（名前候補）と、承認前に作業を始めない旨の短文が常時出る。
    expect(screen.getByRole('heading', { name: 'まろすけにおまかせ' })).toBeTruthy();
    expect(screen.getByText(/承認するまで作業は始めません/)).toBeTruthy();
    // 「使い方」詳細に再開方法と個人情報の注意が含まれる。
    expect(screen.getByText('使い方')).toBeTruthy();
    expect(screen.getByText(/「これまでの作業」から再開できます/)).toBeTruthy();
    expect(screen.getByText(/パスワードや個人情報は書かないでください/)).toBeTruthy();
    // 例チップは入力欄へ入るだけ（計画作成リクエストは飛ばない）。
    fireEvent.click(screen.getByRole('button', { name: 'コードを作って、テストまで確認して' }));
    expect((screen.getByLabelText('任せたいこと') as HTMLTextAreaElement).value).toBe('コードを作って、テストまで確認して');
    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/agent/v3/plan')).toBe(false);
  });

  it('keeps headings at weight 700 and primary buttons on the disabled canon (K-07/K-08)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    // 見出しは正本のウェイト階層（700まで）に従い、900（font-black）は使わない。
    const heading = screen.getByRole('heading', { name: 'まろすけにおまかせ' });
    expect(heading.className).toContain('font-bold');
    expect(heading.className).not.toContain('font-black');
    // 主ボタンの無効時は正本（index.css の :disabled 仕様）に任せ、
    // opacity の上書きや文字色の直書きで崩さない。
    const planButton = screen.getByRole('button', { name: '実行計画を作る' });
    expect(planButton.className).not.toContain('opacity-50');
    expect(planButton.className).not.toContain('text-white');

    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(planButton);
    await screen.findByText('まだ実行していません · 承認待ち');
    expect(screen.getByRole('heading', { name: '実行の流れ' }).className).not.toContain('font-black');
    expect(screen.getByRole('button', { name: '承認して実行' }).className).not.toContain('opacity-50');
  });

  it('says plainly that an oversize attachment set cannot fit one plan, instead of the generic plan failure (AGORA segment split)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') {
        return json({
          ok: false,
          code: 'AGENT_ATTACHMENT_TOO_LARGE',
          protocolVersion: 3,
          chunkCount: 37,
          limit: 20,
          limitKind: 'steps',
          stepCount: 21,
        }, 422);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));

    await screen.findByText('添付データが多すぎて、一度に処理できる計画に収まりませんでした。ファイルを減らすか、分割してご依頼ください。');
    expect(screen.queryByText('計画を作成できませんでした。依頼内容をご確認のうえ、もう一度お試しください。')).toBeNull();
  });

  // 2026-12-23 triage: plan refusals used to collapse into one
  // generic line, hiding the status/code that distinguishes rate
  // limiting, an ambiguous goal, an unconfigured server and a
  // non-JSON error page. Each cause now shows its own reason with
  // the status and code preserved.
  it.each([
    ['rate limited', () => json({ ok: false, code: 'CHAT_RATE_LIMITED' }, 429),
      '依頼が集中しています。少し待ってから、もう一度お試しください。（429 / CHAT_RATE_LIMITED）'],
    ['ambiguous goal', () => json({ ok: false, code: 'AGENT_TOOL_SELECTION_AMBIGUOUS' }, 422),
      '何を作る計画か特定できませんでした。対象と成果物を具体的に書いて、もう一度お試しください。（422 / AGENT_TOOL_SELECTION_AMBIGUOUS）'],
    ['not configured', () => json({ ok: false, code: 'AGENT_APPROVAL_NOT_CONFIGURED' }, 503),
      '今はエージェントを利用できません。時間をおいて、もう一度お試しください。（503 / AGENT_APPROVAL_NOT_CONFIGURED）'],
    ['non-JSON error page', () => new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
      'サーバー側で問題が起きました。依頼内容の問題ではありません。時間をおいて、もう一度お試しください。（502 / AGENT_PLAN_NON_JSON_RESPONSE）'],
    ['internal error', () => json({ ok: false, code: 'AGENT_PLAN_INTERNAL_ERROR' }, 500),
      'サーバー側で問題が起きました。依頼内容の問題ではありません。時間をおいて、もう一度お試しください。（500 / AGENT_PLAN_INTERNAL_ERROR）'],
  ])('shows the plan failure reason for %s instead of the generic line', async (_label, planReply, expected) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return planReply();
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '競合比較の資料を作って' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));

    await screen.findByText(expected);
    expect(screen.queryByText('計画を作成できませんでした。依頼内容をご確認のうえ、もう一度お試しください。')).toBeNull();
  });

  it('keeps unknown plan failures generic but preserves a safe status/code, and never echoes unsafe codes', () => {
    expect(agentPlanFailureMessage(409, 'AGENT_ATTACHMENT_SET_NOT_OPEN'))
      .toBe('計画を作成できませんでした。依頼内容をご確認のうえ、もう一度お試しください。（409 / AGENT_ATTACHMENT_SET_NOT_OPEN）');
    expect(agentPlanFailureMessage(400, 'not a code <script>'))
      .toBe('計画を作成できませんでした。依頼内容をご確認のうえ、もう一度お試しください。（400）');
    expect(agentPlanFailureMessage(201, 'AGENT_PLAN_INVALID_RESPONSE'))
      .toContain('サーバー側で問題が起きました');
  });

  it('shows the plan once on the left and keeps the results panel empty while approval is pending', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));

    await screen.findByText('まだ実行していません · 承認待ち');
    // Each step title appears exactly once (the plan section on the
    // left); the results panel must not repeat the plan as a document.
    expect(screen.getAllByText('Goal analysis')).toHaveLength(1);
    expect(screen.getByText('まだ結果はありません')).toBeTruthy();
    // The how-it-works explanation lives only in the left-column intro
    // (UI/UX evaluation 2026-11-25): the results empty state no longer
    // repeats the numbered flow, it only names where results land.
    expect(screen.queryByText('3. 計画に沿って作業し、確認します')).toBeNull();
    expect(screen.queryByText('4. 結果がここに表示されます')).toBeNull();
    expect(screen.getByText('作業が終わると、結果がここに表示されます。')).toBeTruthy();
    expect(screen.queryByText('承認は、この計画に書かれた内容だけに必要です。')).toBeNull();
    // The approval actions stay with the plan section.
    expect(screen.getByRole('button', { name: '承認して実行' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '計画をやめる' })).toBeTruthy();
  });

  it('switches the plan heading badge from awaiting approval to running when execution starts (Q17-04)', async () => {
    let resolveAdvance: ((response: unknown) => void) | undefined;
    const advanceGate = new Promise<unknown>((resolve) => { resolveAdvance = resolve; });
    let advanceCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/approval') {
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', approvalToken: 'signed-approval-token', scope: 'exact-operation' }, 201);
      }
      if (url === '/api/agent/v3/runs') {
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'queued', run: { runId: 'run-test-1', status: 'queued' } }, 201);
      }
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        advanceCalls += 1;
        if (advanceCalls === 1) return advanceGate;
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'completed', artifact: '# 完成した文書', run: { runId: 'run-test-1', status: 'completed' } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');

    setSessionCredential('admin', 'owner-agent-key');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '承認して実行' })); });

    // While the advance is in flight, the plan heading agrees with the
    // status row: both say the work is running (two matching elements —
    // the status row and the plan badge — are the point of the fix).
    await waitFor(() => expect(screen.getAllByText('実行しています').length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByText('まだ実行していません · 承認待ち')).toBeNull();

    await act(async () => {
      resolveAdvance?.(json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'completed', artifact: '# 完成した文書', run: { runId: 'run-test-1', status: 'completed' } }));
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: '完成した文書' })).toBeTruthy());
    // On completion the plan is consumed and its section closes, so no
    // badge of any kind remains next to the result.
    expect(screen.queryByText('まだ実行していません · 承認待ち')).toBeNull();
    expect(screen.queryByText('実行の流れ')).toBeNull();
  });

  it('records and drives the run for the operator path with the Bearer binding (PR-D3)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/approval') {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-agent-key');
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ runId: 'run-test-1', planToken: 'signed-plan-token', toolName: 'document_generator' });
        expect(body.params).toEqual({ content: '文書案を作ってください' });
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', approvalToken: 'signed-approval-token', scope: 'exact-operation' }, 201);
      }
      if (url === '/api/agent/v3/runs') {
        // PR-D3: same creation body as the browser path (the server
        // verifies both capabilities either way); the operator binding
        // is the Bearer header on top.
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-agent-key');
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({
          runId: 'run-test-1',
          goal: '文書案を作ってください',
          planToken: 'signed-plan-token',
          approvalToken: 'signed-approval-token',
          steps: [{ toolName: 'document_generator', params: { content: '文書案を作ってください' } }],
        });
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'queued', run: { runId: 'run-test-1', status: 'queued' } }, 201);
      }
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-agent-key');
        // The operator binding rides on the header; no plan token body.
        // The workspace drives with the small live-view budget (PR-L2).
        expect(JSON.parse(String(init?.body))).toEqual({ budgetMs: 10000 });
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'completed', artifact: '# 完成した文書', run: { runId: 'run-test-1', status: 'completed' } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');

    setSessionCredential('admin', 'owner-agent-key');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '承認して実行' })); });

    await waitFor(() => expect(screen.getByRole('heading', { name: '完成した文書' })).toBeTruthy());
    // The runs path delivers only the artifact body, so the on-device
    // save is the same local run record the browser path uses.
    expect(saveCheckpointToIndexedDB).toHaveBeenCalledWith(expect.objectContaining({
      checkpointId: 'run-test-1-runs-v1',
      taskId: 'run-test-1',
      status: 'completed',
      artifact: '# 完成した文書',
      title: '文書案を作ってください',
    }));
    expect(screen.queryByLabelText('実行認証キー')).toBeNull();
    const calledUrls = fetchMock.mock.calls.map(([url]) => String(url));
    // Every request in the flow fires exactly once. The task board's list
    // load (`/api/agent/v3/runs?limit=50`) is independent of the approval
    // call — the board fetches on its own schedule — so the pair's
    // relative order is timing-dependent and is checked as a set, not a
    // sequence (the two swapped under Node 24 in PR #1235 and PR #1237).
    expect([...calledUrls].sort()).toEqual([
      '/api/agent/v3/approval',
      '/api/agent/v3/plan',
      '/api/agent/v3/runs',
      '/api/agent/v3/runs/run-test-1/advance',
      '/api/agent/v3/runs?limit=50',
      '/api/agent/v3/status',
    ]);
    // The dependent chain keeps its order: the plan token feeds the
    // approval, the approval token feeds run creation, and the created
    // run is the one that gets advanced.
    expect(calledUrls.filter((url) => url !== '/api/agent/v3/runs?limit=50')).toEqual([
      '/api/agent/v3/status',
      '/api/agent/v3/plan',
      '/api/agent/v3/approval',
      '/api/agent/v3/runs',
      '/api/agent/v3/runs/run-test-1/advance',
    ]);
  });

  it('cannot override a different server-planned tool in the workspace UI', async () => {
    const goal = 'このTypeScriptコードのバグを分析して';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse('code_interpreter'), 201);
      if (url === '/api/agent/v3/approval') {
        const body = JSON.parse(String(init?.body));
        expect(body.toolName).toBe('code_interpreter');
        expect(body.params).toEqual({ code: goal });
        return json({ ok: true, approvalToken: 'signed-approval-token' }, 201);
      }
      if (url === '/api/agent/v3/runs') {
        const body = JSON.parse(String(init?.body));
        expect(body.steps).toEqual([{ toolName: 'code_interpreter', params: { code: goal } }]);
        return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      }
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        return json({ ok: true, status: 'completed', artifact: '// verified analysis' });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: goal } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    expect(screen.getByLabelText('行う作業').textContent).toContain('コードを作って確認する');
    expect(screen.queryByRole('combobox')).toBeNull();

    setSessionCredential('admin', 'owner-agent-key');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));
    // The completed artifact shows in the result area. The saved
    // result's card below is titled by the request text (fixed at
    // save time), so the card is found by the goal, not by the
    // artifact's first line.
    expect((await screen.findAllByText('// verified analysis')).length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByRole('button', { name: /このTypeScriptコードのバグを分析して/ })).toBeTruthy();
  });

  it('fails closed when owner approval authentication is rejected', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url === '/api/agent/v3/approval') return json({ ok: false, code: 'AGENT_AUTHENTICATION_REQUIRED' }, 401);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    setSessionCredential('admin', 'wrong-key');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByText('処理を完了できませんでした。設定や依頼内容をご確認のうえ、もう一度お試しください。');
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/agent/v3/execute')).toBe(false);
  });

  it('lets a general user approve in the browser with no credential at all', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/owner/session/status') return json({ ok: true, authenticated: true, csrfToken: 'owner-csrf-token' });
      if (url === '/api/agent/v3/browser-approval') {
        expect(new Headers(init?.headers).get('authorization')).toBeNull();
        expect(new Headers(init?.headers).get('x-origin-csrf')).toBe('owner-csrf-token');
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ runId: 'run-test-1', planToken: 'signed-plan-token', toolName: 'document_generator', confirm: true });
        expect(body.params).toEqual({ content: '文書案を作ってください' });
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', approvalToken: 'signed-browser-approval-token', authMode: 'browser', scope: 'exact-operation' }, 201);
      }
      if (url === '/api/agent/v3/runs') {
        // PR-D2: the approved plan is recorded before anything executes.
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBeNull();
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({
          runId: 'run-test-1',
          goal: '文書案を作ってください',
          planToken: 'signed-plan-token',
          approvalToken: 'signed-browser-approval-token',
          steps: [{ toolName: 'document_generator', params: { content: '文書案を作ってください' } }],
        });
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'queued', run: { runId: 'run-test-1', status: 'queued' } }, 201);
      }
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBeNull();
        expect(JSON.parse(String(init?.body))).toEqual({ planToken: 'signed-plan-token', budgetMs: 10000 });
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'completed', artifact: '# ブラウザ承認で完成した文書', run: { runId: 'run-test-1', status: 'completed' } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    // No credential is typed anywhere: the browser approval path must be used.
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByRole('heading', { name: 'ブラウザ承認で完成した文書' });
    // The delivered body is saved on-device as a local run record.
    expect(saveCheckpointToIndexedDB).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'run-test-1',
      status: 'completed',
      artifact: '# ブラウザ承認で完成した文書',
      title: '文書案を作ってください',
    }));
    const calledUrls = fetchMock.mock.calls.map(([url]) => String(url));
    // Same set/order split as the operator-path test above: the board's
    // list load is independent of the browser-approval call, so only the
    // pair's membership is checked, not its relative order.
    expect([...calledUrls].sort()).toEqual([
      '/api/agent/v3/browser-approval',
      '/api/agent/v3/plan',
      '/api/agent/v3/runs',
      '/api/agent/v3/runs/run-test-1/advance',
      '/api/agent/v3/runs?limit=50',
      '/api/agent/v3/status',
      '/api/owner/session/status',
    ]);
    // The dependent chain keeps its order: plan, then browser approval,
    // then run creation, then advancement of the created run.
    expect(calledUrls.filter((url) => url !== '/api/agent/v3/runs?limit=50')).toEqual([
      '/api/agent/v3/status',
      '/api/agent/v3/plan',
      '/api/owner/session/status',
      '/api/agent/v3/browser-approval',
      '/api/agent/v3/runs',
      '/api/agent/v3/runs/run-test-1/advance',
    ]);
  });

  it('keeps driving through 202 progress responses until the run completes', async () => {
    let advanceCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        advanceCalls += 1;
        if (advanceCalls === 1) return json({ ok: true, runId: 'run-test-1', status: 'running', advanced: true }, 202);
        return json({ ok: true, runId: 'run-test-1', status: 'completed', artifact: '# 継続駆動で完成した文書' });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByRole('heading', { name: '継続駆動で完成した文書' }, { timeout: 5000 });
    expect(advanceCalls).toBe(2);
  });

  it('reports the full plan step list to the shared activity summary while driving', async () => {
    reportAgentActivity(null);
    let midRunSteps: unknown;
    let advanceCalls = 0;
    const twoStepPlan = {
      ...planResponse('web_search_grounding'),
      steps: [
        { toolName: 'web_search_grounding', params: { query: '検索テスト' } },
        { toolName: 'document_generator', params: { content: '文書案を作ってください' } },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') return json(twoStepPlan, 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        advanceCalls += 1;
        if (advanceCalls === 1) {
          return json({
            ok: true, runId: 'run-test-1', status: 'running', advanced: true,
            run: {
              runId: 'run-test-1', status: 'running', goal: '文書案を作ってください',
              plan: twoStepPlan.steps,
              stepsState: [
                { id: 'task-1', status: 'running', attempts: 1 },
                { id: 'task-2', status: 'queued', attempts: 0 },
              ],
            },
          }, 202);
        }
        // 2回目の advance が呼ばれる時点では、1回目の進捗が共有
        // 要約へ反映されている（シートが読むのはこの中身）。
        midRunSteps = getAgentActivitySnapshot()?.steps;
        return json({
          ok: true, runId: 'run-test-1', status: 'completed', artifact: '# 完成した文書',
          run: {
            runId: 'run-test-1', status: 'completed', goal: '文書案を作ってください',
            plan: twoStepPlan.steps,
            stepsState: [
              { id: 'task-1', status: 'completed', attempts: 1 },
              { id: 'task-2', status: 'completed', attempts: 1 },
            ],
          },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByRole('heading', { name: '完成した文書' }, { timeout: 5000 });
    expect(midRunSteps).toEqual([
      { title: 'ウェブで調べる', status: 'running' },
      { title: '文書を作る', status: 'queued' },
    ]);
    // The shared summary is written by a useEffect on the live
    // run view: the artifact heading can render in the same
    // commit before that effect flushes, so wait for the
    // snapshot itself instead of reading it synchronously
    // (main CI run 46960414130 failed here with outcome still
    // 'running' under full-suite load; isolated runs pass
    // 10/10, so this is the effect-flush lag, not a missing
    // completion report).
    await waitFor(() => expect(getAgentActivitySnapshot()?.outcome).toBe('completed'), { timeout: 5000 });
    const finalSnapshot = getAgentActivitySnapshot();
    expect(finalSnapshot?.steps).toEqual([
      { title: 'ウェブで調べる', status: 'completed' },
      { title: '文書を作る', status: 'completed' },
    ]);
    reportAgentActivity(null);
  });

  it('fails closed without executing when the run record cannot be created (503)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: false, code: 'AGENT_RUN_STORE_UNAVAILABLE' }, 503);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByText('作業の記録が使えないため、止まりました。実行は始めていません。');
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    // No advance, and no fallback to the stateless execute endpoint.
    expect(urls.some((url) => url.endsWith('/advance'))).toBe(false);
    expect(urls).not.toContain('/api/agent/v3/execute');
    expect(saveCheckpointToIndexedDB).not.toHaveBeenCalled();
  });

  it('maps a quota-held run to the held display and leaves resumption to the board', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        return json({ ok: true, runId: 'run-test-1', status: 'held', advanced: false, code: 'AGENT_RUN_QUOTA_EXHAUSTED' }, 202);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByText('無料枠の上限に達したため、実行を保留にしました。記録は残っているので、下の「これまでの作業」から再開できます。');
    expect(screen.getByText('保留中')).toBeTruthy();
    // PR-L2: the live panel shows its own cat next to the panel
    // headline, so the phase cat is scoped to the status row.
    expect(within(screen.getByRole('status')).getByTestId('marosuke-character').getAttribute('data-activity')).toBe('idle');
    expect(saveCheckpointToIndexedDB).not.toHaveBeenCalled();
  });

  it('stops driving at the advance cap and leaves the recorded run to the board', async () => {
    let advanceCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        advanceCalls += 1;
        return json({ ok: true, runId: 'run-test-1', status: 'running', advanced: true }, 202);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));
      for (let i = 0; i < 25 && !screen.queryByText('実行中'); i += 1) {
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      }
      expect(screen.getByText('実行中')).toBeTruthy();
      expect(screen.getByText('実行は記録済みで続行しています。進み具合は下の「これまでの作業」で確認できます。')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    // The bounded loop made exactly the capped number of advance calls.
    expect(advanceCalls).toBe(10);
    expect(saveCheckpointToIndexedDB).not.toHaveBeenCalled();
  });

  it('fails closed on the operator path when the run record cannot be created (503)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/approval') return json({ ok: true, approvalToken: 'signed-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-agent-key');
        return json({ ok: false, code: 'AGENT_RUN_STORE_UNAVAILABLE' }, 503);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    setSessionCredential('admin', 'owner-agent-key');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByText('作業の記録が使えないため、止まりました。実行は始めていません。');
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    // No advance, and no fallback to the stateless execute endpoint.
    expect(urls.some((url) => url.endsWith('/advance'))).toBe(false);
    expect(urls).not.toContain('/api/agent/v3/execute');
    expect(saveCheckpointToIndexedDB).not.toHaveBeenCalled();
  });

  it('maps a quota-held run to the held display on the operator path too', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/approval') return json({ ok: true, approvalToken: 'signed-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-agent-key');
        expect(JSON.parse(String(init?.body))).toEqual({ budgetMs: 10000 });
        return json({ ok: true, runId: 'run-test-1', status: 'held', advanced: false, code: 'AGENT_RUN_QUOTA_EXHAUSTED' }, 202);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    setSessionCredential('admin', 'owner-agent-key');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    await screen.findByText('無料枠の上限に達したため、実行を保留にしました。記録は残っているので、下の「これまでの作業」から再開できます。');
    expect(screen.getByText('保留中')).toBeTruthy();
    expect(saveCheckpointToIndexedDB).not.toHaveBeenCalled();
  });

  it('shows the live panel step by step and renders the research artifact as source cards (PR-L2)', async () => {
    const researchLiveDetail = {
      startedAt: 1000,
      finishedAt: 13000,
      query: '富士山 高さ',
      sources: [
        { title: '富士山の高さと登山情報', url: 'https://example.jp/fuji/', domain: 'example.jp', excerpt: '富士山は標高3,776mの日本最高峰です。' },
        { title: '富士登山オフィシャルサイト', url: 'https://example.org/tozan/', domain: 'example.org', excerpt: '開山期は7月上旬から9月上旬です。' },
      ],
    };
    const researchArtifact = JSON.stringify({
      provider: 'tavily',
      sources: [
        { title: '富士山の高さと登山情報', url: 'https://example.jp/fuji/', domain: 'example.jp', excerpt: '富士山は標高3,776mの日本最高峰です。', evidenceLevel: 'extracted' },
        { title: '富士登山オフィシャルサイト', url: 'https://example.org/tozan/', domain: 'example.org', excerpt: '開山期は7月上旬から9月上旬です。', evidenceLevel: 'snippet' },
      ],
    });
    const planSteps = [
      { toolName: 'web_search_grounding', params: { query: '富士山 高さ' } },
      { toolName: 'document_generator', params: { content: '調査結果を文書にまとめてください' } },
    ];
    let advanceCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json({ ...readyStatus(), browserApprovalEnabled: true });
      if (url === '/api/agent/v3/plan') {
        return json({
          ok: true,
          protocolVersion: 3,
          runId: 'run-test-1',
          status: 'awaiting_approval',
          planToken: 'signed-plan-token',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          freeOnly: true,
          costUsd: 0,
          paidFallbackUsed: false,
          selectedTool: 'web_search_grounding',
          params: { query: '富士山 高さ' },
          steps: planSteps,
          plan: [
            { id: 'task-1', title: 'Research' },
            { id: 'task-2', title: 'Document' },
          ],
        }, 201);
      }
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') return json({ ok: true, runId: 'run-test-1', status: 'queued' }, 201);
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        advanceCalls += 1;
        if (advanceCalls === 1) {
          return json({
            ok: true, runId: 'run-test-1', status: 'running', advanced: true,
            run: {
              runId: 'run-test-1', status: 'running', goal: '富士山について調べてまとめてください', plan: planSteps,
              stepsState: [
                { id: 'task-1', status: 'completed', attempts: 1, liveDetail: researchLiveDetail },
                { id: 'task-2', status: 'running', attempts: 1, liveDetail: { startedAt: 13000 } },
              ],
            },
          }, 202);
        }
        return json({
          ok: true, runId: 'run-test-1', status: 'completed', artifact: researchArtifact,
          run: {
            runId: 'run-test-1', status: 'completed', goal: '富士山について調べてまとめてください', plan: planSteps,
            stepsState: [
              { id: 'task-1', status: 'completed', attempts: 1, liveDetail: researchLiveDetail },
              { id: 'task-2', status: 'completed', attempts: 1, liveDetail: { startedAt: 13000, finishedAt: 21000 } },
            ],
          },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '富士山について調べてまとめてください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));

    // Mid-drive (between the two advances): the first advance's run
    // view is already on the panel — the finished research step shows
    // the pages it actually read and its duration while the second
    // step is still running.
    const panel = await screen.findByLabelText('いまの作業');
    await within(panel).findByText('富士山の高さと登山情報');
    expect(within(panel).getByText('富士山は標高3,776mの日本最高峰です。')).toBeTruthy();
    expect(within(panel).getByText('出典2件 · 12秒')).toBeTruthy();
    expect(within(panel).getByText('文書を作っています')).toBeTruthy();
    // 実況パネルのオリンは、制作系ステップ（document_generator）の
    // 実行中は「作っている」状態で動く（M2、2026-11-18 では専用
    // 静止画だったが、2026-11-29 のオーナー実機指摘で動画化。
    // 専用素材が無い間は working の動画）。
    await waitFor(() => {
      const panelCat = within(panel).getByTestId('marosuke-character');
      expect(panelCat.getAttribute('data-activity')).toBe('drawing');
      expect(panelCat.tagName.toLowerCase()).toBe('svg');
    });

    // Completion: the delivered artifact is the research sources
    // JSON, rendered as source cards — the raw JSON never appears.
    await screen.findByText(/本文確認済み/, undefined, { timeout: 5000 });
    expect(screen.queryByText(/"sources"/)).toBeNull();
    expect(screen.getAllByRole('link', { name: '原文を開く' })).toHaveLength(3);
    expect(within(panel).getByText('作業が完了しました')).toBeTruthy();
    expect(advanceCalls).toBe(2);
  });
});

describe('AgentWorkspaceView attachments (F3)', () => {
  const FRUITS = 'id,item,amount\nA-1,りんご,120';
  const SET_DIGEST = 'd'.repeat(64);

  function attachmentPlanResponse() {
    return {
      ok: true,
      protocolVersion: 3,
      runId: 'run-test-1',
      status: 'awaiting_approval',
      planToken: 'signed-plan-token',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      freeOnly: true,
      costUsd: 0,
      paidFallbackUsed: false,
      selectedTool: 'attachment_reader',
      params: { attachmentSetId: 'att-test-1', setDigest: SET_DIGEST },
      steps: [
        { toolName: 'attachment_reader', params: { attachmentSetId: 'att-test-1', setDigest: SET_DIGEST } },
        { toolName: 'attachment_analyzer', params: { attachmentSetId: 'att-test-1', setDigest: SET_DIGEST, outputKind: 'rows', chunkOffset: 0, chunkCount: 1, instruction: '各行を分類してレポートを作成してください' } },
        { toolName: 'document_generator', params: { title: '分類レポート', dataGrounded: true, contentFromStep: 1 } },
      ],
      plan: [
        { id: 'task-1', title: 'Read the attached data' },
        { id: 'task-2', title: 'Analyze the attached data' },
        { id: 'task-3', title: 'Document' },
      ],
      attachments: {
        setId: 'att-test-1',
        setDigest: SET_DIGEST,
        fileCount: 1,
        totalChars: FRUITS.length,
        files: [{ name: 'fruits.csv', charCount: FRUITS.length }],
      },
    };
  }

  function attachmentStatus() {
    return { ...readyStatus(), browserApprovalEnabled: true, attachmentsEnabled: true };
  }

  it('hides the attachment UI while the server switch is off', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    expect(screen.queryByText('添付データ')).toBeNull();
    expect(screen.queryByRole('button', { name: 'ファイルを選ぶ' })).toBeNull();
  });

  it('attaches a file, binds it into the plan, and hands the upload token to run creation for the claim bridge', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(attachmentStatus());
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/attachment-sets') {
        expect(init?.method).toBe('POST');
        return json({ ok: true, protocolVersion: 3, attachmentSetId: 'att-test-1', uploadToken: 'upload-token-1', expiresAt: new Date(Date.now() + 60_000).toISOString() }, 201);
      }
      if (url === '/api/agent/v3/attachment-sets/att-test-1/files') {
        expect(new Headers(init?.headers).get('x-agent-attachment-token')).toBe('upload-token-1');
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ name: 'fruits.csv', mediaType: 'text/csv', contentText: FRUITS });
        return json({ ok: true, protocolVersion: 3, attachmentSetId: 'att-test-1', file: { name: 'fruits.csv', charCount: FRUITS.length } }, 201);
      }
      if (url === '/api/agent/v3/plan') {
        expect(new Headers(init?.headers).get('x-agent-attachment-token')).toBe('upload-token-1');
        expect(JSON.parse(String(init?.body))).toEqual({ goal: '各行を分類してレポートを作成してください', attachmentSetId: 'att-test-1' });
        return json(attachmentPlanResponse(), 201);
      }
      if (url === '/api/agent/v3/browser-approval') return json({ ok: true, approvalToken: 'signed-browser-approval-token' }, 201);
      if (url === '/api/agent/v3/runs') {
        // The claim bridge: run creation presents the set's upload
        // token so the server can re-bind the set to this run.
        expect(new Headers(init?.headers).get('x-agent-attachment-token')).toBe('upload-token-1');
        const body = JSON.parse(String(init?.body));
        expect(body.steps.map((step: { toolName: string }) => step.toolName)).toEqual(['attachment_reader', 'attachment_analyzer', 'document_generator']);
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'queued', run: { runId: 'run-test-1', status: 'queued' } }, 201);
      }
      if (url === '/api/agent/v3/runs/run-test-1/advance') {
        return json({ ok: true, protocolVersion: 3, runId: 'run-test-1', status: 'completed', artifact: '# 分類レポート', run: { runId: 'run-test-1', status: 'completed' } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '各行を分類してレポートを作成してください' } });

    const file = new File([FRUITS], 'fruits.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('添付ファイルを選ぶ'), { target: { files: [file] } });
    await screen.findByText(`fruits.csv（${FRUITS.length}文字）`);

    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');
    // The plan names the attached data as part of the approval —
    // once, in the plan section (the results panel no longer repeats
    // the plan as a document).
    expect(screen.getAllByText(new RegExp(`添付データ: 1件（fruits\\.csv、合計${FRUITS.length}文字）`))).toHaveLength(1);
    expect(screen.getByLabelText('行う作業').textContent).toContain('添付データを読む');

    fireEvent.click(screen.getByRole('button', { name: '承認して実行' }));
    await screen.findByRole('heading', { name: '分類レポート' });
    // The upload capability is dropped once the run owns the set.
    expect(screen.queryByText(`fruits.csv（${FRUITS.length}文字）`)).toBeNull();
  });

  it('refuses an oversize file on the device, with the numbers, and uploads nothing', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(attachmentStatus());
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    const file = new File(['a'.repeat(200_001)], 'big.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('添付ファイルを選ぶ'), { target: { files: [file] } });

    await screen.findByText(/「big\.txt」は200,001文字で、上限の200,000文字を1文字超えています/);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('attachment-sets'))).toBe(false);
  });

  it('blocks a file whose contents trip the sensitive-input screening before any upload', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(attachmentStatus());
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    // 秘密スキャン（Gitleaks）の誤検出を避けるため、キー風の合成文字列は実行時に組み立てる
    const fakeApiKey = ['sk', 'abcdefghijklmnop1234'].join('-');
    const file = new File([`key: ${fakeApiKey}`], 'keys.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('添付ファイルを選ぶ'), { target: { files: [file] } });

    await screen.findByText(/「keys\.txt」には、パスワードや個人情報が含まれる可能性があるため、添付できません/);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('attachment-sets'))).toBe(false);
  });

  it('deletes the set on the server when the attachments are removed', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(attachmentStatus());
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [] });
      if (url === '/api/agent/v3/attachment-sets') {
        return json({ ok: true, attachmentSetId: 'att-test-1', uploadToken: 'upload-token-1' }, 201);
      }
      if (url === '/api/agent/v3/attachment-sets/att-test-1/files') {
        return json({ ok: true, file: { name: 'fruits.csv', charCount: FRUITS.length } }, 201);
      }
      if (url === '/api/agent/v3/attachment-sets/att-test-1') {
        expect(init?.method).toBe('DELETE');
        expect(new Headers(init?.headers).get('x-agent-attachment-token')).toBe('upload-token-1');
        return json({ ok: true, attachmentSetId: 'att-test-1', deleted: true });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    const file = new File([FRUITS], 'fruits.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('添付ファイルを選ぶ'), { target: { files: [file] } });
    await screen.findByText(`fruits.csv（${FRUITS.length}文字）`);

    // 添付を取り消す小ボタンは、最小36pxの押下領域を持つ（K-21）。
    const removeButton = screen.getByRole('button', { name: '添付を取り消す' });
    expect(removeButton.className).toContain('h-9');
    expect(removeButton.className).toContain('w-9');
    expect(removeButton.className).not.toContain('h-7');

    fireEvent.click(screen.getByRole('button', { name: '添付を取り消す' }));
    await waitFor(() => expect(screen.queryByText(`fruits.csv（${FRUITS.length}文字）`)).toBeNull());
    expect(fetchMock.mock.calls.some(([url, init]) => String(url) === '/api/agent/v3/attachment-sets/att-test-1' && init?.method === 'DELETE')).toBe(true);
  });
});

describe('catStateForPhase', () => {
  it('maps agent phases to cat character states', () => {
    expect(catStateForPhase('idle', true, true)).toBe('thinking');
    expect(catStateForPhase('idle', false, false)).toBe('sorry');
    expect(catStateForPhase('idle', false, true)).toBe('sleep');
    expect(catStateForPhase('planning', false, true)).toBe('thinking');
    expect(catStateForPhase('awaiting_approval', false, true)).toBe('waiting');
    expect(catStateForPhase('executing', false, true)).toBe('working');
    expect(catStateForPhase('completed', false, true)).toBe('done');
    expect(catStateForPhase('failed', false, true)).toBe('sorry');
    expect(catStateForPhase('held', false, true)).toBe('waiting');
    expect(catStateForPhase('recorded', false, true)).toBe('working');
  });

  it('shows the waiting cat while a plan awaits approval', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));

    await screen.findByText('まだ実行していません · 承認待ち');
    const cat = screen.getByTestId('marosuke-character');
    expect(cat.getAttribute('data-activity')).toBe('idle');
    expect(cat.tagName.toLowerCase()).toBe('svg');
    // 状態別の絵も透過化されたため、他の配置と同じく台座（円盤）なしで
    // 透過絵そのままを出す。
    expect(cat.closest('[data-testid="origin-cat-pedestal"]')).toBeNull();
  });

  it('lists saved results as cards tied to their content, date and artifact — not bare status words', async () => {
    const dateLabel = (createdAt: number) => new Date(createdAt).toLocaleString('ja-JP', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    const docAt = new Date(2026, 10, 18, 9, 15).getTime();
    const researchAt = new Date(2026, 10, 19, 14, 2).getTime();
    const fileAt = new Date(2026, 10, 20, 19, 40).getTime();
    const titledAt = new Date(2026, 10, 21, 10, 5).getTime();
    loadCheckpointsFromIndexedDB.mockResolvedValueOnce([
      {
        checkpointId: 'run-a-runs-v1', taskId: 'run-a', executionId: 'agent-run', version: 1,
        status: 'completed', artifact: '# 完成した文書\n本文です。', createdAt: docAt,
      },
      {
        checkpointId: 'run-b-runs-v1', taskId: 'run-b', executionId: 'agent-run', version: 1,
        status: 'completed',
        artifact: JSON.stringify({
          provider: 'tavily',
          sources: [
            { title: '出典その1', url: 'https://example.com/1' },
            { title: '出典その2', url: 'https://example.com/2' },
          ],
        }),
        createdAt: researchAt,
      },
      {
        checkpointId: 'run-c-runs-v1', taskId: 'run-c', executionId: 'agent-run', version: 1,
        status: 'self_fixed', artifact: '直した内容の説明です。', createdAt: fileAt,
        mutation: { path: 'artifacts/report.md', beforeExists: false, afterSha256: 'a'.repeat(64) },
      },
      {
        // A record saved with a title derived from its request: even
        // though the artifact is a sources JSON with no headline of
        // its own, the card is identified by the request, not by the
        // generic research label.
        checkpointId: 'run-d-runs-v1', taskId: 'run-d', executionId: 'agent-run', version: 1,
        status: 'completed', title: '年金の支給額を調べて',
        artifact: JSON.stringify({
          provider: 'tavily',
          sources: [
            { title: '出典その3', url: 'https://example.com/3' },
          ],
        }),
        createdAt: titledAt,
      },
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');

    // Newest first; each card pairs a content-derived title with its
    // status, and the meta line carries the date (plus the source
    // count or the produced file when the record has one). Queries
    // are scoped to this section: since the 2026-12-07 audit fix the
    // task board below also lists the same saves as work history, so
    // an unscoped query would match both lists.
    const savedSection = screen.getByRole('heading', { name: 'この端末に保存した結果' }).closest('section') as HTMLElement;
    const docCard = await within(savedSection).findByRole('button', { name: /完成した文書/ });
    expect(docCard.textContent).toContain('完了');
    expect(docCard.textContent).toContain(dateLabel(docAt));
    // An untitled research record is identified by its content —
    // the first source's title — not by the generic label every
    // research result used to share (weekly inspection 2026-11-30,
    // defect #3).
    const researchCard = within(savedSection).getByRole('button', { name: /出典その1/ });
    expect(researchCard.textContent).toContain('完了');
    expect(researchCard.textContent).toContain(dateLabel(researchAt));
    expect(researchCard.textContent).toContain('出典2件');
    expect(researchCard.textContent).not.toContain('調査の結果');
    // The raw sources JSON never leaks into the card.
    expect(researchCard.textContent).not.toContain('tavily');
    const fileCard = within(savedSection).getByRole('button', { name: /直した内容の説明です/ });
    expect(fileCard.textContent).toContain('修正済み');
    expect(fileCard.textContent).toContain(dateLabel(fileAt));
    expect(fileCard.textContent).toContain('artifacts/report.md');
    // The titled research record is identified by its request text.
    const titledCard = within(savedSection).getByRole('button', { name: /年金の支給額を調べて/ });
    expect(titledCard.textContent).toContain('完了');
    expect(titledCard.textContent).toContain(dateLabel(titledAt));
    expect(titledCard.textContent).toContain('出典1件');
    expect(titledCard.textContent).not.toContain('調査の結果');

    // Selecting a card still restores its artifact into the result area.
    fireEvent.click(docCard);
    await screen.findByRole('heading', { name: '完成した文書' });
    expect(screen.getByText('この端末に保存した結果を表示しました（サーバー側の状態は変わりません）。')).toBeTruthy();
  });

  it('shows a composed answer body as the main result with the sources below as evidence (answer composition, 2026-12-09)', async () => {
    loadCheckpointsFromIndexedDB.mockResolvedValueOnce([
      {
        checkpointId: 'run-answer-runs-v1', taskId: 'run-answer', executionId: 'agent-run', version: 1,
        status: 'completed', title: '日本の首都を調べてください',
        artifact: JSON.stringify({
          kind: 'agent-answer', version: 1,
          title: '日本の首都を調べてください',
          body: '日本の首都は東京です[1]。\n\n- 首都は東京です[1]。',
          sources: [{ title: '首都 – Wikipedia', url: 'https://ja.wikipedia.org/wiki/capital', domain: 'ja.wikipedia.org', excerpt: '日本の首都は東京である。' }],
        }),
        createdAt: new Date(2026, 11, 9, 10, 0).getTime(),
      },
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    const savedSection = screen.getByRole('heading', { name: 'この端末に保存した結果' }).closest('section') as HTMLElement;
    const card = await within(savedSection).findByRole('button', { name: /日本の首都を調べてください/ });
    fireEvent.click(card);

    // The composed body leads; the source card sits below it as the
    // evidence, and the raw envelope JSON never leaks into the view.
    const resultHeading = await screen.findByRole('heading', { name: '日本の首都を調べてください' });
    expect(resultHeading).toBeTruthy();
    expect(screen.getByText(/日本の首都は東京です/)).toBeTruthy();
    expect(screen.getByText('首都 – Wikipedia')).toBeTruthy();
    expect(document.body.textContent).not.toContain('agent-answer');
  });

  it('labels an evidence-only result as evidence, never as the answer (answer composition, 2026-12-09)', async () => {
    loadCheckpointsFromIndexedDB.mockResolvedValueOnce([
      {
        checkpointId: 'run-evidence-runs-v1', taskId: 'run-evidence', executionId: 'agent-run', version: 1,
        status: 'completed', title: '富士山の標高を調べてください',
        artifact: JSON.stringify({
          provider: 'tavily', resultKind: 'evidence-only', title: '富士山の標高を調べてください',
          sources: [{ title: '富士山の標高', url: 'https://example.jp/fuji', domain: 'example.jp', excerpt: '標高は3,776m。' }],
        }),
        createdAt: new Date(2026, 11, 9, 11, 0).getTime(),
      },
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    const savedSection = screen.getByRole('heading', { name: 'この端末に保存した結果' }).closest('section') as HTMLElement;
    const card = await within(savedSection).findByRole('button', { name: /富士山の標高を調べてください/ });
    fireEvent.click(card);

    expect(await screen.findByText(/答えの文章を作成できなかったため、集めた出典のみを表示しています/)).toBeTruthy();
    expect(screen.getByText('富士山の標高')).toBeTruthy();
  });
});

describe('plan retention (adjudication 2026-11-29)', () => {
  const storedPlan = (expiresAt: string): StoredAgentPlan => buildStoredAgentPlan({
    runId: 'run-test-1',
    goal: '文書案を作ってください',
    planToken: 'signed-plan-token',
    expiresAt,
    selectedTool: 'document_generator',
    params: { content: '文書案を作ってください' },
    steps: [{ toolName: 'document_generator', params: { content: '文書案を作ってください' } }],
    plan: [{ id: 'task-1', title: 'Goal analysis' }],
  }, Date.now());

  it('stores the plan on-device and addresses it in the URL when a plan is created', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    fireEvent.click(screen.getByRole('button', { name: '実行計画を作る' }));
    await screen.findByText('まだ実行していません · 承認待ち');

    expect(planStoreMocks.writeAgentPlanIdToUrl).toHaveBeenCalledWith('run-test-1');
    expect(planStoreMocks.saveAgentPlanToIndexedDB).toHaveBeenCalledTimes(1);
    const saved = planStoreMocks.saveAgentPlanToIndexedDB.mock.calls[0]?.[0] as StoredAgentPlan;
    expect(saved.planId).toBe('run-test-1');
    expect(saved.planToken).toBe('signed-plan-token');
    expect(saved.stepStates).toHaveLength(1);
    expect(saved.stepStates[0]?.status).toBe('pending');
    expect(saved.stepStates[0]?.inputHash).toMatch(/^[0-9a-f]{8}$/);
  });

  it('restores an awaiting-approval plan from the URL without re-planning', async () => {
    planStoreMocks.readAgentPlanIdFromUrl.mockReturnValue('run-test-1');
    planStoreMocks.loadAgentPlanFromIndexedDB.mockResolvedValue(
      storedPlan(new Date(Date.now() + 60_000).toISOString()),
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('まだ実行していません · 承認待ち');
    expect(screen.getByText('承認待ちの計画を復元しました。内容を確認して承認してください。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '承認して実行' })).toBeTruthy();
    // No re-plan: the plan endpoint was never called.
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/agent/v3/plan')).toBe(false);
  });

  it('discards a stored plan whose approval window has lapsed', async () => {
    planStoreMocks.readAgentPlanIdFromUrl.mockReturnValue('run-test-1');
    planStoreMocks.loadAgentPlanFromIndexedDB.mockResolvedValue(
      storedPlan(new Date(Date.now() - 60_000).toISOString()),
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText(/保存されていた計画は承認期限が切れていたため破棄しました/);
    expect(planStoreMocks.clearAgentPlanFromIndexedDB).toHaveBeenCalled();
    expect(planStoreMocks.writeAgentPlanIdToUrl).toHaveBeenCalledWith(null);
    expect(screen.queryByText('まだ実行していません · 承認待ち')).toBeNull();
  });
});

describe('agent screen guidance (weekly inspection 2026-11-30, defect #3)', () => {
  it('lists what can be delegated and fills the goal from an example without sending anything', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');

    const guide = screen.getByLabelText('何を頼めるか');
    expect(guide.textContent).toContain('出典つきで調べる');
    expect(guide.textContent).toContain('資料の食い違いを見つける');
    expect(guide.textContent).toContain('表を集計・分類する');
    expect(guide.textContent).toContain('調べて文書にまとめる');
    expect(guide.textContent).toContain('プログラムを書く・直す');

    const example = screen.getByRole('button', { name: /タップして入力：年金の支給開始年齢/ });
    fireEvent.click(example);
    expect((screen.getByLabelText('任せたいこと') as HTMLTextAreaElement).value)
      .toBe('年金の支給開始年齢の最新の制度を調べて、出典つきでまとめてください');
    // Filling the goal never creates a plan by itself.
    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/agent/v3/plan')).toBe(false);
  });

  it('names the reason next to the plan button for the empty goal and for an existing plan', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agent/v3/status') return json(readyStatus());
      if (url === '/api/agent/v3/plan') return json(planResponse(), 201);
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentWorkspaceView />);
    await screen.findByText('エージェントを利用できます');
    // Empty goal: the button is disabled and says why, right under it.
    const planButton = screen.getByRole('button', { name: '実行計画を作る' }) as HTMLButtonElement;
    expect(planButton.disabled).toBe(true);
    expect(screen.getByText('「任せたいこと」を書くと、このボタンを押せます。')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('任せたいこと'), { target: { value: '文書案を作ってください' } });
    expect(planButton.disabled).toBe(false);
    expect(screen.queryByText('「任せたいこと」を書くと、このボタンを押せます。')).toBeNull();

    fireEvent.click(planButton);
    await screen.findByText('まだ実行していません · 承認待ち');
    // A plan is on screen: the reason changes to the plan's presence.
    expect(planButton.disabled).toBe(true);
    expect(screen.getByText('計画が表示されています。作り直すときは「計画をやめる」を押してください。')).toBeTruthy();
  });
});

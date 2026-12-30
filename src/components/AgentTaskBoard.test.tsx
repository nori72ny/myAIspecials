import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AgentTaskBoard from './AgentTaskBoard';
import { setSessionCredential } from '../security/sessionCredentials';

const { loadCheckpointsFromIndexedDB } = vi.hoisted(() => ({
  loadCheckpointsFromIndexedDB: vi.fn(async () => [] as unknown[]),
}));

vi.mock('../agent/indexedDbCheckpointStore', () => ({
  loadCheckpointsFromIndexedDB,
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

afterEach(() => {
  cleanup();
  setSessionCredential('admin', '');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const iso = (ms: number) => new Date(ms).toISOString();

function runView(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    runId: 'run-board-1',
    status: 'held',
    goal: '調査レポートを作ってください',
    plan: [
      { toolName: 'web_search_grounding', params: { query: '調査' }, dependsOn: [] },
      { toolName: 'document_generator', params: { content: '本文' }, dependsOn: [0] },
    ],
    planDigest: 'digest-1',
    stepsState: [
      { id: 'task-1', status: 'completed', attempts: 1 },
      { id: 'task-2', status: 'queued', attempts: 0 },
    ],
    parentRunId: null,
    priority: 0,
    hold: {
      reason: 'quota_exhausted',
      resumeCondition: { kind: 'quota_reset', provider: 'tavily', resetAt: now + 3_600_000 },
      heldSince: now - 3_600_000,
      resumeAttempts: 0,
    },
    quotaLedger: {},
    createdAt: iso(now - 7_200_000),
    updatedAt: iso(now - 3_600_000),
    expiresAt: iso(now + 7 * 86_400_000),
    ...overrides,
  };
}

describe('AgentTaskBoard', () => {
  it('does not fetch on mount when neither a credential nor a plan exists', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('must not be called'); });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard />);
    // 見出しは正本のウェイト階層（700まで）に従う（K-08）。
    expect(screen.getByRole('heading', { name: 'これまでの作業' }).className).not.toContain('font-black');
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));

    expect(await screen.findByText(/上の画面で計画を作ると、ここに表示されます/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a settings button with the no-credential result instead of a bare line (Q6-05)', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('must not be called'); });
    vi.stubGlobal('fetch', fetchMock);
    const onOpenSettings = vi.fn();
    render(<AgentTaskBoard onOpenSettings={onOpenSettings} />);
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));
    const button = await screen.findByTestId('origin-board-open-settings');
    expect(button.textContent).toBe('設定を開く');
    fireEvent.click(button);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledWith('admin');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists runs in the four groups with plain-language held details for the operator', async () => {
    const now = Date.now();
    const runs = [
      runView({ runId: 'run-board-await', status: 'awaiting_approval', goal: '承認待ちの仕事', hold: null }),
      runView({
        runId: 'run-board-run',
        status: 'running',
        goal: '実行中の仕事',
        hold: null,
        stepsState: [
          { id: 'task-1', status: 'completed', attempts: 1 },
          { id: 'task-2', status: 'running', attempts: 1 },
        ],
      }),
      runView({}),
      runView({ runId: 'run-board-done', status: 'completed', goal: '完了した仕事', hold: null, createdAt: iso(now - 90_000) }),
      runView({ runId: 'run-board-failed', status: 'failed', goal: '失敗した仕事', hold: null }),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs')) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-key');
        return json({ ok: true, protocolVersion: 3, runs, freeOnly: true, costUsd: 0, paidFallbackUsed: false });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard />);
    setSessionCredential('admin', 'owner-key');
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));

    expect(await screen.findByRole('heading', { name: /承認待ち/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /実行中/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /保留中/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /完了・終了/ })).toBeTruthy();
    // Held row: reason and resume condition in plain words, with step
    // progress — and no internal codes or provider ids.
    const heldRow = screen.getByText('調査レポートを作ってください').closest('article');
    expect(heldRow?.textContent).toContain('保留中');
    expect(heldRow?.textContent).toContain('ステップ 1/2');
    expect(heldRow?.textContent).toContain('無料枠の回復待ち');
    expect(heldRow?.textContent).toContain('無料枠の回復後に再開できます');
    expect(heldRow?.textContent).not.toContain('quota_exhausted');
    expect(heldRow?.textContent).not.toContain('tavily');
    const runningRow = screen.getByText('実行中の仕事').closest('article');
    expect(runningRow?.textContent).toContain('ステップ 1/2');
  });

  it('auto-loads runs once when a browser plan token is available', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input).startsWith('/api/agent/v3/runs?')).toBe(true);
      expect(new Headers(init?.headers).get('x-agent-plan-token')).toBe('plan-token-1');
      return json({ ok: true, runs: [runView({})] });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="plan-token-1" />);

    expect(await screen.findByText('調査レポートを作ってください')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports honestly when the run store is unavailable', async () => {
    const fetchMock = vi.fn(async () => json({ ok: false, code: 'AGENT_RUN_STORE_UNAVAILABLE' }, 503));
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="plan-token-1" />);

    expect(await screen.findByText('作業の記録を今は利用できません。')).toBeTruthy();
  });

  it('shows step details and the one-at-a-time write note for a queued write plan', async () => {
    const queued = runView({
      status: 'queued',
      hold: null,
      plan: [
        { toolName: 'web_search_grounding', params: { query: '調査' }, dependsOn: [] },
        { toolName: 'file_writer', params: { path: 'artifacts/a.md', content: 'x' }, dependsOn: [0] },
      ],
    });
    const fetchMock = vi.fn(async () => json({ ok: true, runs: [queued] }));
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="plan-token-1" />);
    await screen.findByText('調査レポートを作ってください');
    fireEvent.click(screen.getByRole('button', { name: '詳細' }));

    expect(await screen.findByText(/1\. ウェブで調べる/)).toBeTruthy();
    expect(screen.getByText(/2\. ファイルを作る・直す/)).toBeTruthy();
    expect(screen.getByText(/書き込みと重ならないよう、1件ずつ順番に実行されます/)).toBeTruthy();
  });

  it('shows the pages a research step saw, its query, and step durations in the detail (live view)', async () => {
    const researched = runView({
      status: 'completed',
      hold: null,
      stepsState: [
        {
          id: 'task-1', status: 'completed', attempts: 1,
          liveDetail: {
            startedAt: 1_000_000,
            finishedAt: 1_065_000,
            query: '富士山の標高',
            sources: [
              { title: '富士山について - 国土地理院', url: 'https://www.gsi.go.jp/fuji', domain: 'gsi.go.jp', excerpt: '標高は3,776mです。' },
              { title: '安全でないリンク', url: 'javascript:alert(1)', domain: 'evil.example' },
            ],
          },
        },
        { id: 'task-2', status: 'completed', attempts: 1 },
      ],
    });
    const fetchMock = vi.fn(async () => json({ ok: true, runs: [researched] }));
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="plan-token-1" />);
    await screen.findByText('調査レポートを作ってください');
    fireEvent.click(screen.getByRole('button', { name: '詳細' }));

    const article = screen.getByText('調査レポートを作ってください').closest('article');
    // 所要時間（65秒 → 1分5秒）と、実際に投げた検索文。
    expect(article?.textContent).toContain('1分5秒');
    expect(article?.textContent).toContain('「富士山の標高」で調べました');
    // 出典はタイトル＋ドメインで出し、安全なURLだけリンクにする。
    const link = screen.getByRole('link', { name: '富士山について - 国土地理院' });
    expect(link.getAttribute('href')).toBe('https://www.gsi.go.jp/fuji');
    expect(article?.textContent).toContain('gsi.go.jp');
    expect(screen.queryByRole('link', { name: '安全でないリンク' })).toBeNull();
    expect(article?.textContent).toContain('安全でないリンク');
    // 内部の語彙は出さない。
    expect(article?.textContent).not.toContain('liveDetail');
    expect(article?.textContent).not.toContain('web_search_grounding');
  });

  it('quietly refreshes the list while an active run is shown, and stops once it is terminal', async () => {
    const running = runView({
      status: 'running',
      hold: null,
      stepsState: [
        { id: 'task-1', status: 'completed', attempts: 1 },
        { id: 'task-2', status: 'running', attempts: 1 },
      ],
    });
    const completed = runView({
      status: 'completed',
      hold: null,
      stepsState: [
        { id: 'task-1', status: 'completed', attempts: 1 },
        { id: 'task-2', status: 'completed', attempts: 1 },
      ],
    });
    let listCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs?')) {
        listCalls += 1;
        return json({ ok: true, runs: [listCalls === 1 ? running : completed] });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    vi.useFakeTimers();
    try {
      render(<AgentTaskBoard browserPlanToken="plan-token-1" />);
      await act(async () => { });
      expect(screen.getByText('調査レポートを作ってください')).toBeTruthy();
      expect(listCalls).toBe(1);
      // 15秒経つまでは再取得しない。
      await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
      expect(listCalls).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(listCalls).toBe(2);
      const article = screen.getByText('調査レポートを作ってください').closest('article');
      expect(article?.textContent).toContain('完了');
      expect(article?.textContent).toContain('ステップ 2/2');
      // 終端になったら、それ以上は再取得しない。
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(listCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a queued run after an inline confirmation and reloads the list', async () => {
    const queued = runView({ status: 'queued', hold: null });
    const cancelled = runView({ status: 'cancelled', hold: null });
    let listCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs?')) {
        listCalls += 1;
        return json({ ok: true, runs: [listCalls === 1 ? queued : cancelled] });
      }
      if (url === '/api/agent/v3/runs/run-board-1/cancel') {
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-key');
        return json({ ok: true, runId: 'run-board-1', cancellation: 'run-record' });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard />);
    setSessionCredential('admin', 'owner-key');
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));
    await screen.findByText('調査レポートを作ってください');

    fireEvent.click(screen.getByRole('button', { name: '取り消す' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '本当に取り消す' })); });

    await waitFor(() => expect(screen.getByText('取り消し済み')).toBeTruthy());
    expect(listCalls).toBe(2);
  });

  it('re-drives an orphaned queued run when the operator explicitly loads the board (PR-D3)', async () => {
    const queued = runView({
      status: 'queued',
      hold: null,
      stepsState: [
        { id: 'task-1', status: 'completed', attempts: 1 },
        { id: 'task-2', status: 'queued', attempts: 0 },
      ],
    });
    const completed = runView({
      status: 'completed',
      hold: null,
      stepsState: [
        { id: 'task-1', status: 'completed', attempts: 1 },
        { id: 'task-2', status: 'completed', attempts: 1 },
      ],
    });
    let listCalls = 0;
    let advanceCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs?')) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-key');
        listCalls += 1;
        return json({ ok: true, runs: [listCalls === 1 ? queued : completed] });
      }
      if (url === '/api/agent/v3/runs/run-board-1/advance') {
        // The operator binding rides on the Bearer header; the body
        // carries no plan token.
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer owner-key');
        expect(JSON.parse(String(init?.body))).toEqual({});
        advanceCalls += 1;
        if (advanceCalls === 1) return json({ ok: true, runId: 'run-board-1', status: 'running', advanced: true }, 202);
        return json({ ok: true, runId: 'run-board-1', status: 'completed', run: completed });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard />);
    setSessionCredential('admin', 'owner-key');
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));

    expect(await screen.findByText('実行待ち')).toBeTruthy();
    // The bounded loop drives through the 202 and, once the run
    // completes, the board reloads so the row lands in the done group.
    expect(await screen.findByText('完了', {}, { timeout: 5000 })).toBeTruthy();
    expect(advanceCalls).toBe(2);
    expect(listCalls).toBe(2);
  });

  it('never drives runs for a browser-bound load, even when a queued run is listed', async () => {
    const queued = runView({ status: 'queued', hold: null });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [queued] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="plan-token-1" />);
    await screen.findByText('調査レポートを作ってください');
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not drive held runs on an operator load — they need the resume flow (design §8)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs?')) return json({ ok: true, runs: [runView({})] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard />);
    setSessionCredential('admin', 'owner-key');
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));
    await screen.findByText('調査レポートを作ってください');
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('resumes a held run in browser mode: re-plan diff, fresh approval, confirm with the original token', async () => {
    const held = runView({});
    const queued = runView({ status: 'queued', hold: null });
    let listCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/agent/v3/runs?')) {
        expect(new Headers(init?.headers).get('x-agent-plan-token')).toBe('original-token');
        listCalls += 1;
        return json({ ok: true, runs: [listCalls === 1 ? held : queued] });
      }
      if (url === '/api/agent/v3/runs/run-board-1/resume') {
        expect(JSON.parse(String(init?.body))).toEqual({ planToken: 'original-token' });
        return json({
          ok: true,
          runId: 'run-board-1',
          status: 'awaiting_approval',
          resumed: true,
          planToken: 'fresh-token',
          planExpiresAt: iso(Date.now() + 600_000),
          planChanged: true,
          planDiff: {
            changed: true,
            previousStepCount: 2,
            nextStepCount: 3,
            steps: [
              { index: 0, change: 'unchanged', toolName: 'web_search_grounding', previousToolName: 'web_search_grounding', paramsChanged: false },
              { index: 1, change: 'unchanged', toolName: 'document_generator', previousToolName: 'document_generator', paramsChanged: false },
              { index: 2, change: 'added', toolName: 'verification_runner', previousToolName: null, paramsChanged: false },
            ],
          },
          steps: [
            { toolName: 'web_search_grounding', reasonCode: 'research', params: { query: '調査' } },
            { toolName: 'document_generator', reasonCode: 'draft', params: { content: '本文' } },
            { toolName: 'verification_runner', reasonCode: 'verify', params: { kind: 'test' } },
          ],
          plan: [
            { id: 'task-1', title: 'ウェブで調べる' },
            { id: 'task-2', title: '文書を作る' },
            { id: 'task-3', title: '確認する' },
          ],
        });
      }
      if (url === '/api/owner/session/status') {
        return json({ ok: true, authenticated: true, csrfToken: 'owner-csrf-board' });
      }
      if (url === '/api/agent/v3/browser-approval') {
        expect(new Headers(init?.headers).get('x-origin-csrf')).toBe('owner-csrf-board');
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ runId: 'run-board-1', planToken: 'fresh-token', confirm: true });
        expect(Array.isArray(body.steps)).toBe(true);
        return json({ ok: true, approvalToken: 'approval-token-1' }, 201);
      }
      if (url === '/api/agent/v3/runs/run-board-1/resume/confirm') {
        // Record access stays bound to the ORIGINAL plan capability; the
        // fresh token is for approval only (PR 1-C contract).
        expect(JSON.parse(String(init?.body))).toEqual({ planToken: 'original-token', approvalToken: 'approval-token-1' });
        return json({ ok: true, runId: 'run-board-1', status: 'queued', confirmed: true });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="original-token" />);
    await screen.findByText('調査レポートを作ってください');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '再開する' })); });
    expect(await screen.findByText('計画が前回から変わっています。内容を確認してから承認してください。')).toBeTruthy();
    expect(screen.getByText('追加: テストと動作確認')).toBeTruthy();
    expect(screen.getByText('再開には新しい承認が必要です。承認すると、この仕事は実行待ちに入ります。やめた場合、この仕事は「承認待ち」のまま残ります。')).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '承認して再開する' })); });
    await waitFor(() => expect(screen.getByText('実行待ち')).toBeTruthy());
    expect(listCalls).toBe(2);
  });

  it('shows the neutral no-authority guidance from the start when neither a credential nor a plan exists (Q7-01)', () => {
    const fetchMock = vi.fn(async () => { throw new Error('must not be called'); });
    vi.stubGlobal('fetch', fetchMock);
    const onOpenSettings = vi.fn();

    render(<AgentTaskBoard onOpenSettings={onOpenSettings} />);

    expect(screen.getByText('上の画面で計画を作ると、ここに表示されます。管理者として作成した作業は、設定の「管理者キー」でキーを入力すると表示できます。')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByTestId('origin-board-open-settings'));
    expect(onOpenSettings).toHaveBeenCalledWith('admin');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a rejected browser plan token on the automatic load as the neutral empty state, never a red error (Q7-01)', async () => {
    const fetchMock = vi.fn(async () => json({ ok: false, code: 'UNAUTHORIZED' }, 403));
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard browserPlanToken="plan-token-1" />);

    expect(await screen.findByText('表示できる作業はありません。')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/作業を表示できませんでした/)).toBeNull();
  });

  it('keeps the red alert for an operator key the server rejects after an explicit load (Q7-01)', async () => {
    setSessionCredential('admin', 'wrong-key');
    const fetchMock = vi.fn(async () => json({ ok: false, code: 'UNAUTHORIZED' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    render(<AgentTaskBoard />);
    fireEvent.click(screen.getByRole('button', { name: '作業を表示' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/認証できませんでした。入力したキーを確認してください/)).toBeTruthy();
  });

  it('lists a result saved on this device even with no server auth (audit 2026-12-07)', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('must not be called'); });
    vi.stubGlobal('fetch', fetchMock);
    loadCheckpointsFromIndexedDB.mockResolvedValue([{
      checkpointId: 'run-local-1-runs-v1',
      taskId: 'run-local-1',
      executionId: 'agent-run',
      version: 1,
      status: 'completed',
      artifact: JSON.stringify({ kind: 'document', format: 'markdown', content: '## 結論\n受給開始は原則65歳です。' }),
      createdAt: Date.now(),
      title: '年金制度について調べて、要点を整理してください',
    }]);

    render(<AgentTaskBoard />);

    expect(await screen.findByText('年金制度について調べて、要点を整理してください')).toBeTruthy();
    expect(screen.getByText(/この端末に保存した結果/)).toBeTruthy();
    expect(screen.queryByText('表示できる作業はありません。')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /年金制度について調べて/ }));
    expect(await screen.findByText(/受給開始は原則65歳です/)).toBeTruthy();
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OrinPanel, { type OrinPanelProps } from './OrinPanel';
import { setSessionCredential } from '../security/sessionCredentials';
import { clearOrinAiNewsCache } from './orinAiNews';
import { refreshVoiceOutputAvailability } from '../voice/voiceOutputAvailability';

const baseProps: OrinPanelProps = {
  open: true,
  language: 'ja',
  foregroundItems: [],
  agentFallbackItem: null,
  lastCompletedChat: null,
  lastCompletedAgent: null,
  queuedRequests: [],
  onClose: vi.fn(),
};

function renderPanel(overrides: Partial<OrinPanelProps> = {}) {
  return render(<OrinPanel {...baseProps} {...overrides} />);
}

function stubFetch(handler: (url: string) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => handler(String(input))));
}

function runsResponse(runs: unknown[]) {
  return new Response(JSON.stringify({ ok: true, runs }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionCredential('admin', '');
  clearOrinAiNewsCache();
});

describe('OrinPanel (panel design 2026-11-24, expansion 2026-11-25)', () => {
  it('shows the profile header with the name "ピクセル" and the two labelled tabs (C-5)', () => {
    renderPanel();
    const panel = screen.getByTestId('origin-orin-panel');
    expect(within(panel).getByTestId('origin-orin-profile-name').textContent).toBe('ピクセル / Pixel');
    // 呼びかけ主表示（2026-12-24表示不足是正）: 開始・終了の両方を
    // パネルで明示し、旧呼びかけは補助表記に留める。
    expect(within(panel).getByTestId('origin-orin-voice-guide').textContent)
      .toBe('声では、呼びかけ待受ONで「ハイ、ピクセル」と言うと開始、会話中は「バイバイ、ピクセル」で終了できます（「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます）。');
    // タブはアイコン＋短い文字ラベルの併記（デザイン是正 C-5）。
    // 可視ラベルが accessible name と一致する。
    const workTab = within(panel).getByTestId('origin-orin-panel-tab-work');
    expect(workTab.getAttribute('aria-label')).toBe('作業状況');
    expect(workTab.getAttribute('title')).toBe('作業状況');
    expect(within(workTab).getByText('作業状況')).toBeTruthy();
    const featuresTab = within(panel).getByTestId('origin-orin-panel-tab-features');
    expect(featuresTab.getAttribute('aria-label')).toBe('できること');
    expect(featuresTab.getAttribute('title')).toBe('できること');
    expect(within(featuresTab).getByText('できること')).toBeTruthy();
    expect(within(panel).getByTestId('origin-orin-panel-tab-indicator')).toBeTruthy();
  });

  it('shows marosuke as the profile art with no old-cat season figure (2026-12-24 default switch)', () => {
    renderPanel();
    const panel = screen.getByTestId('origin-orin-panel');
    expect(within(panel).getByTestId('marosuke-character')).toBeTruthy();
    expect(within(panel).queryByTestId('origin-cat-state')).toBeNull();
    expect(within(panel).queryByTestId('origin-orin-profile-season')).toBeNull();
  });

  it('slides the tab page from the side of the tab being opened (direction by tab index)', () => {
    const { container } = renderPanel();
    fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
    expect(container.querySelector('.origin-orin-panel__page--from-right')).not.toBeNull();
    fireEvent.click(screen.getByTestId('origin-orin-panel-tab-work'));
    expect(container.querySelector('.origin-orin-panel__page--from-left')).not.toBeNull();
  });

  it('marks the panel work-empty for the sheet treatment below 1024px', () => {
    renderPanel();
    // While the work tab is empty, the full-screen form below
    // 1024px becomes a content-height sheet over the scrim
    // (origin-top-ui.css keys that treatment off this class).
    // At 1024px and up the class carries no geometry: the rail
    // background always spans the full height (owner instruction,
    // 2026-11-25 — the rail must not look cut off partway down).
    expect(screen.getByTestId('origin-orin-panel').className).toContain('origin-orin-panel--work-empty');
    fireEvent.click(screen.getByTestId('origin-orin-panel-empty-guide'));
    expect(screen.getByTestId('origin-orin-panel').className).not.toContain('origin-orin-panel--work-empty');
  });

  it('guides from the empty work state into the features tab (K-23)', () => {
    renderPanel();
    fireEvent.click(screen.getByTestId('origin-orin-panel-empty-guide'));
    expect(screen.getByTestId('origin-orin-panel-features')).toBeTruthy();
    expect(screen.getByTestId('origin-orin-panel-tab-features').getAttribute('aria-selected')).toBe('true');
  });

  it('shows the plain empty line when nothing is in progress', () => {
    renderPanel();
    expect(screen.getByTestId('origin-orin-panel-empty').textContent).toBe('いまは作業していません');
  });

  it('offers three next actions in the empty work state (C-1)', () => {
    const onClose = vi.fn();
    const onOpenAgent = vi.fn();
    const onOpenCoding = vi.fn();
    const onOpenCreative = vi.fn();
    renderPanel({ onClose, onOpenAgent, onOpenCoding, onOpenCreative });
    expect(screen.getByTestId('origin-orin-panel-empty-action-agent').textContent).toBe('ピクセルにおまかせ');
    expect(screen.getByTestId('origin-orin-panel-empty-action-coding').textContent).toBe('コードを書く・直す');
    expect(screen.getByTestId('origin-orin-panel-empty-action-creative').textContent).toBe('カード・ポスターを作る');
    fireEvent.click(screen.getByTestId('origin-orin-panel-empty-action-coding'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenCoding).toHaveBeenCalledTimes(1);
  });

  it('shows only the empty actions whose screen can open (C-1)', () => {
    renderPanel({ onOpenAgent: vi.fn() });
    expect(screen.getByTestId('origin-orin-panel-empty-action-agent')).toBeTruthy();
    expect(screen.queryByTestId('origin-orin-panel-empty-action-coding')).toBeNull();
    expect(screen.queryByTestId('origin-orin-panel-empty-action-creative')).toBeNull();
  });

  it('lists foreground work as active and queued requests as waiting, without percentages', () => {
    renderPanel({
      foregroundItems: [{ id: 'chat', title: '回答を準備しています', meta: '出典2件' }],
      queuedRequests: [{ id: 'q1', summary: 'あとで送る質問' }],
    });
    const work = screen.getByTestId('origin-orin-panel-work');
    expect(work.textContent).toContain('作業中');
    expect(work.textContent).toContain('回答を準備しています');
    expect(work.textContent).toContain('未対応');
    expect(work.textContent).toContain('あとで送る質問');
    expect(work.textContent).toContain('送信待ち');
    expect(work.textContent).not.toContain('%');
  });

  it('falls back to the shared agent summary (with steps) when the runs list cannot be read', () => {
    renderPanel({
      agentFallbackItem: {
        title: '文書を作る',
        currentStep: 2,
        totalSteps: 3,
        steps: [
          { title: 'ウェブで調べる', status: 'completed' },
          { title: '文書を作る', status: 'running' },
          { title: 'テストと動作確認', status: 'queued' },
        ],
      },
      onOpenAgent: vi.fn(),
    });
    const work = screen.getByTestId('origin-orin-panel-work');
    expect(work.textContent).toContain('33%（3ステップ中 1つ完了）');
    fireEvent.click(within(work).getByRole('button', { name: 'ステップを見る' }));
    const steps = within(work).getByTestId('origin-orin-panel-steps');
    expect(steps.textContent).toContain('ウェブで調べる');
    expect(steps.textContent).toContain('実行中');
    expect(steps.textContent).toContain('まだ');
    expect(within(work).getByTestId('origin-orin-panel-agent-link')).toBeTruthy();
  });

  it('renders runs from the list API into the four groups with honest progress', async () => {
    setSessionCredential('admin', 'test-credential');
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    stubFetch((url) => {
      if (url.includes('/api/agent/v3/runs')) {
        return runsResponse([
          {
            runId: 'run-active', status: 'running', goal: '競合を調べてまとめる',
            plan: [{ toolName: 'web_search_grounding' }, { toolName: 'document_generator' }, { toolName: 'verification_runner' }, { toolName: 'file_writer' }],
            stepsState: [
              { id: 's0', status: 'completed' }, { id: 's1', status: 'completed' },
              { id: 's2', status: 'completed' }, { id: 's3', status: 'running' },
            ],
            hold: null, createdAt: iso(now - 3600_000), updatedAt: iso(now),
          },
          {
            runId: 'run-approval', status: 'awaiting_approval', goal: '資料を作る',
            plan: [{ toolName: 'document_generator' }],
            stepsState: [{ id: 's0', status: 'queued' }],
            hold: null, createdAt: iso(now - 1800_000), updatedAt: iso(now),
          },
          {
            runId: 'run-held', status: 'held', goal: '大きな調査',
            plan: [{ toolName: 'web_search_grounding' }, { toolName: 'document_generator' }],
            stepsState: [{ id: 's0', status: 'completed' }, { id: 's1', status: 'queued' }],
            hold: { reason: 'quota_exhausted', resumeCondition: { kind: 'quota_reset' } },
            createdAt: iso(now - 7200_000), updatedAt: iso(now),
          },
          {
            runId: 'run-done', status: 'completed', goal: '終わった依頼',
            plan: [{ toolName: 'web_search_grounding' }],
            stepsState: [{ id: 's0', status: 'completed' }],
            hold: null, createdAt: iso(now - 3600_000), updatedAt: iso(now - 600_000),
          },
        ]);
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    renderPanel({ onOpenAgent: vi.fn() });
    const work = await screen.findByTestId('origin-orin-panel-work');
    await waitFor(() => expect(work.textContent).toContain('競合を調べてまとめる'));
    // 作業中：%は n/m 併記
    expect(work.textContent).toContain('75%（4ステップ中 3つ完了）');
    // 未対応：承認待ちに%は付けない
    expect(work.textContent).toContain('計画の確認待ちです');
    expect(work.textContent).not.toContain('ステップ中 0つ完了');
    // 止まっています：held の平易な1行と停止時点の%
    expect(work.textContent).toContain('混み合っているため一時停止中です。自動で再開します');
    expect(work.textContent).toContain('50%（2ステップ中 1つ完了）');
    // 完了
    expect(work.textContent).toContain('終わった依頼');
    expect(work.textContent).toContain('100%（1ステップ中 1つ完了）');
  });

  it('switches to the features tab with honest statuses (fail closed without health proof)', async () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    renderPanel({ onOpenAgent: vi.fn(), onOpenCoding: vi.fn() });
    fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
    const features = screen.getByTestId('origin-orin-panel-features');
    expect(features.textContent).toContain('チャットで質問する');
    // 拡張設計 §6.3：状態ラベルは例外（partial / preparing）だけに付け、
    // ready の行には付けない（全行への「使えます」反復は廃止）。
    // 資料は週次第3回 欠陥#7（2026-12-07）で ready に統一されたため、
    // ラベルは付かない。「資料を作る一部使えます」の連結は消える。
    expect(within(features).queryByTestId('origin-orin-panel-feature-status-documents')).toBeNull();
    expect(within(features).getByTestId('origin-orin-panel-feature-status-read-aloud').textContent).toBe('準備中');
    expect(within(features).queryByTestId('origin-orin-panel-feature-status-agent')).toBeNull();
    expect(within(features).queryByTestId('origin-orin-panel-feature-status-chat')).toBeNull();
    // 準備中の項目はボタンにしない
    expect(within(features).getByTestId('origin-orin-panel-feature-read-aloud').tagName).toBe('DIV');
    expect(within(features).getByTestId('origin-orin-panel-feature-agent').tagName).toBe('BUTTON');
  });

  it('shows every feature description in full: the description rule carries no line clamp (DR-P86, register §103)', async () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    renderPanel({ onOpenAgent: vi.fn(), onOpenCoding: vi.fn() });
    fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
    const features = screen.getByTestId('origin-orin-panel-features');
    // The longest catalog description rendered here must be present
    // whole in the DOM (the clamp used to cut it visually with no
    // way to read on).
    expect(features.textContent).toContain('メール・予定表などとの連携は、土台の準備までで本番ではまだ動いていません');
    // And the stylesheet must not clamp it back: the rule for the
    // description element carries no line-clamp declaration at all.
    const topUi = readFileSync(resolve(process.cwd(), 'src/origin-top-ui.css'), 'utf8');
    // Anchor at the line start: the `.is-preparing ... .origin-orin-panel__feature-desc`
    // rule also ends with this selector and must not be the one matched.
    const rule = topUi.match(/^\.origin-orin-panel__feature-desc\s*\{([^}]*)\}/m);
    expect(rule).not.toBeNull();
    expect(rule![1]).not.toContain('line-clamp');
  });

  it('routes 資料を作る to the chat draft entrance instead of only closing (Q7-02)', async () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const onClose = vi.fn();
    const onOpenDocuments = vi.fn();
    renderPanel({ onClose, onOpenDocuments });
    fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
    const features = screen.getByTestId('origin-orin-panel-features');
    const row = within(features).getByTestId('origin-orin-panel-feature-documents');
    expect(row.tagName).toBe('BUTTON');
    fireEvent.click(row);
    // 外部検査P0（2026-12-16）：下書きはファイル生成経路に入る
    // 依頼文＋項目テンプレート（相談の一文ではない）。
    expect(onOpenDocuments).toHaveBeenCalledTimes(1);
    const draft = onOpenDocuments.mock.calls[0][0] as string;
    expect(draft).toContain('企画資料を作成し、PPTXファイルで渡してください');
    expect(draft).toContain('テーマ：');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not render 資料を作る as a button when no documents entrance is wired (Q7-02)', async () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    renderPanel({ onOpenAgent: vi.fn() });
    fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
    const features = screen.getByTestId('origin-orin-panel-features');
    expect(within(features).getByTestId('origin-orin-panel-feature-documents').tagName).toBe('DIV');
  });

  it('closes on Escape and on the back control', () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('origin-orin-panel-back'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('labels the single foreground completion as the latest one only (Q9-03, list unavailable)', () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    renderPanel({ lastCompletedChat: { label: '質問への回答', at: Date.now() } });
    const work = screen.getByTestId('origin-orin-panel-work');
    // 件数は表示している行の数。前景の完了は直近の1件だけが保持
    // される設計で、行の側がその範囲を明示する（Q9-03）。
    expect(work.textContent).toContain('完了（1件）');
    expect(work.textContent).toContain('質問への回答');
    expect(work.textContent).toContain('直近の完了');
    expect(work.textContent).toContain('終わった作業は、最新の1件だけを表示しています');
  });

  it('marks the chat completion row as latest-only next to finished runs (Q9-03)', async () => {
    setSessionCredential('admin', 'test-credential');
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    stubFetch((url) => {
      if (url.includes('/api/agent/v3/runs')) {
        return runsResponse([
          {
            runId: 'run-done', status: 'completed', goal: '終わった依頼',
            plan: [{ toolName: 'web_search_grounding' }],
            stepsState: [{ id: 's0', status: 'completed' }],
            hold: null, createdAt: iso(now - 3600_000), updatedAt: iso(now - 600_000),
          },
        ]);
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    renderPanel({ lastCompletedChat: { label: '質問への回答', at: now } });
    const work = await screen.findByTestId('origin-orin-panel-work');
    await waitFor(() => expect(work.textContent).toContain('終わった依頼'));
    // 表示行は2行（終わったエージェント依頼＋直近のチャット完了）。
    expect(work.textContent).toContain('完了（2件）');
    expect(work.textContent).toContain('直近の完了');
    expect(work.textContent).toContain('チャット・画像の完了は、最新の1件だけを表示しています');
  });

  it('shows the local agent completion next to finished runs when no run covers it (audit ⑧)', async () => {
    setSessionCredential('admin', 'test-credential');
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    stubFetch((url) => {
      if (url.includes('/api/agent/v3/runs')) {
        return runsResponse([
          {
            runId: 'run-old', status: 'completed', goal: '前に終わった依頼',
            plan: [{ toolName: 'web_search_grounding' }],
            stepsState: [{ id: 's0', status: 'completed' }],
            hold: null, createdAt: iso(now - 7200_000), updatedAt: iso(now - 3600_000),
          },
        ]);
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    renderPanel({ lastCompletedAgent: { label: 'エージェントの作業', at: now } });
    const work = await screen.findByTestId('origin-orin-panel-work');
    await waitFor(() => expect(work.textContent).toContain('前に終わった依頼'));
    expect(work.textContent).toContain('完了（2件）');
    expect(work.textContent).toContain('エージェントの作業');
    expect(work.textContent).toContain('エージェントの完了は、最新の1件だけを表示しています');
    // 新しい完了が上に来る（時刻順）。
    expect(work.textContent!.indexOf('エージェントの作業')).toBeLessThan(work.textContent!.indexOf('前に終わった依頼'));
  });

  it('does not duplicate the agent completion when a finished run covers it (audit ⑧)', async () => {
    setSessionCredential('admin', 'test-credential');
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    stubFetch((url) => {
      if (url.includes('/api/agent/v3/runs')) {
        return runsResponse([
          {
            runId: 'run-just-done', status: 'completed', goal: 'いま終わった依頼',
            plan: [{ toolName: 'web_search_grounding' }],
            stepsState: [{ id: 's0', status: 'completed' }],
            hold: null, createdAt: iso(now - 600_000), updatedAt: iso(now - 60_000),
          },
        ]);
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    renderPanel({ lastCompletedAgent: { label: 'エージェントの作業', at: now } });
    const work = await screen.findByTestId('origin-orin-panel-work');
    await waitFor(() => expect(work.textContent).toContain('いま終わった依頼'));
    expect(work.textContent).toContain('完了（1件）');
    expect(work.textContent).not.toContain('エージェントの完了は、最新の1件だけを表示しています');
  });

  it('notes why agent requests are missing when the admin key is not entered (audit ⑧)', () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    renderPanel({ lastCompletedChat: { label: '質問への回答', at: Date.now() } });
    const work = screen.getByTestId('origin-orin-panel-work');
    expect(work.textContent).toContain('エージェントの依頼は、設定で管理者キーを入力すると表示されます');
  });

  it('opens on the features tab when a tab request arrives (audit ⑥)', async () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    renderPanel({ tabRequest: { tab: 'features', key: 1 } });
    await waitFor(() => expect(screen.getByTestId('origin-orin-panel-features')).toBeTruthy());
  });

  it('keeps voice conversation "in preparation" when the device cannot converse, even with the switch on (Q8-01)', async () => {
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const healthOn = vi.fn(async () => new Response(
      JSON.stringify({ voiceOutputEnabled: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    await act(async () => { await refreshVoiceOutputAvailability(healthOn as unknown as typeof fetch); });
    try {
      renderPanel({ onOpenAgent: vi.fn() });
      fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
      const features = screen.getByTestId('origin-orin-panel-features');
      // jsdom には聞き取り・読み上げが無い＝会話バーも出ない端末。
      // カタログも同じ判定で「準備中」に倒れる（fail closed）。
      expect(within(features).getByTestId('origin-orin-panel-feature-status-voice-talk').textContent).toBe('準備中');
      expect(features.textContent).toContain('今の端末・ブラウザでは、まだ会話を使えません。');
      expect(features.textContent).not.toContain('聞き取り確認');
    } finally {
      // 音声ストアはモジュール共有なので、他のテストへ持ち越さない。
      const healthOff = vi.fn(async () => { throw new Error('offline'); });
      await act(async () => { await refreshVoiceOutputAvailability(healthOff as unknown as typeof fetch); });
    }
  });

  it('shows voice conversation as available when the switch is on and the device supports it (Q8-01)', async () => {
    vi.stubGlobal('speechSynthesis', {
      speak: () => {},
      cancel: () => {},
      getVoices: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal('SpeechRecognition', class {
      start(): void {}
      stop(): void {}
      abort(): void {}
    });
    stubFetch(() => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const healthOn = vi.fn(async () => new Response(
      JSON.stringify({ voiceOutputEnabled: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    await act(async () => { await refreshVoiceOutputAvailability(healthOn as unknown as typeof fetch); });
    try {
      renderPanel({ onOpenAgent: vi.fn() });
      fireEvent.click(screen.getByTestId('origin-orin-panel-tab-features'));
      const features = screen.getByTestId('origin-orin-panel-features');
      // 使える項目には状態ラベルを付けない（例外だけに付ける決まり）。
      expect(within(features).queryByTestId('origin-orin-panel-feature-status-voice-talk')).toBeNull();
      expect(features.textContent).toContain('声で話しかけると、その場で会話できます。');
      expect(features.textContent).not.toContain('聞き取り確認');
      // 会話に画面遷移の action は無いので、行はボタにしない。
      expect(within(features).getByTestId('origin-orin-panel-feature-voice-talk').tagName).toBe('DIV');
    } finally {
      const healthOff = vi.fn(async () => { throw new Error('offline'); });
      await act(async () => { await refreshVoiceOutputAvailability(healthOff as unknown as typeof fetch); });
    }
  });
});

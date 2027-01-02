// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PersonalEditionApp from '../PersonalEditionApp';

// 統一ヘッダー（デザイン是正バッチ6、仕様A）の統合検証：履歴ドロワーは
// 実物を使い、シェルのヘッダーから開くこと、形状の契約（top-16）が
// 移設後も保たれること、チャット以外の画面からの復元でチャットへ
// 遷移することを固定する。チャット本体（App の default）は軽い
// スタブに差し替え、HistoryDrawer と ArtifactWorkspace は実物を
// 読み込む（importOriginal）。
vi.mock('../CodingWorkspaceV31', () => ({ default: () => <section aria-label="Coding Job Workspace">Coding test workspace</section> }));
vi.mock('../../CreativePanelV15', () => ({ default: () => null }));
vi.mock('../../AgentWorkspaceView', () => ({ default: () => <section aria-label="Agent Workspace">Agent test workspace</section> }));

vi.mock('../../../App', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../App')>();
  return {
    ...actual,
    default: () => <div data-testid="mock-origin-app">ORIGIN</div>,
  };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('PersonalEditionApp shell header with the real HistoryDrawer (design batch 6)', () => {
  it('opens the history drawer from the shell header with the pinned shape', async () => {
    render(<PersonalEditionApp />);

    fireEvent.click(screen.getByTestId('history-drawer-toggle'));
    const drawer = await screen.findByTestId('history-drawer');

    // ドロワーはシェルのヘッダーの中から開く（バッチ6で App から移設）。
    expect(screen.getByTestId('origin-shell-header').contains(drawer)).toBe(true);
    // アンカー契約（Orin再検査P0、2026-12-16）：ドロワーは履歴
    // ボタン自身の箱から吊る（上端＝ボタン下端+8px、右端揃え）。
    // ヘッダー基準の top-16 は廃止し、ボタン自体への重なりを
    // 構造的に無くした。
    expect(drawer.className).toContain('top-[calc(100%+8px)]');
    expect(drawer.className).toContain('right-0');
    expect(drawer.className).not.toContain('top-16');
    expect(screen.getByTestId('history-session-list')).toBeTruthy();
  });

  it('restores a conversation from a workspace screen and returns to chat', async () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => window.setTimeout(() => callback(0), 0));
    const sessions = [{
      id: 's-1',
      title: '先週の旅行計画',
      createdAt: Date.now() - 86_400_000,
      messages: [{ id: 'u-1', role: 'user' as const, content: '先週の旅行計画の内容' }],
    }];
    render(<PersonalEditionApp sessions={sessions} />);

    // コード画面へ移動してから、シェルのヘッダーの履歴を開く。
    fireEvent.click(screen.getByTestId('sidebar-nav-coding'));
    expect(await screen.findByRole('region', { name: 'Coding Job Workspace' })).toBeTruthy();
    expect(window.location.search).toBe('?workspace=coding');

    fireEvent.click(screen.getByTestId('history-drawer-toggle'));
    const item = await screen.findByTestId('history-session-item-0');
    expect(item.textContent).toContain('先週の旅行計画');
    fireEvent.click(item);

    // 復元と同時にチャット画面へ遷移する（仕様A §2.2）。
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByRole('region', { name: 'Coding Job Workspace' })).toBeNull();
    expect(screen.getByTestId('mock-origin-app').closest('[hidden]')).toBeNull();
    frame.mockRestore();
  });

  it('returns to the top (chat) screen when the logo is pressed (owner request 2026-12-16)', async () => {
    render(<PersonalEditionApp />);
    fireEvent.click(screen.getByTestId('sidebar-nav-coding'));
    expect(await screen.findByRole('region', { name: 'Coding Job Workspace' })).toBeTruthy();
    expect(window.location.search).toBe('?workspace=coding');

    const logo = screen.getByTestId('origin-logo-home');
    expect(logo.getAttribute('aria-label')).toBe('ORIGIN トップ画面へ戻る');
    expect(logo.className).toContain('min-h-11');
    fireEvent.click(logo);
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByRole('region', { name: 'Coding Job Workspace' })).toBeNull();

    // サイドバーのロゴも同じ行き先。
    fireEvent.click(screen.getByTestId('sidebar-nav-coding'));
    expect(await screen.findByRole('region', { name: 'Coding Job Workspace' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidebar-logo-home'));
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('lists artifacts in the history drawer without a search and opens the chosen one (external P0)', async () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => window.setTimeout(() => callback(0), 0));
    const artifacts = [
      { id: 'a-1', type: 'markdown' as const, title: '旅行の企画書', language: 'markdown', content: '# 旅行', isComplete: true },
    ];
    render(<PersonalEditionApp artifacts={artifacts} />);

    fireEvent.click(screen.getByTestId('history-drawer-toggle'));
    const item = await screen.findByTestId('history-artifact-item-0');
    expect(item.textContent).toContain('旅行の企画書');

    fireEvent.click(item);
    // 従来は onOpenArtifact 未配線で行き止まりだった。選んだ成果物が
    // ワークスペースで開くこと。
    expect(await screen.findByTestId('artifact-workspace')).toBeTruthy();
    expect(screen.getByTestId('artifact-workspace').textContent).toContain('旅行の企画書');
    frame.mockRestore();
  });
});

describe('PersonalEditionApp v66 history full view (PR #1836 Preview fix)', () => {
  it('opens full view from both entries, syncs tab, closes via home/settings/Esc', async () => {
    window.history.replaceState(null, '', '/?shell=v66');
    render(<PersonalEditionApp onOpenSettings={() => undefined} />);

    // 下部タブから開く: フルビューで見出し・注記・空状態が見える。
    fireEvent.click(screen.getByTestId('origin-shell-v66-history'));
    let drawer = await screen.findByTestId('history-drawer');
    expect(drawer.getAttribute('data-fullview')).toBe('true');
    // ヘッダー内DOMだと overflow:hidden + backdrop-filter で細い帯に潰れる。
    expect(screen.getByTestId('origin-shell-header').contains(drawer)).toBe(false);
    expect(drawer.textContent).toContain('会話や成果物をすぐ探せます。');
    expect(drawer.textContent).toContain('過去の会話はまだありません。');
    expect(drawer.textContent).toContain('履歴はこの端末の中だけに保存されます。');
    expect(screen.getByTestId('origin-shell-v66-history').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('origin-shell-v66-home').getAttribute('aria-current')).toBeNull();

    // ホームで閉じる。
    fireEvent.click(screen.getByTestId('origin-shell-v66-home'));
    expect(screen.queryByTestId('history-drawer')).toBeNull();
    expect(screen.getByTestId('origin-shell-v66-home').getAttribute('aria-current')).toBe('page');

    // 上部ボタンから開いても現在地は履歴。
    fireEvent.click(screen.getByTestId('history-drawer-toggle'));
    drawer = await screen.findByTestId('history-drawer');
    expect(screen.getByTestId('origin-shell-v66-history').getAttribute('aria-current')).toBe('page');

    // Escで閉じる。
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('history-drawer')).toBeNull();

    // 設定で閉じる。
    fireEvent.click(screen.getByTestId('origin-shell-v66-history'));
    expect(await screen.findByTestId('history-drawer')).toBeTruthy();
    fireEvent.click(screen.getByTestId('origin-shell-v66-settings'));
    expect(screen.queryByTestId('history-drawer')).toBeNull();
    expect(screen.getByTestId('origin-shell-v66-settings').getAttribute('aria-current')).toBe('page');
  });
});

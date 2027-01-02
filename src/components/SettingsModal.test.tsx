import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_PERSONAL_SETTINGS } from '../hooks/usePersonalSettings';
import SettingsModal from './SettingsModal';

const RELEASE_SHA = '0123456789abcdef0123456789abcdef01234567';

function renderSettings(onClose = vi.fn()) {
  return { onClose, ...render(
    <SettingsModal
      isOpen
      onClose={onClose}
      settings={DEFAULT_PERSONAL_SETTINGS}
      updateSettings={vi.fn()}
    />,
  ) };
}

// UI/UX P1-3: settings are grouped into 3 category tabs; controls in a
// non-selected panel are hidden, so tests open the tab like a user would.
function openSettingsTab(name: '見た目' | '会話' | '連携・安全') {
  fireEvent.click(screen.getByRole('tab', { name }));
}

function mockHealth(payload: unknown, ok = true) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok,
    json: async () => payload,
  }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SettingsModal pointer-event isolation', () => {
  it('closes only from the backdrop and never from modal content', () => {
    const { onClose } = renderSettings();
    const dialog = screen.getByRole('dialog');
    const content = screen.getByTestId('settings-modal');

    fireEvent.pointerDown(content);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(dialog);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes from the close button through click', () => {
    const { onClose } = renderSettings();
    const button = screen.getByTestId('close-settings-button');

    fireEvent.click(button);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('SettingsModal first paint (external P0, settings white screen)', () => {
  it('is visible from the first frame instead of fading in from opacity 0', () => {
    renderSettings();
    const content = screen.getByTestId('settings-modal');
    // initial={false}: no transparent first frames that read as a
    // blank white screen on slow devices / immediate screenshots.
    expect(content.style.opacity).not.toBe('0');
    expect(screen.getByRole('dialog').textContent).toContain('設定');
  });
});

describe('SettingsModal layout (evaluation fix batch 2)', () => {
  it('uses the widened modal width and keeps history action labels fully readable', () => {
    renderSettings();
    const content = screen.getByTestId('settings-modal');
    // 窮屈さの解消：最大幅は 660px（w-full でモバイル幅には収まる）。
    expect(content.className).toContain('max-w-[660px]');
    expect(content.className).toContain('w-full');
    openSettingsTab('会話');
    // 履歴の操作ボタンは文言が最後まで読める（basis はコンテンツ幅の
    // flex-[1_1_auto] で、nowrap は付けない。長い文言はボタン内で
    // 折り返し、行はボタン単位で折り返す flex-wrap）。
    for (const name of ['現在の会話を書き出す', 'ファイルから現在の会話を読み込む', '新しく始める']) {
      const button = screen.getByRole('button', { name });
      expect(button.className).toContain('flex-[1_1_auto]');
      expect(button.className).not.toContain('whitespace-nowrap');
      expect(button.parentElement?.className).toContain('flex-wrap');
    }
  });
});

describe('SettingsModal release identity', () => {
  it('shows a verified release ID in shortened and full forms', async () => {
    mockHealth({ releaseSha: RELEASE_SHA.toUpperCase() });

    renderSettings();

    expect(await screen.findByText('0123456789ab…')).toBeTruthy();
    expect(screen.queryByText(RELEASE_SHA)).toBeNull();
    openSettingsTab('連携・安全');

    fireEvent.click(screen.getByRole('button', { name: '全文を表示' }));
    expect(screen.getByText(RELEASE_SHA)).toBeTruthy();
    expect(screen.getByRole('button', { name: '短く表示' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('only reports copy success after the clipboard write resolves', async () => {
    mockHealth({ releaseSha: RELEASE_SHA });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderSettings();
    await screen.findByText('0123456789ab…');
    openSettingsTab('連携・安全');
    fireEvent.click(screen.getByRole('button', { name: 'コピー' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'コピー済み' })).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(RELEASE_SHA);
  });

  it('does not report copy success when clipboard access fails', async () => {
    mockHealth({ releaseSha: RELEASE_SHA });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) },
    });

    renderSettings();
    await screen.findByText('0123456789ab…');
    openSettingsTab('連携・安全');
    fireEvent.click(screen.getByRole('button', { name: 'コピー' }));

    expect(await screen.findByText('リリースIDをコピーできませんでした。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'コピー済み' })).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['null', null],
    ['unknown', 'unknown'],
    ['39 characters', 'a'.repeat(39)],
    ['41 characters', 'a'.repeat(41)],
    ['non hexadecimal', `${'a'.repeat(39)}z`],
  ])('fails closed for %s release identity', async (_caseName, releaseSha) => {
    mockHealth({ releaseSha });

    renderSettings();

    expect(await screen.findByText('確認できません')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '全文を表示' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'コピー' })).toBeNull();
  });

  it.each([
    ['404 response', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) })],
    ['network error', vi.fn().mockRejectedValue(new Error('offline'))],
  ])('fails closed after a %s', async (_caseName, fetchMock) => {
    vi.stubGlobal('fetch', fetchMock);

    renderSettings();

    expect(await screen.findByText('確認できません')).toBeTruthy();
  });

  it('fails closed when the health request times out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise(() => undefined)));

    renderSettings();
    expect(screen.getByText('確認中…')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.getByText('確認できません')).toBeTruthy();
  });
});


describe('SettingsModal appearance and history actions', () => {
  it('keeps the visually hidden import input out of the keyboard tab order', () => {
    mockHealth({ releaseSha: RELEASE_SHA });
    renderSettings();
    const input = document.querySelector<HTMLInputElement>('[data-origin-settings-portal="true"] input[type="file"]');
    expect(input).toBeTruthy();
    expect(input?.tabIndex).toBe(-1);
  });


  it('exposes the three design themes while updating only the selected design theme', async () => {
    const updateSettings = vi.fn();
    mockHealth({ releaseSha: RELEASE_SHA });
    render(<SettingsModal isOpen onClose={vi.fn()} settings={DEFAULT_PERSONAL_SETTINGS} updateSettings={updateSettings} />);

    await screen.findByText('0123456789ab…');
    expect(screen.getByRole('button', { name: 'ミニマル' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'ラグジュアリー' }));
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ designTheme: 'luxury', selectedTheme: 'light', maxCostCap: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'グラス' }));
    expect(updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({ designTheme: 'glass', maxCostCap: 0 }));
  });

  it('persists the system theme choice through the settings handoff', async () => {
    const updateSettings = vi.fn();
    mockHealth({ releaseSha: RELEASE_SHA });
    render(
      <SettingsModal
        isOpen
        onClose={vi.fn()}
        settings={DEFAULT_PERSONAL_SETTINGS}
        updateSettings={updateSettings}
        savedConversationCount={2}
      />,
    );

    await screen.findByText('0123456789ab…');
    fireEvent.click(screen.getByRole('button', { name: 'システム設定' }));
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ selectedTheme: 'system' }));
    expect(screen.getByRole('button', { name: 'システム設定' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('exposes export and reset controls for the supplied conversation state', async () => {
    const onExportHistory = vi.fn();
    const onResetHistory = vi.fn();
    mockHealth({ releaseSha: RELEASE_SHA });
    render(
      <SettingsModal
        isOpen
        onClose={vi.fn()}
        settings={DEFAULT_PERSONAL_SETTINGS}
        updateSettings={vi.fn()}
        savedConversationCount={3}
        onExportHistory={onExportHistory}
        onResetHistory={onResetHistory}
      />,
    );

    await screen.findByText('0123456789ab…');
    openSettingsTab('会話');
    expect(screen.getByText('このブラウザーの会話は現在 3 件です。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '現在の会話を書き出す' }));
    fireEvent.click(screen.getByRole('button', { name: '新しく始める' }));
    expect(onExportHistory).toHaveBeenCalledOnce();
    expect(onResetHistory).toHaveBeenCalledOnce();
    expect(screen.getByText('現在の会話を履歴に保存し、新しい会話を始めました。')).toBeTruthy();
  });
});

// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../types';
import SettingsModalLegacy from './SettingsModalLegacy';
import { getSessionCredential, setSessionCredential } from '../security/sessionCredentials';
import { refreshVoiceOutputAvailability } from '../voice/voiceOutputAvailability';

// The release-identity <details> sits at the end of the dialog and, once
// the release SHA resolves, contains the last buttons in DOM order. The
// focus trap must not treat those buttons as its wrap-around target
// while the <details> is closed (they are not rendered and cannot take
// focus), and must treat them as candidates again once it is open.
const settings: Settings = {
  autoRoute: false,
  selectedAgents: [],
  language: 'ja',
  selectedTheme: 'system',
  designTheme: 'minimal',
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn((input: unknown) => {
    if (String(input).includes('/api/health')) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ releaseSha: 'a'.repeat(40) }),
      });
    }
    return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  setSessionCredential('coding', '');
  setSessionCredential('admin', '');
  vi.unstubAllGlobals();
});

const renderModal = async () => {
  render(
    <SettingsModalLegacy
      isOpen
      onClose={() => undefined}
      settings={settings}
      updateSettings={() => undefined}
    />,
  );
  const details = (await screen.findByTestId('release-identity')) as HTMLDetailsElement;
  // The buttons inside the <details> only render once the release
  // identity request resolves.
  await screen.findByText('全文を表示');
  const insideButtons = Array.from(details.querySelectorAll('button'));
  expect(insideButtons.length).toBe(2);
  return { details, insideButtons };
};

describe('SettingsModalLegacy focus trap', () => {
  it('does not wrap focus to a button inside a closed <details>', async () => {
    const { details, insideButtons } = await renderModal();
    expect(details.open).toBe(false);

    const closeButton = screen.getByTestId('close-settings-button');
    // The bottom exit row (lane-6, 2026-12-01) sits after every
    // section, including the closed technical-information
    // <details>. Its buttons are ordinary tab stops (external
    // audit, 2026-12-11: they were pointer-only with tabIndex -1,
    // which hid the exit from keyboard users), so the last
    // focusable control — and the Shift+Tab wrap target — is the
    // bottom close button. Controls inside the closed <details>
    // stay excluded.
    const lastButton = screen.getByTestId('settings-close-bottom');
    closeButton.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });

    expect(document.activeElement).toBe(lastButton);
    expect(document.activeElement).not.toBe(insideButtons[insideButtons.length - 1]);
  });

  it('renders the dialog header as a sticky bar inside the scroll region (batch 2)', async () => {
    await renderModal();
    const scrollRegion = screen.getByTestId('settings-scroll-region');
    // The header bar is the region's first child and sticks to its
    // top, so a half-scrolled line passes under the opaque bar
    // instead of being bisected by the header divider, and the
    // sections keep their own padded wrapper below it.
    const bar = scrollRegion.firstElementChild as HTMLElement;
    expect(bar.className).toContain('sticky');
    expect(bar.querySelector('#settings-title')).toBeTruthy();
    expect(bar.querySelector('[data-testid="close-settings-button"]')).toBeTruthy();
    expect(scrollRegion.querySelector('#language-heading')).toBeTruthy();
  });

  it('renders the About you section right after the history section', async () => {
    await renderModal();
    const scrollRegion = screen.getByTestId('settings-scroll-region');
    const headings = Array.from(scrollRegion.querySelectorAll('h3')).map((heading) => heading.textContent);
    const historyIndex = headings.findIndex((text) => text?.includes('会話履歴'));
    const personalIndex = headings.findIndex((text) => text?.includes('あなたについて'));
    expect(historyIndex).toBeGreaterThanOrEqual(0);
    expect(personalIndex).toBe(historyIndex + 1);
  });

  it('gives the visual-theme row the same selection-button recipe as the appearance row', () => {
    // P7 C-2 / K-11: one recipe for selection rows — rounded-xl, an
    // explicit border, 48px min height, and the same selected treatment
    // (primary with a transparent border). The design-theme row used to
    // be rounded-[10px] with no border utility, so unselected options
    // read as bare text next to the selected pill.
    render(
      <SettingsModalLegacy
        isOpen
        onClose={() => undefined}
        settings={settings}
        updateSettings={() => undefined}
      />,
    );
    for (const id of ['minimal', 'luxury', 'glass']) {
      const button = screen.getByTestId(`design-theme-${id}`);
      expect(button.className).toContain('rounded-xl');
      expect(button.className).toContain('border');
      expect(button.className).toContain('min-h-12');
      expect(button.className).not.toContain('rounded-[10px]');
    }
    expect(screen.getByTestId('design-theme-minimal').className).toContain('origin-primary-button');
    expect(screen.getByTestId('design-theme-minimal').className).toContain('border-transparent');
    expect(screen.getByTestId('design-theme-luxury').className).toContain('origin-secondary-button');
  });

  it('focuses the coding key input when opened with focusSection="coding"', async () => {
    render(
      <SettingsModalLegacy
        isOpen
        onClose={() => undefined}
        settings={settings}
        updateSettings={() => undefined}
        focusSection="coding"
      />,
    );
    const input = await screen.findByLabelText('実行キー');
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('opens the admin key section and focuses its input when opened with focusSection="admin" (C-4)', async () => {
    render(
      <SettingsModalLegacy
        isOpen
        onClose={() => undefined}
        settings={settings}
        updateSettings={() => undefined}
        focusSection="admin"
      />,
    );
    const input = await screen.findByLabelText('管理者キー');
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.closest('details')?.open).toBe(true);
  });

  it('stores the coding and admin keys in the session credential module only', async () => {
    await renderModal();
    fireEvent.change(screen.getByLabelText('実行キー'), { target: { value: 'coding-secret' } });
    expect(getSessionCredential('coding')).toBe('coding-secret');
    fireEvent.change(screen.getByLabelText('管理者キー'), { target: { value: 'admin-secret' } });
    expect(getSessionCredential('admin')).toBe('admin-secret');
    // 他セクションが自分の設定を保存していても、キー自体はどちらの
    // ストレージにも現れない（保持はメモリ内のみ）。
    const stored = [localStorage, sessionStorage]
      .flatMap((storage) => Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index) ?? '') ?? ''))
      .join(' ');
    expect(stored).not.toContain('coding-secret');
    expect(stored).not.toContain('admin-secret');
  });

  it('wraps focus to the bottom exit row even with an open <details>', async () => {
    const { details, insideButtons } = await renderModal();
    details.open = true;

    // With the <details> open its buttons join the tab order, but
    // the bottom exit row sits after it in the dialog, so its
    // close button is still the last stop and the Shift+Tab wrap
    // target (external audit, 2026-12-11).
    const closeButton = screen.getByTestId('close-settings-button');
    closeButton.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });

    expect(document.activeElement).toBe(screen.getByTestId('settings-close-bottom'));
    expect(document.activeElement).not.toBe(insideButtons[insideButtons.length - 1]);
  });
});

describe('SettingsModalLegacy key sections (design batch 6)', () => {
  it('scopes the secret warning to external services and states the ORIGIN-key exception in the safety section', async () => {
    await renderModal();

    const safety = screen.getByTestId('origin-execution-policy');
    // 注意文の対象は外部サービスの秘密情報に限定される（切り分け案A）。
    expect(safety.textContent).toContain('外部サービスのパスワード、APIキー、トークン、秘密鍵を、この画面やチャットへ入力しないでください。');
    // 安全節に、この画面の2つのキーが例外である一文が添えられる
    // （注意書きの正本は「コード実行」の節に一本化し、ここは参照のみ。
    // 品質検査 Q6-15 の是正）。
    expect(safety.textContent).toContain('この画面の『実行キー』と『管理者キー』だけは例外です。キーの注意書きは「コード実行」の説明をご覧ください。');
  });

  it('places the two key sections next to each other under one shared note (案B)', async () => {
    await renderModal();

    const scrollRegion = screen.getByTestId('settings-scroll-region');
    const note = Array.from(scrollRegion.querySelectorAll('p')).find((element) => element.textContent?.includes('実行キーと管理者キーについては、下の「コード実行」の説明をご覧ください'));
    expect(note).toBeTruthy();

    const codingSection = document.getElementById('coding-execution-heading')?.closest('section');
    expect(codingSection).toBeTruthy();
    // キーの注意書き（APIキーではない／保存されない）の正本は
    // 「コード実行」の節の1箇所だけ（品質検査 Q6-15 の是正）。
    expect(codingSection!.textContent).toContain('これはAPIキーではありません');
    expect(codingSection!.textContent).toContain('入力したキーは保存されず、このアプリを開いている間だけ使われます');
    expect(scrollRegion.textContent!.split('入力したキーは保存されず').length - 1).toBe(1);
    expect(scrollRegion.textContent!.split('APIキーではありません').length - 1).toBe(1);
    // 共通説明は、2つのキー節の冒頭（コード実行の節の直前）に置かれる。
    expect(note!.compareDocumentPosition(codingSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const adminSummary = Array.from(scrollRegion.querySelectorAll('summary')).find((element) => element.textContent?.includes('管理者キー'));
    expect(adminSummary).toBeTruthy();
    const adminDetails = adminSummary!.closest('details')!;
    // 管理者キーの節はコード実行の節と隣接し、安全節より前に来る。
    expect(codingSection!.compareDocumentPosition(adminDetails) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const safety = screen.getByTestId('origin-execution-policy');
    expect(adminDetails.compareDocumentPosition(safety) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 管理者キーの節は注意書きを繰り返さず、「コード実行」への
    // 参照だけを置く（Q6-15 の正本化）。
    expect(adminDetails.textContent).toContain('キーの注意書きは「コード実行」の説明をご覧ください。');
    expect(adminDetails.textContent).not.toContain('保存されず');
    // ラベル「管理者キー」はオーナー決定で現行維持。
    expect(adminSummary!.textContent).toContain('管理者キー');
    expect(screen.getByLabelText('管理者キー')).toBeTruthy();
  });
});

// --- Category tabs (UI/UX P1-3, 2026-12-24) -------------------------------
// 設定を「見た目／会話／連携・安全」の3分類タブに整理する。従来の
// 目次チップ列はタブへ置き換え、項目・挙動・保存は変えない。

describe('SettingsModalLegacy category tabs (UI/UX P1-3)', () => {
  it('opens on the appearance tab and classifies every section into the 3 panels', async () => {
    await renderModal();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['見た目', '会話', '連携・安全']);
    expect(screen.getByRole('tab', { name: '見た目' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: '会話' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tab', { name: '連携・安全' }).getAttribute('aria-selected')).toBe('false');

    const appearance = document.getElementById('settings-panel-appearance')!;
    const conversation = document.getElementById('settings-panel-conversation')!;
    const connection = document.getElementById('settings-panel-connection')!;
    expect(appearance.hidden).toBe(false);
    expect(conversation.hidden).toBe(true);
    expect(connection.hidden).toBe(true);
    // 分類のみで項目は1件も消えていない（非表示パネルもDOMに残る）。
    for (const id of ['language-heading', 'appearance-heading', 'design-theme-heading', 'marosuke-heading']) {
      expect(appearance.querySelector(`#${id}`)).toBeTruthy();
    }
    for (const id of ['history-heading', 'personal-heading']) {
      expect(conversation.querySelector(`#${id}`)).toBeTruthy();
    }
    for (const id of ['location-heading', 'coding-execution-heading', 'safety-heading']) {
      expect(connection.querySelector(`#${id}`)).toBeTruthy();
    }
    expect(connection.querySelector('[data-testid="release-identity"]')).toBeTruthy();
  });

  it('keeps the tab bar inside the sticky top-0 header so it never scrolls away (UI/UX再検査 2026-12-26)', async () => {
    await renderModal();
    const tablist = screen.getByRole('tablist', { name: '設定の分類' });
    const stickyHeader = tablist.closest('.origin-settings-sticky-header');
    expect(stickyHeader).not.toBeNull();
    expect(stickyHeader!.className).toContain('sticky');
    expect(stickyHeader!.className).toContain('top-0');
    // ヘッダーとタブバーはスクロール領域の内側（stickyが効く祖先）。
    expect(stickyHeader!.closest('[data-testid="settings-scroll-region"]')).not.toBeNull();
    // パネルはstickyヘッダーの外（タブバーだけが固定され本文は流れる）。
    expect(stickyHeader!.querySelector('#settings-panel-appearance')).toBeNull();
  });

  it('switches panels on tab click without unmounting the other panels', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('tab', { name: '会話' }));
    expect(screen.getByRole('tab', { name: '会話' }).getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('settings-panel-conversation')!.hidden).toBe(false);
    expect(document.getElementById('settings-panel-appearance')!.hidden).toBe(true);
    // 非表示でもマウント維持：入力中の状態がタブ切替で失われない。
    expect(document.getElementById('language-heading')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '連携・安全' }));
    expect(document.getElementById('settings-panel-connection')!.hidden).toBe(false);
    expect(screen.getByLabelText('実行キー')).toBeTruthy();
  });

  it('moves between tabs with Arrow keys, Home and End (roving tabindex)', async () => {
    await renderModal();
    const appearanceTab = screen.getByRole('tab', { name: '見た目' });
    const conversationTab = screen.getByRole('tab', { name: '会話' });
    const connectionTab = screen.getByRole('tab', { name: '連携・安全' });
    expect(appearanceTab.tabIndex).toBe(0);
    expect(conversationTab.tabIndex).toBe(-1);
    appearanceTab.focus();
    fireEvent.keyDown(appearanceTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(conversationTab);
    expect(conversationTab.getAttribute('aria-selected')).toBe('true');
    expect(conversationTab.tabIndex).toBe(0);
    fireEvent.keyDown(conversationTab, { key: 'End' });
    expect(document.activeElement).toBe(connectionTab);
    fireEvent.keyDown(connectionTab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(appearanceTab);
    fireEvent.keyDown(appearanceTab, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(connectionTab);
    fireEvent.keyDown(connectionTab, { key: 'Home' });
    expect(document.activeElement).toBe(appearanceTab);
    expect(document.getElementById('settings-panel-appearance')!.hidden).toBe(false);
  });

  it('opens on the connection tab when opened from the key guidance (focusSection)', async () => {
    render(
      <SettingsModalLegacy
        isOpen
        onClose={() => undefined}
        settings={settings}
        updateSettings={() => undefined}
        focusSection="coding"
      />,
    );
    expect(screen.getByRole('tab', { name: '連携・安全' }).getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('settings-panel-connection')!.hidden).toBe(false);
    const input = await screen.findByLabelText('実行キー');
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('keeps the 「まろすけの声」 heading in the conversation panel with the reason while unavailable (2026-12-24 Preview finding)', async () => {
    await act(async () => {
      await refreshVoiceOutputAvailability(vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ status: 'ok', voiceOutputEnabled: false }),
      })) as unknown as typeof fetch);
    });
    await renderModal();
    fireEvent.click(screen.getByRole('tab', { name: '会話' }));
    expect(document.getElementById('settings-panel-conversation')!.hidden).toBe(false);
    expect(screen.getByTestId('orin-voice-section')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'まろすけの声' })).toBeTruthy();
    expect(screen.getByTestId('orin-voice-section').textContent)
      .toContain('この端末・ブラウザでは、声の設定を使えません');
  });
});

describe('SettingsModalLegacy bottom exit row (lane-6, 2026-12-01)', () => {
  it('offers back-to-top and close at the very bottom of the scroll region', async () => {
    const onClose = vi.fn();
    render(
      <SettingsModalLegacy
        isOpen
        onClose={onClose}
        settings={settings}
        updateSettings={() => undefined}
      />,
    );
    await screen.findByTestId('release-identity');

    const scrollRegion = screen.getByTestId('settings-scroll-region');
    const row = screen.getByTestId('settings-bottom-actions');
    // The row lives inside the scroll region, after every section, so
    // it is what a user reaches at the bottom of the scroll.
    expect(scrollRegion.contains(row)).toBe(true);
    const sections = scrollRegion.querySelectorAll('section, details');
    const lastSection = sections[sections.length - 1];
    expect(lastSection.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Both buttons are ordinary tab stops at the end of the
    // dialog's keyboard order (external audit, 2026-12-11).
    expect(screen.getByTestId('settings-back-to-top').tabIndex).toBe(0);
    expect(screen.getByTestId('settings-close-bottom').tabIndex).toBe(0);

    const scrollTo = vi.fn();
    (scrollRegion as unknown as { scrollTo: unknown }).scrollTo = scrollTo;
    fireEvent.click(screen.getByTestId('settings-back-to-top'));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    // Back-to-top hands focus back to the sticky header's close
    // button, so keyboard focus stays inside the trap at the top.
    expect(document.activeElement).toBe(screen.getByTestId('close-settings-button'));

    fireEvent.click(screen.getByTestId('settings-close-bottom'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

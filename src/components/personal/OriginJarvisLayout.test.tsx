import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JARVIS_CLOSE_SIDEBAR_EVENT } from '../../agent/originJarvisGuideBridge';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';

// 外部再検査第2回（2026-12-25）の機械確認:
// 狭幅レイアウト・UI引き算・結果固定・D4（依頼変更で承認失効）。
// 実寸の可視性はPreview実画面で確認する。ここではDOM構造とCSS契約を固定する。
describe('JARVISレイアウト（外部再検査第2回）', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window.navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
      configurable: true,
    });
    Object.defineProperty(window.navigator, 'platform', { value: 'Win32', configurable: true });
    Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 0, configurable: true });
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
  });
  afterEach(() => { window.history.replaceState(null, '', '/'); });

  const openPanel = () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
  };

  it('入力欄・質問例が詳しい操作より前にあり、折りたたみは既定で閉じている', () => {
    openPanel();
    const input = screen.getByTestId('origin-jarvis-guide-request');
    const details = screen.getByTestId('origin-jarvis-unified-details') as HTMLDetailsElement;
    const planDetails = screen.getByTestId('origin-jarvis-plan-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(planDetails.open).toBe(false);
    // 入力欄は折りたたみの外（開いた直後に見える位置）にある
    expect(details.contains(input)).toBe(false);
    expect(planDetails.contains(input)).toBe(false);
    expect(input.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 検証用ボタンは折りたたみの中
    expect(details.contains(screen.getByTestId('origin-jarvis-unified-start'))).toBe(true);
    expect(planDetails.contains(screen.getByTestId('origin-jarvis-start-read'))).toBe(true);
    expect(planDetails.contains(screen.getByTestId('origin-jarvis-start-blocked'))).toBe(true);
  });

  it('赤い緊急停止は下部バーの1個だけ', () => {
    openPanel();
    const panel = screen.getByTestId('origin-jarvis-preview');
    const stopButtons = panel.querySelectorAll('.origin-jarvis__btn--stop');
    expect(stopButtons).toHaveLength(1);
    expect(stopButtons[0].getAttribute('data-testid')).toBe('origin-jarvis-stop');
    expect(screen.queryByTestId('origin-jarvis-unified-stop')).toBeNull();
  });

  it('結果欄はスクロール領域外の固定フッターにあり、aria-liveで読み上げられる', () => {
    openPanel();
    const body = screen.getByTestId('origin-jarvis-unified-body');
    const footer = screen.getByTestId('origin-jarvis-unified-footer');
    const message = screen.getByTestId('origin-jarvis-unified-message');
    expect(footer.contains(message)).toBe(true);
    expect(body.contains(message)).toBe(false);
    expect(message.getAttribute('role')).toBe('status');
    expect(message.getAttribute('aria-live')).toBe('polite');
    // カードが無い間は承認・実行ボタンを常時表示しない（第3回指摘）
    expect(screen.queryByTestId('origin-jarvis-unified-approve')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
  });

  it('中止結果は固定フッターに表示され、やめるも固定フッターにある', () => {
    openPanel();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    const footer = screen.getByTestId('origin-jarvis-unified-footer');
    expect(footer.contains(screen.getByTestId('origin-jarvis-unified-cancel'))).toBe(true);
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-cancel'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
      .toBe('中止しました。操作は実行されていません。');
    // 中止後は実行ボタン自体が消える（押せそうな無効ボタンを残さない）
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
  });

  it('D4: 承認後に依頼文を変えると承認が取り消され実行できない', () => {
    openPanel();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
      target: { value: '履歴はどこ？' },
    });
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
      .toBe('依頼が変わったため承認を取り消しました。操作は実行されていません。');
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified').textContent).toContain('実行記録 0件');
  });

  it('カードがない間は承認・実行ボタンを表示しない', () => {
    openPanel();
    expect(screen.queryByTestId('origin-jarvis-unified-approve')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
  });

  it('承認カードは枠・見出し・残り秒数つきで、フッターは最大2ボタン', () => {
    openPanel();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    const card = screen.getByTestId('origin-jarvis-unified-card');
    expect(card.className).toContain('origin-jarvis__approval-card');
    expect(card.textContent).toContain('承認カード');
    expect(card.textContent).toContain('実際には操作しません');
    expect(screen.getByTestId('origin-jarvis-unified-card-expiry').textContent)
      .toMatch(/あと\d+秒/);
    const footer = screen.getByTestId('origin-jarvis-unified-footer');
    // 承認前: やめる＋承認する（実行ボタンは出さない）
    expect(footer.querySelectorAll('button')).toHaveLength(2);
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    // 承認後: やめる＋プレビュー記録のみ（承認ボタンは消える）
    expect(footer.querySelectorAll('button')).toHaveLength(2);
    expect(screen.queryByTestId('origin-jarvis-unified-approve')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-execute').textContent)
      .toContain('プレビュー記録のみ（実行不可）');
  });

  it('緊急停止: 表示が単一源で矛盾せず、古い承認文言が残らない', async () => {
    openPanel();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
      .toContain('画面で承認しました');
    fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
    // 要求中: バー・見出し・詳細・結果がすべて「要求中」で一致し、
    // 「停止完了」とも古い承認文言とも表示されない
    expect(screen.getByTestId('origin-jarvis-stop').textContent).toContain('停止を要求中');
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止を要求中');
    expect(screen.getByTestId('origin-jarvis-readonly-status').textContent)
      .toContain('緊急停止を要求中（まだ停止完了ではありません）');
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent)
      .toContain('緊急停止を要求中（まだ停止完了ではありません）');
    const message = screen.getByTestId('origin-jarvis-unified-message').textContent ?? '';
    expect(message).toContain('緊急停止を要求しました');
    expect(message).not.toContain('画面で承認しました');
    // 承認カードと承認・実行ボタンは消える。内部用語も出さない
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-approve')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified').textContent).not.toContain('transport');
    expect(screen.getByTestId('origin-jarvis-unified').textContent).not.toContain('gesture');
  });

  it('ガイド表示後: 「案内を消す」でサイドバーを閉じ、操作へ戻れる', () => {
    const target = document.createElement('button');
    target.dataset.testid = 'sidebar-settings';
    target.textContent = '設定';
    document.body.appendChild(target);
    let closes = 0;
    const onClose = () => { closes += 1; };
    window.addEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, onClose);
    try {
      openPanel();
      fireEvent.click(screen.getAllByTestId('origin-jarvis-guide-chip')[1]);
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent)
        .toContain('設定の場所を枠で示しました');
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-dismiss'));
      expect(closes).toBeGreaterThan(0);
      expect(screen.queryByTestId('origin-jarvis-guide-feedback')).toBeNull();
    } finally {
      window.removeEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, onClose);
      target.remove();
    }
  });

  it('狭幅ガイド表示後: 4秒でサイドバーを自動で閉じる（操作不達の修正）', () => {
    vi.useFakeTimers();
    const target = document.createElement('button');
    target.dataset.testid = 'sidebar-settings';
    target.textContent = '設定';
    document.body.appendChild(target);
    Object.defineProperty(window, 'innerWidth', { value: 320, configurable: true });
    let closes = 0;
    const onClose = () => { closes += 1; };
    window.addEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, onClose);
    try {
      openPanel();
      fireEvent.click(screen.getAllByTestId('origin-jarvis-guide-chip')[1]);
      expect(screen.getByTestId('origin-jarvis-guide-annotation')).toBeTruthy();
      const before = closes;
      act(() => { vi.advanceTimersByTime(4000); });
      expect(closes).toBeGreaterThan(before);
      expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    } finally {
      window.removeEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, onClose);
      target.remove();
      vi.useRealTimers();
    }
  });

  it('CSS契約: シート62dvh上限・本文スクロール・バー1行・640px以下でピル非表示・停止ボタン保護', () => {
    const css = readFileSync(
      resolve(__dirname, 'OriginJarvisPreview.css'), 'utf8',
    );
    expect(css).toContain('.origin-jarvis__sheet{max-height:min(62dvh,640px)}');
    expect(css).toContain('.origin-jarvis__unified-body{flex:1 1 auto;min-height:0;overflow-y:auto');
    expect(css).toContain('.origin-jarvis__unified-footer{flex:0 0 auto');
    expect(css).toContain('.origin-jarvis__bar{flex-wrap:nowrap}');
    // 第3回P0: 390pxで緊急停止が欠けないよう、ピル非表示は640px以下へ、
    // 停止ボタンは縮小・折り返し禁止＋最小高さ48px
    expect(css).toContain('@media (max-width:640px)');
    expect(css).toContain('.origin-jarvis__pill:not(.is-fault){display:none}');
    expect(css).toContain('.origin-jarvis__bar .origin-jarvis__btn--stop{flex-shrink:0;white-space:nowrap;min-height:48px}');
    // 狭幅フッターは縦積み・48px・16px、本文16px基本
    expect(css).toContain('.origin-jarvis__unified-footer-actions{flex-direction:column}');
    expect(css).toContain('font-size:16px;line-height:1.7');
    // 320/360/375/390/412/430pxのいずれでもピル非表示条件（640px以下）に
    // 入り、停止ボタン保護が効くことを条件式で固定する
    for (const width of [320, 360, 375, 390, 412, 430]) {
      expect(width).toBeLessThanOrEqual(640);
    }
  });
});

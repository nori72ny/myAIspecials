import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';
import { OriginJarvisUnifiedPanel } from './OriginJarvisUnifiedPanel';
import { BrainClient, UnifiedJarvisEndpoint } from '../../agent/originJarvisUnifiedCore';
import { createJarvisProcessingGuard } from '../../agent/originJarvisProcessingGuard';
import { JARVIS_GUIDE_TIMEOUT_MESSAGE } from '../../agent/originJarvisMessages';
import { dispatchJarvisGuideRequest, dispatchJarvisMinimize, JARVIS_CLOSE_SIDEBAR_EVENT, JARVIS_OPEN_SIDEBAR_EVENT } from '../../agent/originJarvisGuideBridge';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 統一コア配線: 既定OFFでは一切表示されず、
// ?jarvis=preview&jarvisUnified=1 のときだけ計画窓・承認・停止・監査が出る。
describe('JARVIS統一コア限定接続', () => {
  const setDeviceSignals = (userAgent: string, platform: string, maxTouchPoints: number) => {
    Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
    Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true });
    Object.defineProperty(window.navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
  };
  beforeEach(() => {
    window.localStorage.clear();
    setDeviceSignals(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
      'Win32', 0,
    );
  });
  afterEach(() => { window.history.replaceState(null, '', '/'); });

  it('iPad判定では移動のみ表示で、click承認カードは出ず移動dry-runだけ進む', () => {
    setDeviceSignals(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15',
      'MacIntel', 5,
    );
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.getByTestId('origin-jarvis-unified-device').textContent).toContain('移動と読み取りのみ');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('移動のみの計画');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('実行を記録しました');
  });

  it('判定できない端末では統一コアを開始せず理由を表示する', () => {
    setDeviceSignals('SomeBot/1.0', '', 0);
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-blocked').textContent).toContain('device_unknown');
  });

  it('Android判定ではコード実行不可を表示する', () => {
    setDeviceSignals(
      'Mozilla/5.0 (Linux; Android 14; Pixel 9a) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
      'Linux armv8l', 5,
    );
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.getByTestId('origin-jarvis-unified-device').textContent).toContain('コード実行はできません');
  });

  it('既定OFF（フラグなし／previewのみ）では統一コアを表示しない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-start-read')).toBeTruthy();
  });

  it('サブフラグ単独（previewなし）でも統一コアを表示しない', () => {
    window.history.replaceState(null, '', '/?jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
  });

  it('ON時: 計画窓→計画→画面承認→dry-run記録まで進み、実操作はしない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.getByTestId('origin-jarvis-unified')).toBeTruthy();
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('待機中');

    // 計画窓が閉じている間は計画を受け付けない
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('受け付けませんでした');

    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('計画窓が開いています');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    expect(screen.getByTestId('origin-jarvis-unified-card').textContent).toContain('承認カード');

    // 承認前は実行ボタンを出さない（第3回指摘・2ボタン化）。
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();

    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('実行を記録しました');
    expect(screen.getByTestId('origin-jarvis-unified').textContent).toContain('つながり確認 正常');
  });

  it('承認カード作成直後にカードへ自動スクロールする（新しいカードのときだけ1回）', () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
      expect(scrollIntoView).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
      const cardEl = screen.getByTestId('origin-jarvis-unified-card');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.instances[0]).toBe(cardEl);
      expect(scrollIntoView).toHaveBeenCalledWith(
        expect.objectContaining({ block: 'nearest' }),
      );
      // 承認などカードが変わらない操作では再スクロールしない
      fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('ON時: 緊急停止はack完了まで完了と言わず、再開は理由選択後のみ', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    // 赤い緊急停止は下部バーの1個だけ（パネル内ボタンは廃止、外部指摘）。
    expect(screen.queryByTestId('origin-jarvis-unified-stop')).toBeNull();
    fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent)
      .toContain('まだ停止完了ではありません');
    // 既存プレビュー側へも停止が伝播する
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止を要求中');
    expect(window.localStorage.getItem('origin-jarvis-unified-stop-v1')).toContain('stop_requested');
    // 回帰: 停止確認ボタンは閉じた折りたたみの中に隠さず、案内付きで外に出す。
    const confirmBox = screen.getByTestId('origin-jarvis-unified-stop-confirm');
    expect(confirmBox.textContent).toContain('相棒アプリは未接続です');
    expect(confirmBox.closest('details')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-ack-gesture')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-ack-not-connected').closest('details')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-details').hasAttribute('open')).toBe(false);
    // 回帰: 390pxで初期位置が下部バーに覆われたため、停止確認欄は
    // スクロール領域（unified-body）の外に置く。領域内へ戻すと再発する。
    expect(confirmBox.closest('[data-testid="origin-jarvis-unified-body"]')).toBeNull();
    expect(confirmBox.className).toContain('origin-jarvis__stop-confirm');

    fireEvent.click(screen.getByTestId('origin-jarvis-unified-ack-not-connected'));
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('緊急停止が完了しました');
    // 完了表示でも実機確認ではないことを明示し、記録にも残す（模擬ack廃止）。
    expect(document.body.textContent).toContain('相棒未接続・確認対象なしとして記録。実機確認ではありません');
    expect(window.localStorage.getItem('origin-jarvis-unified-stop-v1')).toContain('"state":"stopped"');
    expect(window.localStorage.getItem('origin-jarvis-unified-stop-v1')).toContain('not_connected');

    const resume = screen.getByTestId('origin-jarvis-unified-resume') as HTMLButtonElement;
    expect(resume.disabled).toBe(true);
    const radios = document.querySelectorAll<HTMLInputElement>(
      'input[name="origin-jarvis-unified-recovery"]',
    );
    fireEvent.click(radios[radios.length - 1]);
    expect(resume.disabled).toBe(false);
    fireEvent.click(resume);
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('待機中');
    expect(screen.getByTestId('origin-jarvis-status').textContent).not.toContain('停止');
  });

  it('A1: details未開の初期状態で緊急停止すると停止確認欄へ即時スクロールする（1回だけ）', () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      expect(screen.getByTestId('origin-jarvis-unified-details').hasAttribute('open')).toBe(false);
      expect(scrollIntoView).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
      const confirmBox = screen.getByTestId('origin-jarvis-unified-stop-confirm');
      expect(confirmBox.closest('details')).toBeNull();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.instances[0]).toBe(confirmBox);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
      // ackで停止完了しても再スクロールしない（手動スクロールを邪魔しない）。
      fireEvent.click(screen.getByTestId('origin-jarvis-unified-ack-not-connected'));
      expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('緊急停止が完了しました');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('ON時: 破損した停止記録は fail-closed で停止状態から始まる', () => {
    window.localStorage.setItem('origin-jarvis-unified-stop-v1', '{"v":1,"state":"running","checksum":"forged"}');
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    // 停止が既存プレビューへ伝播し、シートが強制表示される
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('緊急停止が完了しました');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('開けませんでした');
  });

  it('ガイド配線: 依頼文「履歴はどこ？」→計画→実行で実在要素へ注釈が出て、押さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    let clicks = 0;
    render(
      <>
        <button type="button" data-testid="history-drawer-toggle" onClick={() => { clicks += 1; }}>履歴</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '履歴はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('押しはしません');
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('履歴の場所を示す');
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('押していません');
    expect(clicks).toBe(0);
  });

  it('ガイド配線: 知らない対象・不可逆依頼は計画を作らず見える形で断る', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '天気予報はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('まだ案内できません');
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: 'メールを送信して' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('実行しません');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
  });

  it('ガード配線: 否定依頼「メールを送信しないで」は計画を作らず実行しないと返す', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: 'メールを送信しないで' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('実行しません');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
  });

  it('ガイド入力欄の計算質問「23×17はいくつですか」は391と答え、注釈・承認を出さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '23×17はいくつですか' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('391');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
  });

  it('ガイド入力欄の通常質問「何ができますか」は直接答え、注釈・承認を出さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '何ができますか' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('できることは3つです');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
  });

  it('ガイド入力欄の「今日は何曜日？」は曜日を直接答える', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '今日は何曜日？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toMatch(/今日は\d{4}年\d{1,2}月\d{1,2}日（[日月火水木金土]曜日）です/);
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
  });

  it('ガイド拒否: 「設定を押して」は入力欄直下に理由と次の手を常時表示し、押さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    let clicks = 0;
    render(
      <>
        <button type="button" data-testid="sidebar-settings" onClick={() => { clicks += 1; }}>設定</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '設定を押して' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    const feedback = screen.getByTestId('origin-jarvis-guide-feedback');
    expect(feedback.getAttribute('role')).toBe('status');
    expect(feedback.textContent).toContain('「設定」は押せません');
    expect(feedback.textContent).toContain('次の手：「設定はどこ？」');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    expect(clicks).toBe(0);
    // 同じ依頼を繰り返してもフィードバックは消えず再表示される（無言無反応にしない）
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('押せません');
    expect(clicks).toBe(0);
  });

  it('ガイド注釈: 狭い右端の対象でもラベルは縦帯にならず、未対応の依頼で前回注釈が消える', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(
      <>
        <button type="button" data-testid="history-drawer-toggle">履歴</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    const target = screen.getByTestId('history-drawer-toggle');
    target.getBoundingClientRect = () => ({
      x: 980, y: 10, top: 10, left: 980, right: 1010, bottom: 40,
      width: 30, height: 30, toJSON: () => ({}),
    }) as DOMRect;
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '履歴はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    const label = screen.getByTestId('origin-jarvis-guide-annotation-label');
    // 対象幅30pxに引きずられず読みやすい固定幅。右端では左へ寄せて画面内に収める
    expect(label.style.width).toBe('280px');
    expect(label.style.left).toBe('-240px');
    // 未対応の依頼では前回の注釈を残さない
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '天気予報はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('まだ案内できません');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
  });

  it('ガイド注釈: 390pxで履歴注釈がジェスチャーボタンへ重ならない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    try {
      render(
        <>
          <button type="button" data-testid="history-drawer-toggle">履歴</button>
          <div className="origin-gesture">
            <button type="button" className="origin-gesture__button">ジェスチャー</button>
          </div>
          <OriginJarvisPreviewPanel />
        </>,
      );
      const mockRect = (el: Element, left: number, top: number, width: number, height: number) => {
        (el as HTMLElement).getBoundingClientRect = () => ({
          x: left, y: top, top, left, right: left + width, bottom: top + height,
          width, height, toJSON: () => ({}),
        }) as DOMRect;
      };
      // 実画面の幾何: 履歴はヘッダー右端、ジェスチャーは top:72px の48px円
      mockRect(screen.getByTestId('history-drawer-toggle'), 292, 6, 82, 44);
      mockRect(document.querySelector('.origin-gesture')!, 330, 72, 48, 48);
      mockRect(document.querySelector('.origin-gesture__button')!, 330, 72, 48, 48);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '履歴はどこ？' } });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
      const box = screen.getByTestId('origin-jarvis-guide-annotation');
      const label = screen.getByTestId('origin-jarvis-guide-annotation-label');
      const labelLeft = parseFloat(box.style.left) + parseFloat(label.style.left);
      const labelTop = parseFloat(box.style.top) + parseFloat(label.style.top);
      const labelWidth = parseFloat(label.style.width);
      // ジェスチャー（330..378 × 72..120）と交わらないこと
      expect(labelLeft + labelWidth).toBeLessThanOrEqual(330 - 4);
      expect(labelLeft).toBeGreaterThanOrEqual(8);
      expect(labelTop).toBe(60);
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true });
    }
  });

  it('ガイド配線: 「設定はどこ？」でサイドバーの設定へ注釈が出て、押さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    let clicks = 0;
    render(
      <>
        <button type="button" data-testid="sidebar-settings" onClick={() => { clicks += 1; }}>設定</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '設定はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('設定の場所を示します');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
    expect(clicks).toBe(0);
  });

  it('ガイド配線: サイドバーが画面外なら新規画面の下部ナビ設定を示す', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(
      <>
        <button type="button" data-testid="sidebar-settings">設定</button>
        <button type="button" data-testid="origin-shell-v66-settings">設定</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    const offscreen = screen.getByTestId('sidebar-settings');
    offscreen.getBoundingClientRect = () => ({
      x: -232, y: 600, top: 600, left: -232, right: -32, bottom: 644,
      width: 200, height: 44, toJSON: () => ({}),
    }) as DOMRect;
    const nav = screen.getByTestId('origin-shell-v66-settings');
    nav.getBoundingClientRect = () => ({
      x: 200, y: 700, top: 700, left: 200, right: 280, bottom: 744,
      width: 80, height: 44, toJSON: () => ({}),
    }) as DOMRect;
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '設定はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    const box = screen.getByTestId('origin-jarvis-guide-annotation');
    expect(box.textContent).toContain('設定の場所を示す');
    // 注釈枠は下部ナビ（left 200）の位置に付く
    expect(box.style.left).toBe('196px');
  });

  // 2026-12-23 本番実測の再現: メイン入力の初回「設定はどこ？」が無反応。
  // Enterと送信ボタンはどちらも同じ handleSend→dispatch 経路なので、
  // ここでは dispatch そのものをシート閉状態（統一パネル未マウント）から送る。
  it('メイン入力: シート閉状態の初回「設定はどこ？」でも注釈と案内が出て、押さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    let clicks = 0;
    render(
      <>
        <button type="button" data-testid="sidebar-settings" onClick={() => { clicks += 1; }}>設定</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    // シートは閉じたまま（統一パネルは未マウント）
    expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
    act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
    expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('押していません');
    expect(clicks).toBe(0);
    // 2回目（シート開状態）も同じく処理される
    act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
    expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
    expect(clicks).toBe(0);
  });

  it('メイン入力: シート閉状態の初回「設定を押して」は拒否理由と次の手が出る', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
    act(() => { dispatchJarvisGuideRequest('設定を押して'); });
    const feedback = screen.getByTestId('origin-jarvis-guide-feedback');
    expect(feedback.textContent).toContain('「設定」は押せません');
    expect(feedback.textContent).toContain('次の手：「設定はどこ？」');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
  });

  it('メイン入力: シート開状態の「設定はどこ？」も注釈が出る（切り分け用）', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(
      <>
        <button type="button" data-testid="sidebar-settings">設定</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
    expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
  });

  it('メイン入力: 初回依頼でサイドバーが閉じていれば開いてから示す（400ms再試行）', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      let sidebarOpen = false;
      const onOpenSidebar = () => {
        sidebarOpen = true;
        const el = document.createElement('button');
        el.type = 'button';
        el.dataset.testid = 'sidebar-settings';
        el.textContent = '設定';
        document.body.appendChild(el);
      };
      window.addEventListener(JARVIS_OPEN_SIDEBAR_EVENT, onOpenSidebar);
      try {
        render(<OriginJarvisPreviewPanel />);
        act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
        expect(sidebarOpen).toBe(true);
        expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent)
          .toContain('サイドバーを開いて示します');
        act(() => { vi.advanceTimersByTime(400); });
        expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
      } finally {
        window.removeEventListener(JARVIS_OPEN_SIDEBAR_EVENT, onOpenSidebar);
        document.querySelector('[data-testid="sidebar-settings"]')?.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('ガイド配線: 対象が画面に無ければ成功と言わない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '履歴はどこ？' } });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('見つかりませんでした');
    expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
  });

  it('拒否文は最前面カードの1か所だけに出て、シート内と重複しない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    act(() => { dispatchJarvisGuideRequest('設定を押して'); });
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('「設定」は押せません');
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).not.toContain('押せません');
    expect(screen.getAllByText(/「設定」は押せません/)).toHaveLength(1);
  });

  // 2026-12-23 Preview実測（854×1851）: カード z-95・注釈 z-90 でも、
  // ドック (z-56) の重なり文脈の中ではサイドバー (z-60) の下に沈み、
  // 断片しか見えなかった。body直下ポータル＋サイドバー回避配置を固定する。
  it('854px幅: 案内カードはサイドバー領域と重ならず、カード・注釈はbody直下で最前面', () => {
    const cssText = readFileSync(resolve(process.cwd(), 'src/components/personal/OriginJarvisPreview.css'), 'utf8');
    expect(cssText).toContain('.origin-jarvis{position:relative;z-index:56}');
    const feedbackRule = cssText.match(/\.origin-jarvis__guide-feedback\{[^}]*\}/)?.[0] ?? '';
    expect(feedbackRule).toContain('position:fixed');
    expect(feedbackRule).toContain('top:68px');
    expect(feedbackRule).toContain('z-index:95');
    expect(feedbackRule).toContain('pointer-events:none');
    // 640px以上の配置計算: 左244px・幅320px上限。
    // 854px幅では 244〜564px に収まり、サイドバー幅232pxと重ならず、
    // 右端854pxの内側で全文が読める。
    const wideRule = cssText.match(/@media \(min-width:640px\)\{\s*\.origin-jarvis__guide-feedback\{([^}]*)\}/)?.[1] ?? '';
    expect(wideRule).toContain('left:244px');
    expect(wideRule).toContain('width:min(320px,calc(100vw - 256px))');
    const sidebarWidth = 232;
    const cardLeft = 244;
    const cardWidth = Math.min(320, 854 - 256);
    expect(cardLeft).toBeGreaterThanOrEqual(sidebarWidth);
    expect(cardLeft + cardWidth).toBeLessThanOrEqual(854);
    // 注釈の表示層はサイドバー(z-60)・スクリム(z-55)より前面
    const annotationRule = cssText.match(/\.origin-jarvis__annotation\{[^}]*\}/)?.[0] ?? '';
    expect(annotationRule).toContain('z-index:90');
    // 実DOMでもカード・注釈はドックの外（body直下）にあり、拒否文は1か所だけ
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(
      <>
        <button type="button" data-testid="sidebar-settings">設定</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    let closeCount = 0;
    const onClose = () => { closeCount += 1; };
    window.addEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, onClose);
    act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
    // 設定案内中はサイドバーを開いたままにする（閉じると対象が消える）
    expect(closeCount).toBe(0);
    const annotation = screen.getByTestId('origin-jarvis-guide-annotation');
    expect(annotation.parentElement).toBe(document.body);
    expect(annotation.closest('.origin-jarvis')).toBeNull();
    const feedback = screen.getByTestId('origin-jarvis-guide-feedback');
    expect(feedback.parentElement).toBe(document.body);
    expect(feedback.closest('.origin-jarvis')).toBeNull();
    act(() => { dispatchJarvisGuideRequest('設定を押して'); });
    // 拒否では自動開放サイドバー／ぼかしを閉じる合図が出る
    expect(closeCount).toBe(1);
    window.removeEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, onClose);
    expect(screen.getAllByTestId('origin-jarvis-guide-feedback')).toHaveLength(1);
    expect(screen.getAllByText(/「設定」は押せません/)).toHaveLength(1);
    expect(screen.getByTestId('origin-jarvis-guide-feedback').parentElement).toBe(document.body);
  });

  // 2026-12-23 本番実測の再現: 通常質問でシートが縮小（パネル再マウント）した後の
  // 「設定はどこ？」再送が id_conflict で失敗し、強調が出なかった。
  it('メイン入力: 縮小後の「設定はどこ？」再送でも毎回注釈が出て、内部コード名を出さない', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(
        <>
          <button type="button" data-testid="sidebar-settings">設定</button>
          <button type="button" data-testid="history-drawer-toggle">履歴</button>
          <OriginJarvisPreviewPanel />
        </>,
      );
      act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
      expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
      act(() => { dispatchJarvisGuideRequest('履歴はどこ？'); });
      expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('履歴の場所を示す');
      // 通常質問相当: シート縮小で統一パネルがアンマウントされる
      act(() => { dispatchJarvisMinimize(); });
      act(() => { vi.advanceTimersByTime(400); });
      expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
      // 再送1回目・2回目とも強調が出る
      act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
      expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).not.toContain('id_conflict');
      act(() => { dispatchJarvisGuideRequest('設定はどこ？'); });
      expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).not.toContain('id_conflict');
      // 注釈は6秒では消えず、10秒で消える（視認時間の確保）
      act(() => { vi.advanceTimersByTime(6000); });
      expect(screen.queryByTestId('origin-jarvis-guide-annotation')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(4000); });
      expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('通常質問の合図でシートが小さくなり、回答を覆わない', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      expect(screen.getByTestId('origin-jarvis-unified')).toBeTruthy();
      act(() => { dispatchJarvisMinimize(); });
      act(() => { vi.advanceTimersByTime(400); });
      expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-mini');
      expect(screen.queryByTestId('origin-jarvis-unified')).toBeNull();
      expect(screen.getByTestId('origin-jarvis-expand')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  // Antigravity改善（2026-12-24）: 初期表示・チップ・2択・拒否ボタン・
  // 承認カードの「やめる」・処理中表示と連打対策。
  it('初期表示: 見出し・読み取り専用・安心表示・役割2行・質問例チップ4個', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    const panel = screen.getByTestId('origin-jarvis-unified');
    expect(panel.textContent).toContain('JARVIS（プレビュー・限定公開）');
    expect(screen.getByTestId('origin-jarvis-readonly-status').textContent)
      .toContain('読み取り専用・待機中');
    // 安全表示は下部バーのピル1か所だけ（重複解消、外部指摘）
    expect(screen.getByTestId('origin-jarvis-safety').textContent).toContain('送信なし・0円・学習なし');
    expect(panel.textContent).not.toContain('送信なし・0円・学習なし');
    expect(panel.textContent).toContain('画面内の場所の案内と簡単な質問に答えます');
    expect(panel.textContent).toContain('ボタンの自動操作や外部アプリ・端末全体の操作はしません');
    const chips = screen.getAllByTestId('origin-jarvis-guide-chip');
    expect(chips.map((c) => c.textContent)).toEqual([
      '履歴はどこ？', '設定はどこ？', '何ができる？', '23×17はいくつですか',
    ]);
    // スマホ2×2・タップ44px以上はCSSで固定する。
    const cssText = readFileSync(resolve(process.cwd(), 'src/components/personal/OriginJarvisPreview.css'), 'utf8');
    expect(cssText).toContain('.origin-jarvis__guide-chips{display:grid;grid-template-columns:repeat(2,1fr)');
    expect(cssText).toContain('.origin-jarvis__guide-chip{min-height:48px;min-width:44px');
    // チップはタップで入力・実行される。
    fireEvent.click(chips[2]!);
    expect((screen.getByTestId('origin-jarvis-guide-request') as HTMLInputElement).value).toBe('何ができる？');
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('できることは3つです');
  });

  it('質問例チップ「履歴はどこ？」で注釈が出て、押さない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    let clicks = 0;
    render(
      <>
        <button type="button" data-testid="history-drawer-toggle" onClick={() => { clicks += 1; }}>履歴</button>
        <OriginJarvisPreviewPanel />
      </>,
    );
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getAllByTestId('origin-jarvis-guide-chip')[0]!);
    expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('履歴の場所を示す');
    expect(clicks).toBe(0);
  });

  it('2択確認: 「履歴見たい」で選択肢チップが出て、選ぶと場所を示す', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(
        <>
          <button type="button" data-testid="history-drawer-toggle">履歴</button>
          <OriginJarvisPreviewPanel />
        </>,
      );
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '履歴見たい' } });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      const choices = screen.getAllByTestId('origin-jarvis-guide-choice');
      expect(choices.map((c) => c.textContent)).toEqual(['履歴の場所を示す', '履歴について質問する']);
      act(() => { vi.advanceTimersByTime(350); });
      fireEvent.click(choices[0]!);
      expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('履歴の場所を示す');
    } finally {
      vi.useRealTimers();
    }
  });

  it('拒否フィードバック: [もう一度枠表示]で場所を示し、[案内を消す]で消える', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      let clicks = 0;
      render(
        <>
          <button type="button" data-testid="sidebar-settings" onClick={() => { clicks += 1; }}>設定</button>
          <OriginJarvisPreviewPanel />
        </>,
      );
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '設定を押して' } });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('「設定」は押せません');
      expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
      act(() => { vi.advanceTimersByTime(350); });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-replay'));
      expect(screen.getByTestId('origin-jarvis-guide-annotation').textContent).toContain('設定の場所を示す');
      expect(clicks).toBe(0);
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-dismiss'));
      expect(screen.queryByTestId('origin-jarvis-guide-feedback')).toBeNull();
      expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('承認カード: 「やめる（実行しない）」が主ボタンで、押すと未実行表示になる', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    expect(screen.getByTestId('origin-jarvis-unified-card')).toBeTruthy();
    const cancel = screen.getByTestId('origin-jarvis-unified-cancel');
    expect(cancel.textContent).toContain('やめる（実行しない）');
    expect(cancel.className).toContain('origin-jarvis__btn--primary');
    fireEvent.click(cancel);
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
      .toBe('中止しました。操作は実行されていません。');
    expect(screen.queryByTestId('origin-jarvis-unified-approve')).toBeNull();
  });

  it('無言ゼロ: 処理中表示＋停止ボタン、連打は無効化、完了で消える', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '何ができますか' } });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      expect(screen.getByTestId('origin-jarvis-guide-processing').textContent).toContain('確認しています…');
      expect(screen.getByTestId('origin-jarvis-guide-processing-stop')).toBeTruthy();
      const submit = screen.getByTestId('origin-jarvis-guide-plan') as HTMLButtonElement;
      expect(submit.getAttribute('aria-disabled')).toBe('true');
      // 連打してもフィードバックは1枠のまま。
      fireEvent.click(submit);
      expect(screen.getAllByTestId('origin-jarvis-guide-feedback')).toHaveLength(1);
      act(() => { vi.advanceTimersByTime(350); });
      expect(screen.queryByTestId('origin-jarvis-guide-processing')).toBeNull();
      expect(submit.getAttribute('aria-disabled')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('無言ゼロ: 処理中の停止で未実行の文言が出る', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), { target: { value: '何ができますか' } });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-processing-stop'));
      expect(screen.queryByTestId('origin-jarvis-guide-processing')).toBeNull();
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent)
        .toContain('以降の表示を止めました');
    } finally {
      vi.useRealTimers();
    }
  });

  // 残欠陥②回帰（2026-12-24）: 承認後に「やめる」を押したら、
  // 後から実行ボタンを押しても実行できない（旧欠陥は表示削除のみ）。
  it('承認カード: 承認後にやめると、実行ボタンを押しても実行されない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-start'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-plan'));
    expect(screen.getByTestId('origin-jarvis-unified-card')).toBeTruthy();
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
      .toContain('画面で承認しました');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-cancel'));
    expect(screen.queryByTestId('origin-jarvis-unified-card')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
      .toBe('中止しました。操作は実行されていません。');
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent)
      .toContain('中止しました（実行していません）');
    // 中止後は実行ボタン自体が消え、実行されない（第3回指摘・2ボタン化）。
    expect(screen.queryByTestId('origin-jarvis-unified-execute')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-unified').textContent)
      .toContain('実行記録 0件');
  });

  // タイムアウト描画（外部指摘）: watchdog発火時に文言が実DOMへ描画され、
  // 「案内を消す」が押せること。同期処理では通常発火しないため、
  // ガード注入で完了申告なしの状態を決定的に作る。
  it('タイムアウト: 文言が実DOMに描画され「案内を消す」が押せる', () => {
    vi.useFakeTimers();
    try {
      const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
      render(
        <OriginJarvisUnifiedPanel
          endpoint={endpoint}
          brain={new BrainClient()}
          deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC判定（テスト）' }}
          persistStop={() => {}}
          onEmergencyStop={() => {}}
          createGuideGuard={(options) => {
            const guard = createJarvisProcessingGuard(options);
            // 完了申告が来ない処理を模す: begin直後にcompleteを無効化する。
            return { ...guard, complete: () => false };
          }}
        />,
      );
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
        target: { value: '履歴はどこ？' },
      });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      act(() => { vi.advanceTimersByTime(5000); });
      const feedback = screen.getByTestId('origin-jarvis-guide-feedback');
      expect(feedback.textContent).toContain(JARVIS_GUIDE_TIMEOUT_MESSAGE.split('\n')[0]);
      const dismiss = screen.getByTestId('origin-jarvis-guide-dismiss') as HTMLButtonElement;
      expect(dismiss.disabled).toBe(false);
      fireEvent.click(dismiss);
      expect(screen.queryByTestId('origin-jarvis-guide-feedback')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // J13検証用遅延注入: 専用クエリ時のみ完了申告を遅らせ、実タイマー経路で
  // watchdog（5000ms）が発火してタイムアウト文言が出ること。遅れた完了
  // （6000ms）は無効で表示を上書きせず、注入は1回限りで失効すること。
  it('J13遅延注入: 5000msでタイムアウト表示、遅れた完了は無効、2回目は通常動作', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(
        null, '', '/?jarvis=preview&jarvisUnified=1&jarvisDelayMs=6000',
      );
      const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
      render(
        <OriginJarvisUnifiedPanel
          endpoint={endpoint}
          brain={new BrainClient()}
          deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC判定（テスト）' }}
          persistStop={() => {}}
          onEmergencyStop={() => {}}
        />,
      );
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
        target: { value: '履歴はどこ？' },
      });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      expect(screen.getByTestId('origin-jarvis-guide-processing').textContent)
        .toContain('検証用に遅延中');
      act(() => { vi.advanceTimersByTime(4999); });
      expect(screen.queryByTestId('origin-jarvis-guide-feedback')).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      const feedback = screen.getByTestId('origin-jarvis-guide-feedback');
      expect(feedback.textContent).toContain(JARVIS_GUIDE_TIMEOUT_MESSAGE.split('\n')[0]);
      expect(screen.queryByTestId('origin-jarvis-guide-processing')).toBeNull();
      // 遅れた完了（6000ms到達）は実行も表示上書きもしない。
      act(() => { vi.advanceTimersByTime(2000); });
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent)
        .toContain(JARVIS_GUIDE_TIMEOUT_MESSAGE.split('\n')[0]);
      expect(screen.queryByTestId('origin-jarvis-guide-annotation')).toBeNull();
      // 注入は1回限り失効: 2回目は遅延なしで即時に結果が出る。
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
        target: { value: '23×17はいくつですか' },
      });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent)
        .not.toContain(JARVIS_GUIDE_TIMEOUT_MESSAGE.split('\n')[0]);
      expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('391');
    } finally {
      vi.useRealTimers();
    }
  });

  it('J13遅延注入: 遅延中の「止める」は即時有効で、後からタイムアウトも結果も出ない', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(
        null, '', '/?jarvis=preview&jarvisUnified=1&jarvisDelayMs=6000',
      );
      const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
      render(
        <OriginJarvisUnifiedPanel
          endpoint={endpoint}
          brain={new BrainClient()}
          deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC判定（テスト）' }}
          persistStop={() => {}}
          onEmergencyStop={() => {}}
        />,
      );
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
        target: { value: '履歴はどこ？' },
      });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      act(() => { vi.advanceTimersByTime(1000); });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-processing-stop'));
      expect(screen.queryByTestId('origin-jarvis-guide-processing')).toBeNull();
      act(() => { vi.advanceTimersByTime(10000); });
      const feedback = screen.getByTestId('origin-jarvis-guide-feedback');
      expect(feedback.textContent).toContain('以降の表示を止めました');
      expect(feedback.textContent)
        .not.toContain(JARVIS_GUIDE_TIMEOUT_MESSAGE.split('\n')[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('J13遅延注入: 遅延中の緊急停止でwatchdogも止まり、停止表示へタイムアウトが重ならない', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(
        null, '', '/?jarvis=preview&jarvisUnified=1&jarvisDelayMs=6000',
      );
      const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
      render(
        <OriginJarvisUnifiedPanel
          endpoint={endpoint}
          brain={new BrainClient()}
          deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC判定（テスト）' }}
          persistStop={() => {}}
          onEmergencyStop={() => {}}
        />,
      );
      fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
        target: { value: '履歴はどこ？' },
      });
      fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
      act(() => { vi.advanceTimersByTime(1000); });
      act(() => { endpoint.screenEmergencyStop(); });
      // 心拍の再描画で停止遷移を反映させる。
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.queryByTestId('origin-jarvis-guide-processing')).toBeNull();
      act(() => { vi.advanceTimersByTime(10000); });
      expect(screen.queryByTestId('origin-jarvis-guide-feedback')).toBeNull();
      expect(screen.getByTestId('origin-jarvis-unified-message').textContent)
        .toContain('緊急停止を要求しました');
    } finally {
      vi.useRealTimers();
    }
  });

  it('J13遅延注入: クエリなしでは通常動作（即時回答・遅延表示なし）', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
    render(
      <OriginJarvisUnifiedPanel
        endpoint={endpoint}
        brain={new BrainClient()}
        deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC判定（テスト）' }}
        persistStop={() => {}}
        onEmergencyStop={() => {}}
      />,
    );
    fireEvent.change(screen.getByTestId('origin-jarvis-guide-request'), {
      target: { value: '23×17はいくつですか' },
    });
    fireEvent.click(screen.getByTestId('origin-jarvis-guide-plan'));
    expect(screen.getByTestId('origin-jarvis-guide-feedback').textContent).toContain('391');
  });
});

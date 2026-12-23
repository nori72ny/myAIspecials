import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';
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
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('dry-runとして記録');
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

    // 承認前の実行は拒否される
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('実行しませんでした');

    fireEvent.click(screen.getByTestId('origin-jarvis-unified-approve'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-execute'));
    expect(screen.getByTestId('origin-jarvis-unified-message').textContent).toContain('dry-runとして記録');
    expect(screen.getByTestId('origin-jarvis-unified').textContent).toContain('つながり確認 正常');
  });

  it('ON時: 緊急停止はack完了まで完了と言わず、再開は理由選択後のみ', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-stop'));
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent)
      .toContain('まだ停止完了ではありません');
    // 既存プレビュー側へも停止が伝播する
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止完了');
    expect(window.localStorage.getItem('origin-jarvis-unified-stop-v1')).toContain('stop_requested');

    fireEvent.click(screen.getByTestId('origin-jarvis-unified-ack-gesture'));
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent)
      .toContain('まだ停止完了ではありません');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-ack-transport'));
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('緊急停止が完了しました');
    expect(window.localStorage.getItem('origin-jarvis-unified-stop-v1')).toContain('"state":"stopped"');

    const resume = screen.getByTestId('origin-jarvis-unified-resume') as HTMLButtonElement;
    expect(resume.disabled).toBe(true);
    const radios = screen.getAllByRole('radio');
    // 統一コア側の再開理由（後半のラジオ群）を選ぶ
    fireEvent.click(radios[radios.length - 1]);
    expect(resume.disabled).toBe(false);
    fireEvent.click(resume);
    expect(screen.getByTestId('origin-jarvis-unified-state').textContent).toContain('待機中');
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
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('JARVIS 下部ドック＋ボトムシート', () => {
  beforeEach(() => { window.localStorage.clear(); });
  it('初期は1行バーのみで、緊急停止と状態が常時見える', () => {
    render(<OriginJarvisPreviewPanel />);
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('待機中');
    expect(screen.getByTestId('origin-jarvis-stop')).toBeTruthy();
    expect(screen.queryByTestId('origin-jarvis-start-read')).toBeNull();
  });

  it('開くと説明と計画ボタン、承認待ちではカードと承認ボタンが出る', async () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.getByText(/承認されるまで実行しません/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('origin-jarvis-start-read'));
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('承認待ち');
    expect(screen.getByTestId('origin-jarvis-card')).toBeTruthy();
    expect(screen.getByTestId('origin-jarvis-stop')).toBeTruthy();
    // 誤承認防止: カード表示直後は承認が無効、350ms後に有効
    expect((screen.getByTestId('origin-jarvis-approve') as HTMLButtonElement).disabled).toBe(true);
    await vi.waitFor(() => expect((screen.getByTestId('origin-jarvis-approve') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('origin-jarvis-approve'));
    expect(screen.getByTestId('origin-jarvis-terminal').textContent).toContain('外部送信・書き込みはしていません');
  });

  it('承認カードに照合番号・期限・保存先が出て、危険計画のボタンは実行を約束しない', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-blocked'));
    for (const h of ['対象','影響','可逆性','根拠']) expect(screen.getByText(h)).toBeTruthy();
    expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-awaiting');
    expect(screen.getByText('照合番号')).toBeTruthy();
    expect(screen.getByText('保存先')).toBeTruthy();
    expect(screen.getByTestId('origin-jarvis-expiry').textContent).toMatch(/あと\d+秒/);
    expect(screen.getByTestId('origin-jarvis-approve').textContent).toContain('実行せず止める');
    expect(screen.getByTestId('origin-jarvis-safety').textContent).toContain('送信なし');
    // P0: 承認文が自己矛盾しない（外部送信計画に「含みません」と言わない）
    expect(screen.getByTestId('origin-jarvis-card').textContent).toContain('実行できません');
    expect(screen.getByTestId('origin-jarvis-card').textContent).not.toContain('外部送信・書き込みは含みません');
    // P0: 承認／取消はスクロール領域外の固定行にあり初期表示で見える
    const actions = screen.getByTestId('origin-jarvis-actions');
    expect(actions.contains(screen.getByTestId('origin-jarvis-approve'))).toBe(true);
    expect(actions.contains(screen.getByTestId('origin-jarvis-cancel'))).toBe(true);
    expect(actions.closest('.origin-jarvis__scroll')).toBeNull();
    // P0: シート競合防止（承認待ちは閉じられない）
    expect((screen.getByTestId('origin-jarvis-toggle') as HTMLButtonElement).disabled).toBe(true);
  });

  it('緊急停止でカードが無効化され再開導線が出る', async () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-blocked'));
    fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
    // P0: 要求中と停止完了を区別する
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止を要求中');
    await vi.waitFor(() => expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('読み取り専用・停止完了'));
    // P0: 再読込・フラグ落ちでも消えないようラッチが残る
    expect(window.localStorage.getItem('origin-jarvis-halt-latch-v1')).toBe('halted');
    expect(screen.queryByTestId('origin-jarvis-approve')).toBeNull();
    expect(screen.getByText('誤って止めました')).toBeTruthy();
    expect((screen.getByTestId('origin-jarvis-recover') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/誤って止めました/));
    fireEvent.click(screen.getByTestId('origin-jarvis-recover'));
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('待機中');
    expect(window.localStorage.getItem('origin-jarvis-halt-latch-v1')).toBeNull();
  });
});

describe('JARVIS 緊急停止確定タイマー', () => {
  beforeEach(() => { window.localStorage.clear(); });
  it('確定前にアンマウントしてもタイマーが残らず、停止ラッチは保存される', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
      expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止を要求中');
      // 30ms確定タイマーが発火する前にアンマウントする
      unmount();
      // アンマウント時に確定だけ同期で済み、ラッチが残る
      expect(window.localStorage.getItem('origin-jarvis-halt-latch-v1')).toBe('halted');
      // 未クリアタイマーが環境終了後に発火しない（window is not defined回帰）
      expect(() => act(() => { vi.advanceTimersByTime(1000); })).not.toThrow();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe('JARVIS dock P0 UI fixes', () => {
  beforeEach(() => { window.localStorage.clear(); });

  it('停止ラッチが残っていれば初期表示から停止完了で再開できる', () => {
    window.localStorage.setItem('origin-jarvis-halt-latch-v1', 'halted');
    render(<OriginJarvisPreviewPanel />);
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止完了');
    expect(screen.getByText('誤って止めました')).toBeTruthy();
  });

  it('安全ピルは保存領域が壊れていると安全を主張しない', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      render(<OriginJarvisPreviewPanel />);
      expect(screen.getByTestId('origin-jarvis-safety').textContent).toContain('安全状態を確認できません');
    } finally { spy.mockRestore(); }
  });

  it('承認の二重押しでも終端は1回だけ', async () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-read'));
    const approve = screen.getByTestId('origin-jarvis-approve');
    await vi.waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(screen.getByTestId('origin-jarvis-terminal').textContent).toContain('外部送信・書き込みはしていません');
    expect(screen.getByTestId('origin-jarvis-audit').textContent).toContain('記録 2件');
  });
});

describe('JARVIS dock chip fix', () => {
  beforeEach(() => { window.localStorage.clear(); });
  it('シート上限はデスクトップ38dvh・狭幅46dvhで提案チップを隠さない', () => {
    const cssText = readFileSync(resolve(process.cwd(), 'src/components/personal/OriginJarvisPreview.css'), 'utf8');
    expect(cssText).toContain('max-height:38dvh');
    expect(cssText).toContain('max-height:46dvh');
    expect(cssText).not.toContain('max-height:62dvh');
  });
  it('再開成功時に親へ通知し表示条件を再判定できる', () => {
    window.localStorage.setItem('origin-jarvis-halt-latch-v1', 'halted');
    const onRecovered = vi.fn();
    render(<OriginJarvisPreviewPanel onRecovered={onRecovered} />);
    fireEvent.click(screen.getByLabelText(/誤って止めました/));
    fireEvent.click(screen.getByTestId('origin-jarvis-recover'));
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('origin-jarvis-halt-latch-v1')).toBeNull();
  });
});

describe('JARVIS dock minimize', () => {
  beforeEach(() => { window.localStorage.clear(); });
  it('小さく→ミニ表示、開く→復帰し、フォーカスが移る', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-minimize'));
    expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-mini');
    // 状態・安全表示はDOMに残りスクリーンリーダーへ届く
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('待機中');
    expect(screen.getByTestId('origin-jarvis-safety').textContent).toContain('送信なし');
    fireEvent.click(screen.getByTestId('origin-jarvis-expand'));
    expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
    expect(screen.getByTestId('origin-jarvis-stop')).toBeTruthy();
  });
  it('承認待ち・停止中では小さくできない', async () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-read'));
    expect(screen.queryByTestId('origin-jarvis-minimize')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
    fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
    await vi.waitFor(() => expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止完了'));
    expect(screen.queryByTestId('origin-jarvis-minimize')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
  });
  it('待機12秒で自動ミニ化するが、フォーカス中はしない', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<OriginJarvisPreviewPanel />);
      act(() => { vi.advanceTimersByTime(11999); });
      expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-mini');
      unmount();
      render(<OriginJarvisPreviewPanel />);
      fireEvent.focus(screen.getByTestId('origin-jarvis-toggle'));
      act(() => { vi.advanceTimersByTime(30000); });
      expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
      // ドック内へフォーカス移動しても解除されない
      fireEvent.blur(screen.getByTestId('origin-jarvis-toggle'), { relatedTarget: screen.getByTestId('origin-jarvis-stop') });
      fireEvent.focus(screen.getByTestId('origin-jarvis-stop'));
      act(() => { vi.advanceTimersByTime(30000); });
      expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
      fireEvent.blur(screen.getByTestId('origin-jarvis-stop'), { relatedTarget: document.body });
      act(() => { vi.advanceTimersByTime(12000); });
      expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-mini');
    } finally { vi.useRealTimers(); }
  });
  it('シートを開いた状態から小さくすると閉じアニメ後にミニ化する', () => {
    vi.useFakeTimers();
    try {
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.click(screen.getByTestId('origin-jarvis-minimize'));
      expect(screen.getByTestId('origin-jarvis-preview').className).not.toContain('is-mini');
      act(() => { vi.advanceTimersByTime(340); });
      expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-mini');
      expect(screen.queryByTestId('origin-jarvis-start-read')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it('Escapeでシートを閉じられる', () => {
    vi.useFakeTimers();
    try {
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      expect(screen.getByTestId('origin-jarvis-start-read')).toBeTruthy();
      fireEvent.keyDown(screen.getByTestId('origin-jarvis-preview'), { key: 'Escape' });
      act(() => { vi.advanceTimersByTime(340); });
      expect(screen.queryByTestId('origin-jarvis-start-read')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it('reduced-motionでは待ち時間なしで即時ミニ化する', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    try {
      render(<OriginJarvisPreviewPanel />);
      fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
      fireEvent.click(screen.getByTestId('origin-jarvis-minimize'));
      expect(screen.getByTestId('origin-jarvis-preview').className).toContain('is-mini');
      expect(screen.queryByTestId('origin-jarvis-start-read')).toBeNull();
    } finally { window.matchMedia = original; }
  });
  it('CSS: ミニ幅148px・44px・滑らかな遷移・reduced-motion・SR保持', () => {
    const cssText = readFileSync(resolve(process.cwd(), 'src/components/personal/OriginJarvisPreview.css'), 'utf8');
    expect(cssText).toContain('width:148px');
    expect(cssText).toContain('min-height:44px');
    expect(cssText).toContain('grid-template-rows:0fr');
    expect(cssText).toContain('prefers-reduced-motion:reduce');
    // 状態・安全ピルはvisibilityで消さない（ライブリージョン保持）
    const miniStatus = cssText.match(/\.origin-jarvis\.is-mini \.origin-jarvis__status[^{]*\{([^}]*)\}/);
    expect(miniStatus?.[1]).not.toContain('visibility:hidden');
    // 停止・開閉はタブ順から外す
    expect(cssText).toContain('.origin-jarvis.is-mini .origin-jarvis__btn--stop');
    expect(cssText).toContain('.origin-jarvis__minimize ~ [data-testid="origin-jarvis-toggle"]{margin-left:0}');
  });
});

describe('JARVIS 司令塔要約（Antigravity Mobile原則の不足分）', () => {
  beforeEach(() => { window.localStorage.clear(); });
  it('開くと実行場所・通知方針・チェックリストが最前面に出る', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    const deck = screen.getByTestId('origin-jarvis-command-deck');
    expect(deck.getAttribute('data-primary')).toBe('running');
    expect(deck.textContent).toContain('実行場所：この端末のブラウザ内');
    expect(deck.textContent).toContain('止まったとき');
    expect(deck.textContent).toContain('片手の親指');
    expect(screen.getByLabelText('進み具合チェックリスト')).toBeTruthy();
    // 途中経過では読み上げ通知しない
    expect(deck.getAttribute('aria-live')).toBe('off');
  });
  it('承認待ちでは判断待ちが前面で、承認ボタンは固定行のまま', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-read'));
    const deck = screen.getByTestId('origin-jarvis-command-deck');
    expect(deck.getAttribute('data-primary')).toBe('needs-you');
    expect(deck.textContent).toContain('判断待ち');
    const scroll = deck.closest('.origin-jarvis__scroll');
    expect(scroll?.firstElementChild).toBe(deck);
    expect(screen.getByTestId('origin-jarvis-actions').contains(screen.getByTestId('origin-jarvis-approve'))).toBe(true);
  });
});

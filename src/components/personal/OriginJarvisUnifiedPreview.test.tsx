import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';

// 統一コア配線: 既定OFFでは一切表示されず、
// ?jarvis=preview&jarvisUnified=1 のときだけ計画窓・承認・停止・監査が出る。
describe('JARVIS統一コア限定接続', () => {
  beforeEach(() => { window.localStorage.clear(); });
  afterEach(() => { window.history.replaceState(null, '', '/'); });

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
});

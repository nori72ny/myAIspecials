import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';

describe('JARVIS 下部ドック＋ボトムシート', () => {
  it('初期は1行バーのみで、緊急停止と状態が常時見える', () => {
    render(<OriginJarvisPreviewPanel />);
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('待機中');
    expect(screen.getByTestId('origin-jarvis-stop')).toBeTruthy();
    expect(screen.queryByTestId('origin-jarvis-start-read')).toBeNull();
  });

  it('開くと説明と計画ボタン、承認待ちではカードと承認ボタンが出る', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    expect(screen.getByText(/承認されるまで実行しません/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('origin-jarvis-start-read'));
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('承認待ち');
    expect(screen.getByTestId('origin-jarvis-card')).toBeTruthy();
    expect(screen.getByTestId('origin-jarvis-stop')).toBeTruthy();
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
  });

  it('緊急停止でカードが無効化され再開導線が出る', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-blocked'));
    fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止中');
    expect(screen.queryByTestId('origin-jarvis-approve')).toBeNull();
    expect(screen.getByText('誤って止めました')).toBeTruthy();
    expect((screen.getByTestId('origin-jarvis-recover') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/誤って止めました/));
    fireEvent.click(screen.getByTestId('origin-jarvis-recover'));
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('待機中');
  });
});

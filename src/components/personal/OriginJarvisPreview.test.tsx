import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';

describe('JARVIS 1行バー＋展開シート', () => {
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

  it('右上ジェスチャーボタンと重ならない右余白を確保する', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/personal/OriginJarvisPreview.css'),
      'utf8',
    );
    // デスクトップ: ジェスチャー説明文168px＋余白。スマホ: 48px円形＋余白。
    expect(css).toContain('176px + env(safe-area-inset-right,0px)');
    expect(css).toContain('@media (max-width:639px){.origin-jarvis{margin-right:calc(72px');
  });

  it('緊急停止でカードが無効化され再開導線が出る', () => {
    render(<OriginJarvisPreviewPanel />);
    fireEvent.click(screen.getByTestId('origin-jarvis-toggle'));
    fireEvent.click(screen.getByTestId('origin-jarvis-start-blocked'));
    fireEvent.click(screen.getByTestId('origin-jarvis-stop'));
    expect(screen.getByTestId('origin-jarvis-status').textContent).toContain('停止中');
    expect(screen.queryByTestId('origin-jarvis-approve')).toBeNull();
    expect(screen.getByText(/誤って止めました → 再開する/)).toBeTruthy();
  });
});

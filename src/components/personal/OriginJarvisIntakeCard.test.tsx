import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OriginJarvisIntakeCard } from './OriginJarvisIntakeCard';
import { encodeIntakeFragment } from '../../agent/jarvisBoundary/intake/jarvisRequestIntake.js';
import {
  JARVIS_INTAKE_DRAFT_EVENT,
  resolveJarvisIntakeEnabled,
} from '../../agent/jarvisBoundary/intake/jarvisIntakeWiring.js';
import { ScreenPressIssuer } from '../../agent/jarvisBoundary/step2/gateStore.js';

// 会話接続配線: 既定OFF、限定URLでのみ確認カード、画面ボタンで下書き合図のみ。
// 自動送信の経路は存在しない。
describe('JARVIS会話接続 確認カード', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  const openWith = (search: string, text = '明日の天気を調べて', issuedAt = Date.now()) => {
    const fragment = encodeIntakeFragment({
      v: 1,
      id: 'nonce-1234567890abcd',
      issuedAt,
      text,
    });
    window.history.replaceState(null, '', `/${search}${fragment}`);
  };

  it('有効化は限定URL配下のみ（既定OFF）', () => {
    expect(resolveJarvisIntakeEnabled('')).toBe(false);
    expect(resolveJarvisIntakeEnabled('?jarvis=preview')).toBe(false);
    expect(resolveJarvisIntakeEnabled('?jarvisUnified=1')).toBe(false);
    expect(resolveJarvisIntakeEnabled('?jarvis=preview&jarvisUnified=1')).toBe(true);
  });

  it('フラグメントなしでは何も表示しない', () => {
    window.history.replaceState(null, '', '/?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisIntakeCard />);
    expect(screen.queryByTestId('origin-jarvis-intake-card')).toBeNull();
  });

  it('限定URLでは確認カードを表示し、フラグメントを履歴から消す', () => {
    openWith('?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisIntakeCard />);
    expect(screen.getByTestId('origin-jarvis-intake-text').textContent).toBe('明日の天気を調べて');
    expect(window.location.hash).toBe('');
    expect(screen.getByTestId('origin-jarvis-intake-confirm')).toBeTruthy();
  });

  it('画面ボタンで下書き合図だけを出し、カードは消える（送信しない）', () => {
    openWith('?jarvis=preview&jarvisUnified=1');
    const drafts: string[] = [];
    const listener = (event: Event) => {
      drafts.push((event as CustomEvent<{ text: string }>).detail.text);
    };
    window.addEventListener(JARVIS_INTAKE_DRAFT_EVENT, listener);
    try {
      render(
        <OriginJarvisIntakeCard pressIssuer={new ScreenPressIssuer(Date.now, () => true)} />,
      );
      fireEvent.click(screen.getByTestId('origin-jarvis-intake-confirm'));
      expect(drafts).toEqual(['明日の天気を調べて']);
      expect(screen.queryByTestId('origin-jarvis-intake-card')).toBeNull();
    } finally {
      window.removeEventListener(JARVIS_INTAKE_DRAFT_EVENT, listener);
    }
  });

  it('合成クリック（実イベントでない押下）では下書きに入らない', () => {
    openWith('?jarvis=preview&jarvisUnified=1');
    const drafts: string[] = [];
    const listener = (event: Event) => {
      drafts.push((event as CustomEvent<{ text: string }>).detail.text);
    };
    window.addEventListener(JARVIS_INTAKE_DRAFT_EVENT, listener);
    try {
      render(<OriginJarvisIntakeCard />);
      fireEvent.click(screen.getByTestId('origin-jarvis-intake-confirm'));
      expect(drafts).toEqual([]);
      expect(screen.getByTestId('origin-jarvis-intake-card')).toBeTruthy();
    } finally {
      window.removeEventListener(JARVIS_INTAKE_DRAFT_EVENT, listener);
    }
  });

  it('やめるで破棄され、下書き合図は出ない', () => {
    openWith('?jarvis=preview&jarvisUnified=1');
    render(<OriginJarvisIntakeCard />);
    fireEvent.click(screen.getByTestId('origin-jarvis-intake-dismiss'));
    expect(screen.queryByTestId('origin-jarvis-intake-card')).toBeNull();
  });

  it('期限切れは受け取らず理由を表示する', () => {
    openWith('?jarvis=preview&jarvisUnified=1', '明日の天気を調べて', Date.now() - 61_000);
    render(<OriginJarvisIntakeCard />);
    expect(screen.queryByTestId('origin-jarvis-intake-text')).toBeNull();
    expect(screen.getByTestId('origin-jarvis-intake-card').textContent).toContain('期限');
    expect(window.location.hash).toBe('');
  });

  it('限定URLでなければ受け取らず、フラグメントだけ消す', () => {
    openWith('?jarvis=preview');
    render(<OriginJarvisIntakeCard />);
    expect(screen.queryByTestId('origin-jarvis-intake-card')).toBeNull();
    expect(window.location.hash).toBe('');
  });
});

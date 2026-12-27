import { describe, expect, it } from 'vitest';
import {
  classifyJarvisRequest, jarvisSilenceMessage,
  issueJarvisConfirmation, JarvisConfirmationGate,
  type JarvisSilenceState,
} from './originJarvisGuard';

describe('5分類', () => {
  it('guide', () => expect(classifyJarvisRequest('設定はどこ？').classification).toBe('guide'));
  it('answer', () => expect(classifyJarvisRequest('今何時ですか').classification).toBe('answer'));
  it('operation', () => expect(classifyJarvisRequest('設定を押して').classification).toBe('operation'));
  it('irreversible requires screen confirmation', () => {
    const v = classifyJarvisRequest('このメールを送信して');
    expect(v.classification).toBe('irreversible');
    expect(v.requiresScreenConfirmation).toBe(true);
  });
  it('ambiguous gives 2 choices', () => {
    const v = classifyJarvisRequest('あれやって');
    expect(v.classification).toBe('ambiguous');
    expect(v.choices).toHaveLength(2);
  });
  it('empty is ambiguous, not silent', () => {
    const v = classifyJarvisRequest('');
    expect(v.message.length).toBeGreaterThan(0);
  });
});

describe('否定文脈ガード', () => {
  it('negated irreversible is not irreversible', () => {
    const v = classifyJarvisRequest('メールを送信しないで');
    expect(v.negated).toBe(true);
    expect(v.classification).not.toBe('irreversible');
    expect(v.requiresScreenConfirmation).toBe(false);
  });
  it('negated operation is not operation', () => {
    expect(classifyJarvisRequest('設定を押さないで').negated).toBe(true);
  });
});

describe('無言防止8状態', () => {
  const states: JarvisSilenceState[] = [
    'listening', 'thinking', 'awaiting-confirmation', 'executing',
    'done', 'refused', 'timed-out', 'stopped',
  ];
  it.each(states)('%s has non-empty message', (s) => {
    expect(jarvisSilenceMessage(s).length).toBeGreaterThan(0);
  });
});

describe('不可逆確認の束縛', () => {
  it('valid confirmation passes once', () => {
    const gate = new JarvisConfirmationGate();
    const conf = issueJarvisConfirmation('送信する', 1000);
    expect(gate.confirm(conf, '送信する', 2000).ok).toBe(true);
  });
  it('replay is rejected', () => {
    const gate = new JarvisConfirmationGate();
    const conf = issueJarvisConfirmation('送信する', 1000);
    gate.confirm(conf, '送信する', 2000);
    expect(gate.confirm(conf, '送信する', 3000).ok).toBe(false);
  });
  it('tampered plan is rejected', () => {
    const gate = new JarvisConfirmationGate();
    const conf = issueJarvisConfirmation('送信する', 1000);
    expect(gate.confirm(conf, '削除する', 2000).ok).toBe(false);
  });
  it('expired confirmation does not auto-execute', () => {
    const gate = new JarvisConfirmationGate();
    const conf = issueJarvisConfirmation('送信する', 1000, 5000);
    const r = gate.confirm(conf, '送信する', 99999);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('自動では実行しません');
  });
});

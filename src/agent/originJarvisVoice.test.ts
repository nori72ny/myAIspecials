import { describe, expect, it } from 'vitest';
import { classifyJarvisVoice, OriginJarvisVoiceSession } from './originJarvisVoice';
import { decideJarvisCompanionDispatch } from './originJarvisCompanion';

describe('jarvis voice', () => {
  it('wake -> request shows plan, voice approval refused', () => {
    const s = new OriginJarvisVoiceSession();
    expect(s.hear('ハイ、オリン')[0]).toMatchObject({ type: 'speak' });
    const fx = s.hear('明日の予定をまとめて');
    expect(fx[0]).toMatchObject({ type: 'show_plan' });
    expect(s.state).toBe('awaiting_approval');
    expect(s.hear('はい')[0]).toMatchObject({ type: 'refuse_voice_approval' });
    expect(s.hear('承認')[0]).toMatchObject({ type: 'refuse_voice_approval' });
  });
  it('emergency stop by voice in any state, then halted until screen recovery', () => {
    const s = new OriginJarvisVoiceSession();
    s.hear('ハイ、オリン'); s.hear('調べて');
    expect(s.hear('止めて')[0]).toMatchObject({ type: 'emergency_stop' });
    expect(s.state).toBe('halted');
    expect(s.hear('ハイ、オリン')[0]).toMatchObject({ type: 'speak' });
    s.recovered(); expect(s.state).toBe('idle');
  });
  it('request without wake is refused; report speaks result', () => {
    const s = new OriginJarvisVoiceSession();
    expect(s.hear('調べて')[0]).toMatchObject({ type: 'speak' });
    s.hear('ハイ、オリン'); s.hear('調べて');
    expect(s.report('success', '3件見つかりました。')[0]).toMatchObject({ type: 'speak' });
  });
  it('classify stop wins', () => {
    expect(classifyJarvisVoice('緊急停止')).toBe('emergency_stop');
    expect(classifyJarvisVoice('はい')).toBe('approve_attempt');
  });
});

describe('jarvis companion gate', () => {
  const base = { companionInstalled: true, companionPermissionGranted: true, screenApproved: true, halted: false } as const;
  it('android/pc move allowed, click needs screen approval', () => {
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'android', action: 'move_pointer', screenApproved: false }).ok).toBe(true);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'pc', action: 'click', screenApproved: false })).toMatchObject({ ok: false, reason: 'SCREEN_APPROVAL_REQUIRED' });
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'pc', action: 'click' }).ok).toBe(true);
  });
  it('web, no companion, halted, screen reading, unknown all fail closed', () => {
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'web', action: 'move_pointer' }).ok).toBe(false);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'android', action: 'move_pointer', companionInstalled: false }).ok).toBe(false);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'android', action: 'move_pointer', halted: true }).ok).toBe(false);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'android', action: 'read_screen_state' }).ok).toBe(false);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'android', action: 'unknown' }).ok).toBe(false);
  });
  it('ipad move only; click only with owner exception + screen approval', () => {
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'ipad', action: 'move_pointer' }).ok).toBe(true);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'ipad', action: 'click' }).ok).toBe(false);
    expect(decideJarvisCompanionDispatch({ ...base, platform: 'ipad', action: 'click', ipadClickExceptionApproved: true }).ok).toBe(true);
  });
});

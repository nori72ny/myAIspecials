import { describe, expect, it } from 'vitest';
import {
  deriveJarvisTurnTaking, JARVIS_VOICE_EVAL_ITEMS,
} from './originJarvisTurnTaking';
import { OriginJarvisVoiceSession } from './originJarvisVoice';

describe('deriveJarvisTurnTaking', () => {
  it('emergency stop wins in every state', () => {
    for (const state of ['speaking', 'listening', 'awaiting_approval', 'halted'] as const) {
      expect(deriveJarvisTurnTaking({ state, utteranceKind: 'emergency_stop' }).action)
        .toBe('emergency_stop');
    }
  });

  it('backchannel 「はい」 is never approval while a card waits', () => {
    const d = deriveJarvisTurnTaking({ state: 'awaiting_approval', utteranceKind: 'approve_attempt' });
    expect(d.action).toBe('refuse_voice_approval');
    expect(d.isApproval).toBe(false);
    expect(d.executes).toBe(false);
  });

  it('silence while awaiting approval never approves or executes', () => {
    const d = deriveJarvisTurnTaking({ state: 'awaiting_approval', silenceMs: 120_000 });
    expect(d.action).toBe('wait');
    expect(d.isApproval).toBe(false);
    expect(d.executes).toBe(false);
  });

  it('yields on real barge-in but not on short overlap or user backchannel', () => {
    expect(deriveJarvisTurnTaking({ state: 'speaking', userSpeakingMs: 600 }).action)
      .toBe('yield_to_user');
    expect(deriveJarvisTurnTaking({ state: 'speaking', userSpeakingMs: 120 }).action).toBe('wait');
    expect(deriveJarvisTurnTaking({
      state: 'speaking', userSpeakingMs: 600, utteranceKind: 'backchannel',
    }).action).toBe('wait');
  });

  it('backchannels once while the user speaks long, with cooldown', () => {
    const d = deriveJarvisTurnTaking({ state: 'listening', userSpeakingMs: 3_000 });
    expect(d.action).toBe('backchannel');
    expect(d.speakText).toBe('聞いています。'); // never 「はい／うん」
    expect(deriveJarvisTurnTaking({
      state: 'listening', userSpeakingMs: 3_000, lastCueAgoMs: 1_000,
    }).action).toBe('wait');
  });

  it('respects silence, then prompts gently at most once per cooldown', () => {
    expect(deriveJarvisTurnTaking({ state: 'listening', silenceMs: 3_000 }).action).toBe('wait');
    expect(deriveJarvisTurnTaking({ state: 'listening', silenceMs: 9_000 }).action)
      .toBe('gentle_prompt');
    expect(deriveJarvisTurnTaking({
      state: 'listening', silenceMs: 9_000, lastCueAgoMs: 5_000,
    }).action).toBe('wait');
  });

  it('long thinking gets a status cue instead of silence', () => {
    expect(deriveJarvisTurnTaking({ state: 'thinking', silenceMs: 9_000 }).action)
      .toBe('gentle_prompt');
    expect(deriveJarvisTurnTaking({ state: 'thinking', silenceMs: 2_000 }).action).toBe('wait');
  });

  it('eval items cover content, style, timing and safety, all UNVERIFIED', () => {
    const axes = JARVIS_VOICE_EVAL_ITEMS.map((i) => i.axis).join(' ');
    for (const word of ['応答内容', '話し方', '相づち', '割り込み', '沈黙', '安全']) {
      expect(axes).toContain(word);
    }
    expect(JARVIS_VOICE_EVAL_ITEMS.every((i) => i.status === 'UNVERIFIED')).toBe(true);
  });
});

describe('voice session turn-taking wiring', () => {
  it('barge-in request while speaking stops speech and shows a plan', () => {
    const s = new OriginJarvisVoiceSession();
    s.hear('ハイ、まろすけ');
    s.report('progress', '調べています。');
    expect(s.state).toBe('speaking');
    const effects = s.hear('天気を調べて');
    expect(effects[0]).toEqual({ type: 'stop_speaking' });
    expect(effects.some((e) => e.type === 'show_plan')).toBe(true);
    expect(s.state).toBe('awaiting_approval');
  });

  it('user backchannel while speaking does not interrupt or approve', () => {
    const s = new OriginJarvisVoiceSession();
    s.hear('ハイ、まろすけ');
    s.report('progress', '調べています。');
    expect(s.hear('うん')).toEqual([{ type: 'none' }]);
    expect(s.state).toBe('speaking');
  });

  it('silence tick prompts gently only while listening', () => {
    const s = new OriginJarvisVoiceSession();
    expect(s.tick(9_000)).toEqual([{ type: 'none' }]);
    s.hear('ハイ、まろすけ');
    expect(s.tick(3_000)).toEqual([{ type: 'none' }]);
    expect(s.tick(9_000)[0]).toMatchObject({ type: 'speak' });
    expect(s.tick(9_000, 5_000)).toEqual([{ type: 'none' }]);
  });
});

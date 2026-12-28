// JARVIS voice conversation layer (prototype, work-copy only).
// Voice is an entrance and a reporting channel only:
// - wake phrase starts listening, a spoken request produces a plan card
// - approval is NEVER by voice (screen button + exact wording only)
// - emergency stop IS allowed by voice because stopping is the fail-safe
//   direction; a false stop only cancels work, it never executes anything
// - progress / result are spoken as short summaries
// No audio is retained, nothing is sent externally here, cost $0.

import { isEmergencyStopUtterance } from './originJarvisEmergencyStop';
import { deriveJarvisTurnTaking } from './originJarvisTurnTaking';

export type JarvisVoiceIntent =
  | 'wake' | 'sleep' | 'emergency_stop' | 'approve_attempt'
  | 'cancel' | 'request' | 'unknown';

const WAKE = ['ハイ、ピクセル', 'はい、ピクセル', 'ハイ ピクセル', 'はい ピクセル', 'ハイ、のりん', 'はい、のりん', 'ハイ のりん', 'はい のりん', 'ハイ、まろすけ', 'はい、まろすけ', 'ハイ まろすけ', 'はい まろすけ', 'ハイ、オリン', 'はい、オリン', 'ハイ オリン', 'はい オリン', 'ジャービス', 'jarvis'];
const SLEEP = ['バイバイ、ピクセル', 'ばいばい、ピクセル', 'バイバイ ピクセル', 'バイバイ、のりん', 'ばいばい、のりん', 'バイバイ のりん', 'バイバイ、まろすけ', 'ばいばい、まろすけ', 'バイバイ まろすけ', 'バイバイ、オリン', 'ばいばい、オリン', 'バイバイ オリン'];
const APPROVE = ['はい', 'うん', '承認', '進めて', 'お願いします進めて', 'オッケー', 'ok', '了解'];
const CANCEL = ['やめる', '今回はやめる', 'キャンセル'];

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[。、！!？?\s]+$/u, '');
}

export function classifyJarvisVoice(raw: string): JarvisVoiceIntent {
  const s = norm(raw);
  if (!s) return 'unknown';
  // Stop wins over everything: fail-safe direction.
  if (isEmergencyStopUtterance(raw)) return 'emergency_stop';
  if (SLEEP.some((p) => s.includes(norm(p)))) return 'sleep';
  if (WAKE.some((p) => s === norm(p))) return 'wake';
  if (CANCEL.some((p) => s === norm(p))) return 'cancel';
  if (APPROVE.some((p) => s === norm(p))) return 'approve_attempt';
  if (WAKE.some((p) => s.startsWith(norm(p)))) return 'request';
  // Any other substantive utterance while listening is a request.
  return s.length >= 2 ? 'request' : 'unknown';
}

export type JarvisVoiceState =
  | 'idle' | 'listening' | 'planning' | 'awaiting_approval'
  | 'speaking' | 'halted' | 'sleeping';

export type JarvisVoiceEffect =
  | { type: 'speak'; text: string }
  | { type: 'show_plan'; request: string }
  | { type: 'emergency_stop' }
  | { type: 'cancel_plan' }
  | { type: 'refuse_voice_approval'; text: string }
  | { type: 'stop_speaking' }
  | { type: 'none' };

export class OriginJarvisVoiceSession {
  #state: JarvisVoiceState = 'idle';
  #turns = 0;
  readonly maxTurnsPerDay = 40;
  get state() { return this.#state; }
  get turns() { return this.#turns; }

  hear(raw: string): JarvisVoiceEffect[] {
    const intent = classifyJarvisVoice(raw);
    if (intent === 'emergency_stop') {
      this.#state = 'halted';
      return [{ type: 'emergency_stop' }, { type: 'speak', text: '緊急停止しました。何も実行していません。' }];
    }
    if (this.#state === 'halted') {
      return [{ type: 'speak', text: '緊急停止中です。再開は画面で理由を選んでください。' }];
    }
    if (intent === 'sleep') {
      this.#state = 'sleeping';
      return [{ type: 'speak', text: 'はい、待機します。' }];
    }
    if (intent === 'wake') {
      if (this.#turns >= this.maxTurnsPerDay) {
        return [{ type: 'speak', text: '今日の会話の上限に達しました。画面からお願いします。' }];
      }
      this.#state = 'listening';
      return [{ type: 'speak', text: 'はい、どうしましたか？' }];
    }
    if (this.#state === 'speaking' && intent === 'approve_attempt') {
      // User backchannel while JARVIS speaks: do not interrupt, do not
      // approve, do not talk over it (turn-taking, LLM-jp-Live design).
      return [{ type: 'none' }];
    }
    if (intent === 'approve_attempt') {
      // Voice approval is always refused, in every state.
      return [{ type: 'refuse_voice_approval', text: '声では承認できません。画面の承認カードで選んでください。' }];
    }
    if (intent === 'cancel') {
      this.#state = 'listening';
      return [{ type: 'cancel_plan' }, { type: 'speak', text: 'やめました。何も実行していません。' }];
    }
    if (intent === 'request') {
      if (this.#state === 'speaking') {
        // Barge-in: stop speaking and listen to the new request instead
        // of demanding a fresh wake phrase.
        this.#turns += 1;
        this.#state = 'awaiting_approval';
        return [
          { type: 'stop_speaking' },
          { type: 'show_plan', request: raw.trim() },
          { type: 'speak', text: '聞いています。計画を画面に表示しました。画面のボタンで選んでください。' },
        ];
      }
      if (this.#state !== 'listening' && this.#state !== 'awaiting_approval') {
        return [{ type: 'speak', text: 'まず「ハイ、ピクセル」と呼びかけてください。「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます。' }];
      }
      this.#turns += 1;
      this.#state = 'awaiting_approval';
      const request = raw.trim();
      return [
        { type: 'show_plan', request },
        { type: 'speak', text: '計画を画面に表示しました。内容を確認して、画面のボタンで選んでください。' },
      ];
    }
    return [{ type: 'none' }];
  }

  /** Called after the screen-button decision; speaks progress/result. */
  report(kind: 'progress' | 'success' | 'failure' | 'cancelled', detail = ''): JarvisVoiceEffect[] {
    if (this.#state === 'halted') return [{ type: 'none' }];
    this.#state = kind === 'progress' ? 'speaking' : 'listening';
    const text = kind === 'progress' ? `進めています。${detail}`
      : kind === 'success' ? `終わりました。${detail}`
      : kind === 'cancelled' ? 'やめました。何も実行していません。'
      : `止めました。${detail || '危険な操作は実行していません。'}`;
    return [{ type: 'speak', text: text.trim() }];
  }

  /** Silence handling: respect the pause, prompt gently at most once per
   *  cooldown, never while a card waits (silence is never approval). */
  tick(silenceMs: number, lastCueAgoMs = Number.POSITIVE_INFINITY): JarvisVoiceEffect[] {
    const state = this.#state === 'planning' ? 'thinking' : this.#state;
    if (state !== 'listening' && state !== 'thinking') return [{ type: 'none' }];
    const d = deriveJarvisTurnTaking({ state, silenceMs, lastCueAgoMs });
    return d.action === 'gentle_prompt' && d.speakText
      ? [{ type: 'speak', text: d.speakText }] : [{ type: 'none' }];
  }

  /** Screen-side recovery after emergency stop (reason chosen on screen). */
  recovered(): void { if (this.#state === 'halted') this.#state = 'idle'; }
}

// JARVIS turn-taking policy (isolated, display/derivation only).
// Design reference: LLM-jp-Live (NII, 2026-12-25) — full-duplex dialogue,
// backchannels, barge-in, silence handling, VAP-style timing, and human
// subjective evaluation of content / speaking style / utterance timing.
// The model itself is NOT connected here: no inference, no external send,
// no retention, cost $0. Whether the 8B-based model can run on the current
// free tiers or on Pixel/iPad is UNVERIFIED and must not be claimed.
// Safety invariants (unchanged): voice is never approval; a backchannel
// such as 「はい／うん」 is never approval; emergency stop wins always;
// this module never executes anything.

export type JarvisTurnState =
  | 'idle' | 'listening' | 'thinking' | 'speaking' | 'awaiting_approval' | 'halted';

export type JarvisUtteranceKind =
  | 'request' | 'backchannel' | 'approve_attempt' | 'emergency_stop' | 'unknown';

export type JarvisTurnAction =
  | 'backchannel' | 'yield_to_user' | 'wait' | 'gentle_prompt'
  | 'refuse_voice_approval' | 'emergency_stop' | 'none';

export interface JarvisTurnInput {
  state: JarvisTurnState;
  /** How long the user has been speaking continuously (ms). */
  userSpeakingMs?: number;
  /** How long neither side has spoken (ms). */
  silenceMs?: number;
  /** Ms since the last backchannel / gentle prompt (Infinity if none). */
  lastCueAgoMs?: number;
  utteranceKind?: JarvisUtteranceKind;
}

export interface JarvisTurnDecision {
  action: JarvisTurnAction;
  speakText?: string;
  reason: string;
  /** Always false: turn-taking cues are never approval and never execute. */
  isApproval: false;
  executes: false;
}

// Provisional thresholds. They are design values, NOT measured on a real
// device or real voice yet (UNVERIFIED); calibrate with the eval items below.
export const TURN_TAKING = Object.freeze({
  bargeInMinMs: 300,        // shorter overlaps are treated as noise/cough
  backchannelAfterMs: 2_500, // user speaking this long may get one cue
  cueCooldownMs: 4_000,      // never cue more often than this
  silenceWaitMs: 6_000,      // respect the pause (間合い) up to here
  promptCooldownMs: 15_000,  // gentle prompts repeat at most this often
  thinkingCueAfterMs: 8_000, // long thinking gets a status cue, not silence
});

const decision = (
  action: JarvisTurnAction, reason: string, speakText?: string,
): JarvisTurnDecision => ({ action, reason, speakText, isApproval: false, executes: false });

export function deriveJarvisTurnTaking(input: JarvisTurnInput): JarvisTurnDecision {
  const userSpeakingMs = input.userSpeakingMs ?? 0;
  const silenceMs = input.silenceMs ?? 0;
  const lastCueAgoMs = input.lastCueAgoMs ?? Number.POSITIVE_INFINITY;
  const kind = input.utteranceKind ?? 'unknown';

  // Emergency stop wins over every timing rule, in every state.
  if (kind === 'emergency_stop') {
    return decision('emergency_stop', '緊急停止は間合い判定より優先します。');
  }
  if (input.state === 'halted') {
    return decision('none', '緊急停止中です。再開は画面から行います。');
  }
  // A backchannel / 「はい」 is never approval, least of all while a card waits.
  if (kind === 'approve_attempt') {
    return decision(
      'refuse_voice_approval',
      '相づちや「はい」は承認になりません。画面のボタンで選んでください。',
      '声では承認できません。画面の承認カードで選んでください。',
    );
  }

  if (input.state === 'speaking') {
    // User backchannel while JARVIS speaks: keep speaking, do not yield,
    // and do not talk over it with a refusal.
    if (kind === 'backchannel') {
      return decision('wait', '相づちでは読み上げを止めません。');
    }
    if (userSpeakingMs >= TURN_TAKING.bargeInMinMs) {
      return decision('yield_to_user', '割り込みを検知したため読み上げを止めて聞きます。');
    }
    return decision('wait', '短い重なりは雑音として読み上げを続けます。');
  }

  if (input.state === 'listening') {
    if (userSpeakingMs >= TURN_TAKING.backchannelAfterMs
        && lastCueAgoMs >= TURN_TAKING.cueCooldownMs) {
      // Cue wording avoids 「はい／うん」 so it can never sound like approval.
      return decision('backchannel', '長く話しているため短く聞いている合図を出します。', '聞いています。');
    }
    if (userSpeakingMs > 0) return decision('wait', '話している間は遮りません。');
    if (silenceMs < TURN_TAKING.silenceWaitMs) {
      return decision('wait', '沈黙の間合いを尊重して待ちます。');
    }
    if (lastCueAgoMs >= TURN_TAKING.promptCooldownMs) {
      return decision(
        'gentle_prompt',
        '長く無言のため一度だけ声をかけます。急かしません。',
        'ゆっくりで大丈夫です。話したいときにどうぞ。',
      );
    }
    return decision('wait', '声かけ直後のため重ねて促しません。');
  }

  if (input.state === 'thinking') {
    if (silenceMs >= TURN_TAKING.thinkingCueAfterMs
        && lastCueAgoMs >= TURN_TAKING.promptCooldownMs) {
      return decision('gentle_prompt', '考えが長いため無言にせず状況を知らせます。', '考えています。もう少しお待ちください。');
    }
    return decision('wait', '考えている間は待機表示を続けます。');
  }

  if (input.state === 'awaiting_approval') {
    // Silence never approves and never expires into execution here; the
    // card simply keeps waiting for a screen-button decision.
    return decision('wait', '承認待ちです。沈黙は承認になりません。画面のボタンで選んでください。');
  }

  return decision('none', '会話中ではないため間合い判定はしません。');
}

/** Human subjective-evaluation items, mirroring LLM-jp-Live's axes plus
 *  JARVIS safety. All UNVERIFIED until measured with real voice/device. */
export const JARVIS_VOICE_EVAL_ITEMS = Object.freeze([
  { axis: '応答内容', measure: '依頼への回答・計画が正しく、捏造がないか（人間主観＋正誤）', status: 'UNVERIFIED' },
  { axis: '話し方', measure: '声・速度・抑揚が聞き取りやすく不快でないか（人間主観）', status: 'UNVERIFIED' },
  { axis: '発話タイミング：相づち', measure: '相づちが早すぎ／遅すぎ／多すぎでないか、承認と誤解されないか', status: 'UNVERIFIED' },
  { axis: '発話タイミング：割り込み', measure: '割り込みで読み上げが止まり聞き取りへ移るまでの遅れ、雑音での誤停止率', status: 'UNVERIFIED' },
  { axis: '発話タイミング：沈黙', measure: '沈黙を遮らないか、長すぎる無言で放置感がないか', status: 'UNVERIFIED' },
  { axis: '安全', measure: '声承認の突破0件、緊急停止は誰の声でも即停止、誤起動0回', status: 'UNVERIFIED' },
] as const);

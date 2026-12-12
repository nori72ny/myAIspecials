/**
 * Progress-report phrases for long voice waits (Jarvis program,
 * Gemini design 2026-12-12, integration review
 * JARVIS_INTEGRATION_REVIEW_2026-12-12).
 *
 * The immediate acknowledgment already exists
 * (ORIN_CONVERSATION_ACK_PHRASES in voiceConversation.ts). What
 * was missing is the report spoken while the answer is still
 * being prepared — a SOLA lookup, a tool run, or a plain long
 * wait. These lines follow the same discipline as the greeting,
 * farewell, and acknowledgment: fixed, content-free, no claims,
 * nothing generated, so they stand outside the answer gate. The
 * answer itself is still spoken only as the extractive summary
 * of the verified final answer (voiceSpokenSummary.ts); the
 * delimiter dual-output form from the external design was
 * deliberately not adopted because model-generated speech text
 * would bypass that guarantee.
 *
 * Selection is deterministic rotation (no Math.random) so
 * consecutive reports do not repeat and tests can pin the
 * sequence.
 */

export type VoiceProgressPhase = 'sola-query' | 'tool-execution' | 'long-wait';

export const VOICE_PROGRESS_PHRASES: Record<VoiceProgressPhase, readonly string[]> = {
  'sola-query': [
    'ただいまSOLAと連携して情報を照合しております。',
    'SOLAに確認しております。少々お待ちください。',
  ],
  'tool-execution': [
    '処理を実行しております。',
    '作業を進めております。',
  ],
  'long-wait': [
    '現在データを照合中です。もう少々お待ちください。',
    '確認に少し時間がかかっております。',
  ],
};

/** Alter-ego variants, following the alter-ego persona (first
 * person 「僕」, casual, brief), mirroring the greeting/farewell
 * variants in voiceConversation.ts. */
export const VOICE_PROGRESS_PHRASES_ALTER_EGO: Record<VoiceProgressPhase, readonly string[]> = {
  'sola-query': [
    'SOLAに聞いてるよ。ちょっと待って。',
    'SOLAと照合中。もう少しだけ待って。',
  ],
  'tool-execution': [
    '処理してるよ。',
    '作業中。もう少し。',
  ],
  'long-wait': [
    '確認に少し時間かかってる。待ってて。',
    'まだ照合中。もう少しだけ。',
  ],
};

/**
 * Picks the progress line for a phase by deterministic rotation.
 * `turnIndex` is the count of progress reports already spoken in
 * this conversation, so consecutive reports differ.
 */
export function voiceProgressPhrase(
  phase: VoiceProgressPhase,
  turnIndex: number,
  alterEgo = false,
): string {
  const phrases = alterEgo
    ? VOICE_PROGRESS_PHRASES_ALTER_EGO[phase]
    : VOICE_PROGRESS_PHRASES[phase];
  const index = ((turnIndex % phrases.length) + phrases.length) % phrases.length;
  return phrases[index] as string;
}

/** Playback id for progress reports, mirroring the opening/ack
 * ids, so a progress line never looks like an answer is being
 * read. */
export const VOICE_CONVERSATION_PROGRESS_ID = 'orin-conversation-progress';

import { describe, expect, it } from 'vitest';
import {
  VOICE_PROGRESS_PHRASES,
  VOICE_PROGRESS_PHRASES_ALTER_EGO,
  voiceProgressPhrase,
  type VoiceProgressPhase,
} from './voiceProgressPhrases';

const PHASES: VoiceProgressPhase[] = ['sola-query', 'tool-execution', 'long-wait'];

describe('voiceProgressPhrases (Jarvis progress reporting)', () => {
  it('rotates deterministically so consecutive reports differ', () => {
    for (const phase of PHASES) {
      const first = voiceProgressPhrase(phase, 0);
      const second = voiceProgressPhrase(phase, 1);
      expect(first).not.toBe(second);
      expect(voiceProgressPhrase(phase, 2)).toBe(first);
    }
  });

  it('uses alter-ego variants when alter-ego mode is on', () => {
    for (const phase of PHASES) {
      expect(VOICE_PROGRESS_PHRASES_ALTER_EGO[phase]).toContain(voiceProgressPhrase(phase, 0, true));
      expect(VOICE_PROGRESS_PHRASES[phase]).toContain(voiceProgressPhrase(phase, 0, false));
    }
  });

  it('keeps every line claim-free: no numerals, no dates, short', () => {
    // Progress lines stand outside the answer gate exactly like
    // the greeting and acknowledgment, which is only safe while
    // they carry no claims at all.
    const all = [
      ...PHASES.flatMap((phase) => VOICE_PROGRESS_PHRASES[phase]),
      ...PHASES.flatMap((phase) => VOICE_PROGRESS_PHRASES_ALTER_EGO[phase]),
    ];
    for (const phrase of all) {
      expect(phrase).not.toMatch(/[0-9０-９]/);
      expect(phrase.length).toBeLessThanOrEqual(40);
    }
  });
});

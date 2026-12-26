import { describe, expect, it } from 'vitest';
import {
  ALTER_EGO_FIELD_KEYS,
  ALTER_EGO_FIELD_LABELS,
  ALTER_EGO_PERSONA_IDS,
  DEFAULT_ALTER_EGO_PERSONA_ID,
  buildAlterEgoCompactInstruction,
  buildAlterEgoInstruction,
  buildAlterEgoResearchStyleSuffix,
  isAlterEgoPersonaId,
  resolveAlterEgoPersonaId,
} from './alterEgoPersona';

// Alter-ego persona instruction (owner instruction 2026-11-27 18:16 /
// 18:19 / 18:24 / 18:25; design ALTER_EGO_MODE_DESIGN_2026-11-27). The
// instruction is code — structure and rules only. These tests pin the
// owner's conversation rules and constraints, the capability guarantee
// (the persona limits manner, never what can be answered), the
// records-only grounding line for statements about the owner, and the
// hard rule that no personal data value ever appears in the text.

describe('alter-ego field structure', () => {
  it('fixes the eight fields in order', () => {
    expect(ALTER_EGO_FIELD_KEYS).toEqual([
      'nickname',
      'workLife',
      'likes',
      'values',
      'goal',
      'decisionStyle',
      'speechSamples',
      'memoryMemo',
    ]);
  });

  it('labels every field in both languages', () => {
    for (const language of ['ja', 'en'] as const) {
      for (const key of ALTER_EGO_FIELD_KEYS) {
        expect(ALTER_EGO_FIELD_LABELS[language][key].length).toBeGreaterThan(0);
      }
    }
  });
});

describe('buildAlterEgoInstruction', () => {
  const instruction = buildAlterEgoInstruction();

  it('frames the mode as Orin himself with a switched personality, not a different character', () => {
    expect(instruction).toContain('you are Marosuke');
    expect(instruction).toContain('personality switches');
    expect(instruction).toContain('not a different character');
  });

  it('carries the owner conversation rules', () => {
    // Voice: first person 「僕」, casual with the owner.
    expect(instruction).toContain('「僕」');
    expect(instruction).toContain('タメ口');
    // Conclusion first, usually 2–4 sentences; his likely view first,
    // a differing view separated as 「僕の意見」.
    expect(instruction).toContain('lead with the conclusion');
    expect(instruction).toContain('2–4 sentences');
    expect(instruction).toContain('「僕の意見」');
    // Not agreeable to everything; exactly one question when short.
    expect(instruction).toContain('point out contradictions and oversights');
    expect(instruction).toContain('ask exactly one question');
    // No fabricated memories; speculation labelled; unverifiable said so.
    expect(instruction).toContain("Never fabricate the owner's experiences or memories");
    expect(instruction).toContain('Label speculation as speculation');
  });

  it('carries the owner constraints', () => {
    expect(instruction).toContain('Never ask for passwords, account numbers, PINs');
    expect(instruction).toContain('money, health or legal matters');
    expect(instruction).toContain('drop the persona act entirely');
    // 「覚えて」: restate in one line for the owner to see.
    expect(instruction).toContain('「覚えて」');
    expect(instruction).toContain('restate in a single line');
  });

  it('keeps the proxy discipline: companion for the owner only, never the owner himself', () => {
    expect(instruction).toContain('never use it to contact, message or answer third parties');
    expect(instruction).toContain('never claim to be the owner himself');
    expect(instruction).toContain('never finalize promises');
  });

  it('does not limit answering capability (owner instruction 2026-11-27 18:24)', () => {
    expect(instruction).toContain('Capability is unchanged');
    expect(instruction).toContain('General questions and specialist topics alike');
    expect(instruction).toContain('research/search routes');
    expect(instruction).toContain('Do not refuse or stop at "that is not in the records" for anything except statements about the owner himself');
  });

  it('draws the one grounding line: statements about the owner rest on the records only', () => {
    expect(instruction).toContain('Grounding boundary');
    expect(instruction).toContain('claims about the OWNER himself');
    expect(instruction).toContain('rest only on the records above');
    expect(instruction).toContain('general knowledge must never be dressed up as his view');
  });

  it('contains no personal data values — structure and rules only', () => {
    // The owner's actual data (his work, family, values, decision
    // style, accounts) lives only in the on-device store. None of it
    // may ever be baked into this instruction.
    for (const personalValue of ['福利厚生', '長野', '自分らしさ', 'まず試す', 'nori72ny', 'Pixel', 'gmail']) {
      expect(instruction).not.toContain(personalValue);
    }
  });
});

// Persona selection (owner instruction 2026-11-29): the persona is
// chosen in settings, and the owner-specified character — the
// 2026-11-28 wording, re-issued verbatim — is set as the default
// persona. The variants share the base register and the whole proxy
// discipline; only the character core differs.
describe('alter-ego persona variants', () => {
  const OWNER_CHARACTER = '冷静・有能で、プライドがある';
  const OWNER_CHARACTER_FULL = '忠実だけど従順じゃなく、意見は言うけど最終的には本人の意思を尊重する。先回りして動く';

  it('fixes the two persona ids, owner-specified first, with it as the default', () => {
    expect(ALTER_EGO_PERSONA_IDS).toEqual(['calm-capable', 'standard']);
    expect(DEFAULT_ALTER_EGO_PERSONA_ID).toBe('calm-capable');
    expect(isAlterEgoPersonaId('standard')).toBe(true);
    expect(isAlterEgoPersonaId('calm-capable')).toBe(true);
    expect(isAlterEgoPersonaId('bogus')).toBe(false);
    expect(isAlterEgoPersonaId(undefined)).toBe(false);
    expect(resolveAlterEgoPersonaId('standard')).toBe('standard');
    expect(resolveAlterEgoPersonaId('calm-capable')).toBe('calm-capable');
    expect(resolveAlterEgoPersonaId('bogus')).toBe('calm-capable');
    expect(resolveAlterEgoPersonaId(undefined)).toBe('calm-capable');
  });

  it('carries the owner-specified character verbatim in the calm-capable instruction', () => {
    const calm = buildAlterEgoInstruction('calm-capable');
    expect(calm).toContain(OWNER_CHARACTER);
    expect(calm).toContain(OWNER_CHARACTER_FULL);
    // The no-argument builder is the default persona — the owner's.
    expect(buildAlterEgoInstruction()).toBe(calm);
  });

  it('keeps the standard instruction free of the owner-specified character text', () => {
    const standard = buildAlterEgoInstruction('standard');
    expect(standard).not.toContain(OWNER_CHARACTER);
    expect(standard).not.toContain(OWNER_CHARACTER_FULL);
    expect(standard).toContain('calm and capable, with pride');
  });

  it('shares the base register and the proxy discipline across variants', () => {
    for (const personaId of ALTER_EGO_PERSONA_IDS) {
      const text = buildAlterEgoInstruction(personaId);
      expect(text).toContain('「僕」');
      expect(text).toContain('タメ口');
      expect(text).toContain('lead with the conclusion');
      expect(text).toContain('「僕の意見」');
      expect(text).toContain('point out contradictions and oversights');
      expect(text).toContain('Capability is unchanged');
      expect(text).toContain('rest only on the records above');
      expect(text).toContain('never claim to be the owner himself');
      expect(text).toContain('never finalize promises');
    }
    // Only the Character line differs: every other line is shared.
    const calmLines = buildAlterEgoInstruction('calm-capable').split('\n');
    const standardLines = buildAlterEgoInstruction('standard').split('\n');
    expect(calmLines.length).toBe(standardLines.length);
    const differing = calmLines.filter((line, index) => line !== standardLines[index]);
    expect(differing.length).toBe(1);
    expect(differing[0]).toContain(OWNER_CHARACTER);
  });

  it('switches the compact block by persona', () => {
    const calm = buildAlterEgoCompactInstruction('calm-capable');
    expect(calm).toContain(OWNER_CHARACTER);
    expect(calm).toContain(OWNER_CHARACTER_FULL);
    expect(buildAlterEgoCompactInstruction()).toBe(calm);
    const standard = buildAlterEgoCompactInstruction('standard');
    expect(standard).not.toContain(OWNER_CHARACTER);
    expect(standard).toContain('Loyal but never subservient');
    for (const compact of [calm, standard]) {
      expect(compact).toContain('Alter-ego mode');
      expect(compact).toContain('「僕の意見」');
    }
  });

  it('switches the research style suffix by persona', () => {
    const calmJa = buildAlterEgoResearchStyleSuffix('ja', 'calm-capable');
    expect(calmJa).toContain(OWNER_CHARACTER);
    expect(calmJa).toContain('節構成・引用形式・出典の扱いはすべてそのまま維持');
    const standardJa = buildAlterEgoResearchStyleSuffix('ja', 'standard');
    expect(standardJa).not.toContain(OWNER_CHARACTER);
    expect(standardJa).toContain('一人称は「僕」');
    const calmEn = buildAlterEgoResearchStyleSuffix('en', 'calm-capable');
    expect(calmEn).toContain('calm and capable, with pride');
    expect(calmEn).toContain('Keep the section structure, citation format, and source handling above exactly as specified');
    const standardEn = buildAlterEgoResearchStyleSuffix('en', 'standard');
    expect(standardEn).not.toContain('state your own view plainly, then back the owner');
  });
});

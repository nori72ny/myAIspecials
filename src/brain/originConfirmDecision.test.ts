import { describe, expect, it } from 'vitest';
import { decideConfirmation, planHashOf } from './originConfirmDecision.js';

describe('S2 confirmation decision', () => {
  it('clear class C plan executes without confirmation', () => {
    const d = decideConfirmation([{ toolId: 'web_search_grounding' }, { toolId: 'file_reader', target: 'a.txt' }]);
    expect(d.action).toBe('execute');
    expect(d.confirmationRequired).toBe(false);
    expect(d.strictestClass).toBe('C');
  });

  it('ambiguous class C plan asks to clarify, not confirm', () => {
    const d = decideConfirmation([{ toolId: 'web_search_grounding' }], { ambiguousPlan: true });
    expect(d.action).toBe('clarify');
    expect(d.confirmationRequired).toBe(false);
  });

  it('class A always confirms even when clear', () => {
    const d = decideConfirmation([{ toolId: 'file_writer', operationKind: 'send_email', destination: 'example' }]);
    expect(d.action).toBe('confirm');
    expect(d.reasons).toContain('CLASS_A');
    expect(d.strictestClass).toBe('A');
  });

  it('unknown tool confirms (fail closed)', () => {
    const d = decideConfirmation([{ toolId: 'mystery_tool' }]);
    expect(d.action).toBe('confirm');
    expect(d.reasons).toContain('UNKNOWN_TOOL');
  });

  it('clear new-file B executes; ambiguous/unknown-target B confirms', () => {
    expect(decideConfirmation([{ toolId: 'file_writer', target: 'new.txt' }]).action).toBe('execute');
    expect(decideConfirmation([{ toolId: 'file_writer', ambiguous: true }]).reasons).toContain('CLASS_B_AMBIGUOUS');
    expect(decideConfirmation([{ toolId: 'document_generator', targetUnknown: true }]).reasons).toContain('CLASS_B_TARGET_UNKNOWN');
  });

  it('overwrite confirms as class A', () => {
    const d = decideConfirmation([{ toolId: 'file_writer', target: 'a.txt', overwrite: true }]);
    expect(d.action).toBe('confirm');
    expect(d.strictestClass).toBe('A');
  });

  it('large quota confirms; small image batch does not', () => {
    const small = decideConfirmation([{ toolId: 'image_generator' }, { toolId: 'image_generator' }]);
    expect(small.action).toBe('execute');
    expect(small.totalQuotaUnits).toBe(708);
    const large = decideConfirmation(Array.from({ length: 6 }, () => ({ toolId: 'image_generator' })));
    expect(large.action).toBe('confirm');
    expect(large.reasons).toContain('QUOTA_LARGE');
  });

  it('ambiguous plan with side effect confirms', () => {
    const d = decideConfirmation([{ toolId: 'document_generator' }], { ambiguousPlan: true, interpretationNote: '文書として進めます' });
    expect(d.action).toBe('confirm');
    expect(d.reasons).toContain('AMBIGUOUS_PLAN_WITH_SIDE_EFFECT');
    expect(d.interpretationNote).toBe('文書として進めます');
  });

  it('empty plan confirms (fail closed)', () => {
    expect(decideConfirmation([]).action).toBe('confirm');
  });

  it('display items carry plain description, target, reversibility', () => {
    const d = decideConfirmation([{ toolId: 'file_writer', target: 'a.txt', overwrite: true }]);
    expect(d.displayItems[0].plainDescription).toContain('書き込む');
    expect(d.displayItems[0].target).toBe('a.txt');
    expect(d.displayItems[0].reversible).toBe(false);
  });

  it('plan hash is stable and changes with the plan', () => {
    const a = [{ toolId: 'file_writer', target: 'a.txt' }];
    const b = [{ toolId: 'file_writer', target: 'b.txt' }];
    expect(planHashOf(a)).toBe(planHashOf([{ toolId: 'file_writer', target: 'a.txt' }]));
    expect(planHashOf(a)).not.toBe(planHashOf(b));
    expect(decideConfirmation(a).planHash).toBe(planHashOf(a));
  });
});

import { describe, expect, it } from 'vitest';
import {
  classifyStep,
  classifyTool,
  isKnownTool,
  stricterClass,
  TOOL_SIDE_EFFECT_TABLE,
  QUOTA_CONFIRM_THRESHOLD_UNITS,
} from './originSideEffectClassification.js';

const REGISTRY_TOOLS = [
  'code_interpreter', 'document_generator', 'web_search_grounding',
  'image_prompt_compiler', 'repository_explorer', 'file_reader',
  'file_writer', 'verification_runner', 'attachment_reader',
  'attachment_analyzer', 'attachment_reconciler',
];

describe('S1 side-effect classification', () => {
  it('classifies every registry tool', () => {
    for (const tool of REGISTRY_TOOLS) {
      expect(isKnownTool(tool)).toBe(true);
      expect(['A', 'B', 'C']).toContain(classifyTool(tool).sideEffectClass);
    }
  });

  it('read-only tools are C, state/quota tools are B', () => {
    expect(classifyTool('web_search_grounding').sideEffectClass).toBe('C');
    expect(classifyTool('file_reader').sideEffectClass).toBe('C');
    expect(classifyTool('file_writer').sideEffectClass).toBe('B');
    expect(classifyTool('image_generator').sideEffectClass).toBe('B');
    expect(classifyTool('image_generator').quotaUnitsPerRun).toBeGreaterThan(0);
  });

  it('unknown tool fails closed as A and irreversible', () => {
    const entry = classifyTool('totally_unknown_tool');
    expect(entry.sideEffectClass).toBe('A');
    expect(entry.reversible).toBe(false);
    expect(isKnownTool('totally_unknown_tool')).toBe(false);
  });

  it('always-A operation kinds escalate regardless of tool name', () => {
    for (const op of ['send_email', 'delete', 'purchase', 'share', 'permission_change', 'login', 'external_write']) {
      expect(classifyStep({ toolId: 'file_reader', operationKind: op }).sideEffectClass).toBe('A');
    }
  });

  it('escalated step heading names the operation, not the tool', () => {
    const send = classifyStep({ toolId: 'file_writer', operationKind: 'send_email' });
    expect(send.sideEffectClass).toBe('A');
    expect(send.plainDescription).toBe('メールを送る');
    expect(send.plainDescription).not.toContain('ファイルに書き込む');
    expect(classifyStep({ toolId: 'file_reader', operationKind: 'delete' }).plainDescription).toBe('削除する');
    expect(classifyStep({ toolId: 'file_writer', overwrite: true }).plainDescription).toBe('上書きする');
    // Non-escalated steps keep the tool description.
    expect(classifyStep({ toolId: 'file_writer' }).plainDescription).toBe('ファイルに書き込む');
  });

  it('overwrite escalates file_writer B to A', () => {
    expect(classifyStep({ toolId: 'file_writer' }).sideEffectClass).toBe('B');
    const over = classifyStep({ toolId: 'file_writer', overwrite: true });
    expect(over.sideEffectClass).toBe('A');
    expect(over.reversible).toBe(false);
  });

  it('stricterClass picks the strictest', () => {
    expect(stricterClass('C', 'B')).toBe('B');
    expect(stricterClass('B', 'A')).toBe('A');
    expect(stricterClass('A', 'C')).toBe('A');
    expect(stricterClass('C', 'C')).toBe('C');
  });

  it('quota threshold is fixed', () => {
    expect(QUOTA_CONFIRM_THRESHOLD_UNITS).toBe(2000);
    expect(Object.keys(TOOL_SIDE_EFFECT_TABLE).length).toBeGreaterThanOrEqual(12);
  });
});

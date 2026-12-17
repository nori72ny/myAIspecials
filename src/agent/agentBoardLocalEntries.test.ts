import { describe, expect, it } from 'vitest';
import { boardLocalEntriesFromCheckpoints, boardLocalEntryDisplayText } from './agentBoardLocalEntries.js';
import type { CheckpointState } from './checkpointManager.js';

const checkpoint = (overrides: Partial<CheckpointState>): CheckpointState => ({
  checkpointId: 'cp-1',
  taskId: 'run-11111111-2222-3333-4444-555555555555',
  executionId: 'agent-run',
  version: 1,
  status: 'completed',
  artifact: '結果テキスト',
  createdAt: 1_700_000_000_000,
  ...overrides,
});

describe('boardLocalEntriesFromCheckpoints (audit 2026-12-07)', () => {
  it('turns a completed run checkpoint into a board entry carrying its saved title', () => {
    const entries = boardLocalEntriesFromCheckpoints([
      checkpoint({ title: '年金制度について調べて、要点を整理してください' }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      runId: 'run-11111111-2222-3333-4444-555555555555',
      title: '年金制度について調べて、要点を整理してください',
      displayText: '結果テキスト',
    });
  });

  it('ignores checkpoints that are not completed agent runs', () => {
    const entries = boardLocalEntriesFromCheckpoints([
      checkpoint({ checkpointId: 'a', executionId: 'legacy-execute' }),
      checkpoint({ checkpointId: 'b', taskId: 'task-without-run-prefix' }),
      checkpoint({ checkpointId: 'c', taskId: 'run-x', status: 'in_progress' }),
    ]);
    expect(entries).toEqual([]);
  });

  it('keeps only the latest save per run and orders newest first', () => {
    const entries = boardLocalEntriesFromCheckpoints([
      checkpoint({ checkpointId: 'old', createdAt: 100, artifact: '古い結果' }),
      checkpoint({ checkpointId: 'new', createdAt: 200, artifact: '新しい結果' }),
      checkpoint({ checkpointId: 'other', taskId: 'run-aaaaaaaa', createdAt: 300, artifact: '別の結果' }),
    ]);
    expect(entries.map(entry => entry.runId)).toEqual(['run-aaaaaaaa', 'run-11111111-2222-3333-4444-555555555555']);
    expect(entries[1]?.displayText).toBe('新しい結果');
  });
});

describe('boardLocalEntryDisplayText', () => {
  it('shows a document envelope by its composed content', () => {
    const artifact = JSON.stringify({ kind: 'document', format: 'markdown', content: '## 結論\n要点の本文。' });
    expect(boardLocalEntryDisplayText(artifact)).toBe('## 結論\n要点の本文。');
  });

  it('shows a research sources artifact as a readable source list', () => {
    const artifact = JSON.stringify({
      provider: 'Tavily',
      sources: [
        { title: '老齢年金の受給開始年齢', url: 'https://www.nenkin.go.jp/example', excerpt: '抜粋' },
        { title: '繰下げ受給について', url: 'https://example.com/defer', excerpt: '抜粋' },
      ],
    });
    const text = boardLocalEntryDisplayText(artifact);
    expect(text).toContain('老齢年金の受給開始年齢');
    expect(text).toContain('https://example.com/defer');
  });

  it('shows an answer envelope by its body plus sources, sweeping a lone marker (2026-12-17)', () => {
    const longUrl = `https://example.com/${'a'.repeat(200)}`;
    const artifact = JSON.stringify({
      kind: 'agent-answer',
      version: 1,
      title: '調査結果',
      body: '結論の本文です。【1】\n\n- 要点です。【1】\n【1】',
      sources: [{ title: '出典記事', url: longUrl }],
    });
    const text = boardLocalEntryDisplayText(artifact);
    expect(text).toContain('結論の本文です。【1】');
    expect(text).toContain('調べた出典:');
    expect(text).toContain(longUrl);
    expect(text.split('\n').some((line) => line.trim() === '【1】')).toBe(false);
  });

  it('does not duplicate the source list when the body already carries one', () => {
    const artifact = JSON.stringify({
      kind: 'agent-answer',
      body: '結論です。[1]\n\n出典\n- 記事 (https://example.com/a)',
      sources: [{ title: '記事', url: 'https://example.com/a' }],
    });
    const text = boardLocalEntryDisplayText(artifact);
    expect(text.split('https://example.com/a').length - 1).toBe(1);
  });

  it('shows plain text artifacts verbatim', () => {
    expect(boardLocalEntryDisplayText('そのままの結果')).toBe('そのままの結果');
  });
});

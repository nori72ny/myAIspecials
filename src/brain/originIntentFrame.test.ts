import { describe, expect, it } from 'vitest';
import { parseIntentFrame } from './originIntentFrame.js';
import { decideBrainPolicy } from './originBrainPolicy.js';

// S0最小対コーパス（自作のみ。封印は確認専用でここには含めない）。
describe('parseIntentFrame minimal pairs', () => {
  it('主辞で型を決める: ポスターの文案は文書、ポスターは画像', () => {
    expect(parseIntentFrame('ポスターの文案を作って').deliverable.type).toBe('document');
    expect(parseIntentFrame('ポスターを作って').deliverable.type).toBe('image');
  });

  it('アイコン生成スクリプトはコード、アイコンは画像', () => {
    expect(parseIntentFrame('アイコン生成スクリプトを書いて').deliverable.type).toBe('code');
    expect(parseIntentFrame('アイコンを作って').deliverable.type).toBe('image');
  });

  it('阻害述語では生成成果物にしない', () => {
    expect(parseIntentFrame('写真の整理方法を教えて').deliverable.type).toBe('answer');
    expect(parseIntentFrame('画像の作り方を説明して').deliverable.type).toBe('answer');
  });

  it('ファイル名内の名詞は成果物にしない', () => {
    const frame = parseIntentFrame('メモ.txtを読んで要約して');
    expect(frame.materials.some((m) => m.kind === 'named-file')).toBe(true);
    expect(frame.deliverable.type).toBe('document');
  });

  it('目的は明示がある場合のみ、なければ null（捏造しない）', () => {
    expect(parseIntentFrame('会議のために資料を作って').purpose).not.toBeNull();
    expect(parseIntentFrame('資料を作って').purpose).toBeNull();
  });

  it('否定・除外範囲を記録する', () => {
    const frame = parseIntentFrame('検索しないで文章でまとめて');
    expect(frame.constraints.exclusions.length).toBeGreaterThan(0);
    expect(frame.deliverable.type).toBe('document');
  });

  it('不可逆で対象未特定は分岐大＋1問、対象特定済みは分岐小', () => {
    const vague = parseIntentFrame('削除して');
    expect(vague.branching).toBe('high');
    expect(vague.clarifyQuestion?.options.length).toBeGreaterThan(0);
    const specified = parseIntentFrame('memo.txtを削除して');
    expect(specified.constraints.targetSpecified).toBe(true);
    expect(specified.branching).toBe('low');
  });

  it('曖昧だけの依頼は分岐大、具体依頼は前提1行', () => {
    expect(parseIntentFrame('何かいい感じにして').branching).toBe('high');
    const concrete = parseIntentFrame('提案書を作って');
    expect(concrete.branching).toBe('low');
    expect(concrete.assumptionLine).toContain('前提');
    expect(concrete.clarifyQuestion).toBeNull();
  });

  it('保存先と形式を抽出する', () => {
    const frame = parseIntentFrame('結果を表形式でまとめてファイルに保存して');
    expect(frame.deliverable.format).toBe('表形式');
    expect(frame.deliverable.saveDestination).not.toBeNull();
  });

  it('記憶参照はIDのみを材料にする', () => {
    const frame = parseIntentFrame('資料を作って', { memoryRefIds: ['ctx-1'] });
    expect(frame.materials).toContainEqual({ kind: 'memory-ref', evidence: 'ctx-1' });
  });

  it('シャドウ・既定OFF・費用0を明示する', () => {
    const frame = parseIntentFrame('資料を作って');
    expect(frame.shadowOnly).toBe(true);
    expect(frame.defaultOff).toBe(true);
    expect(frame.costJpy).toBe(0);
  });
});

describe('decideBrainPolicy intentFrame shadow input', () => {
  it('フレームの対象特定を既定値として使う（判定順序は不変）', () => {
    const frame = parseIntentFrame('memo.txtを削除して');
    const result = decideBrainPolicy({ question: 'memo.txtを削除して', intentFrame: frame });
    expect(result.reasons).toContain('INTENT_FRAME_SHADOW_INPUT');
    expect(result.action).not.toBe('CLARIFY');
  });

  it('明示入力がフレームより優先される', () => {
    const frame = parseIntentFrame('何かいい感じにして');
    const result = decideBrainPolicy({
      question: '何かいい感じにして', intentFrame: frame, branching: 'low',
    });
    expect(result.action).toBe('ANSWER_WITH_ASSUMPTION');
  });
});

describe('file roles and memory provenance (external advice 2026-12-25)', () => {
  it('読み取り対象は源泉、保存宛先は終端', () => {
    expect(parseIntentFrame('memo.txtを読んで要約して').fileRoles[0].role).toBe('source');
    expect(parseIntentFrame('結果をresult.mdに保存して').fileRoles[0].role).toBe('sink');
  });

  it('操作が特定できないファイルは unknown（推測しない）', () => {
    expect(parseIntentFrame('memo.txtについて').fileRoles[0].role).toBe('unknown');
  });

  it('記憶参照は出所・鮮度・競合方針を持つ', () => {
    const frame = parseIntentFrame('資料を作って', {
      memoryRefs: [{ id: 'ctx-1', updatedAt: '2026-12-01T00:00:00Z' }],
      nowIso: '2026-12-25T00:00:00Z',
    });
    expect(frame.memoryRefs[0]).toEqual({
      id: 'ctx-1', provenance: 'consent-item-id', freshness: 'fresh',
      conflictPolicy: 'escalate-if-conflict',
    });
    const stale = parseIntentFrame('資料を作って', {
      memoryRefs: [{ id: 'ctx-2', updatedAt: '2025-01-01T00:00:00Z' }],
      nowIso: '2026-12-25T00:00:00Z',
    });
    expect(stale.memoryRefs[0].freshness).toBe('stale');
  });
});

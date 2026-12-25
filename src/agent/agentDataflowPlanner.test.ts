import { describe, expect, it } from 'vitest';
import {
  checkDataflowClosure,
  compareDataflowShadow,
  planDataflow,
} from './agentDataflowPlanner.js';

// S0最小対＋S2シャドウ比較（自作課題のみ。封印本文は含めない）。
const tools = (goal: string, options?: { hasAttachment?: boolean }) => {
  const plan = planDataflow(goal, options);
  return plan.ok ? plan.steps.map((s) => s.toolName) : null;
};

describe('planDataflow minimal pairs', () => {
  it('文書生成は1手順', () => {
    expect(tools('提案書を作って')).toEqual(['document_generator']);
  });

  it('画像生成は1手順、文案は文書', () => {
    expect(tools('星空の絵を描いて')).toEqual(['image_prompt_compiler']);
    expect(tools('ポスターの文案を作って')).toEqual(['document_generator']);
  });

  it('コード生成は1手順', () => {
    expect(tools('集計スクリプトを書いて')).toEqual(['code_interpreter']);
  });

  it('調査＋まとめは research→document', () => {
    expect(tools('最新の競合を調べてまとめて')).toEqual([
      'web_search_grounding', 'document_generator',
    ]);
  });

  it('検索除外では research を入れない', () => {
    expect(tools('検索しないで文章でまとめて')).toEqual(['document_generator']);
  });

  it('ファイル読取＋要約は reader→document', () => {
    expect(tools('memo.txtを読んで要約して')).toEqual([
      'file_reader', 'document_generator',
    ]);
  });

  it('生成＋保存は document→writer', () => {
    expect(tools('議事録を作ってファイルに保存して')).toEqual([
      'document_generator', 'file_writer',
    ]);
  });

  it('材料なし保存だけは部分計画にしない', () => {
    const plan = planDataflow('保存して');
    expect(plan.ok).toBe(false);
  });

  it('曖昧だけの依頼は計画しない', () => {
    expect(planDataflow('何かいい感じにして').ok).toBe(false);
    expect(planDataflow('').ok).toBe(false);
  });

  it('添付材料は attachment_reader から始まる', () => {
    expect(tools('添付を要約して', { hasAttachment: true })).toEqual([
      'attachment_reader', 'document_generator',
    ]);
  });

  it('検証は明示実行の場合のみ最後に付く', () => {
    expect(tools('スクリプトを書いてテストを実行して')).toEqual([
      'code_interpreter', 'verification_runner',
    ]);
    expect(tools('テスト結果をまとめて')).toEqual(['document_generator']);
  });

  it('候補スコアと選定理由を記録する', () => {
    const plan = planDataflow('提案書を作って');
    expect(plan.ok && plan.candidates[0].reason).toBeTruthy();
    expect(plan.ok && plan.shadowOnly).toBe(true);
    expect(plan.ok && plan.costJpy).toBe(0);
  });
});

describe('checkDataflowClosure', () => {
  it('前段出力で埋まる入力は閉じる', () => {
    const plan = planDataflow('memo.txtを読んで要約して');
    if (!plan.ok) throw new Error('plan expected');
    expect(checkDataflowClosure(plan.nodes, ['request-text', 'file-content']).closed).toBe(true);
  });

  it('材料が無ければ閉じない', () => {
    const plan = planDataflow('memo.txtを読んで要約して');
    if (!plan.ok) throw new Error('plan expected');
    const result = checkDataflowClosure(plan.nodes, ['request-text']);
    expect(result.closed).toBe(false);
    expect(result.missing.length).toBeGreaterThan(0);
  });
});

describe('compareDataflowShadow (S0 instrument)', () => {
  it('件数集計のみを返し、合計が一致する', () => {
    const goals = [
      '提案書を作って',
      '星空の絵を描いて',
      '最新の競合を調べてまとめて',
      '何かいい感じにして',
      'memo.txtを読んで要約して',
    ];
    const result = compareDataflowShadow(goals);
    expect(result.total).toBe(goals.length);
    expect(
      result.agreement + result.dataflowOnly + result.currentOnly
      + result.bothAmbiguous + result.disagreement,
    ).toBe(goals.length);
  });
});

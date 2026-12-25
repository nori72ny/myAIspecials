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

describe('graph validation and bounded repair (external advice 2026-12-25)', () => {
  it('循環と宙吊りと重複生産者を検出する', async () => {
    const { validateDataflowGraph } = await import('./agentDataflowPlanner.js');
    const plan = planDataflow('memo.txtを読んで要約して');
    if (!plan.ok) throw new Error('plan expected');
    expect(validateDataflowGraph(plan.nodes, ['request-text', 'file-content']).valid).toBe(true);
    const duplicated = [...plan.nodes, plan.nodes[0]];
    expect(validateDataflowGraph(duplicated, ['request-text', 'file-content']).valid).toBe(false);
  });

  it('未束縛ポートを最小編集で修復し閉包を再検査する', async () => {
    const { repairDataflowGraph, validateDataflowGraph } = await import('./agentDataflowPlanner.js');
    const broken = [{
      id: 'n2', operation: 'save-file' as const, toolName: 'file_writer' as const,
      inputs: [{ port: 'document' as const, from: 'missing-producer' }],
      output: 'saved-file' as const, reasonCode: 'test',
    }];
    const result = repairDataflowGraph(broken, ['request-text']);
    expect(result.repaired).toBe(true);
    expect(result.escalate).toBe(false);
    expect(validateDataflowGraph(result.nodes, ['request-text']).valid).toBe(true);
  });

  it('修復できない不足はエスカレーションする', async () => {
    const { repairDataflowGraph } = await import('./agentDataflowPlanner.js');
    const broken = [{
      id: 'n1', operation: 'verify' as const, toolName: 'verification_runner' as const,
      inputs: [{ port: 'saved-file' as const, from: 'missing-producer' }],
      output: 'verification-result' as const, reasonCode: 'test',
    }];
    const result = repairDataflowGraph(broken, ['request-text']);
    expect(result.repaired).toBe(false);
    expect(result.escalate).toBe(true);
  });

  it('候補は費用・手順数・時間区分を持つ', () => {
    const plan = planDataflow('提案書を作って');
    if (!plan.ok) throw new Error('plan expected');
    expect(plan.candidates[0].costJpy).toBe(0);
    expect(plan.candidates[0].estimatedSteps).toBeGreaterThan(0);
    expect(plan.candidates[0].timeClass).toBe('generation');
  });
});

describe('planCheckedDataflow (checker/repairer, external advice Claude 2026-12-25)', () => {
  it('矛盾なしなら現行計画をそのまま採用する', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('提案書を作って');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual(['document_generator']);
    expect(plan.source).toBe('current');
    expect(plan.repairs).toEqual([]);
  });

  it('不明では落とさない: 入力不明の保存手順も採用する', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('結果を保存して');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toContain('file_writer');
    expect(plan.repairs).toEqual([]);
  });

  it('余分除去: 出力未使用かつ直接語句なしの手順だけ外す', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('提案書を作って', {
      currentSteps: ['document_generator', 'image_prompt_compiler'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual(['document_generator']);
    expect(plan.source).toBe('current-repaired');
    expect(plan.repairs).toHaveLength(1);
    expect(plan.repairs[0].kind).toBe('remove-extra');
  });

  it('直接語句がある手順は余分として外さない', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('提案書を作って、星空の絵を描いて', {
      currentSteps: ['document_generator', 'image_prompt_compiler'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual([
      'document_generator', 'image_prompt_compiler',
    ]);
    expect(plan.repairs).toEqual([]);
  });

  it('禁止ガード: 除外された検索手順は除去する', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('検索しないで文章でまとめて', {
      currentSteps: ['web_search_grounding', 'document_generator'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual(['document_generator']);
    expect(plan.repairs[0].kind).toBe('remove-extra');
  });

  it('置換修復: 文案は画像でなく文書へ、代替が1つのときだけ', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('ポスターの文案を作って', {
      currentSteps: ['image_prompt_compiler'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual(['document_generator']);
    expect(plan.repairs).toHaveLength(1);
    expect(plan.repairs[0].kind).toBe('replace');
    expect(plan.repairs[0].replacedWith).toBe('document_generator');
  });

  it('欠落補完: 添付解析の前に添付読取を補う', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('添付を要約して', {
      hasAttachment: true,
      currentSteps: ['attachment_analyzer'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual([
      'attachment_reader', 'attachment_analyzer',
    ]);
    expect(plan.repairs[0].kind).toBe('complete-missing');
  });

  it('材料なし読み取りは代替1つで置換修復する', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('提案書を作って', {
      currentSteps: ['file_reader'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((s) => s.toolName)).toEqual(['document_generator']);
    expect(plan.repairs[0].kind).toBe('replace');
  });

  it('直せない矛盾は計画なしで棄却理由コードを残す', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('あれをやって', {
      currentSteps: ['file_reader'],
    });
    expect(plan.ok).toBe(false);
    if (plan.ok === true) return;
    expect(plan.rejectReasons).toContain('NO_INPUT');
  });

  it('修復は最大3操作で打ち切る', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('提案書を作って', {
      currentSteps: [
        'image_prompt_compiler', 'image_prompt_compiler',
        'image_prompt_compiler', 'image_prompt_compiler',
      ],
    });
    expect(plan.ok).toBe(false);
    if (plan.ok === true) return;
    expect(plan.rejectReasons).toContain('REPAIR_LIMIT');
    expect(plan.repairs.length).toBeLessThanOrEqual(3);
  });

  it('現行が空なら全充足かつ候補唯一のときだけフォールバック採用', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('提案書を作って', { currentSteps: [] });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.source).toBe('dataflow-fallback');
    expect(plan.steps.map((s) => s.toolName)).toEqual(['document_generator']);
  });

  it('曖昧境界3条件を満たさなければフォールバックしない', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('何かいい感じにして', { currentSteps: [] });
    expect(plan.ok).toBe(false);
    if (plan.ok === true) return;
    expect(plan.rejectReasons.length).toBeGreaterThan(0);
  });

  it('三値判定を手順ごとに返す', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('memo.txtを読んで要約して');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.verdicts.length).toBe(plan.steps.length);
    for (const verdict of plan.verdicts) {
      expect(['satisfied', 'unknown', 'conflict']).toContain(verdict.input);
      expect(['satisfied', 'unknown', 'conflict']).toContain(verdict.output);
    }
  });

  it('compareCheckedShadow は件数集計のみで合計が一致する', async () => {
    const { compareCheckedShadow } = await import('./agentDataflowPlanner.js');
    const goals = [
      '提案書を作って',
      '星空の絵を描いて',
      '最新の競合を調べてまとめて',
      '何かいい感じにして',
      'memo.txtを読んで要約して',
      '検索しないで文章でまとめて',
    ];
    const result = compareCheckedShadow(goals);
    expect(result.total).toBe(goals.length);
    expect(
      result.agreement + result.checkedOnly + result.currentOnly
      + result.bothAmbiguous + result.disagreement,
    ).toBe(goals.length);
  });
});

describe('file chain / composite reconciliation (2026-12-25)', () => {
  const checked = async (goal: string, options?: { hasAttachment?: boolean }) => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow(goal, options);
    return plan.ok ? plan.steps.map((s) => s.toolName) : null;
  };

  it('読み取り→集計→保存の終端欠落を補完する', async () => {
    expect(await checked('data.csvを読み込んで集計して表にしてresult.csvに保存して'))
      .toEqual(['file_reader', 'code_interpreter', 'file_writer']);
  });

  it('節間照応「それを」で源泉と終端を接続する', async () => {
    expect(await checked('sales.csvを集計して、それを表にして、それを保存して'))
      .toEqual(['file_reader', 'code_interpreter', 'file_writer']);
  });

  it('同一ファイル上書きは源泉読取を補完する', async () => {
    expect(await checked('notes.mdを校正して同じファイルに上書きして'))
      .toEqual(['file_reader', 'document_generator', 'file_writer']);
  });

  it('添付は attachment_reader、名前付きファイルは file_reader', async () => {
    expect(await checked('添付を要約してファイルに保存して', { hasAttachment: true }))
      .toEqual(['attachment_reader', 'document_generator', 'file_writer']);
    expect(await checked('添付ファイルを読んで翻訳して'))
      .toEqual(['attachment_reader', 'document_generator']);
    expect(await checked('memo.txtを読んで要約してsummary.mdに保存して'))
      .toEqual(['file_reader', 'document_generator', 'file_writer']);
  });

  it('指示参照ファイルは材料として束縛し読取を落とさない', async () => {
    expect(await checked('このファイルを要約して画面に表示して'))
      .toEqual(['file_reader', 'document_generator']);
  });

  it('保存先明示と画面表示のみを区別する', async () => {
    expect(await checked('議事録を作ってファイルに保存して'))
      .toEqual(['document_generator', 'file_writer']);
    expect(await checked('議事録を作って画面に出して'))
      .toEqual(['document_generator']);
    expect(await checked('data.csvを変換して画面に表示して'))
      .toEqual(['file_reader', 'code_interpreter']);
  });

  it('機械変換の連鎖欠落を補完する', async () => {
    expect(await checked('input.jsonを変換してoutput.jsonに書き出して'))
      .toEqual(['file_reader', 'code_interpreter', 'file_writer']);
  });

  it('複数成果物の欠落（画像）を補完する', async () => {
    expect(await checked('資料を調べて要約して、画像も作って'))
      .toEqual(['web_search_grounding', 'document_generator', 'image_prompt_compiler']);
  });

  it('compositeは節順に並べ替える（検証→まとめ）', async () => {
    expect(await checked('コードを書いてテストを実行して、結果をまとめて'))
      .toEqual(['code_interpreter', 'verification_runner', 'document_generator']);
  });

  it('添付集計→画像→保存の連鎖を閉じる', async () => {
    expect(await checked('添付の表を集計してグラフ画像を作って保存して', { hasAttachment: true }))
      .toEqual(['attachment_reader', 'code_interpreter', 'image_prompt_compiler', 'file_writer']);
  });

  it('転送（読んで保存）は変換を足さない', async () => {
    expect(await checked('memo.txtを読んでそのままファイルに保存して'))
      .toEqual(['file_reader', 'file_writer']);
  });

  it('除外された成果物は補完しない', async () => {
    expect(await checked('画像は不要で提案書を作って保存して'))
      .toEqual(['document_generator', 'file_writer']);
  });
});

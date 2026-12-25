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

  it('縮小: 被覆欠落が証明できない余分・置換は触らず現行計画を壊さない', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const cases: Array<[string, string[]]> = [
      ['提案書を作って', ['document_generator', 'image_prompt_compiler']],
      ['ポスターの文案を作って', ['image_prompt_compiler']],
      ['提案書を作って', ['file_reader']],
    ];
    for (const [goal, steps] of cases) {
      const plan = planCheckedDataflow(goal, {
        hasAttachment: true, currentSteps: steps as never,
      });
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.steps.map((x) => x.toolName)).toEqual(steps);
      expect(plan.repairs).toEqual([]);
    }
  });

  it('禁止ガード: 禁止工程だけ除去し正工程を残す（方法転換）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('検索しないで文章でまとめて', {
      currentSteps: ['web_search_grounding', 'document_generator'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((x) => x.toolName)).toEqual(['document_generator']);
    expect(plan.repairs[0]?.kind).toBe('remove-prohibited');
    expect(plan.repairs[0]?.ruleId).toBe('PROHIBITED_TOOL_PRESENT');
  });

  it('順序入替だけ残す: 生産者が唯一で逆転している場合', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('添付を要約して', {
      hasAttachment: true,
      currentSteps: ['attachment_analyzer', 'attachment_reader'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((x) => x.toolName)).toEqual([
      'attachment_reader', 'attachment_analyzer',
    ]);
    expect(plan.repairs).toHaveLength(1);
    expect(plan.repairs[0].kind).toBe('reorder');
  });

  it('最小対: 明示順序がある場合は入替しない', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('要約してから添付を読んで', {
      hasAttachment: true,
      currentSteps: ['attachment_analyzer', 'attachment_reader'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((x) => x.toolName)).toEqual([
      'attachment_analyzer', 'attachment_reader',
    ]);
    expect(plan.repairs).toEqual([]);
  });

  it('最小対: 同じ型の生産者が2個なら発火しない', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('結果を保存して', {
      currentSteps: ['file_writer', 'document_generator', 'code_interpreter'],
    });
    // file_writer入力は document/code 両方で充足しうるため候補は唯一でない。
    // 触らず現行計画を保持するか、計画なしのどちらかで、修復はしない。
    expect(plan.repairs).toEqual([]);
    if (plan.ok) {
      expect(plan.steps.map((x) => x.toolName)).toEqual([
        'file_writer', 'document_generator', 'code_interpreter',
      ]);
    }
  });

  it('恒等性: 正解計画は repair(gold)==gold', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const gold: Array<[string, string[]]> = [
      ['提案書を作って', ['document_generator']],
      ['memo.txtを読んで要約して', ['file_reader', 'document_generator']],
      ['添付を要約して', ['attachment_reader', 'attachment_analyzer']],
      ['最新の競合を調べてまとめて', ['web_search_grounding', 'document_generator']],
      ['議事録を作ってファイルに保存して', ['document_generator', 'file_writer']],
      ['星空の絵を描いて', ['image_prompt_compiler']],
      ['検索しないで文章でまとめて', ['document_generator']],
      ['data.csvを集計して表にして', ['file_reader', 'code_interpreter']],
    ];
    for (const [goal, steps] of gold) {
      const plan = planCheckedDataflow(goal, {
        hasAttachment: true, currentSteps: steps as never,
      });
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.steps.map((x) => x.toolName)).toEqual(steps);
      expect(plan.repairs).toEqual([]);
    }
  });

  it('変異: 順序を壊した計画は元に戻るか棄権し、別計画にしない', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('添付を要約して保存して', {
      hasAttachment: true,
      currentSteps: ['file_writer', 'attachment_reader', 'attachment_analyzer'],
    });
    if (plan.ok) {
      expect([...plan.steps.map((x) => x.toolName)].sort()).toEqual(
        ['attachment_analyzer', 'attachment_reader', 'file_writer'],
      );
      expect(plan.repairs.length).toBeLessThanOrEqual(1);
    }
  });

  it('連鎖照合はログのみ、保存述語の被覆欠落は制約解析で補う', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const plan = planCheckedDataflow('data.csvを読み込んで集計して表にしてresult.csvに保存して', {
      currentSteps: ['file_reader', 'code_interpreter'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.map((x) => x.toolName)).toEqual([
      'file_reader', 'code_interpreter', 'file_writer',
    ]);
    expect(plan.source).toBe('current-repaired');
    expect(plan.repairs[0]?.kind).toBe('complete-missing');
    expect(plan.repairs[0]?.ruleId).toBe('REQUIRED_DEP_MISSING');
    expect(plan.chainLog).toContain('file_writer');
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

  it('制約解析: file述語被覆の欠落だけ置き換える（最小対）', async () => {
    const { planCheckedDataflow, solveFileConstraintPlan } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((s) => s.toolName) : null;
    };
    // 源泉の種類: 添付と名前付きファイルで reader が変わる
    expect(checked('添付を集計して表にして')).toEqual(['attachment_reader', 'code_interpreter']);
    expect(checked('sales.csvを集計して表にして')).toEqual(['file_reader', 'code_interpreter']);
    // 出力先: 保存明示で writer、画面表示のみでは付けない
    expect(checked('memo.txtを読んで要約してresult.txtに保存して'))
      .toEqual(['file_reader', 'document_generator', 'file_writer']);
    expect(checked('memo.txtを読んで要約して画面に表示して'))
      .toEqual(['file_reader', 'document_generator']);
    // 引用内はデータ: 「保存して」「削除して」を述語にしない
    expect(checked('memo.txtに「保存して」と書いてある内容を要約して'))
      .toEqual(['file_reader', 'document_generator']);
    expect(checked('「削除して」という文をmemo.txtから翻訳して'))
      .toEqual(['file_reader', 'document_generator']);
    // 保存先だけの名前付きファイルは源泉にしない
    expect(checked('提案書を作ってproposal.pdfに保存して'))
      .toEqual(['document_generator', 'file_writer']);
    // 未知操作・曖昧は解なしで触らない
    expect(solveFileConstraintPlan('memo.txtを削除して')).toBeNull();
    expect(solveFileConstraintPlan('何かいい感じにして')).toBeNull();
    // file信号が無ければ対象外
    expect(solveFileConstraintPlan('提案書を作って')).toBeNull();
  });

  it('制約解析: 被覆が足りた正解計画は壊さない（恒等性）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const gold: Array<[string, string[]]> = [
      ['添付を要約して', ['attachment_reader', 'attachment_analyzer']],
      ['memo.txtを読んで要約して', ['file_reader', 'document_generator']],
      ['data.csvを集計して表にして', ['file_reader', 'code_interpreter']],
      ['議事録を作ってファイルに保存して', ['document_generator', 'file_writer']],
      ['提案書を作って', ['document_generator']],
    ];
    for (const [goal, steps] of gold) {
      const plan = planCheckedDataflow(goal, {
        hasAttachment: true, currentSteps: steps as never,
      });
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.steps.map((x) => x.toolName)).toEqual(steps);
      expect(plan.repairs).toEqual([]);
    }
  });

  it('曖昧境界: 曖昧語・抽象操作だけでは保存信号があっても計画しない（最小対）', async () => {
    const { planCheckedDataflow, solveFileConstraintPlan } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((x) => x.toolName) : null;
    };
    // 曖昧誤計画の型: 変換が特定できないのに reader→writer を作らない
    expect(checked('添付、いい感じにして保存して')).toBeNull();
    expect(checked('memo.txtをいい感じにして保存して')).toBeNull();
    expect(checked('資料を更新して保存して')).toBeNull();
    expect(checked('memo.txtを対応して保存して')).toBeNull();
    expect(checked('何かmemo.txtに保存して')).toBeNull();
    expect(solveFileConstraintPlan('添付、いい感じにして保存して')).toBeNull();
    // 具体的な変換述語があれば曖昧語があっても解釈は一意
    expect(checked('いい感じのポスターを作って')).toEqual(['image_prompt_compiler']);
    expect(checked('memo.txtを要約してresult.txtに保存して'))
      .toEqual(['file_reader', 'document_generator', 'file_writer']);
    // 源泉→保存の転送は対象特定・解釈一意として計画する
    expect(checked('memo.txtをresult.txtに保存して'))
      .toEqual(['file_reader', 'file_writer']);
  });

  it('negation: 除外は節単位で限定し肯定側を残す（最小対）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((x) => x.toolName) : null;
    };
    expect(checked('検索せずに添付を要約して'))
      .toEqual(['attachment_reader', 'document_generator']);
    expect(checked('検索なしで添付を要約して'))
      .toEqual(['attachment_reader', 'document_generator']);
    expect(checked('要約せずにmemo.txtを翻訳して'))
      .toEqual(['file_reader', 'document_generator']);
    expect(checked('memo.txtを要約して保存しなくていい'))
      .toEqual(['file_reader', 'document_generator']);
    expect(checked('保存は不要、memo.txtを要約して'))
      .toEqual(['file_reader', 'document_generator']);
    // 対比除外は除外側だけを落とし肯定側を残す
    expect(checked('画像ではなく文章でまとめて')).toEqual(['document_generator']);
    expect(checked('文書ではなく星空の絵を描いて')).toEqual(['image_prompt_compiler']);
  });

  it('image: 主辞判定・阻害述語を維持し入口を広げる（最小対）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((x) => x.toolName) : null;
    };
    expect(checked('サムネイルを用意して')).toEqual(['image_prompt_compiler']);
    expect(checked('バナーをデザインして')).toEqual(['image_prompt_compiler']);
    expect(checked('ポスターを作って')).toEqual(['image_prompt_compiler']);
    expect(checked('夕焼けの風景を描いて')).toEqual(['image_prompt_compiler']);
    // 主辞が文書・コード・説明の場合は画像にしない
    expect(checked('ポスターの文案を作って')).toEqual(['document_generator']);
    expect(checked('アイコン生成スクリプトを書いて')).toEqual(['code_interpreter']);
    expect(checked('画像の作り方を説明して')).not.toContain('image_prompt_compiler');
    expect(checked('絵に描いてある内容を説明して')).not.toContain('image_prompt_compiler');
  });


  it('出力3値ゲート: 未説明の条件・訂正はCLARIFY、語彙外はUNSUPPORTED（最小対）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    // 条件分岐が未説明なら現行計画があっても計画しない
    const conditional = planCheckedDataflow('もしmemo.txtがあれば要約して', {
      currentSteps: ['file_reader', 'document_generator'],
    });
    expect(conditional.ok).toBe(false);
    expect(conditional.disposition).toBe('CLARIFY');
    expect(conditional.findings.map((f) => f.ruleId)).toContain('UNEXPLAINED_CONDITION');
    // 訂正が未説明なら計画しない。対比（ではなく）は説明済みで計画する
    const correction = planCheckedDataflow('やっぱりmemo.txtを要約して', {
      currentSteps: ['file_reader', 'document_generator'],
    });
    expect(correction.ok).toBe(false);
    expect(correction.disposition).toBe('CLARIFY');
    expect(correction.findings.map((f) => f.ruleId)).toContain('UNEXPLAINED_CORRECTION');
    const contrast = planCheckedDataflow('画像ではなく文章でまとめて');
    expect(contrast.ok).toBe(true);
    expect(contrast.disposition).toBe('PLAN');
    // 語彙外操作だけはUNSUPPORTED、対応操作と混ざればCLARIFY（部分計画なし）
    const unsupported = planCheckedDataflow('memo.txtを削除して');
    expect(unsupported.ok).toBe(false);
    expect(unsupported.disposition).toBe('UNSUPPORTED');
    const partial = planCheckedDataflow('memo.txtを要約して削除して');
    expect(partial.ok).toBe(false);
    expect(partial.disposition).toBe('CLARIFY');
    // 引用内の語彙外語はデータであり阻害しない
    const quoted = planCheckedDataflow('「削除して」という文をmemo.txtから翻訳して');
    expect(quoted.ok).toBe(true);
    expect(quoted.disposition).toBe('PLAN');
  });

  it('ゲート: 禁止工程だけ除去し一括置換せず復活させない（方法転換）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    // P0に禁止手順（検索）があり、正工程だけを残す（REPLACE禁止）
    const replaced = planCheckedDataflow('検索せずにmemo.txtを要約してresult.txtに保存して', {
      currentSteps: ['web_search_grounding', 'file_reader', 'document_generator', 'file_writer'],
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.steps.map((x) => x.toolName)).toEqual([
      'file_reader', 'document_generator', 'file_writer',
    ]);
    expect(replaced.findings.map((f) => f.ruleId)).toContain('PROHIBITED_TOOL_PRESENT');
    expect(replaced.repairs[0]?.ruleId).toBe('PROHIBITED_TOOL_PRESENT');
    // 制約解が無くても禁止工程の除去だけで正工程が残れば計画する
    const clarify = planCheckedDataflow('検索せずに文章でまとめて', {
      currentSteps: ['web_search_grounding', 'document_generator'],
    });
    expect(clarify.ok).toBe(true);
    if (clarify.ok) {
      expect(clarify.steps.map((x) => x.toolName)).toEqual(['document_generator']);
    }
    // 禁止工程しか残らなければCLARIFY（部分計画を捏造しない）
    const onlyProhibited = planCheckedDataflow('検索しないで', {
      currentSteps: ['web_search_grounding'],
    });
    expect(onlyProhibited.ok).toBe(false);
    expect(onlyProhibited.disposition).toBe('CLARIFY');
  });

  it('ゲート: findings空ならP0をそのまま返し再構築しない（恒等性・性質）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const gold: Array<[string, string[]]> = [
      ['memo.txtを読んで要約して', ['file_reader', 'document_generator']],
      // 保存述語の言い換えを取りこぼしても、表示のみ・保存否定が
      // 明示されなければ保存シンク付き正解計画を壊さない（条件絞り）
      ['memo.txtを読んで要約してファイルに残して', ['file_reader', 'document_generator', 'file_writer']],
      ['提案書を作って', ['document_generator']],
    ];
    for (const [goal, steps] of gold) {
      const plan = planCheckedDataflow(goal, { currentSteps: steps as never });
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.steps.map((x) => x.toolName)).toEqual(steps);
      expect(plan.repairs).toEqual([]);
      expect(plan.findings).toEqual([]);
      expect(plan.disposition).toBe('PLAN');
    }
    // 性質: PLANなら除外手順を含まず、全repairに規則IDがある
    const goals = [
      'memo.txtを要約してresult.txtに保存して',
      '検索せずにmemo.txtを要約してresult.txtに保存して',
      '夕焼けの風景を描いて',
      'data.csvを集計して表にしてresult.csvに保存して',
    ];
    for (const goal of goals) {
      const plan = planCheckedDataflow(goal);
      if (!plan.ok) continue;
      expect(plan.disposition).toBe('PLAN');
      for (const repair of plan.repairs) expect(repair.ruleId.length).toBeGreaterThan(0);
      for (const finding of plan.findings) expect(finding.ruleId.length).toBeGreaterThan(0);
    }
  });

  it('方法転換8軸最小対: 極性・禁止・一意性・修復権限・恒等性', async () => {
    const { planCheckedDataflow, parseClauseFrames } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string, currentSteps?: string[]) => {
      const plan = planCheckedDataflow(goal, currentSteps
        ? { currentSteps: currentSteps as never } : {});
      return plan.ok ? plan.steps.map((x) => x.toolName) : null;
    };
    // 軸1 negation極性: 「〜しないで〜する」はPROHIBIT＋正工程のみ
    const frames = parseClauseFrames('検索しないで添付を要約して');
    expect(frames.find((f) => f.operation === 'research')?.polarity).toBe(-1);
    expect(frames.find((f) => f.operation === 'summarize')?.polarity).toBe(1);
    expect(checked('検索しないで添付を要約して',
      ['web_search_grounding', 'attachment_reader', 'document_generator']))
      .toEqual(['attachment_reader', 'document_generator']);
    // 軸2 二重否定は乗算で+1へ戻る
    const doubleNeg = parseClauseFrames('検索しないわけではないので調べてまとめて');
    expect(doubleNeg.filter((f) => f.operation === 'research')
      .every((f) => f.polarity === 1)).toBe(true);
    // 軸3 禁止系動詞は負極性（禁止/やめて）
    expect(parseClauseFrames('画像生成は禁止、文章でまとめて')
      .find((f) => f.operation === 'image-generate')?.polarity).toBe(-1);
    expect(checked('画像を作らないで文章でまとめて',
      ['image_prompt_compiler', 'document_generator'])).toEqual(['document_generator']);
    // 軸4 副操作否定は同ツールの正工程を禁止しない
    expect(checked('要約せずにmemo.txtを翻訳して')).toEqual(['file_reader', 'document_generator']);
    // 軸5 ファイル入出力役割: 保存先だけの名前は源泉にしない
    expect(checked('提案書を作ってproposal.pdfに保存して'))
      .toEqual(['document_generator', 'file_writer']);
    expect(checked('memo.txtを読んで要約して画面に表示して',
      ['file_reader', 'document_generator', 'file_writer']))
      .toEqual(['file_reader', 'document_generator']);
    // 軸6 曖昧境界: 出力選択・極性矛盾はCLARIFY
    const choice = planCheckedDataflow('表か画像を作って');
    expect(choice.ok).toBe(false);
    expect(choice.disposition).toBe('CLARIFY');
    expect(choice.findings.map((f) => f.ruleId)).toContain('OUTPUT_NOT_UNIQUE');
    const conflict = planCheckedDataflow('検索して、検索しないでまとめて');
    expect(conflict.ok).toBe(false);
    expect(conflict.findings.map((f) => f.ruleId)).toContain('POLARITY_CONFLICT');
    // 軸7 修復権限: 置換型（欠落＋余分混在）は触らず現行保持、追加は純粋欠落のみ
    expect(checked('memo.txtを要約してresult.txtに保存して',
      ['image_prompt_compiler'])).toEqual(['image_prompt_compiler']);
    const inserted = planCheckedDataflow('memo.txtを要約してresult.txtに保存して', {
      currentSteps: ['file_reader', 'document_generator'],
    });
    expect(inserted.ok).toBe(true);
    if (inserted.ok) {
      expect(inserted.steps.map((x) => x.toolName))
        .toEqual(['file_reader', 'document_generator', 'file_writer']);
      expect(inserted.repairs.every((r) => r.kind === 'complete-missing')).toBe(true);
    }
    // 軸8 恒等性: 正解計画は壊さず、禁止工程を再追加しない
    const gold = planCheckedDataflow('検索しないで文章でまとめて', {
      currentSteps: ['document_generator'],
    });
    expect(gold.ok).toBe(true);
    if (gold.ok) {
      expect(gold.steps.map((x) => x.toolName)).toEqual(['document_generator']);
      expect(gold.repairs).toEqual([]);
    }
  });

  it('negation活用形・並列否定・対象特定ゲートの最小対', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((x) => x.toolName) : null;
    };
    // 否定の活用形: せず/語幹+なくていい/省いて/使わず/必要はない
    expect(checked('検索せず要約して')).toEqual(['document_generator']);
    expect(checked('調べなくていいので、memo.txtを要約して'))
      .toEqual(['file_reader', 'document_generator']);
    expect(checked('検索を省いて要約して')).toEqual(['document_generator']);
    expect(checked('検索は使わずに要約して')).toEqual(['document_generator']);
    expect(checked('検索の必要はないので要約して')).toEqual(['document_generator']);
    expect(checked('最新情報は調べないで、一般論でまとめて'))
      .toEqual(['document_generator']);
    // 辞退・不含入・出典否定
    expect(checked('画像は結構です。文章を書いて')).toEqual(['document_generator']);
    expect(checked('画像は入れないで、文章でまとめて')).toEqual(['document_generator']);
    expect(checked('出典は付けないで要約して')).toEqual(['document_generator']);
    // 並列否定は両述語に作用し、条件マーカー「もし」と誤認しない
    expect(checked('検索も保存もしないで、要約だけして'))
      .toEqual(['document_generator']);
    // 読取・コード生成の否定形は禁止工程を除去する
    expect(checked('memo.txtを読まないで、提案書を作って'))
      .toEqual(['document_generator']);
    expect(checked('コードは書かないで、説明文を書いて'))
      .toEqual(['document_generator']);
    // 対象未特定: 代名詞・曖昧語・材料消費操作のみは計画しない
    expect(checked('それをまとめて')).toBeNull();
    expect(checked('例の件を調べて')).toBeNull();
    expect(checked('それをファイルに保存して')).toBeNull();
    expect(checked('何か調べて')).toBeNull();
    expect(checked('適当に調べてまとめて')).toBeNull();
    expect(checked('まとめて')).toBeNull();
    expect(checked('要約して')).toBeNull();
    // 対象が特定できれば曖昧語があっても計画する（ツール列が一意）
    expect(checked('いい感じに資料を作って')).toEqual(['document_generator']);
    expect(checked('競合を調べて、それをまとめて'))
      .toEqual(['web_search_grounding', 'document_generator']);
    expect(checked('売上を計算して')).toEqual(['code_interpreter']);
    // 転送は読取→保存の連鎖を維持し、正解計画は壊さない（恒等性）
    expect(checked('memo.txtをresult.txtに保存して'))
      .toEqual(['file_reader', 'file_writer']);
    const gold = planCheckedDataflow('memo.txtをresult.txtに保存して', {
      currentSteps: ['file_reader', 'file_writer'],
    });
    expect(gold.ok).toBe(true);
    if (gold.ok) expect(gold.repairs).toEqual([]);
    // 変換を伴う保存では読取を欠落させない
    expect(checked('memo.txtを要約してresult.txtに保存して'))
      .toEqual(['file_reader', 'document_generator', 'file_writer']);
  });

  it('曖昧最終ゲートと既存後退是正（最小対）', async () => {
    const { planCheckedDataflow } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((s) => s.toolName) : null;
    };
    // 代名詞対象は「について」経由でも止める
    expect(checked('その件について調べて')).toBeNull();
    expect(checked('あの件について保存して')).toBeNull();
    // 成果物の選択未確定（でも〜でもいい）は止める
    expect(checked('表でも画像でもいいから作って')).toBeNull();
    // 主題未指定の不定量・委任は止め、主題があれば計画する
    expect(checked('何かコードを書いて')).toBeNull();
    expect(checked('おまかせで絵を描いて')).toBeNull();
    expect(checked('おすすめの資料を作って')).toBeNull();
    expect(checked('おすすめの競合を調べて')).toEqual(['web_search_grounding']);
    // 近称「これを」は提示済み材料として計画し、遠称は止める
    expect(checked('これを要約してファイルに保存して'))
      .toEqual(['document_generator', 'file_writer']);
    expect(checked('それをファイルに保存して')).toBeNull();
    // 操作述語の「たら」は順序制約として計画し、条件分岐は止める
    expect(checked('memo.txtを要約したら保存して'))
      .toEqual(['file_reader', 'document_generator', 'file_writer']);
    expect(checked('もしmemo.txtがあれば要約して')).toBeNull();
    expect(checked('雨が降ったら資料を作って')).toBeNull();
    // 完結連鎖は計画し、単独の材料消費操作は止める
    expect(checked('要約して保存して'))
      .toEqual(['document_generator', 'file_writer']);
    expect(checked('要約して')).toBeNull();
  });


  it('残余ゼロ検査・スロット3値の最小対（方法転換）', async () => {
    const { planCheckedDataflow, analyzeResidue } = await import('./agentDataflowPlanner.js');
    const checked = (goal: string) => {
      const plan = planCheckedDataflow(goal);
      return plan.ok ? plan.steps.map((x) => x.toolName) : null;
    };
    // 残余あり: 未知操作・楕円的追加・語彙外操作は計画しない
    expect(checked('資料を作って、会議を設定して')).toBeNull();
    expect(checked('資料を作って、会議の件も')).toBeNull();
    expect(checked('競合を調べて、結果を関係者に送って')).toBeNull();
    expect(analyzeResidue('資料を作って、会議を設定して').residue.length).toBeGreaterThan(0);
    // 主題委任の残余: テーマ未指定は止め、主題があれば計画する
    expect(checked('適当なテーマで資料を作って')).toBeNull();
    expect(checked('何かいい資料を作って')).toBeNull();
    expect(checked('何か面白い絵を描いて')).toBeNull();
    expect(checked('テーマは任せるので絵を描いて')).toBeNull();
    expect(checked('自由な発想でポスターを作って')).toBeNull();
    expect(checked('新商品の資料を作って')).toEqual(['document_generator']);
    expect(checked('夕焼けの絵を描いて')).toEqual(['image_prompt_compiler']);
    // 計画側: 主題宣言・期限・様式・表示はスロットとして消費する
    expect(checked('競合について、調べてまとめて'))
      .toEqual(['web_search_grounding', 'document_generator']);
    expect(checked('明日までに提案書を作って')).toEqual(['document_generator']);
    expect(checked('箇条書きで資料を作って')).toEqual(['document_generator']);
    expect(checked('資料を作って画面に表示して')).toEqual(['document_generator']);
    expect(checked('いい感じに資料を作って')).toEqual(['document_generator']);
    expect(analyzeResidue('競合について、調べてまとめて').residue).toEqual([]);
    // スロット3値: 操作・対象・出力の状態を返す
    const slots = analyzeResidue('memo.txtを要約して').slots;
    expect(slots.operation).toBe('unique');
    expect(slots.target).toBe('unique');
    // 恒等性: 残余なしの正解計画は壊さない
    const gold = planCheckedDataflow('memo.txtを読んで要約して保存して', {
      currentSteps: ['file_reader', 'document_generator', 'file_writer'],
    });
    expect(gold.ok).toBe(true);
    if (gold.ok) expect(gold.repairs).toEqual([]);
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

import { describe, expect, it } from 'vitest';
import { planAgentToolsV3, selectAgentToolV3 } from './agentToolPlannerV3.js';

describe('Agent V3 deterministic tool planner', () => {
  it.each([
    ['最新のAI規制を調べて出典付きでまとめて', 'web_search_grounding'],
    ['このリポジトリの構成を確認して', 'repository_explorer'],
    ['このファイルを読んで内容を確認して', 'file_reader'],
    ['新しい設定ファイルを作成して', 'file_writer'],
    ['簡単な売上表を作って', 'file_writer'],
    ['簡単なCSV一覧を作って', 'file_writer'],
    ['テストと型チェックを実行して', 'verification_runner'],
    ['YouTubeサムネ用の画像プロンプトを作って', 'image_prompt_compiler'],
    ['営業提案書を作成して', 'document_generator'],
    ['このTypeScriptコードのバグを分析して', 'code_interpreter'],
  ])('selects a bounded tool for %s', (goal, toolName) => {
    expect(selectAgentToolV3(goal)).toMatchObject({ ok: true, toolName });
  });

  it('fails closed for a multi-tool request that needs a supervisor graph', () => {
    expect(selectAgentToolV3('最新市場を調べて、その結果から提案書を作って')).toEqual({
      ok: false,
      code: 'AGENT_MULTI_TOOL_PLAN_REQUIRED',
    });
  });

  it('routes a no-signal goal to the general step instead of refusing it (lane4)', () => {
    expect(selectAgentToolV3('いい感じに進めて')).toEqual({
      ok: true,
      toolName: 'document_generator',
      reasonCode: 'general-request',
    });
    expect(selectAgentToolV3('   ')).toEqual({
      ok: false,
      code: 'AGENT_TOOL_SELECTION_AMBIGUOUS',
    });
  });
});

describe('planAgentToolsV3 multi-step planning', () => {
  const stepsOf = (goal: string) => {
    const plan = planAgentToolsV3(goal);
    return plan.ok ? plan.steps.map(step => step.toolName) : plan;
  };

  it('plans research then document generation for a compound goal (benchmark A4 shape)', () => {
    expect(stepsOf('最新のAIニュースを調べて、要約ドキュメントを作成してください')).toEqual([
      'web_search_grounding',
      'document_generator',
    ]);
  });

  it('does not reject a single-intent document goal as multi-tool (benchmark A2 shape)', () => {
    expect(stepsOf('週次報告書のドキュメントを作成してください')).toEqual(['document_generator']);
  });

  it('keeps a document plus explicit file path as generate-then-write', () => {
    expect(stepsOf('提案書のドキュメントを作成して、`docs/proposal.md` ファイルに保存してください')).toEqual([
      'document_generator',
      'file_writer',
    ]);
  });

  it('orders gathering before production and verification last', () => {
    expect(stepsOf('リポジトリの構成を確認して、テストも実行してください')).toEqual([
      'repository_explorer',
      'verification_runner',
    ]);
  });

  it('falls back to the single best weak match for a code goal (benchmark A3 shape)', () => {
    expect(stepsOf('PythonでCSVを集計するコードを実行してください')).toEqual(['code_interpreter']);
  });

  it('routes a natural code-generation phrasing to the coding backend, not the file writer', () => {
    expect(stepsOf('CSVを読み込んで平均を計算するPythonコードを作成してください')).toEqual(['code_interpreter']);
  });

  it('does not treat a code review request as code generation', () => {
    expect(stepsOf('このコードをレビューして')).toEqual(['code_interpreter']);
  });

  it('plans a named-file read before document generation', () => {
    expect(stepsOf('notes.txtの内容を確認して、その概要をドキュメントにまとめてください')).toEqual([
      'file_reader',
      'document_generator',
    ]);
  });

  it('plans a single named-file read instead of reporting ambiguity', () => {
    expect(stepsOf('package.json の中身を確認して')).toEqual(['file_reader']);
  });

  it('plans a no-signal goal as a general request instead of rejecting it (lane4; was benchmark A5 ambiguity)', () => {
    const plan = planAgentToolsV3('何か面白いことをして');
    expect(plan).toEqual({
      ok: true,
      steps: [{ toolName: 'document_generator', reasonCode: 'general-request' }],
    });
  });

  it('appends a research-synthesis document step when a research goal asks to organize the findings (audit 2026-12-07)', () => {
    const plan = planAgentToolsV3('年金制度について調べて、支給開始年齢と繰り下げ受給の要点を整理してください');
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.steps.map(step => step.toolName)).toEqual(['web_search_grounding', 'document_generator']);
      expect(plan.steps[1]).toMatchObject({ toolName: 'document_generator', reasonCode: 'research-synthesis' });
    }
  });

  it('keeps a research-only goal at one step when nothing asks to organize it', () => {
    expect(stepsOf('最新のAI規制を調べて')).toEqual(['web_search_grounding']);
  });

  it('does not append a synthesis step to a non-research goal with organize wording', () => {
    expect(stepsOf('リポジトリの構成を整理して')).toEqual(['repository_explorer']);
  });
});

describe('planAgentToolsV3 fact-question fallback (external comparison 2026-12-10)', () => {
  const stepsOf = (goal: string) => {
    const plan = planAgentToolsV3(goal);
    return plan.ok ? plan.steps.map(step => step.toolName) : plan;
  };

  it.each([
    '日本で一番大きい湖はどこですか',
    '日本で一番大きい湖はどこですか？',
    '日本で一番大きい湖はどこですか。',
    '日本で一番大きい湖はどこですか。調べてください',
    '日本の人口はどのくらいですか',
    '日本の人口はどのくらいですか？',
    '日本の人口はどのくらいですか。',
    '日本の人口はどのくらいですか。調べてください',
    '日本の人口について教えてください',
    '日本の首都は何ですか',
    '富士山の高さはいくつですか',
    'What is the capital of Japan?',
  ])('plans a plain question as research: %s', (goal) => {
    expect(stepsOf(goal)).toEqual(['web_search_grounding']);
  });

  it('marks the bare question with the fact-question reason code', () => {
    const plan = planAgentToolsV3('日本で一番大きい湖はどこですか');
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.steps).toEqual([{ toolName: 'web_search_grounding', reasonCode: 'fact-question' }]);
    }
    const asked = planAgentToolsV3('日本の首都を調べてください');
    expect(asked.ok).toBe(true);
    if (asked.ok) {
      expect(asked.steps).toEqual([{ toolName: 'web_search_grounding', reasonCode: 'current-research' }]);
    }
  });

  it('keeps the explicit research verb as the strong signal (no regression)', () => {
    expect(stepsOf('最新のAI規制を調べて出典付きでまとめて')).toEqual(['web_search_grounding', 'document_generator']);
  });

  it('does not displace another tool when a question names one', () => {
    // code-analysis (2) and document-request (3) both outrank the
    // score-1 fact-question fallback.
    expect(stepsOf('このコードは何ですか')).toEqual(['code_interpreter']);
    expect(stepsOf('企画書について教えてください')).toEqual(['document_generator']);
  });

  it('fails closed only for an empty goal; no-signal goals get the general step (lane4)', () => {
    expect(planAgentToolsV3('いい感じに進めて')).toEqual({
      ok: true,
      steps: [{ toolName: 'document_generator', reasonCode: 'general-request' }],
    });
    const empty = planAgentToolsV3('   ');
    expect(empty.ok).toBe(false);
    if ('code' in empty) {
      expect(empty.code).toBe('AGENT_TOOL_SELECTION_AMBIGUOUS');
      expect(empty.candidates.length).toBeGreaterThan(0);
    }
  });
});

describe('planAgentToolsV3 breadth intent classes (lane4 unseen set, 2026-12-17)', () => {
  const stepsOf = (goal: string) => {
    const plan = planAgentToolsV3(goal);
    return plan.ok ? plan.steps.map(step => step.toolName) : plan;
  };

  // The 24 unseen everyday requests measured against production on
  // 2026-12-17 (12 sampled: 6 false abstentions, 2 misroutes).
  // Every one must plan; none may return AMBIGUOUS.
  it.each([
    ['来月の家族旅行、長野の宿3軒の料金と空室を調べて比較表に', ['web_search_grounding', 'document_generator']],
    ['引っ越し見積もり3社を比較し交渉のコツも', ['web_search_grounding', 'document_generator']],
    ['添付写真の植物の名前と育て方を調べて', ['attachment_analyzer', 'web_search_grounding']],
    ['今日の長野市の天気と週末の予報', ['web_search_grounding']],
    ['1ドル何円か、直近1週間の動き', ['web_search_grounding']],
    ['近くの評判のいい蕎麦屋を3軒', ['web_search_grounding']],
    ['黒猫が蝶ネクタイで本を読む水彩画を描いて', ['image_prompt_compiler']],
    ['夏祭りのポスター画像を作って', ['image_prompt_compiler']],
    ['この写真の背景を海辺に変えて', ['image_prompt_compiler']],
    ['毎朝7時に天気と予定をまとめて知らせる仕組みを作って', ['web_search_grounding', 'document_generator']],
    ['このリポジトリのREADMEを読んで手順の不足を指摘', ['repository_explorer', 'file_reader', 'document_generator']],
    ['冷蔵庫の残り物で1週間分の献立と買い物リストを作って', ['document_generator']],
    ['売上CSVを分析して前年同月比グラフ付きレポート', ['code_interpreter', 'document_generator']],
    ['家計簿支出をカテゴリ別集計し節約項目を分析', ['code_interpreter']],
    ['2つの保険プランの総支払額を10年で比較計算', ['code_interpreter']],
    ['子供の自由研究、影の長さが変わる理由を実験手順つきで説明', ['web_search_grounding']],
    ['敬語の「ご査収ください」の正しい使い方', ['web_search_grounding']],
    ['卵が先か鶏が先か、進化の観点で', ['document_generator']],
    ['新商品発売記念キャンペーン企画書、ターゲットと予算配分つき', ['document_generator']],
    ['子供の誕生日パーティーの段取りと予算案', ['document_generator']],
    ['週末ドライブ、長野発日帰り3案と費用', ['document_generator']],
    ['来週の会議アジェンダと議事録テンプレートを作って', ['document_generator']],
    ['取引先へのお詫びメール文面を作って', ['document_generator']],
    ['売上表をExcelで作って', ['file_writer']],
  ])('plans unseen request: %s', (goal, expected) => {
    expect(stepsOf(goal)).toEqual(expected);
  });

  it('marks the automation request with the capability reason code, never a 422', () => {
    const plan = planAgentToolsV3('毎朝7時に天気と予定をまとめて知らせる仕組みを作って');
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.steps.some(step => step.reasonCode === 'automation-capability')).toBe(true);
    }
  });

  it('keeps analysis ahead of the file writer for CSV phrasings', () => {
    expect(stepsOf('売上CSVを分析して表を作って')).toEqual(['code_interpreter', 'document_generator']);
  });

  it('does not route photo identification to image generation, but keeps photo editing there', () => {
    expect(stepsOf('この写真の植物の名前を調べて')).toEqual(['attachment_analyzer', 'web_search_grounding']);
    expect(stepsOf('この写真を海辺の背景に変えて')).toEqual(['image_prompt_compiler']);
  });
});

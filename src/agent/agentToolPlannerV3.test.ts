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

  it('fails closed instead of inventing a tool for an ambiguous goal', () => {
    expect(selectAgentToolV3('いい感じに進めて')).toEqual({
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

  it('reports ambiguity with candidates instead of a bare rejection (benchmark A5 shape)', () => {
    const plan = planAgentToolsV3('何か面白いことをして');
    expect(plan.ok).toBe(false);
    if ('code' in plan) {
      expect(plan.code).toBe('AGENT_TOOL_SELECTION_AMBIGUOUS');
      expect(Array.isArray(plan.candidates)).toBe(true);
      expect(plan.candidates.length).toBeGreaterThan(0);
    }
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

  // Intent-verb taxonomy (unseen-task probe 2026-12-23): document and
  // numeric work verbs used to score zero and fail closed as ambiguous.
  it.each([
    ['会議の録音を文字起こしして議事録を作ってください', ['document_generator']],
    ['英語のメールを日本語に翻訳してください', ['document_generator']],
    ['契約書のリスク条項を洗い出して一覧にしてください', ['document_generator']],
    ['この表計算シートの合計が合っているか検算してください', ['code_interpreter']],
    ['プロジェクトのフォルダ構成を見せてください', ['repository_explorer']],
    ['設定ファイルのポート番号を8080に変更してください', ['file_writer']],
    ['来週の天気を調べて、旅行の持ち物リストを作ってください', ['web_search_grounding', 'document_generator']],
    ['README.mdを読んで要約してください', ['file_reader', 'document_generator']],
    ['アンケート結果を集計して円グラフの画像を作ってください', ['code_interpreter', 'image_prompt_compiler']],
  ])('plans a work-verb goal instead of reporting ambiguity: %s', (goal, steps) => {
    expect(stepsOf(goal)).toEqual(steps);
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

  it('keeps the code step when a work verb pairs with a code noun (round 2)', () => {
    // Weak code signal (2) used to fall out whenever a strong step
    // was present: 「バグを修正してテストして」 planned verification only.
    expect(stepsOf('バグを修正してテストしてください')).toEqual(['code_interpreter', 'verification_runner']);
    expect(stepsOf('デバッグして検証してください')).toEqual(['code_interpreter', 'verification_runner']);
    expect(stepsOf('コードの速度を改善してテストしてください')).toEqual(['code_interpreter', 'verification_runner']);
    expect(stepsOf('バグ修正のレポートを作成してください')).toEqual(['code_interpreter', 'document_generator']);
    expect(stepsOf('関数の説明を資料にまとめてください')).toEqual(['code_interpreter', 'document_generator']);
    // A code noun as mere topic does not join the plan.
    expect(stepsOf('コードを調べて要点を整理してください')).toEqual(['web_search_grounding', 'document_generator']);
    expect(stepsOf('テストを実行してください')).toEqual(['verification_runner']);
  });

  it('plans material summarization as document work (round 3)', () => {
    // 論文/文献の要点 used to score zero (入口なし) or fall to the
    // fact-question fallback; research organize intent is unchanged.
    expect(stepsOf('この論文の要点をまとめてください')).toEqual(['document_generator']);
    expect(stepsOf('文献のポイントを整理してください')).toEqual(['document_generator']);
    expect(stepsOf('論文を読んで要点を教えてください')).toEqual(['document_generator']);
    expect(stepsOf('この仕組みを説明してください')).toEqual(['document_generator']);
    expect(stepsOf('年金制度について調べて、要点を整理してください')).toEqual(['web_search_grounding', 'document_generator']);
  });

  it('plans schedule tables as documents, not file writes (round 3)', () => {
    expect(stepsOf('日程表を作成してください')).toEqual(['document_generator']);
    expect(stepsOf('来月の予定表を作ってください')).toEqual(['document_generator']);
    expect(stepsOf('工程表を作成してください')).toEqual(['document_generator']);
    // Explicit file/table artifacts stay file writes.
    expect(stepsOf('売上表を作成してください')).toEqual(['file_writer']);
    expect(stepsOf('一覧表を作成してください')).toEqual(['file_writer']);
  });

  it('plans system building as code work (round 3)', () => {
    expect(stepsOf('予約の仕組みを作ってください')).toEqual(['code_interpreter']);
    expect(stepsOf('通知システムを構築してください')).toEqual(['code_interpreter']);
    expect(stepsOf('家計簿アプリを作ってください')).toEqual(['code_interpreter']);
    // A document about building a mechanism stays a document request.
    expect(stepsOf('仕組み作りの資料を作ってください')).toEqual(['document_generator']);
  });

  it('plans round-4 deliverable/data/visual work (unseen probe 6/20 -> 20/20)', () => {
    expect(stepsOf('競合他社の料金を比較表にまとめて')).toEqual(['web_search_grounding', 'document_generator']);
    expect(stepsOf('メールの下書きを作って')).toEqual(['document_generator']);
    expect(stepsOf('顧客への謝罪文を書いて')).toEqual(['document_generator']);
    expect(stepsOf('アンケート結果をグラフにして')).toEqual(['code_interpreter']);
    expect(stepsOf('在庫の推移を予測して')).toEqual(['code_interpreter']);
    expect(stepsOf('ロゴの案を3つ出して')).toEqual(['image_prompt_compiler']);
    expect(stepsOf('データベースの設計をして')).toEqual(['code_interpreter']);
    expect(stepsOf('バックアップの手順書を作って')).toEqual(['document_generator']);
    // Weather prediction is a fact question, not data work.
    expect(stepsOf('明日の天気を予測して教えて')).toEqual(['web_search_grounding']);
  });

  it('plans round-5 deliverable/numeric/visual work (unseen probe 4/24 -> 24/24)', () => {
    expect(stepsOf('取引先へのお礼状を書いてください')).toEqual(['document_generator']);
    expect(stepsOf('イベントの案内文を作成してください')).toEqual(['document_generator']);
    expect(stepsOf('よくある質問のFAQを作成してください')).toEqual(['document_generator']);
    expect(stepsOf('今日の日報を書いてください')).toEqual(['document_generator']);
    expect(stepsOf('点数の平均と中央値を出してください')).toEqual(['code_interpreter']);
    // Production run defect (2026-12-24): inline series + 表にまとめて
    // is a document table, not a coding-job dispatch.
    expect(stepsOf('2025年の月別売上データ（1月120万円、2月95万円、3月140万円、4月110万円）から、合計と平均と前月比を表にまとめてください')).toEqual(['document_generator']);
    expect(stepsOf('キロをマイルに換算してください')).toEqual(['code_interpreter']);
    expect(stepsOf('予算との差額を出してください')).toEqual(['code_interpreter']);
    expect(stepsOf('メールアドレスの正規表現を作ってください')).toEqual(['code_interpreter']);
    expect(stepsOf('集計用のSQLクエリを書いてください')).toEqual(['code_interpreter']);
    expect(stepsOf('各社のプラン料金を比較してください')).toEqual(['web_search_grounding', 'document_generator']);
    expect(stepsOf('アプリのアイコンを作ってください')).toEqual(['image_prompt_compiler']);
    expect(stepsOf('手順の図解を作ってください')).toEqual(['image_prompt_compiler']);
    expect(stepsOf('2割引の金額はいくらですか')).toEqual(['code_interpreter']);
    expect(stepsOf('Convert 50 EUR to JPY')).toEqual(['code_interpreter']);
    expect(stepsOf('Make a chart of weekly signups')).toEqual(['code_interpreter']);
    // Bare "chart" as a noun modifier is not a chart request
    // (attachment-bound K8s goal, CI PR #1885).
    expect(stepsOf('The Deployment started flapping after a routine chart-value change. Write a report.')).toEqual(['document_generator']);
    expect(stepsOf('設定ファイルの内容を見せてください')).toEqual(['file_reader']);
    expect(stepsOf('この文章を校正してファイルに保存してください')).toEqual(['document_generator', 'file_writer']);
  });

  it('does not plan a tool the goal explicitly excludes (round 5)', () => {
    expect(stepsOf('検索しないで、文章だけ直してください')).toEqual(['document_generator']);
    expect(stepsOf('画像は不要です。レポートだけ作ってください')).toEqual(['document_generator']);
    // A positive request after the excluded clause still plans.
    expect(stepsOf('画像は不要です。最新ニュースを調べてください')).toEqual(['web_search_grounding']);
  });

  // Intent-frame entrance (2026-12-25): unknown deliverable names,
  // material transformation, table-format output, file role binding,
  // long negation clauses, and topic nouns must plan by role
  // binding, not by vocabulary membership.
  it.each([
    // Unknown concrete deliverable + creation verb -> document.
    ['引っ越しの段取りをまとめてください', ['document_generator']],
    ['面接の想定問答を用意してください', ['document_generator']],
    ['旅行のしおりを作ってください', ['document_generator']],
    ['新商品のキャッチコピーを書いてください', ['document_generator']],
    ['会議のアジェンダを作ってください', ['document_generator']],
    // Material transformation without a deliverable noun.
    ['この議事メモから決定事項を抽出してください', ['document_generator']],
    ['この文章を添削してください', ['document_generator']],
    // Table/list output form -> document, not a coding dispatch.
    ['月ごとの売上を表形式でまとめてください', ['document_generator']],
    ['店舗別の売上を一覧で見せてください', ['document_generator']],
    ['店舗A 120万円、店舗B 95万円、店舗C 140万円の合計と平均を表にまとめてください', ['document_generator']],
    // Research frame verbs.
    ['競合の新製品を調査してください', ['web_search_grounding']],
    ['業界の最新動向をまとめてください', ['web_search_grounding', 'document_generator']],
    // File role binding beyond the old proximity window.
    ['config.yaml の中身を、他の作業を始める前にまず最初に確認してください', ['file_reader']],
    ['結果をPDFとして出力してください', ['file_writer']],
    ['添付の表を見て集計してください', ['file_reader', 'code_interpreter']],
    // Long negation clause: only the excluded step drops.
    ['ウェブ検索や外部の最新情報の確認は一切しないでください。手元の文章を校正してください', ['document_generator']],
    ['最新のニュースを出典なしでまとめてください', ['web_search_grounding', 'document_generator']],
    // Topic nouns do not become steps beside the document step.
    ['画像生成の仕組みを説明してください', ['document_generator']],
    ['テストの書き方を説明してください', ['document_generator']],
    ['検索エンジンの仕組みを解説してください', ['document_generator']],
    // Fix2 consolidation: one clause, one deliverable.
    ['売上を集計して表形式でまとめてください', ['document_generator']],
    ['コードを修正して変更内容を説明してください', ['code_interpreter']],
    ['テスト結果を整理してレポートを作ってください', ['document_generator']],
    ['競合の分析レポートを作ってください', ['web_search_grounding', 'document_generator']],
    // File role binds inside its clause only.
    ['config.yamlを修正して、結果を確認してください', ['file_writer']],
    // Verb-stem negation and contrast exclusion drop the excluded tool.
    ['画像は作らなくていいので、文章で説明してください', ['document_generator']],
    ['画像ではなく文章でまとめてください', ['document_generator']],
    // Fix3 file-write priority: explicit save owns its clause.
    ['結果を表形式でまとめてファイルに保存してください', ['file_writer']],
    ['議事録をファイルに保存してください', ['file_writer']],
    ['メモをPDFで出力してください', ['file_writer']],
    ['この文章を校正してファイルに保存してください', ['document_generator', 'file_writer']],
    ['メモをファイルに書いてください', ['file_writer']],
    ['一覧をエクスポートしてください', ['file_writer']],
    ['結果を保存しておいてください', ['file_writer']],
    // ず-negation drops only the excluded operation.
    ['画像を作らずに文章で説明してください', ['document_generator']],
    ['検索せずに手元の文章を要約してください', ['document_generator']],
    // Image needs an explicit visual operation, not a topic noun.
    ['写真の整理方法を説明してください', ['document_generator']],
    ['ポスターを作ってください', ['image_prompt_compiler']],
    // Unknown deliverable with a thinking verb is document work.
    ['キャッチコピーを考えてください', ['document_generator']],
    // Fix4 image entrance: deliverable noun + generation verb.
    ['猫の絵を描いてください', ['image_prompt_compiler']],
    ['スマホの壁紙を用意してください', ['image_prompt_compiler']],
    ['アイコン画像がほしいです', ['image_prompt_compiler']],
    ['ロゴ案を考えてください', ['image_prompt_compiler']],
    ['似顔絵を描き直してください', ['image_prompt_compiler']],
    ['画像は不要なので文章で説明してください', ['document_generator']],
    // Fix4 file chain: reader + transform + writer stays three steps.
    ['data.csvを読んで要約してsummary.mdに保存してください', ['file_reader', 'document_generator', 'file_writer']],
    ['添付ファイルの内容をまとめて保存してください', ['file_reader', 'document_generator', 'file_writer']],
    ['notes.txtの中身を見て、要点を抽出して保存してください', ['file_reader', 'document_generator', 'file_writer']],
    // Existing document save only is a writer step, no document extra.
    ['議事録を保存してください', ['file_writer']],
    ['資料を出力してください', ['file_writer']],
    ['提案書を作成して保存してください', ['document_generator', 'file_writer']],
    // Append / write-in is a file write entrance.
    ['log.txtに追記してください', ['file_writer']],
    ['ファイルの中身を見てください', ['file_reader']],
    // Fix5 minimal pairs (external advice): head noun decides.
    ['ポスターの文案を作ってください', ['document_generator']],
    ['ポスターを作ってください', ['image_prompt_compiler']],
    ['アイコン生成スクリプトを作ってください', ['code_interpreter']],
    ['アイコンを作ってください', ['image_prompt_compiler']],
    // Blocking predicates never generate an image.
    ['ロゴの作り方を説明してください', ['document_generator']],
    ['似た画像を探してください', ['web_search_grounding']],
    // Nouns inside a file name are material, not a deliverable.
    ['メモ.txtを読んでください', ['file_reader']],
    ['提案書.pdfを保存してください', ['file_writer']],
    // Transfer is reader + writer; mechanical conversion adds code.
    ['data.csvをbackup.csvにコピーしてください', ['file_reader', 'file_writer']],
    ['data.csvをjson形式に変換して保存してください', ['file_reader', 'code_interpreter', 'file_writer']],
    // Explicit calculation is not displaced into research.
    ['店舗Aと店舗Bの売上を比較して差額を計算してください', ['code_interpreter']],
    ['競合の最新料金を調べて比較してください', ['web_search_grounding', 'document_generator']],
  ])('plans by intent frame: %s', (goal, steps) => {
    expect(stepsOf(goal)).toEqual(steps);
  });

  it('keeps a truly vague deliverable ambiguous instead of inventing a plan', () => {
    expect(planAgentToolsV3('何か面白いものを作ってください').ok).toBe(false);
    expect(planAgentToolsV3('いい感じのものを作ってください').ok).toBe(false);
  });

  it('still fails closed for a goal with no signal at all', () => {
    expect(planAgentToolsV3('いい感じに進めて')).toEqual({
      ok: false,
      code: 'AGENT_TOOL_SELECTION_AMBIGUOUS',
      candidates: [
        'attachment_reader',
        'repository_explorer',
        'file_reader',
        'web_search_grounding',
        'code_interpreter',
        'attachment_analyzer',
        'document_generator',
        'image_prompt_compiler',
        'file_writer',
        'verification_runner',
      ],
    });
  });
});

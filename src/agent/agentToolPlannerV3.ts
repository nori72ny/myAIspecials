import type { ToolName } from './toolRegistry.js';

export type AgentToolPlanDecisionV3 =
  | { ok: true; toolName: ToolName; reasonCode: string }
  | { ok: false; code: 'AGENT_TOOL_SELECTION_AMBIGUOUS' | 'AGENT_MULTI_TOOL_PLAN_REQUIRED' };

type ScoredTool = { toolName: ToolName; score: number; reasonCode: string };

const includes = (value: string, pattern: RegExp): boolean => pattern.test(value);

function scoreGoal(goal: string): ScoredTool[] {
  const value = goal.normalize('NFKC').toLowerCase();
  const rows: ScoredTool[] = [];

  const add = (toolName: ToolName, score: number, reasonCode: string, pattern: RegExp) => {
    if (includes(value, pattern)) rows.push({ toolName, score, reasonCode });
  };

  add(
    'web_search_grounding',
    4,
    'current-research',
    /\b(search|research|look\s*up|latest|current|news|fact[- ]?check|web)\b|調べ|検索|最新|ニュース|出典|ファクトチェック|ウェブ/,
  );
  // Fact-question fallback (external comparison, 2026-12-10): a
  // bare question (「日本で一番大きい湖はどこですか」) or an
  // information request (「日本の人口について教えてください」)
  // is a research intent even without the explicit 調べ verb —
  // the planner used to score it zero and refuse the plan as
  // ambiguous, so the agent screen could not be asked a plain
  // question at all (production b1b93a96, reproduced on the
  // pre-PR#1733 base). Scored 1 — a last resort that only fires
  // when no other tool scores at all: any existing signal (code
  // 2, document 3, research 4, file 5) outranks it in the
  // fallback, and it is never strong, so it can neither join nor
  // displace another tool's plan. (A goal with no signal at all
  // now falls to the general-request step; see lane4 note below.)
  add(
    'web_search_grounding',
    1,
    'fact-question',
    /(?:ですか|ますか|でしょうか|でしょう|かな|[？?])(?:[。．\s]*)$|教えて|おしえて|知りたい|\b(?:what|where|when|who|whom|which|how|tell\s+me)\b/i,
  );
  add(
    'repository_explorer',
    4,
    'repository-overview',
    /\b(repository|repo|codebase|project\s+structure|file\s+tree)\b|リポジトリ|コードベース|ディレクトリ構成|ファイル一覧|プロジェクト構成/,
  );
  add(
    'file_reader',
    5,
    'read-specific-file',
    /(?:\b(read|open|inspect|show)\b.{0,32}\b(file|source)\b)|(?:(?:ファイル|ソース).{0,24}(?:読|開|確認|表示))|(?:(?:読|開|確認|表示).{0,24}(?:ファイル|ソース))/,
  );
  add(
    'file_writer',
    5,
    'write-specific-file',
    /(?:\b(create|write|add|edit|modify|update|patch)\b.{0,32}\b(file|source)\b)|(?:(?:ファイル|ソース).{0,24}(?:作成|作って|作り|追加|編集|修正|更新))|(?:(?:作成|作って|作り|追加|編集|修正|更新).{0,24}(?:ファイル|ソース))|(?:(?:売上|一覧|表|CSV|ファイル|ドキュメント).{0,24}(?:作成|作って|作り))/i,
  );
  add(
    'verification_runner',
    5,
    'verification-command',
    /\b(test|lint|typecheck|type-check|build|verify|verification)\b|テスト|型チェック|ビルド|検証/,
  );
  // Photo direction separation (lane4 breadth, 2026-12-17): 「写真の
  // 植物の名前を調べて」 is identification, not generation — the bare
  // 写真 token used to route it to image_prompt_compiler. When the
  // goal asks what a photo shows and carries no generation verb, the
  // 写真 token does not score for image generation; the
  // identification intent class below routes it to
  // attachment_analyzer -> web_search_grounding instead.
  const photoIdentification = /(?:写真|画像)(?:の|に写|に映).{0,24}(?:名前|何|なに|誰|だれ|種類|同定|調べて|教えて)/.test(value)
    || /添付(?:写真|画像)/.test(value) && /(?:名前|何|なに|種類|調べて|教えて)/.test(value);
  const photoGeneration = /(?:写真|画像).{0,24}(?:変えて|作って|作成|生成|描いて|編集|加工)/.test(value);
  add(
    'image_prompt_compiler',
    4,
    'visual-request',
    photoIdentification && !photoGeneration
      ? /\b(image|visual|banner|poster|thumbnail|illustration)\b|バナー|ポスター|サムネ|イラスト|ビジュアル/
      : /\b(image|visual|banner|poster|thumbnail|illustration|photo)\b|画像|バナー|ポスター|サムネ|イラスト|写真|ビジュアル/,
  );
  add(
    'document_generator',
    3,
    'document-request',
    /\b(document|report|proposal|memo|brief|draft|write[- ]?up)\b|文書|ドキュメント|レポート|報告書|提案書|企画書|メモ|文章|資料/,
  );
  add(
    'code_interpreter',
    2,
    'code-analysis',
    /\b(code|script|function|bug|debug|algorithm|typescript|javascript|python)\b|コード|スクリプト|関数|バグ|デバッグ|アルゴリズム|実装/,
  );
  // Code *generation* is a strong signal on its own: without it, a request
  // like 「CSVを読み込んで平均を計算するPythonコードを作成してください」 is
  // captured by the file-writer's generic "…を作成" pattern and never reaches
  // the coding backend. コードレビュー / コードネーム are not generation.
  add(
    'code_interpreter',
    4,
    'code-generation',
    /(?:(?:コード(?!レビュー|ネーム)|スクリプト|プログラム|関数).{0,30}(?:作成|作って|作り|書いて|書く|生成|実装|開発))|(?:(?:作成|作って|書いて|生成|実装).{0,30}(?:コード(?!レビュー|ネーム)|スクリプト|プログラム))|(?:\b(?:write|create|generate|implement)\b.{0,32}\b(?:code|script|function|program)\b)/,
  );
  // Reading a file named explicitly in the goal (「notes.txtの内容を確認して」)
  // is a file-reader request even when the words ファイル/ソース never appear.
  add(
    'file_reader',
    5,
    'read-named-file',
    /[a-z0-9_@-]+\.[a-z0-9_-]{1,12}.{0,24}(?:確認|読|見せ|開|内容)/,
  );


  // Intent-class layer (lane4 breadth, 2026-12-17). Production
  // measurement of 24 unseen everyday requests showed half of them
  // dying at plan time with AGENT_TOOL_SELECTION_AMBIGUOUS: the
  // vocabulary above is noun-centred （調べ/企画書/画像…) and misses
  // the verb side （描いて・説明して・集計して・知らせて) and daily
  // nouns （献立・アジェンダ・水彩画…). Each class scores 3 (strong)
  // so it can join a multi-step plan, and none of them is a bare
  // keyword grab: every pattern names an intent, not a topic.
  // Drawing verbs / media: 「水彩画を描いて」 is image generation
  // even when 画像/イラスト never appears.
  add(
    'image_prompt_compiler',
    3,
    'drawing-request',
    /描いて|描く|絵を描|水彩|油絵|スケッチ|イラスト化|\b(draw|paint|sketch)\b/,
  );
  // Explanation intent: 「理由を説明して」「使い方」 wants a grounded
  // answer, routed to research like the fact-question fallback but
  // strong enough to stand as its own step.
  add(
    'web_search_grounding',
    3,
    'explanation-request',
    /説明して|説明してください|なぜ|どうして|理由を|仕組み|使い方|とは何|について解説|\b(explain|why|how does|how do)\b/,
  );
  // Current-information intent: weather / FX / local reputation are
  // research even without the 調べ verb.
  add(
    'web_search_grounding',
    3,
    'current-info',
    /天気|予報|為替|ドル円|何円|円相場|株価|評判|近くの.{0,12}(?:店|屋|レストラン|カフェ)|\b(weather|forecast|exchange rate)\b/,
  );
  // Comparison-research intent: comparing quotes/prices/availability
  // needs external facts first （見積もり3社を比較）.
  add(
    'web_search_grounding',
    3,
    'comparison-research',
    /(?:見積もり|見積り|料金|価格|空室|プラン).{0,24}(?:比較(?!計算)|調べて|比べ)|(?:比較(?!計算)|比べ).{0,24}(?:見積もり|見積り|料金|価格|空室)/,
  );
  // Aggregation / analysis intent: 集計・分析・前年比・内訳 is data
  // work for the code interpreter, not document generation. The
  // analysis-priority rule in planAgentToolsV3 additionally stops
  // the file writer from capturing 「CSV…作って」 phrasings.
  add(
    'code_interpreter',
    3,
    'data-analysis',
    /集計|分析|前年比|前年同月比|前年同期比|推移|内訳|カテゴリ別|\b(analy[sz]e|aggregate|breakdown)\b/,
  );
  // Calculation intent: 「10年で総支払額を比較計算」 is arithmetic
  // over stated assumptions, not research.
  add(
    'code_interpreter',
    3,
    'calculation-request',
    /計算して|計算する|比較計算|総支払額|合計額|いくらになる|\b(calculate|compute)\b/,
  );
  // Daily deliverable nouns: 献立・買い物リスト・アジェンダ・
  // テンプレート・段取り・文面 are documents to compose.
  add(
    'document_generator',
    3,
    'daily-deliverable',
    /献立|買い物リスト|アジェンダ|テンプレート|段取り|文面|議事録|予算案|企画案|\d+案(?:と|を|、)|メール(?:を|の)?(?:作って|作成|書いて)|\b(agenda|template|itinerary|meal plan|shopping list)\b/,
  );
  // Findings intent: 「不足を指摘」 after reading something wants a
  // composed findings document, not just the read step.
  add(
    'document_generator',
    3,
    'findings-document',
    /(?:不足|問題点|改善点|課題).{0,16}(?:指摘|まとめ|報告|洗い出)/,
  );
  // Automation intent: recurring notification/scheduling requests
  // must not die as ambiguous. They route to a document step whose
  // reason code marks the capability answer: what is and is not
  // possible, and the alternative, stated honestly instead of a
  // 422 (lane4 spec item 5). Execution quality of that answer is
  // UNVERIFIED until measured on Preview.
  add(
    'document_generator',
    3,
    'automation-capability',
    /毎朝|毎晩|毎日.{0,16}(?:知らせ|通知|送って|まとめ)|定期(?:的)?に.{0,16}(?:知らせ|通知|実行)|リマインド|通知して|知らせてほしい|自動で.{0,16}(?:知らせ|通知|実行)|\b(remind me|every morning|every day at|schedule a)\b/,
  );
  // Photo identification (see direction separation above): analyze
  // the attached photo first, then ground the identification with
  // research. When an attachment set is bound, the augmentation
  // layer re-issues its own bound analyzer steps and drops this
  // planner-issued one (agentAttachmentPlanning).
  if (photoIdentification && !photoGeneration) {
    rows.push({ toolName: 'attachment_analyzer', score: 3, reasonCode: 'photo-identification' });
    rows.push({ toolName: 'web_search_grounding', score: 3, reasonCode: 'photo-identification-research' });
  }
  // Reading a named document file (README and friends) without an
  // extension in the goal.
  add(
    'file_reader',
    5,
    'read-named-document',
    /\b(readme|changelog|license)\b.{0,24}(?:読|確認|見|内容|指摘)|(?:読|確認).{0,24}\b(readme|changelog|license)\b/i,
  );

  const bestByTool = new Map<ToolName, ScoredTool>();
  for (const row of rows) {
    const current = bestByTool.get(row.toolName);
    if (!current || row.score > current.score) bestByTool.set(row.toolName, row);
  }
  return [...bestByTool.values()];
}

export function selectAgentToolV3(goal: string): AgentToolPlanDecisionV3 {
  const scored = scoreGoal(goal);
  const strong = scored.filter(row => row.score >= 3);

  if (strong.length > 1) return { ok: false, code: 'AGENT_MULTI_TOOL_PLAN_REQUIRED' };
  if (strong.length === 1) return { ok: true, toolName: strong[0].toolName, reasonCode: strong[0].reasonCode };

  const fallback = scored.sort((a, b) => b.score - a.score)[0];
  if (fallback) return { ok: true, toolName: fallback.toolName, reasonCode: fallback.reasonCode };

  // Zero-score fallback abolition (lane4 breadth, 2026-12-17): a
  // harmless request that matches no intent class is no longer a
  // false abstention. It routes to the general answer step
  // (document_generator, reasonCode 'general-request', score 1
  // equivalent). Only an empty goal stays ambiguous.
  if (!goal.trim()) return { ok: false, code: 'AGENT_TOOL_SELECTION_AMBIGUOUS' };
  return { ok: true, toolName: 'document_generator', reasonCode: 'general-request' };
}

export type AgentToolStepV3 = { toolName: ToolName; reasonCode: string };

export type AgentMultiToolPlanV3 =
  | { ok: true; steps: AgentToolStepV3[] }
  | { ok: false; code: 'AGENT_TOOL_SELECTION_AMBIGUOUS'; candidates: ToolName[] };

/**
 * Raised 4 → 6 with the file-input foundation (design §3.6, J7): the
 * smallest attachment plan — reader + analyzer + one generative step —
 * plus the steps a goal legitimately combines no longer fits in four.
 * The record-side ceiling (20) and the 32KiB plan cap are unchanged,
 * and both the planner and the executor move together so a plan the
 * planner emits is always executable. Exported so the attachment
 * augmentation can derive its own step ceiling from this base
 * (resolveAgentAttachmentMaxPlanSteps in agentAttachmentPlanning.ts).
 */
export const MAX_PLAN_STEPS = 6;

// Sequential execution order: gather context first, produce artifacts next,
// persist to files after generation, and verify last. This mirrors the
// dependency direction of the agent task graph (each step may consume the
// previous step's artifact). The attachment steps lead the order: the
// reader profiles the user's data before anything else runs, and the
// analyzer's grounded output is what the generative steps consume.
const CANONICAL_STEP_ORDER: readonly ToolName[] = [
  'attachment_reader',
  'attachment_analyzer',
  'repository_explorer',
  'file_reader',
  'web_search_grounding',
  'code_interpreter',
  'document_generator',
  'image_prompt_compiler',
  'file_writer',
  'verification_runner',
];

const DOCUMENT_INTENT_PATTERN = /ドキュメント|文書|レポート|報告書|提案書|企画書|議事録|メモ|資料|\b(document|report|proposal|memo|brief)\b/i;

/**
 * Organize / synthesize intent (external audit 2026-12-07, agent item):
 * a goal that asks to have material organized — 要点を整理, まとめて,
 * 結論を出して — wants a composed deliverable, not the raw material.
 * Until now this intent matched no tool: 「調べて要点を整理して」 planned
 * a single research step and the run's deliverable was the raw sources
 * JSON (search excerpts with no summary and no conclusion). When a
 * research step is planned and this intent is present, the planner
 * appends a document step in research-synthesis mode so the run ends
 * with a composed, source-cited summary built from the research
 * artifact (see the document tool's synthesis branch).
 */
const ORGANIZE_INTENT_PATTERN = /整理|まとめ|要点|結論|要約|比較|解説|ポイント|\b(summarize|summary|organize|conclusions?|key\s+points?)\b/i;
const EXPLICIT_FILE_INTENT_PATTERN = /ファイル|CSV|売上|一覧表|\b(csv|file)\b/i;

/**
 * Plans one or more tools for a goal. Unlike the legacy single-tool selector,
 * a goal that genuinely needs several tools yields an ordered step list
 * instead of AGENT_MULTI_TOOL_PLAN_REQUIRED. Known intent overlaps are
 * resolved deterministically: a "document" request that also matches the
 * file-writer creation pattern (e.g. 「ドキュメントを作成」) is a single
 * document-generation intent, not two steps, unless the goal also names an
 * explicit file/table artifact or an explicit path.
 */
export function planAgentToolsV3(goal: string): AgentMultiToolPlanV3 {
  const scored = scoreGoal(goal);
  let strong = scored.filter(row => row.score >= 3);

  const hasDocument = strong.some(row => row.toolName === 'document_generator');
  const hasWriter = strong.some(row => row.toolName === 'file_writer');
  if (hasDocument && hasWriter) {
    const normalized = goal.normalize('NFKC');
    const hasExplicitPath = /`[^`\r\n]{1,240}`/.test(normalized)
      || /(?:^|\s)((?:\.{0,2}\/)?[A-Za-z0-9_@./-]+\.[A-Za-z0-9_-]{1,12})(?![A-Za-z0-9_.-])/.test(normalized);
    if (!hasExplicitPath && DOCUMENT_INTENT_PATTERN.test(normalized) && !EXPLICIT_FILE_INTENT_PATTERN.test(normalized)) {
      strong = strong.filter(row => row.toolName !== 'file_writer');
    }
  }

  // A code-generation step owns its file output inside the coding workspace:
  // the V3 file writer cannot consume a dispatched coding job's result, so a
  // writer step chained after code generation could only persist goal prose.
  // When both are strong (e.g. 「Pythonコードを作成してください」 also matches
  // the writer's generic creation pattern), the writer step is dropped.
  const hasCodeGeneration = strong.some(row => row.toolName === 'code_interpreter');
  if (hasCodeGeneration && hasWriter) {
    strong = strong.filter(row => row.toolName !== 'file_writer');
  }

  // Analysis priority (lane4 breadth, 2026-12-17): when the goal
  // asks to analyze/aggregate, the file writer must not capture it
  // via 「CSV/表…作って」 — the plan is analysis first, then the
  // report document when a deliverable is named.
  const hasAnalysis = strong.some(row => row.toolName === 'code_interpreter' && row.reasonCode === 'data-analysis');
  if (hasAnalysis) {
    strong = strong.filter(row => row.toolName !== 'file_writer');
    const wantsReport = /レポート|報告書|グラフ|資料|表[にを]|一覧|まとめ/.test(goal.normalize('NFKC'));
    if (wantsReport && !strong.some(row => row.toolName === 'document_generator')) {
      strong = [...strong, { toolName: 'document_generator', score: 3, reasonCode: 'analysis-report' }];
    }
  }

  if (strong.length >= 1) {
    const ordered = [...strong].sort(
      (a, b) => CANONICAL_STEP_ORDER.indexOf(a.toolName) - CANONICAL_STEP_ORDER.indexOf(b.toolName),
    );
    const steps = ordered.slice(0, MAX_PLAN_STEPS).map(row => ({ toolName: row.toolName, reasonCode: row.reasonCode }));
    // Research + organize intent: append the synthesis document step
    // (audit fix above). Canonical order already places the document
    // step after the research step; the appended step is last either
    // way, and the step ceiling is respected.
    const hasResearch = steps.some(row => row.toolName === 'web_search_grounding');
    const hasDocumentStep = steps.some(row => row.toolName === 'document_generator');
    if (hasResearch && !hasDocumentStep && steps.length < MAX_PLAN_STEPS && ORGANIZE_INTENT_PATTERN.test(goal.normalize('NFKC'))) {
      steps.push({ toolName: 'document_generator', reasonCode: 'research-synthesis' });
    }
    return { ok: true, steps };
  }

  const fallback = [...scored].sort((a, b) => b.score - a.score)[0];
  if (fallback) return { ok: true, steps: [{ toolName: fallback.toolName, reasonCode: fallback.reasonCode }] };

  // Zero-score fallback abolition (see selectAgentToolV3): only an
  // empty goal is ambiguous; anything else gets the general step.
  if (!goal.trim()) {
    return {
      ok: false,
      code: 'AGENT_TOOL_SELECTION_AMBIGUOUS',
      candidates: [...CANONICAL_STEP_ORDER],
    };
  }
  return { ok: true, steps: [{ toolName: 'document_generator', reasonCode: 'general-request' }] };
}

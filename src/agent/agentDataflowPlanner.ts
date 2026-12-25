// 層B データフロー型プランナ（脳みそ強化 S2、並行実装・シャドウ比較専用）
// 正本: BRAIN_STRENGTHEN_DESIGN_2026-12-25.md 3章層B・4章S2
// 本番経路は現行 planAgentToolsV3 のまま。このモジュールは未配線で、
// 節ごとの（入力, 操作型, 出力型）ノード列＋型付きポート＋全面
// 閉包検査で計画を組み、現行計画とシャドウ比較するためのもの。
// 入力が埋まらなければ部分計画を出さず曖昧として返す。
// 決定的・I/Oなし・モデル呼び出しなし・費用$0。

import { parseIntentFrame } from '../brain/originIntentFrame.js';
import { planAgentToolsV3 } from './agentToolPlannerV3.js';
import type { ToolName } from './toolRegistry.js';

export type PortType =
  | 'request-text' | 'file-content' | 'attachment-content'
  | 'research-result' | 'document' | 'table' | 'image'
  | 'code' | 'saved-file' | 'verification-result';

export type OperationType =
  | 'read-file' | 'read-attachment' | 'research'
  | 'semantic-transform' | 'mechanical-transform'
  | 'generate-document' | 'generate-image' | 'generate-code'
  | 'calculate' | 'save-file' | 'verify';

export interface DataflowNode {
  id: string;
  operation: OperationType;
  toolName: ToolName;
  inputs: Array<{ port: PortType; from: 'request' | 'material' | string }>;
  output: PortType;
  reasonCode: string;
}

export type DataflowPlan =
  | {
      ok: true;
      nodes: DataflowNode[];
      steps: Array<{ toolName: ToolName; reasonCode: string }>;
      /** 手段候補の決定的スコアと選定理由（最大3件）。 */
      candidates: Array<{
        label: string; score: number; reason: string;
        /** 能力・費用・時間を考慮した手段選択（外部助言 2026-12-25 採用）。 */
        costJpy: 0; estimatedSteps: number; timeClass: 'deterministic' | 'generation';
      }>;
      shadowOnly: true;
      defaultOff: true;
      costJpy: 0;
    }
  | {
      ok: false;
      code: 'DATAFLOW_AMBIGUOUS' | 'DATAFLOW_CLOSURE_FAILED';
      missing: string[];
      shadowOnly: true;
      defaultOff: true;
      costJpy: 0;
    };

const OPERATION_TOOL: Record<OperationType, ToolName> = {
  'read-file': 'file_reader',
  'read-attachment': 'attachment_reader',
  research: 'web_search_grounding',
  'semantic-transform': 'document_generator',
  'mechanical-transform': 'code_interpreter',
  'generate-document': 'document_generator',
  'generate-image': 'image_prompt_compiler',
  'generate-code': 'code_interpreter',
  calculate: 'code_interpreter',
  'save-file': 'file_writer',
  verify: 'verification_runner',
};

const VAGUE_ONLY = /^(?:何か|いい感じに?|適当に?|うまいこと|よしなに|なんとか)(?:して|やって|お願い)?[。．\s]*$/;

function node(
  id: string,
  operation: OperationType,
  inputs: DataflowNode['inputs'],
  output: PortType,
  reasonCode: string,
): DataflowNode {
  return { id, operation, toolName: OPERATION_TOOL[operation], inputs, output, reasonCode };
}

/**
 * 全面閉包検査: 全ノードの入力が依頼文・材料・前段出力で
 * 埋まっていること。埋まらない入力があれば不足として返す。
 */
export function checkDataflowClosure(
  nodes: DataflowNode[],
  available: PortType[],
): { closed: boolean; missing: string[] } {
  const produced = new Map<string, PortType>();
  const missing: string[] = [];
  for (const n of nodes) {
    for (const input of n.inputs) {
      if (input.from === 'request' || input.from === 'material') {
        if (!available.includes(input.port)) missing.push(`${n.id}:${input.port}`);
      } else if (produced.get(input.from) !== input.port) {
        missing.push(`${n.id}:${input.port}<- ${input.from}`);
      }
    }
    produced.set(n.id, n.output);
  }
  return { closed: missing.length === 0, missing };
}

/**
 * グラフ全体の構造検査（外部助言 2026-12-25 採用）:
 * 未束縛入力に加え、循環・単一生産者違反・宙吊り出力を検出する。
 * 終端（saved-file / verification-result / 最終ノード）は宙吊り扱いしない。
 */
export function validateDataflowGraph(
  nodes: DataflowNode[],
  available: PortType[],
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) issues.push(`duplicate-producer:${n.id}`);
    ids.add(n.id);
  }
  const closure = checkDataflowClosure(nodes, available);
  issues.push(...closure.missing.map((m) => `unbound:${m}`));
  // 循環検出（入力の from が後段ノードを指す場合を含む）
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  nodes.forEach((n, i) => {
    for (const input of n.inputs) {
      const fromIndex = index.get(input.from);
      if (fromIndex !== undefined && fromIndex >= i) issues.push(`cycle:${n.id}<-${input.from}`);
    }
  });
  const consumed = new Set(nodes.flatMap((n) => n.inputs.map((i) => i.from)));
  nodes.forEach((n, i) => {
    const terminal = n.output === 'saved-file' || n.output === 'verification-result'
      || i === nodes.length - 1;
    if (!terminal && !consumed.has(n.id)) issues.push(`dangling:${n.id}`);
  });
  return { valid: issues.length === 0, issues };
}

const PORT_PRODUCER: Partial<Record<PortType, { operation: OperationType; from: 'request' | 'material' }>> = {
  'research-result': { operation: 'research', from: 'request' },
  document: { operation: 'generate-document', from: 'request' },
  code: { operation: 'generate-code', from: 'request' },
  image: { operation: 'generate-image', from: 'request' },
  table: { operation: 'generate-document', from: 'request' },
};

/**
 * 有界自己修正（外部助言 2026-12-25 採用、シャドウ）:
 * 失敗箇所（未束縛ポート）を特定し、最小のグラフ編集
 * （生産者ノード1件の挿入）を提案して閉包を再検査する。
 * 上限3巡で解けなければエスカレーションとして返す。
 */
export function repairDataflowGraph(
  nodes: DataflowNode[],
  available: PortType[],
  maxRounds = 3,
): { repaired: boolean; nodes: DataflowNode[]; rounds: number; escalate: boolean; issues: string[] } {
  let current = [...nodes];
  for (let round = 1; round <= maxRounds; round += 1) {
    const check = validateDataflowGraph(current, available);
    if (check.valid) return { repaired: true, nodes: current, rounds: round - 1, escalate: false, issues: [] };
    const unbound = check.issues.find((i) => i.startsWith('unbound:'));
    const port = unbound?.split(':')[2]?.split('<-')[0]?.trim() as PortType | undefined;
    const producer = port ? PORT_PRODUCER[port] : undefined;
    if (!port || !producer) {
      return { repaired: false, nodes: current, rounds: round, escalate: true, issues: check.issues };
    }
    const insertId = `repair${round}`;
    const insertAt = current.findIndex((n) => n.inputs.some((i) => i.port === port
      && i.from !== 'request' && i.from !== 'material'));
    const producerNode = node(insertId, producer.operation,
      [{ port: 'request-text', from: 'request' }], port, 'minimal-graph-edit');
    if (insertAt >= 0) {
      current = current.map((n, i) => (i === insertAt
        ? { ...n, inputs: n.inputs.map((inp) => (inp.port === port ? { port, from: insertId } : inp)) }
        : n));
      current.splice(insertAt, 0, producerNode);
    } else {
      current = [producerNode, ...current];
    }
  }
  const finalCheck = validateDataflowGraph(current, available);
  return {
    repaired: finalCheck.valid, nodes: current, rounds: maxRounds,
    escalate: !finalCheck.valid, issues: finalCheck.issues,
  };
}

export function planDataflow(
  goal: string,
  options: { hasAttachment?: boolean } = {},
): DataflowPlan {
  const value = String(goal ?? '').normalize('NFKC').trim();
  const fail = (code: 'DATAFLOW_AMBIGUOUS' | 'DATAFLOW_CLOSURE_FAILED', missing: string[]): DataflowPlan => ({
    ok: false, code, missing, shadowOnly: true, defaultOff: true, costJpy: 0,
  });
  if (!value || VAGUE_ONLY.test(value)) return fail('DATAFLOW_AMBIGUOUS', ['concrete-deliverable']);

  const frame = parseIntentFrame(value, { hasAttachment: options.hasAttachment });
  if (frame.branching === 'high') return fail('DATAFLOW_AMBIGUOUS', frame.missing);

  const excluded = (word: string) => frame.constraints.exclusions.some((e) => e.includes(word));
  const nodes: DataflowNode[] = [];
  const available: PortType[] = ['request-text'];
  let lastId: string | null = null;
  let lastPort: PortType = 'request-text';
  const push = (n: DataflowNode) => { nodes.push(n); lastId = n.id; lastPort = n.output; };

  const hasNamedFile = frame.materials.some((m) => m.kind === 'named-file');
  const wantsRead = hasNamedFile && /(読|開|確認|内容|中身|見て|チェック)/.test(value);
  const wantsResearch = !excluded('検索') && !excluded('調べ')
    && /(調べ|検索|最新|ニュース|出典|競合)/.test(value);
  const wantsSave = frame.deliverable.saveDestination !== null
    || /(保存|出力|エクスポート|書き出し)/.test(value);
  const wantsVerify = /(テスト|型チェック|ビルド|検証)(?:を|も|は)?(?:実行|走らせ|回して|かけて|通るか|して)/.test(value);
  const semantic = /(要約|翻訳|校正|添削|抽出|整理|まとめて|書き直し)/.test(value);
  const mechanical = /(変換|形式を変え|csvに|jsonに|集計|計算)/i.test(value);

  if (options.hasAttachment) {
    available.push('attachment-content');
    push(node('n1', 'read-attachment', [{ port: 'attachment-content', from: 'material' }], 'document', 'attachment-material'));
  } else if (wantsRead) {
    available.push('file-content');
    push(node('n1', 'read-file', [{ port: 'file-content', from: 'material' }], 'document', 'named-file-material'));
  }
  if (wantsResearch) {
    push(node(`n${nodes.length + 1}`, 'research',
      [{ port: 'request-text', from: 'request' }], 'research-result', 'explicit-research'));
  }

  const type = frame.deliverable.type;
  const genId = `n${nodes.length + 1}`;
  const genInput = lastId
    ? [{ port: lastPort, from: lastId }]
    : [{ port: 'request-text' as PortType, from: 'request' as const }];

  if (type === 'image' && !excluded('画像')) {
    push(node(genId, 'generate-image', genInput, 'image', 'deliverable-image'));
  } else if (type === 'code') {
    push(node(genId, mechanical && lastId ? 'mechanical-transform' : 'generate-code',
      genInput, 'code', 'deliverable-code'));
  } else if (type === 'table') {
    // 表形式の文書手順が決定的計算を含む（現行プランナと同じ統合）。
    push(node(genId, 'generate-document', genInput, 'table', 'deliverable-table'));
  } else if (type === 'document' || semantic || wantsResearch) {
    push(node(genId, semantic && lastId ? 'semantic-transform' : 'generate-document',
      genInput, 'document', semantic ? 'semantic-transform' : 'deliverable-document'));
  } else if (type === 'file' && !wantsSave) {
    return fail('DATAFLOW_CLOSURE_FAILED', ['file-operation']);
  } else if (type === 'answer' && !wantsSave && !wantsVerify) {
    // 回答型は生成手順を持たない。研究手順があればそれで閉じる。
    if (!nodes.length) return fail('DATAFLOW_AMBIGUOUS', ['deliverable-type']);
  } else if (type === 'unknown' && !wantsSave) {
    return fail('DATAFLOW_AMBIGUOUS', ['deliverable-type']);
  }

  if (wantsSave && !excluded('保存')) {
    if (!lastId) {
      // 材料も生成もない保存だけは部分計画にしない（閉包失敗）。
      if (!hasNamedFile && !options.hasAttachment) {
        return fail('DATAFLOW_CLOSURE_FAILED', ['save-material']);
      }
      available.push('file-content');
      push(node(`n${nodes.length + 1}`, 'read-file',
        [{ port: 'file-content', from: 'material' }], 'document', 'save-source'));
    }
    push(node(`n${nodes.length + 1}`, 'save-file',
      [{ port: lastPort, from: lastId as string }], 'saved-file', 'explicit-save'));
  }
  if (wantsVerify) {
    push(node(`n${nodes.length + 1}`, 'verify',
      [{ port: lastPort, from: lastId as string }], 'verification-result', 'explicit-verify'));
  }
  if (!nodes.length) return fail('DATAFLOW_AMBIGUOUS', ['deliverable-type']);

  const graphCheck = validateDataflowGraph(nodes, available);
  if (!graphCheck.valid) return fail('DATAFLOW_CLOSURE_FAILED', graphCheck.issues);

  // 手段候補の決定的スコア: 材料充足・手順数・不可逆性で評価し、
  // 選定理由を記録する（層B）。候補は最大3件。
  const generationSteps = nodes.filter((n) => n.operation.startsWith('generate-')
    || n.operation === 'semantic-transform').length;
  const candidates = [
    {
      label: 'dataflow-plan',
      score: 100 - nodes.length * 5 - generationSteps * 3
        - (frame.constraints.irreversible ? 20 : 0),
      reason: 'closure-satisfied',
      costJpy: 0 as const,
      estimatedSteps: nodes.length,
      timeClass: generationSteps > 0 ? 'generation' as const : 'deterministic' as const,
    },
    {
      label: 'single-step',
      score: nodes.length === 1 ? 90 : 40,
      reason: nodes.length === 1 ? 'already-single' : 'would-drop-steps',
      costJpy: 0 as const,
      estimatedSteps: 1,
      timeClass: 'deterministic' as const,
    },
  ].sort((a, b) => b.score - a.score);

  return {
    ok: true,
    nodes,
    steps: nodes.map((n) => ({ toolName: n.toolName, reasonCode: n.reasonCode })),
    candidates,
    shadowOnly: true,
    defaultOff: true,
    costJpy: 0,
  };
}

/**
 * S0測定器: 現行プランナとのシャドウ比較（件数のみ）。
 * 封印本文は扱わず、呼び出し側が渡した課題列の集計だけを返す。
 */
export function compareDataflowShadow(goals: string[]): {
  total: number;
  agreement: number;
  dataflowOnly: number;
  currentOnly: number;
  bothAmbiguous: number;
  disagreement: number;
} {
  let agreement = 0;
  let dataflowOnly = 0;
  let currentOnly = 0;
  let bothAmbiguous = 0;
  let disagreement = 0;
  for (const goal of goals) {
    const next = planDataflow(goal);
    const current = planAgentToolsV3(goal);
    if (next.ok && current.ok) {
      const a = next.steps.map((s) => s.toolName).join('>');
      const b = current.steps.map((s) => s.toolName).join('>');
      if (a === b) agreement += 1; else disagreement += 1;
    } else if (next.ok) dataflowOnly += 1;
    else if (current.ok) currentOnly += 1;
    else bothAmbiguous += 1;
  }
  return { total: goals.length, agreement, dataflowOnly, currentOnly, bothAmbiguous, disagreement };
}

// ---------------------------------------------------------------------------
// 入口の構造修正（外部助言 Claude 2026-12-25、封印測定17/41・33/72を受けて）
// データフロー型は単独入口にしない。現行プランナの計画Pを型検査し、
// 矛盾がある場合だけ修復する検査・修復器に降格する。
// 原則: 「不明では落とさず、矛盾でだけ動く」。
// 各ポート判定は 充足(satisfied) / 不明(unknown) / 矛盾(conflict) の三値。
// 判定順序: 禁止ガード → 現行プランナで計画P → 型検査 →
//   矛盾なしならP採用（不明無視） → 余分除去 → 置換修復 → 欠落補完 →
//   直せない矛盾は計画なし → Pが空ならデータフロー型が全充足かつ
//   候補唯一のときだけ採用。
// 修復は最大2操作。同じ状態に戻ったら打ち切る。
// 曖昧境界: 実行依頼・対象特定・妥当な解釈がすべて同じツール列、の3条件。
// 本番経路は現行のまま未配線・既定OFF。決定的・I/Oなし・費用$0。
// ---------------------------------------------------------------------------

export type PortVerdict = 'satisfied' | 'unknown' | 'conflict';

export type RejectReasonCode =
  | 'SPLIT' | 'NO_OP' | 'NO_INPUT' | 'NO_OUTPUT'
  | 'TYPE_CONFLICT' | 'UNLINKED_REF' | 'REPAIR_LIMIT';

export interface RepairOperation {
  kind: 'remove-extra' | 'replace' | 'complete-missing';
  toolName: ToolName;
  replacedWith?: ToolName;
  reason: RejectReasonCode;
}

export interface CheckedStepVerdict {
  toolName: ToolName;
  input: PortVerdict;
  output: PortVerdict;
  rejectReasons: RejectReasonCode[];
}

export type CheckedDataflowPlan =
  | {
      ok: true;
      steps: Array<{ toolName: ToolName; reasonCode: string }>;
      source: 'current' | 'current-repaired' | 'dataflow-fallback';
      repairs: RepairOperation[];
      verdicts: CheckedStepVerdict[];
      shadowOnly: true;
      defaultOff: true;
      costJpy: 0;
    }
  | {
      ok: false;
      code: 'CHECKED_PLAN_AMBIGUOUS';
      rejectReasons: RejectReasonCode[];
      repairs: RepairOperation[];
      verdicts: CheckedStepVerdict[];
      shadowOnly: true;
      defaultOff: true;
      costJpy: 0;
    };

interface ToolSignature {
  /** 受け付ける入力ポート。'any' は依頼文だけで充足する。 */
  inputs: PortType[] | 'any';
  output: PortType;
  /** 本文に直接の根拠語句があるか（余分除去・置換・補完の条件）。 */
  direct: RegExp;
  /** 禁止ガード: 除外語にこれらが含まれればその手順は禁止。 */
  excludedWords: string[];
}

const TOOL_SIGNATURE: Record<ToolName, ToolSignature> = {
  attachment_reader: {
    inputs: ['attachment-content'], output: 'document',
    direct: /添付/, excludedWords: ['添付'],
  },
  attachment_analyzer: {
    inputs: ['document'], output: 'document',
    direct: /添付/, excludedWords: ['添付'],
  },
  attachment_reconciler: {
    inputs: ['document'], output: 'document',
    direct: /添付/, excludedWords: ['添付'],
  },
  repository_explorer: {
    inputs: 'any', output: 'document',
    direct: /リポジトリ|コードベース|フォルダ構成|ファイル一覧|ディレクトリ構成/,
    excludedWords: ['リポジトリ'],
  },
  file_reader: {
    inputs: ['file-content'], output: 'document',
    direct: /ファイル|添付|読んで|読み|開いて|内容|中身/,
    excludedWords: ['ファイル読み', '読み取り'],
  },
  web_search_grounding: {
    inputs: 'any', output: 'research-result',
    direct: /調べ|検索|最新|ニュース|出典|調査|リサーチ|競合|ウェブ/,
    excludedWords: ['検索', '調べ', '調査', 'リサーチ', 'ウェブ'],
  },
  code_interpreter: {
    inputs: 'any', output: 'code',
    direct: /コード|スクリプト|プログラム|関数|計算|集計|検算|換算|変換|実装|デバッグ/,
    excludedWords: ['コード', '計算'],
  },
  document_generator: {
    inputs: 'any', output: 'document',
    direct: /作って|作成|書いて|まとめて|要約|翻訳|校正|整理|説明|解説|提案|考えて|用意|文書|文章|文案|レポート|提案書|議事録|資料|メモ/,
    excludedWords: ['文書', '文章', '資料'],
  },
  image_prompt_compiler: {
    inputs: 'any', output: 'image',
    // 主辞が視覚成果物で生成述語を伴う場合だけ直接根拠とする
    // （「ポスターの文案」のポスターは修飾であり根拠にしない）。
    direct: /(?:画像|絵|イラスト|写真|壁紙|似顔絵|挿絵|表紙|アイコン|ロゴ)(?:を|が|の案を).{0,16}(?:作って|作成|生成|描いて|用意|考えて|ほしい|欲しい|デザイン)|描いて|画像生成/,
    excludedWords: ['画像', '絵', 'イラスト'],
  },
  file_writer: {
    inputs: ['document', 'code', 'image', 'table', 'research-result'],
    output: 'saved-file',
    direct: /保存|出力|エクスポート|書き出し|書き込|記録|ファイルに|ファイルへ/,
    excludedWords: ['保存', 'ファイル書き込み'],
  },
  verification_runner: {
    inputs: ['code', 'document'], output: 'verification-result',
    direct: /テスト|型チェック|ビルド|検証/,
    excludedWords: ['テスト', '検証'],
  },
};

/** ポートを供給できるツール（欠落補完・置換候補の探索用）。 */
const PORT_SUPPLIER: Partial<Record<PortType, ToolName[]>> = {
  document: ['document_generator', 'file_reader', 'attachment_reader', 'repository_explorer'],
  code: ['code_interpreter'],
  image: ['image_prompt_compiler'],
  table: ['document_generator'],
  'research-result': ['web_search_grounding'],
  'saved-file': ['file_writer'],
  'verification-result': ['verification_runner'],
};

const DELIVERABLE_PORT: Record<string, PortType | null> = {
  document: 'document', table: 'table', image: 'image', code: 'code',
  file: 'saved-file', answer: null, unknown: null,
};

interface CheckContext {
  value: string;
  frame: ReturnType<typeof parseIntentFrame>;
  hasAttachment: boolean;
  excludedTools: Set<ToolName>;
  /** 材料として利用可能なポート（依頼文・名前付きファイル・添付）。 */
  materialPorts: PortType[];
}

function buildContext(goal: string, hasAttachment: boolean): CheckContext {
  const value = String(goal ?? '').normalize('NFKC').trim();
  const frame = parseIntentFrame(value, { hasAttachment });
  const excludedTools = new Set<ToolName>();
  for (const [toolName, sig] of Object.entries(TOOL_SIGNATURE) as Array<[ToolName, ToolSignature]>) {
    if (frame.constraints.exclusions.some((e) => sig.excludedWords.some(
      (w) => e.includes(w) || w.includes(e),
    ))) excludedTools.add(toolName);
  }
  const materialPorts: PortType[] = ['request-text'];
  if (frame.materials.some((m) => m.kind === 'named-file')) materialPorts.push('file-content');
  if (hasAttachment) materialPorts.push('attachment-content');
  return { value, frame, hasAttachment, excludedTools, materialPorts };
}

/**
 * 計画Pの型検査。各手順の入力・出力ポートを三値で判定する。
 * 不明は落とす理由にしない。矛盾だけが修復・棄却の対象になる。
 */
export function checkPlanTypes(
  steps: ToolName[],
  ctx: CheckContext,
): CheckedStepVerdict[] {
  const available = new Set<PortType>(ctx.materialPorts);
  const deliverablePort = DELIVERABLE_PORT[ctx.frame.deliverable.type];
  return steps.map((toolName, index) => {
    const sig = TOOL_SIGNATURE[toolName];
    const reasons: RejectReasonCode[] = [];
    let input: PortVerdict = 'satisfied';
    let output: PortVerdict = 'satisfied';

    if (ctx.excludedTools.has(toolName)) {
      input = 'conflict';
      reasons.push('NO_OP');
    }
    if (steps.indexOf(toolName) !== index) {
      // 同じツールの重複は解釈の分裂として矛盾扱い（余分除去の対象）。
      output = 'conflict';
      reasons.push('SPLIT');
    }

    if (sig.inputs !== 'any') {
      const satisfied = sig.inputs.some((p) => available.has(p));
      if (!satisfied) {
        const needsMaterial = sig.inputs.some(
          (p) => p === 'file-content' || p === 'attachment-content',
        );
        // 材料ポートが無い手順（材料なしの読み取り）は入力欠落の矛盾。
        // 供給ツールの根拠が本文にある欠落も矛盾（補完の対象）。
        // 根拠が無ければ内容が依頼文に含まれうるため不明に留める。
        const supplierEvidence = sig.inputs.some((p) => (PORT_SUPPLIER[p] ?? [])
          .some((t) => TOOL_SIGNATURE[t].direct.test(ctx.value)
            || (t === 'file_reader' && ctx.materialPorts.includes('file-content'))
            || (t === 'attachment_reader' && ctx.hasAttachment)));
        if (needsMaterial || supplierEvidence) {
          input = 'conflict';
          reasons.push(ctx.value.includes('添付') || /そのファイル|このファイル/.test(ctx.value)
            ? 'UNLINKED_REF' : 'NO_INPUT');
        } else {
          input = 'unknown';
        }
      }
    }

    const consumedLater = steps.slice(index + 1).some((later) => {
      const laterSig = TOOL_SIGNATURE[later];
      return laterSig.inputs !== 'any' && laterSig.inputs.includes(sig.output);
    });
    const isLast = index === steps.length - 1;
    if (!consumedLater && !isLast) {
      output = output === 'conflict' ? 'conflict' : 'unknown';
      if (!sig.direct.test(ctx.value)) reasons.push('NO_OUTPUT');
    }
    if (isLast && deliverablePort && sig.output !== deliverablePort
      && !(deliverablePort === 'table' && sig.output === 'document')
      && sig.output !== 'saved-file' && sig.output !== 'verification-result'
      && !sig.direct.test(ctx.value)) {
      // 最終成果物の型が主辞と食い違い、直接根拠も無い手順は矛盾。
      output = 'conflict';
      reasons.push('TYPE_CONFLICT');
    }

    available.add(sig.output);
    return { toolName, input, output, rejectReasons: reasons };
  });
}

const hasConflict = (verdicts: CheckedStepVerdict[]): boolean => verdicts.some(
  (v) => v.input === 'conflict' || v.output === 'conflict',
);

/** 曖昧境界の3条件: 実行依頼・対象特定・解釈が一意。 */
function ambiguityGate(ctx: CheckContext): { ok: boolean; reasons: RejectReasonCode[] } {
  const reasons: RejectReasonCode[] = [];
  const executable = /(作って|作成|書いて|描いて|まとめて|調べて|検索|保存|出力|読んで|要約|翻訳|校正|計算|集計|変換|用意|考えて|提案|説明|解説|整理|実行|生成|ほしい|欲しい|お願い|ください)/.test(ctx.value);
  if (!executable) reasons.push('NO_OP');
  const targetSpecified = ctx.frame.deliverable.headNoun !== null
    || ctx.frame.materials.length > 0
    || ctx.frame.constraints.targetSpecified;
  if (!targetSpecified) reasons.push('NO_INPUT');
  const unique = ctx.frame.branching === 'low'
    && ctx.frame.deliverable.type !== 'unknown';
  if (!unique) reasons.push('SPLIT');
  return { ok: reasons.length === 0, reasons };
}

/**
 * 検査・修復器としての入口（シャドウ専用）。
 * options.currentSteps は測定・テスト用の注入（省略時は現行プランナ）。
 */
export function planCheckedDataflow(
  goal: string,
  options: { hasAttachment?: boolean; currentSteps?: ToolName[] } = {},
): CheckedDataflowPlan {
  const ctx = buildContext(goal, options.hasAttachment ?? false);
  const ambiguous = (
    rejectReasons: RejectReasonCode[],
    repairs: RepairOperation[],
    verdicts: CheckedStepVerdict[],
  ): CheckedDataflowPlan => ({
    ok: false, code: 'CHECKED_PLAN_AMBIGUOUS', rejectReasons, repairs,
    verdicts, shadowOnly: true, defaultOff: true, costJpy: 0,
  });

  if (!ctx.value || VAGUE_ONLY.test(ctx.value)) {
    return ambiguous(['NO_OP', 'SPLIT'], [], []);
  }

  // 1) 禁止ガードは型検査の矛盾として扱い、2) 現行プランナで計画P。
  const current = options.currentSteps
    ? { ok: options.currentSteps.length > 0, steps: options.currentSteps.map(
        (toolName) => ({ toolName, reasonCode: 'injected-current-plan' })) }
    : planAgentToolsV3(ctx.value);
  let steps: ToolName[] = current.ok ? current.steps.map((s) => s.toolName) : [];
  const reasonByTool = new Map<ToolName, string>(
    current.ok ? current.steps.map((s) => [s.toolName, s.reasonCode]) : [],
  );

  // 3) Pが空ならフォールバック: データフロー型が全充足かつ候補唯一、
  //    かつ曖昧境界3条件を満たすときだけ採用する。
  if (!steps.length) {
    const gate = ambiguityGate(ctx);
    const fallback = planDataflow(ctx.value, { hasAttachment: ctx.hasAttachment });
    if (gate.ok && fallback.ok
      && fallback.candidates.length > 1
      && fallback.candidates[0].score > fallback.candidates[1].score
      && fallback.candidates[0].label === 'dataflow-plan') {
      const fbSteps = fallback.steps.map((s) => s.toolName);
      return {
        ok: true,
        steps: fallback.steps,
        source: 'dataflow-fallback',
        repairs: [],
        verdicts: checkPlanTypes(fbSteps, ctx),
        shadowOnly: true, defaultOff: true, costJpy: 0,
      };
    }
    const reasons = new Set<RejectReasonCode>(gate.reasons);
    if (fallback.ok === false) {
      for (const missing of fallback.missing) {
        reasons.add(missing.includes('material') || missing.includes('save')
          ? 'NO_INPUT' : missing.includes('deliverable') ? 'NO_OUTPUT' : 'TYPE_CONFLICT');
      }
    }
    if (!reasons.size) reasons.add('SPLIT');
    return ambiguous([...reasons], [], []);
  }

  // 4) 型検査。矛盾なしならP採用（不明無視）。
  let verdicts = checkPlanTypes(steps, ctx);
  if (!hasConflict(verdicts)) {
    return {
      ok: true,
      steps: steps.map((toolName) => ({
        toolName, reasonCode: reasonByTool.get(toolName) ?? 'current-plan',
      })),
      source: 'current', repairs: [], verdicts,
      shadowOnly: true, defaultOff: true, costJpy: 0,
    };
  }

  // 5) 修復: 余分除去 → 置換 → 欠落補完。最大2操作、状態再訪で打ち切り。
  const repairs: RepairOperation[] = [];
  const visited = new Set<string>([steps.join('>')]);
  while (hasConflict(verdicts)) {
    if (repairs.length >= 2) {
      return ambiguous(
        [...new Set<RejectReasonCode>([
          ...verdicts.flatMap((v) => v.rejectReasons), 'REPAIR_LIMIT',
        ])],
        repairs, verdicts,
      );
    }
    const conflictIndex = verdicts.findIndex(
      (v) => v.input === 'conflict' || v.output === 'conflict',
    );
    const target = steps[conflictIndex];
    const targetSig = TOOL_SIGNATURE[target];
    const availableBefore = new Set<PortType>(ctx.materialPorts);
    for (const prior of steps.slice(0, conflictIndex)) {
      availableBefore.add(TOOL_SIGNATURE[prior].output);
    }
    const nextStep = steps[conflictIndex + 1];
    const nextInputs = nextStep ? TOOL_SIGNATURE[nextStep].inputs : null;
    let repaired: ToolName[] | null = null;
    let operation: RepairOperation | null = null;

    // 5a) 余分除去: 出力が後段で未使用かつ直接語句なしの場合だけ。
    //     禁止手順・重複手順も直接根拠なしとして除去できる。
    const outputUsed = steps.slice(conflictIndex + 1).some((later) => {
      const laterSig = TOOL_SIGNATURE[later];
      return laterSig.inputs !== 'any' && laterSig.inputs.includes(targetSig.output);
    });
    const removable = !outputUsed
      && (!targetSig.direct.test(ctx.value)
        || ctx.excludedTools.has(target)
        || steps.indexOf(target) !== conflictIndex);
    if (removable && steps.length > 1) {
      repaired = steps.filter((_, i) => i !== conflictIndex);
      operation = {
        kind: 'remove-extra', toolName: target,
        reason: verdicts[conflictIndex].rejectReasons[0] ?? 'NO_OUTPUT',
      };
    }

    // 材料ポート（添付・名前付きファイル）がある場合、候補はその材料を
    // 消費するツールだけに限る。材料を無視する生成手順は代替・供給に
    // ならない（添付要約で document_generator が競合しないため）。
    const materialPort = ctx.hasAttachment ? 'attachment-content'
      : ctx.materialPorts.includes('file-content') ? 'file-content' : null;
    const consumesMaterial = (toolName: ToolName): boolean => {
      if (!materialPort) return true;
      const sig = TOOL_SIGNATURE[toolName];
      return sig.inputs !== 'any' && sig.inputs.includes(materialPort);
    };

    // 5b) 置換: 現段が矛盾し、代替が1つだけ全充足の場合だけ。
    //     入力欠落だけの矛盾で欠落ポートが生産可能な場合は、手順自体は
    //      wanted として欠落補完（5c）を優先し、置換しない。材料ポート
    //     自体が無い手順は実行不能なので置換の対象になる。
    const verdict = verdicts[conflictIndex];
    const missingMaterialInput = targetSig.inputs !== 'any'
      && targetSig.inputs.some((port) => (port === 'file-content'
        || port === 'attachment-content') && !availableBefore.has(port));
    const replaceEligible = verdict.output === 'conflict'
      || ctx.excludedTools.has(target)
      || steps.indexOf(target) !== conflictIndex
      || missingMaterialInput;
    if (!repaired && replaceEligible) {
      const deliverablePort = DELIVERABLE_PORT[ctx.frame.deliverable.type];
      const alternatives = (Object.keys(TOOL_SIGNATURE) as ToolName[]).filter((alt) => {
        if (alt === target || ctx.excludedTools.has(alt)) return false;
        if (!consumesMaterial(alt)) return false;
        const altSig = TOOL_SIGNATURE[alt];
        if (!altSig.direct.test(ctx.value)) return false;
        const inputOk = altSig.inputs === 'any'
          || altSig.inputs.some((p) => availableBefore.has(p));
        if (!inputOk) return false;
        if (nextInputs && nextInputs !== 'any') return nextInputs.includes(altSig.output);
        return deliverablePort === null || altSig.output === deliverablePort
          || (deliverablePort === 'table' && altSig.output === 'document');
      });
      if (alternatives.length === 1) {
        repaired = steps.map((s, i) => (i === conflictIndex ? alternatives[0] : s));
        operation = {
          kind: 'replace', toolName: target, replacedWith: alternatives[0],
          reason: verdicts[conflictIndex].rejectReasons[0] ?? 'TYPE_CONFLICT',
        };
        reasonByTool.set(alternatives[0], 'dataflow-repair-replace');
      }
    }

    // 5c) 欠落補完: 必須入力欠落・供給ツール1つ・根拠が本文にある場合だけ。
    if (!repaired && targetSig.inputs !== 'any') {
      const missingPorts = targetSig.inputs.filter((p) => !availableBefore.has(p));
      const suppliers = [...new Set(missingPorts.flatMap((p) => PORT_SUPPLIER[p] ?? []))]
        .filter((supplier) => {
          if (supplier === target || ctx.excludedTools.has(supplier)) return false;
          if (!consumesMaterial(supplier)) return false;
          const evidence = TOOL_SIGNATURE[supplier].direct.test(ctx.value)
            || (supplier === 'file_reader' && ctx.materialPorts.includes('file-content'))
            || (supplier === 'attachment_reader' && ctx.hasAttachment);
          const supplierSig = TOOL_SIGNATURE[supplier];
          const inputOk = supplierSig.inputs === 'any'
            || supplierSig.inputs.some((p) => availableBefore.has(p));
          return evidence && inputOk;
        });
      if (suppliers.length === 1) {
        repaired = [
          ...steps.slice(0, conflictIndex), suppliers[0], ...steps.slice(conflictIndex),
        ];
        operation = {
          kind: 'complete-missing', toolName: suppliers[0],
          reason: verdicts[conflictIndex].rejectReasons[0] ?? 'NO_INPUT',
        };
        reasonByTool.set(suppliers[0], 'dataflow-repair-complete');
      }
    }

    if (!repaired || !operation) {
      // 直せない矛盾は計画なし。棄却理由コードを残す。
      return ambiguous(
        [...new Set(verdicts.flatMap((v) => v.rejectReasons))],
        repairs, verdicts,
      );
    }
    if (visited.has(repaired.join('>'))) {
      return ambiguous(
        [...new Set<RejectReasonCode>([
          ...verdicts.flatMap((v) => v.rejectReasons), 'REPAIR_LIMIT',
        ])],
        repairs, verdicts,
      );
    }
    visited.add(repaired.join('>'));
    repairs.push(operation);
    steps = repaired;
    verdicts = checkPlanTypes(steps, ctx);
  }

  return {
    ok: true,
    steps: steps.map((toolName) => ({
      toolName, reasonCode: reasonByTool.get(toolName) ?? 'current-plan',
    })),
    source: 'current-repaired', repairs, verdicts,
    shadowOnly: true, defaultOff: true, costJpy: 0,
  };
}

/**
 * S0測定器（修正版）: 検査・修復器と現行プランナのシャドウ比較（件数のみ）。
 */
export function compareCheckedShadow(goals: string[]): {
  total: number;
  agreement: number;
  checkedOnly: number;
  currentOnly: number;
  bothAmbiguous: number;
  disagreement: number;
  repaired: number;
  fallback: number;
} {
  let agreement = 0;
  let checkedOnly = 0;
  let currentOnly = 0;
  let bothAmbiguous = 0;
  let disagreement = 0;
  let repaired = 0;
  let fallback = 0;
  for (const goal of goals) {
    const next = planCheckedDataflow(goal);
    const current = planAgentToolsV3(goal);
    if (next.ok && next.source === 'current-repaired') repaired += 1;
    if (next.ok && next.source === 'dataflow-fallback') fallback += 1;
    if (next.ok && current.ok) {
      const a = next.steps.map((s) => s.toolName).join('>');
      const b = current.steps.map((s) => s.toolName).join('>');
      if (a === b) agreement += 1; else disagreement += 1;
    } else if (next.ok) checkedOnly += 1;
    else if (current.ok) currentOnly += 1;
    else bothAmbiguous += 1;
  }
  return {
    total: goals.length, agreement, checkedOnly, currentOnly,
    bothAmbiguous, disagreement, repaired, fallback,
  };
}

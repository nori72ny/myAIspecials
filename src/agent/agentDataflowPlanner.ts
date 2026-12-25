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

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

// ---------------------------------------------------------------------------
// 曖昧誤計画0・negation・image弱点の構造修正（2026-12-25、制約解採用で
// 曖昧誤計画0→1・negation 4/9・image 4/7を受けて。封印本文は不使用）
// 曖昧境界3条件（実行依頼・対象特定・解釈がすべて同じツール列）を
// 制約解採用にも適用する。曖昧語・抽象操作だけで具体的な変換述語が
// 無い依頼は、保存・読取の信号があっても計画しない（解釈が分裂する）。
// 否定は節単位で除外し肯定側を残す。画像は主辞判定・阻害述語を
// 維持したまま視覚主辞と強述語「描いて」の入口を広げる。
// ---------------------------------------------------------------------------

const VAGUE_MARKER = /(いい感じ|いい具合|何か|適当|うまいこと|よしなに|なんとか)/;
const ABSTRACT_TRANSFORM = /(更新して|対応して|処理して|やっておいて|片付けて|進めておいて|直しておいて)/;
const IMAGE_HEAD = '(?:画像|絵|イラスト|写真|壁紙|似顔絵|挿絵|表紙|アイコン|ロゴ|ポスター|バナー|サムネイル|風景画|肖像画)';
const IMAGE_GEN_VERB = '(?:作って|作成|生成|描いて|用意|考えて|ほしい|欲しい|デザイン)';

/** 引用・コード内は命令でなくデータとしてマスクする。 */
function maskQuoted(text: string): string {
  return text
    .replace(/「[^」]*」/g, '「…」')
    .replace(/『[^』]*』/g, '『…』')
    .replace(/"[^"]*"/g, '"…"')
    .replace(/`[^`]*`/g, '`…`');
}

/**
 * 否定・除外された述語だけを節単位で取り除き、肯定側を残す。
 * 対比（XではなくY）はX側だけを除き、Yを残す。
 */
function stripNegatedPredicates(text: string): string {
  return text
    // 対比除外: 「画像ではなく文章で」→「文章で」
    .replace(/[^、。,.!?？！\s]{1,20}?(?:ではなく|じゃなくて|でなく)/g, '…')
    // 否定述語: 「検索せずに」「保存しなくていい」「要約は不要」等
    .replace(
      /(?:検索|調べ|調査|リサーチ|保存|出力|書き出し|要約|翻訳|校正|添削|集計|計算|換算|変換|整理|説明|解説|生成|作成|読取|読み取り|表に|まとめ)(?:しないで|せずに|せず|しなくて(?:いい|よい|大丈夫)?|しない|は不要|は要らない|なしで|抜きで|を省いて|は省いて|の必要はない|の必要はありません|は使わないで|は使わずに)/g,
      '…',
    )
    // 動詞語幹の否定活用（調べなくていい・読まないで・作らず等）
    .replace(
      /(?:調べ|まとめ|読ま|書か|作ら|描か|使わ|直さ|入れ|含め|付け)(?:ないで|なくて(?:いい|よい|大丈夫)?|ずに|ず)/g,
      '…',
    )
    // 辞退・不含入（画像は結構です・出典は付けないで等）
    .replace(/[^、。,.!?？！\s]{1,12}?(?:は結構です|は結構|は入れないで|を含めないで|は付けないで|を付けないで)/g, '…')
    // 名詞除外: 「出典なしで」「画像なしで」等（肯定側の述語は残す）
    .replace(/[^、。,.!?？！を\s]{1,12}?(?:なしで|抜きで|は不要|は要らない|は禁止|を禁止して|は控えて)/g, '…')
    // 禁止系動詞: 「画像生成はやめて文章を」→肯定側だけ残す
    .replace(/[^、。,.!?？！\s]{1,16}?(?:はやめて|をやめて)/g, '…');
}

/**
 * 画像生成述語の位置。主辞が視覚成果物で生成述語を伴う場合と、
 * 強述語「〜を描いて」（描いてある＝描写済みは除く）の場合だけ。
 * 「ポスターの文案」「アイコン生成スクリプト」「画像の作り方」は
 * 主辞が文書・コード・説明であり画像にしない（阻害述語・修飾）。
 */
function imagePredicatePos(text: string): number {
  const masked = stripNegatedPredicates(maskQuoted(text));
  const headRe = new RegExp(
    `${IMAGE_HEAD}(?:を|が|も|の案を).{0,16}${IMAGE_GEN_VERB}`,
  );
  const headMatch = masked.match(headRe);
  if (headMatch?.index !== undefined) {
    const after = masked.slice(headMatch.index);
    // 主辞の後ろに文書・コード主辞が続く場合はそちらが成果物。
    if (!new RegExp(`^${IMAGE_HEAD}の(?:文案|文章|説明文|タイトル|キャッチコピー|作り方)`).test(after)
      && !new RegExp(`^${IMAGE_HEAD}(?:生成)?(?:スクリプト|プログラム|コード)`).test(after)) {
      return headMatch.index;
    }
  }
  const strong = masked.match(/[^、。,.!?？！\s]{1,24}を描いて(?!ある|いる|ほしいとは)/);
  if (strong?.index !== undefined
    && !/(グラフ|チャート|表|文章|文書)を描いて/.test(strong[0])) {
    return strong.index;
  }
  const wish = masked.match(/描いて(?:ほしい|欲しい|ください)/);
  return wish?.index ?? -1;
}

/** 具体的な変換述語（読取・保存だけでは変換を特定できない）。 */
function hasConcreteTransform(text: string): boolean {
  const masked = stripNegatedPredicates(maskQuoted(text));
  return /(調べ|検索して|調査して|リサーチ|集計|計算|換算|変換|合計を|平均を|要約|翻訳|校正|添削|抽出|整理|まとめて|書き直し|比較して|表にして|表形式|一覧にして|説明して|解説して)/.test(masked)
    || /(?:提案書|報告書|レポート|議事録|企画書|文書|文章|文案|資料|メモ|下書き|手順書|仕様書)(?:を|の案を).{0,12}(?:作って|作成|書いて|用意|考えて)/.test(masked)
    || /(?:コード|スクリプト|プログラム|関数)(?:を|の).{0,12}(?:書いて|作って|作成|実装)/.test(masked)
    || imagePredicatePos(masked) >= 0;
}

/**
 * 曖昧境界の阻害要因: 曖昧語・抽象操作があり具体的な変換述語が
 * 無ければ、解釈がツール列で分裂するため計画しない。
 */
function ambiguityBlocker(text: string): boolean {
  const masked = maskQuoted(text);
  if (!VAGUE_MARKER.test(masked) && !ABSTRACT_TRANSFORM.test(masked)) return false;
  return !hasConcreteTransform(masked);
}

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
  kind: 'remove-extra' | 'replace' | 'complete-missing' | 'reorder' | 'constraint-replace'
    | 'remove-prohibited';
  toolName: ToolName;
  replacedWith?: ToolName;
  reason: RejectReasonCode;
  /** 発火規則ID（規則ごとの改善・破壊件数の記録用、必須）。 */
  ruleId: string;
}

/**
 * 出力3値（外部助言 Claude 2026-12-25 採用）:
 * PLAN=計画確定 / CLARIFY=確認質問（曖昧・未説明の否定/条件/訂正・
 * 直せない違反）/ UNSUPPORTED=対応操作の語彙外。
 */
export type PlanDisposition = 'PLAN' | 'CLARIFY' | 'UNSUPPORTED';

/** 名前のある違反・所見。規則ID必須で、規則単位の無効化・条件絞りを可能にする。 */
export interface GateFinding {
  ruleId: string;
  detail: string;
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
      source: 'current' | 'current-repaired' | 'dataflow-fallback' | 'constraint';
      repairs: RepairOperation[];
      verdicts: CheckedStepVerdict[];
      /** 連鎖照合はログのみ（修復発火条件から除外、2026-12-25縮小）。 */
      chainLog: ToolName[];
      disposition: 'PLAN';
      findings: GateFinding[];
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
      chainLog: ToolName[];
      disposition: 'CLARIFY' | 'UNSUPPORTED';
      findings: GateFinding[];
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
    direct: /(?:画像|絵|イラスト|写真|壁紙|似顔絵|挿絵|表紙|アイコン|ロゴ|ポスター|バナー|サムネイル|風景画|肖像画)(?:を|が|も|の案を).{0,16}(?:作って|作成|生成|描いて|用意|考えて|ほしい|欲しい|デザイン)|を描いて(?!ある|いる)|画像生成/,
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

// ---------------------------------------------------------------------------
// 方法転換（外部助言 Antigravity 2026-12-25、既存36/41・新規49/72・
// 曖昧誤計画2・余分12・negation 4/14を受けて。封印本文は不使用）
// (1) negationは語彙でなく節フレームへの作用範囲付き極性として扱う。
//     各述語フレームに極性+1/-1を持たせ、二重否定は乗算で+1へ戻し、
//     禁止系動詞（禁止/やめて/控えて）は負極性にする。
//     「〜しないで〜する」はPROHIBIT制約＋正工程のみを出し、
//     修復器が禁止工程を再追加しない。
// (2) 曖昧境界は操作・対象・出力の一意性の3値ゲート。工程は明示
//     フレームに裏付けられたものだけを修復で足す。
// (3) 修復器権限の固定: 制約解による一括REPLACEを廃止し、追加は
//     REQUIRED_DEP型（明示フレーム裏付け＋現行が制約解の部分集合で
//     純粋な欠落と証明できる場合）だけ、削除は禁止工程と証明可能な
//     余分シンクだけ。現行プランナーが空の場合のフォールバック
//     （ハイブリッド）は維持する。
// (4) 節単位意味フレームIR（操作/対象/入力/出力/極性/様相）。
// ---------------------------------------------------------------------------

export interface ClauseFrame {
  /** 節番号（出現順）。 */
  clauseIndex: number;
  /** 操作ラベル（要約と翻訳のように同ツールでも区別する）。 */
  operation: string;
  toolName: ToolName;
  /** 対象（述語の根拠スパン）。 */
  target: string;
  /** 入力源の種類。特定できなければ null（推測しない）。 */
  inputSource: 'attachment' | 'file' | 'request' | null;
  /** 出力ポート。 */
  output: PortType;
  /** 作用範囲付き極性。二重否定は乗算で +1 に戻る。 */
  polarity: 1 | -1;
  /** 様相: 実行依頼か禁止か。 */
  modality: 'execute' | 'prohibit';
  position: number;
}

interface PredicateDef {
  operation: string;
  toolName: ToolName;
  pattern: RegExp;
}

const CLAUSE_PREDICATES: PredicateDef[] = [
  { operation: 'research', toolName: 'web_search_grounding', pattern: /(検索|調べ|調査|リサーチ|検索せず|調べず|調べない)/g },
  { operation: 'image-generate', toolName: 'image_prompt_compiler', pattern: new RegExp(`${IMAGE_HEAD}(?:を|が|も|の案を).{0,16}(?:${IMAGE_GEN_VERB}|作らない|描かない|生成しない|作らなくて|作らず|描かず|生成せず)|を描いて(?!ある|いる)|画像生成`, 'g') },
  { operation: 'save', toolName: 'file_writer', pattern: /(保存|書き出し|エクスポート|上書き)/g },
  { operation: 'read', toolName: 'file_reader', pattern: /(読んで|読み込んで|読み取って|開いて|読まない|読まず|開かない)/g },
  { operation: 'calculate', toolName: 'code_interpreter', pattern: /(集計|計算|換算|変換)/g },
  { operation: 'code-generate', toolName: 'code_interpreter', pattern: /(?:コード|スクリプト|プログラム|関数)(?:を|の|は).{0,12}(?:書いて|作って|作成|実装|書かない|作らない|書かず)/g },
  { operation: 'summarize', toolName: 'document_generator', pattern: /(要約)/g },
  { operation: 'translate', toolName: 'document_generator', pattern: /(翻訳)/g },
  { operation: 'proofread', toolName: 'document_generator', pattern: /(校正|添削)/g },
  { operation: 'organize', toolName: 'document_generator', pattern: /(整理|まとめて|書き直し|抽出)/g },
  { operation: 'document-generate', toolName: 'document_generator', pattern: /(?:提案書|報告書|レポート|議事録|企画書|文書|文章|文案|資料|メモ|下書き|手順書|仕様書)(?:を|の案を).{0,12}(?:作って|作成|書いて|用意|考えて)/g },
  { operation: 'verify', toolName: 'verification_runner', pattern: /(?:テスト|型チェック|ビルド|検証)(?:を|も|は)?(?:実行|走らせ|回して|かけて|通るか|して)/g },
];

/** 対比・名詞除外の対象→ツール（「画像ではなく」「検索は不要」等）。 */
const CONTRAST_TARGETS: Array<{ operation: string; toolName: ToolName; pattern: RegExp }> = [
  { operation: 'image-generate', toolName: 'image_prompt_compiler', pattern: /(?:画像|絵|イラスト)(?:ではなく|じゃなくて|は不要|は要らない|なしで|抜きで|は禁止)/g },
  { operation: 'research', toolName: 'web_search_grounding', pattern: /(?:検索|調査|リサーチ)(?:ではなく|は不要|は要らない|なしで|抜きで|は禁止)/g },
  { operation: 'save', toolName: 'file_writer', pattern: /(?:保存|書き出し)(?:は不要|は要らない|なしで|抜きで|は禁止)/g },
  { operation: 'document-generate', toolName: 'document_generator', pattern: /(?:文書|文章|資料)(?:ではなく|じゃなくて|は不要|は要らない)/g },
  { operation: 'research', toolName: 'web_search_grounding', pattern: /(?:出典)(?:は付けない|を付けない|なしで|抜きで|は不要|は要らない)/g },
  { operation: 'image-generate', toolName: 'image_prompt_compiler', pattern: /(?:画像|絵|イラスト)(?:は入れない|を含めない|は使わない|は結構)/g },
];

const NEGATION_MARKER = /(しないで|せずに|せず|しなくて|しない|作らない|作らず|描かない|描かず|読まない|読まず|書かない|書かず|調べず|使わず|入れず|付けず|まとめず|直さず|要らない|不要|なしで|抜きで|禁止|やめて|控えて|使わない|入れない|含めない|付けない|省いて|必要はない|必要ありません|なくて(?:いい|よい|大丈夫|OK)|ないで)/;
const DOUBLE_NEGATION = /(しないわけではない|しないわけでもない|なくはない|ないわけではない|しないとは限らない|やらないわけではない)/;

/**
 * 節単位意味フレームIR。引用・コード内はデータとしてマスクし、
 * 述語ごとに作用範囲（述語から次の述語・節境界まで）で極性を決める。
 * 同じ節でも「検索しないで要約して」は検索=-1・要約=+1 と分離する。
 */
export function parseClauseFrames(goal: string): ClauseFrame[] {
  const value = maskQuoted(String(goal ?? '').normalize('NFKC').trim());
  if (!value) return [];
  interface Raw { def: PredicateDef; index: number; text: string; forcedPolarity?: 1 | -1 }
  const raw: Raw[] = [];
  for (const def of CLAUSE_PREDICATES) {
    for (const m of value.matchAll(def.pattern)) {
      raw.push({ def, index: m.index ?? 0, text: m[0] });
    }
  }
  for (const target of CONTRAST_TARGETS) {
    for (const m of value.matchAll(target.pattern)) {
      // 同位置に述語フレームが既にある場合は二重に数えない。
      if (raw.some((r) => Math.abs(r.index - (m.index ?? 0)) <= 2
        && r.def.toolName === target.toolName)) continue;
      raw.push({
        def: { operation: target.operation, toolName: target.toolName, pattern: target.pattern },
        index: m.index ?? 0, text: m[0], forcedPolarity: -1,
      });
    }
  }
  raw.sort((a, b) => a.index - b.index);
  // 同じ操作の近接重複（「検索して検索結果を」等）は先頭だけ残す。
  // ただし極性が変わる再言及（「検索して、検索しないで」）は矛盾検出の
  // ため残すため、結果名詞が続く場合だけ重複として落とす。
  const deduped = raw.filter((r, i) => !(
    value.slice(r.index + r.text.length).startsWith('結果')
    && raw.slice(0, i).some(
      (prev) => prev.def.operation === r.def.operation && r.index - prev.index < 12,
    )
  ));
  // 並列否定「検索も保存もしないで」は否定が両述語に作用する。
  const coordinated = [...value.matchAll(/も[^、。]{1,16}も(?:しないで|しない|せずに|せず|しなくて)/g)];
  const coordinatedNegated = new Set<number>();
  for (const m of coordinated) {
    const start = (m.index ?? 0) - 12;
    const end = (m.index ?? 0) + m[0].length;
    deduped.forEach((r, i) => {
      if (r.index >= start && r.index < end) coordinatedNegated.add(i);
    });
  }
  return deduped.map((r, i) => {
    const scopeEnd = Math.min(
      deduped[i + 1]?.index ?? value.length,
      r.index + r.text.length + 20,
    );
    const scope = value.slice(r.index, Math.max(scopeEnd, r.index + r.text.length));
    // 極性: 否定マーカーで-1、二重否定は乗算で+1へ戻す。
    let polarity: 1 | -1 = r.forcedPolarity ?? (coordinatedNegated.has(i) ? -1 : 1);
    if (r.forcedPolarity === undefined && NEGATION_MARKER.test(scope)) polarity = -1;
    if (DOUBLE_NEGATION.test(scope)) polarity = 1;
    const clauseIndex = (value.slice(0, r.index).match(/[、。]/g) ?? []).length;
    const clauseStart = Math.max(value.lastIndexOf('、', r.index), value.lastIndexOf('。', r.index), 0);
    const clause = value.slice(clauseStart, r.index + r.text.length + 20);
    const inputSource: ClauseFrame['inputSource'] = /添付/.test(clause)
      ? 'attachment'
      : /[\w.-]+\.(?:txt|md|csv|json|pdf|docx?|xlsx?)\b|(?:この|その|あの)(?:ファイル|文書|資料)/.test(clause)
        ? 'file' : 'request';
    return {
      clauseIndex,
      operation: r.def.operation,
      toolName: r.def.toolName,
      target: r.text,
      inputSource,
      output: TOOL_SIGNATURE[r.def.toolName].output,
      polarity,
      modality: polarity === -1 ? 'prohibit' : 'execute',
      position: r.index,
    };
  });
}

/**
 * ツール単位の禁止集合。同じツールに正のフレームがある場合
 * （「要約せずに翻訳して」）は副操作レベルの否定であり、
 * ツール自体は禁止しない。
 */
function prohibitedToolsFromFrames(frames: ClauseFrame[]): Set<ToolName> {
  const positiveTools = new Set(frames.filter((f) => f.polarity === 1).map((f) => f.toolName));
  const prohibited = new Set<ToolName>();
  for (const frame of frames) {
    if (frame.polarity === -1 && !positiveTools.has(frame.toolName)) {
      prohibited.add(frame.toolName);
    }
  }
  return prohibited;
}

interface CheckContext {
  value: string;
  /** 節単位意味フレームIR（極性付き）。 */
  clauseFrames: ClauseFrame[];
  frame: ReturnType<typeof parseIntentFrame>;
  hasAttachment: boolean;
  excludedTools: Set<ToolName>;
  /** 材料として利用可能なポート（依頼文・名前付きファイル・添付）。 */
  materialPorts: PortType[];
  /**
   * 源泉の種類（file弱点の構造修正 2026-12-25）:
   * 「添付」言及・添付有無は attachment、「この/そのファイル」等の
   * 指示参照と名前付きファイルは file。言及自体が参照の束縛であり、
   * 実在確認は実行側の責務として計画では材料として扱う。
   */
  sourceKind: 'attachment' | 'file' | null;
  /** 保存先・保存操作の明示（終端シンクの根拠）。 */
  explicitSave: boolean;
  /** 画面表示のみの明示（保存シンクを付けない根拠）。 */
  displayOnly: boolean;
}

function buildContext(goal: string, hasAttachment: boolean): CheckContext {
  const value = String(goal ?? '').normalize('NFKC').trim();
  const frame = parseIntentFrame(value, { hasAttachment });
  const excludedTools = new Set<ToolName>();
  for (const [toolName, sig] of Object.entries(TOOL_SIGNATURE) as Array<[ToolName, ToolSignature]>) {
    // 除外範囲は節単位で限定する: 除外名詞が手順語そのものか
    // 近い複合（画像生成等）の場合だけ禁止し、修飾として含むだけの
    // 長い名詞句では肯定側の手順まで禁止しない。
    if (frame.constraints.exclusions.some((e) => sig.excludedWords.some(
      (w) => e === w
        || ((e.startsWith(w) || e.endsWith(w)) && e.length - w.length <= 2),
    ))) excludedTools.add(toolName);
  }
  const attachmentMention = /添付/.test(value);
  const deicticFile = /(?:この|その|あの)(?:ファイル|文書|資料)/.test(value);
  const namedFile = frame.materials.some((m) => m.kind === 'named-file');
  const sourceKind: CheckContext['sourceKind'] = hasAttachment || attachmentMention
    ? 'attachment' : namedFile || deicticFile ? 'file' : null;
  const materialPorts: PortType[] = ['request-text'];
  if (sourceKind === 'file') materialPorts.push('file-content');
  if (sourceKind === 'attachment') materialPorts.push('attachment-content');
  const explicitSave = /(保存して|保存する|保存し(?!ない|なく|せず|ません)|上書き|書き出し(?!せず|しない)|書き出して|エクスポート|ファイルに(?:記録|書いて|書き込)|(?:に|へ)出力して)/.test(
    stripNegatedPredicates(maskQuoted(value)),
  );
  const displayOnly = /(画面に(?:表示|出して|見せて)|表示して|見せて)/.test(value) && !explicitSave;
  // 節フレームIRの極性からPROHIBIT制約を導出し、除外集合へ合流させる。
  // 修復器・フォールバックはこの集合の工程を再追加しない。
  const clauseFrames = parseClauseFrames(value);
  for (const toolName of prohibitedToolsFromFrames(clauseFrames)) {
    excludedTools.add(toolName);
  }
  return {
    value, clauseFrames, frame, hasAttachment, excludedTools, materialPorts,
    sourceKind, explicitSave, displayOnly,
  };
}

/**
 * 直接根拠: 語句に加え、源泉参照（名前付き/指示ファイル・添付）と
 * 保存明示も根拠とする。源泉を消費する読取を余分と誤判定しない。
 */
function hasDirectEvidence(toolName: ToolName, ctx: CheckContext): boolean {
  if (TOOL_SIGNATURE[toolName].direct.test(ctx.value)) return true;
  if (toolName === 'file_reader' && ctx.sourceKind === 'file') return true;
  if (toolName === 'attachment_reader' && ctx.sourceKind === 'attachment') return true;
  if (toolName === 'file_writer' && ctx.explicitSave) return true;
  return false;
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
  const deliverablePort = ctx.frame.deliverable.type === 'file'
    && ctx.sourceKind !== null && !ctx.explicitSave
    ? null : DELIVERABLE_PORT[ctx.frame.deliverable.type];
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
            || (t === 'attachment_reader' && ctx.sourceKind === 'attachment')));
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
      // 出力が後段で未使用かつ直接根拠も無い手順は余分として矛盾。
      // 直接根拠がある手順は不明に留め、落とさない。
      if (!hasDirectEvidence(toolName, ctx)) {
        output = 'conflict';
        reasons.push('NO_OUTPUT');
      } else if (output !== 'conflict') {
        output = 'unknown';
      }
    }
    if (isLast && deliverablePort && sig.output !== deliverablePort
      && !(deliverablePort === 'table' && sig.output === 'document')
      && sig.output !== 'saved-file' && sig.output !== 'verification-result'
      && !hasDirectEvidence(toolName, ctx)) {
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


// ---------------------------------------------------------------------------
// file連鎖・composite弱点の構造修正（2026-12-25、封印file 2/12・
// composite 1/5・欠落6→8を受けて。封印本文は不使用、自作最小対で検証）
// 節ごとの操作フレームから「必須連鎖」を導出し、現行計画と照合する。
// 連鎖は 源泉（添付/ファイル読取）→ 変換（意味/機械/調査/生成）→
// 終端（保存シンク）の生産者-消費者関係で決まり、語彙の積み増しでは
// ない。明示根拠のある手順だけを必須とし、画面表示のみでは保存を
// 付けず、保存明示では終端を欠落させない。節間照応（「それを〜」）は
// 前段出力を消費する変換として同じ連鎖に接続する。
// ---------------------------------------------------------------------------

interface RequiredStep { toolName: ToolName; position: number; reason: string }

const CONSUMING_VERB = /(読|開|要約|翻訳|校正|添削|整理|集計|計算|変換|確認|内容|中身|比較|抽出|まとめて|チェック|見て|分析)/;

function requiredChain(ctx: CheckContext): RequiredStep[] {
  // 否定された述語は必須連鎖に入れず、肯定側だけを残す。
  const value = stripNegatedPredicates(maskQuoted(ctx.value));
  const required: RequiredStep[] = [];
  const add = (toolName: ToolName, position: number, reason: string) => {
    if (ctx.excludedTools.has(toolName)) return;
    if (!required.some((r) => r.toolName === toolName)) {
      required.push({ toolName, position, reason });
    }
  };
  const find = (pattern: RegExp): number => {
    const m = value.match(pattern);
    return m?.index ?? -1;
  };

  // 源泉: 材料を消費する操作がある場合だけ読取を必須にする。
  // 名前付きファイルが保存先（sink）だけの場合は源泉にしない。
  const sinkOnly = ctx.sourceKind === 'file'
    && ctx.frame.fileRoles.length > 0
    && ctx.frame.fileRoles.every((r) => r.role === 'sink');
  if (ctx.sourceKind && !sinkOnly && CONSUMING_VERB.test(value)) {
    add(ctx.sourceKind === 'attachment' ? 'attachment_reader' : 'file_reader',
      0, 'source-material');
  }

  const researchPos = find(/(調べ|検索して|調査して|リサーチ)/);
  if (researchPos >= 0) add('web_search_grounding', researchPos, 'explicit-research');

  const mechanicalPos = find(/(集計|計算|換算|変換)/);
  if (mechanicalPos >= 0 && (ctx.sourceKind !== null || ctx.explicitSave
    || /(表|合計|平均)/.test(value))) {
    add('code_interpreter', mechanicalPos, 'mechanical-transform');
  }
  const codeGenPos = find(/(?:コード|スクリプト|プログラム|関数)(?:を|の).{0,12}(?:書いて|作って|作成|実装)/);
  if (codeGenPos >= 0) add('code_interpreter', codeGenPos, 'code-generation');

  const semanticPos = find(/(要約|翻訳|校正|添削|抽出|整理|まとめて|書き直し|比較して)/);
  if (semanticPos >= 0) add('document_generator', semanticPos, 'semantic-transform');
  const docGenPos = find(/(?:提案書|報告書|レポート|議事録|企画書|文書|文章|文案|資料|メモ|下書き|手順書|仕様書)(?:を|の案を).{0,12}(?:作って|作成|書いて|用意|考えて)/);
  if (docGenPos >= 0) add('document_generator', docGenPos, 'document-generation');
  // 表形式の成果物は、機械変換が無い場合だけ文書手順で担う。
  const tablePos = find(/(表にして|表形式|一覧にして|リストにして)/);
  if (tablePos >= 0 && !required.some((r) => r.toolName === 'code_interpreter')) {
    add('document_generator', tablePos, 'table-deliverable');
  }
  // 調査・材料の説明は変換手順を要する（単独の質問回答には付けない）。
  const explainPos = find(/(説明して|解説して)/);
  if (explainPos >= 0 && (researchPos >= 0 || ctx.sourceKind !== null)) {
    add('document_generator', explainPos, 'explain-transform');
  }

  const imagePos = imagePredicatePos(value);
  if (imagePos >= 0) add('image_prompt_compiler', imagePos, 'image-generation');

  const verifyPos = find(/(?:テスト|型チェック|ビルド|検証)(?:を|も|は)?(?:実行|走らせ|回して|かけて|通るか|して)/);
  if (verifyPos >= 0) add('verification_runner', verifyPos, 'explicit-verify');

  // 終端シンク: 保存明示がある場合だけ。画面表示のみでは付けない。
  if (ctx.explicitSave && !ctx.displayOnly) {
    add('file_writer', value.length, 'explicit-save-sink');
  }

  // 節の出現順に並べ、源泉を先頭・終端を末尾に固定する。
  return required.sort((a, b) => {
    const rank = (r: RequiredStep) => r.toolName === 'attachment_reader'
      || r.toolName === 'file_reader' ? -1 : r.toolName === 'file_writer' ? 1 : 0;
    return rank(a) - rank(b) || a.position - b.position;
  });
}

// ---------------------------------------------------------------------------
// file弱点の制約解析（外部助言 Claude 2026-12-25、file 4/12を受けて）
// 「計画を作って直す」のではなく、要求を述語枠に分解し、全述語が
// ちょうど1操作か明示除外に対応し、解が唯一のときだけ計画を出す。
// 引用・コード内文字列は命令でなくデータとしてマスクする。
// 節の順序制約（てから/た後/前に）を位置で表し、照応は型が合う
// 先行出力が唯一の場合だけ解決する。被覆できない述語・未知操作・
// 条件分岐があれば解なし（触らない）。現行計画へは、述語被覆の
// 欠落が証明できる場合だけ置き換え、正しい計画は壊さない。
// ---------------------------------------------------------------------------

interface PredicateFrame {
  toolName: ToolName;
  position: number;
  /** 被覆判定で等価とみなすツール（analyzer等を壊さないため）。 */
  equivalents: ToolName[];
}

const FILE_NAME_RE = /[\w.-]+\.(?:txt|md|csv|tsv|json|docx?|xlsx?|pdf|png|jpe?g|ya?ml|ts|js|py)\b/gi;

export function solveFileConstraintPlan(
  goal: string,
  options: { hasAttachment?: boolean } = {},
): ToolName[] | null {
  void options;
  let text = String(goal ?? '').normalize('NFKC').trim();
  if (!text || VAGUE_ONLY.test(text)) return null;
  // 引用・コード内はデータとしてマスク（中の命令語を述語にしない）。
  text = maskQuoted(text);
  // 曖昧境界: 曖昧語・抽象操作だけで具体的な変換述語が無ければ
  // 解釈が分裂するため、保存信号があっても解にしない。
  if (ambiguityBlocker(text)) return null;
  // 未対応の条件分岐・反復・未知操作は確認質問側に倒す（解なし）。
  if (/(もし(?!ない|せず|しなくて)|場合には|繰り返し|何度も|削除|送信して|移動して|コピーして|名前を変|アップロード|ダウンロード|印刷)/.test(text)) {
    return null;
  }
  // 明示除外された述語は節単位で被覆対象から外し、肯定側を残す。
  text = stripNegatedPredicates(text);

  const namedFiles = [...text.matchAll(FILE_NAME_RE)].map((m) => m[0]);
  const sinkNamed = namedFiles.filter((name) => new RegExp(
    `${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:に|へ)(?:保存|書き出し|出力|記録)`,
  ).test(text));
  const sourceNamed = namedFiles.filter((name) => !sinkNamed.includes(name));
  // 添付の存在だけでは源泉にしない。言及が参照の束縛になる。
  const attachmentSource = /添付/.test(text);
  const deicticSource = /(?:この|その|あの)(?:ファイル|文書|資料|表)/.test(text);
  const withoutAttachmentFile = text.replace(/添付ファイル/g, '添付');
  const genericFileSource = /(?:ファイル|資料)(?:を|の内容|の中身)/.test(withoutAttachmentFile)
    && !/(?:ファイル|資料)に保存/.test(withoutAttachmentFile);
  const fileSource = sourceNamed.length > 0 || deicticSource || genericFileSource;
  if (attachmentSource && fileSource) return null; // 源泉が一意でない
  const sourceKind: 'attachment' | 'file' | null = attachmentSource
    ? 'attachment' : fileSource ? 'file' : null;

  const explicitSave = /(保存して|保存する|保存し(?!ない|なく|せず|ません)|上書き|書き出し(?!せず|しない)|書き出して|エクスポート|ファイルに(?:記録|書いて|書き込)|(?:に|へ)出力して)/.test(text);
  const displayOnly = /(画面に(?:表示|出して|見せて)|表示して|見せて)/.test(text) && !explicitSave;
  // file系の信号が無ければ対象外（現行計画に触らない）。
  if (!sourceKind && !explicitSave && !displayOnly && namedFiles.length === 0) return null;

  const frames: PredicateFrame[] = [];
  const addFrame = (toolName: ToolName, position: number, equivalents: ToolName[] = [toolName]) => {
    if (position < 0) return;
    if (!frames.some((f) => f.toolName === toolName)) {
      frames.push({ toolName, position, equivalents });
    }
  };
  const pos = (pattern: RegExp): number => text.match(pattern)?.index ?? -1;

  const researchPos = pos(/(調べ|検索して|調査して|リサーチ)/);
  const mechanicalPos = pos(/(集計|計算|換算|変換|合計を|平均を)/);
  const semanticPos = pos(/(要約|翻訳|校正|添削|抽出|整理|まとめて|書き直し|比較して|誤字を直|直して)/);
  const tablePos = pos(/(表にして|表形式|一覧にして|リストにして)/);
  const explainPos = pos(/(説明して|解説して)/);
  const docGenPos = pos(/(?:提案書|報告書|レポート|議事録|企画書|文書|文章|文案|資料|メモ|下書き|手順書|仕様書)(?:を|の案を).{0,12}(?:作って|作成|書いて|用意|考えて)/);
  const codeGenPos = pos(/(?:コード|スクリプト|プログラム|関数)(?:を|の).{0,12}(?:書いて|作って|作成|実装)/);
  const imagePos = imagePredicatePos(text);
  const verifyPos = pos(/(?:テスト|型チェック|ビルド|検証)(?:を|も|は)?(?:実行|走らせ|回して|かけて|通るか|して)/);
  const readPos = pos(/(読んで|読み込んで|読み取って|開いて|内容を確認|中身を見|確認して)/);

  const hasTransform = [researchPos, mechanicalPos, semanticPos, tablePos,
    explainPos, docGenPos, codeGenPos, imagePos].some((p) => p >= 0);
  // 照応「それを」は型が合う先行出力が唯一の場合だけ解決する。
  if (/(それを|その結果を)/.test(text) && !sourceKind && researchPos < 0) return null;

  if (sourceKind && (readPos >= 0 || hasTransform || explicitSave)) {
    const reader = sourceKind === 'attachment' ? 'attachment_reader' : 'file_reader';
    frames.push({ toolName: reader, position: -1, equivalents: [reader] });
  }
  addFrame('web_search_grounding', researchPos);
  if (mechanicalPos >= 0) addFrame('code_interpreter', mechanicalPos);
  if (codeGenPos >= 0) addFrame('code_interpreter', codeGenPos);
  const documentEquivalents: ToolName[] = [
    'document_generator', 'attachment_analyzer', 'attachment_reconciler',
  ];
  if (semanticPos >= 0) addFrame('document_generator', semanticPos, documentEquivalents);
  if (docGenPos >= 0) addFrame('document_generator', docGenPos, documentEquivalents);
  // 表形式は機械変換があれば出力形式にすぎず、無ければ文書手順で担う。
  if (tablePos >= 0 && mechanicalPos < 0) {
    addFrame('document_generator', tablePos, documentEquivalents);
  }
  if (explainPos >= 0) {
    if (!sourceKind && researchPos < 0) return null;
    addFrame('document_generator', explainPos, documentEquivalents);
  }
  addFrame('image_prompt_compiler', imagePos);
  if (explicitSave && !displayOnly) addFrame('file_writer', text.length);
  addFrame('verification_runner', verifyPos === -1 ? -1 : text.length + 1);

  if (!frames.length) return null;
  // 読取だけ・保存だけの転送も解になるが、材料なし保存は解にしない。
  if (explicitSave && !sourceKind && !hasTransform) return null;

  const rank = (f: PredicateFrame): number => (
    f.toolName === 'attachment_reader' || f.toolName === 'file_reader' ? -1
      : f.toolName === 'file_writer' ? 1
        : f.toolName === 'verification_runner' ? 2 : 0);
  // 「前に」は出現順と実行順が逆になるため変換手順の順序を反転する。
  const reverseTransforms = /前に/.test(text);
  const ordered = [...frames].sort((a, b) => rank(a) - rank(b)
    || (reverseTransforms && rank(a) === 0 && rank(b) === 0
      ? b.position - a.position : a.position - b.position));
  return ordered.map((f) => f.toolName);
}

/** 制約解の述語枠（被覆欠落の証明用に内部で再計算する）。 */
function constraintFrames(
  goal: string,
  hasAttachment: boolean,
): { solution: ToolName[]; equivalents: Map<ToolName, ToolName[]> } | null {
  const solution = solveFileConstraintPlan(goal, { hasAttachment });
  if (!solution) return null;
  const equivalents = new Map<ToolName, ToolName[]>();
  for (const toolName of solution) {
    equivalents.set(toolName, toolName === 'document_generator'
      ? ['document_generator', 'attachment_analyzer', 'attachment_reconciler']
      : [toolName]);
  }
  return { solution, equivalents };
}


/**
 * 制約解採用の曖昧境界3条件:
 * ①実行依頼（具体的な変換述語、または源泉→保存の転送が明示）
 * ②対象特定（主辞・材料・源泉・保存先のいずれかが特定）
 * ③解釈一意（分岐低・曖昧語/抽象操作の阻害なし・解が唯一）
 * 満たさなければ制約解を採用しない（曖昧誤計画を構造的に0へ）。
 */
function constraintGate(ctx: CheckContext, solution: ToolName[]): boolean {
  if (!solution.length || ambiguityBlocker(ctx.value)) return false;
  const transfer = ctx.sourceKind !== null && ctx.explicitSave;
  const executable = hasConcreteTransform(ctx.value) || transfer
    || /(読んで|読み込んで|読み取って|開いて)/.test(stripNegatedPredicates(maskQuoted(ctx.value)));
  if (!executable) return false;
  const targetSpecified = ctx.frame.deliverable.headNoun !== null
    || ctx.frame.materials.length > 0
    || ctx.frame.constraints.targetSpecified
    || ctx.sourceKind !== null
    || ctx.explicitSave;
  if (!targetSpecified) return false;
  return ctx.frame.branching === 'low';
}


// ---------------------------------------------------------------------------
// 曖昧境界ゲート（外部助言 Claude 2026-12-25、曖昧誤計画1件残存・
// 既存file後退を受けて。封印本文は不使用）
// 出力3値 PLAN/CLARIFY/UNSUPPORTED。入力全体の被覆が必須で、否定・
// 条件・訂正が未説明なら計画しない。拒否した手順は後段で復活させない。
// ゲート: 曖昧該当→CLARIFY / P0違反なし→P0そのまま（findings空なら
// 再構築しない）/ P0に名前のある違反がありP1唯一・全被覆・違反なし
// →P1 / P0違反ありP1条件不足→CLARIFY / P0なしP1唯一→P1 /
// それ以外→P0。「良さそう」で上書きしない。
// ---------------------------------------------------------------------------

const UNSUPPORTED_OP = /(削除|送信して|送って|配って|予約して|連絡して|共有して|投稿して|公開して|購入して|注文して|支払って|電話して|設定して|承認して|移動して|コピーして|名前を変|アップロード|ダウンロード|印刷して)/;
// 「要約したら保存して」のように操作述語に付く「たら」は条件分岐でなく
// 実行順序（順序制約）として説明済み。存在・状態条件（あったら等）と
// 「もし〜たら」だけを未説明の条件分岐とする（既存後退の是正）。
const CONDITION_MARKER = /(もし(?!ない|せず|しなくて)|場合には|場合に|あったら|なければ|ならば|れば|ときは|時に)/;
const CORRECTION_MARKER = /(やっぱり|訂正|間違(?!いない|いなく)|取り消し|キャンセルして|ではなく|じゃなくて)/;

/**
 * 否定・条件・訂正の説明可能性。対比・否定述語は stripNegatedPredicates
 * と除外集合で説明済み。条件分岐と訂正（対比以外）は未説明として残る。
 */
function unexplainedFindings(ctx: CheckContext): GateFinding[] {
  const findings: GateFinding[] = [];
  const masked = maskQuoted(ctx.value);
  const taraIndex = masked.indexOf('たら');
  const sequentialTara = taraIndex >= 0 && ctx.clauseFrames.some(
    (f) => f.polarity === 1 && f.position < taraIndex,
  );
  if (CONDITION_MARKER.test(masked) || (taraIndex >= 0 && !sequentialTara)) {
    findings.push({ ruleId: 'UNEXPLAINED_CONDITION', detail: '条件分岐が未説明のため計画しない' });
  }
  const correction = masked.match(CORRECTION_MARKER);
  if (correction && !/(ではなく|じゃなくて)/.test(correction[0])) {
    findings.push({ ruleId: 'UNEXPLAINED_CORRECTION', detail: '訂正が未説明のため計画しない' });
  }
  return findings;
}

/** P1候補の違反検査: 除外手順の復活と型矛盾があれば違反。 */
function candidateViolations(steps: ToolName[], ctx: CheckContext): GateFinding[] {
  const findings: GateFinding[] = [];
  for (const toolName of steps) {
    if (ctx.excludedTools.has(toolName)) {
      findings.push({ ruleId: 'EXCLUDED_TOOL_REVIVAL', detail: toolName });
    }
  }
  if (hasConflict(checkPlanTypes(steps, ctx))) {
    findings.push({ ruleId: 'CANDIDATE_TYPE_CONFLICT', detail: steps.join('>') });
  }
  return findings;
}


// ---------------------------------------------------------------------------
// 対象特定ゲート（negation・曖昧誤計画の構造修正 2026-12-25、
// 新規60/72・曖昧誤計画3・negation 8/14を受けて。封印本文は不使用）
// 曖昧誤計画は「操作は分かるが対象・材料が特定できない」型が残る。
// 操作語だけでは対象特定にならない（「まとめて」「何か調べて」）。
// 対象が特定できるのは、材料・源泉・成果物主辞・主題名詞・引用内容・
// 数値データのいずれかがある場合だけ。特定できなければ現行計画が
// あってもCLARIFYに倒し、部分計画を出さない。
// ---------------------------------------------------------------------------

const OPERATION_NOUNS = new Set([
  'まとめ', '要約', '翻訳', '校正', '整理', '説明', '解説', '計算', '集計',
  '調査', '検索', '変換', '抽出', '提案', '対応', '処理', '更新',
]);

function hasIdentifiableTarget(ctx: CheckContext): boolean {
  if (ctx.sourceKind !== null || ctx.frame.materials.length > 0) return true;
  if (ctx.frame.deliverable.saveDestination !== null) return true;
  const head = ctx.frame.deliverable.headNoun;
  if (head && !OPERATION_NOUNS.has(head)) return true;
  // 引用内容・数値データは対象そのもの。
  if (/「[^」]{2,}」|『[^』]{2,}』/.test(ctx.value)) return true;
  if (/\d/.test(ctx.value)) return true;
  // 主題名詞: 「売上を計算」「競合について調べて」「猫を描いて」等。
  // 曖昧語・代名詞・操作名詞だけの目的語は対象特定にならない。
  const masked = stripNegatedPredicates(maskQuoted(ctx.value));
  for (const m of masked.matchAll(/([^、。,.!?？！\s]{2,}?)(?:を|について|に関して)/g)) {
    // 指示詞を落とす前に代名詞対象を判定する（「その件」→「件」の漏れ防止）。
    if (/^(それ|あれ|これ|例の件|あの件|その件|何か|もの|こと|件)$/.test(m[1])) continue;
    const topic = m[1].replace(/^(?:最新の|最近の|この|その|あの)/, '');
    if (VAGUE_MARKER.test(topic)) continue;
    if (/^(それ|あれ|これ|例の件|あの件|その件|何か|もの|こと|件)$/.test(topic)) continue;
    if (OPERATION_NOUNS.has(topic)) continue;
    if (/(いい感じ|適当|うまいこと)$/.test(topic)) continue;
    return true;
  }
  return false;
}

const DELIVERABLE_NOUNS = new Set([
  '資料', 'レポート', '報告書', '提案書', '議事録', '企画書', '文書', '文章',
  '文案', 'メモ', '下書き', '手順書', '仕様書', 'コード', 'スクリプト',
  'プログラム', '関数', '画像', '絵', 'イラスト', '写真', '壁紙', '表',
  'ポスター', 'バナー', 'アイコン', 'ロゴ', 'ファイル',
]);

/**
 * 主題・材料そのものが特定できるか（成果物種別だけでは主題にならない）。
 * 「何か資料を作って」「おまかせで絵を描いて」は成果物種別は分かっても
 * 内容の主題が未指定で解釈が分裂する。「競合の資料を作って」は主題あり。
 */
function hasTopicMaterial(ctx: CheckContext): boolean {
  if (ctx.sourceKind !== null || ctx.frame.materials.length > 0) return true;
  if (/「[^」]{2,}」|『[^』]{2,}』/.test(ctx.value)) return true;
  if (/\d/.test(ctx.value)) return true;
  const masked = stripNegatedPredicates(maskQuoted(ctx.value));
  for (const m of masked.matchAll(/([^、。,.!?？！\s]{2,}?)(?:を|について|に関して|の)/g)) {
    // 「おまかせで絵を」「好きなテーマで絵を」は助詞で割っても主題が無い。
    const segments = m[1].split(/(?:で|の|を|は|が)/).filter(Boolean);
    for (const segment of segments) {
      if (/(任せる|任せます|委ね|おまかせ|お任せ)/.test(segment)) continue;
      const raw = segment.replace(/^(?:何かしら|何か|おすすめ|おまかせ|お任せ|好きな|任意|自由な?|いい感じ|適当な?)/, '');
      if (!raw || DELIVERABLE_NOUNS.has(raw) || OPERATION_NOUNS.has(raw)) continue;
      // 「何かいい資料」「面白い絵」は形容詞＋成果物種別で主題ではない。
      const deliverableSuffix = [...DELIVERABLE_NOUNS].find((n) => raw.endsWith(n));
      if (deliverableSuffix) {
        const prefix = raw.slice(0, -deliverableSuffix.length);
        if (!prefix || /^(いい|よい|面白い|素敵な|きれいな|綺麗な|かわいい|可愛い|すごい|新しい|短い|長い|詳しい|簡単な|シンプルな)$/.test(prefix)) continue;
      }
      if (/^(それ|あれ|これ|例の件|あの件|その件|何か|もの|こと|件|テーマ|内容|発想|アイデア)$/.test(raw)) continue;
      if (VAGUE_MARKER.test(raw)) continue;
      return true;
    }
  }
  return false;
}


// ---------------------------------------------------------------------------
// 残余ゼロ検査・スロット3値（外部助言 Claude 2026-12-25、曖昧誤計画
// 1→3の戻りを受けて。封印本文は不使用、自作最小対で検証）
// 不足は曖昧検出規則でなく「全部理解できた証明」。既定は計画しない側。
// 意味フレーム・対象スロット・様式/期限/目的スロットで消費できない
// 内容節（未知操作・楕円的な追加依頼）が残れば計画しない。
// 未知語を落として残りだけで計画しない。修復は単調（禁止/余分シンク
// 除去・純粋欠落追加・順序入替のみ）で、残余ゲートはPLAN→CLARIFYの
// 一方向にだけ働き、工程を追加しない。
// 判定順序: 0引用保護→1発話種→2節分割・作用範囲→3述語→4対象束縛→
// 5順序依存→6残余→7出力。
// ---------------------------------------------------------------------------

export type SlotState = 'unique' | 'absent' | 'multiple';

export interface ResidueAnalysis {
  /** 消費できなかった内容節。空でなければ計画しない。 */
  residue: string[];
  slots: { operation: SlotState; target: SlotState; output: SlotState };
}

const KNOWN_SEGMENT = /(作って|作成|書いて|描いて|用意|考えて|生成|調べて|検索|調査|リサーチ|要約|翻訳|校正|添削|整理|抽出|まとめて|書き直し|計算|集計|換算|変換|比較|分析|説明|解説|提案|保存|出力|書き出し|エクスポート|読んで|読み込んで|読み取って|開いて|確認|表示して|見せて|残して|実行|検証|テスト|型チェック|ビルド|チェック|直して|入れないで|付けないで|省いて|せず|しないで|なくて|不要|禁止|結構です|について|に関して|のために|までに|今日中|明日|箇条書き|表形式|一覧|丁寧に|短く|詳しく|日本語で|英語で|画面に|ファイルに|添付|これを|それを|その結果)/;

export function analyzeResidue(goal: string): ResidueAnalysis {
  const value = maskQuoted(String(goal ?? '').normalize('NFKC').trim());
  const frames = parseClauseFrames(value);
  const positive = frames.filter((f) => f.polarity === 1);
  const outputs = new Set(positive.map((f) => f.output));
  const slots: ResidueAnalysis['slots'] = {
    operation: positive.length ? 'unique' : 'absent',
    target: /(を|について|に関して)/.test(value) || /「…」|添付|\d/.test(value)
      ? 'unique' : 'absent',
    output: outputs.size > 1 ? 'multiple' : outputs.size === 1 ? 'unique' : 'absent',
  };
  const residue: string[] = [];
  // 節分割（判定順序2）: 区切りで割り、各節が消費できるかを見る。
  const segments: Array<{ text: string; start: number }> = [];
  let last = 0;
  for (const m of value.matchAll(/[、。；;]/g)) {
    segments.push({ text: value.slice(last, m.index), start: last });
    last = (m.index ?? 0) + 1;
  }
  segments.push({ text: value.slice(last), start: last });
  segments.forEach((segment, i) => {
    const text = segment.text.trim();
    if (text.length < 3) return;
    const end = segment.start + segment.text.length;
    const hasFrame = frames.some((f) => f.position >= segment.start && f.position < end);
    if (hasFrame || KNOWN_SEGMENT.test(text)) return;
    // 先頭の主題宣言（「競合について」等）は対象スロットとして消費する。
    if (i === 0 && /(について|に関して|は|が)$/.test(text)) return;
    // 様式・期限だけの節はスロットとして消費する。
    if (/^(箇条書き|表形式|丁寧に|短く|詳しく|日本語で|英語で|明日までに|今日中に|画面に表示)/.test(text)) return;
    // 未知操作の依頼・楕円的な追加依頼は残余（未知語を落とさない）。
    if (/(して|ください|お願い|ほしい|欲しい|やって|やっといて|も)$/.test(text)
      || i > 0) {
      residue.push(text);
    }
  });
  return { residue, slots };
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
    disposition: 'CLARIFY' | 'UNSUPPORTED' = 'CLARIFY',
    findings: GateFinding[] = [],
  ): CheckedDataflowPlan => ({
    ok: false, code: 'CHECKED_PLAN_AMBIGUOUS', rejectReasons, repairs,
    verdicts, chainLog: requiredChain(ctx).map((r) => r.toolName),
    disposition, findings,
    shadowOnly: true, defaultOff: true, costJpy: 0,
  });

  if (!ctx.value || VAGUE_ONLY.test(ctx.value)) {
    return ambiguous(['NO_OP', 'SPLIT'], [], [], 'CLARIFY',
      [{ ruleId: 'AMBIGUOUS_INPUT', detail: '対象・操作が特定できない' }]);
  }

  // 曖昧境界: 曖昧語・抽象操作だけで具体的な変換述語が無ければ、
  // 現行計画があっても解釈が分裂するため計画しない。
  if (ambiguityBlocker(ctx.value)) {
    return ambiguous(['NO_OP', 'SPLIT'], [], [], 'CLARIFY',
      [{ ruleId: 'AMBIGUOUS_INPUT', detail: '曖昧語・抽象操作のみで変換が特定できない' }]);
  }

  // 語彙外操作だけの依頼は UNSUPPORTED。対応操作と混ざる場合は
  // 入力全体を被覆できないため CLARIFY（部分計画を出さない）。
  if (UNSUPPORTED_OP.test(maskQuoted(ctx.value))) {
    const partial = hasConcreteTransform(ctx.value);
    return ambiguous(['NO_OP'], [], [], partial ? 'CLARIFY' : 'UNSUPPORTED',
      [{ ruleId: 'UNSUPPORTED_OPERATION', detail: '対応操作の語彙外を含む' }]);
  }

  // 否定・条件・訂正が未説明なら計画しない（被覆必須）。
  const unexplained = unexplainedFindings(ctx);
  if (unexplained.length) {
    return ambiguous(['SPLIT'], [], [], 'CLARIFY', unexplained);
  }

  // 操作・対象・出力の一意性ゲート（方法転換）:
  // 成果物の選択（「表か画像を作って」「どちらか」）は出力が一意でなく、
  // 同じ操作に正・負の極性が両立する場合は解釈が分裂するためCLARIFY。
  const maskedValue = maskQuoted(ctx.value);
  const choiceMarker = /(どちらか|いずれか)/.test(maskedValue)
    || /(?:表|画像|絵|文書|文章|レポート|コード|ポスター|メモ)か(?:表|画像|絵|文書|文章|レポート|コード|ポスター|メモ)(?:を|で)/.test(maskedValue)
    // 「表でも画像でもいいから」は成果物の選択が未確定（どちらでも可）。
    || /でも[^、。,.!?？！\s]{1,12}でも(?:いい|よい|構わない|大丈夫)/.test(maskedValue);
  if (choiceMarker) {
    return ambiguous(['SPLIT'], [], [], 'CLARIFY',
      [{ ruleId: 'OUTPUT_NOT_UNIQUE', detail: '成果物の選択が未確定' }]);
  }
  const polarityByOperation = new Map<string, Set<number>>();
  for (const frame of ctx.clauseFrames) {
    const set = polarityByOperation.get(frame.operation) ?? new Set<number>();
    set.add(frame.polarity);
    polarityByOperation.set(frame.operation, set);
  }
  const conflicting = [...polarityByOperation.entries()]
    .filter(([, polarities]) => polarities.size > 1)
    .map(([operation]) => operation);
  if (conflicting.length) {
    return ambiguous(['SPLIT'], [], [], 'CLARIFY',
      conflicting.map((operation) => ({
        ruleId: 'POLARITY_CONFLICT', detail: operation,
      })));
  }


  // 対象特定ゲート: 代名詞だけの対象・曖昧語＋対象なし・材料消費操作
  // だけの依頼は、現行計画があっても解釈が分裂するためCLARIFY。
  // 前段の正工程を照応する「調べて、それをまとめて」は対象が前段出力
  // で特定できるため除外する。
  {
    // 遠称・既出指示（それ/あれ/例の件等）は材料が場に無く特定できない。
    // 近称「これを」は提示済み材料を指すため対象特定として扱う（既存後退是正）。
    // 「について/に関して」経由の代名詞対象も同じく止める（曖昧誤計画是正）。
    const pronounObject = /(それ|あれ|例の件|あの件|その件)(を|は|も|について|に関して)/.test(maskedValue);
    const priorPositive = ctx.clauseFrames.some((f) => f.polarity === 1
      && maskedValue.indexOf('それ') > f.position);
    const identifiable = hasIdentifiableTarget(ctx)
      || /これ(を|は|も)/.test(maskedValue);
    if (pronounObject && ctx.sourceKind === null
      && ctx.frame.materials.length === 0 && !priorPositive) {
      return ambiguous(['NO_INPUT', 'SPLIT'], [], [], 'CLARIFY',
        [{ ruleId: 'TARGET_NOT_IDENTIFIED', detail: '代名詞の対象が特定できない' }]);
    }
    // 主題未指定の委任・不定量: 「何か資料を作って」「おまかせで絵を
    // 描いて」「おすすめのレポート」は成果物種別だけ分かり内容が分裂する。
    // 主題・材料があれば計画する（「競合の資料を作って」）。
    const delegatedTopic = /(何かしら|何か|おまかせ|お任せ|任せる|任せます|おすすめ|好きな|任意の|適当な|テーマは自由|自由に|自由な|何でもいい|なんでもいい)/.test(maskedValue);
    if (delegatedTopic && !hasTopicMaterial(ctx)
      && ctx.sourceKind === null && ctx.frame.materials.length === 0) {
      return ambiguous(['NO_INPUT', 'SPLIT'], [], [], 'CLARIFY',
        [{ ruleId: 'TARGET_NOT_IDENTIFIED', detail: '主題が未指定で内容が特定できない' }]);
    }
    if (!identifiable && VAGUE_MARKER.test(maskedValue)) {
      return ambiguous(['NO_INPUT', 'SPLIT'], [], [], 'CLARIFY',
        [{ ruleId: 'TARGET_NOT_IDENTIFIED', detail: '曖昧語のみで対象が特定できない' }]);
    }
    const consumingOnly = ctx.clauseFrames.length > 0
      && ctx.clauseFrames.every((f) => f.polarity === -1
        || ['research', 'calculate', 'summarize', 'translate', 'proofread',
          'organize', 'save', 'read'].includes(f.operation));
    // 完結連鎖（読取/変換→保存等の正操作2つ以上）は工程列が一意で、
    // 材料は実行時の入力枠として埋まるため計画する（既存file後退是正）。
    // 単独の材料消費操作（「要約して」だけ）は従来どおり止める。
    const positiveOps = ctx.clauseFrames.filter((f) => f.polarity === 1);
    const completeChain = positiveOps.length >= 2
      && positiveOps.some((f) => f.operation === 'save' || f.operation === 'read');
    // 否定対比がある場合は肯定側の操作が特定されているため対象外
    // （「検索せず要約して」は文書手順が一意）。
    if (!identifiable && consumingOnly && !completeChain
      && !ctx.clauseFrames.some((f) => f.polarity === -1)
      && ctx.clauseFrames.some((f) => f.polarity === 1)) {
      return ambiguous(['NO_INPUT', 'SPLIT'], [], [], 'CLARIFY',
        [{ ruleId: 'TARGET_NOT_IDENTIFIED', detail: '材料消費操作のみで対象が特定できない' }]);
    }
  }

  // 残余ゼロ検査（判定順序6）: 消費できない内容節が残れば、
  // 現行計画があっても全部理解できた証明にならないためCLARIFY。
  {
    const analysis = analyzeResidue(ctx.value);
    if (analysis.residue.length) {
      return ambiguous(['SPLIT'], [], [], 'CLARIFY',
        analysis.residue.map((segment) => ({
          ruleId: 'UNCONSUMED_RESIDUE', detail: segment,
        })));
    }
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
    const constraint = constraintFrames(ctx.value, ctx.hasAttachment);
    if (constraint && constraintGate(ctx, constraint.solution)
      && candidateViolations(constraint.solution, ctx).length === 0) {
      return {
        ok: true,
        steps: constraint.solution.map((toolName) => ({
          toolName, reasonCode: 'constraint-unique-solution',
        })),
        source: 'constraint',
        repairs: [],
        disposition: 'PLAN', findings: [],
        verdicts: checkPlanTypes(constraint.solution, ctx),
        chainLog: requiredChain(ctx).map((r) => r.toolName),
        shadowOnly: true, defaultOff: true, costJpy: 0,
      };
    }
    const gate = ambiguityGate(ctx);
    const fallback = planDataflow(ctx.value, { hasAttachment: ctx.hasAttachment });
    if (gate.ok && fallback.ok
      && candidateViolations(fallback.steps.map((s) => s.toolName), ctx).length === 0
      && fallback.candidates.length > 1
      && fallback.candidates[0].score > fallback.candidates[1].score
      && fallback.candidates[0].label === 'dataflow-plan') {
      const fbSteps = fallback.steps.map((s) => s.toolName);
      return {
        ok: true,
        steps: fallback.steps,
        source: 'dataflow-fallback',
        repairs: [],
        disposition: 'PLAN', findings: [],
        verdicts: checkPlanTypes(fbSteps, ctx),
        chainLog: requiredChain(ctx).map((r) => r.toolName),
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

  // 4) 修復器の縮小（外部助言 Claude 2026-12-25、既存35→34の後退を受けて）:
  //    連鎖照合は発火条件から外し chainLog 記録のみ。
  //    UNKNOWN では一切触らない。VIOLATED は契約と明示情報から誤りが
  //    証明できる場合だけ: (a) 明示除外された手順の存在、
  //    (b) 消費者が生産者より前にあり入力が空の引数になっている逆転。
  //    残す修復は順序入替だけ（空引数への唯一接続＝生産者を前へ）。
  //    操作の追加・削除・置換、既存接続の付け替えは捨てる。
  //    候補がちょうど1個のときだけ適用し、最大1回。
  const chainLog = requiredChain(ctx).map((r) => r.toolName);
  const verdicts = checkPlanTypes(steps, ctx);
  const okPlan = (
    finalSteps: ToolName[], repairs: RepairOperation[],
    findings: GateFinding[] = [],
  ): CheckedDataflowPlan => ({
    ok: true,
    steps: finalSteps.map((toolName) => ({
      toolName, reasonCode: reasonByTool.get(toolName) ?? 'current-plan',
    })),
    source: repairs.length ? 'current-repaired' : 'current',
    repairs, verdicts: checkPlanTypes(finalSteps, ctx), chainLog,
    disposition: 'PLAN', findings,
    shadowOnly: true, defaultOff: true, costJpy: 0,
  });

  // 制約解析P1: 全述語被覆・解唯一のときだけ候補になる。
  const constraint = constraintFrames(ctx.value, ctx.hasAttachment);
  const constraintUsable = constraint !== null
    && constraintGate(ctx, constraint.solution)
    && candidateViolations(constraint.solution, ctx).length === 0;

  // 修復器権限の固定（方法転換）: 制約解による一括REPLACEは廃止。
  // 削除は禁止工程（PROHIBIT制約）と証明可能な余分シンクだけ、
  // 追加はREQUIRED_DEP型（明示フレーム裏付けのある制約解に対して
  // 現行が部分集合＝純粋な欠落と証明できる場合）だけ。
  // 欠落と余分が混ざる置換型は触らず現行を保持する（後退防止）。
  {
    const repairs: RepairOperation[] = [];
    const findings: GateFinding[] = [];
    let finalSteps = [...steps];

    const prohibitedPresent = finalSteps.filter((t) => ctx.excludedTools.has(t));
    if (prohibitedPresent.length) {
      for (const toolName of prohibitedPresent) {
        findings.push({ ruleId: 'PROHIBITED_TOOL_PRESENT', detail: toolName });
        repairs.push({
          kind: 'remove-prohibited', toolName, reason: 'NO_OP',
          ruleId: 'PROHIBITED_TOOL_PRESENT',
        });
      }
      finalSteps = finalSteps.filter((t) => !ctx.excludedTools.has(t));
      if (!finalSteps.length) {
        return ambiguous(['NO_OP'], [], verdicts, 'CLARIFY', findings);
      }
    }

    if (constraint && constraintUsable) {
      // 保存シンクの余分は、画面表示のみ・保存否定・保存語が引用内だけ、
      // のいずれかが証明できる場合だけ除去する。
      const saveNegated = /(保存しなくて|保存しない|保存は不要|保存せず|保存は禁止)/.test(maskQuoted(ctx.value));
      const saveQuotedOnly = /保存|書き出し/.test(ctx.value)
        && !/保存|書き出し/.test(maskQuoted(ctx.value));
      const extraSink = finalSteps.includes('file_writer')
        && !constraint.solution.includes('file_writer')
        && (ctx.displayOnly || saveNegated || saveQuotedOnly);
      if (extraSink) {
        findings.push({ ruleId: 'EXTRA_SINK', detail: 'file_writer' });
        repairs.push({
          kind: 'remove-extra', toolName: 'file_writer', reason: 'NO_OUTPUT',
          ruleId: 'EXTRA_SINK',
        });
        finalSteps = finalSteps.filter((t) => t !== 'file_writer');
        if (!finalSteps.length) {
          return ambiguous(['NO_OUTPUT'], [], verdicts, 'CLARIFY', findings);
        }
      }

      // 源泉種別の是正（狭い例外）: 明示源泉（添付/名前付きファイル）と
      // 読取ツールの種別が食い違う場合は型依存の誤りが証明できるため、
      // 読取1工程の種別だけを是正する。一括REPLACEはしない。
      const correctReader = constraint.solution.find(
        (t) => t === 'attachment_reader' || t === 'file_reader',
      );
      const wrongReader = correctReader === 'attachment_reader'
        ? 'file_reader' : correctReader === 'file_reader' ? 'attachment_reader' : null;
      if (correctReader && wrongReader
        && finalSteps.includes(wrongReader) && !finalSteps.includes(correctReader)
        && ((correctReader === 'attachment_reader' && ctx.sourceKind === 'attachment')
          || (correctReader === 'file_reader' && ctx.sourceKind === 'file'))) {
        findings.push({ ruleId: 'SOURCE_KIND_MISMATCH', detail: `${wrongReader}->${correctReader}` });
        repairs.push({
          kind: 'replace', toolName: wrongReader, replacedWith: correctReader,
          reason: 'TYPE_CONFLICT', ruleId: 'SOURCE_KIND_MISMATCH',
        });
        finalSteps = finalSteps.map((t) => (t === wrongReader ? correctReader : t));
      }

      // REQUIRED_DEP追加: 現行（除去後）の全工程が制約解の等価集合に
      // 含まれ、欠落だけがある場合に、欠落工程を制約解の順序位置へ挿入。
      const solutionEquivalents = constraint.solution.map(
        (toolName) => constraint.equivalents.get(toolName) ?? [toolName],
      );
      const isSubset = finalSteps.every((step) => solutionEquivalents
        .some((equivalents) => equivalents.includes(step)));
      const missing = constraint.solution.filter((toolName, i) => !finalSteps
        .some((step) => solutionEquivalents[i].includes(step)));
      if (isSubset && missing.length) {
        for (const toolName of missing) {
          findings.push({ ruleId: 'REQUIRED_DEP_MISSING', detail: toolName });
          repairs.push({
            kind: 'complete-missing', toolName, reason: 'NO_INPUT',
            ruleId: 'REQUIRED_DEP_MISSING',
          });
        }
        // 制約解の順序を正とし、現行工程は等価ツールで置き換えず保持する。
        const kept = [...finalSteps];
        finalSteps = constraint.solution.map((toolName, i) => {
          const keptIndex = kept.findIndex((step) => solutionEquivalents[i].includes(step));
          return keptIndex >= 0 ? kept.splice(keptIndex, 1)[0] : toolName;
        });
      }
    }

    if (repairs.length) {
      // 禁止工程を再追加していないことを最終確認する。
      if (finalSteps.some((t) => ctx.excludedTools.has(t))) {
        return ambiguous(['NO_OP'], [], verdicts, 'CLARIFY', findings);
      }
      return okPlan(finalSteps, repairs, findings);
    }
  }

  // (b) 逆転候補: 入力が未充足の消費者 i と、その入力を供給する
  //     生産者 j>i。文面に明示順序（てから/た後/前に）がある場合は
  //     文面順序と矛盾しうるため触らない。
  const explicitOrder = /(てから|た後|たあと|前に|先に)/.test(ctx.value);
  const candidates: Array<{ from: number; to: number }> = [];
  if (!explicitOrder) {
    const available = new Set<PortType>(ctx.materialPorts);
    steps.forEach((toolName, i) => {
      const sig = TOOL_SIGNATURE[toolName];
      if (sig.inputs !== 'any' && !sig.inputs.some((port) => available.has(port))) {
        const producers = steps
          .map((later, j) => ({ later, j }))
          .filter(({ later, j }) => j > i
            && sig.inputs !== 'any'
            && (sig.inputs as PortType[]).includes(TOOL_SIGNATURE[later].output));
        // 同じ型の生産者が2個以上なら唯一でないため発火しない。
        if (producers.length === 1) candidates.push({ from: producers[0].j, to: i });
      }
      available.add(sig.output);
    });
  }
  if (candidates.length === 0) return okPlan(steps, []);
  if (candidates.length > 1) {
    return ambiguous(['SPLIT', 'REPAIR_LIMIT'], [], verdicts, 'CLARIFY',
      [{ ruleId: 'INVERSION_NOT_UNIQUE', detail: `候補${candidates.length}件` }]);
  }
  const { from, to } = candidates[0];
  const repaired = [...steps];
  const [producer] = repaired.splice(from, 1);
  repaired.splice(to, 0, producer);
  // 新しい証明可能な違反（除外・逆転）が増える場合は適用しない。
  const stillInverted = (() => {
    const available = new Set<PortType>(ctx.materialPorts);
    for (let i = 0; i < repaired.length; i += 1) {
      const sig = TOOL_SIGNATURE[repaired[i]];
      if (sig.inputs !== 'any' && !sig.inputs.some((port) => available.has(port))
        && repaired.slice(i + 1).some((later) => (sig.inputs as PortType[])
          .includes(TOOL_SIGNATURE[later].output))) return true;
      available.add(sig.output);
    }
    return false;
  })();
  if (stillInverted) return ambiguous(['SPLIT'], [], verdicts, 'CLARIFY',
    [{ ruleId: 'INVERSION_UNRESOLVED', detail: producer }]);
  return okPlan(repaired, [{
    kind: 'reorder', toolName: producer, reason: 'UNLINKED_REF',
    ruleId: 'CONSUMER_PRODUCER_INVERSION',
  }], [{ ruleId: 'CONSUMER_PRODUCER_INVERSION', detail: producer }]);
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

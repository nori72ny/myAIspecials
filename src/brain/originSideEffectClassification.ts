/**
 * S1: side-effect classification table (brain confirm UI design 2026-12-26).
 *
 * Classification is decided by the operation actually executed, not by the
 * request wording. Unknown tools/operations fail closed as class A.
 * Shadow only: nothing in the production path imports this yet.
 */

export type SideEffectClass = 'A' | 'B' | 'C';

export interface SideEffectEntry {
  /** A: irreversible/external, B: reversible state/quota, C: no side effect. */
  sideEffectClass: SideEffectClass;
  /** Whether the operation can be undone after execution. */
  reversible: boolean;
  /** Plain-language description for the confirmation display. */
  plainDescription: string;
  /** Rough free-quota units consumed per execution (0 when none). */
  quotaUnitsPerRun: number;
}

/**
 * Quota use above this many units in one plan (or pushing the daily total
 * past it) requires confirmation even for class B. Basis: image generation
 * measured ~354 Neurons/item, daily stop line 8,000 Neurons; 2,000 units is
 * roughly a quarter of the daily stop line in a single plan.
 */
export const QUOTA_CONFIRM_THRESHOLD_UNITS = 2000;

/** Agent tools (toolRegistry ToolName) classified by executed operation. */
export const TOOL_SIDE_EFFECT_TABLE: Readonly<Record<string, SideEffectEntry>> = {
  code_interpreter: { sideEffectClass: 'B', reversible: true, plainDescription: 'コードをサンドボックス内で実行する', quotaUnitsPerRun: 0 },
  document_generator: { sideEffectClass: 'B', reversible: true, plainDescription: '文書を作成する', quotaUnitsPerRun: 0 },
  web_search_grounding: { sideEffectClass: 'C', reversible: true, plainDescription: 'Webで調べる', quotaUnitsPerRun: 0 },
  image_prompt_compiler: { sideEffectClass: 'C', reversible: true, plainDescription: '画像生成の指示文を組み立てる', quotaUnitsPerRun: 0 },
  repository_explorer: { sideEffectClass: 'C', reversible: true, plainDescription: 'リポジトリの中身を確認する', quotaUnitsPerRun: 0 },
  file_reader: { sideEffectClass: 'C', reversible: true, plainDescription: 'ファイルを読み取る', quotaUnitsPerRun: 0 },
  // New-file creation is B; overwriting an existing file escalates to A
  // via OPERATION_ESCALATIONS / the overwrite flag in S2.
  file_writer: { sideEffectClass: 'B', reversible: true, plainDescription: 'ファイルに書き込む', quotaUnitsPerRun: 0 },
  verification_runner: { sideEffectClass: 'B', reversible: true, plainDescription: '検証・テストを実行する', quotaUnitsPerRun: 0 },
  attachment_reader: { sideEffectClass: 'C', reversible: true, plainDescription: '添付ファイルを読み取る', quotaUnitsPerRun: 0 },
  attachment_analyzer: { sideEffectClass: 'C', reversible: true, plainDescription: '添付ファイルを分析する', quotaUnitsPerRun: 0 },
  attachment_reconciler: { sideEffectClass: 'C', reversible: true, plainDescription: '添付ファイル同士を照合する', quotaUnitsPerRun: 0 },
  image_generator: { sideEffectClass: 'B', reversible: true, plainDescription: '画像を生成する', quotaUnitsPerRun: 354 },
};

/**
 * Operation kinds that are always class A regardless of the tool name, so
 * renaming a step cannot escape confirmation.
 */
export const ALWAYS_CLASS_A_OPERATIONS: ReadonlySet<string> = new Set([
  'send_message',
  'send_email',
  'post',
  'purchase',
  'delete',
  'overwrite',
  'share',
  'permission_change',
  'login',
  'external_write',
  'browser_submit',
]);

/**
 * Plain-language description per always-A operation kind. The confirmation
 * heading must name the operation actually executed, not the tool that
 * carries it (e.g. a send_email step must read 「メールを送る」, never the
 * file_writer description 「ファイルに書き込む」).
 */
export const OPERATION_PLAIN_DESCRIPTIONS: Readonly<Record<string, string>> = {
  send_message: 'メッセージを送る',
  send_email: 'メールを送る',
  post: '投稿する',
  purchase: '購入する',
  delete: '削除する',
  overwrite: '上書きする',
  share: '共有する',
  permission_change: '権限を変更する',
  login: 'ログインする',
  external_write: '外部サービスへ書き込む',
  browser_submit: 'ブラウザで送信する',
};

const UNKNOWN_ENTRY: SideEffectEntry = {
  sideEffectClass: 'A',
  reversible: false,
  plainDescription: '未定義の操作を実行する',
  quotaUnitsPerRun: 0,
};

export function classifyTool(toolId: string): SideEffectEntry {
  return TOOL_SIDE_EFFECT_TABLE[toolId] ?? UNKNOWN_ENTRY;
}

export function isKnownTool(toolId: string): boolean {
  return Object.prototype.hasOwnProperty.call(TOOL_SIDE_EFFECT_TABLE, toolId);
}

const CLASS_RANK: Record<SideEffectClass, number> = { C: 0, B: 1, A: 2 };

export function stricterClass(a: SideEffectClass, b: SideEffectClass): SideEffectClass {
  return CLASS_RANK[a] >= CLASS_RANK[b] ? a : b;
}

/**
 * Classify one planned step. An always-A operation kind or an overwrite
 * escalates to A even when the tool itself is B/C; an unknown tool is A.
 */
export function classifyStep(step: {
  toolId: string;
  operationKind?: string;
  overwrite?: boolean;
}): SideEffectEntry {
  const base = classifyTool(step.toolId);
  if (step.overwrite === true || (step.operationKind !== undefined && ALWAYS_CLASS_A_OPERATIONS.has(step.operationKind))) {
    const operationDescription =
      step.operationKind !== undefined
        ? OPERATION_PLAIN_DESCRIPTIONS[step.operationKind]
        : undefined;
    return {
      sideEffectClass: 'A',
      reversible: false,
      plainDescription:
        operationDescription ??
        (step.overwrite === true ? OPERATION_PLAIN_DESCRIPTIONS.overwrite : base.plainDescription),
      quotaUnitsPerRun: base.quotaUnitsPerRun,
    };
  }
  return base;
}
